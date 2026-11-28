'use strict';

// One-off premium unlock through Stripe Embedded Checkout.
// Privacy: Stripe collects the customer's name and email. This server never reads, logs,
// stores or returns them — only payment_status and amount_total are ever logged.

const express = require('express');
const Stripe  = require('stripe');
const { isPlanId, isSessionId, signToken } = require('./unlock');

// Pinned so Stripe account upgrades can't change parameter names underneath us.
// Matches the version bundled with stripe@23.2.
const STRIPE_API_VERSION = '2026-11-18.endive';

const PRICE_CENTS  = 300; // fixed here; the client can never choose an amount
const CURRENCY     = 'aud';
const PRODUCT_NAME = 'woodwork-studio.com full plan unlock';

let stripeClient = null;
function defaultStripe() {
  stripeClient ??= new Stripe(process.env.STRIPE_SECRET_KEY, { apiVersion: STRIPE_API_VERSION });
  return stripeClient;
}

// Only ever hand the browser a publishable key, even if the two variables get swapped.
function publishableKey() {
  const key = process.env.STRIPE_PUBLISHABLE_KEY || '';
  return key.startsWith('pk_') ? key : '';
}

// Don't take money unless the unlock can actually be signed afterwards.
function isConfigured() {
  return Boolean(process.env.STRIPE_SECRET_KEY && publishableKey() && process.env.UNLOCK_SECRET);
}

// Stripe error messages can echo request values, so log only the machine-readable fields.
function logStripeError(label, err) {
  console.error(`[${label}] failed: type=${err.type ?? err.name} code=${err.code ?? '-'} param=${err.param ?? '-'}`);
}

function isUnlockedSession(session, planId) {
  if (session.status !== 'complete') return false;
  if (session.metadata?.plan_id !== planId) return false;
  if (session.payment_status === 'paid') return true;
  // 100%-off promotion codes
  return session.payment_status === 'no_payment_required' && session.amount_total === 0;
}

function createPaymentsRouter({ getStripe = defaultStripe } = {}) {
  const router = express.Router();

  router.get('/config', (req, res) => {
    res.json({ stripePublishableKey: publishableKey() });
  });

  router.post('/create-checkout-session', async (req, res) => {
    const planId = req.body?.planId;
    if (!isPlanId(planId)) return res.status(400).json({ error: 'Invalid plan id.' });
    if (!isConfigured()) return res.status(503).json({ error: 'Payments are not available right now.' });

    try {
      const session = await getStripe().checkout.sessions.create({
        mode: 'payment',
        ui_mode: 'embedded_page',
        redirect_on_completion: 'never',
        line_items: [{
          quantity: 1,
          price_data: {
            currency: CURRENCY,
            unit_amount: PRICE_CENTS,
            product_data: { name: PRODUCT_NAME },
          },
        }],
        metadata: { plan_id: planId },
        allow_promotion_codes: true,
        customer_creation: 'always',
        name_collection: { individual: { enabled: true, optional: false } },
      });
      res.json({ clientSecret: session.client_secret, sessionId: session.id });
    } catch (err) {
      logStripeError('create-checkout-session', err);
      res.status(502).json({ error: 'Could not start checkout. Please try again.' });
    }
  });

  router.post('/verify-payment', async (req, res) => {
    const { sessionId, planId } = req.body ?? {};
    if (!isPlanId(planId) || !isSessionId(sessionId)) {
      return res.status(400).json({ error: 'Invalid verification request.' });
    }
    if (!isConfigured()) return res.status(503).json({ error: 'Payments are not available right now.' });

    const locked = () => res.status(402).json({ unlocked: false, error: 'Payment not confirmed.' });

    try {
      const session = await getStripe().checkout.sessions.retrieve(sessionId);
      console.log(`[verify-payment] payment_status=${session.payment_status} amount_total=${session.amount_total}`);
      if (!isUnlockedSession(session, planId)) return locked();

      res.json({
        unlocked: true,
        token: signToken(planId, sessionId),
        amountTotal: session.amount_total,
      });
    } catch (err) {
      if (err.code === 'resource_missing') return locked();
      logStripeError('verify-payment', err);
      res.status(502).json({ error: 'Could not check the payment. Please try again.' });
    }
  });

  return router;
}

module.exports = { createPaymentsRouter, STRIPE_API_VERSION };
