const mongoose = require('mongoose');

/**
 * Connects to MongoDB using the URI defined in .env
 * Called once at server startup — all models share this connection.
 */
const connectDB = async () => {
  try {
    const conn = await mongoose.connect(process.env.MONGO_URI);
    console.log(`✅ MongoDB connected: ${conn.connection.host}`);
  } catch (error) {
    console.error(`❌ MongoDB connection error: ${error.message}`);
    process.exit(1); // Exit so the process manager can restart cleanly
  }
};

module.exports = connectDB;
