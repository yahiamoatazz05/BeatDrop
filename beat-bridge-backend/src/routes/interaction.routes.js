const express = require('express');
const jwt     = require('jsonwebtoken');
const User    = require('../models/User');
const router  = express.Router();

const {
  toggleLike,
  toggleSave,
  registerView,
  getInteractionState,
} = require('../controllers/interaction.controller');

const { protect } = require('../middleware/auth.middleware');

// ─── Optional Auth (for view endpoint) ────────────────────────────────────────
// Views can be registered by both anonymous and logged-in users.
// Anonymous views skip deduplication; logged-in views are deduplicated.
async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return next();

    const token   = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user    = await User.findById(decoded.id);

    if (user && !user.isBanned) req.user = user;
  } catch {
    // Treat invalid/expired token as anonymous on this public route
  }
  next();
}

// ── Routes ────────────────────────────────────────────────────────────────────
// These are mounted at /api/beats in app.js, so the full paths are:
//   POST   /api/beats/:id/like
//   POST   /api/beats/:id/save
//   POST   /api/beats/:id/view
//   GET    /api/beats/:id/interactions

// Like toggle — requires login (who liked must be recorded)
router.post('/:id/like',         protect,      toggleLike);

// Save toggle — requires login (saved beats belong to a user's collection)
router.post('/:id/save',         protect,      toggleSave);

// View registration — optional auth (anonymous views are counted too)
router.post('/:id/view',         optionalAuth, registerView);

// Get the current user's like/save state for a single beat
router.get ('/:id/interactions', protect,      getInteractionState);

module.exports = router;
