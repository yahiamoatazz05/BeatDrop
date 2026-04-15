/**
 * Order Controller
 * ----------------
 * Handles the full purchase lifecycle for beats:
 *
 *   checkout         — Creates or retries a Stripe PaymentIntent; returns clientSecret
 *   handleWebhook    — Receives Stripe webhook events and marks orders as completed/failed
 *   getMyOrders      — Lists the buyer's completed purchases
 *   checkOwnership   — Quick { owns: true/false } check for a specific beat
 *
 * Payment flow overview:
 *   1. Buyer taps "Buy" → POST /api/orders/checkout/:beatId
 *   2. Server creates PaymentIntent, returns clientSecret
 *   3. Stripe mobile SDK collects card, confirms payment on the client
 *   4. Stripe fires webhook → POST /api/orders/webhook → order marked completed
 *   5. Buyer now has access to audioUrl via GET /api/beats/:id/stream
 *
 * Free beat shortcut (price === 0):
 *   Steps 2-4 are skipped entirely. The order is created as 'completed' immediately.
 *
 * Retry logic (pending order exists):
 *   We never create a second Order document for the same buyer+beat pair
 *   (the unique index prevents it). Instead we:
 *     a) Cancel the old PaymentIntent (can't be collected anymore)
 *     b) Create a fresh PaymentIntent
 *     c) Update the existing Order's stripePaymentIntentId
 */

const Beat              = require('../models/Beat');
const Order             = require('../models/Order');
const User              = require('../models/User');
const { notifyPurchase } = require('../services/notification.service');
const {
  createPaymentIntent,
  cancelPaymentIntent,
  constructWebhookEvent,
} = require('../services/payment.service');
const { success, error } = require('../utils/apiResponse');

// ─── Money helper ─────────────────────────────────────────────────────────────
/**
 * Convert a dollar amount to integer cents for storage.
 * Math.round guards against floating-point imprecision
 * (e.g. 29.99 * 100 = 2998.9999... → rounds to 2999).
 *
 * All money stored in the database is in cents.
 * Convert back to dollars only at display/response time.
 *
 * @param   {number} dollars  — e.g. 29.99
 * @returns {number}          — e.g. 2999  (integer)
 */
const dollarsToCents = (dollars) => Math.round(dollars * 100);

// ─── Internal: handle a successful payment ────────────────────────────────────
/**
 * Called when payment is confirmed (webhook or free-beat shortcut).
 * Updates all relevant documents in this order:
 *   1. Atomically claim the exclusive license (exclusive orders only)
 *      → if already claimed by a racing order, mark THIS order failed and bail
 *   2. Order status → 'completed'
 *   3. Producer totalEarningsCents += amountCents  (integer cents, no float drift)
 *   4. Fire purchase notification to the producer
 *
 * This is a named async function (not exported) so it can be unit-tested
 * separately from the webhook signature-verification logic.
 *
 * Exclusive race-condition safety:
 *   Two buyers could theoretically both pay for the same exclusive beat before
 *   either webhook fires (e.g. slow network, Stripe retry). The atomic
 *   findOneAndUpdate with { isSoldExclusive: false } in the filter ensures only
 *   ONE of those completions succeeds — the other gets null back and is safely
 *   rejected without completing or crediting earnings.
 *
 * @param {object} order  - Mongoose Order document (status must be 'pending')
 * @param {object} io     - Socket.io server instance (may be null in test env)
 */
