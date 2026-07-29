const express = require('express');
const router = express.Router();
const db = require('../models/db');

const { ApiError, asyncHandler } = require('../lib/errors');
const { parsePagination, buildMeta } = require('../lib/pagination');
const { parseId } = require('../lib/params');
const { ORDER_COLUMNS, withRelations, shapeOrder } = require('../lib/orderQueries');
const { assertCanAccessCustomer, canSeePii } = require('../middleware/auth');

// Documented in the README; none of it existed.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const publicFields = (row, user) => ({
  id: row.id,
  name: row.name,
  ...(canSeePii(user) ? { email: row.email, phone: row.phone, address: row.address } : {}),
  created_at: row.created_at,
  updated_at: row.updated_at,
});

// GET /customers - list customers
router.get('/', asyncHandler(async (req, res) => {
  const { page, limit, offset } = parsePagination(req.query);
  const { search } = req.query;

  const filtered = () => {
    const q = db('customers');
    if (search) {
      if (typeof search !== 'string' || search.length > 128) {
        throw new ApiError(400, 'search must be a string of at most 128 characters.', {
          code: 'invalid_search',
        });
      }
      // Parameterised by knex; the wildcards are data, not SQL.
      q.where('name', 'ilike', `%${search}%`);
    }
    return q;
  };

  const rows = await filtered()
    .orderBy([{ column: 'name', order: 'asc' }, { column: 'id', order: 'asc' }])
    .limit(limit)
    .offset(offset);

  const [{ count }] = await filtered().count('* as count');

  res.json({
    data: rows.map((row) => publicFields(row, req.user)),
    pagination: buildMeta({ page, limit, total: Number(count) }),
  });
}));

// GET /customers/:id - customer with recent order history
router.get('/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  assertCanAccessCustomer(req.user, id);

  const customer = await db('customers').where('id', id).first();
  if (!customer) throw new ApiError(404, 'Customer not found', { code: 'customer_not_found' });

  const { page, limit, offset } = parsePagination(req.query);

  // Joined, not N+1: the history is one query regardless of how many orders.
  const orders = await withRelations(db('orders as o'))
    .where('o.customer_id', id)
    .select(ORDER_COLUMNS)
    .orderBy([{ column: 'o.created_at', order: 'desc' }, { column: 'o.id', order: 'desc' }])
    .limit(limit)
    .offset(offset);

  const [{ count }] = await db('orders').where('customer_id', id).count('* as count');

  const [totals] = await db('orders')
    .where('customer_id', id)
    .whereNot('status', 'cancelled')
    .select(
      db.raw('COALESCE(SUM(total), 0)::float as lifetime_value'),
      db.raw('COALESCE(AVG(total), 0)::float as average_order_value'),
    );

  res.json({
    ...publicFields(customer, req.user),
    stats: {
      total_orders: Number(count),
      lifetime_value: Number(totals.lifetime_value.toFixed(2)),
      average_order_value: Number(totals.average_order_value.toFixed(2)),
    },
    orders: {
      data: orders.map((row) => shapeOrder(row, { user: req.user })),
      pagination: buildMeta({ page, limit, total: Number(count) }),
    },
  });
}));

// POST /customers - register a customer
router.post('/', asyncHandler(async (req, res) => {
  const { name, email, phone, address } = req.body || {};

  if (typeof name !== 'string' || !name.trim()) {
    throw new ApiError(400, 'name is required.', { code: 'invalid_name' });
  }
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
    throw new ApiError(400, 'A valid email is required.', { code: 'invalid_email' });
  }

  const normalisedEmail = email.trim().toLowerCase();

  const existing = await db('customers').whereRaw('LOWER(email) = ?', [normalisedEmail]).first();
  if (existing) {
    throw new ApiError(409, 'A customer with that email already exists.', {
      code: 'email_taken',
    });
  }

  const [created] = await db('customers').insert({
    name: name.trim(),
    email: normalisedEmail,
    phone: typeof phone === 'string' ? phone.trim() : null,
    address: typeof address === 'string' ? address.trim() : null,
  }).returning('*');

  res.status(201).json(publicFields(created, req.user));
}));

module.exports = router;
