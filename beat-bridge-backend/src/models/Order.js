const mongoose = require('mongoose');

/**
 * Order — the permanent record of a beat purchase.
 *
 * Lifecycle:
 *   pending   → Stripe PaymentIntent created, awaiting payment from buyer
 *   completed → Payment confirmed (via webhook), buyer has full audio access
 *   failed    → Payment failed or intent expired
 *   refunded  → Admin-issued refund (future use)
 *
 * Access control:
 *   Only `completed` orders grant the buyer access to audioUrl.
 *   The beat controller and library controller both query for status:'completed'.
 *
 * Duplicate protection:
 *   The unique compound index on { buyer, beat } means only ONE Order document
 *   can ever exist for a given buyer+beat pair. This prevents:
 *     - Buying the same beat twice (completed case → rejected at checkout)
 *     - Concurrent checkout races (MongoDB rejects the duplicate insert)
 *   For retries on a pending order, we UPDATE the existing document with
 *   a fresh stripePaymentIntentId rather than creating a new document.
 *
 * Amount snapshot:
 *   `amountCents` is captured at the moment of purchase in integer USD cents
 *   (e.g. $29.99 → 2999). Integer storage avoids floating-point drift when
 *   summing earnings. If the producer later changes the beat price, the order
 *   still reflects the price the buyer actually paid — important for receipts
 *   and analytics. `amountDollars` is added by toJSON for display only.
 */
const orderSchema = new mongoose.Schema(
  {
    // ── Parties ───────────────────────────────────────────────────────────────
    buyer: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
    },

    producer: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'User',
      required: true,
    },

    beat: {
      type:     mongoose.Schema.Types.ObjectId,
      ref:      'Beat',
      required: true,
    },

    // ── Payment details ───────────────────────────────────────────────────────

    // Price paid in USD cents (e.g. 2999 = $29.99).
    // Stored as an integer to avoid floating-point rounding errors in
    // earnings totals and payment math. Convert to dollars only at display time.
    amountCents: {
      type:     Number,
      required: true,
      min:      [0, 'Amount cannot be negative'],
    },

    currency: {
      type:    String,
      default: 'usd',
    },

    // Stripe PaymentIntent ID — used to:
    //   1. Look up the order in the webhook handler
    //   2. Cancel the old intent when retrying a pending order
    // select:false keeps it out of all standard API responses.
    stripePaymentIntentId: {
      type:   String,
      select: false,
    },

    // ── License snapshot ──────────────────────────────────────────────────────
    // Captured at purchase time. Even if the producer later changes the beat's
    // licenseType, the order record reflects what was actually sold.
    licenseType: {
      type:    String,
      enum:    ['non-exclusive', 'exclusive'],
      default: 'non-exclusive',
    },

    // ── Status ────────────────────────────────────────────────────────────────
    status: {
      type:    String,
      enum:    ['pending', 'completed', 'failed', 'refunded'],
      default: 'pending',
    },
  },
  {
    timestamps: true, // createdAt = purchase initiated, updatedAt = last status change
    toJSON: {
      transform(doc, ret) {
        // stripePaymentIntentId is select:false — extra safety to never expose it
        delete ret.stripePaymentIntentId;
        delete ret.__v;
        // Expose a human-readable dollar value alongside the stored cents.
        // amountCents is the source of truth; amountDollars is display-only.
        ret.amountDollars = ret.amountCents / 100;
        return ret;
      },
    },
  }
);

// ── Indexes ────────────────────────────────────────────────────────────────────

// PRIMARY DEDUP GUARD — one order per buyer per beat, regardless of status.
// MongoDB enforces this atomically: concurrent inserts will fail with code 11000.
orderSchema.index({ buyer: 1, beat: 1 }, { unique: true });

// Buyer's purchase history (my orders, library)
orderSchema.index({ buyer: 1, status: 1, createdAt: -1 });

// Producer's sales (analytics dashboard)
orderSchema.index({ producer: 1, status: 1, createdAt: -1 });

// Webhook lookup — find an order by its Stripe PaymentIntent ID.
// The index exists even though the field has select:false (those are independent in MongoDB).
orderSchema.index({ stripePaymentIntentId: 1 }, { sparse: true });

module.exports = mongoose.model('Order', orderSchema);
