const Conversation       = require('../models/Conversation');
const Message            = require('../models/Message');
const User               = require('../models/User');
const { notifyMessage }  = require('../services/notification.service');
const { success, error } = require('../utils/apiResponse');

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Build the deterministic participantKey for a pair of user IDs.
 * Always sorts IDs so [A, B] and [B, A] produce the same key.
 * This string is what uniquely identifies a one-to-one conversation.
 *
 * @param {string} idA
 * @param {string} idB
 * @returns {string}  e.g. "64a1b2..._64f9c3..."
 */
const buildParticipantKey = (idA, idB) =>
  [idA.toString(), idB.toString()].sort().join('_');

/**
 * Verify the requesting user is a participant in the given conversation.
 * Centralised here so every handler uses the same check.
 *
 * @param {object} conversation - Mongoose Conversation document
 * @param {string} userId       - req.user._id.toString()
 * @returns {boolean}
 */
const isParticipant = (conversation, userId) =>
  conversation.participants.some((p) => p.toString() === userId);

/**
 * Shape a conversation document into the format the inbox UI expects.
 * Avoids repeating the same populate + transform logic in multiple handlers.
 *
 * Returns the conversation with:
 *   - populated participants (public fields only)
 *   - populated lastMessage
 *   - the current user's personal unread count extracted from the Map
 *
 * @param {object} conversation - populated Mongoose document
 * @param {string} userId       - the requesting user's ID string
 */
const formatConversation = (conversation, userId) => {
  const obj = conversation.toObject ? conversation.toObject() : { ...conversation };

  // Pull the current user's unread count out of the Map
  // and expose it as a flat integer instead of a Map object
  obj.myUnreadCount = conversation.unreadCounts?.get(userId) ?? 0;

  // Remove the raw Map from the response (clients don't need the full Map)
  delete obj.unreadCounts;

  return obj;
};

// ─── Get or Create Conversation ───────────────────────────────────────────────
/**
 * POST /api/messages/conversations/:userId
 * Protected.
 *
 * Fetches an existing one-to-one conversation with another user,
 * or creates one if it does not exist yet.
 *
 * Why POST and not GET?
 *   Because this operation may mutate state (create a conversation).
 *   Using POST makes the intent explicit.
 *
 * Duplicate prevention:
 *   We use findOneAndUpdate with upsert:true on the unique `participantKey`
 *   field. If two requests race, only one will create — the other gets the
 *   existing document. No duplicate conversations can exist.
 */
const getOrCreateConversation = async (req, res, next) => {
  try {
    const otherUserId = req.params.userId;
    const myId        = req.user._id.toString();

    // Guard: cannot message yourself
    if (otherUserId === myId) {
      return error(res, 'You cannot message yourself.', 400);
    }

    // Guard: confirm the other user exists and is not banned
    const otherUser = await User.findById(otherUserId).select('_id isBanned username');
    if (!otherUser)         return error(res, 'User not found.', 404);
    if (otherUser.isBanned) return error(res, 'This account is not available.', 403);

    const key          = buildParticipantKey(myId, otherUserId);
    const participants = [myId, otherUserId];

    // Atomic get-or-create using the unique participantKey.
    // setOnInsert means: only set these fields when a NEW document is created.
    const conversation = await Conversation.findOneAndUpdate(
      { participantKey: key },
      {
        $setOnInsert: {
          participants,
          participantKey: key,
          unreadCounts:   {},
        },
      },
      {
        upsert:    true,  // Create the document if it doesn't exist
        new:       true,  // Return the document AFTER the operation
        setDefaultsOnInsert: true,
      }
    )
      .populate('participants', 'username avatar isVerified')
      .populate({
        path:     'lastMessage',
        populate: { path: 'sender', select: 'username avatar' },
      });

    return success(res, 'Conversation ready.', {
      conversation: formatConversation(conversation, myId),
    });
  } catch (err) {
    next(err);
  }
};

// ─── Get My Conversations (Inbox) ─────────────────────────────────────────────
/**
 * GET /api/messages/conversations
 * Protected.
 *
 * Returns all conversations the current user is part of,
 * sorted by most recent message first.
 * Each conversation includes a lastMessage preview and the user's unread count.
 */
