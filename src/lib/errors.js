/** An error with an intended HTTP status. Anything else becomes a 500. */
// Fields that define the error itself and must never be overwritten by the
// caller's `extra` payload. Passing `{ status: order.status }` as detail once
// replaced the HTTP status with the string "preparing", which Express then
// rejected as an invalid status code - a 409 became a 500.
const RESERVED = new Set(['status', 'message', 'name', 'expected', 'stack', 'details']);

// Conveyed as a header rather than in the response body.
const HEADER_ONLY = new Set(['retryAfterSeconds']);

class ApiError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = 'ApiError';
    this.expected = true; // distinguishes deliberate responses from real faults

    // `details` is what the error handler serialises, so a new detail field is
    // returned to the caller automatically instead of needing to be added to a
    // whitelist in the handler (where omissions are silent).
    this.details = {};

    for (const [key, value] of Object.entries(extra)) {
      if (RESERVED.has(key)) continue;
      this[key] = value;
      if (!HEADER_ONLY.has(key)) this.details[key] = value;
    }

    this.status = status;
  }
}

/**
 * Wraps an async route handler so a rejected promise reaches Express's error
 * handler. Without this, an async throw becomes an unhandled rejection and the
 * client hangs until timeout instead of getting a 500.
 */
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { ApiError, asyncHandler };
