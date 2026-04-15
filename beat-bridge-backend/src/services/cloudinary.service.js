/**
 * Cloudinary Service
 * ------------------
 * Central place for all Cloudinary asset management operations.
 * Import this in any controller that needs to create or destroy cloud assets.
 *
 * Why a service instead of inline code?
 *   - One place to change if Cloudinary's API ever updates
 *   - Controllers stay focused on request/response logic
 *   - Easier to mock in future tests
 */

const cloudinary = require('../config/cloudinary');

/**
 * Delete one or more Cloudinary assets safely.
 *
 * Uses Promise.allSettled so a single failed deletion (e.g. asset already
 * removed, network blip) does NOT abort the others or crash the caller.
 * Each result is logged so issues are visible in server logs without
 * blocking the user-facing response.
 *
 * @param {Array<{ publicId: string, resourceType: 'image'|'video' }>} assets
 *   - publicId     : the Cloudinary public_id stored on the document
 *   - resourceType : 'image' for cover art/avatars, 'video' for audio files
 *                    (Cloudinary classifies audio under the 'video' resource type)
 *
 * @returns {Promise<void>}
 *
 * Example usage:
 *   await deleteCloudinaryAssets([
 *     { publicId: beat.audioPublicId,    resourceType: 'video' },
 *     { publicId: beat.previewPublicId,  resourceType: 'video' },
 *     { publicId: beat.coverArtPublicId, resourceType: 'image' },
 *   ]);
 */
const deleteCloudinaryAssets = async (assets = []) => {
  // Filter out any blank / undefined publicIds before sending to Cloudinary
  const valid = assets.filter((a) => a && a.publicId);

  if (valid.length === 0) return;

  const deletions = valid.map(({ publicId, resourceType }) =>
    cloudinary.uploader.destroy(publicId, { resource_type: resourceType })
  );

  const results = await Promise.allSettled(deletions);

  // Log failures without throwing — the DB document will still be removed
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      console.error(
        `[Cloudinary] Failed to delete asset "${valid[i].publicId}":`,
        result.reason?.message || result.reason
      );
    }
  });
};

/**
 * Delete all three assets that belong to a beat in one call.
 * Pass the raw beat document (must have been selected with +audioPublicId etc.).
 *
 * @param {{ audioPublicId?: string, previewPublicId?: string, coverArtPublicId?: string }} beat
 */
const deleteBeatAssets = (beat) =>
  deleteCloudinaryAssets([
    { publicId: beat.audioPublicId,    resourceType: 'video'  },
    { publicId: beat.previewPublicId,  resourceType: 'video'  },
    { publicId: beat.coverArtPublicId, resourceType: 'image'  },
  ]);

/**
 * Delete a single avatar image.
 *
 * @param {string} publicId
 */
const deleteAvatarAsset = (publicId) =>
  deleteCloudinaryAssets([{ publicId, resourceType: 'image' }]);

module.exports = { deleteCloudinaryAssets, deleteBeatAssets, deleteAvatarAsset };
