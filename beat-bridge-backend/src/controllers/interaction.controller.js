const Beat     = require('../models/Beat');
const BeatLike = require('../models/BeatLike');
const BeatSave = require('../models/BeatSave');
const BeatView = require('../models/BeatView');
const User     = require('../models/User');
const { success, error } = require('../utils/apiResponse');

// ─── Helper: check beat exists and is publicly accessible ─────────────────────
/**
 * Fetches a beat that must be published and not banned.
 * Returns null if not found — callers handle the 404.
 *
 * Interactions (like/save/view) are only permitted on visible beats.
 * We don't want users building up likes on deleted or banned beats.
 */
const findPublicBeat = (beatId) =>
  Beat.findOne({ _id: beatId, isPublished: true, isBanned: false });

// ─── Toggle Like ──────────────────────────────────────────────────────────────
/**
 * POST /api/beats/:id/like
 * Protected — any logged-in user.
 *
 * Toggles the like state for the current user on the specified beat.
 *
 * How the toggle works:
 *   1. Try to insert a BeatLike document.
 *   2. If MongoDB returns a duplicate key error (code 11000), the user already
 *      liked this beat — so we DELETE the existing record (unlike).
 *   3. After insert or delete, $inc the beat's likesCount by +1 or -1.
 *
 * Why use a try/catch on the insert instead of a findOne first?
 *   A findOne → create approach has a race condition: two simultaneous requests
 *   could both pass the findOne check and both try to insert.
 *   Using the unique index as the guard is atomic and race-condition-free.
 *
 * Additionally updates the user's genreInterests so the feed algorithm learns
 * from their behaviour over time.
 */
const toggleLike = async (req, res, next) => {
  try {
    const beat = await findPublicBeat(req.params.id);
    if (!beat) return error(res, 'Beat not found.', 404);

    let liked; // true = just liked, false = just unliked

    try {
      // Attempt to create the like record
      await BeatLike.create({ user: req.user._id, beat: beat._id });
      liked = true;

      // Increment the denormalized counter on the Beat document
      await Beat.findByIdAndUpdate(beat._id, { $inc: { likesCount: 1 } });

      // ── Passive genre learning ──────────────────────────────────────────────
      // Add the beat's genre to the user's interests if it isn't already there.
      // $addToSet prevents duplicates without a read-first check.
      // This is what personalises the For You feed over time.
      await User.findByIdAndUpdate(req.user._id, {
        $addToSet: { genreInterests: beat.genre },
      });

    } catch (err) {
      if (err.code !== 11000) throw err; // Re-throw unexpected errors

      // Duplicate key — user already liked this beat → unlike it
      await BeatLike.deleteOne({ user: req.user._id, beat: beat._id });
      await Beat.findByIdAndUpdate(beat._id, { $inc: { likesCount: -1 } });
      liked = false;
    }

    const message = liked ? 'Beat liked.' : 'Beat unliked.';
    return success(res, message, { liked });
  } catch (err) {
    next(err);
  }
};

// ─── Toggle Save ──────────────────────────────────────────────────────────────
/**
 * POST /api/beats/:id/save
 * Protected — any logged-in user.
 *
 * Saves or un-saves a beat. Saved beats appear in the user's collection
 * (accessible from their profile / library screen on the mobile app).
 *
 * Same atomic toggle pattern as toggleLike.
 */
const toggleSave = async (req, res, next) => {
  try {
    const beat = await findPublicBeat(req.params.id);
    if (!beat) return error(res, 'Beat not found.', 404);

    let saved;

    try {
      await BeatSave.create({ user: req.user._id, beat: beat._id });
      saved = true;
      await Beat.findByIdAndUpdate(beat._id, { $inc: { savesCount: 1 } });

      // Saving a beat is also a genre interest signal — weight it the same as liking
      await User.findByIdAndUpdate(req.user._id, {
        $addToSet: { genreInterests: beat.genre },
      });

    } catch (err) {
      if (err.code !== 11000) throw err;

      await BeatSave.deleteOne({ user: req.user._id, beat: beat._id });
      await Beat.findByIdAndUpdate(beat._id, { $inc: { savesCount: -1 } });
      saved = false;
    }

    const message = saved ? 'Beat saved.' : 'Beat removed from saved.';
    return success(res, message, { saved });
  } catch (err) {
    next(err);
  }
};

// ─── Register View ────────────────────────────────────────────────────────────
/**
 * POST /api/beats/:id/view
 * Optional auth — works for guests and logged-in users.
 *
 * Called by the mobile client after the user has played the preview
 * for a meaningful duration (e.g. ≥5 seconds). The client controls when
 * to fire this — we deliberately do NOT trigger it on page open.
 *
 * Deduplication strategy:
 *   Logged-in users:   BeatView unique index prevents counting twice.
 *                      MongoDB 11000 error = already counted, silently skip.
 *   Anonymous users:   No dedup — just increment. Accepted inflation for MVP.
 *
 * View counting also contributes to passive genre learning for logged-in users.
 */
const registerView = async (req, res, next) => {
  try {
    const beat = await findPublicBeat(req.params.id);
    if (!beat) return error(res, 'Beat not found.', 404);

    if (req.user) {
      // ── Logged-in path: deduped via unique index ─────────────────────────────
      try {
        await BeatView.create({ user: req.user._id, beat: beat._id });

        // Only increment and learn if this is a new view (insert succeeded)
        await Beat.findByIdAndUpdate(beat._id, { $inc: { viewsCount: 1 } });

        await User.findByIdAndUpdate(req.user._id, {
          $addToSet: { genreInterests: beat.genre },
        });

      } catch (err) {
        if (err.code !== 11000) throw err;
        // 11000 = already viewed — do nothing, return success silently
      }
    } else {
      // ── Anonymous path: no dedup, increment directly ──────────────────────────
      await Beat.findByIdAndUpdate(beat._id, { $inc: { viewsCount: 1 } });
    }

    // Always return success — the client doesn't need to know if it was deduped
    return success(res, 'View registered.');
  } catch (err) {
    next(err);
  }
};

// ─── Get Interaction State ────────────────────────────────────────────────────
/**
 * GET /api/beats/:id/interactions
 * Protected — returns the current user's like/save state for a specific beat.
 *
 * Used by the beat detail screen on first load to set toggle button states.
 * The feed already includes isLiked/isSaved via enrichWithInteractions,
 * but this endpoint handles the case where a user navigates directly to a beat.
 */
const getInteractionState = async (req, res, next) => {
  try {
    const beatId = req.params.id;

    // Run both lookups in parallel — they are independent queries
    const [likeRecord, saveRecord] = await Promise.all([
      BeatLike.findOne({ user: req.user._id, beat: beatId }),
      BeatSave.findOne({ user: req.user._id, beat: beatId }),
    ]);

    return success(res, 'Interaction state fetched.', {
      isLiked: !!likeRecord,
      isSaved: !!saveRecord,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = { toggleLike, toggleSave, registerView, getInteractionState };
