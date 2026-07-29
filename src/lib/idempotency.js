const crypto = require('crypto');
const config = require('../config');
const redis = require('./redis');
const { ApiError } = require('./errors');

// Three layers, cheapest first. Each one alone is insufficient; together they
// make a duplicate submission impossible without putting Redis on the
// correctness path:
//
//   1. Redis response cache - a retry of a finished request never reaches PG.
//   2. Redis SET NX lock    - sheds a thundering herd of retries at peak
//                             before any of them takes a DB connection.
//   3. Postgres UNIQUE      - the authority. Redis may evict or restart; the
//                             unique constraint means the database, not the
//                             application, rejects the second writer.
//
// If Redis is entirely down, layers 1 and 2 silently no-op and layer 3 still
// guarantees exactly-once. Availability degrades to "slower", never "wrong".

const CANONICAL_SORT = (value) => {
  if (Array.isArray(value)) return value.map(CANONICAL_SORT);
  if (value && typeof value === 'object') {
    return Object.keys(value).sort().reduce((acc, k) => {
      acc[k] = CANONICAL_SORT(value[k]);
      return acc;
    }, {});
  }
  return value;
};

const sha256 = (input) => crypto.createHash('sha256').update(input).digest('hex');

/** Stable hash of a request body, insensitive to key order. */
const fingerprint = (body) => sha256(JSON.stringify(CANONICAL_SORT(body ?? null)));

/**
 * Hash of what makes an order "the same order" from the customer's point of
 * view. Price is deliberately excluded - the server decides price, so a client
 * retrying with a stale price must still be recognised as a duplicate.
 */
const naturalFingerprint = ({ restaurant_id, customer_id, items, special_instructions }) => sha256(JSON.stringify({
  r: Number(restaurant_id),
  c: Number(customer_id),
  i: (Array.isArray(items) ? items : [])
    .map((it) => [String(it?.name ?? ''), Number(it?.quantity ?? 1)])
    .sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] < b[0] ? -1 : 1)),
  // Included deliberately: two orders that differ only in their instructions
  // are different orders, and collapsing them would lose the customer's note.
  s: special_instructions ?? null,
}));

const cacheKey = (scope, key) => `idem:done:${scope}:${key}`;
const lockKey = (scope, key) => `idem:lock:${scope}:${key}`;
const naturalMarkerKey = (scope, key) => `idem:nk:${scope}:${key}`;

// A request that loses the lock is a duplicate of one still in flight. Rather
// than immediately telling the caller to retry, wait briefly for the original
// to land and then return *its* result - a retrying client gets the order it
// asked for instead of an error it has to handle. Bounded so a slow original
// cannot pile up waiters.
const WAIT_ATTEMPTS = 8;
const WAIT_DELAY_MS = 75;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function pollFor(produce) {
  for (let attempt = 0; attempt < WAIT_ATTEMPTS; attempt += 1) {
    await sleep(WAIT_DELAY_MS);
    const value = await produce();
    if (value) return value;
  }
  return null;
}

const inFlight = () => new ApiError(409, 'A request with this Idempotency-Key is still in progress. Retry shortly.', {
  code: 'idempotency_in_progress',
  retryAfterSeconds: 1,
});

/**
 * Run `handler` at most once per (scope, idempotencyKey).
 *
 * @param {object}   opts
 * @param {import('knex')} opts.db
 * @param {string}   opts.scope             logical operation, e.g. 'POST /orders'
 * @param {string?}  opts.idempotencyKey    client-supplied key, if any
 * @param {object}   opts.requestBody       used for the replay-mismatch check
 * @param {string?}  opts.naturalKey        fallback identity when no key was sent
 * @param {number?}  opts.naturalWindowSeconds
 * @param {(trx) => Promise<{status:number, body:object, orderId?:number}>} opts.handler
 * @returns {Promise<{status:number, body:object, replayed:boolean, deduped:boolean, duplicateOf?:number}>}
 */
async function execute({
  db,
  scope,
  idempotencyKey,
  requestBody,
  naturalKey,
  naturalWindowSeconds = config.idempotency.naturalKeyWindowSeconds,
  handler,
}) {
  if (idempotencyKey) {
    return withKey({ db, scope, idempotencyKey, requestBody, handler });
  }
  return withNaturalKey({ db, scope, naturalKey, naturalWindowSeconds, handler });
}

