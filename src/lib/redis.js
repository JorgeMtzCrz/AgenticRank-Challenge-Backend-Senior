const Redis = require('ioredis');
const config = require('../config');

// Redis is an accelerator here, never a dependency. Every helper below returns
// a miss/no-op instead of throwing when Redis is unreachable, so a Redis
// outage degrades latency but never availability. Correctness for idempotency
// lives in Postgres (see lib/idempotency.js).

let client = null;
let warned = false;

function getClient() {
  if (client) return client;

  client = new Redis(config.redisUrl, {
    lazyConnect: true,
    enableOfflineQueue: false, // fail fast instead of buffering during an outage
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    retryStrategy: (times) => Math.min(times * 500, 5000),
  });

  client.on('error', (err) => {
    if (!warned) {
      console.warn(`[redis] unavailable (${err.message}) - continuing without cache`);
      warned = true;
    }
  });
  client.on('ready', () => {
    warned = false;
    console.log('[redis] connected');
  });

  client.connect().catch(() => { /* handled by the error listener */ });
  return client;
}

const isReady = () => Boolean(client && client.status === 'ready');

async function safe(op, fallback = null) {
  const c = getClient();
  if (!isReady()) return fallback;
  try {
    return await op(c);
  } catch {
    return fallback;
  }
}

module.exports = {
  getClient,
  isReady,

  get: (key) => safe((c) => c.get(key)),

  setex: (key, ttlSeconds, value) => safe((c) => c.set(key, value, 'EX', ttlSeconds)),

  del: (...keys) => safe((c) => (keys.length ? c.del(...keys) : 0), 0),

  /**
   * Best-effort distributed lock. Returns true only when this caller acquired
   * it. A false from an unreachable Redis is indistinguishable from a taken
   * lock, so callers must treat `false` as "fall through to Postgres", never
   * as proof a duplicate exists.
   */
  tryLock: async (key, ttlSeconds) => {
    const res = await safe((c) => c.set(key, '1', 'EX', ttlSeconds, 'NX'));
    return res === 'OK';
  },

  unlock: (key) => safe((c) => c.del(key), 0),

  /** Delete every key matching a pattern, using SCAN so we never block Redis. */
  delByPattern: async (pattern) => safe(async (c) => {
    let cursor = '0';
    let removed = 0;
    do {
      const [next, keys] = await c.scan(cursor, 'MATCH', pattern, 'COUNT', 200);
      cursor = next;
      if (keys.length) removed += await c.del(...keys);
    } while (cursor !== '0');
    return removed;
  }, 0),

  quit: async () => {
    if (!client) return;
    try { await client.quit(); } catch { /* already gone */ }
    client = null;
  },
};
