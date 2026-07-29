const test = require('node:test');
const assert = require('node:assert/strict');

const { ApiError } = require('../../src/lib/errors');

test('carries the intended HTTP status and detail fields', () => {
  const err = new ApiError(404, 'Order not found', { code: 'order_not_found' });
  assert.equal(err.status, 404);
  assert.equal(err.code, 'order_not_found');
  assert.equal(err.expected, true);
  assert.ok(err instanceof Error);
});

test('detail fields cannot overwrite the HTTP status', () => {
  // Regression: `{ status: order.status }` once replaced 409 with "preparing",
  // which Express rejected as an invalid status code, turning it into a 500.
  const err = new ApiError(409, 'Cannot delete', {
    code: 'order_not_deletable',
    status: 'preparing',
  });
  assert.equal(err.status, 409);
  assert.equal(typeof err.status, 'number');
});

test('detail fields cannot overwrite the message or the expected flag', () => {
  const err = new ApiError(400, 'real message', { message: 'spoofed', expected: false });
  assert.equal(err.message, 'real message');
  assert.equal(err.expected, true);
});

test('all detail fields are collected for serialisation', () => {
  // Regression: the error handler used to serialise a hand-picked list of
  // fields, so any new detail (e.g. order_status) was silently dropped.
  const err = new ApiError(409, 'Cannot delete', {
    code: 'order_not_deletable',
    order_status: 'preparing',
    allowed: ['pending'],
  });
  assert.deepEqual(err.details, {
    code: 'order_not_deletable',
    order_status: 'preparing',
    allowed: ['pending'],
  });
});

test('retry timing is a header concern, not a body field', () => {
  const err = new ApiError(409, 'In progress', { code: 'busy', retryAfterSeconds: 1 });
  assert.equal(err.retryAfterSeconds, 1, 'still readable for the Retry-After header');
  assert.deepEqual(err.details, { code: 'busy' });
});
