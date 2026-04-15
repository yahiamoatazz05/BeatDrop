const Beat                   = require('../models/Beat');
const Order                  = require('../models/Order');
const { uploadToCloudinary } = require('../middleware/upload.middleware');
const { sanitizeBeat, sanitizeBeats } = require('../utils/previewGuard');
const { deleteBeatAssets }   = require('../services/cloudinary.service');
const { success, error }     = require('../utils/apiResponse');
const ROLES                  = require('../constants/roles');

// ─── Internal helper ─────────────────────────────────────────────────────────
/**
 * Returns an array of beat _id strings that a given user has purchased.
 * Used by previewGuard to decide whether to expose the full audioUrl.
 * Returns an empty array for anonymous / unauthenticated requests.
 *
 * @param {string|ObjectId|null} userId
 * @returns {Promise<string[]>}
 */
const getPurchasedBeatIds = async (userId) => {
  if (!userId) return [];
  const orders = await Order.find(
    { buyer: userId, status: 'completed' },
    'beat' // Projection — only fetch the beat field to keep the query cheap
  ).lean();
  return orders.map((o) => o.beat.toString());
};

// ─── Upload Beat ──────────────────────────────────────────────────────────────
/**
 * POST /api/beats
 * Protected — Producer only.
 *
 * Accepts a multipart/form-data request with three file fields:
 *   audio    (required) — full-quality beat file, stored in a private folder
 *   preview  (required) — ≤30s clip, stored in a public folder
 *   coverArt (optional) — square artwork image
 *
 * Text body fields: title, genre, tags (comma-separated), price, bpm, key, description
 *
 * The beat is saved as a DRAFT (isPublished: false). The producer must call
 * PATCH /:id/publish to make it visible on the feed and explore page.
 */
const uploadBeat = async (req, res, next) => {
  try {
    const files = req.files || {};

    if (!files.audio?.[0])   return error(res, 'Full audio file is required.', 400);
    if (!files.preview?.[0]) return error(res, 'Preview clip is required.', 400);

    const { title, genre, price, bpm, key, description, licenseType } = req.body;

    // Tags arrive as a comma-separated string from the mobile form
    const tags = req.body.tags
      ? req.body.tags.split(',').map((t) => t.trim()).filter(Boolean)
      : [];

    // ── Upload full audio to a private Cloudinary folder ─────────────────────
    // Note: Cloudinary classifies audio files under resource_type 'video'.
    // This is a Cloudinary naming quirk — not a mistake.
    const audioResult = await uploadToCloudinary(files.audio[0].buffer, {
      folder:        'beatbridge/beats/full',
      resource_type: 'video',
      format:        'mp3', // Normalise to mp3 on Cloudinary's side
    });

    // ── Upload preview clip ───────────────────────────────────────────────────
    const previewResult = await uploadToCloudinary(files.preview[0].buffer, {
      folder:        'beatbridge/beats/previews',
      resource_type: 'video',
      format:        'mp3',
    });

    // ── Upload cover art (optional) ───────────────────────────────────────────
    let coverArt         = '';
    let coverArtPublicId = '';
    if (files.coverArt?.[0]) {
      const coverResult = await uploadToCloudinary(files.coverArt[0].buffer, {
        folder:         'beatbridge/covers',
        resource_type:  'image',
        transformation: [{ width: 800, height: 800, crop: 'fill' }],
      });
      coverArt         = coverResult.secure_url;
      coverArtPublicId = coverResult.public_id;
    }

    // ── Create the Beat document ──────────────────────────────────────────────
    const beat = await Beat.create({
      producer:        req.user._id,
      title,
      genre,
      tags,
      price:           Number(price),
      bpm:             bpm ? Number(bpm) : undefined,
      key,
      description,
      licenseType:     licenseType || 'non-exclusive',
      audioUrl:        audioResult.secure_url,
      audioPublicId:   audioResult.public_id,
      previewUrl:      previewResult.secure_url,
      previewPublicId: previewResult.public_id,
      coverArt,
      coverArtPublicId,
      isPublished:     false, // Always starts as a draft
    });

    return success(res, 'Beat uploaded successfully. Publish when ready.', { beat }, 201);
  } catch (err) {
    next(err);
  }
};

// ─── Publish / Unpublish Beat ─────────────────────────────────────────────────
/**
 * PATCH /api/beats/:id/publish
 * Protected — Producer only (must own the beat).
 * Toggles between draft (isPublished: false) and live (isPublished: true).
 *
 * Guards:
 *   - Banned beats cannot be re-published by the producer.
 *   - Sold exclusive beats cannot be re-published (already hidden).
 */
