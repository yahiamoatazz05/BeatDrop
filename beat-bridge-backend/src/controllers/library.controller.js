const BeatSave = require('../models/BeatSave');
const Order    = require('../models/Order');
const { success } = require('../utils/apiResponse');

// ─── Saved Beats Library ──────────────────────────────────────────────────────
/**
 * GET /api/users/me/library/saved
 * Protected — current user only.
 *
 * Returns all beats the current user has saved (wishlisted).
 *
 * Key distinction from purchased beats:
 *   Saving ≠ owning. Saved beats are a wishlist.
 *   audioUrl is NOT included — the user must purchase to get full access.
 *   Only previewUrl is returned so they can re-listen before deciding to buy.
 *
 * If a saved beat is later deleted or banned by an admin, the BeatSave record
 * is not automatically removed. The populate will return null for those beats —
 * we filter them out before responding.
 *
 * Query params:
 *   page  (default 1)
 *   limit (default 20, max 50)
 */
const getSavedBeats = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const [records, total] = await Promise.all([
      BeatSave.find({ user: req.user._id })
        .sort({ createdAt: -1 })  // Most recently saved first
        .skip(skip)
        .limit(limit)
        // Populate beat with all public fields; audioUrl stays excluded (select:false)
        .populate({
          path:   'beat',
          select: '-audioUrl -audioPublicId -previewPublicId -coverArtPublicId',
          populate: {
            path:   'producer',
            select: 'username avatar isVerified',
          },
        }),
      BeatSave.countDocuments({ user: req.user._id }),
    ]);

    // Filter out records where the beat has been deleted or banned
    // (populate returns null for missing/banned beats if the doc is gone)
    const savedBeats = records
      .filter((r) => r.beat !== null)
      .map((r) => r.beat);

    return success(res, 'Saved beats fetched.', {
      beats: savedBeats,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Purchased Beats Library ──────────────────────────────────────────────────
/**
 * GET /api/users/me/library/purchased
 * Protected — current user only.
 *
 * Returns all beats the current user has successfully purchased.
 * These are the beats in their "owned" library — they have full audio access.
 *
 * Key distinction:
 *   audioUrl IS included here because the order proves ownership.
 *   This is the only listing endpoint that returns audioUrl.
 *
 * If a beat is deleted by its producer after purchase, the Order record
 * remains and we filter out the null beats gracefully.
 *
 * Note on exclusive beats:
 *   Even if a beat's `isSoldExclusive` flag is set (hidden from public), the
 *   buyer still sees it here because ownership is proven by the Order document.
 *
 * Query params:
 *   page  (default 1)
 *   limit (default 20, max 50)
 */
const getPurchasedBeats = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const [records, total] = await Promise.all([
      Order.find({ buyer: req.user._id, status: 'completed' })
        .sort({ createdAt: -1 })   // Most recently purchased first
        .skip(skip)
        .limit(limit)
        .populate({
          path:   'beat',
          // Explicitly include audioUrl — this is the one listing that needs it.
          // The buyer has paid, so full audio access is legitimate here.
          select: '+audioUrl -audioPublicId -previewPublicId -coverArtPublicId',
          populate: {
            path:   'producer',
            select: 'username avatar isVerified',
          },
        }),
      Order.countDocuments({ buyer: req.user._id, status: 'completed' }),
    ]);

    // Build the response — attach purchase metadata alongside the beat
    const purchasedBeats = records
      .filter((r) => r.beat !== null)
      .map((r) => ({
        ...r.beat.toJSON(),                    // Beat fields including audioUrl
        purchasedAt: r.createdAt,              // When they bought it
        amountPaid:  r.amountCents / 100,      // Display dollars (e.g. 2999 → 29.99)
        orderId:     r._id,                    // For reference / receipts
      }));

    return success(res, 'Purchased beats fetched.', {
      beats: purchasedBeats,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

module.exports = { getSavedBeats, getPurchasedBeats };
