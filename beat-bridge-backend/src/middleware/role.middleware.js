const { error } = require('../utils/apiResponse');
const ROLES     = require('../constants/roles');

/**
 * Role-based access control middleware.
 *
 * Usage:
 *   router.delete('/:id', protect, requireRole(ROLES.ADMIN), deleteUser);
 *   router.post('/upload', protect, requireRole(ROLES.PRODUCER), uploadBeat);
 *   router.post('/buy',    protect, requireRole(ROLES.CUSTOMER, ROLES.PRODUCER), purchase);
 *
 * Must be placed AFTER `protect` so req.user is already attached.
 *
 * @param  {...string} roles - One or more accepted role values from ROLES
 */
const requireRole = (...roles) => {
  return (req, res, next) => {
    // protect() must run first
    if (!req.user) {
      return error(res, 'Not authenticated.', 401);
    }

    if (!roles.includes(req.user.role)) {
      return error(
        res,
        `Access denied. This action requires the role: ${roles.join(' or ')}.`,
        403
      );
    }

    next();
  };
};

/**
 * Convenience shorthand guards — keeps route files readable.
 *
 * Example:
 *   router.post('/upload', protect, producerOnly, uploadBeat);
 */
const adminOnly    = requireRole(ROLES.ADMIN);
const producerOnly = requireRole(ROLES.PRODUCER);
const customerOnly = requireRole(ROLES.CUSTOMER);

// Admins can also act as producers on some routes (e.g. moderation)
const producerOrAdmin = requireRole(ROLES.PRODUCER, ROLES.ADMIN);

module.exports = { requireRole, adminOnly, producerOnly, customerOnly, producerOrAdmin };
