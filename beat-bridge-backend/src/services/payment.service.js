/**
 * Payment Service
 * ---------------
 * Thin wrapper around the Stripe Node.js SDK.
 * All direct Stripe API calls live here so the controller stays clean
 * and Stripe can be swapped or mocked without touching business logic.
 *
 * Environment variables required:
 *   STRIPE_SECRET_KEY         — Your Stripe secret key (sk_live_... or sk_test_...)
 *   STRIPE_WEBHOOK_SECRET     — Signing secret from your Stripe webhook endpoint
 *
 * Amount convention:
 *   Beat prices are stored in USD dollars (e.g. 29.99).
 *   Stripe requires amounts in the smallest currency unit (cents).
 *   All conversion happens in this service — controllers never deal with cents.
 */

const Stripe = require('stripe');

// Initialise the Stripe client once at module load.
// This is safe to do at the top level — Stripe is stateless.
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2024-04-10', // Pin the API version so Stripe upgrades never break us silently
});

/**
 * Convert a dollar amount to Stripe's integer cents format.
 * Stripe requires integers — Math.round handles floating point imprecision
 * (e.g. 29.99 * 100 = 2998.9999... → rounds to 2999).
 *
 * @param   {number} dollars  — e.g. 29.99
 * @returns {number}          — e.g. 2999  (integer cents)
 */
const dollarsToCents = (dollars) => Math.round(dollars * 100);

/**
 * Create a Stripe PaymentIntent.
 *
 * A PaymentIntent represents a single payment attempt. The mobile client
 * receives the `clientSecret` and uses it with the Stripe React Native SDK
 * to collect payment details and confirm the payment — without ever sending
 * card data to our server.
 *
 * Flow:
 *   1. Server creates PaymentIntent → gets clientSecret
 *   2. Client uses clientSecret to confirm payment with card details
 *   3. Stripe sends webhook → server marks order as completed
 *
 * @param {object} params
 * @param {number}  params.amountInDollars  — Beat price in USD (e.g. 29.99)
 * @param {string}  [params.currency]       — ISO currency code (default: 'usd')
 * @param {object}  [params.metadata]       — Key/value pairs stored on the intent in Stripe
 *                                            (useful for finding the order in the webhook)
 * @returns {Promise<Stripe.PaymentIntent>}
 */
const createPaymentIntent = async ({ amountInDollars, currency = 'usd', metadata = {} }) => {
  const paymentIntent = await stripe.paymentIntents.create({
    amount:   dollarsToCents(amountInDollars),
    currency,
    metadata, // e.g. { orderId, beatId, buyerId }
    // automatic_payment_methods: enabled lets Stripe handle which payment methods
    // to offer — no manual list needed. Works with Stripe's mobile SDK.
    automatic_payment_methods: { enabled: true },
  });

  return paymentIntent;
};

/**
 * Cancel an existing PaymentIntent.
 *
 * Called when a buyer retries checkout for the same beat —
 * we cancel the old pending intent before creating a fresh one.
 * A cancelled intent can no longer be confirmed, preventing stale payments.
 *
 * If the intent is already cancelled or succeeded, Stripe will throw.
 * We catch that here so the caller can proceed regardless.
 *
 * @param {string} paymentIntentId  — e.g. "pi_3OQ..."
 * @returns {Promise<void>}
 */
const cancelPaymentIntent = async (paymentIntentId) => {
  try {
    await stripe.paymentIntents.cancel(paymentIntentId);
  } catch (err) {
    // The intent might already be in a terminal state (succeeded, cancelled).
    // This is not a fatal error — just log and continue.
    console.warn(`[PaymentService] Could not cancel PaymentIntent ${paymentIntentId}:`, err.message);
  }
};

/**
 * Verify and parse an incoming Stripe webhook event.
 *
 * Stripe signs every webhook request with a secret. We verify the signature
 * to confirm the request genuinely came from Stripe — not a spoofed request.
 *
 * IMPORTANT: The raw request body (Buffer) is required for signature verification.
 * This is why the webhook route uses `express.raw()` BEFORE `express.json()`.
 * Once the body is parsed as JSON the signature check will always fail.
 *
 * @param {Buffer} rawBody           — req.body before JSON parsing (Buffer)
 * @param {string} stripeSignature   — req.headers['stripe-signature']
 * @returns {Stripe.Event}           — The verified Stripe event object
 * @throws {Error}                   — If signature verification fails
 */
const constructWebhookEvent = (rawBody, stripeSignature) => {
  // This throws a Stripe.errors.StripeSignatureVerificationError on mismatch
  return stripe.webhooks.constructEvent(
    rawBody,
    stripeSignature,
    process.env.STRIPE_WEBHOOK_SECRET
  );
};

module.exports = {
  createPaymentIntent,
  cancelPaymentIntent,
  constructWebhookEvent,
};
