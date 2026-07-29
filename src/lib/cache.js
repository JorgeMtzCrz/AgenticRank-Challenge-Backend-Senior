const redis = require('./redis');

/**
 * Read-through cache. On a Redis outage `get` misses and `set` no-ops, so the
 * endpoint simply serves from Postgres - slower, still correct.
 *
 * Sets X-Cache: HIT|MISS|BYPASS so the effect is observable in production and
 * in the test suite.
 */
async function readThrough(res, key, ttlSeconds, producer) {
  if (!redis.isReady()) {
    res.set('X-Cache', 'BYPASS');
    return producer();
  }

  const hit = await redis.get(key);
  if (hit) {
    try {
      const value = JSON.parse(hit);
      res.set('X-Cache', 'HIT');
      return value;
    } catch {
      // Corrupt entry - drop it and fall through to a fresh read.
      await redis.del(key);
    }
  }

  const value = await producer();
  res.set('X-Cache', 'MISS');
  // Cache write failures are not the caller's problem.
  await redis.setex(key, ttlSeconds, JSON.stringify(value));
  return value;
}

/** Invalidate every cache entry derived from restaurant data. */
const invalidateRestaurants = () => Promise.all([
  redis.delByPattern('cache:restaurants:*'),
  redis.delByPattern('cache:analytics:*'),
]);

/** Invalidate analytics, which aggregate orders. */
const invalidateAnalytics = () => redis.delByPattern('cache:analytics:*');

const keyFor = (namespace, parts) => `cache:${namespace}:${JSON.stringify(parts)}`;

module.exports = { readThrough, invalidateRestaurants, invalidateAnalytics, keyFor };
