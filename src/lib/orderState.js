const { ApiError } = require('./errors');

// The README documents a flow and a cancellation rule, but the old handler
// accepted any status from the vocabulary - so `delivered` could go back to
// `pending`, and a delivered order could be cancelled. Encoded here instead.

const STATUSES = ['pending', 'confirmed', 'preparing', 'picked_up', 'delivered', 'cancelled'];

const TRANSITIONS = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['picked_up'],
  picked_up: ['delivered'],
  delivered: [], // terminal
  cancelled: [], // terminal
};

const TIMESTAMP_FOR = {
  confirmed: 'confirmed_at',
  preparing: 'prepared_at',
  picked_up: 'picked_up_at',
  delivered: 'delivered_at',
};

const isValidStatus = (status) => STATUSES.includes(status);

/** Throws unless `from -> to` is legal. */
function assertTransition(from, to) {
  if (!isValidStatus(to)) {
    throw new ApiError(400, `Invalid status. Must be one of: ${STATUSES.join(', ')}`, {
      code: 'invalid_status',
    });
  }
  if (from === to) {
    throw new ApiError(409, `Order is already ${to}.`, { code: 'status_unchanged' });
  }
  const allowed = TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw new ApiError(409,
      `Cannot change status from ${from} to ${to}.` +
      (allowed.length ? ` Allowed from ${from}: ${allowed.join(', ')}.` : ` ${from} is a terminal status.`),
      { code: 'invalid_transition', from, to, allowed });
  }
}

const isTerminal = (status) => (TRANSITIONS[status] || []).length === 0;

module.exports = { STATUSES, TRANSITIONS, TIMESTAMP_FOR, isValidStatus, assertTransition, isTerminal };
