const jwt  = require('jsonwebtoken');
const User = require('../models/User');
const { error } = require('../utils/apiResponse');

/**
 * Protects any route that requires an authenticated user.
 *
 * Expects:  Authorization: Bearer <accessToken>
 * Attaches: req.user  — full Mongoose document (password excluded via select:false)
 *
 * Failure cases handled:
 *   - Missing / malformed header       → 401
 *   - Invalid token signature          → 401
 *   - Expired token                    → 401 (client should call /auth/refresh)
 *   - User deleted after token issued  → 401
 *   - User is banned                   → 403
 */
const protect = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return error(res, 'No token provided. Please log in.', 401);
    }

    const token   = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Confirm user still exists (e.g. account deleted by admin)
    const user = await User.findById(decoded.id);
    if (!user)         return error(res, 'User no longer exists.', 401);
    if (user.isBanned) return error(res, 'Your account has been suspended.', 403);

    req.user = user;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return error(res, 'Token expired. Please refresh your session.', 401);
    }
    return error(res, 'Invalid token.', 401);
  }
};

module.exports = { protect };
