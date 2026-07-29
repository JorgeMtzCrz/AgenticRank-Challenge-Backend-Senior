// Shared harness for the integration tests. Requires a migrated + seeded
// database (npm run setup) and, optionally, Redis - the suite passes either way.
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
// Keep the limiter out of the way; load shedding has its own dedicated test.
process.env.RATE_LIMIT_MAX = process.env.RATE_LIMIT_MAX || '100000';
process.env.RATE_LIMIT_WRITE_MAX = process.env.RATE_LIMIT_WRITE_MAX || '100000';

const app = require('../../src/index');
const db = require('../../src/models/db');
const redis = require('../../src/lib/redis');

let server;
let base;

async function startServer() {
  if (base) return base;
  redis.getClient();
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
  return base;
}

async function stopServer() {
  if (server) await new Promise((resolve) => server.close(resolve));
  await Promise.allSettled([db.destroy(), redis.quit()]);
  server = undefined;
  base = undefined;
}

async function call(path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
}

/** Send a raw (possibly invalid) body, bypassing JSON.stringify. */
async function callRaw(path, { method = 'POST', body = '', headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  });
  const text = await res.text();
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed, headers: res.headers };
}

/**
 * Seeded ids are not 1..N (re-seeding advances the sequences), so tests discover
 * a usable restaurant, an available menu item and a customer at runtime.
 */
async function discoverFixtures() {
  const customers = await call('/customers?limit=1');
  const customerId = customers.body.data?.[0]?.id;
  if (!customerId) throw new Error('No customers seeded - run `npm run setup` first.');

  const restaurants = await call('/restaurants?active_only=true&limit=20');
  for (const restaurant of restaurants.body.data || []) {
    const menu = await call(`/restaurants/${restaurant.id}/menu`);
    const item = (menu.body.data || []).find((i) => i.is_available !== false);
    if (item) {
      return {
        customerId,
        restaurantId: restaurant.id,
        itemName: item.name,
        itemPrice: Number(item.price),
      };
    }
  }
  throw new Error('No restaurant with an available menu item - run `npm run setup` first.');
}

/** A unique marker per test run so assertions can count only their own rows. */
const marker = (label) => `test-${label}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

const countOrdersWithInstruction = async (instruction) => {
  const [{ count }] = await db('orders').where('special_instructions', instruction).count('* as count');
  return Number(count);
};

module.exports = {
  startServer, stopServer, call, callRaw, discoverFixtures, marker, countOrdersWithInstruction, db,
};
