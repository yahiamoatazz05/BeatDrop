require('dotenv').config(); // Must be first — loads .env before anything else

const http        = require('http');
const { Server }  = require('socket.io');
const app         = require('./app');
const connectDB   = require('./src/config/db');
const { initSocket } = require('./src/config/socket');

const PORT = process.env.PORT || 5000;

// ─── Create HTTP server (required to share port with Socket.io) ───────────────
const httpServer = http.createServer(app);

// ─── Socket.io ────────────────────────────────────────────────────────────────
const io = new Server(httpServer, {
  cors: {
    origin:  [process.env.CLIENT_URL, 'http://localhost:8081'],
    methods: ['GET', 'POST'],
  },
});

// Make `io` available to all controllers via app.get('io')
// This avoids circular imports — controllers never import from server.js
app.set('io', io);

// Wire up auth middleware + all socket event handlers (defined in src/config/socket.js)
initSocket(io);

// ─── Boot ─────────────────────────────────────────────────────────────────────
const start = async () => {
  await connectDB();
  httpServer.listen(PORT, () => {
    console.log(`🚀 Beat Bridge API running on port ${PORT} [${process.env.NODE_ENV}]`);
  });
};

start();
