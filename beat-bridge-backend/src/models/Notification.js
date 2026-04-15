const mongoose = require('mongoose');

/**
 * Notification — an in-app event record sent to a specific user.
 *
 * One document per event. The mobile client reads this collection to render
 * the notification bell badge and the notifications list screen.
 *
 * Supported notification types (MVP):
 *   follow    — someone followed you
 *   like      — someone liked your beat
 *   save      — someone saved your beat
 *   purchase  — someone bought your beat
 *   message   — you received a new direct message (wired in messaging step)
 *
 * The `beat` field is optional — it is only populated for beat-related events
 * (like, save, purchase). It is omitted for follow and message notifications.
 *
 * Expo push notifications are sent separately by the notification service
 * using the `expoPushToken` stored on the recipient's User document.
 * That token is NOT stored here — this document is purely a DB record.
 */

const NOTIFICATION_TYPES = ['follow', 'like', 'save', 'purchase', 'message'];

const notificationSchema = new mongoose.Schema(
  {
    // The user who receives this notification
    recipient: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
      index:    true, // Primary lookup: "all notifications for user X"
    },

    // The user who triggered the event (the actor)
    sender: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
    },

    // What kind of event this is
    type: {
      type:     String,
      enum:     { values: NOTIFICATION_TYPES, message: '{VALUE} is not a valid notification type' },
      required: true,
    },

    // The beat involved, if any (like, save, purchase events)
    beat: {
      type:    mongoose.Schema.Types.ObjectId,
      ref:     'Beat',
      default: null,
    },

    // Whether the recipient has seen this notification
    read: {
      type:    Boolean,
      default: false,
      index:   true, // Supports fast unread count queries
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// ── Indexes ────────────────────────────────────────────────────────────────────

// Notifications list: all notifications for a user, newest first
notificationSchema.index({ recipient: 1, createdAt: -1 });

// Unread badge count: how many unread notifications does this user have?
notificationSchema.index({ recipient: 1, read: 1 });

// ── Export type constants so the service can reference them safely ─────────────
notificationSchema.statics.TYPES = Object.freeze({
  FOLLOW:   'follow',
  LIKE:     'like',
  SAVE:     'save',
  PURCHASE: 'purchase',
  MESSAGE:  'message',
});

module.exports = mongoose.model('Notification', notificationSchema);
