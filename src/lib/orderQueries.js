const { canSeePii } = require('../middleware/auth');

// One query, three LEFT JOINs, no per-row lookups.
//
// The old handler ran `1 + 3N` queries: one list query plus a restaurant, rider
// and customer fetch for every single row. At limit=100 that measured 256
// queries; the (previously uncapped) limit=100000 measured ~27,000 queries and
// 20s. All three joins are many-to-one, so they cannot multiply rows - which is
// why this is safe where a naive join to a one-to-many table like `reviews`
// would silently duplicate every order.
const ORDER_COLUMNS = [
  'o.*',
  'r.name as restaurant_name',
  'r.cuisine as restaurant_cuisine',
  'r.phone as restaurant_phone',
  'rd.name as rider_name',
  'rd.vehicle_type as rider_vehicle_type',
  'rd.phone as rider_phone',
  'c.name as customer_name',
  'c.email as customer_email',
  'c.phone as customer_phone',
];

const withRelations = (queryBuilder) => queryBuilder
  .leftJoin('restaurants as r', 'r.id', 'o.restaurant_id')
  .leftJoin('riders as rd', 'rd.id', 'o.rider_id')
  .leftJoin('customers as c', 'c.id', 'o.customer_id');

/** jsonb comes back parsed; tolerate a text column or malformed row instead of 500ing. */
function parseItems(items) {
  if (items == null) return [];
  if (typeof items !== 'string') return items;
  try {
    return JSON.parse(items);
  } catch {
    return [];
  }
}

/** Flatten the joined row back into the nested shape the API returns. */
function shapeOrder(row, { detailed = false, user = null } = {}) {
  if (!row) return null;

  const {
    restaurant_name, restaurant_cuisine, restaurant_phone,
    rider_name, rider_vehicle_type, rider_phone,
    customer_name, customer_email, customer_phone,
    dedup_fingerprint, // internal, never exposed
    ...order
  } = row;

  const pii = canSeePii(user);

  return {
    ...order,
    items: parseItems(order.items),
    restaurant: order.restaurant_id ? {
      id: order.restaurant_id,
      name: restaurant_name,
      cuisine: restaurant_cuisine,
      ...(detailed ? { phone: restaurant_phone } : {}),
    } : null,
    rider: order.rider_id ? {
      id: order.rider_id,
      name: rider_name,
      vehicle_type: rider_vehicle_type,
      ...(detailed ? { phone: rider_phone } : {}),
    } : null,
    customer: order.customer_id ? {
      id: order.customer_id,
      name: customer_name,
      ...(pii ? { email: customer_email } : {}),
      ...(detailed && pii ? { phone: customer_phone } : {}),
    } : null,
  };
}

module.exports = { ORDER_COLUMNS, withRelations, shapeOrder, parseItems };
