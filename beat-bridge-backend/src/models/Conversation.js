const mongoose = require('mongoose');

/**
 * Conversation — a direct message thread between exactly two users.
 *
 * Design notes:
 *
 *   Duplicate prevention:
 *     We store a `participantKey` — a deterministic string built by sorting
 *     the two participant IDs and joining them with "_".
 *     Example: "64abc...1_64abc...2" (smaller ID always first).
 *     A unique index on this field means MongoDB rejects any attempt to create
 *     a second conversation between the same two people, even under concurrency.
 *
 *   Unread counts:
 *     A Mongoose Map field stores one counter per participant.
 *     Key   = userId string
 *     Value = number of unread messages for that user
 *     When participant A sends a message, participant B's counter is incremented.
 *     When participant B opens the conversation, their counter is reset to 0.
 *     This is MVP-friendly — no per-message read receipts required.
 *
 *   lastMessage / lastMessageAt:
 *     Denormalized for fast inbox queries. Updated on every new message.
 *     This avoids a join just to show the message preview in the inbox list.
 */
const conversationSchema = new mongoose.Schema(
  {
    // The two users in this conversation (always exactly 2)
    participants: [
      {
        type:     mongoose.Schema.Types.ObjectId,
        ref:      'User',
        required: true,
      },
    ],

    // Deterministic unique key: "<smallerId>_<largerId>"
    // Built from sorted participant IDs before every create/query.
    // Unique index on this field enforces one-conversation-per-pair.
    participantKey: {
      type:     String,
      required: true,
      unique:   true,
    },

    // Reference to the most recent Message — used for inbox preview text
    lastMessage: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'Message',
      default: null,
    },

    // Timestamp of the last message — used to sort the inbox by recency
    lastMessageAt: {
      type:    Date,
      default: null,
    },

    // Per-participant unread message counter.
    // Map<userId (string) → unread count (Number)>
    // Accessed as: conversation.unreadCounts.get(userId.toString())
    unreadCounts: {
      type: Map,
      of:   Number,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

// ── Indexes ────────────────────────────────────────────────────────────────────

// Inbox query: "all conversations involving user X, newest first"
conversationSchema.index({ participants: 1, lastMessageAt: -1 });

module.exports = mongoose.model('Conversation', conversationSchema);
