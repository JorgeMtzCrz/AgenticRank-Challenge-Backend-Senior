const config = require('../config');
const { ApiError } = require('./errors');

// POST /orders used to compute the total from `item.price` in the request body:
//
//   const subtotal = items.reduce((s, i) => s + (i.price * (i.quantity || 1)), 0);
//
// so any caller could buy a real $8.99 item for $0.01 (verified: the forged
// request returned a $3.00 order). Price now comes only from menu_items, and
// the client's `price` field is ignored entirely.

const MAX_QUANTITY = 50;
const MAX_DISTINCT_ITEMS = 50;

/** Round to cents without float drift (0.1 + 0.2 style errors on money). */
const toCents = (n) => Math.round(Number(n) * 100);
const fromCents = (c) => (c / 100).toFixed(2);

function validateItemsShape(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'Missing required field: items must be a non-empty array.', {
      code: 'invalid_items',
    });
  }
  if (items.length > MAX_DISTINCT_ITEMS) {
    throw new ApiError(400, `Too many distinct items (maximum ${MAX_DISTINCT_ITEMS}).`, {
      code: 'too_many_items',
    });
  }

  return items.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new ApiError(400, `items[${index}] must be an object.`, { code: 'invalid_items' });
    }
    if (typeof item.name !== 'string' || !item.name.trim()) {
      throw new ApiError(400, `items[${index}].name is required.`, { code: 'invalid_item_name' });
    }
    const quantity = item.quantity === undefined ? 1 : Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      throw new ApiError(400,
        `items[${index}].quantity must be an integer between 1 and ${MAX_QUANTITY}.`,
        { code: 'invalid_item_quantity' });
    }
    return { name: item.name.trim(), quantity };
  });
}

/**
 * Reprice a client's item list against the restaurant's authoritative menu.
 * Runs inside the caller's transaction so the price cannot change underneath
 * the order being written.
 */
async function priceOrder(trx, restaurantId, rawItems) {
  const requested = validateItemsShape(rawItems);

  // Collapse duplicate lines for the same item into one, so quantities cannot
  // be split to dodge the per-line cap.
  const merged = new Map();
  for (const { name, quantity } of requested) {
    merged.set(name, (merged.get(name) || 0) + quantity);
  }
  for (const [name, quantity] of merged) {
    if (quantity > MAX_QUANTITY) {
      throw new ApiError(400, `Total quantity for "${name}" exceeds ${MAX_QUANTITY}.`, {
        code: 'invalid_item_quantity',
      });
    }
  }

  const names = [...merged.keys()];
  const menu = await trx('menu_items')
    .where('restaurant_id', restaurantId)
    .whereIn('name', names)
    .select('name', 'price', 'is_available');

  const byName = new Map(menu.map((m) => [m.name, m]));

  const unknown = names.filter((n) => !byName.has(n));
  if (unknown.length) {
    throw new ApiError(400, `Not on this restaurant's menu: ${unknown.join(', ')}.`, {
      code: 'unknown_menu_item',
      items: unknown,
    });
  }

  const unavailable = names.filter((n) => byName.get(n).is_available === false);
  if (unavailable.length) {
    throw new ApiError(409, `Currently unavailable: ${unavailable.join(', ')}.`, {
      code: 'item_unavailable',
      items: unavailable,
    });
  }

  let subtotalCents = 0;
  const pricedItems = names.map((name) => {
    const quantity = merged.get(name);
    const unitCents = toCents(byName.get(name).price);
    subtotalCents += unitCents * quantity;
    return { name, quantity, price: Number(fromCents(unitCents)) };
  });

  const deliveryFeeCents = toCents(config.orderDefaults.deliveryFee);

  return {
    items: pricedItems,
    subtotal: fromCents(subtotalCents),
    delivery_fee: fromCents(deliveryFeeCents),
    total: fromCents(subtotalCents + deliveryFeeCents),
  };
}

module.exports = { priceOrder, validateItemsShape, MAX_QUANTITY, MAX_DISTINCT_ITEMS };
