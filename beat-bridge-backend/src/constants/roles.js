/**
 * Single source of truth for user roles.
 * Import this anywhere you need to reference or compare roles
 * instead of using magic strings like 'admin', 'producer', 'customer'.
 */
const ROLES = Object.freeze({
  PRODUCER: 'producer',
  CUSTOMER: 'customer',
  ADMIN:    'admin',
});

module.exports = ROLES;
