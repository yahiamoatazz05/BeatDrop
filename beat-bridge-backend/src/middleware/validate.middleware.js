const { error } = require('../utils/apiResponse');

/**
 * Lightweight request body validator.
 *
 * Usage:
 *   router.post('/register', validate(registerSchema), register);
 *
 * Each schema is a plain object where:
 *   key   = field name in req.body
 *   value = { required?, type?, minLength?, maxLength?, match?, enum? }
 *
 * Returns 400 with a list of error messages if validation fails.
 * Keeps things simple — no third-party lib needed for our use case.
 */

const validate = (schema) => (req, res, next) => {
  const errors = [];

  for (const [field, rules] of Object.entries(schema)) {
    const value = req.body[field];

    // required check
    if (rules.required && (value === undefined || value === null || value === '')) {
      errors.push(`${field} is required.`);
      continue; // Skip further checks for this field
    }

    // If not required and not provided, skip
    if (value === undefined || value === null || value === '') continue;

    // type check
    if (rules.type === 'string' && typeof value !== 'string') {
      errors.push(`${field} must be a string.`);
      continue;
    }

    const strVal = String(value).trim();

    // minLength
    if (rules.minLength && strVal.length < rules.minLength) {
      errors.push(`${field} must be at least ${rules.minLength} characters.`);
    }

    // maxLength
    if (rules.maxLength && strVal.length > rules.maxLength) {
      errors.push(`${field} cannot exceed ${rules.maxLength} characters.`);
    }

    // regex match
    if (rules.match && !rules.match.test(strVal)) {
      errors.push(rules.matchMessage || `${field} is invalid.`);
    }

    // enum
    if (rules.enum && !rules.enum.includes(strVal)) {
      errors.push(`${field} must be one of: ${rules.enum.join(', ')}.`);
    }
  }

  if (errors.length > 0) {
    return error(res, 'Validation failed.', 400, errors);
  }

  next();
};

// ─── Schemas ─────────────────────────────────────────────────────────────────

const registerSchema = {
  username: {
    required:  true,
    type:      'string',
    minLength: 3,
    maxLength: 30,
  },
  email: {
    required:     true,
    type:         'string',
    match:        /^\S+@\S+\.\S+$/,
    matchMessage: 'email must be a valid email address.',
  },
  password: {
    required:  true,
    type:      'string',
    minLength: 6,
    maxLength: 72, // bcrypt max
  },
  role: {
    // Optional — defaults to 'customer' in the controller
    enum: ['producer', 'customer'],
  },
};

const loginSchema = {
  email: {
    required:     true,
    type:         'string',
    match:        /^\S+@\S+\.\S+$/,
    matchMessage: 'email must be a valid email address.',
  },
  password: {
    required: true,
    type:     'string',
  },
};

const changePasswordSchema = {
  currentPassword: {
    required:  true,
    type:      'string',
    minLength: 6,
  },
  newPassword: {
    required:  true,
    type:      'string',
    minLength: 6,
    maxLength: 72,
  },
};

module.exports = {
  validate,
  registerSchema,
  loginSchema,
  changePasswordSchema,
};
