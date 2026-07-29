const test = require('node:test');
const assert = require('node:assert/strict');

const { fingerprint, naturalFingerprint } = require('../../src/lib/idempotency');

test('fingerprint ignores key order', () => {
  assert.equal(
    fingerprint({ a: 1, b: 2 }),
    fingerprint({ b: 2, a: 1 }),
  );
});

test('fingerprint ignores nested key order', () => {
  assert.equal(
    fingerprint({ outer: { x: 1, y: 2 }, list: [{ p: 1, q: 2 }] }),
    fingerprint({ list: [{ q: 2, p: 1 }] , outer: { y: 2, x: 1 } }),
  );
});

test('fingerprint changes when a value changes', () => {
  assert.notEqual(fingerprint({ quantity: 1 }), fingerprint({ quantity: 2 }));
});

test('fingerprint distinguishes absent from null', () => {
  assert.notEqual(fingerprint({ a: 1 }), fingerprint({ a: 1, b: null }));
});

test('natural fingerprint is stable regardless of item order', () => {
  const base = {
    restaurant_id: 3,
    customer_id: 7,
    items: [{ name: 'Fries', quantity: 1 }, { name: 'Classic Burger', quantity: 2 }],
  };
  const reordered = {
    restaurant_id: 3,
    customer_id: 7,
    items: [{ name: 'Classic Burger', quantity: 2 }, { name: 'Fries', quantity: 1 }],
  };
  assert.equal(naturalFingerprint(base), naturalFingerprint(reordered));
});

test('natural fingerprint ignores the client-supplied price', () => {
  // The server reprices, so a stale price must not defeat duplicate detection.
  const honest = { restaurant_id: 1, customer_id: 1, items: [{ name: 'Fries', quantity: 1, price: 4.99 }] };
  const stale = { restaurant_id: 1, customer_id: 1, items: [{ name: 'Fries', quantity: 1, price: 3.49 }] };
  assert.equal(naturalFingerprint(honest), naturalFingerprint(stale));
});

test('natural fingerprint separates different customers and restaurants', () => {
  const a = { restaurant_id: 1, customer_id: 1, items: [{ name: 'Fries', quantity: 1 }] };
  assert.notEqual(naturalFingerprint(a), naturalFingerprint({ ...a, customer_id: 2 }));
  assert.notEqual(naturalFingerprint(a), naturalFingerprint({ ...a, restaurant_id: 2 }));
});

test('natural fingerprint separates orders differing only in instructions', () => {
  const a = { restaurant_id: 1, customer_id: 1, items: [{ name: 'Fries', quantity: 1 }], special_instructions: null };
  const b = { ...a, special_instructions: 'Extra crispy' };
  assert.notEqual(naturalFingerprint(a), naturalFingerprint(b));
});

test('natural fingerprint treats quantity changes as different orders', () => {
  const a = { restaurant_id: 1, customer_id: 1, items: [{ name: 'Fries', quantity: 1 }] };
  const b = { restaurant_id: 1, customer_id: 1, items: [{ name: 'Fries', quantity: 3 }] };
  assert.notEqual(naturalFingerprint(a), naturalFingerprint(b));
});
