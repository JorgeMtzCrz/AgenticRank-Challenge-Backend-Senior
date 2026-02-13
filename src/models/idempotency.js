const crypto = require('crypto');

const DEFAULT_WINDOW_MINUTES = 5;

/**
 * Computes a deterministic SHA-256 hash for an order payload.
 * Used as an idempotency key to detect duplicate order submissions.
 *
 * Normalizes the payload by mapping items to their relevant fields
 * and coercing missing special_instructions to null, so that identical
 * business intent always produces the same hash.
 *
 * @param {Object} orderPayload - The order data to hash.
 * @param {number} orderPayload.restaurantId - Restaurant identifier.
 * @param {number} orderPayload.customerId - Customer identifier.
 * @param {Array<Object>} orderPayload.items - Array of order items, each with name, price, and quantity.
 * @param {string|null} orderPayload.specialInstructions - Optional special instructions.
 * @returns {string} 64-character hexadecimal SHA-256 hash.
 */
function computeIdempotencyHash({ restaurantId, customerId, items, specialInstructions }) {
  const canonical = {
    restaurantId,
    customerId,
    items: items.map((item) => ({
      name: item.name,
      price: item.price,
      quantity: item.quantity,
    })),
    specialInstructions: specialInstructions || null,
  };

  const canonicalJson = JSON.stringify(canonical);

  return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

/**
 * Searches for an existing order by its idempotency hash within a time window.
 * Uses a FOR UPDATE row lock to prevent race conditions where concurrent
 * identical requests could both pass the check before either inserts.
 *
 * @param {Object} trx - Knex transaction object.
 * @param {string} hash - The idempotency hash to search for.
 * @param {number} [windowMinutes=5] - Time window in minutes for deduplication.
 * @returns {Promise<Object|null>} The existing order entity, or null if no match is found.
 */
async function findExistingOrderByHash(trx, hash, windowMinutes = DEFAULT_WINDOW_MINUTES) {
  const idempotencyRecord = await trx('order_idempotency_keys')
    .where('idempotency_hash', hash)
    .where('created_at', '>', trx.raw(`NOW() - INTERVAL '${windowMinutes} minutes'`))
    .forUpdate()
    .first();

  if (!idempotencyRecord) {
    return null;
  }

  const order = await trx('orders')
    .where('id', idempotencyRecord.order_id)
    .first();

  return order;
}

/**
 * Records an idempotency key for a newly created order.
 * Links the hash to the order so that subsequent identical requests
 * within the time window can return the same order instead of creating a duplicate.
 *
 * @param {Object} trx - Knex transaction object.
 * @param {string} hash - The idempotency hash.
 * @param {number} orderId - The ID of the created order entity.
 * @returns {Promise<void>}
 */
async function recordIdempotencyKey(trx, hash, orderId) {
  await trx('order_idempotency_keys').insert({
    idempotency_hash: hash,
    order_id: orderId,
  });
}

module.exports = {
  computeIdempotencyHash,
  findExistingOrderByHash,
  recordIdempotencyKey,
};
