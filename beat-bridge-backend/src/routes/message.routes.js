/**
 * Message Routes
 * --------------
 * All routes require authentication — messaging is never public.
 *
 * Route order:
 *   Static paths before wildcard paths, as always.
 *
 *   GET  /conversations                           → inbox list
 *   POST /conversations/:userId                   → get or create conversation
 *   GET  /conversations/:conversationId/messages  → messages in conversation
 *   POST /conversations/:conversationId/messages  → send a message
 *   PATCH /conversations/:conversationId/read     → mark as read
 *
 * Mounted at /api/messages in app.js.
 */

const express = require('express');
const router  = express.Router();

const {
  getOrCreateConversation,
  getConversations,
  getMessages,
  sendMessage,
  markAsRead,
} = require('../controllers/message.controller');

const { protect } = require('../middleware/auth.middleware');

// All messaging routes require a valid access token
router.use(protect);

// ── Inbox ──────────────────────────────────────────────────────────────────────
// List all conversations for the current user, sorted by most recent message
router.get('/conversations', getConversations);

// ── Get or create a conversation with a specific user ─────────────────────────
// POST because this may create a new conversation
router.post('/conversations/:userId', getOrCreateConversation);

// ── Messages within a conversation ────────────────────────────────────────────
// Both routes share the :conversationId param — participants only
router.get  ('/conversations/:conversationId/messages', getMessages);
router.post ('/conversations/:conversationId/messages', sendMessage);

// ── Mark as read ──────────────────────────────────────────────────────────────
router.patch('/conversations/:conversationId/read',     markAsRead);

module.exports = router;
