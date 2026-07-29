const { ApiError } = require('./errors');

/**
 * Validate a path id before it reaches the database. `where('id', 'abc')` makes
 * Postgres raise a type error, which the old routes surfaced as a 500 instead
 * of a 400.
 */
function parseId(raw, name = 'id') {
  const id = Number(raw);
  if (!Number.isInteger(id) || id < 1) {
    throw new ApiError(400, `Invalid ${name}: expected a positive integer.`, { code: 'invalid_id' });
  }
  return id;
}

/** Optional positive-integer query param. */
function optionalId(raw, name) {
  if (raw === undefined || raw === '') return undefined;
  return parseId(raw, name);
}

module.exports = { parseId, optionalId };
