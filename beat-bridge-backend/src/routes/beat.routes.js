/**
 * Beat Routes
 * -----------
 * Route registration order matters in Express — more specific paths must
 * come BEFORE wildcard paths, otherwise Express swallows them.
 *
 * Correct order for this router:
 *   1. Static GET paths  (/my-beats, /genres)               ← no params
 *   2. Param-prefixed GET paths  (/producer/:producerId)     ← named prefix
 *   3. Wildcard GET paths  (/:id, /:id/stream)              ← bare :id last
 *   4. POST / PUT / PATCH / DELETE (safe — methods don't conflict with GETs)
 *
 * If /:id were registered first, a request for GET /my-beats would match it
 * with id = "my-beats" and call getBeat instead of getMyBeats.
 */

const express = require('express');
const jwt     = require('jsonwebtoken');
const User    = require('../models/User');
const router  = express.Router();

const {
  uploadBeat,
  togglePublish,
  getBeat,
  streamBeat,
  getMyBeats,
  updateBeat,
  deleteBeat,
  getBeatsByProducer,
} = require('../controllers/beat.controller');

const { protect }                       = require('../middleware/auth.middleware');
const { producerOnly, producerOrAdmin } = require('../middleware/role.middleware');
const { beatUpload }                    = require('../middleware/upload.middleware');

// ─── Optional Auth ─────────────────────────────────────────────────────────────
/**
 * Attaches req.user if the request carries a valid Bearer token,
 * but does NOT reject the request if no token is present.
 *
 * Used on public beat endpoints so:
 *   - Anonymous users  → previewUrl only (previewGuard strips audioUrl)
 *   - Logged-in buyers → previewGuard can check their purchase history
 *   - Logged-in owners → get their full audioUrl back directly
 *
 * Defined here (before the router calls) so it is in scope when the
 * route definitions below reference it.
 */
async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;

    // No token present — continue as anonymous
    if (!authHeader || !authHeader.startsWith('Bearer ')) return next();

    const token   = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user    = await User.findById(decoded.id);

    // Only attach if the account is active
    if (user && !user.isBanned) req.user = user;
  } catch {
    // Expired or malformed token on a public route — treat as anonymous,
    // do not reject the request.
  }
  next();
}

// ─── 1. Static paths (no URL params) ─────────────────────────────────────────

// Available genres list — used by the mobile upload form to populate the picker
router.get('/genres', (req, res) => {
  const Beat = require('../models/Beat');
  res.json({ success: true, data: { genres: Beat.GENRES, licenseTypes: Beat.LICENSE_TYPES } });
});

// Producer's own full catalogue (drafts + published + banned + exclusive)
router.get('/my-beats', protect, producerOnly, getMyBeats);

// ─── 2. Param-prefixed paths ──────────────────────────────────────────────────

// Public profile beats — published + non-exclusive only
router.get('/producer/:producerId', optionalAuth, getBeatsByProducer);

// ─── 3. Wildcard :id paths ────────────────────────────────────────────────────

// Single beat detail — public with optional auth for entitlement check
router.get('/:id',        optionalAuth, getBeat);

// Full audio access — buyers, producers (own beat), admins only
router.get('/:id/stream', protect, streamBeat);

// ─── 4. Write operations (no ordering concern with GETs) ──────────────────────

// Upload a new beat (multipart/form-data)
router.post('/',               protect, producerOnly,    beatUpload, uploadBeat);

// Toggle draft ↔ published
router.patch('/:id/publish',   protect, producerOnly,    togglePublish);

// Update metadata fields
router.put('/:id',             protect, producerOnly,    updateBeat);

// Delete — producers can delete own beats; admins can delete any
router.delete('/:id',          protect, producerOrAdmin, deleteBeat);

module.exports = router;
