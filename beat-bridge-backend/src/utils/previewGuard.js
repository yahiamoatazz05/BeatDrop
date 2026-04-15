const ROLES = require('../constants/roles');

/**
 * Preview Protection — the single access-control choke-point for audio.
 *
 * Access rules:
 *   Anonymous user          →  previewUrl only  (≤30s clip)
 *   Logged-in customer      →  previewUrl only  (unless they purchased)
 *   Buyer (purchased beat)  →  full audioUrl
 *   Producer (own beat)     →  full audioUrl
 *   Admin                   →  full audioUrl
 *
 * How the protection works:
 *   The Beat schema stores `audioUrl` with `select: false`, so it is excluded
 *   from every query by default. A controller must opt-in with `.select('+audioUrl')`
 *   before the data even arrives here. This function is the second layer —
 *   it removes audioUrl from the plain object if the requester is not entitled.
 *
 * Important — populated producer field:
 *   When a query uses .populate('producer', '...'), the `producer` field changes
 *   from a raw ObjectId to a full user object { _id, username, ... }.
 *   We must extract the _id from either shape before comparing.
 */

/**
 * Extract a comparable string ID from a producer field that may be either
 * a raw ObjectId or a populated Mongoose document / plain object.
 *
 * @param {mongoose.Types.ObjectId | object | null} producer
 * @returns {string | null}
 */
const resolveProducerId = (producer) => {
  if (!producer) return null;

  // Populated: producer is a plain object with an _id property
  if (typeof producer === 'object' && producer._id) {
    return producer._id.toString();
  }

  // Unpopulated: producer is a raw ObjectId (has its own toString)
  return producer.toString();
};

/**
 * Return a safe copy of a beat object for a given requester.
 *
 * @param {object}   beat           - Mongoose Beat doc or plain object
 * @param {object}   [user]         - req.user, or null for anonymous requests
 * @param {string[]} [purchasedIds] - Beat _id strings the user has purchased
 * @returns {object}                - Beat object safe to include in a response
 */
const sanitizeBeat = (beat, user = null, purchasedIds = []) => {
  // Convert to a plain object so property deletion is safe and side-effect-free
  const obj = beat.toObject ? beat.toObject() : { ...beat };

  const producerId = resolveProducerId(obj.producer);

  const isOwner      = user && producerId && producerId === user._id.toString();
  const isAdmin      = user && user.role === ROLES.ADMIN;
  const hasPurchased = purchasedIds.map(String).includes(obj._id.toString());

  const canAccessFull = isOwner || isAdmin || hasPurchased;

  if (!canAccessFull) {
    // Remove the full audio URL — the requester is not entitled to it.
    // They still receive previewUrl for discovery.
    delete obj.audioUrl;
  }

  return obj;
};

/**
 * Sanitize an array of beats in one call.
 * Used by feed, explore, and producer-profile listing endpoints.
 *
 * @param {object[]} beats
 * @param {object}   [user]
 * @param {string[]} [purchasedIds]
 * @returns {object[]}
 */
const sanitizeBeats = (beats, user = null, purchasedIds = []) =>
  beats.map((beat) => sanitizeBeat(beat, user, purchasedIds));

module.exports = { sanitizeBeat, sanitizeBeats };
