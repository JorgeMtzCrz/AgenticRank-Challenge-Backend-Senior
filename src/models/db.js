const knex = require('knex');
const knexfile = require('../../knexfile');
const appConfig = require('../config');

// Previously hardcoded to `development`, so a production deploy silently ran
// the development pool settings.
const environment = knexfile[appConfig.env] ? appConfig.env : 'development';

const db = knex(knexfile[environment]);

module.exports = db;
