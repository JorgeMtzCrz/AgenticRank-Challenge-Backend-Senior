# QuickBite API

Backend API for QuickBite, a food delivery platform.

## Tech Stack

- Node.js + Express 5
- PostgreSQL
- Knex.js (query builder & migrations)
- Redis (caching + idempotency fast path — optional, see [Redis is optional](#redis-is-optional))

## Getting Started

```bash
cp .env.example .env
docker compose up -d      # Postgres on :5433, Redis on :6380
npm install
npm run setup             # migrate + seed
npm start
```

Ports are deliberately non-default (`5433`, `6380`) so the stack does not collide
with a Postgres or Redis you already run locally. Both are bound to `127.0.0.1`.

```bash
npm test                  # unit + integration
npm run test:unit         # no database required
npm run test:integration  # requires `npm run setup`
```

## API Endpoints

### Orders
- `GET /orders` — list orders. Filters: `status`, `restaurant_id`, `customer_id`, `rider_id`. Paginated.
- `GET /orders/:id` — order detail
- `POST /orders` — create an order. **Send an `Idempotency-Key` header.**
- `PATCH /orders/:id/status` — advance the order's status
- `DELETE /orders/:id` — delete a `pending` or `cancelled` order

### Restaurants
- `GET /restaurants` — list restaurants. Filters: `cuisine`, `active_only`. Cached.
- `GET /restaurants/:id` — restaurant detail. Cached.
- `GET /restaurants/:id/menu` — priced menu. `?include_unavailable=true` to show sold-out items.
- `POST /restaurants` — add a restaurant

### Riders
- `GET /riders` — list riders. Filter: `status`. Paginated.
- `GET /riders/:id` — rider detail with their active delivery

### Customers
- `GET /customers` — list customers. Filter: `search`. Paginated.
- `GET /customers/:id` — customer detail with order history and lifetime stats
- `POST /customers` — register a customer

### Analytics
- `GET /analytics/restaurants/:id` — per-restaurant performance. Cached.
- `GET /analytics/overview` — platform-wide stats. Cached.

### Health
- `GET /health` — liveness. Public and never rate-limited.
- `GET /health/ready` — readiness with dependency states. Returns 200 when Redis is
  down (see below) and 503 only when Postgres is unreachable.

All list endpoints return `{ data, pagination: { page, limit, total, total_pages, has_next } }`.

## Idempotency

`POST /orders` is exactly-once per `Idempotency-Key`:

```bash
curl -X POST localhost:3000/orders \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 9f2c1e04-order-attempt-1' \
  -d '{"restaurant_id":1,"customer_id":1,"items":[{"name":"Fries","quantity":2}]}'
```

- **Retry with the same key** → the original response is replayed verbatim, with
  `Idempotent-Replay: true`. No second order.
- **Concurrent retries with the same key** → one order; the others wait briefly and
  replay it. If the original is still in flight after that, `409` + `Retry-After`.
- **Same key, different body** → `422`. Reusing a key for a different request is a
  client bug, and answering with the wrong order would be worse than an error.
- **No key at all** → an identical order from the same customer within
  `DEDUP_WINDOW_SECONDS` (default 90s) returns the original with `200` and
  `X-Duplicate-Of: <id>`. This is a safety net for clients that retry a timed-out
  request without a key. The tradeoff is deliberate: a customer who genuinely
  re-orders the same items inside the window gets the first order back. Set
  `DEDUP_WINDOW_SECONDS=0` to disable it and rely on keys alone.

Correctness does not depend on Redis. The authority is a
`UNIQUE(scope, idempotency_key)` constraint in Postgres, and the order plus its
idempotency record are written in one transaction — so there is no window in which
an order exists without its key recorded.

## Redis is optional

Redis makes things faster; it is never required for correctness.

| Redis state | Behaviour |
|---|---|
| up | Responses cached (`X-Cache: HIT`/`MISS`); duplicate retries shed before they reach the database |
| down | `X-Cache: BYPASS`, reads served from Postgres, idempotency enforced by the unique constraint and a Postgres advisory lock |

`GET /health/ready` reports `redis: "down"` and lists the degraded capabilities
while still returning 200, because the service is genuinely still serving.

## Pricing

Item prices come from `menu_items`, never from the request body. A `price` sent by
a client is ignored. Ordering an item that is not on the restaurant's menu is a
`400`; ordering a sold-out item is a `409`. Money is summed in integer cents.

## Order status flow

```
pending ──> confirmed ──> preparing ──> picked_up ──> delivered
   │            │
   └──> cancelled <──┘
```

Transitions are enforced, not merely documented: skipping a stage, moving backwards,
or acting on a terminal status returns `409`. Cancellation is only possible from
`pending` or `confirmed`. A rider is claimed on `confirmed` using
`FOR UPDATE SKIP LOCKED`, so simultaneous confirmations never share a rider.

## Authentication

Auth ships **disabled** (`REQUIRE_AUTH=false`) so existing unauthenticated callers
keep working. The server logs a warning at boot while it is off. Enable it with:

```bash
REQUIRE_AUTH=true JWT_SECRET=$(openssl rand -hex 32) npm start
```

Tokens are `Bearer` JWTs. Recognised claims: `role`
(`customer` | `rider` | `staff` | `admin`), `customer_id`, `rider_id`. With auth on:

- Unauthenticated requests to anything but `/health*` get `401`.
- A `customer` sees only their own orders, and `GET /orders/:id` for someone else's
  order is `403` — including via `?customer_id=`.
- Customer email/phone are visible only to `staff`/`admin`.

## Database Schema

- `restaurants` — restaurant profiles and settings
- `riders` — delivery rider profiles
- `customers` — customer profiles
- `orders` — order records with status tracking and `dedup_fingerprint`
- `menu_items` — restaurant menu items with prices (authoritative for pricing)
- `reviews` — customer reviews, one per order, rating 1–5
- `order_idempotency_keys` — durable idempotency records

## Environment Variables

| Variable | Description | Default |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string | — (required) |
| `PORT` | Server port | `3000` |
| `REDIS_URL` | Redis connection string | `redis://localhost:6380` |
| `JWT_SECRET` | Auth token secret | — (required when `REQUIRE_AUTH=true`) |
| `REQUIRE_AUTH` | Enforce authentication | `false` |
| `CORS_ORIGINS` | Comma-separated allowlist; `*` allows all | `http://localhost:3000` |
| `DEFAULT_PAGE_SIZE` | Default `limit` | `20` |
| `MAX_PAGE_SIZE` | Maximum accepted `limit` | `100` |
| `IDEMPOTENCY_TTL_HOURS` | How long a key can be replayed | `24` |
| `DEDUP_WINDOW_SECONDS` | Keyless duplicate window; `0` disables | `90` |
| `CACHE_RESTAURANTS_TTL` | Restaurant cache TTL (s) | `60` |
| `CACHE_ANALYTICS_TTL` | Analytics cache TTL (s) | `120` |
| `RATE_LIMIT_MAX` | Reads per window per IP | `300` |
| `RATE_LIMIT_WRITE_MAX` | Writes per window per IP | `60` |
| `RATE_LIMIT_WINDOW_MS` | Rate limit window | `60000` |
| `DB_POOL_MAX` | Max Postgres connections | `10` |
| `DELIVERY_FEE` | Flat delivery fee | `2.99` |

## Operational notes

- **Pagination is capped** at `MAX_PAGE_SIZE`. An oversized `limit` is a `400`, not a
  full-table scan.
- **Ordering is deterministic** (`created_at DESC, id DESC`), so a row cannot appear
  on two pages.
- **Rate limiting is per process.** Behind more than one instance, back it with a
  shared Redis store so the limit is global rather than per-pod.
- **The connection pool is bounded** (`DB_POOL_MAX`); exhaustion returns `503` with
  `Retry-After` instead of hanging.
- **Async side-effects are still synchronous.** Rider assignment and any future
  notification work happen inside the request. Moving them onto a queue is the next
  step for peak-hour headroom; it is not needed for duplicate prevention, which the
  unique constraint already guarantees.
