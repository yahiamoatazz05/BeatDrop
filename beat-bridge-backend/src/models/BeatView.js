const mongoose = require('mongoose');

/**
 * BeatView — deduplication record for logged-in user views.
 *
 * MVP view tracking strategy:
 *
 *   Logged-in users:
 *     We attempt to insert a BeatView document. If MongoDB rejects it with a
 *     duplicate key error (11000), the user has already viewed this beat and
 *     we skip the $inc. This avoids an explicit read-before-write check —
 *     we rely on the unique index as the guard instead.
 *
 *   Anonymous users:
 *     We skip BeatView entirely and directly $inc the beat's viewsCount.
 *     Anonymous views are accepted without deduplication for MVP simplicity.
 *     (In a future version, IP-based or fingerprint-based dedup can be added.)
 *
 * Views are NOT counted from GET /beats/:id (which fires on every page open).
 * They are only counted from POST /beats/:id/view — a deliberate action the
 * mobile client fires after the user has played the preview for at least N seconds.
 */
const beatViewSchema = new mongoose.Schema(
  {
    user: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true, // Only logged-in views are stored here
    },
    beat: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'Beat',
      required: true,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// One view record per user per beat — duplicate insert triggers 11000 error
beatViewSchema.index({ user: 1, beat: 1 }, { unique: true });

module.exports = mongoose.model('BeatView', beatViewSchema);