const handlePurchaseSuccess = async (order, io) => {
  if (order.licenseType === 'exclusive') {
    // ── Atomic exclusive claim ──────────────────────────────────────────────
    // The filter { isSoldExclusive: false } is the safety lock:
    //   - If the beat is still available  → update succeeds, returns the document
    //   - If another order already claimed it → update finds nothing, returns null
    //
    // This is a single atomic MongoDB operation — no race condition is possible
    // between the check and the write (unlike a read-then-write).
    const claimed = await Beat.findOneAndUpdate(
      { _id: order.beat, isSoldExclusive: false }, // Only match if not yet sold
      { $inc: { purchasesCount: 1 }, isSoldExclusive: true },
      { new: true }
    );

    if (!claimed) {
      // Another order already claimed this exclusive beat first.
      // Mark this order as failed — the buyer needs a refund.
      // (Manual or automated Stripe refund can be added in the admin step.)
      order.status = 'failed';
      await order.save();
      console.warn(
        `[Order] Exclusive race detected — order ${order._id} marked failed. ` +
        `Beat ${order.beat} was already claimed. Manual refund needed.`
      );
      return; // Stop here — do not complete, do not credit earnings
    }

  } else {
    // Non-exclusive: simply count the purchase, no availability check needed
    await Beat.findByIdAndUpdate(order.beat, { $inc: { purchasesCount: 1 } });
  }

  // ── All guards passed — mark the order as completed ───────────────────────
  order.status = 'completed';
  await order.save();

  // ── Credit producer earnings in integer cents ─────────────────────────────
  // Using $inc on the integer field means MongoDB does the addition atomically.
  // No floating-point rounding errors can accumulate across many orders.
  await User.findByIdAndUpdate(order.producer, {
    $inc: { totalEarningsCents: order.amountCents },
  });

  // ── Fire-and-forget notification ──────────────────────────────────────────
  // notifyPurchase never throws — failure is logged silently inside the service
  notifyPurchase({
    recipientId: order.producer,
    senderId:    order.buyer,
    beatId:      order.beat,
    io,
  });
};

// ─── Checkout ─────────────────────────────────────────────────────────────────
/**
 * POST /api/orders/checkout/:beatId
 * Protected — any authenticated user can buy.
 *
 * Returns either:
 *   { clientSecret }  — Stripe PaymentIntent secret for the mobile SDK to confirm
 *   { order }         — A completed order object (free beats only)
 *
 * Error cases handled:
 *   400 — Beat is not for sale (unpublished, banned, or sold exclusive)
 *   400 — Producer cannot buy their own beat
 *   409 — Beat already purchased (completed order exists)
 */
