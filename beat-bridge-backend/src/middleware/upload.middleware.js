const multer     = require('multer');
const streamifier = require('streamifier');
const cloudinary  = require('../config/cloudinary');

// ─── Multer: keep files in memory, never write to disk ───────────────────────
// Files arrive as req.file / req.files with a `buffer` property.
const storage = multer.memoryStorage();

// ─── File type guards ─────────────────────────────────────────────────────────
const ALLOWED_AUDIO_TYPES = ['audio/mpeg', 'audio/wav', 'audio/mp3', 'audio/x-wav', 'audio/aac'];
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

const audioFilter = (req, file, cb) => {
  if (ALLOWED_AUDIO_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid audio format. Accepted: mp3, wav, aac'), false);
  }
};

const imageFilter = (req, file, cb) => {
  if (ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error('Invalid image format. Accepted: jpg, png, webp'), false);
  }
};

// ─── Beat upload: three fields ────────────────────────────────────────────────
// audio    — full-quality beat file  (protected, never public)
// preview  — short ≤30s clip         (public, for discovery)
// coverArt — square artwork image    (public)
const beatUpload = multer({
  storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50 MB max per file
  },
  fileFilter: (req, file, cb) => {
    if (file.fieldname === 'coverArt') {
      imageFilter(req, file, cb);
    } else {
      audioFilter(req, file, cb);
    }
  },
}).fields([
  { name: 'audio',    maxCount: 1 },
  { name: 'preview',  maxCount: 1 },
  { name: 'coverArt', maxCount: 1 },
]);

// ─── Avatar upload: single image ──────────────────────────────────────────────
const avatarUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5 MB
  fileFilter: imageFilter,
}).single('avatar');

// ─── Cloudinary upload helper (stream-based) ──────────────────────────────────
/**
 * Uploads a file buffer to Cloudinary and returns the result.
 *
 * @param {Buffer} buffer       - The raw file buffer from multer memory storage
 * @param {object} options      - Cloudinary upload options (folder, resource_type, etc.)
 * @returns {Promise<object>}   - Cloudinary upload result ({ secure_url, public_id, ... })
 *
 * Note: Cloudinary uses resource_type 'video' for audio files.
 * This is a Cloudinary quirk — not a bug.
 */
const uploadToCloudinary = (buffer, options = {}) => {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) return reject(error);
      resolve(result);
    });
    // Pipe the in-memory buffer into the Cloudinary upload stream
    streamifier.createReadStream(buffer).pipe(uploadStream);
  });
};

module.exports = { beatUpload, avatarUpload, uploadToCloudinary };
