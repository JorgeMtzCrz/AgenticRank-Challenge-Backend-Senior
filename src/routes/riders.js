const express = require('express');
const router = express.Router();
const db = require('../models/db');

const { ApiError, asyncHandler } = require('../lib/errors');
const { parsePagination, buildMeta } = require('../lib/pagination');
const { parseId } = require('../lib/params');
const { parseItems } = require('../lib/orderQueries');

const RIDER_STATUSES = ['available', 'on_delivery', 'offline'];

// GET /riders - list riders
router.get('/', asyncHandler(async (req, res) => {
  const { status } = req.query;
  const { page, limit, offset } = parsePagination(req.query);

  if (status && !RIDER_STATUSES.includes(status)) {
    throw new ApiError(400, `Invalid status. Must be one of: ${RIDER_STATUSES.join(', ')}`, {
      code: 'invalid_status_filter',
    });
  }

  const filtered = () => {
    const q = db('riders');
    if (status) q.where('status', status);
    return q;
  };

  const rows = await filtered()
    .orderBy([{ column: 'name', order: 'asc' }, { column: 'id', order: 'asc' }])
    .limit(limit)
    .offset(offset);

  const [{ count }] = await filtered().count('* as count');

  res.json({ data: rows, pagination: buildMeta({ page, limit, total: Number(count) }) });
}));

// GET /riders/:id - rider with their active delivery
router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);

  const rider = await db('riders').where('id', id).first();
  if (!rider) throw new ApiError(404, 'Rider not found', { code: 'rider_not_found' });

  // Backed by the partial index orders_active_delivery_idx.
  const activeDelivery = await db('orders as o')
    .leftJoin('restaurants as r', 'r.id', 'o.restaurant_id')
    .where('o.rider_id', rider.id)
    .whereIn('o.status', ['confirmed', 'preparing', 'picked_up'])
    .orderBy([{ column: 'o.created_at', order: 'desc' }, { column: 'o.id', order: 'desc' }])
    .select('o.*', 'r.name as restaurant_name', 'r.cuisine as restaurant_cuisine')
    .first();

  const active = activeDelivery ? (() => {
    const { restaurant_name, restaurant_cuisine, dedup_fingerprint, ...order } = activeDelivery;
    return {
      ...order,
      items: parseItems(order.items),
      restaurant: order.restaurant_id
        ? { id: order.restaurant_id, name: restaurant_name, cuisine: restaurant_cuisine }
        : null,
    };
  })() : null;

  res.json({ ...rider, active_delivery: active });
}));

module.exports = router;
