const express     = require('express');
const cors        = require('cors');
const helmet      = require('helmet');
const morgan      = require('morgan');
const rateLimit   = require('express-rate-limit');

const { globalErrorHandler }  = require('./src/middleware/error.middleware');
const authRoutes              = require('./src/routes/auth.routes');
const beatRoutes              = require('./src/routes/beat.routes');
const feedRoutes              = require('./src/routes/feed.routes');
const interactionRoutes       = require('./src/routes/interaction.routes');
const userRoutes              = require('./src/routes/user.routes');
const messageRoutes           = require('./src/routes/message.routes');
const orderRoutes             = require('./src/routes/order.routes');
const { handleWebhook }       = require('./src/controllers/order.controller');

const app = express();

// ─── Security Headers ─────────────────────────────────────────────────────────
app.use(helmet());

// ─── Stripe Webhook (RAW body — must come before express.json()) ──────────────
// Stripe signs its webhook requests. To verify the signature we need the raw
// Buffer body, not the parsed JSON object. express.raw() preserves it.
// This route MUST be registered before the express.json() middleware below,
// otherwise the body will already be parsed and signature verification will fail.
app.post(
  '/api/orders/webhook',
  express.raw({ type: 'application/json' }),
  handleWebhook
);

// ─── CORS ─────────────────────────────────────────────────────────────────────
// Allow the Expo dev client and any configured client URLs
app.use(
  cors({
    origin:      [process.env.CLIENT_URL, 'http://localhost:8081'],
    credentials: true,
  })
);

// ─── Rate Limiting ────────────────────────────────────────────────────────────
// Prevents brute-force attacks on auth endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max:      20,              // max 20 requests per window per IP
  message:  { success: false, message: 'Too many requests. Please try again later.' },
});

// ─── Body Parsing ─────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ─── HTTP Request Logging (dev only) ─────────────────────────────────────────
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.status(200).json({ success: true, message: 'Beat Bridge API is running.' });
});

// ─── API Routes ───────────────────────────────────────────────────────────────
app.use('/api/auth',  authLimiter,  authRoutes);
app.use('/api/beats', beatRoutes);
// Interaction routes are also mounted at /api/beats so they share the
// same base URL: POST /api/beats/:id/like, POST /api/beats/:id/view, etc.
// Express checks both routers — no method or path conflicts exist.
app.use('/api/beats', interactionRoutes);
app.use('/api/feed',  feedRoutes);
app.use('/api/users',    userRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/orders',  orderRoutes);
// app.use('/api/notifications', notificationRoutes);
// app.use('/api/analytics',     analyticsRoutes);
// app.use('/api/admin',         adminRoutes);

// ─── 404 Handler ──────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Route not found.' });
});

// ─── Global Error Handler (must be last) ─────────────────────────────────────
app.use(globalErrorHandler);

module.exports = app;
