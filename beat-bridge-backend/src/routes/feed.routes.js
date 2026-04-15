const express = require('express');
const jwt     = require('jsonwebtoken');
const User    = require('../models/User');
const router  = express.Router();

const {
  getForYouFeed,
  getExploreFeed,
  getBeatsByGenre,
  getTopProducers,
} = require('../controllers/feed.controller');

// ─── Optional Auth ─────────────────────────────────────────────────────────────
// Feed endpoints are public but benefit from knowing who is asking.
// Logged-in users get personalised genre bonuses in the For You feed.
// Anonymous users get a popularity-ranked feed — still fully functional.
async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return next();

    const token   = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user    = await User.findById(decoded.id);

    if (user && !user.isBanned) req.user = user;
  } catch {
    // Expired / invalid token on a public route — treat as anonymous
  }
  next();
}

// ── All feed routes use optionalAuth ──────────────────────────────────────────

// For You feed — personalised if logged in, popular if guest
router.get('/foryou',          optionalAuth, getForYouFeed);

// Explore feed — optional genre + sort filter
router.get('/explore',         optionalAuth, getExploreFeed);

// Genre detail page — e.g. GET /api/feed/genre/Trap
router.get('/genre/:genre',    optionalAuth, getBeatsByGenre);

// Top producers widget on the Explore screen
router.get('/top-producers',   getTopProducers);

module.exports = router;
