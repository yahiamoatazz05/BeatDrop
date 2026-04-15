const Notification = require('../models/Notification');
const User         = require('../models/User');

/**
 * Notification Service
 * --------------------
 * Central place for creating in-app notifications and (later) sending
 * Expo push notifications to the recipient's device.
 *
 * Controllers should never call Notification.create() directly — they
 * should call the helpers in this file so all notification logic stays
 * in one place and is easy to extend.
 *
 * Current behaviour (MVP):
 *   - Creates a Notification document in MongoDB ✅
 *   - Emits a Socket.io event to the recipient if they are online ✅
 *   - Sends an Expo push notification via push token (TODO — wired in notifications step)
 *
 * Why not throw on failure?
 *   Notifications are a side-effect, not the primary operation. If notification
 *   creation fails (e.g. DB blip), the follow/like/purchase should still succeed.
 *   We catch and log errors silently here so the caller is never affected.
 */

/**
 * Create a single notification record and emit a real-time Socket.io event
 * to the recipient if they are currently connected.
 *
 * @param {object} params
 * @param {string|ObjectId} params.recipientId  - User who receives the notification
 * @param {string|ObjectId} params.senderId     - User who triggered the event
 * @param {string}          params.type         - One of Notification.TYPES values
 * @param {string|ObjectId} [params.beatId]     - Beat involved (like/save/purchase only)
 * @param {object}          [params.io]         - Socket.io server instance (from app.get('io'))
 *
 * @returns {Promise<void>}  — resolves silently, never rejects
 */
const createNotification = async ({ recipientId, senderId, type, beatId = null, io = null }) => {
  try {
    // Do not notify a user about their own actions
    // (e.g. a producer liking their own beat)
    if (recipientId.toString() === senderId.toString()) return;

    // Persist the notification
    const notification = await Notification.create({
      recipient: recipientId,
      sender:    senderId,
      type,
      beat:      beatId,
    });

    // Populate sender info for the real-time payload —
    // the mobile client needs the sender's avatar and username immediately
    await notification.populate('sender', 'username avatar');

    // ── Real-time delivery via Socket.io ─────────────────────────────────────
    // If the Socket.io instance is available, emit to the recipient's personal
    // room. The mobile client joins its own room on connect using its userId.
    // Room naming convention: `user:<userId>`
    if (io) {
      io.to(`user:${recipientId.toString()}`).emit('notification:new', {
        _id:       notification._id,
        type:      notification.type,
        sender:    notification.sender,
        beat:      beatId || null,
        read:      false,
        createdAt: notification.createdAt,
      });
    }

    // ── TODO: Expo Push Notification ─────────────────────────────────────────
    // When the notifications step is implemented, add:
    //   const recipient = await User.findById(recipientId).select('expoPushToken');
    //   if (recipient?.expoPushToken) {
    //     await sendExpoPushNotification(recipient.expoPushToken, { type, sender });
    //   }

  } catch (err) {
    // Log but never throw — notifications are a non-blocking side-effect
    console.error('[NotificationService] Failed to create notification:', err.message);
  }
};

/**
 * Convenience wrappers — these keep controller code readable.
 * Each maps directly to a Notification.TYPES value.
 */

const notifyFollow = ({ recipientId, senderId, io }) =>
  createNotification({ recipientId, senderId, type: 'follow', io });

const notifyLike = ({ recipientId, senderId, beatId, io }) =>
  createNotification({ recipientId, senderId, type: 'like', beatId, io });

const notifySave = ({ recipientId, senderId, beatId, io }) =>
  createNotification({ recipientId, senderId, type: 'save', beatId, io });

const notifyPurchase = ({ recipientId, senderId, beatId, io }) =>
  createNotification({ recipientId, senderId, type: 'purchase', beatId, io });

const notifyMessage = ({ recipientId, senderId, io }) =>
  createNotification({ recipientId, senderId, type: 'message', io });

module.exports = {
  createNotification,
  notifyFollow,
  notifyLike,
  notifySave,
  notifyPurchase,
  notifyMessage,
};
