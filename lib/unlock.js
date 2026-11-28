'use strict';

// Signed unlock tokens. There is no database: a token proves that this server saw a completed
// Checkout Session for this plan, and anyone holding UNLOCK_SECRET can check it later.

const crypto = require('crypto');

// planId comes from crypto.randomUUID() in the browser; session ids come from Stripe.
const PLAN_ID_RE    = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_ID_RE = /^cs_(?:test|live)_[A-Za-z0-9]{8,250}$/;

function isPlanId(value) {
  return typeof value === 'string' && PLAN_ID_RE.test(value);
}

function isSessionId(value) {
  return typeof value === 'string' && SESSION_ID_RE.test(value);
}

function signToken(planId, sessionId) {
  const secret = process.env.UNLOCK_SECRET;
  if (!secret) throw new Error('UNLOCK_SECRET is not set');
  return crypto.createHmac('sha256', secret).update(`${planId}:${sessionId}`).digest('hex');
}

// Fails closed: any missing or malformed input, or a missing secret, is simply "not valid".
function verifyToken(planId, sessionId, token) {
  if (!process.env.UNLOCK_SECRET) return false;
  if (!isPlanId(planId) || !isSessionId(sessionId) || typeof token !== 'string') return false;

  const expected = Buffer.from(signToken(planId, sessionId));
  const given    = Buffer.from(token);
  // timingSafeEqual throws on unequal lengths; the expected length is public, so checking it is safe
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

module.exports = { isPlanId, isSessionId, signToken, verifyToken };
