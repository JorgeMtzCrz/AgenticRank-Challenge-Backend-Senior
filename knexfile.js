const config = require('./src/config');

// A bounded pool matters under peak load: without `max`, a traffic spike opens
// connections until Postgres refuses them and every request fails. With it,
// requests queue briefly and `acquireTimeoutMillis` turns exhaustion into a
// fast 503 instead of a hung socket.
const base = {
  client: 'pg',
  connection: config.databaseUrl,
  pool: {
    min: config.dbPool.min,
    max: config.dbPool.max,
    acquireTimeoutMillis: config.dbPool.acquireTimeoutMillis,
  },
  migrations: { directory: './src/migrations' },
  seeds: { directory: './src/seeds' },
};

module.exports = {
  development: base,
  test: { ...base, pool: { ...base.pool, min: 1 } },
  production: { ...base, pool: { ...base.pool, min: 2 } },
};
