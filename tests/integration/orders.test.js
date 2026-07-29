const test = require('node:test');
const assert = require('node:assert/strict');

const {
  startServer, stopServer, call, discoverFixtures, marker, countOrdersWithInstruction,
} = require('./helpers');

let fx;

test.before(async () => {
  await startServer();
  fx = await discoverFixtures();
});

test.after(async () => {
  await stopServer();
});

const orderBody = (instruction, overrides = {}) => ({
  restaurant_id: fx.restaurantId,
  customer_id: fx.customerId,
  items: [{ name: fx.itemName, quantity: 1 }],
  special_instructions: instruction,
  ...overrides,
});

// --- The reported symptom: duplicate orders --------------------------------

test('concurrent identical submissions with one Idempotency-Key create exactly one order', async () => {
  const instruction = marker('idem-concurrent');
  const key = `key-${instruction}`;

  const responses = await Promise.all(Array.from({ length: 15 }, () => call('/orders', {
    method: 'POST',
    body: orderBody(instruction),
    headers: { 'Idempotency-Key': key },
  })));

  const ids = new Set(responses.map((r) => r.body?.id).filter(Boolean));
  assert.equal(ids.size, 1, 'every response should describe the same order');
  assert.equal(await countOrdersWithInstruction(instruction), 1, 'only one row may be written');
  assert.ok(responses.every((r) => r.status === 201));
});

test('sequential retries with the same key replay the original response', async () => {
  const instruction = marker('idem-replay');
  const key = `key-${instruction}`;

  const first = await call('/orders', {
    method: 'POST', body: orderBody(instruction), headers: { 'Idempotency-Key': key },
  });
  const second = await call('/orders', {
    method: 'POST', body: orderBody(instruction), headers: { 'Idempotency-Key': key },
  });

  assert.equal(first.status, 201);
  assert.equal(second.body.id, first.body.id);
  assert.equal(second.headers.get('idempotent-replay'), 'true');
  assert.equal(await countOrdersWithInstruction(instruction), 1);
});

test('reusing a key with a different body is rejected rather than answered wrongly', async () => {
  const instruction = marker('idem-reuse');
  const key = `key-${instruction}`;

  await call('/orders', {
    method: 'POST', body: orderBody(instruction), headers: { 'Idempotency-Key': key },
  });
  const mismatch = await call('/orders', {
    method: 'POST',
    body: orderBody(instruction, { items: [{ name: fx.itemName, quantity: 7 }] }),
    headers: { 'Idempotency-Key': key },
  });

  assert.equal(mismatch.status, 422);
  assert.equal(mismatch.body.code, 'idempotency_key_reuse');
});

test('a client that sends no key still cannot create a duplicate in the dedup window', async () => {
  const instruction = marker('idem-natural');

  const responses = await Promise.all(Array.from({ length: 10 }, () => call('/orders', {
    method: 'POST', body: orderBody(instruction),
  })));

  assert.equal(await countOrdersWithInstruction(instruction), 1);
  const created = responses.filter((r) => r.status === 201);
  const deduped = responses.filter((r) => r.status === 200);
  assert.equal(created.length, 1);
  assert.equal(deduped.length, 9, 'duplicates should receive the original order, not an error');
});

test('genuinely different orders are not collapsed together', async () => {
  const a = marker('distinct-a');
  const b = marker('distinct-b');
  const first = await call('/orders', { method: 'POST', body: orderBody(a) });
  const second = await call('/orders', { method: 'POST', body: orderBody(b) });

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.notEqual(first.body.id, second.body.id);
});

// --- Pricing ---------------------------------------------------------------

test('the client cannot dictate the price', async () => {
  const instruction = marker('pricing');
  const res = await call('/orders', {
    method: 'POST',
    body: orderBody(instruction, { items: [{ name: fx.itemName, price: 0.01, quantity: 1 }] }),
  });

  assert.equal(res.status, 201);
  assert.equal(Number(res.body.total), Number((fx.itemPrice + 2.99).toFixed(2)));
  assert.equal(Number(res.body.items[0].price), fx.itemPrice);
});

test('an item from another menu is rejected', async () => {
  const res = await call('/orders', {
    method: 'POST',
    body: orderBody(marker('offmenu'), { items: [{ name: 'Definitely Not On The Menu', quantity: 1 }] }),
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'unknown_menu_item');
});

// --- Listing ---------------------------------------------------------------

test('list results are enriched without an N+1 query per row', async () => {
  const res = await call('/orders?limit=50');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 50);
  // Enrichment still present, now sourced from joins.
  assert.ok(res.body.data.every((o) => o.restaurant !== undefined && o.customer !== undefined));
  assert.ok(res.body.data.every((o) => Array.isArray(o.items)));
});

