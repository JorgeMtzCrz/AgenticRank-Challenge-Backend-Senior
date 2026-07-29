require('dotenv').config();

const int = (v, fallback) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};

module.exports = {
  env: process.env.NODE_ENV || 'development',
  port: int(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6380',

  jwtSecret: process.env.JWT_SECRET,
  // Auth is opt-in so the existing challenge clients keep working; flip to
  // 'true' to reject unauthenticated traffic outright.
  requireAuth: process.env.REQUIRE_AUTH === 'true',

  pagination: {
    defaultSize: int(process.env.DEFAULT_PAGE_SIZE, 20),
    maxSize: int(process.env.MAX_PAGE_SIZE, 100),
  },

  idempotency: {
    ttlHours: int(process.env.IDEMPOTENCY_TTL_HOURS, 24),
    // An in_progress key older than this is assumed abandoned (process died
    // mid-request) and may be taken over by a retry.
    staleLockSeconds: int(process.env.IDEMPOTENCY_STALE_LOCK_SECONDS, 30),
    // Fallback dedup for clients that send no Idempotency-Key: an identical
    // order from the same customer inside this window collapses onto the
    // original. Set to 0 to disable.
    naturalKeyWindowSeconds: int(process.env.DEDUP_WINDOW_SECONDS, 90),
  },

  cache: {
    restaurantsTtlSeconds: int(process.env.CACHE_RESTAURANTS_TTL, 60),
    analyticsTtlSeconds: int(process.env.CACHE_ANALYTICS_TTL, 120),
  },

  rateLimit: {
    windowMs: int(process.env.RATE_LIMIT_WINDOW_MS, 60_000),
    max: int(process.env.RATE_LIMIT_MAX, 300),
    writeMax: int(process.env.RATE_LIMIT_WRITE_MAX, 60),
  },

  // Knex pool. Peak traffic must not open unbounded connections to Postgres.
  dbPool: {
    min: int(process.env.DB_POOL_MIN, 2),
    max: int(process.env.DB_POOL_MAX, 10),
    acquireTimeoutMillis: int(process.env.DB_ACQUIRE_TIMEOUT_MS, 10_000),
  },

  orderDefaults: {
    deliveryFee: Number(process.env.DELIVERY_FEE || 2.99),
  },
};
