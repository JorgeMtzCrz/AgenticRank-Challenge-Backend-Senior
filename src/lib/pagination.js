const config = require('../config');
const { ApiError } = require('./errors');

/**
 * Coerce and clamp pagination input.
 *
 * Previously `limit` went straight from the query string into .limit(), so
 * ?limit=100000 pulled the entire orders table (and, with the old N+1 loop,
 * ~27k queries in a single request). ?page=-5 produced a negative OFFSET and a
 * 500; ?page=abc produced NaN. All three are now rejected or clamped.
 */
function parsePagination(query, { maxSize = config.pagination.maxSize } = {}) {
  const rawPage = query.page;
  const rawLimit = query.limit;

  const page = rawPage === undefined ? 1 : Number(rawPage);
  const limit = rawLimit === undefined ? config.pagination.defaultSize : Number(rawLimit);

  if (!Number.isInteger(page) || page < 1) {
    throw new ApiError(400, 'Invalid `page`: expected a positive integer.', { code: 'invalid_page' });
  }
  if (!Number.isInteger(limit) || limit < 1) {
    throw new ApiError(400, 'Invalid `limit`: expected a positive integer.', { code: 'invalid_limit' });
  }
  if (limit > maxSize) {
    throw new ApiError(400, `Invalid \`limit\`: maximum is ${maxSize}.`, { code: 'limit_too_large', maxSize });
  }

  return { page, limit, offset: (page - 1) * limit };
}

const buildMeta = ({ page, limit, total }) => ({
  page,
  limit,
  total,
  total_pages: limit > 0 ? Math.ceil(total / limit) : 0,
  has_next: page * limit < total,
});

module.exports = { parsePagination, buildMeta };
