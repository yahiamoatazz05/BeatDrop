const mongoose = require('mongoose');

/**
 * Follow — a directed relationship between two users.
 *
 * "follower follows following"
 *
 *   follower  = the user who clicked Follow
 *   following = the user being followed
 *
 * Why store this as a separate collection (not an array on User)?
 *   Arrays on a User document grow unboundedly and would make every
 *   user fetch expensive. A separate collection lets us:
 *     - Page through followers/following lists efficiently
 *     - Check "is A following B?" with a single indexed lookup
 *     - Keep User documents small and fast to load
 *
 * The denormalized `followersCount` / `followingCount` on the User model
 * are kept in sync by the follow controller using $inc — they power fast
 * profile card renders without hitting this collection on every request.
 */
const followSchema = new mongoose.Schema(
  {
    // The user who initiated the follow action
    follower: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
    },

    // The user being followed
    following: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
    },
  },
  {
    // Only createdAt is meaningful — updatedAt has no use for a follow record
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// ── Indexes ────────────────────────────────────────────────────────────────────

// Unique compound index — enforces "one follow per directed pair" at DB level.
// Also powers the "is A following B?" lookup used by the isFollowing flag.
followSchema.index({ follower: 1, following: 1 }, { unique: true });

// "Get all followers of user X" — used by the followers list endpoint
followSchema.index({ following: 1, createdAt: -1 });

// "Get all users that user X follows" — used by the following list endpoint
followSchema.index({ follower: 1, createdAt: -1 });

module.exports = mongoose.model('Follow', followSchema);
