const test = require('node:test');
const assert = require('node:assert/strict');

const { startServer, stopServer, call, callRaw, discoverFixtures } = require('./helpers');

let fx;

test.before(async () => {
  await startServer();
  fx = await discoverFixtures();
});

test.after(async () => {
  await stopServer();
});

// --- Endpoints the README documented but the code never had -----------------

test('GET /restaurants/:id/menu returns the priced menu', async () => {
  const res = await call(`/restaurants/${fx.restaurantId}/menu`);
  assert.equal(res.status, 200);
  assert.ok(res.body.data.length > 0);
  assert.ok(res.body.data.every((i) => i.price !== undefined && i.name));
  assert.equal(res.body.restaurant.id, fx.restaurantId);
});

test('GET /analytics/overview reports consistent platform totals', async () => {
  const res = await call('/analytics/overview');
  assert.equal(res.status, 200);

  const byStatus = res.body.orders.by_status;
  const summed = Object.values(byStatus).reduce((a, b) => a + b, 0);
  assert.equal(summed, res.body.orders.total, 'status breakdown must sum to the total');
  assert.ok(res.body.revenue.total >= 0);
  assert.ok(Array.isArray(res.body.top_restaurants));
  assert.ok(res.body.top_restaurants.length <= 5);
});

test('GET /analytics/restaurants/:id reports that restaurant only', async () => {
  const res = await call(`/analytics/restaurants/${fx.restaurantId}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.restaurant.id, fx.restaurantId);
  assert.ok(res.body.timing.avg_prep_minutes >= 0);
  assert.ok(res.body.quality.average_rating >= 0 && res.body.quality.average_rating <= 5);
});

test('analytics for a missing restaurant is a 404', async () => {
  const res = await call('/analytics/restaurants/99999999');
  assert.equal(res.status, 404);
});

test('GET /customers/:id includes order history and lifetime stats', async () => {
  const res = await call(`/customers/${fx.customerId}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.id, fx.customerId);
  assert.ok(Array.isArray(res.body.orders.data));
  assert.equal(typeof res.body.stats.total_orders, 'number');
  assert.ok(res.body.stats.lifetime_value >= 0);
});

test('POST /customers validates and rejects duplicates', async () => {
  const email = `probe-${process.pid}-${Date.now()}@example.com`;

  const created = await call('/customers', { method: 'POST', body: { name: 'Probe', email } });
  assert.equal(created.status, 201);

  const duplicate = await call('/customers', { method: 'POST', body: { name: 'Probe', email } });
  assert.equal(duplicate.status, 409);

  const invalid = await call('/customers', { method: 'POST', body: { name: 'Probe', email: 'nope' } });
  assert.equal(invalid.status, 400);
});

test('GET /riders/:id includes the active delivery when there is one', async () => {
  const riders = await call('/riders?limit=1');
  assert.equal(riders.status, 200);
  const res = await call(`/riders/${riders.body.data[0].id}`);
  assert.equal(res.status, 200);
  assert.ok('active_delivery' in res.body);
});

test('an invalid rider status filter is rejected', async () => {
  assert.equal((await call('/riders?status=teleporting')).status, 400);
});

// --- Caching ---------------------------------------------------------------

test('restaurant reads report cache state and stay consistent', async () => {
  const first = await call('/restaurants?limit=5');
  const second = await call('/restaurants?limit=5');

  assert.equal(first.status, 200);
  // BYPASS when Redis is unavailable; the suite must pass either way.
  assert.ok(['MISS', 'HIT', 'BYPASS'].includes(first.headers.get('x-cache')));
  assert.deepEqual(second.body, first.body, 'a cached read must match the uncached one');

  if (first.headers.get('x-cache') === 'MISS') {
    assert.equal(second.headers.get('x-cache'), 'HIT');
  }
});

// --- Framework-level behaviour ---------------------------------------------

test('health is public and reports dependency state', async () => {
  const health = await call('/health');
  assert.equal(health.status, 200);

  const ready = await call('/health/ready');
  assert.equal(ready.body.checks.database, 'up');
  // Redis down is explicitly not fatal.
  assert.equal(ready.status, 200);
});

test('security headers are set and the framework is not advertised', async () => {
  const res = await call('/health');
  assert.ok(res.headers.get('x-content-type-options'));
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('a malformed JSON body is a 400, not a crash', async () => {
  const res = await callRaw('/orders', { body: '{ this is not json' });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'invalid_json');
});

test('an oversized body is refused with 413', async () => {
  const res = await callRaw('/orders', { body: JSON.stringify({ blob: 'x'.repeat(200_000) }) });
  assert.equal(res.status, 413);
});

test('unknown routes return a 404 payload', async () => {
  const res = await call('/definitely-not-a-route');
  assert.equal(res.status, 404);
  assert.equal(res.body.code, 'not_found');
});
