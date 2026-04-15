const jwt  = require('jsonwebtoken');
const User = require('../models/User');

/**
 * Socket.io Initialisation
 * ------------------------
 * Call initSocket(io) from server.js after the Socket.io server is created.
 * This wires up authentication middleware and all event handlers in one place,
 * keeping server.js clean.
 *
 * ── Authentication ────────────────────────────────────────────────────────────
 * The mobile client passes its JWT in the socket handshake:
 *
 *   const socket = io(SERVER_URL, {
 *     auth: { token: 'Bearer eyJ...' }
 *   });
 *
 * The io.use() middleware below verifies the token before any connection is
 * established. Unauthenticated connections are rejected with an error.
 *
 * ── Room naming conventions ───────────────────────────────────────────────────
 *   Personal room:      user:<userId>
 *     → receives notifications and inbox update events
 *   Conversation room:  conversation:<conversationId>
 *     → receives real-time message events for an open chat screen
 *
 * ── Events the SERVER emits ───────────────────────────────────────────────────
 *   notification:new        → personal room   — new notification arrived
 *   message:new             → conversation room — new message in this conversation
 *   conversation:updated    → personal rooms  — inbox needs to refresh (lastMessage changed)
 *
 * ── Events the CLIENT emits ───────────────────────────────────────────────────
 *   join:conversation <conversationId>  → server adds socket to that room
 *   leave:conversation <conversationId> → server removes socket from that room
 */
const initSocket = (io) => {

  // ── Auth middleware — runs before every connection ──────────────────────────
  io.use(async (socket, next) => {
    try {
      const rawToken = socket.handshake.auth?.token || '';
      const token    = rawToken.startsWith('Bearer ') ? rawToken.slice(7) : rawToken;

      if (!token) {
        return next(new Error('Socket authentication required.'));
      }

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user    = await User.findById(decoded.id).select('_id username isBanned');

      if (!user)         return next(new Error('User not found.'));
      if (user.isBanned) return next(new Error('Account suspended.'));

      // Attach user info to the socket so event handlers can reference it
      socket.user = user;
      next();

    } catch (err) {
      next(new Error('Invalid or expired token.'));
    }
  });

  // ── Connection handler ────────────────────────────────────────────────────
  io.on('connection', (socket) => {
    const userId = socket.user._id.toString();

    // Auto-join the user's personal room on every connection.
    // This powers notification delivery and inbox update events.
    socket.join(`user:${userId}`);
    console.log(`🔌 Socket connected: ${socket.id} | user: ${socket.user.username}`);

    // ── join:conversation ────────────────────────────────────────────────────
    // The mobile client emits this when the user opens a specific chat screen.
    // The server adds the socket to that conversation's room so it receives
    // real-time message events without polling.
    socket.on('join:conversation', (conversationId) => {
      if (!conversationId) return;
      socket.join(`conversation:${conversationId}`);
    });

    // ── leave:conversation ───────────────────────────────────────────────────
    // Emitted when the user navigates away from the chat screen.
    // Good practice to leave — prevents receiving events for stale screens.
    socket.on('leave:conversation', (conversationId) => {
      if (!conversationId) return;
      socket.leave(`conversation:${conversationId}`);
    });

    // ── disconnect ──────────────────────────────────────────────────────────
    socket.on('disconnect', (reason) => {
      console.log(`🔌 Socket disconnected: ${socket.id} | reason: ${reason}`);
    });
  });

};

module.exports = { initSocket };
