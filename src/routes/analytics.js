const express = require('express');
const router = express.Router();
const db = require('../models/db');
const config = require('../config');

const { ApiError, asyncHandler } = require('../lib/errors');
const { parseId } = require('../lib/params');
const cache = require('../lib/cache');

// Documented in the README, including "Redis caching is enabled for ... the
// analytics endpoints" - but neither the endpoints nor the caching existed.
//
// These are aggregate scans, so they are the most expensive reads in the API and
// the best caching candidates. Every figure below comes from one grouped query
// rather than a per-status or per-restaurant loop.

const REVENUE_STATUSES = ['confirmed', 'preparing', 'picked_up', 'delivered'];

const round2 = (n) => Number((Number(n) || 0).toFixed(2));

/** Orders grouped by status, expanded into a complete map (zeros included). */
async function statusBreakdown(builder) {
  const rows = await builder.select('status').count('* as count').groupBy('status');
  const base = {
    pending: 0, confirmed: 0, preparing: 0, picked_up: 0, delivered: 0, cancelled: 0,
  };
  for (const row of rows) base[row.status] = Number(row.count);
  return base;
}

// GET /analytics/restaurants/:id - per-restaurant performance
router.get('/restaurants/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const key = cache.keyFor('analytics', { restaurant: id });

  const payload = await cache.readThrough(res, key, config.cache.analyticsTtlSeconds, async () => {
    const restaurant = await db('restaurants').where('id', id).first();
    if (!restaurant) throw new ApiError(404, 'Restaurant not found', { code: 'restaurant_not_found' });

    const byStatus = await statusBreakdown(db('orders').where('restaurant_id', id));

    const [totals] = await db('orders')
      .where('restaurant_id', id)
      .select(
        db.raw('COUNT(*)::int as total_orders'),
        db.raw('COUNT(*) FILTER (WHERE status = ANY(?))::int as billable_orders', [REVENUE_STATUSES]),
        db.raw('COALESCE(SUM(total) FILTER (WHERE status = ANY(?)), 0)::float as revenue', [REVENUE_STATUSES]),
        db.raw('COALESCE(AVG(total) FILTER (WHERE status = ANY(?)), 0)::float as average_order_value', [REVENUE_STATUSES]),
        // Durations in minutes, only over orders that actually reached the stage.
        db.raw(`COALESCE(AVG(EXTRACT(EPOCH FROM (prepared_at - confirmed_at)) / 60)
                  FILTER (WHERE prepared_at IS NOT NULL AND confirmed_at IS NOT NULL), 0)::float
                AS avg_prep_minutes`),
        db.raw(`COALESCE(AVG(EXTRACT(EPOCH FROM (delivered_at - picked_up_at)) / 60)
                  FILTER (WHERE delivered_at IS NOT NULL AND picked_up_at IS NOT NULL), 0)::float
                AS avg_delivery_minutes`),
      );

    const [reviews] = await db('reviews')
      .where('restaurant_id', id)
      .select(
        db.raw('COUNT(*)::int as review_count'),
        db.raw('COALESCE(AVG(rating), 0)::float as average_rating'),
      );

    const cancellationRate = totals.total_orders > 0
      ? byStatus.cancelled / totals.total_orders
      : 0;

    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        cuisine: restaurant.cuisine,
        is_active: restaurant.is_active,
        advertised_prep_minutes: restaurant.avg_prep_time_minutes,
      },
      orders: { total: totals.total_orders, by_status: byStatus },
      revenue: {
        total: round2(totals.revenue),
        billable_orders: totals.billable_orders,
        average_order_value: round2(totals.average_order_value),
      },
      timing: {
        avg_prep_minutes: round2(totals.avg_prep_minutes),
        avg_delivery_minutes: round2(totals.avg_delivery_minutes),
      },
      quality: {
        review_count: reviews.review_count,
        average_rating: round2(reviews.average_rating),
        cancellation_rate: round2(cancellationRate * 100),
      },
    };
  });

  res.json(payload);
}));

// GET /analytics/overview - platform-wide stats
router.get('/overview', asyncHandler(async (req, res) => {
  const key = cache.keyFor('analytics', { overview: true });

  const payload = await cache.readThrough(res, key, config.cache.analyticsTtlSeconds, async () => {
    const byStatus = await statusBreakdown(db('orders'));

    const [orders] = await db('orders').select(
      db.raw('COUNT(*)::int as total_orders'),
      db.raw('COALESCE(SUM(total) FILTER (WHERE status = ANY(?)), 0)::float as revenue', [REVENUE_STATUSES]),
      db.raw('COALESCE(AVG(total) FILTER (WHERE status = ANY(?)), 0)::float as average_order_value', [REVENUE_STATUSES]),
      db.raw("COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int as orders_last_24h"),
    );

    const [restaurants] = await db('restaurants').select(
      db.raw('COUNT(*)::int as total'),
      db.raw('COUNT(*) FILTER (WHERE is_active)::int as active'),
    );

    const riderRows = await db('riders').select('status').count('* as count').groupBy('status');
    const riders = { available: 0, on_delivery: 0, offline: 0 };
    for (const row of riderRows) riders[row.status] = Number(row.count);

    const [customers] = await db('customers').count('* as count');

    // Top restaurants by billable revenue - one grouped join, not a loop.
    const topRestaurants = await db('orders as o')
      .join('restaurants as r', 'r.id', 'o.restaurant_id')
      .whereIn('o.status', REVENUE_STATUSES)
      .groupBy('r.id', 'r.name')
      .select(
        'r.id',
        'r.name',
        db.raw('COUNT(*)::int as orders'),
        db.raw('COALESCE(SUM(o.total), 0)::float as revenue'),
      )
      .orderBy('revenue', 'desc')
      .limit(5);

    return {
      orders: {
        total: orders.total_orders,
        last_24h: orders.orders_last_24h,
        by_status: byStatus,
      },
      revenue: {
        total: round2(orders.revenue),
        average_order_value: round2(orders.average_order_value),
      },
      restaurants: { total: restaurants.total, active: restaurants.active },
      riders,
      customers: Number(customers.count),
      top_restaurants: topRestaurants.map((r) => ({
        id: r.id, name: r.name, orders: r.orders, revenue: round2(r.revenue),
      })),
    };
  });

  res.json(payload);
}));

module.exports = router;
