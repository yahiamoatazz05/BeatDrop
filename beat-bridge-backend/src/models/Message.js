const mongoose = require('mongoose');

/**
 * Message — a single text message sent inside a Conversation.
 *
 * Kept intentionally simple for MVP. Future additions could include:
 *   - `attachments` (beat previews shared in chat)
 *   - `readAt` (precise timestamp for read receipts)
 *   - `deletedAt` (soft delete)
 *   - `type` (text | beat_share | system)
 */
const messageSchema = new mongoose.Schema(
  {
    // Which conversation this message belongs to
    conversation: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'Conversation',
      required: true,
      index:    true, // Primary query: all messages in conversation X
    },

    // Who sent the message
    sender: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
    },

    // The message body — plain text for MVP
    text: {
      type:      String,
      required:  [true, 'Message text is required'],
      trim:      true,
      maxlength: [2000, 'Message cannot exceed 2000 characters'],
    },

    // Simple read flag — has the recipient opened the conversation since this was sent?
    // This drives the unread indicator on the message level if needed in future.
    // For MVP, unread counts on Conversation are the primary mechanism.
    read: {
      type:    Boolean,
      default: false,
    },
  },
  {
    // createdAt powers the "sent X minutes ago" display and chronological ordering
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// ── Indexes ────────────────────────────────────────────────────────────────────

// Messages in a conversation, oldest first (chronological chat order)
messageSchema.index({ conversation: 1, createdAt: 1 });

module.exports = mongoose.model('Message', messageSchema);
