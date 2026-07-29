const { MENU_ITEMS, categoryFor } = require('../lib/menuCatalog');

// Seeds the two tables the README documented but the schema never had.
// Runs after 001, which has already inserted restaurants, customers and orders.

const REVIEW_COMMENTS = {
  5: ['Fast delivery, food was perfect.', 'Best in the neighbourhood.', 'Arrived hot, great portions.'],
  4: ['Good food, slightly late.', 'Solid as always.', 'Tasty, would order again.'],
  3: ['Food was fine, delivery slow.', 'Average. Nothing special.', 'Order was missing napkins.'],
  2: ['Arrived cold.', 'Wrong item included.', 'Took much longer than promised.'],
  1: ['Never arrived on time and food was cold.', 'Wrong order entirely.'],
};

const randomEl = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Ratings skewed positive, roughly matching the seeded restaurant ratings.
const weightedRating = () => {
  const roll = Math.random();
  if (roll < 0.45) return 5;
  if (roll < 0.75) return 4;
  if (roll < 0.9) return 3;
  if (roll < 0.97) return 2;
  return 1;
};

exports.seed = async function (knex) {
  await knex('reviews').del();
  await knex('menu_items').del();

  const restaurants = await knex('restaurants').select('id', 'cuisine');

  // --- menu_items -----------------------------------------------------------
  const menuRows = [];
  for (const restaurant of restaurants) {
    const catalog = MENU_ITEMS[restaurant.cuisine] || [];
    for (const item of catalog) {
      menuRows.push({
        restaurant_id: restaurant.id,
        name: item.name,
        category: categoryFor(item.name),
        price: item.price,
        // A couple of items per platform are out of stock, so the
        // item_unavailable path is exercisable against seeded data.
        is_available: Math.random() > 0.03,
      });
    }
  }
  if (menuRows.length) await knex('menu_items').insert(menuRows);

  // --- reviews --------------------------------------------------------------
  // Only delivered orders can be reviewed, and only once each (enforced by the
  // unique index on reviews.order_id).
  const delivered = await knex('orders')
    .where('status', 'delivered')
    .select('id', 'restaurant_id', 'customer_id', 'delivered_at');

  const reviewRows = delivered
    .filter(() => Math.random() < 0.35) // not everyone leaves a review
    .map((order) => {
      const rating = weightedRating();
      const createdAt = order.delivered_at
        ? new Date(new Date(order.delivered_at).getTime() + 3600 * 1000)
        : new Date();
      return {
        restaurant_id: order.restaurant_id,
        customer_id: order.customer_id,
        order_id: order.id,
        rating,
        comment: Math.random() < 0.8 ? randomEl(REVIEW_COMMENTS[rating]) : null,
        created_at: createdAt,
        updated_at: createdAt,
      };
    });

  for (let i = 0; i < reviewRows.length; i += 500) {
    await knex('reviews').insert(reviewRows.slice(i, i + 500));
  }

  // --- keep restaurants.rating consistent with the reviews we just wrote -----
  // Otherwise the column and the analytics average would disagree.
  await knex.raw(`
    UPDATE restaurants r
    SET rating = ROUND(sub.avg_rating::numeric, 1)
    FROM (SELECT restaurant_id, AVG(rating) AS avg_rating FROM reviews GROUP BY restaurant_id) sub
    WHERE r.id = sub.restaurant_id
  `);

  console.log(`Seeded: ${menuRows.length} menu items, ${reviewRows.length} reviews`);
};
