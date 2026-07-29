const test = require('node:test');
const assert = require('node:assert/strict');

const orderState = require('../../src/lib/orderState');

test('accepts the documented happy path', () => {
  const path = ['pending', 'confirmed', 'preparing', 'picked_up', 'delivered'];
  for (let i = 0; i < path.length - 1; i += 1) {
    assert.doesNotThrow(() => orderState.assertTransition(path[i], path[i + 1]));
  }
});

test('cancellation is allowed only from pending or confirmed', () => {
  assert.doesNotThrow(() => orderState.assertTransition('pending', 'cancelled'));
  assert.doesNotThrow(() => orderState.assertTransition('confirmed', 'cancelled'));

  for (const from of ['preparing', 'picked_up', 'delivered']) {
    assert.throws(() => orderState.assertTransition(from, 'cancelled'), (err) => {
      assert.equal(err.status, 409);
      return true;
    }, `${from} -> cancelled should be rejected`);
  }
});

test('orders cannot move backwards', () => {
  assert.throws(() => orderState.assertTransition('delivered', 'pending'), (err) => err.status === 409);
  assert.throws(() => orderState.assertTransition('picked_up', 'preparing'), (err) => err.status === 409);
});

test('skipping a stage is rejected', () => {
  assert.throws(() => orderState.assertTransition('pending', 'delivered'), (err) => err.status === 409);
});

test('terminal statuses accept nothing', () => {
  for (const terminal of ['delivered', 'cancelled']) {
    assert.equal(orderState.isTerminal(terminal), true);
    for (const to of orderState.STATUSES) {
      assert.throws(() => orderState.assertTransition(terminal, to));
    }
  }
});

test('a no-op transition is a conflict, not a silent success', () => {
  assert.throws(() => orderState.assertTransition('pending', 'pending'), (err) => {
    assert.equal(err.code, 'status_unchanged');
    return true;
  });
});

test('unknown statuses are rejected with 400, not 409', () => {
  assert.throws(() => orderState.assertTransition('pending', 'teleported'), (err) => {
    assert.equal(err.status, 400);
    assert.equal(err.code, 'invalid_status');
    return true;
  });
});

test('every status maps to a timestamp column except the initial and cancelled ones', () => {
  assert.equal(orderState.TIMESTAMP_FOR.confirmed, 'confirmed_at');
  assert.equal(orderState.TIMESTAMP_FOR.delivered, 'delivered_at');
  assert.equal(orderState.TIMESTAMP_FOR.pending, undefined);
});