const checkout = async (req, res, next) => {
  try {
    const { beatId } = req.params;
    const buyerId    = req.user._id;

    // ── 1. Fetch the beat ────────────────────────────────────────────────────
    // We need audioUrl later (to protect it) so we keep the beat lean here —
    // the previewGuard handles access; here we just need price and producer.
    const beat = await Beat.findById(beatId).select('+audioUrl');
    if (!beat) return error(res, 'Beat not found.', 404);

    // The beat must be publicly purchasable
    if (!beat.isPublished)      return error(res, 'This beat is not available for purchase.', 400);
    if (beat.isBanned)          return error(res, 'This beat is not available for purchase.', 400);
    if (beat.isSoldExclusive)   return error(res, 'This beat has already been sold exclusively.', 400);

    // ── 2. Guard: producer cannot buy their own beat ─────────────────────────
    if (beat.producer.toString() === buyerId.toString()) {
      return error(res, 'You cannot purchase your own beat.', 400);
    }

    // ── 3. Guard: check for an already-completed order ────────────────────────
    // We query with .select('+stripePaymentIntentId') because that field has
    // select:false on the schema — we need it here to cancel old intents.
    const existingOrder = await Order.findOne({ buyer: buyerId, beat: beatId })
      .select('+stripePaymentIntentId');

    if (existingOrder?.status === 'completed') {
      return error(res, 'You have already purchased this beat.', 409);
    }

    // ── 4. Free beat shortcut ────────────────────────────────────────────────
    // Price 0 beats skip Stripe entirely — no payment needed.
    if (beat.price === 0) {
      if (existingOrder) {
        // Edge case: a pending order from a previous (non-free) price — complete it
        existingOrder.status = 'completed';
        await existingOrder.save();
        await handlePurchaseSuccess(existingOrder, req.app.get('io'));
        const populated = await Order.findById(existingOrder._id)
          .populate('beat', 'title coverArt genre licenseType')
          .populate('producer', 'username avatar');
        return success(res, 'Beat acquired for free!', { order: populated }, 201);
      }

      // Create a completed order directly — no Stripe involved
      const freeOrder = await Order.create({
        buyer:       buyerId,
        producer:    beat.producer,
        beat:        beatId,
        amountCents: 0,        // Free — zero cents stored as integer
        licenseType: beat.licenseType,
        status:      'completed',
      });
      await handlePurchaseSuccess(freeOrder, req.app.get('io'));
      const populated = await Order.findById(freeOrder._id)
        .populate('beat', 'title coverArt genre licenseType')
        .populate('producer', 'username avatar');
      return success(res, 'Beat acquired for free!', { order: populated }, 201);
    }

    // ── 5. Paid beat — create or retry PaymentIntent ─────────────────────────
    // Metadata stored on the Stripe intent so the webhook can find our order
    // even if our DB lookup is needed for extra context.
    const metadata = {
      beatId:      beatId.toString(),
      buyerId:     buyerId.toString(),
      producerId:  beat.producer.toString(),
      licenseType: beat.licenseType,
    };

    if (existingOrder?.status === 'pending') {
      // Retry path — buyer is reattempting checkout for the same beat.
      // Cancel the stale intent (prevents it from being accidentally confirmed later)
      // and create a fresh one with the current price.
      await cancelPaymentIntent(existingOrder.stripePaymentIntentId);

      const newIntent = await createPaymentIntent({
        amountInDollars: beat.price,
        currency:        'usd',
        metadata,
      });

      // Update the existing order document — the unique index means we can't insert a new one
      existingOrder.stripePaymentIntentId = newIntent.id;
      existingOrder.amountCents           = dollarsToCents(beat.price); // Snapshot current price in cents
      await existingOrder.save();

      return success(res, 'Checkout ready (retry).', {
        clientSecret:    newIntent.client_secret,
        paymentIntentId: newIntent.id,
      });
    }

    // New order path — no previous attempt exists
    const intent = await createPaymentIntent({
      amountInDollars: beat.price,
      currency:        'usd',
      metadata,
    });

    await Order.create({
      buyer:                 buyerId,
      producer:              beat.producer,
      beat:                  beatId,
      amountCents:           dollarsToCents(beat.price), // Convert dollars → integer cents for storage
      licenseType:           beat.licenseType,
      stripePaymentIntentId: intent.id,
      status:                'pending',
    });

    return success(res, 'Checkout ready.', {
      clientSecret:    intent.client_secret,
      paymentIntentId: intent.id,
    });
  } catch (err) {
    next(err);
  }
};

// ─── Stripe Webhook Handler ───────────────────────────────────────────────────
/**
 * POST /api/orders/webhook
 *
 * Stripe calls this endpoint after payment events. This route is mounted
 * BEFORE express.json() in app.js using express.raw({ type:'application/json' })
 * so the raw Buffer body is available for signature verification.
 *
 * Events handled:
 *   payment_intent.succeeded       → complete the order
 *   payment_intent.payment_failed  → mark the order as failed
 *
 * All other events return 200 immediately (Stripe expects a 2xx to stop retrying).
 *
 * Idempotency:
 *   We use findOneAndUpdate({ stripePaymentIntentId, status:'pending' }).
 *   If the webhook fires twice (Stripe retries on network error), the second
 *   call finds no pending order and does nothing safely.
 */
