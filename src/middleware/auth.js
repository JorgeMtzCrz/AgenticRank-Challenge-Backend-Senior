const jwt = require('jsonwebtoken');
const config = require('../config');
const { ApiError } = require('../lib/errors');

// JWT_SECRET was documented in the README but nothing in the codebase read it -
// every endpoint was fully public, which made GET /orders a customer-PII dump
// and GET /orders/:id a straightforward IDOR.
//
// Enforcement is gated behind REQUIRE_AUTH so that turning it on is a config
// decision rather than a code change, and so the existing unauthenticated
// challenge clients keep working until the callers are ready. When it is off we
// still parse any token that *is* supplied, so role-aware behaviour (PII
// visibility, ownership scoping) works for callers that opt in.

const ROLES = { CUSTOMER: 'customer', RIDER: 'rider', STAFF: 'staff', ADMIN: 'admin' };
const STAFF_ROLES = [ROLES.STAFF, ROLES.ADMIN];

function parseToken(header) {
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  if (!config.jwtSecret) {
    throw new ApiError(500, 'Server is missing JWT_SECRET.', { code: 'jwt_secret_missing' });
  }
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch (err) {
    throw new ApiError(401, `Invalid token: ${err.message}`, { code: 'invalid_token' });
  }
}

/** Populates req.user when a valid token is present; 401s only if REQUIRE_AUTH. */
function authenticate(req, res, next) {
  let claims;
  try {
    claims = parseToken(req.get('authorization'));
  } catch (err) {
    return next(err);
  }

  if (!claims) {
    if (config.requireAuth) {
      return next(new ApiError(401, 'Authentication required.', { code: 'auth_required' }));
    }
    req.user = null;
    return next();
  }

  req.user = {
    sub: claims.sub,
    role: claims.role || ROLES.CUSTOMER,
    customerId: claims.customer_id ?? null,
    riderId: claims.rider_id ?? null,
  };
  return next();
}

const isStaff = (user) => Boolean(user && STAFF_ROLES.includes(user.role));

/** True when the caller may see customer contact details. */
const canSeePii = (user) => (config.requireAuth ? isStaff(user) : true);

function requireRole(...roles) {
  return (req, res, next) => {
    if (!config.requireAuth && !req.user) return next(); // enforcement disabled
    if (!req.user) return next(new ApiError(401, 'Authentication required.', { code: 'auth_required' }));
    if (!roles.includes(req.user.role)) {
      return next(new ApiError(403, `Requires role: ${roles.join(' or ')}.`, { code: 'forbidden' }));
    }
    return next();
  };
}

/**
 * Throws unless the caller may act on the given customer's data. Staff may act
 * on anyone; a customer only on themselves.
 */
function assertCanAccessCustomer(user, customerId) {
  if (!config.requireAuth && !user) return;
  if (isStaff(user)) return;
  if (!user) throw new ApiError(401, 'Authentication required.', { code: 'auth_required' });
  if (Number(user.customerId) !== Number(customerId)) {
    throw new ApiError(403, 'You may only access your own orders.', { code: 'forbidden' });
  }
}

/** Restricts a query to the caller's own rows unless they are staff. */
function scopeToCaller(query, user, column = 'o.customer_id') {
  if (isStaff(user) || (!config.requireAuth && !user)) return query;
  if (user?.customerId) return query.where(column, user.customerId);
  return query;
}

module.exports = {
  ROLES,
  authenticate,
  requireRole,
  isStaff,
  canSeePii,
  assertCanAccessCustomer,
  scopeToCaller,
};
