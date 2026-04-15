const User     = require('../models/User');
const Beat     = require('../models/Beat');
const Follow   = require('../models/Follow');
const BeatLike = require('../models/BeatLike');
const BeatSave = require('../models/BeatSave');
const { uploadToCloudinary } = require('../middleware/upload.middleware');
const { deleteAvatarAsset }  = require('../services/cloudinary.service');
const { sanitizeBeats }      = require('../utils/previewGuard');
const { success, error }     = require('../utils/apiResponse');
const ROLES                  = require('../constants/roles');

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Build profile stats for any user.
 * Runs all count queries in parallel with Promise.all for performance.
 *
 * For producers:  includes published beat count + engagement totals
 * For all users:  includes liked + saved beat counts
 * ownerView=true: adds draft count (only the owner or admin should see this)
 *
 * @param {object}  user      - Mongoose User document
 * @param {boolean} ownerView - true when the profile owner is viewing themselves
 */
const buildStats = async (user, ownerView = false) => {
  // Base counts that apply to every user role
  const baseQueries = [
    Beat.countDocuments({ producer: user._id, ...Beat.publicFilter() }), // published beats
    BeatLike.countDocuments({ user: user._id }),                          // beats this user liked
    BeatSave.countDocuments({ user: user._id }),                          // beats this user saved
  ];

  const [publishedBeatsCount, likedBeatsCount, savedBeatsCount] =
    await Promise.all(baseQueries);

  const stats = {
    publishedBeatsCount,
    likedBeatsCount,
    savedBeatsCount,
    // followersCount / followingCount live on the User doc itself — no extra query needed
    followersCount: user.followersCount,
    followingCount: user.followingCount,
  };

  // Extra stats only the owner sees (avoids exposing draft count to strangers)
  if (ownerView) {
    const draftBeatsCount = await Beat.countDocuments({
      producer:    user._id,
      isPublished: false,
    });
    stats.draftBeatsCount = draftBeatsCount;
  }

  // Aggregate total engagement across all producer beats
  if (user.role === ROLES.PRODUCER) {
    const [engagementResult] = await Beat.aggregate([
      { $match: { producer: user._id } },
      {
        $group: {
          _id:            null,
          totalLikes:     { $sum: '$likesCount'     },
          totalViews:     { $sum: '$viewsCount'     },
          totalPurchases: { $sum: '$purchasesCount' },
        },
      },
    ]);

    if (engagementResult) {
      stats.totalLikes     = engagementResult.totalLikes;
      stats.totalViews     = engagementResult.totalViews;
      stats.totalPurchases = engagementResult.totalPurchases;
    } else {
      // Producer exists but has no beats yet
      stats.totalLikes     = 0;
      stats.totalViews     = 0;
      stats.totalPurchases = 0;
    }
  }

  return stats;
};

/**
 * Fields that are safe to show on a public profile.
 * totalEarnings and genreInterests are private — only shown on /me.
 */
const PUBLIC_USER_FIELDS =
  'username avatar bio role isVerified followersCount followingCount socialLinks createdAt';

// ─── Get Public Profile ───────────────────────────────────────────────────────
/**
 * GET /api/users/:id
 * Optional auth.
 *
 * Returns the public-facing profile of any user.
 * If the requester is logged in, attaches an `isFollowing` boolean so the
 * mobile Follow button knows its initial state.
 *
 * Banned users' profiles ARE returned (their beats are hidden elsewhere),
 * but a `isBanned` flag is exposed so the UI can display a warning banner.
 */
const getPublicProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.params.id).select(PUBLIC_USER_FIELDS + ' isBanned');
    if (!user) return error(res, 'User not found.', 404);

    // Stats are public — producers' engagement metrics build trust
    const stats = await buildStats(user, /* ownerView */ false);

    // Attach follow state for logged-in viewers
    let isFollowing = false;
    if (req.user && req.user._id.toString() !== user._id.toString()) {
      const followRecord = await Follow.findOne({
        follower:  req.user._id,
        following: user._id,
      });
      isFollowing = !!followRecord;
    }

    return success(res, 'Profile fetched.', { user, stats, isFollowing });
  } catch (err) {
    next(err);
  }
};

// ─── Get My Profile (private) ─────────────────────────────────────────────────
/**
 * GET /api/users/me
 * Protected — current user only.
 *
 * Returns the full profile including private fields (email, genreInterests,
 * totalEarnings) and owner-only stats (draft count).
 *
 * req.user is already attached by the protect middleware — no extra DB fetch needed.
 */
const getMyProfile = async (req, res, next) => {
  try {
    // Refresh from DB to get the latest counts (req.user was set at token verify time)
    const user = await User.findById(req.user._id);
    if (!user) return error(res, 'User not found.', 404);

    const stats = await buildStats(user, /* ownerView */ true);

    // Private profile includes email + totalEarnings — never exposed on public route
    return success(res, 'My profile fetched.', {
      user: {
        ...user.toJSON(),
        email:         user.email,         // toJSON strips nothing here but being explicit
        genreInterests: user.genreInterests,
        totalEarnings:  user.totalEarnings,
      },
      stats,
    });
  } catch (err) {
    next(err);
  }
};

