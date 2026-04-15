/**
 * Order Routes
 * ------------
 * All purchase-related endpoints that go through normal body parsing.
 * The Stripe webhook route is intentionally NOT here — it must be mounted
 * BEFORE express.json() in app.js because it needs the raw request body.
 *
 * Routes (all protected — must be logged in to buy):
 *
 *   POST /checkout/:beatId   → Initiate or retry a purchase
 *   GET  /                   → List current user's completed orders
 *   GET  /owns/:beatId       → Check if the current user owns a specific beat
 *
 * Mounted at /api/orders in app.js (after the webhook route).
 */

const express = require('express');
const router  = express.Router();

const {
  checkout,
  getMyOrders,
  checkOwnership,
} = require('../controllers/order.controller');

const { protect } = require('../middleware/auth.middleware');

// All order routes require authentication
router.use(protect);

// ── Static paths first (avoids :beatId shadowing) ─────────────────────────────

// List the current user's completed purchases
router.get('/', getMyOrders);

// Check if the current user owns a specific beat
// Must be before any route that could catch it with a wildcard
router.get('/owns/:beatId', checkOwnership);

// ── Purchase flow ──────────────────────────────────────────────────────────────

// Create or retry a checkout session for a beat
router.post('/checkout/:beatId', checkout);

module.exports = router;