const getConversations = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;
    const myId  = req.user._id.toString();

    const [conversations, total] = await Promise.all([
      Conversation.find({ participants: req.user._id })
        .sort({ lastMessageAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('participants', 'username avatar isVerified')
        .populate({
          path:     'lastMessage',
          populate: { path: 'sender', select: 'username' },
        }),
      Conversation.countDocuments({ participants: req.user._id }),
    ]);

    const formatted = conversations.map((c) => formatConversation(c, myId));

    return success(res, 'Conversations fetched.', {
      conversations: formatted,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Get Messages in a Conversation ──────────────────────────────────────────
/**
 * GET /api/messages/conversations/:conversationId/messages
 * Protected — participants only.
 *
 * Returns messages in chronological order (oldest first) for display
 * in the chat screen. Also resets the current user's unread counter,
 * since opening the screen implies they have read the messages.
 *
 * Query params:
 *   page  (default 1)
 *   limit (default 30, max 50) — older apps typically load 30 messages at once
 */
const getMessages = async (req, res, next) => {
  try {
    const { conversationId } = req.params;
    const myId = req.user._id.toString();

    const conversation = await Conversation.findById(conversationId);
    if (!conversation)             return error(res, 'Conversation not found.', 404);
    if (!isParticipant(conversation, myId)) {
      return error(res, 'You are not a participant in this conversation.', 403);
    }

    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 30);
    const skip  = (page - 1) * limit;

    const [messages, total] = await Promise.all([
      Message.find({ conversation: conversationId })
        .sort({ createdAt: 1 })   // Oldest first — natural chat order
        .skip(skip)
        .limit(limit)
        .populate('sender', 'username avatar'),
      Message.countDocuments({ conversation: conversationId }),
    ]);

    // Reset this user's unread counter now that they've opened the conversation.
    // Use dot-notation $set so only this user's key is touched in the Map.
    await Conversation.findByIdAndUpdate(conversationId, {
      $set: { [`unreadCounts.${myId}`]: 0 },
    });

    return success(res, 'Messages fetched.', {
      messages,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Send a Message ────────────────────────────────────────────────────────────
/**
 * POST /api/messages/conversations/:conversationId/messages
 * Protected — participants only.
 *
 * Creates a new Message document, updates the Conversation's lastMessage
 * snapshot, increments the recipient's unread counter, emits real-time
 * Socket.io events, and fires a notification.
 *
 * All operations after the message is saved are best-effort:
 *   - Socket.io emit failure won't crash the request
 *   - Notification failure is caught inside notifyMessage
 */
const sendMessage = async (req, res, next) => {
  try {
    const { conversationId } = req.params;
    const { text }           = req.body;
    const myId               = req.user._id.toString();

    // Validate body
    if (!text || !text.trim()) {
      return error(res, 'Message text is required.', 400);
    }
    if (text.trim().length > 2000) {
      return error(res, 'Message cannot exceed 2000 characters.', 400);
    }

    // Participant check
    const conversation = await Conversation.findById(conversationId);
    if (!conversation)             return error(res, 'Conversation not found.', 404);
    if (!isParticipant(conversation, myId)) {
      return error(res, 'You are not a participant in this conversation.', 403);
    }

    // Identify the recipient (the other participant)
    const recipientId = conversation.participants
      .find((p) => p.toString() !== myId)
      .toString();

    // ── Create the message ────────────────────────────────────────────────────
    const message = await Message.create({
      conversation: conversationId,
      sender:       myId,
      text:         text.trim(),
    });

    await message.populate('sender', 'username avatar');

    // ── Update the conversation snapshot ──────────────────────────────────────
    // Increment recipient's unread counter and record the lastMessage pointer.
    // Use $inc with dot-notation on the Map field to avoid a read-modify-write.
    await Conversation.findByIdAndUpdate(conversationId, {
      lastMessage:    message._id,
      lastMessageAt:  message.createdAt,
      $inc: { [`unreadCounts.${recipientId}`]: 1 },
    });

    // ── Real-time delivery ────────────────────────────────────────────────────
    const io = req.app.get('io');
    if (io) {
      // 1. Emit the full message to everyone in the conversation room.
      //    Both participants receive this if they have the chat screen open.
      io.to(`conversation:${conversationId}`).emit('message:new', {
        _id:            message._id,
        conversation:   conversationId,
        sender:         message.sender,
        text:           message.text,
        createdAt:      message.createdAt,
      });

      // 2. Emit a lightweight inbox-update event to both participants' personal
      //    rooms so their inbox list refreshes without polling.
      const inboxUpdate = {
        conversationId,
        lastMessageText:   message.text,
        lastMessageAt:     message.createdAt,
        lastMessageSender: message.sender.username,
      };

      io.to(`user:${myId}`).emit('conversation:updated', inboxUpdate);
      io.to(`user:${recipientId}`).emit('conversation:updated', {
        ...inboxUpdate,
        hasUnread: true, // Hint for the recipient's badge
      });
    }

    // ── Notification (fire-and-forget) ────────────────────────────────────────
    // notifyMessage is wrapped in try/catch inside the service — it will never
    // throw even if the notification fails.
    notifyMessage({
      recipientId,
      senderId: myId,
      io,
    });

    return success(res, 'Message sent.', { message }, 201);
  } catch (err) {
    next(err);
  }
};

// ─── Mark Conversation as Read ────────────────────────────────────────────────
/**
 * PATCH /api/messages/conversations/:conversationId/read
 * Protected — participants only.
 *
 * Resets the current user's unread count to 0 for this conversation.
 * Called by the mobile client when the user opens or views the chat screen,
 * or when they navigate away and want to dismiss the badge.
 */
const markAsRead = async (req, res, next) => {
  try {
    const { conversationId } = req.params;
    const myId = req.user._id.toString();

    const conversation = await Conversation.findById(conversationId);
    if (!conversation)             return error(res, 'Conversation not found.', 404);
    if (!isParticipant(conversation, myId)) {
      return error(res, 'You are not a participant in this conversation.', 403);
    }

    await Conversation.findByIdAndUpdate(conversationId, {
      $set: { [`unreadCounts.${myId}`]: 0 },
    });

    return success(res, 'Conversation marked as read.');
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getOrCreateConversation,
  getConversations,
  getMessages,
  sendMessage,
  markAsRead,
};
