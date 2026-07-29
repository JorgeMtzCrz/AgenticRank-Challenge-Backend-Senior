const express = require('express');
const router = express.Router();
const db = require('../models/db');
const config = require('../config');

const { ApiError, asyncHandler } = require('../lib/errors');
const { parsePagination, buildMeta } = require('../lib/pagination');
const { parseId } = require('../lib/params');
const cache = require('../lib/cache');

const CUISINE_MAX = 64;

// GET /restaurants - list, paginated and cached
router.get('/', asyncHandler(async (req, res) => {
  const { cuisine, active_only } = req.query;
  const { page, limit, offset } = parsePagination(req.query);

  const key = cache.keyFor('restaurants', { cuisine: cuisine || null, active_only: active_only === 'true', page, limit });

  const payload = await cache.readThrough(res, key, config.cache.restaurantsTtlSeconds, async () => {
    const filtered = () => {
      const q = db('restaurants');
      if (cuisine) q.where('cuisine', cuisine);
      if (active_only === 'true') q.where('is_active', true);
      return q;
    };

    const rows = await filtered()
      .orderBy([{ column: 'name', order: 'asc' }, { column: 'id', order: 'asc' }])
      .limit(limit)
      .offset(offset);

    const [{ count }] = await filtered().count('* as count');

    return { data: rows, pagination: buildMeta({ page, limit, total: Number(count) }) };
  });

  res.json(payload);
}));

// GET /restaurants/:id - single restaurant
router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const key = cache.keyFor('restaurants', { id });

  const restaurant = await cache.readThrough(res, key, config.cache.restaurantsTtlSeconds, async () => {
    const row = await db('restaurants').where('id', id).first();
    if (!row) throw new ApiError(404, 'Restaurant not found', { code: 'restaurant_not_found' });
    return row;
  });

  res.json(restaurant);
}));

// GET /restaurants/:id/menu - documented in the README but never implemented
router.get('/:id/menu', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const includeUnavailable = req.query.include_unavailable === 'true';

  const key = cache.keyFor('restaurants', { id, menu: true, includeUnavailable });

  const payload = await cache.readThrough(res, key, config.cache.restaurantsTtlSeconds, async () => {
    const restaurant = await db('restaurants').where('id', id).first();
    if (!restaurant) throw new ApiError(404, 'Restaurant not found', { code: 'restaurant_not_found' });

    const q = db('menu_items').where('restaurant_id', id);
    if (!includeUnavailable) q.where('is_available', true);

    const items = await q
      .orderBy([{ column: 'category', order: 'asc' }, { column: 'name', order: 'asc' }])
      .select('id', 'name', 'category', 'price', 'is_available');

    return {
      restaurant: { id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine },
      data: items,
    };
  });

  res.json(payload);
}));

// POST /restaurants - documented in the README but never implemented
router.post('/', asyncHandler(async (req, res) => {
  const { name, cuisine, address, phone, avg_prep_time_minutes } = req.body || {};

  if (typeof name !== 'string' || !name.trim()) {
    throw new ApiError(400, 'name is required.', { code: 'invalid_name' });
  }
  if (cuisine !== undefined && (typeof cuisine !== 'string' || cuisine.length > CUISINE_MAX)) {
    throw new ApiError(400, `cuisine must be a string of at most ${CUISINE_MAX} characters.`, {
      code: 'invalid_cuisine',
    });
  }

  let prepTime;
  if (avg_prep_time_minutes !== undefined) {
    prepTime = Number(avg_prep_time_minutes);
    if (!Number.isInteger(prepTime) || prepTime < 1 || prepTime > 600) {
      throw new ApiError(400, 'avg_prep_time_minutes must be an integer between 1 and 600.', {
        code: 'invalid_prep_time',
      });
    }
  }

  const [created] = await db('restaurants').insert({
    name: name.trim(),
    cuisine: cuisine?.trim() || null,
    address: typeof address === 'string' ? address.trim() : null,
    phone: typeof phone === 'string' ? phone.trim() : null,
    ...(prepTime === undefined ? {} : { avg_prep_time_minutes: prepTime }),
    // rating is earned from reviews, never accepted from the client.
  }).returning('*');

  await cache.invalidateRestaurants();
  res.status(201).json(created);
}));

module.exports = router;
