const mongoose = require('mongoose');

/**
 * BeatSave — records that a specific user saved a beat to their collection.
 *
 * A "save" is a stronger intent signal than a "like" — it means the user
 * wants to come back and potentially purchase this beat. The feed algorithm
 * weights saves at 5× vs likes at 3×.
 *
 * The saved beats collection (buyer library wishlist) is powered by querying
 * this collection for all beats saved by a user.
 */
const beatSaveSchema = new mongoose.Schema(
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
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// One save per user per beat
beatSaveSchema.index({ user: 1, beat: 1 }, { unique: true });

// Supports "get all beats saved by user" query on the saved beats page
beatSaveSchema.index({ user: 1, createdAt: -1 });

module.exports = mongoose.model('BeatSave', beatSaveSchema);
