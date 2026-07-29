const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const config = require('./config');
const db = require('./models/db');
const redis = require('./lib/redis');
const { ApiError } = require('./lib/errors');
const { authenticate } = require('./middleware/auth');

const ordersRouter = require('./routes/orders');
const restaurantsRouter = require('./routes/restaurants');
const ridersRouter = require('./routes/riders');
const customersRouter = require('./routes/customers');
const analyticsRouter = require('./routes/analytics');

const app = express();

// --- Security headers -------------------------------------------------------
app.disable('x-powered-by');
app.use(helmet());

// --- CORS -------------------------------------------------------------------
// Was a bare cors(), which sends Access-Control-Allow-Origin: * - so with no
// auth in front of it, any website could read the whole order book. An explicit
// allowlist replaces it; CORS_ORIGINS=* restores the old behaviour knowingly.
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:3000')
  .split(',').map((o) => o.trim()).filter(Boolean);

app.use(cors({
  origin: allowedOrigins.includes('*')
    ? true
    : (origin, callback) => {
      // No Origin header: same-origin, curl, or a server-to-server call.
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new ApiError(403, `Origin ${origin} is not allowed.`, { code: 'cors_denied' }));
    },
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Idempotency-Key'],
  exposedHeaders: ['X-Cache', 'Idempotent-Replay', 'X-Duplicate-Of', 'Retry-After'],
}));

app.use(morgan(config.env === 'test' ? 'tiny' : 'dev', {
  skip: () => config.env === 'test',
}));

// An explicit ceiling: the default is 100kb, but stating it makes the limit a
// decision rather than a default.
app.use(express.json({ limit: '100kb' }));

// --- Rate limiting ----------------------------------------------------------
// Load shedding for peak hours: a retry storm now gets 429s instead of taking
// the database down with it. Note this is a per-process limiter; behind more
// than one instance, back it with a shared Redis store.
const readLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please retry shortly.', code: 'rate_limited' },
});

const writeLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.writeMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many write requests. Please retry shortly.', code: 'rate_limited' },
});

// --- Health -----------------------------------------------------------------
// Mounted ahead of both the rate limiter and authenticate: a load balancer
// cannot present a token, and a probe polling once a second must never be
// rate-limited into reporting the service as down.
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Deeper probe for load balancers: reports dependency reachability. Redis being
// down is explicitly *not* fatal, because the API is designed to survive it.
app.get('/health/ready', async (req, res) => {
  const checks = { database: 'down', redis: redis.isReady() ? 'up' : 'down' };
  try {
    await db.raw('select 1');
    checks.database = 'up';
  } catch { /* reported as down */ }

  const healthy = checks.database === 'up';
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    checks,
    degraded: checks.redis === 'down' ? ['cache', 'idempotency-fast-path'] : [],
  });
});

// --- Load shedding + identity (everything below /health) ---------------------
const isWrite = (req) => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method);
app.use((req, res, next) => (isWrite(req) ? writeLimiter : readLimiter)(req, res, next));
app.use(authenticate);

// --- Routes -----------------------------------------------------------------
app.use('/orders', ordersRouter);
app.use('/restaurants', restaurantsRouter);
app.use('/riders', ridersRouter);
app.use('/customers', customersRouter);
app.use('/analytics', analyticsRouter);

// --- 404 --------------------------------------------------------------------
app.use((req, res) => {
  res.status(404).json({ error: `Route ${req.method} ${req.path} not found`, code: 'not_found' });
});

// --- Errors -----------------------------------------------------------------
// Postgres error codes we can translate into something the caller can act on.
const PG_STATUS = {
  '23505': [409, 'That record already exists.', 'unique_violation'],
  '23503': [400, 'Referenced record does not exist.', 'foreign_key_violation'],
  '23514': [400, 'A value violates a database constraint.', 'check_violation'],
  '22P02': [400, 'Malformed value in request.', 'invalid_text_representation'],
  '55P03': [409, 'The resource is busy. Please retry.', 'lock_not_available'],
  '40001': [409, 'Conflicting concurrent update. Please retry.', 'serialization_failure'],
  '40P01': [409, 'Deadlock detected. Please retry.', 'deadlock_detected'],
};

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity
app.use((err, req, res, next) => {
  if (err instanceof ApiError || err?.expected) {
    if (err.retryAfterSeconds) res.set('Retry-After', String(err.retryAfterSeconds));
    return res.status(err.status || 400).json({
      error: err.message,
      ...(err.details || {}),
    });
  }

  // Malformed JSON body from express.json().
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON body.', code: 'invalid_json' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large.', code: 'payload_too_large' });
  }

  const mapped = PG_STATUS[err?.code];
  if (mapped) {
    const [status, message, code] = mapped;
    console.error(`DB error ${err.code} on ${req.method} ${req.path}:`, err.message);
    return res.status(status).json({ error: message, code });
  }

  // Pool exhaustion: fail fast and loudly rather than hanging the client.
  if (/Timeout acquiring a connection/i.test(err?.message || '')) {
    console.error('Connection pool exhausted:', err.message);
    res.set('Retry-After', '2');
    return res.status(503).json({ error: 'Server is busy. Please retry.', code: 'pool_exhausted' });
  }

  console.error(`Unhandled error on ${req.method} ${req.path}:`, err);
  return res.status(500).json({ error: 'Internal server error', code: 'internal_error' });
});

// --- Boot -------------------------------------------------------------------
function warnAboutConfig() {
  if (!config.requireAuth) {
    console.warn('[auth] REQUIRE_AUTH is not enabled - every endpoint is public. ' +
      'Set REQUIRE_AUTH=true to enforce authentication and per-customer scoping.');
  }
  if (config.requireAuth && (!config.jwtSecret || config.jwtSecret === 'dev-only-change-me')) {
    console.warn('[auth] JWT_SECRET is missing or still the example value.');
  }
  if (allowedOrigins.includes('*')) {
    console.warn('[cors] CORS_ORIGINS=* - responses are readable by any origin.');
  }
}

function start() {
  warnAboutConfig();
  redis.getClient(); // begin connecting; failure is non-fatal by design

  const server = app.listen(config.port, () => {
    console.log(`QuickBite API running on http://localhost:${config.port}`);
  });

  const shutdown = async (signal) => {
    console.log(`\n${signal} received, shutting down.`);
    server.close(async () => {
      await Promise.allSettled([db.destroy(), redis.quit()]);
      process.exit(0);
    });
    // Don't let a hung connection block the shutdown forever.
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

// Only bind a port when run directly, so tests can import the app.
if (require.main === module) start();

module.exports = app;
module.exports.start = start;
