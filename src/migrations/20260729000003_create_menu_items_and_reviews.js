// The README documents `menu_items` and `reviews` tables plus the endpoints
// that read them, but the initial migration never created either. menu_items
// is also a prerequisite for correct pricing: POST /orders currently trusts
// whatever price the client sends, so the server needs an authoritative price
// list to reprice against.

exports.up = async function (knex) {
  await knex.schema.createTable('menu_items', (table) => {
    table.increments('id').primary();
    table.integer('restaurant_id').unsigned().notNullable()
      .references('id').inTable('restaurants').onDelete('CASCADE');
    table.string('name').notNullable();
    table.string('category');
    table.decimal('price', 10, 2).notNullable();
    table.boolean('is_available').notNullable().defaultTo(true);
    table.timestamps(true, true);

    // Pricing looks items up by (restaurant, name), so that pair must be unique
    // or repricing would be ambiguous.
    table.unique(['restaurant_id', 'name'], { indexName: 'menu_items_restaurant_name_uniq' });
    table.index('restaurant_id', 'menu_items_restaurant_id_idx');
  });

  await knex.schema.createTable('reviews', (table) => {
    table.increments('id').primary();
    table.integer('restaurant_id').unsigned().notNullable()
      .references('id').inTable('restaurants').onDelete('CASCADE');
    table.integer('customer_id').unsigned().references('id').inTable('customers').onDelete('SET NULL');
    table.integer('order_id').unsigned().references('id').inTable('orders').onDelete('SET NULL');
    table.integer('rating').notNullable();
    table.text('comment');
    table.timestamps(true, true);

    table.index('restaurant_id', 'reviews_restaurant_id_idx');
    table.index('customer_id', 'reviews_customer_id_idx');
    // One review per order.
    table.unique(['order_id'], { indexName: 'reviews_order_id_uniq' });
  });

  await knex.raw('ALTER TABLE reviews ADD CONSTRAINT reviews_rating_range CHECK (rating BETWEEN 1 AND 5)');

  // Guard the order status vocabulary at the database level too, so a bad
  // deploy cannot write a status the state machine does not know about.
  await knex.raw(`
    ALTER TABLE orders ADD CONSTRAINT orders_status_check
    CHECK (status IN ('pending','confirmed','preparing','picked_up','delivered','cancelled'))
  `);
};

exports.down = async function (knex) {
  await knex.raw('ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check');
  await knex.schema.dropTableIfExists('reviews');
  await knex.schema.dropTableIfExists('menu_items');
};
