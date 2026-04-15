/**
 * Global error handler — must be registered last in app.js.
 * Catches anything passed via next(err) from any route or middleware.
 */
const globalErrorHandler = (err, req, res, next) => {
  console.error(`[ERROR] ${err.stack || err.message}`);

  let statusCode = err.statusCode || 500;
  let message    = err.message    || 'Internal Server Error';

  // Mongoose: duplicate key (e.g. existing email/username)
  if (err.code === 11000) {
    const field = Object.keys(err.keyValue)[0];
    message    = `${field.charAt(0).toUpperCase() + field.slice(1)} already exists.`;
    statusCode = 409;
  }

  // Mongoose: validation errors
  if (err.name === 'ValidationError') {
    const messages = Object.values(err.errors).map((e) => e.message);
    message    = messages.join('. ');
    statusCode = 400;
  }

  // Mongoose: invalid ObjectId
  if (err.name === 'CastError') {
    message    = `Invalid ${err.path}: ${err.value}`;
    statusCode = 400;
  }

  return res.status(statusCode).json({
    success: false,
    message,
  });
};

module.exports = { globalErrorHandler };
