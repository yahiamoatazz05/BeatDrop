const jwt  = require('jsonwebtoken');
const User = require('../models/User');
const { generateAccessToken, generateRefreshToken } = require('../utils/generateToken');
const { success, error } = require('../utils/apiResponse');

// ─── Register ─────────────────────────────────────────────────────────────────
/**
 * POST /api/auth/register
 * Body: { username, email, password, role? }
 *
 * Role is validated by validate.middleware to only accept 'producer' | 'customer'.
 * 'admin' accounts are created exclusively through a DB seed or admin panel.
 */
const register = async (req, res, next) => {
  try {
    const { username, email, password, role } = req.body;

    const user = await User.create({ username, email, password, role });

    const accessToken  = generateAccessToken(user._id, user.role);
    const refreshToken = generateRefreshToken(user._id);

    return success(
      res,
      'Account created successfully.',
      { accessToken, refreshToken, user },
      201
    );
  } catch (err) {
    next(err);
  }
};

// ─── Login ────────────────────────────────────────────────────────────────────
/**
 * POST /api/auth/login
 * Body: { email, password }
 */
const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    // password field has select:false — must opt-in explicitly
    const user = await User.findOne({ email }).select('+password');
    if (!user)         return error(res, 'Invalid email or password.', 401);
    if (user.isBanned) return error(res, 'Your account has been suspended.', 403);

    const isMatch = await user.comparePassword(password);
    if (!isMatch) return error(res, 'Invalid email or password.', 401);

    const accessToken  = generateAccessToken(user._id, user.role);
    const refreshToken = generateRefreshToken(user._id);

    // toJSON transform strips the password before the response is sent
    return success(res, 'Logged in successfully.', {
      accessToken,
      refreshToken,
      user,
    });
  } catch (err) {
    next(err);
  }
};

// ─── Refresh Token ────────────────────────────────────────────────────────────
/**
 * POST /api/auth/refresh
 * Body: { refreshToken }
 *
 * The Expo app calls this silently whenever an API request returns 401.
 * Issues a fresh access token without forcing the user to log in again.
 */
const refresh = async (req, res, next) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) return error(res, 'Refresh token is required.', 400);

    const decoded = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);

    const user = await User.findById(decoded.id);
    if (!user)         return error(res, 'User not found.', 401);
    if (user.isBanned) return error(res, 'Your account has been suspended.', 403);

    const newAccessToken = generateAccessToken(user._id, user.role);

    return success(res, 'Token refreshed.', { accessToken: newAccessToken });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return error(res, 'Session expired. Please log in again.', 401);
    }
    next(err);
  }
};

// ─── Get Current User ─────────────────────────────────────────────────────────
/**
 * GET /api/auth/me
 * Protected — returns the authenticated user's full profile.
 * The toJSON transform on the model ensures password is never included.
 */
const getMe = async (req, res) => {
  return success(res, 'Current user fetched.', { user: req.user });
};

// ─── Change Password ──────────────────────────────────────────────────────────
/**
 * PUT /api/auth/change-password
 * Protected — Body: { currentPassword, newPassword }
 *
 * Requires the current password to prevent unauthorized changes
 * if a device is left unlocked.
 */
const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;

    // Re-fetch user with password (it's excluded by default)
    const user = await User.findById(req.user._id).select('+password');

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) return error(res, 'Current password is incorrect.', 401);

    if (currentPassword === newPassword) {
      return error(res, 'New password must be different from the current password.', 400);
    }

    user.password = newPassword; // pre('save') hook will hash it
    await user.save();

    return success(res, 'Password changed successfully.');
  } catch (err) {
    next(err);
  }
};

// ─── Update Expo Push Token ───────────────────────────────────────────────────
/**
 * PUT /api/auth/push-token
 * Protected — Body: { expoPushToken }
 *
 * Called by the Expo app after the user grants notification permissions.
 * The token is stored with select:false so it never leaks in public responses.
 */
const updatePushToken = async (req, res, next) => {
  try {
    const { expoPushToken } = req.body;

    if (!expoPushToken) {
      return error(res, 'expoPushToken is required.', 400);
    }

    await User.findByIdAndUpdate(req.user._id, { expoPushToken });

    return success(res, 'Push token updated successfully.');
  } catch (err) {
    next(err);
  }
};

module.exports = { register, login, refresh, getMe, changePassword, updatePushToken };
