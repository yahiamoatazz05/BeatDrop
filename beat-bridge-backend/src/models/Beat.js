const mongoose = require('mongoose');

// ─── Supported genres ─────────────────────────────────────────────────────────
// Used for feed filtering, explore page, and schema validation.
const GENRES = [
  'Hip-Hop', 'Trap', 'R&B', 'Pop', 'Afrobeats', 'Drill',
  'Lo-Fi', 'EDM', 'Reggaeton', 'Jazz', 'Soul', 'Gospel',
  'Dancehall', 'Amapiano', 'House', 'Other',
];

// ─── License types ────────────────────────────────────────────────────────────
// non-exclusive : can be sold to multiple buyers
// exclusive     : sold once — hidden from public listings after purchase
const LICENSE_TYPES = ['non-exclusive', 'exclusive'];

const beatSchema = new mongoose.Schema(
  {
    // ── Ownership ───────────────────────────────────────────────────────────────
    producer: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: [true, 'A beat must belong to a producer'],
      index:    true,
    },

    // ── Core metadata ───────────────────────────────────────────────────────────
    title: {
      type:      String,
      required:  [true, 'Beat title is required'],
      trim:      true,
      minlength: [2,  'Title must be at least 2 characters'],
      maxlength: [80, 'Title cannot exceed 80 characters'],
    },

    genre: {
      type:     String,
      required: [true, 'Genre is required'],
      enum:     { values: GENRES, message: '{VALUE} is not a supported genre' },
    },

    tags: {
      type:     [String],
      default:  [],
      validate: {
        validator: (arr) => arr.length <= 10,
        message:   'A beat cannot have more than 10 tags',
      },
    },

    bpm: {
      type: Number,
      min:  [40,  'BPM must be at least 40'],
      max:  [300, 'BPM cannot exceed 300'],
    },

    key: {
      type: String, // e.g. "C Minor", "F# Major"
      trim: true,
    },

    description: {
      type:      String,
      maxlength: [500, 'Description cannot exceed 500 characters'],
      default:   '',
    },

    // ── Pricing & licensing ──────────────────────────────────────────────────────
    price: {
      type:     Number,
      required: [true, 'Price is required'],
      min:      [0,    'Price cannot be negative'],
      // 0 = free beat (tracked as a purchase in the buyer library)
    },

    licenseType: {
      type:    String,
      enum:    { values: LICENSE_TYPES, message: '{VALUE} is not a valid license type' },
      default: 'non-exclusive',
    },

    // Set to true when an exclusive beat has been purchased.
    // Once true, this beat is hidden from all public listings and the feed.
    // The buyer's library still has access via the order record.
    isSoldExclusive: {
      type:    Boolean,
      default: false,
    },

    // ── Audio assets (Cloudinary URLs) ──────────────────────────────────────────

    // Full-quality audio — NEVER returned in public API responses.
    // Requires explicit .select('+audioUrl') and passes through previewGuard.
    audioUrl: {
      type:   String,
      select: false,
    },

    // Cloudinary public_id for the full audio — required for deletion cleanup.
    audioPublicId: {
      type:   String,
      select: false,
    },

    // ── Preview clip (public) ────────────────────────────────────────────────────
    // A ≤30s clip uploaded separately by the producer.
    // This URL is always returned in public responses — it is the discovery clip.
    // It does NOT require select:false because it is intentionally public.
    previewUrl: {
      type:     String,
      required: [true, 'A preview clip URL is required'],
    },

    // Cloudinary public_id for the preview clip — required for deletion cleanup.
    previewPublicId: {
      type:   String,
      select: false,
    },

    // ── Cover art (public) ───────────────────────────────────────────────────────
    coverArt: {
      type:    String,
      default: '',
    },

    coverArtPublicId: {
      type:   String,
      select: false,
    },

    // ── Engagement counters (denormalized for fast feed scoring) ────────────────
    likesCount:     { type: Number, default: 0 },
    savesCount:     { type: Number, default: 0 },
    viewsCount:     { type: Number, default: 0 },
    purchasesCount: { type: Number, default: 0 },

    // ── Visibility / state flags ─────────────────────────────────────────────────

    // Producers save beats as drafts first (isPublished: false).
    // They must explicitly publish before the beat appears publicly.
    isPublished: {
      type:    Boolean,
      default: false,
    },

    // Admin-only flag. A banned beat is hidden from all public endpoints
    // and cannot be re-published by the producer until unbanned.
    isBanned: {
      type:    Boolean,
      default: false,
    },
  },
  {
    timestamps: true,

    toJSON: {
      // Strip internal Cloudinary IDs and Mongoose metadata from every response.
      // audioUrl is already excluded by select:false — this is a safety net for
      // cases where it was explicitly selected and then missed by previewGuard.
      transform(doc, ret) {
        delete ret.__v;
        delete ret.audioPublicId;
        delete ret.previewPublicId;
        delete ret.coverArtPublicId;
        // Do NOT delete audioUrl here — previewGuard handles that per-request
        // based on the requester's entitlement. Removing it in toJSON would
        // break the stream endpoint for owners and buyers.
        return ret;
      },
    },
  }
);

// ─── Compound indexes ─────────────────────────────────────────────────────────
// These cover the most common query shapes across feed, explore, and producer pages.

// Public listing filter (all three flags must pass for a beat to be visible)
beatSchema.index({ isPublished: 1, isBanned: 1, isSoldExclusive: 1 });

// Genre browsing on the Explore page
beatSchema.index({ genre: 1, isPublished: 1, isBanned: 1, isSoldExclusive: 1 });

// Feed scoring (For You algorithm)
beatSchema.index({ likesCount: -1, viewsCount: -1, createdAt: -1 });

// Producer profile page
beatSchema.index({ producer: 1, isPublished: 1, isBanned: 1, isSoldExclusive: 1 });

// ─── Static helpers ───────────────────────────────────────────────────────────
// Available on the model class: Beat.GENRES, Beat.LICENSE_TYPES
beatSchema.statics.GENRES        = GENRES;
beatSchema.statics.LICENSE_TYPES = LICENSE_TYPES;

/**
 * Standard filter for all public-facing queries.
 * Centralised here so every controller uses the same rules — one edit
 * propagates everywhere automatically.
 *
 * Rules:
 *   isPublished: true     — producer has explicitly made the beat live
 *   isBanned: false       — admin has not removed the beat
 *   isSoldExclusive: false — exclusive beats are hidden after purchase
 */
beatSchema.statics.publicFilter = () => ({
  isPublished:     true,
  isBanned:        false,
  isSoldExclusive: false,
});

module.exports = mongoose.model('Beat', beatSchema);
