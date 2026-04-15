const jwt = require('jsonwebtoken');

/**
 * Generates a short-lived access token (7d by default).
 * @param {string} userId - The MongoDB _id of the user
 * @param {string} role   - The user's role: producer | customer | admin
 */
const generateAccessToken = (userId, role) => {
  return jwt.sign(
    { id: userId, role },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
};

/**
 * Generates a long-lived refresh token (30d by default).
 * Stored client-side (SecureStore on iOS) and used to issue new access tokens.
 */
const generateRefreshToken = (userId) => {
  return jwt.sign(
    { id: userId },
    process.env.JWT_REFRESH_SECRET,
    { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '30d' }
  );
};

module.exports = { generateAccessToken, generateRefreshToken };