async function withKey({ db, scope, idempotencyKey, requestBody, handler }) {
  const fp = fingerprint(requestBody);

  // --- Layer 1: cached completed response ---
  const cached = await redis.get(cacheKey(scope, idempotencyKey));
  if (cached) {
    const parsed = safeParse(cached);
    if (parsed) {
      assertSameRequest(parsed.fingerprint, fp);
      return { status: parsed.status, body: parsed.body, replayed: true, deduped: false };
    }
  }

  // --- Layer 2: shed concurrent retries before they cost a DB connection ---
  const lock = lockKey(scope, idempotencyKey);
  const gotLock = await redis.tryLock(lock, 30);
  if (!gotLock && redis.isReady()) {
    // Someone else is mid-flight with this key. Wait briefly for their response
    // to be cached and replay it, so the retry succeeds instead of 409ing.
    const raced = await pollFor(async () => safeParse(await redis.get(cacheKey(scope, idempotencyKey))));
    if (raced) {
      assertSameRequest(raced.fingerprint, fp);
      return { status: raced.status, body: raced.body, replayed: true, deduped: false };
    }
    throw inFlight();
  }

  try {
    // --- Layer 3: Postgres is the authority ---
    const result = await db.transaction(async (trx) => {
      const expiresAt = new Date(Date.now() + config.idempotency.ttlHours * 3600 * 1000);

      // Claim the key. A concurrent uncommitted claim of the same key makes
      // this block until that transaction resolves, then reports a conflict -
      // which is exactly the serialisation we want.
      const claimed = await trx('order_idempotency_keys')
        .insert({
          scope,
          idempotency_key: idempotencyKey,
          request_fingerprint: fp,
          state: 'in_progress',
          locked_at: trx.fn.now(),
          expires_at: expiresAt,
        })
        .onConflict(['scope', 'idempotency_key'])
        .ignore()
        .returning('id');

      if (claimed.length === 0) {
        // The key already exists and is committed: this is a replay.
        const existing = await trx('order_idempotency_keys')
          .where({ scope, idempotency_key: idempotencyKey })
          .first();

        if (!existing) throw inFlight(); // vanished mid-flight; safe to retry
        assertSameRequest(existing.request_fingerprint, fp);

        if (existing.state !== 'completed') throw inFlight();

        return {
          status: existing.response_status,
          body: existing.response_body,
          replayed: true,
          deduped: false,
        };
      }

      // We own the key - do the real work inside this same transaction, so the
      // order and its idempotency record commit atomically. There is no window
      // in which an order exists without its key recorded.
      const { status, body, orderId } = await handler(trx);

      await trx('order_idempotency_keys')
        .where({ scope, idempotency_key: idempotencyKey })
        .update({
          state: 'completed',
          response_status: status,
          response_body: body,
          order_id: orderId ?? null,
          updated_at: trx.fn.now(),
        });

      return { status, body, replayed: false, deduped: false };
    });

    if (!result.replayed) {
      await redis.setex(
        cacheKey(scope, idempotencyKey),
        config.idempotency.ttlHours * 3600,
        JSON.stringify({ status: result.status, body: result.body, fingerprint: fp }),
      );
    }
    return result;
  } finally {
    if (gotLock) await redis.unlock(lock);
  }
}

/**
 * No Idempotency-Key was sent. This is the common real-world case behind
 * "restaurants are reporting duplicate orders": a mobile client times out and
 * resubmits. We collapse an identical order from the same customer inside a
 * short window onto the original.
 *
 * Tradeoff, deliberately chosen: a customer who genuinely orders the exact same
 * items twice within the window gets the first order back instead of a second
 * one. That is far cheaper than a duplicate delivery, and the window is short
 * and configurable (DEDUP_WINDOW_SECONDS=0 disables it). Clients that send a
 * real Idempotency-Key never take this path.
 */
async function withNaturalKey({ db, scope, naturalKey, naturalWindowSeconds, handler }) {
  if (!naturalKey || naturalWindowSeconds <= 0) {
    const { status, body } = await db.transaction((trx) => handler(trx));
    return { status, body, replayed: false, deduped: false };
  }

  const marker = naturalMarkerKey(scope, naturalKey);
  const lock = lockKey(scope, `nk:${naturalKey}`);
  const gotLock = await redis.tryLock(lock, 15);

  if (!gotLock && redis.isReady()) {
    // An identical order is already being created. Wait for it and return that
    // order, which is what the retrying client actually wants.
    const existingId = await pollFor(() => redis.get(marker));
    if (existingId) {
      const existing = await db('orders').where('id', Number(existingId)).first();
      if (existing) {
        return {
          status: 200, body: existing, replayed: false, deduped: true, duplicateOf: existing.id,
        };
      }
    }
    throw inFlight();
  }

  try {
    const outcome = await db.transaction(async (trx) => {
      // Serialise same-fingerprint submissions even without Redis. hashtext is
      // stable within a major version, and a collision only costs us a brief
      // wait, never a wrong answer - the recency check below is exact.
      await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [naturalKey]);

      const since = new Date(Date.now() - naturalWindowSeconds * 1000);
      const existing = await trx('orders')
        .where('dedup_fingerprint', naturalKey)
        .where('created_at', '>=', since)
        .orderBy('created_at', 'desc')
        .first();

      if (existing) {
        return {
          status: 200,
          body: existing,
          replayed: false,
          deduped: true,
          duplicateOf: existing.id,
        };
      }

      const { status, body } = await handler(trx);
      return { status, body, replayed: false, deduped: false };
    });

    // Publish the order id so concurrent duplicates waiting on the lock can
    // return it. Best-effort: without Redis they fall back to the advisory
    // lock plus the recency check above, which is slower but equally correct.
    const createdId = outcome.body?.id;
    if (!outcome.deduped && createdId) {
      await redis.setex(marker, Math.max(naturalWindowSeconds, 1), String(createdId));
    }

    return outcome;
  } finally {
    if (gotLock) await redis.unlock(lock);
  }
}

function assertSameRequest(storedFingerprint, currentFingerprint) {
  if (storedFingerprint && storedFingerprint !== currentFingerprint) {
    throw new ApiError(422,
      'This Idempotency-Key was already used with a different request body.',
      { code: 'idempotency_key_reuse' });
  }
}

const safeParse = (raw) => {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
};

/** Housekeeping: drop expired keys. Safe to call from a cron or on boot. */
async function purgeExpired(db) {
  return db('order_idempotency_keys').where('expires_at', '<', new Date()).del();
}

module.exports = { execute, fingerprint, naturalFingerprint, purgeExpired };