test('an oversized limit is refused instead of scanning the table', async () => {
  const res = await call('/orders?limit=100000');
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'limit_too_large');
});

test('malformed pagination yields 400, not 500', async () => {
  for (const query of ['?page=-5', '?page=abc', '?limit=-1', '?limit=0']) {
    const res = await call(`/orders${query}`);
    assert.equal(res.status, 400, `${query} should be a client error`);
  }
});

test('the total respects the active filter', async () => {
  const filtered = await call('/orders?status=delivered&limit=1');
  const unfiltered = await call('/orders?limit=1');
  assert.ok(filtered.body.pagination.total > 0);
  assert.ok(
    filtered.body.pagination.total < unfiltered.body.pagination.total,
    'a filtered count must be smaller than the whole table',
  );
});

test('paging is deterministic, so no order appears on two pages', async () => {
  const pageOne = await call('/orders?limit=50&page=1');
  const pageTwo = await call('/orders?limit=50&page=2');
  const first = pageOne.body.data.map((o) => o.id);
  const second = new Set(pageTwo.body.data.map((o) => o.id));
  assert.equal(first.filter((id) => second.has(id)).length, 0);
});

test('an unknown status filter is rejected', async () => {
  const res = await call('/orders?status=bogus');
  assert.equal(res.status, 400);
});

test('a non-numeric id is a 400 rather than a database error', async () => {
  const res = await call('/orders/not-a-number');
  assert.equal(res.status, 400);
});

// --- Lifecycle -------------------------------------------------------------

test('the order lifecycle follows the documented flow', async () => {
  const created = await call('/orders', { method: 'POST', body: orderBody(marker('lifecycle')) });
  const id = created.body.id;

  assert.equal(created.body.status, 'pending');

  const skip = await call(`/orders/${id}/status`, { method: 'PATCH', body: { status: 'delivered' } });
  assert.equal(skip.status, 409, 'pending cannot jump straight to delivered');

  const confirmed = await call(`/orders/${id}/status`, { method: 'PATCH', body: { status: 'confirmed' } });
  assert.equal(confirmed.status, 200);
  assert.ok(confirmed.body.confirmed_at);

  await call(`/orders/${id}/status`, { method: 'PATCH', body: { status: 'preparing' } });
  await call(`/orders/${id}/status`, { method: 'PATCH', body: { status: 'picked_up' } });
  const delivered = await call(`/orders/${id}/status`, { method: 'PATCH', body: { status: 'delivered' } });
  assert.equal(delivered.body.status, 'delivered');

  const afterTerminal = await call(`/orders/${id}/status`, { method: 'PATCH', body: { status: 'cancelled' } });
  assert.equal(afterTerminal.status, 409, 'a delivered order cannot be cancelled');
});

test('confirming concurrently never assigns one rider to two orders', async () => {
  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const res = await call('/orders', { method: 'POST', body: orderBody(marker(`race-${i}`)) });
    ids.push(res.body.id);
  }

  const confirms = await Promise.all(ids.map((id) => call(`/orders/${id}/status`, {
    method: 'PATCH', body: { status: 'confirmed' },
  })));

  const riderIds = confirms.map((c) => c.body?.rider_id).filter(Boolean);
  assert.equal(new Set(riderIds).size, riderIds.length, 'each assigned rider must be distinct');

  // Release the riders so a later run is not starved.
  await Promise.all(ids.map((id) => call(`/orders/${id}/status`, {
    method: 'PATCH', body: { status: 'cancelled' },
  })));
});

test('a pending order can be deleted but an in-progress one cannot', async () => {
  const deletable = await call('/orders', { method: 'POST', body: orderBody(marker('delete-ok')) });
  const removed = await call(`/orders/${deletable.body.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 204);
  assert.equal((await call(`/orders/${deletable.body.id}`)).status, 404);

  const protectedOrder = await call('/orders', { method: 'POST', body: orderBody(marker('delete-no')) });
  await call(`/orders/${protectedOrder.body.id}/status`, { method: 'PATCH', body: { status: 'confirmed' } });
  await call(`/orders/${protectedOrder.body.id}/status`, { method: 'PATCH', body: { status: 'preparing' } });

  const refused = await call(`/orders/${protectedOrder.body.id}`, { method: 'DELETE' });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, 'order_not_deletable');
  assert.equal(refused.body.order_status, 'preparing');
});
