const Beat     = require('../models/Beat');
const BeatLike = require('../models/BeatLike');
const BeatSave = require('../models/BeatSave');
const { getScoredFeed, enrichWithInteractions } = require('../services/feed.service');
const { success, error } = require('../utils/apiResponse');

// ─── For You Feed ─────────────────────────────────────────────────────────────
/**
 * GET /api/feed/foryou
 * Optional auth — works for guests and logged-in users.
 *
 * For guests:       returns globally popular beats (no genre personalisation)
 * For logged-in:    genre interests pulled from user profile boost matching beats
 *
 * Query params:
 *   page  (default 1)  — pagination
 *   limit (default 10, max 20) — beats per page
 *
 * audioUrl is excluded by the feed service's $project stage —
 * it never leaves the database for feed results.
 */
const getForYouFeed = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(20, parseInt(req.query.limit) || 10);

    // Use the logged-in user's genre interests for personalisation.
    // Falls back to an empty array for guests → no genre bonus, purely popularity-ranked.
    const userGenres = req.user?.genreInterests || [];

    // Run the scored aggregation pipeline
    const beats = await getScoredFeed({ userGenres, page, limit });

    // Attach isLiked / isSaved flags so the mobile client can render toggle states
    const enriched = await enrichWithInteractions(beats, req.user?._id || null);

    return success(res, 'For You feed fetched.', {
      beats: enriched,
      pagination: { page, limit },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Explore Feed ─────────────────────────────────────────────────────────────
/**
 * GET /api/feed/explore
 * Optional auth.
 *
 * Returns all public beats with optional genre filter and sort order.
 * Designed for the Explore page where users browse by genre or top charts.
 *
 * Query params:
 *   genre   — filter by a specific genre (must match Beat.GENRES exactly)
 *   sort    — "popular" (default) | "newest"
 *   page    — pagination (default 1)
 *   limit   — results per page (default 20, max 50)
 */
const getExploreFeed = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    // Validate genre if provided
    const { genre, sort } = req.query;
    if (genre && !Beat.GENRES.includes(genre)) {
      return error(res, `"${genre}" is not a supported genre.`, 400);
    }

    // ── Build query filter ────────────────────────────────────────────────────
    const filter = { ...Beat.publicFilter() };
    if (genre) filter.genre = genre;

    // ── Sort order ────────────────────────────────────────────────────────────
    // "popular"  → sort by likes + views (most engaging content first)
    // "newest"   → sort by creation date (freshest content first)
    const sortOrder = sort === 'newest'
      ? { createdAt: -1 }
      : { likesCount: -1, viewsCount: -1, createdAt: -1 }; // default: popular

    // ── Fetch beats ───────────────────────────────────────────────────────────
    const [beats, total] = await Promise.all([
      Beat.find(filter)
        // audioUrl intentionally NOT selected — previewUrl is always included by default
        .sort(sortOrder)
        .skip(skip)
        .limit(limit)
        .populate('producer', 'username avatar isVerified followersCount')
        .lean(), // .lean() returns plain objects — faster than full Mongoose docs for reads
      Beat.countDocuments(filter),
    ]);

    // Attach interaction state for logged-in users
    const enriched = await enrichWithInteractions(beats, req.user?._id || null);

    return success(res, 'Explore feed fetched.', {
      beats: enriched,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Beats by Genre ───────────────────────────────────────────────────────────
/**
 * GET /api/feed/genre/:genre
 * Optional auth.
 *
 * Dedicated genre page endpoint — returns only beats in the specified genre,
 * sorted by popularity. Similar to getExploreFeed with genre pre-applied,
 * but exposed as a clean URL for the genre browsing screens.
 */
const getBeatsByGenre = async (req, res, next) => {
  try {
    const { genre } = req.params;

    if (!Beat.GENRES.includes(genre)) {
      return error(res, `"${genre}" is not a supported genre.`, 400);
    }

    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const filter = { ...Beat.publicFilter(), genre };

    const [beats, total] = await Promise.all([
      Beat.find(filter)
        .sort({ likesCount: -1, viewsCount: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('producer', 'username avatar isVerified followersCount')
        .lean(),
      Beat.countDocuments(filter),
    ]);

    const enriched = await enrichWithInteractions(beats, req.user?._id || null);

    return success(res, `${genre} beats fetched.`, {
      genre,
      beats: enriched,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Top Producers ────────────────────────────────────────────────────────────
/**
 * GET /api/feed/top-producers
 * Public.
 *
 * Aggregates the top producers by total beat engagement (likes + views).
 * Used on the Explore page's "Top Producers" section.
 */
const getTopProducers = async (req, res, next) => {
  try {
    const limit = Math.min(20, parseInt(req.query.limit) || 10);

    const producers = await Beat.aggregate([
      // Only count public beats toward a producer's ranking
      { $match: Beat.publicFilter() },

      // Group by producer and sum their engagement metrics
      {
        $group: {
          _id:        '$producer',
          totalLikes: { $sum: '$likesCount'  },
          totalViews: { $sum: '$viewsCount'  },
          beatCount:  { $sum: 1              },
        },
      },

      // Rank by combined likes + views
      { $sort: { totalLikes: -1, totalViews: -1 } },

      { $limit: limit },

      // Join with the users collection to get profile info
      {
        $lookup: {
          from:         'users',
          localField:   '_id',
          foreignField: '_id',
          as:           'producer',
          pipeline: [
            {
              $project: {
                username:       1,
                avatar:         1,
                isVerified:     1,
                followersCount: 1,
                bio:            1,
              },
            },
          ],
        },
      },

      { $unwind: '$producer' },

      // Shape the final output — rename _id to producerId for clarity
      {
        $project: {
          _id:        0,
          producerId: '$_id',
          producer:   1,
          totalLikes: 1,
          totalViews: 1,
          beatCount:  1,
        },
      },
    ]);

    return success(res, 'Top producers fetched.', { producers });
  } catch (err) {
    next(err);
  }
};

module.exports = { getForYouFeed, getExploreFeed, getBeatsByGenre, getTopProducers };