const handleWebhook = async (req, res, next) => {
  const signature = req.headers['stripe-signature'];

  // ── Verify the webhook signature ─────────────────────────────────────────
  let event;
  try {
    event = constructWebhookEvent(req.body, signature);
  } catch (err) {
    // Invalid signature — reject immediately
    console.error('[Webhook] Signature verification failed:', err.message);
    return res.status(400).json({ error: `Webhook signature invalid: ${err.message}` });
  }

  const io = req.app.get('io');

  // ── Route the event to the correct handler ────────────────────────────────
  try {
    switch (event.type) {

      case 'payment_intent.succeeded': {
        const paymentIntent = event.data.object;

        // Find the pending order for this PaymentIntent
        // select('+stripePaymentIntentId') is needed because the field is select:false
        const order = await Order.findOne({
          stripePaymentIntentId: paymentIntent.id,
          status:                'pending', // Idempotency guard — skip if already completed
        }).select('+stripePaymentIntentId');

        if (!order) {
          // Either already processed or an unknown intent — either way, acknowledge
          console.log(`[Webhook] No pending order for intent ${paymentIntent.id} — skipping.`);
          break;
        }

        await handlePurchaseSuccess(order, io);
        console.log(`[Webhook] Order ${order._id} completed. Beat: ${order.beat}`);
        break;
      }

      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object;

        // Mark the order as failed so the buyer can retry
        const updated = await Order.findOneAndUpdate(
          { stripePaymentIntentId: paymentIntent.id, status: 'pending' },
          { status: 'failed' }
        );

        if (updated) {
          console.log(`[Webhook] Order ${updated._id} marked as failed.`);
        }
        break;
      }

      default:
        // Acknowledge unhandled events so Stripe stops retrying them
        break;
    }

    // Always respond 200 — tells Stripe the event was received
    res.status(200).json({ received: true });
  } catch (err) {
    // If our DB operations fail, return 500 — Stripe will retry the webhook
    console.error('[Webhook] Handler error:', err.message);
    next(err);
  }
};

// ─── Get My Orders ────────────────────────────────────────────────────────────
/**
 * GET /api/orders
 * Protected.
 *
 * Returns the current user's completed purchases, paginated and sorted
 * newest first. Used to populate the "Purchased" tab in the library.
 *
 * Only 'completed' orders are returned — pending and failed orders are
 * internal and not useful to display to the buyer.
 *
 * Query params:
 *   page  (default 1)
 *   limit (default 20, max 50)
 */
const getMyOrders = async (req, res, next) => {
  try {
    const page  = Math.max(1,  parseInt(req.query.page)  || 1);
    const limit = Math.min(50, parseInt(req.query.limit) || 20);
    const skip  = (page - 1) * limit;

    const [orders, total] = await Promise.all([
      Order.find({ buyer: req.user._id, status: 'completed' })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('beat',     'title coverArt genre tags licenseType price')
        .populate('producer', 'username avatar isVerified'),

      Order.countDocuments({ buyer: req.user._id, status: 'completed' }),
    ]);

    return success(res, 'Orders fetched.', {
      orders,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (err) {
    next(err);
  }
};

// ─── Check Ownership ──────────────────────────────────────────────────────────
/**
 * GET /api/orders/owns/:beatId
 * Protected.
 *
 * Quick boolean check — does the current user have a completed purchase
 * for this beat? Used by the mobile client to decide whether to show
 * "Buy" or "Download" on the beat detail screen.
 *
 * Why a dedicated endpoint instead of embedding ownership in the beat response?
 *   - Keeps beat responses consistent for all users
 *   - This is a lightweight index query — very fast
 *   - Can be called independently after purchase without re-fetching the beat
 */
const checkOwnership = async (req, res, next) => {
  try {
    const { beatId } = req.params;

    // Also returns true if the current user IS the producer —
    // producers always have access to their own audio.
    const beat = await Beat.findById(beatId).select('producer');
    if (!beat) return error(res, 'Beat not found.', 404);

    const isProducer = beat.producer.toString() === req.user._id.toString();
    if (isProducer) {
      return success(res, 'Ownership confirmed.', { owns: true, reason: 'producer' });
    }

    const order = await Order.findOne({
      buyer:  req.user._id,
      beat:   beatId,
      status: 'completed',
    });

    return success(res, 'Ownership checked.', {
      owns:   !!order,
      reason: order ? 'purchased' : null,
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  checkout,
  handleWebhook,
  getMyOrders,
  checkOwnership,
};
