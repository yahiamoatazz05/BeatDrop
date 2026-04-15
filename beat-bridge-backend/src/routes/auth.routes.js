const express = require('express');
const router  = express.Router();

const {
  register,
  login,
  refresh,
  getMe,
  changePassword,
  updatePushToken,
} = require('../controllers/auth.controller');

const { protect } = require('../middleware/auth.middleware');

const {
  validate,
  registerSchema,
  loginSchema,
  changePasswordSchema,
} = require('../middleware/validate.middleware');

// ── Public routes ─────────────────────────────────────────────────────────────
router.post('/register', validate(registerSchema), register);
router.post('/login',    validate(loginSchema),    login);
router.post('/refresh',  refresh);

// ── Protected routes (require valid access token) ─────────────────────────────
router.get ('/me',              protect, getMe);
router.put ('/change-password', protect, validate(changePasswordSchema), changePassword);
router.put ('/push-token',      protect, updatePushToken);

module.exports = router;
