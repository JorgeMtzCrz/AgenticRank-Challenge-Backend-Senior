/**
 * Creates the order_idempotency_keys table for duplicate order prevention.
 * Stores SHA-256 hashes of order payloads to detect identical requests
 * within a configurable time window.
 */
exports.up = function (knex) {
  return knex.schema.createTable('order_idempotency_keys', (table) => {
    table.increments('id').primary();
    table.string('idempotency_hash', 64).notNullable().unique();
    table
      .integer('order_id')
      .unsigned()
      .notNullable()
      .references('id')
      .inTable('orders')
      .onDelete('CASCADE');
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());

    table.index(['idempotency_hash', 'created_at']);
  });
};

exports.down = function (knex) {
  return knex.schema.dropTableIfExists('order_idempotency_keys');
};
