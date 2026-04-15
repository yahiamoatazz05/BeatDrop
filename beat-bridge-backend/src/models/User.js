const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');
const ROLES    = require('../constants/roles');

const userSchema = new mongoose.Schema(
  {
    username: {
      type:      String,
      required:  [true, 'Username is required'],
      unique:    true,
      trim:      true,
      minlength: [3,  'Username must be at least 3 characters'],
      maxlength: [30, 'Username cannot exceed 30 characters'],
    },

    email: {
      type:      String,
      required:  [true, 'Email is required'],
      unique:    true,
      trim:      true,
      lowercase: true,
      match:     [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },

    password: {
      type:      String,
      required:  [true, 'Password is required'],
      minlength: [6, 'Password must be at least 6 characters'],
      select:    false, // Never returned in queries unless explicitly requested
    },

    role: {
      type:    String,
      enum:    Object.values(ROLES),
      default: ROLES.CUSTOMER,
    },

    avatar: {
      type:    String,
      default: '', // Cloudinary URL
    },

    bio: {
      type:      String,
      maxlength: [200, 'Bio cannot exceed 200 characters'],
      default:   '',
    },

    // ── Producer-specific fields ──────────────────────────────────────────────

    // Links shown on the producer's public profile
    socialLinks: {
      soundcloud: { type: String, default: '' },
      instagram:  { type: String, default: '' },
      twitter:    { type: String, default: '' },
      website:    { type: String, default: '' },
    },

    // Denormalized running total of completed sales in integer USD cents.
    // Stored as cents (not dollars) to avoid floating-point drift when many
    // small purchases are summed. Convert to dollars only for display.
    // e.g. $29.99 purchase → totalEarningsCents += 2999
    totalEarningsCents: {
      type:    Number,
      default: 0,
    },

    // Admin can verify top producers (shows a badge on their profile)
    isVerified: {
      type:    Boolean,
      default: false,
    },

    // ── Feed recommendation ───────────────────────────────────────────────────

    // Genres the user has interacted with — used by the For You feed algorithm
    genreInterests: {
      type:    [String],
      default: [],
    },

    // ── Notifications ─────────────────────────────────────────────────────────

    // Expo push token registered from the mobile device
    expoPushToken: {
      type:    String,
      default: '',
      select:  false, // Internal use only — not exposed in public responses
    },

    // ── Social counts (denormalized for fast profile card reads) ──────────────
    followersCount: { type: Number, default: 0 },
    followingCount: { type: Number, default: 0 },

    // ── Admin controls ────────────────────────────────────────────────────────
    isBanned: {
      type:    Boolean,
      default: false,
    },
  },
  {
    timestamps: true, // Adds createdAt + updatedAt automatically

    // Strip __v and password from every JSON response.
    // This runs whenever res.json() serializes a Mongoose document,
    // so controllers never accidentally leak the hash.
    toJSON: {
      transform(doc, ret) {
        delete ret.__v;
        delete ret.password;
        delete ret.expoPushToken; // Keep push token server-side only
        // Expose a human-readable dollar value alongside the stored cents.
        // totalEarningsCents is the source of truth; totalEarningsDollars is display-only.
        if (ret.totalEarningsCents !== undefined) {
          ret.totalEarningsDollars = ret.totalEarningsCents / 100;
        }
        return ret;
      },
    },
  }
);

// ─── Hash password before saving ─────────────────────────────────────────────
userSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  const salt    = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
  next();
});

// ─── Instance method: verify a plain-text password against the stored hash ───
userSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// ─── Virtual: quick boolean check used in middleware and guards ───────────────
userSchema.virtual('isProducer').get(function () {
  return this.role === ROLES.PRODUCER;
});
userSchema.virtual('isAdmin').get(function () {
  return this.role === ROLES.ADMIN;
});

module.exports = mongoose.model('User', userSchema);