const togglePublish = async (req, res, next) => {
  try {
    const beat = await Beat.findById(req.params.id);
    if (!beat) return error(res, 'Beat not found.', 404);

    if (beat.producer.toString() !== req.user._id.toString()) {
      return error(res, 'You can only publish your own beats.', 403);
    }
    if (beat.isBanned) {
      return error(res, 'This beat has been removed by an administrator and cannot be published.', 403);
    }
    if (beat.isSoldExclusive) {
      return error(res, 'This beat has been sold exclusively and cannot be re-published.', 403);
    }

    beat.isPublished = !beat.isPublished;
    await beat.save();

    const state = beat.isPublished ? 'published' : 'moved to draft';
    return success(res, `Beat ${state} successfully.`, { beat });
  } catch (err) {
    next(err);
  }
};

// ─── Get Single Beat (public, preview-safe) ───────────────────────────────────
/**
 * GET /api/beats/:id
 * Public — no authentication required, but token is read if present.
 *
 * Visibility rules:
 *   - Public visitors: only see published, non-banned, non-sold-exclusive beats.
 *   - The beat's owner (producer) or an admin: can also see their own drafts
 *     and banned beats so they know the beat exists.
 *
 * Audio rules (handled by previewGuard):
 *   - Everyone receives previewUrl.
 *   - audioUrl is only included for the owner, admin, or a buyer.
 */
const getBeat = async (req, res, next) => {
  try {
    // Build the query filter based on who is asking
    const isOwnerOrAdmin =
      req.user &&
      (req.user.role === ROLES.ADMIN);

    // We fetch with publicFilter first; if not found, we check whether the
    // requester is the owner and retry without the visibility restrictions.
    let beat = await Beat.findOne({
      _id: req.params.id,
      ...Beat.publicFilter(),
    })
      .select('+audioUrl')
      .populate('producer', 'username avatar isVerified followersCount');

    // If the beat isn't publicly visible, check if the requester owns it
    if (!beat && req.user) {
      beat = await Beat.findOne({
        _id:      req.params.id,
        isBanned: false, // Even owners cannot see admin-banned beats via this endpoint
        $or: [
          { producer: req.user._id },          // Own draft
          ...(isOwnerOrAdmin ? [{}] : []),      // Admin sees everything not banned
        ],
      })
        .select('+audioUrl')
        .populate('producer', 'username avatar isVerified followersCount');
    }

    if (!beat) return error(res, 'Beat not found.', 404);

    const purchasedIds = await getPurchasedBeatIds(req.user?._id);
    const safeBeat     = sanitizeBeat(beat, req.user || null, purchasedIds);

    return success(res, 'Beat fetched.', { beat: safeBeat });
  } catch (err) {
    next(err);
  }
};

// ─── Stream Full Audio ────────────────────────────────────────────────────────
/**
 * GET /api/beats/:id/stream
 * Protected — returns the Cloudinary URL for the full audio file.
 *
 * We return the URL rather than proxying the binary data so the iOS player
 * can use native AVPlayer streaming (better performance, background playback).
 *
 * Entitlement check order:
 *   1. Is the requester the producer who owns this beat?
 *   2. Is the requester an admin?
 *   3. Has the requester purchased this beat (completed order)?
 * Any one of these is sufficient.
 */
const streamBeat = async (req, res, next) => {
  try {
    const beat = await Beat.findById(req.params.id).select('+audioUrl');
    if (!beat || beat.isBanned) return error(res, 'Beat not found.', 404);

    const isOwner   = beat.producer.toString() === req.user._id.toString();
    const isAdmin   = req.user.role === ROLES.ADMIN;
    const purchased = await getPurchasedBeatIds(req.user._id);
    const hasBought = purchased.includes(beat._id.toString());

    if (!isOwner && !isAdmin && !hasBought) {
      return error(res, 'Purchase this beat to access the full audio.', 403);
    }

    return success(res, 'Full audio access granted.', { audioUrl: beat.audioUrl });
  } catch (err) {
    next(err);
  }
};

// ─── Get My Beats (Producer dashboard) ────────────────────────────────────────
/**
 * GET /api/beats/my-beats
 * Protected — Producer only.
 *
 * Returns ALL beats owned by the producer — including drafts, banned, and
 * sold-exclusive beats — so they have full visibility of their catalogue.
 * audioUrl is included because the producer owns these beats.
 */
