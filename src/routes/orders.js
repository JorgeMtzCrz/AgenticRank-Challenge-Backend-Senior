const express = require('express');
const router = express.Router();
const db = require('../models/db');

const { ApiError, asyncHandler } = require('../lib/errors');
const { parsePagination, buildMeta } = require('../lib/pagination');
const { parseId, optionalId } = require('../lib/params');
const { ORDER_COLUMNS, withRelations, shapeOrder } = require('../lib/orderQueries');
const { priceOrder } = require('../lib/pricing');
const orderState = require('../lib/orderState');
const idempotency = require('../lib/idempotency');
const cache = require('../lib/cache');
const { assertCanAccessCustomer, scopeToCaller } = require('../middleware/auth');

const IDEMPOTENCY_SCOPE = 'POST /orders';

/** Filters shared by the list query and its count, so the two cannot drift. */
function applyOrderFilters(query, req) {
  const { status, restaurant_id, customer_id, rider_id } = req.query;

  if (status) {
    if (!orderState.isValidStatus(status)) {
      throw new ApiError(400,
        `Invalid status filter. Must be one of: ${orderState.STATUSES.join(', ')}`,
        { code: 'invalid_status_filter' });
    }
    query.where('o.status', status);
  }

  const restaurantId = optionalId(restaurant_id, 'restaurant_id');
  if (restaurantId) query.where('o.restaurant_id', restaurantId);

  const customerId = optionalId(customer_id, 'customer_id');
  if (customerId) {
    assertCanAccessCustomer(req.user, customerId);
    query.where('o.customer_id', customerId);
  }

  const riderId = optionalId(rider_id, 'rider_id');
  if (riderId) query.where('o.rider_id', riderId);

  // A customer may only ever see their own orders.
  return scopeToCaller(query, req.user);
}

// GET /orders - list orders with restaurant, rider and customer info
router.get('/', asyncHandler(async (req, res) => {
  const { page, limit, offset } = parsePagination(req.query);

  const rows = await applyOrderFilters(withRelations(db('orders as o')), req)
    .select(ORDER_COLUMNS)
    // created_at alone is not unique, so it cannot define a total order: rows
    // sharing a timestamp could shuffle between pages and appear twice. The id
    // tiebreaker makes the ordering deterministic.
    .orderBy([{ column: 'o.created_at', order: 'desc' }, { column: 'o.id', order: 'desc' }])
    .limit(limit)
    .offset(offset);

  // The count previously ignored every filter, so ?status=delivered reported
  // the size of the whole table.
  const [{ count }] = await applyOrderFilters(db('orders as o'), req).count('* as count');

  res.json({
    data: rows.map((row) => shapeOrder(row, { user: req.user })),
    pagination: buildMeta({ page, limit, total: Number(count) }),
  });
}));

// GET /orders/:id - full order detail
router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);

  const row = await withRelations(db('orders as o'))
    .where('o.id', id)
    .select(ORDER_COLUMNS)
    .first();

  if (!row) throw new ApiError(404, 'Order not found', { code: 'order_not_found' });
  assertCanAccessCustomer(req.user, row.customer_id);

  res.json(shapeOrder(row, { detailed: true, user: req.user }));
}));

// POST /orders - create an order, at most once per Idempotency-Key
router.post('/', asyncHandler(async (req, res) => {
  const { restaurant_id, customer_id, items, special_instructions } = req.body || {};

  const restaurantId = parseId(restaurant_id, 'restaurant_id');
  const customerId = parseId(customer_id, 'customer_id');
  assertCanAccessCustomer(req.user, customerId);

  if (special_instructions !== undefined && special_instructions !== null) {
    if (typeof special_instructions !== 'string' || special_instructions.length > 500) {
      throw new ApiError(400, 'special_instructions must be a string of at most 500 characters.', {
        code: 'invalid_special_instructions',
      });
    }
  }

  const idempotencyKey = req.get('Idempotency-Key') || req.get('X-Idempotency-Key') || null;
  if (idempotencyKey && idempotencyKey.length > 255) {
    throw new ApiError(400, 'Idempotency-Key must be at most 255 characters.', {
      code: 'invalid_idempotency_key',
    });
  }

  const naturalKey = idempotency.naturalFingerprint({
    restaurant_id: restaurantId,
    customer_id: customerId,
    items,
    special_instructions: special_instructions || null,
  });

  const outcome = await idempotency.execute({
    db,
    scope: IDEMPOTENCY_SCOPE,
    idempotencyKey,
    requestBody: req.body,
    naturalKey,
    handler: async (trx) => {
      const restaurant = await trx('restaurants').where('id', restaurantId).first();
      if (!restaurant) throw new ApiError(404, 'Restaurant not found', { code: 'restaurant_not_found' });
      if (!restaurant.is_active) {
        throw new ApiError(409, 'Restaurant is currently not accepting orders', {
          code: 'restaurant_inactive',
        });
      }

      const customer = await trx('customers').where('id', customerId).first();
      if (!customer) throw new ApiError(404, 'Customer not found', { code: 'customer_not_found' });

      // Prices come from menu_items, never from the request body.
      const priced = await priceOrder(trx, restaurantId, items);

      const [created] = await trx('orders').insert({
        restaurant_id: restaurantId,
        customer_id: customerId,
        items: JSON.stringify(priced.items),
        subtotal: priced.subtotal,
        delivery_fee: priced.delivery_fee,
        total: priced.total,
        special_instructions: special_instructions || null,
        status: 'pending',
        dedup_fingerprint: naturalKey,
      }).returning('*');

      return { status: 201, body: created, orderId: created.id };
    },
  });

  if (outcome.replayed) res.set('Idempotent-Replay', 'true');
  if (outcome.deduped) res.set('X-Duplicate-Of', String(outcome.duplicateOf));
  if (!outcome.replayed && !outcome.deduped) await cache.invalidateAnalytics();

  const body = outcome.body;
  res.status(outcome.status).json({
    ...body,
    items: typeof body.items === 'string' ? JSON.parse(body.items) : body.items,
  });
}));