// ─── Update My Profile ────────────────────────────────────────────────────────
/**
 * PUT /api/users/me
 * Protected — current user only.
 *
 * Allows updating: username, bio, socialLinks, genreInterests.
 * Avatar upload is handled separately below.
 *
 * Fields that CANNOT be changed here:
 *   email → has a dedicated change-email flow (future step)
 *   password → use PUT /api/auth/change-password
 *   role, isBanned, isVerified → admin-only via admin panel
 *   followersCount, followingCount → managed by follow system
 */
const updateMyProfile = async (req, res, next) => {
  try {
    const UPDATABLE = ['username', 'bio', 'genreInterests', 'socialLinks'];
    const updates   = {};

    UPDATABLE.forEach((field) => {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    });

    // Validate genreInterests — must all be known genres
    if (updates.genreInterests) {
      if (!Array.isArray(updates.genreInterests)) {
        return error(res, 'genreInterests must be an array of genre strings.', 400);
      }
      const invalid = updates.genreInterests.filter((g) => !Beat.GENRES.includes(g));
      if (invalid.length > 0) {
        return error(res, `Unknown genres: ${invalid.join(', ')}`, 400);
      }
    }

    const updated = await User.findByIdAndUpdate(
      req.user._id,
      updates,
      { new: true, runValidators: true }
    );

    return success(res, 'Profile updated.', { user: updated });
  } catch (err) {
    next(err);
  }
};

// ─── Update Avatar ────────────────────────────────────────────────────────────
/**
 * PATCH /api/users/me/avatar
 * Protected — multipart/form-data with a single `avatar` file field.
 *
 * Uploads the new avatar to Cloudinary, updates the user document,
 * then deletes the old Cloudinary asset so storage doesn't accumulate.
 */
const updateAvatar = async (req, res, next) => {
  try {
    if (!req.file) return error(res, 'Avatar image file is required.', 400);

    // Upload the new image to Cloudinary
    const result = await uploadToCloudinary(req.file.buffer, {
      folder:         'beatbridge/avatars',
      resource_type:  'image',
      transformation: [{ width: 400, height: 400, crop: 'fill', gravity: 'face' }],
    });

    // Fetch the user to get the old avatar's public_id before overwriting
    const user = await User.findById(req.user._id).select('avatar');

    // Persist the new URL
    const updated = await User.findByIdAndUpdate(
      req.user._id,
      { avatar: result.secure_url },
      { new: true }
    );

    // Delete the old avatar from Cloudinary after the update succeeds.
    // We do this after the update (not before) to avoid a gap where the user
    // has no avatar if the upload fails.
    if (user.avatar) {
      // Extract the public_id from the existing Cloudinary URL
      // URL format: https://res.cloudinary.com/<cloud>/image/upload/<version>/<public_id>.<ext>
      const parts    = user.avatar.split('/');
      const fileName = parts[parts.length - 1];                 // e.g. "abc123.jpg"
      const folder   = parts[parts.length - 2];                 // e.g. "avatars"
      const publicId = `beatbridge/${folder}/${fileName.split('.')[0]}`;
      await deleteAvatarAsset(publicId);
    }

    return success(res, 'Avatar updated.', { avatar: updated.avatar });
  } catch (err) {
    next(err);
  }
};

// ─── Get Profile Beats ────────────────────────────────────────────────────────
/**
 * GET /api/users/:id/beats
 * Optional auth.
 *
 * Returns beats for a user's profile page.
 *
 * Visibility rules:
 *   Public visitor    → only published, non-banned, non-sold-exclusive beats
 *   Profile owner     → all beats including drafts (they manage their own catalogue)
 *   Admin             → all beats including drafts and banned
 *
 * audioUrl is not included — this is a listing endpoint, not a stream endpoint.
 * The beat detail page (`GET /api/beats/:id`) and stream endpoint handle audio access.
 *
 * Query params:
 *   status  — (owner/admin only) "draft" | "published" | "all" (default: "all" for owner)
 *   page    — pagination
 *   limit   — results per page (default 20, max 50)
 */
const getProfileBeats = async (req, res, next) => {
  try {
    const profileUserId = req.params.id;

    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    // Determine viewer relationship to this profile
    const isOwner = req.user && req.user._id.toString() === profileUserId;
    const isAdmin = req.user && req.user.role === ROLES.ADMIN;

    // ── Build filter ──────────────────────────────────────────────────────────
    let filter;

    if (isOwner || isAdmin) {
      // Owner / admin: can see all beats, optionally filtered by status
      filter = { producer: profileUserId };

      const { status } = req.query;
      if (status === 'draft')     filter.isPublished = false;
      if (status === 'published') filter.isPublished = true;
      // status === 'all' or undefined → no extra filter, show everything

    } else {
      // Public visitor: only publicly visible beats
      filter = {
        producer: profileUserId,
        ...Beat.publicFilter(),
      };
    }

    const [beats, total] = await Promise.all([
      Beat.find(filter)
        // audioUrl excluded — listing, not stream
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('producer', 'username avatar isVerified')
        .lean(),
      Beat.countDocuments(filter),
    ]);

    // Strip audioUrl from results for public visitors as a safety measure,
    // even though it's already excluded by default (select:false on schema).
    const safeBeats = isOwner || isAdmin
      ? beats
      : sanitizeBeats(beats, req.user || null, []);

    return success(res, 'Profile beats fetched.', {
      beats: safeBeats,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getPublicProfile,
  getMyProfile,
  updateMyProfile,
  updateAvatar,
  getProfileBeats,
};
