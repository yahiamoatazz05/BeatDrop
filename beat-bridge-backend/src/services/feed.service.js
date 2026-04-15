const Beat     = require('../models/Beat');
const BeatLike = require('../models/BeatLike');
const BeatSave = require('../models/BeatSave');

// ─── Scoring weights ───────────────────────────────────────────────────────────
// Tweak these constants to adjust what the algorithm prioritises.
// Higher weight = stronger influence on ranking.
const WEIGHTS = {
  VIEW:        1,   // High volume, weaker signal — it's easy to scroll past
  LIKE:        3,   // Deliberate positive action
  SAVE:        5,   // Strong purchase intent — user wants to revisit
  PURCHASE:   10,   // Strongest signal — real money was spent
  GENRE_MATCH: 20,  // Personalisation bonus — genre matches user's interests
  RECENCY_7D:  30,  // Posted within the last 7 days
  RECENCY_30D: 15,  // Posted within the last 30 days
};

/**
 * Build and execute a MongoDB aggregation pipeline that scores and ranks beats.
 *
 * How the score is calculated for each beat:
 *
 *   score = (views  × 1)
 *         + (likes  × 3)
 *         + (saves  × 5)
 *         + (purchases × 10)
 *         + genreBonus   (20 if beat.genre ∈ user.genreInterests, else 0)
 *         + recencyBonus (30 if < 7 days old, 15 if < 30 days old, else 0)
 *
 * The aggregation runs entirely in MongoDB — no post-processing sort needed.
 * audioUrl is excluded at the $project stage so it never leaves the database.
 *
 * @param {object} options
 * @param {string[]} options.userGenres   - The logged-in user's genre interests ([] for guests)
 * @param {number}   options.page         - Page number (1-based)
 * @param {number}   options.limit        - Results per page (max 20 for feed)
 * @returns {Promise<object[]>}            - Scored, paginated beat plain objects
 */
const getScoredFeed = async ({ userGenres = [], page = 1, limit = 10 } = {}) => {
  const skip = (page - 1) * limit;

  // Pre-compute cutoff dates outside the pipeline so they are evaluated once,
  // not once per document in MongoDB
  const now           = new Date();
  const sevenDaysAgo  = new Date(now - 7  * 24 * 60 * 60 * 1000);
  const thirtyDaysAgo = new Date(now - 30 * 24 * 60 * 60 * 1000);

  // ── Pipeline ──────────────────────────────────────────────────────────────────
  const pipeline = [

    // ── Stage 1: Filter to only publicly visible beats ─────────────────────────
    // Beat.publicFilter() = { isPublished: true, isBanned: false, isSoldExclusive: false }
    { $match: Beat.publicFilter() },

    // ── Stage 2: Calculate the ranking score ───────────────────────────────────
    // $addFields adds a computed `score` field without removing existing fields.
    {
      $addFields: {
        score: {
          $add: [
            // Base engagement signals — always present
            { $multiply: ['$viewsCount',     WEIGHTS.VIEW]     },
            { $multiply: ['$likesCount',     WEIGHTS.LIKE]     },
            { $multiply: ['$savesCount',     WEIGHTS.SAVE]     },
            { $multiply: ['$purchasesCount', WEIGHTS.PURCHASE] },

            // Genre personalisation bonus
            // $in checks if the beat's genre is in the user's interest array.
            // If userGenres is empty (anonymous user), this always evaluates to 0.
            {
              $cond: {
                if:   { $in: ['$genre', userGenres] },
                then: WEIGHTS.GENRE_MATCH,
                else: 0,
              },
            },

            // Recency bonus — newer beats get a temporary boost so fresh
            // content has a chance to surface before accumulating engagement.
            // $switch checks branches in order; first match wins.
            {
              $switch: {
                branches: [
                  {
                    case: { $gte: ['$createdAt', sevenDaysAgo] },
                    then: WEIGHTS.RECENCY_7D,
                  },
                  {
                    case: { $gte: ['$createdAt', thirtyDaysAgo] },
                    then: WEIGHTS.RECENCY_30D,
                  },
                ],
                default: 0,
              },
            },
          ],
        },
      },
    },

    // ── Stage 3: Sort by score descending, then by createdAt as a tiebreaker ──
    { $sort: { score: -1, createdAt: -1 } },

    // ── Stage 4: Cursor-style pagination ──────────────────────────────────────
    { $skip: skip  },
    { $limit: limit },

    // ── Stage 5: Populate producer from the users collection ──────────────────
    // $lookup is the aggregation equivalent of .populate()
    {
      $lookup: {
        from:     'users',       // MongoDB collection name (lowercase plural)
        localField:   'producer',
        foreignField: '_id',
        as:       'producer',
        // Project only the fields the client needs on a producer card
        pipeline: [
          {
            $project: {
              username:       1,
              avatar:         1,
              isVerified:     1,
              followersCount: 1,
            },
          },
        ],
      },
    },

    // $lookup produces an array — $unwind converts it back to a single object
    { $unwind: '$producer' },

    // ── Stage 6: Strip private fields before the data leaves the database ─────
    // audioUrl is excluded here so it NEVER travels over the network for feed results.
    // This is a stronger guarantee than previewGuard (which strips at the app layer).
    {
      $project: {
        audioUrl:         0, // Full audio — access via GET /beats/:id/stream only
        audioPublicId:    0, // Internal Cloudinary reference
        previewPublicId:  0,
        coverArtPublicId: 0,
        __v:              0,
        score:            0, // Hide the raw score from the client
      },
    },
  ];

  return Beat.aggregate(pipeline);
};

// ─── Interaction enrichment ───────────────────────────────────────────────────
/**
 * For a given user, look up which beats in a list they have liked and saved.
 * Returns a lookup object for O(1) access when building the response.
 *
 * This runs two efficient indexed queries instead of N queries (one per beat).
 *
 * @param {string|ObjectId|null} userId   - null for anonymous users
 * @param {string[]}             beatIds  - Array of beat _id strings
 * @returns {Promise<{ likedIds: Set<string>, savedIds: Set<string> }>}
 */
const getUserInteractions = async (userId, beatIds) => {
  if (!userId || beatIds.length === 0) {
    return { likedIds: new Set(), savedIds: new Set() };
  }

  // Run both queries in parallel — they are independent of each other
  const [likes, saves] = await Promise.all([
    BeatLike.find({ user: userId, beat: { $in: beatIds } }, 'beat').lean(),
    BeatSave.find({ user: userId, beat: { $in: beatIds } }, 'beat').lean(),
  ]);

  return {
    likedIds: new Set(likes.map((l) => l.beat.toString())),
    savedIds:  new Set(saves.map((s) => s.beat.toString())),
  };
};

/**
 * Attach `isLiked` and `isSaved` boolean fields to each beat in the list.
 * The mobile client uses these to render the correct toggle state on buttons.
 *
 * @param {object[]} beats        - Array of plain beat objects
 * @param {string|null} userId    - Current user's ID, or null
 * @returns {Promise<object[]>}   - Same array with isLiked / isSaved added
 */
const enrichWithInteractions = async (beats, userId) => {
  const beatIds = beats.map((b) => b._id.toString());
  const { likedIds, savedIds } = await getUserInteractions(userId, beatIds);

  return beats.map((beat) => ({
    ...beat,
    isLiked: likedIds.has(beat._id.toString()),
    isSaved: savedIds.has(beat._id.toString()),
  }));
};

module.exports = { getScoredFeed, enrichWithInteractions, WEIGHTS };