// PATCH /orders/:id/status - advance an order through its lifecycle
router.patch('/:id/status', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const { status } = req.body || {};

  if (!status) {
    throw new ApiError(400,
      `Invalid status. Must be one of: ${orderState.STATUSES.join(', ')}`,
      { code: 'invalid_status' });
  }

  const updated = await db.transaction(async (trx) => {
    // Lock the order for the duration of the transition so two concurrent
    // PATCHes cannot both read the same "before" state.
    const order = await trx('orders').where('id', id).forUpdate().first();
    if (!order) throw new ApiError(404, 'Order not found', { code: 'order_not_found' });

    assertCanAccessCustomer(req.user, order.customer_id);
    orderState.assertTransition(order.status, status);

    const updates = { status, updated_at: trx.fn.now() };
    const stamp = orderState.TIMESTAMP_FOR[status];
    if (stamp) updates[stamp] = trx.fn.now();

    if (status === 'confirmed' && !order.rider_id) {
      // The old code read an available rider and then updated it with no lock,
      // so concurrent confirmations handed the same rider several orders.
      // SKIP LOCKED lets each transaction claim a *different* free rider
      // instead of queueing on the same row.
      const claimed = await trx('riders')
        .where('status', 'available')
        .orderBy('id')
        .limit(1)
        .forUpdate()
        .skipLocked()
        .first();

      if (claimed) {
        updates.rider_id = claimed.id;
        await trx('riders').where('id', claimed.id).update({
          status: 'on_delivery',
          updated_at: trx.fn.now(),
        });
      }
      // No rider free: the order still advances and is picked up by the next
      // assignment sweep rather than failing the customer's request.
    }

    if ((status === 'delivered' || status === 'cancelled') && order.rider_id) {
      await trx('riders').where('id', order.rider_id).update({
        status: 'available',
        updated_at: trx.fn.now(),
      });
    }

    const [row] = await trx('orders').where('id', id).update(updates).returning('*');
    return row;
  });

  await cache.invalidateAnalytics();

  res.json({
    ...updated,
    items: typeof updated.items === 'string' ? JSON.parse(updated.items) : updated.items,
  });
}));

// DELETE /orders/:id - documented in the README but never implemented
router.delete('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);

  await db.transaction(async (trx) => {
    const order = await trx('orders').where('id', id).forUpdate().first();
    if (!order) throw new ApiError(404, 'Order not found', { code: 'order_not_found' });

    assertCanAccessCustomer(req.user, order.customer_id);

    // An order already being prepared or delivered is a financial and
    // operational record; deleting it would strand a rider and lose history.
    if (!['pending', 'cancelled'].includes(order.status)) {
      throw new ApiError(409,
        `Cannot delete an order with status ${order.status}. Cancel it first.`,
        { code: 'order_not_deletable', order_status: order.status });
    }

    if (order.rider_id) {
      await trx('riders').where('id', order.rider_id).update({
        status: 'available',
        updated_at: trx.fn.now(),
      });
    }

    // Drop the idempotency record too, otherwise the key would replay a
    // response referring to an order that no longer exists.
    await trx('order_idempotency_keys').where('order_id', id).del();
    await trx('orders').where('id', id).del();
  });

  await cache.invalidateAnalytics();
  res.status(204).send();
}));

module.exports = router;
