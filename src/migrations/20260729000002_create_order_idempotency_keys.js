// Durable half of the idempotency service.
//
// Redis is the fast path, but it can evict keys or restart, and losing an
// idempotency record means creating a duplicate order. So Postgres holds the
// authoritative record and the UNIQUE(scope, idempotency_key) constraint is
// what actually makes concurrent duplicate submissions impossible - the
// database rejects the second writer rather than the application racing it.

exports.up = async function (knex) {
  await knex.schema.createTable('order_idempotency_keys', (table) => {
    table.bigIncrements('id').primary();

    // Scope keeps keys from colliding across endpoints, and prevents one
    // customer's key from shadowing another's.
    table.string('scope', 64).notNullable();
    table.string('idempotency_key', 255).notNullable();

    // sha256 of the canonical request body. A key replayed with a different
    // body is a client bug, answered with 422 rather than the wrong order.
    table.string('request_fingerprint', 64).notNullable();

    table.string('state', 16).notNullable().defaultTo('in_progress'); // in_progress | completed

    // The original response, replayed verbatim so a retry is indistinguishable
    // from the first call.
    table.integer('response_status');
    table.jsonb('response_body');

    table.integer('order_id').unsigned().references('id').inTable('orders').onDelete('SET NULL');

    table.timestamp('locked_at');
    table.timestamp('expires_at').notNullable();
    table.timestamps(true, true);

    table.unique(['scope', 'idempotency_key'], { indexName: 'order_idem_scope_key_uniq' });
    table.index('expires_at', 'order_idem_expires_at_idx');
  });

  // Fingerprint of (customer, restaurant, items) for requests that arrive with
  // no Idempotency-Key at all - the common case when a mobile client retries a
  // timed-out POST. Lets us collapse an identical re-submission inside a short
  // window onto the original order.
  await knex.schema.alterTable('orders', (table) => {
    table.string('dedup_fingerprint', 64).nullable();
  });
  await knex.raw(`
    CREATE INDEX orders_dedup_fingerprint_idx
    ON orders (dedup_fingerprint, created_at DESC)
    WHERE dedup_fingerprint IS NOT NULL
  `);
};

exports.down = async function (knex) {
  await knex.raw('DROP INDEX IF EXISTS orders_dedup_fingerprint_idx');
  await knex.schema.alterTable('orders', (table) => table.dropColumn('dedup_fingerprint'));
  await knex.schema.dropTableIfExists('order_idempotency_keys');
};
