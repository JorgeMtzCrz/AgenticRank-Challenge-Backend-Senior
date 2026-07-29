// The initial migration created no indexes at all. Postgres does not index
// foreign keys automatically, so every order list, filter, join and analytics
// aggregate was a sequential scan over the whole orders table - the direct
// cause of the peak-hour latency spike.
//
// Composite indexes are declared ascending: Postgres scans a btree backwards
// just as cheaply, so (status, created_at, id) also serves
// ORDER BY created_at DESC, id DESC.

exports.up = async function (knex) {
  await knex.schema.alterTable('orders', (table) => {
    table.index(['created_at', 'id'], 'orders_created_at_id_idx');
    table.index(['status', 'created_at', 'id'], 'orders_status_created_at_id_idx');
    table.index('restaurant_id', 'orders_restaurant_id_idx');
    table.index('customer_id', 'orders_customer_id_idx');
    table.index('rider_id', 'orders_rider_id_idx');
  });

  await knex.schema.alterTable('riders', (table) => {
    // Backs the "find an available rider" lookup during status transitions.
    table.index('status', 'riders_status_idx');
  });

  await knex.schema.alterTable('restaurants', (table) => {
    table.index('name', 'restaurants_name_idx');
    table.index('cuisine', 'restaurants_cuisine_idx');
    table.index('is_active', 'restaurants_is_active_idx');
  });

  await knex.schema.alterTable('customers', (table) => {
    table.index('name', 'customers_name_idx');
  });

  // Partial index for the rider "active delivery" lookup, which only ever
  // targets in-flight statuses.
  await knex.raw(`
    CREATE INDEX orders_active_delivery_idx ON orders (rider_id)
    WHERE status IN ('confirmed', 'preparing', 'picked_up')
  `);
};

exports.down = async function (knex) {
  await knex.raw('DROP INDEX IF EXISTS orders_active_delivery_idx');
  await knex.schema.alterTable('customers', (t) => t.dropIndex([], 'customers_name_idx'));
  await knex.schema.alterTable('restaurants', (t) => {
    t.dropIndex([], 'restaurants_name_idx');
    t.dropIndex([], 'restaurants_cuisine_idx');
    t.dropIndex([], 'restaurants_is_active_idx');
  });
  await knex.schema.alterTable('riders', (t) => t.dropIndex([], 'riders_status_idx'));
  await knex.schema.alterTable('orders', (t) => {
    t.dropIndex([], 'orders_created_at_id_idx');
    t.dropIndex([], 'orders_status_created_at_id_idx');
    t.dropIndex([], 'orders_restaurant_id_idx');
    t.dropIndex([], 'orders_customer_id_idx');
    t.dropIndex([], 'orders_rider_id_idx');
  });
};
