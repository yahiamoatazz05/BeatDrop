const mongoose = require('mongoose');

/**
 * BeatLike — records that a specific user liked a specific beat.
 *
 * Why a separate collection instead of an array on the Beat document?
 *   - An array on Beat would grow unboundedly and slow down every beat query.
 *   - A separate collection keeps Beat documents small and lean.
 *   - It lets us easily check "did THIS user like THIS beat?" with a single
 *     indexed lookup: BeatLike.findOne({ user, beat }).
 *
 * The denormalized `likesCount` on Beat is kept in sync by the interaction
 * controller using $inc — it avoids counting this collection on every read.
 */
const beatLikeSchema = new mongoose.Schema(
  {
    user: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
    },
    beat: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'Beat',
      required: true,
    },
  },
  {
    // We only need createdAt — updatedAt is unnecessary for an immutable like record
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// ── Compound unique index ──────────────────────────────────────────────────────
// Enforces "one like per user per beat" at the database level.
// MongoDB will throw a duplicate key error (code 11000) if violated.
beatLikeSchema.index({ user: 1, beat: 1 }, { unique: true });

// ── Beat index ─────────────────────────────────────────────────────────────────
// Speeds up "how many likes does this beat have?" style queries.
beatLikeSchema.index({ beat: 1 });

module.exports = mongoose.model('BeatLike', beatLikeSchema);
