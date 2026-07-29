const test = require('node:test');
const assert = require('node:assert/strict');

const { priceOrder, validateItemsShape } = require('../../src/lib/pricing');

/** Minimal stand-in for a knex transaction returning a fixed menu. */
const fakeTrx = (menu) => () => {
  const chain = {
    where: () => chain,
    whereIn: () => chain,
    select: async () => menu,
  };
  return chain;
};

const MENU = [
  { name: 'Classic Burger', price: '10.99', is_available: true },
  { name: 'Fries', price: '4.99', is_available: true },
  { name: 'Milkshake', price: '5.99', is_available: false },
];

test('rejects a missing or empty item list', () => {
  for (const items of [undefined, null, [], 'burger', {}]) {
    assert.throws(() => validateItemsShape(items), (err) => err.status === 400);
  }
});

test('rejects items without a name', () => {
  assert.throws(() => validateItemsShape([{ quantity: 1 }]), (err) => {
    assert.equal(err.code, 'invalid_item_name');
    return true;
  });
});

test('rejects non-positive and non-integer quantities', () => {
  for (const quantity of [0, -3, 1.5, 'two', Infinity]) {
    assert.throws(() => validateItemsShape([{ name: 'Fries', quantity }]),
      (err) => err.status === 400, `quantity ${quantity} should be rejected`);
  }
});

test('defaults a missing quantity to 1', () => {
  assert.deepEqual(validateItemsShape([{ name: 'Fries' }]), [{ name: 'Fries', quantity: 1 }]);
});

test('prices come from the menu, not from the request body', async () => {
  const priced = await priceOrder(fakeTrx(MENU), 1, [
    { name: 'Classic Burger', price: 0.01, quantity: 2 },
  ]);
  // 2 x 10.99 = 21.98, plus the 2.99 delivery fee.
  assert.equal(priced.subtotal, '21.98');
  assert.equal(priced.total, '24.97');
  assert.equal(priced.items[0].price, 10.99);
});

test('totals are cent-exact rather than float-drifted', async () => {
  const priced = await priceOrder(fakeTrx(MENU), 1, [
    { name: 'Fries', quantity: 3 },      // 14.97
    { name: 'Classic Burger', quantity: 1 }, // 10.99
  ]);
  assert.equal(priced.subtotal, '25.96');
  assert.equal(priced.total, '28.95');
});

test('duplicate lines for the same item are merged', async () => {
  const priced = await priceOrder(fakeTrx(MENU), 1, [
    { name: 'Fries', quantity: 1 },
    { name: 'Fries', quantity: 2 },
  ]);
  assert.equal(priced.items.length, 1);
  assert.equal(priced.items[0].quantity, 3);
  assert.equal(priced.subtotal, '14.97');
});

test('an item that is not on the menu is rejected', async () => {
  await assert.rejects(
    () => priceOrder(fakeTrx(MENU), 1, [{ name: 'Unicorn Steak', quantity: 1 }]),
    (err) => {
      assert.equal(err.status, 400);
      assert.equal(err.code, 'unknown_menu_item');
      return true;
    },
  );
});

test('an unavailable item is rejected with a conflict', async () => {
  await assert.rejects(
    () => priceOrder(fakeTrx(MENU), 1, [{ name: 'Milkshake', quantity: 1 }]),
    (err) => {
      assert.equal(err.status, 409);
      assert.equal(err.code, 'item_unavailable');
      return true;
    },
  );
});

test('quantity split across lines cannot exceed the per-item cap', async () => {
  await assert.rejects(
    () => priceOrder(fakeTrx(MENU), 1, [
      { name: 'Fries', quantity: 30 },
      { name: 'Fries', quantity: 30 },
    ]),
    (err) => err.status === 400,
  );
});