const getMyBeats = async (req, res, next) => {
  try {
    const page  = Math.max(1, parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const filter = { producer: req.user._id };

    // Optional status filter from query string, e.g. ?status=draft
    if (req.query.status === 'draft')      filter.isPublished     = false;
    if (req.query.status === 'published')  filter.isPublished     = true;
    if (req.query.status === 'banned')     filter.isBanned        = true;
    if (req.query.status === 'exclusive')  filter.isSoldExclusive = true;

    const [beats, total] = await Promise.all([
      Beat.find(filter)
        .select('+audioUrl')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Beat.countDocuments(filter),
    ]);

    return success(res, 'Your beats fetched.', {
      beats,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Update Beat Metadata ─────────────────────────────────────────────────────
/**
 * PUT /api/beats/:id
 * Protected — Producer only (must own the beat).
 *
 * Only metadata fields are updated here. Audio and cover art re-uploads
 * are handled by dedicated PATCH endpoints (to be added when needed).
 *
 * Fields that can NEVER be updated via this endpoint:
 *   audioUrl, audioPublicId, previewUrl, previewPublicId, producer,
 *   likesCount, savesCount, viewsCount, purchasesCount, isBanned, isSoldExclusive
 */
const updateBeat = async (req, res, next) => {
  try {
    const beat = await Beat.findById(req.params.id);
    if (!beat) return error(res, 'Beat not found.', 404);

    if (beat.producer.toString() !== req.user._id.toString()) {
      return error(res, 'You can only edit your own beats.', 403);
    }

    // Explicit allowlist — nothing else can sneak through
    const UPDATABLE = ['title', 'genre', 'tags', 'price', 'bpm', 'key', 'description', 'licenseType'];
    const updates   = {};

    UPDATABLE.forEach((field) => {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    });

    // Normalise comma-separated tags string from the mobile form
    if (typeof updates.tags === 'string') {
      updates.tags = updates.tags.split(',').map((t) => t.trim()).filter(Boolean);
    }

    if (updates.price !== undefined) updates.price = Number(updates.price);
    if (updates.bpm   !== undefined) updates.bpm   = Number(updates.bpm);

    // If the license type is changed away from 'exclusive', reset isSoldExclusive
    if (updates.licenseType === 'non-exclusive' && beat.isSoldExclusive) {
      updates.isSoldExclusive = false;
    }

    const updated = await Beat.findByIdAndUpdate(
      req.params.id,
      updates,
      { new: true, runValidators: true }
    );

    return success(res, 'Beat updated successfully.', { beat: updated });
  } catch (err) {
    next(err);
  }
};

// ─── Delete Beat ──────────────────────────────────────────────────────────────
/**
 * DELETE /api/beats/:id
 * Protected — Producer (own beat) or Admin.
 *
 * Steps:
 *   1. Delete all three Cloudinary assets (audio, preview, cover art).
 *      Uses Promise.allSettled so a Cloudinary failure does not block the DB delete.
 *   2. Delete the Beat document from MongoDB.
 *
 * Does NOT delete Order records — buyers keep their purchase history and
 * audioUrl access remains in their library via the Order document.
 *
 * TODO: When buyer library is implemented, consider marking the order's beat
 * as 'deleted' so the library can show a "Beat removed by producer" notice.
 */
const deleteBeat = async (req, res, next) => {
  try {
    // Explicitly select all publicId fields — they have select:false by default
    const beat = await Beat.findById(req.params.id)
      .select('+audioPublicId +previewPublicId +coverArtPublicId');

    if (!beat) return error(res, 'Beat not found.', 404);

    const isOwner = beat.producer.toString() === req.user._id.toString();
    const isAdmin = req.user.role === ROLES.ADMIN;

    if (!isOwner && !isAdmin) {
      return error(res, 'You can only delete your own beats.', 403);
    }

    // Step 1: Remove cloud assets via the Cloudinary service
    // (errors are logged internally but do not throw)
    await deleteBeatAssets(beat);

    // Step 2: Remove the document
    await beat.deleteOne();

    return success(res, 'Beat deleted successfully.');
  } catch (err) {
    next(err);
  }
};

// ─── Get Beats by Producer (public profile) ────────────────────────────────────
/**
 * GET /api/beats/producer/:producerId
 * Public — no auth required (token read if present for audioUrl entitlement).
 *
 * Uses Beat.publicFilter() to exclude drafts, banned beats, and sold exclusives.
 */
const getBeatsByProducer = async (req, res, next) => {
  try {
    const page  = Math.max(1, parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const filter = {
      producer: req.params.producerId,
      ...Beat.publicFilter(),
    };

    const [beats, total] = await Promise.all([
      Beat.find(filter)
        .select('+audioUrl')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('producer', 'username avatar isVerified'),
      Beat.countDocuments(filter),
    ]);

    const purchasedIds = await getPurchasedBeatIds(req.user?._id);
    const safeBeats    = sanitizeBeats(beats, req.user || null, purchasedIds);

    return success(res, 'Producer beats fetched.', {
      beats: safeBeats,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  uploadBeat,
  togglePublish,
  getBeat,
  streamBeat,
  getMyBeats,
  updateBeat,
  deleteBeat,
  getBeatsByProducer,
};
