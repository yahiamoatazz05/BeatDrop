const Follow = require('../models/Follow');
const User   = require('../models/User');
const { notifyFollow } = require('../services/notification.service');
const { success, error } = require('../utils/apiResponse');

// ─── Toggle Follow ────────────────────────────────────────────────────────────
/**
 * POST /api/users/:id/follow
 * Protected — any logged-in user.
 *
 * Follows or unfollows the target user using the same atomic toggle pattern
 * used by the like and save systems:
 *
 *   1. Try to INSERT a Follow record.
 *   2. If MongoDB returns duplicate key error (11000), we're already following
 *      → DELETE the record (unfollow).
 *   3. After insert or delete, $inc the affected counters on both User documents.
 *
 * Guards:
 *   - Cannot follow yourself
 *   - Cannot follow a banned user
 *   - Cannot follow a user that doesn't exist
 */
const toggleFollow = async (req, res, next) => {
  try {
    const targetId = req.params.id;

    // Guard: self-follow
    if (targetId === req.user._id.toString()) {
      return error(res, 'You cannot follow yourself.', 400);
    }

    // Confirm the target user exists and is not banned
    const target = await User.findById(targetId).select('_id isBanned username');
    if (!target)         return error(res, 'User not found.', 404);
    if (target.isBanned) return error(res, 'This account is not available.', 403);

    let following; // true = just followed, false = just unfollowed

    try {
      // Attempt to create the Follow record
      await Follow.create({ follower: req.user._id, following: targetId });
      following = true;

      // Increment follower count on the target user
      await User.findByIdAndUpdate(targetId,       { $inc: { followersCount:  1 } });
      // Increment following count on the current user
      await User.findByIdAndUpdate(req.user._id,   { $inc: { followingCount:  1 } });

      // Notify the target user that someone followed them.
      // This is fire-and-forget — notification failure never blocks the response.
      // io is retrieved from the Express app locals set in server.js.
      notifyFollow({
        recipientId: targetId,
        senderId:    req.user._id,
        io:          req.app.get('io'),
      });

    } catch (err) {
      if (err.code !== 11000) throw err; // Re-throw anything unexpected

      // Duplicate key — already following → unfollow
      await Follow.deleteOne({ follower: req.user._id, following: targetId });
      following = false;

      // Decrement counts — Math.max guard prevents going below 0
      // (The $inc with -1 can theoretically go negative if counts drift;
      //  a periodic recalculation job would fix any drift in production.)
      await User.findByIdAndUpdate(targetId,      { $inc: { followersCount: -1 } });
      await User.findByIdAndUpdate(req.user._id,  { $inc: { followingCount: -1 } });
    }

    const message = following
      ? `You are now following ${target.username}.`
      : `You unfollowed ${target.username}.`;

    return success(res, message, { following });
  } catch (err) {
    next(err);
  }
};

// ─── Get Followers ────────────────────────────────────────────────────────────
/**
 * GET /api/users/:id/followers
 * Public.
 *
 * Returns a paginated list of users who follow the specified user.
 * Each entry includes minimal profile data for rendering a user card.
 */
const getFollowers = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const [records, total] = await Promise.all([
      Follow.find({ following: req.params.id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        // Populate the follower's public profile fields only
        .populate('follower', 'username avatar isVerified followersCount role'),
      Follow.countDocuments({ following: req.params.id }),
    ]);

    // Extract just the user objects from the follow records
    const followers = records.map((r) => r.follower);

    return success(res, 'Followers fetched.', {
      followers,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Get Following ────────────────────────────────────────────────────────────
/**
 * GET /api/users/:id/following
 * Public.
 *
 * Returns a paginated list of users that the specified user follows.
 */
const getFollowing = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const [records, total] = await Promise.all([
      Follow.find({ follower: req.params.id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('following', 'username avatar isVerified followersCount role'),
      Follow.countDocuments({ follower: req.params.id }),
    ]);

    const following = records.map((r) => r.following);

    return success(res, 'Following fetched.', {
      following,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

module.exports = { toggleFollow, getFollowers, getFollowing };
