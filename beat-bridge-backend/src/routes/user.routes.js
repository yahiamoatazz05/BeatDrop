/**
 * User Routes
 * -----------
 * Route ordering is critical here.
 *
 * Rule: all static paths (/me, /me/...) MUST be registered before
 * the wildcard path (/:id). Otherwise Express matches /me as /:id
 * with id = "me" and calls the wrong handler.
 *
 * Correct order:
 *   1. /me            — current user profile (static)
 *   2. /me/avatar     — avatar upload (static)
 *   3. /me/library/*  — library endpoints (static, most specific first)
 *   4. /:id           — public profile (wildcard — registered last)
 *   5. /:id/beats     — profile beats (wildcard with suffix)
 *   6. /:id/follow    — follow toggle (wildcard with suffix)
 *   7. /:id/followers — followers list (wildcard with suffix)
 *   8. /:id/following — following list (wildcard with suffix)
 */

const express = require('express');
const jwt     = require('jsonwebtoken');
const User    = require('../models/User');
const router  = express.Router();

// ── Controllers ───────────────────────────────────────────────────────────────
const {
  getPublicProfile,
  getMyProfile,
  updateMyProfile,
  updateAvatar,
  getProfileBeats,
} = require('../controllers/user.controller');

const { toggleFollow, getFollowers, getFollowing } =
  require('../controllers/follow.controller');

const { getSavedBeats, getPurchasedBeats } =
  require('../controllers/library.controller');

// ── Middleware ─────────────────────────────────────────────────────────────────
const { protect }        = require('../middleware/auth.middleware');
const { avatarUpload }   = require('../middleware/upload.middleware');

// ─── Optional auth ─────────────────────────────────────────────────────────────
// Attaches req.user if a valid token is present, but never rejects the request.
// Used on public profile routes so logged-in users get the isFollowing flag
// and owners get visibility into their own drafts.
async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return next();

    const token   = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user    = await User.findById(decoded.id);

    if (user && !user.isBanned) req.user = user;
  } catch {
    // Expired or invalid token on a public route — continue as anonymous
  }
  next();
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Static /me routes  (must come before /:id)
// ─────────────────────────────────────────────────────────────────────────────

// Private profile — all fields including email, earnings, draft count
router.get('/me',           protect, getMyProfile);

// Update text fields (bio, username, socialLinks, genreInterests)
router.put('/me',           protect, updateMyProfile);

// Avatar — multipart upload, single image field named "avatar"
router.patch('/me/avatar',  protect, avatarUpload, updateAvatar);

// ─────────────────────────────────────────────────────────────────────────────
// 2. Library routes  (static — before /:id)
// ─────────────────────────────────────────────────────────────────────────────

// Wishlist — beats the user has saved (previewUrl only, no audioUrl)
router.get('/me/library/saved',     protect, getSavedBeats);

// Owned — beats the user has purchased (audioUrl included)
router.get('/me/library/purchased', protect, getPurchasedBeats);

// ─────────────────────────────────────────────────────────────────────────────
// 3. Public wildcard routes  (registered last)
// ─────────────────────────────────────────────────────────────────────────────

// Public profile — optionalAuth so owner sees isFollowing=false, others see correct flag
router.get('/:id',           optionalAuth, getPublicProfile);

// Profile's beat listing — owner sees drafts, public sees only published
router.get('/:id/beats',     optionalAuth, getProfileBeats);

// Follow toggle — requires login
router.post('/:id/follow',   protect,      toggleFollow);

// Followers / following lists — public
router.get('/:id/followers', getFollowers);
router.get('/:id/following', getFollowing);

module.exports = router;
