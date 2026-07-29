const test = require('node:test');
const assert = require('node:assert/strict');

const { parsePagination, buildMeta } = require('../../src/lib/pagination');

test('defaults when nothing is supplied', () => {
  const { page, limit, offset } = parsePagination({});
  assert.equal(page, 1);
  assert.equal(limit, 20);
  assert.equal(offset, 0);
});

test('computes offset from page and limit', () => {
  assert.equal(parsePagination({ page: '3', limit: '25' }).offset, 50);
});

test('rejects a limit above the maximum instead of scanning the table', () => {
  // The regression that let ?limit=100000 pull every order in one request.
  assert.throws(() => parsePagination({ limit: '100000' }), (err) => {
    assert.equal(err.status, 400);
    assert.equal(err.code, 'limit_too_large');
    return true;
  });
});

test('rejects a negative page instead of producing a negative OFFSET', () => {
  assert.throws(() => parsePagination({ page: '-5' }), (err) => {
    assert.equal(err.status, 400);
    assert.equal(err.code, 'invalid_page');
    return true;
  });
});

test('rejects non-numeric pagination instead of yielding NaN', () => {
  for (const query of [{ page: 'abc' }, { limit: 'abc' }]) {
    assert.throws(() => parsePagination(query), (err) => err.status === 400);
  }
});

test('rejects zero and fractional values', () => {
  for (const query of [{ page: '0' }, { limit: '0' }, { limit: '1.5' }, { page: '2.5' }]) {
    assert.throws(() => parsePagination(query), (err) => err.status === 400);
  }
});

test('buildMeta reports page count and whether more pages follow', () => {
  assert.deepEqual(buildMeta({ page: 1, limit: 20, total: 45 }), {
    page: 1, limit: 20, total: 45, total_pages: 3, has_next: true,
  });
  assert.deepEqual(buildMeta({ page: 3, limit: 20, total: 45 }), {
    page: 3, limit: 20, total: 45, total_pages: 3, has_next: false,
  });
});

test('buildMeta handles an empty result set', () => {
  assert.deepEqual(buildMeta({ page: 1, limit: 20, total: 0 }), {
    page: 1, limit: 20, total: 0, total_pages: 0, has_next: false,
  });
});
