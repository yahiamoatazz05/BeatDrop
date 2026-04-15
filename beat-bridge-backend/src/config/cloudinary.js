const cloudinary = require('cloudinary').v2;

/**
 * Configures the Cloudinary SDK using credentials from .env
 * Supports audio uploads (beat previews + full files) and images (cover art, avatars)
 */
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key:    process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

module.exports = cloudinary;
