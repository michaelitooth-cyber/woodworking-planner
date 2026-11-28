// ── Premium unlock ──
// A one-off unlock for the plan on screen. There are no accounts and no database: the plan lives
// in this page's memory and the server returns a signed token once Stripe confirms the checkout.
// Name and email are typed into Stripe's own iframe — this page never sees them.
//
// Loaded after the main script in index.html and shares its globals (marked, gtag, escHtml,
// vrCutListData, renderVisualReference, generateAIPrompts).

const STRIPE_JS_URL = 'https://js.stripe.com/endive/stripe.js';

const premium = {
  planId:           null,  // new for every generated plan
  ready:            false, // true once the plan has finished, so there is something to unlock
  unlock:           null,  // { sessionId, token } once the server confirms
  pendingSessionId: null,  // checkout completed but not yet confirmed → "Retry unlock"
  verifying:        false,
  message:          '',
  tail:             '',    // plan markdown from the Materials heading onwards
  tailEl:           null,  // element that markdown is rendered into
};

const UNLOCK_LABEL = 'Unlock the full plan — $3.00 AUD';

function premiumReset(planId) {
  closeCheckout();
  Object.assign(premium, {
    planId, ready: false, unlock: null, pendingSessionId: null,
    verifying: false, message: '', tail: '', tailEl: null,
  });
  updatePremiumUI();
}

function premiumPlanReady() {
  premium.ready = true;
  updatePremiumUI();
}

function updatePremiumUI() {
  const { planId, ready, unlock, pendingSessionId, verifying, message } = premium;
  document.body.classList.toggle('plan-locked', Boolean(planId) && !unlock); // also drives @media print

  document.getElementById('unlock-box').hidden  = Boolean(unlock);
  document.getElementById('unlock-done').hidden = !unlock;

  document.querySelectorAll('[data-unlock]').forEach(btn => {
    btn.disabled = !ready;
    btn.title    = ready ? '' : 'Available once your plan is ready';
    btn.hidden   = Boolean(pendingSessionId); // already checked out — never offer to pay twice
  });
  document.querySelectorAll('[data-retry-unlock]').forEach(btn => {
    btn.hidden   = !pendingSessionId;
    btn.disabled = verifying;
  });
  document.querySelectorAll('.unlock-status').forEach(el => {
    el.textContent = message;
    el.hidden = !message;
  });

  // Padlocks on Print and the prompt buttons until unlocked
  ['btn-print', 'btn-3d-prompt', 'btn-vis-prompt'].forEach(id => {
    const btn = document.getElementById(id);
    btn.classList.toggle('locked', !unlock);
    btn.title = unlock ? '' : 'Unlock the full plan to use this';
    if (!unlock) {
      btn.disabled = true;
      btn.classList.remove('loading');
    }
  });
  if (unlock) {
    const print = document.getElementById('btn-print');
    print.disabled = false;
    print.classList.remove('loading');
  }
}

// ── Free vs premium rendering ──

// Split the plan (from the Materials heading on) into the premium Materials section and the free
// sections after it. Until a known following heading appears, everything is treated as premium.
function splitMaterials(tail) {
  const next = /\n##(?!#)[ \t]*(?:\d+\.[ \t]*)?(?:Step[- ]by[- ]Step|Build Plan|Instructions|A Few Tips|(?:Helpful |Final )?Tips)/i.exec(tail);
  if (!next) return { materials: tail, rest: '' };
  return { materials: tail.slice(0, next.index + 1), rest: tail.slice(next.index + 1) };
}

// Remove measurements but keep counts, gauges, grits and volumes ("24 × 8g × 50mm screws" → "24 × 8g screws").
function stripDimensions(text) {
  const n    = '\\d+(?:[.,]\\d+)?';
  const unit = '(?:mm|cm|millimetres?|centimetres?|lineal metres?|metres?|lm|m)';
  const notVolume = '(?![ \\t]*(?:ml|mL|L|litres?|g|kg)\\b)';
  const end       = '(?![0-9A-WYZa-wyz])'; // like \\b, but an "x" may follow, as in 900x300x19
  const stripped = String(text)
    // screw and bolt sizes: "8g × 50", "M8 x 75mm" → keep the gauge or thread only
    .replace(new RegExp(`\\b(\\d+[ \\t]?g(?:auge)?|M\\d+)\\s*[×xX]\\s*${n}(?:\\s*mm)?\\b`, 'g'), '$1')
    // "900 × 90 × 19 mm", "90x45"
    .replace(new RegExp(`\\b${n}(?:\\s*${unit})?(?:\\s*[×xX]\\s*${n}(?:\\s*${unit})?${end}${notVolume})+`, 'gi'), '')
    // single measurements and ranges: "50mm", "1.2 m", "25–30 mm", "2 lineal metres"
    .replace(new RegExp(`(?:[×xXØø⌀]\\s*)?\\b${n}(?:\\s*(?:-|–|to)\\s*${n})?[\\s-]*${unit}\\b(?![²³])`, 'gi'), '')
    // brackets left empty
    .replace(/\(\s*(?:(?:approx\.?|about|long|wide|thick|deep|high|diameter|dia\.?|each|total|x|×)[\s,;:–-]*)*\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:)])/g, '$1')
    .replace(/\(\s+/g, '(');
  // "plugs, 10mm diameter" → "plugs": drop the describing word once its number has gone
  const tidied = stripped === String(text)
    ? stripped
    : stripped.replace(/(?:[,;]?\s*\b(?:diameter|dia\.?|long|wide|thick|deep|high|about|approx\.?))+(?=\s*(?:[),;.]|$))/gi, '');
  return tidied.replace(/^[\s,;:–—×-]+|[\s,;:–—×-]+$/g, '').trim();
}

const HARDWARE_HEADING_RE = /hardware|consumable|fixing|fastener|fitting|finish|adhesive|abrasive|sundr|supplies|also need|extras|other (?:items|materials)/i;
const HARDWARE_ITEM_RE    = /\b(?:screws?|nails?|brads?|glue|sandpaper|grit|oil|varnish|stain|paint|sealer|polyurethane|wax|hinges?|handles?|knobs?|brackets?|bolts?|washers?|dowels?|filler|runners?|castors?|magnets?)\b/i;

function textEl(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function buildTable(headers, rows) {
  const table = document.createElement('table');
  const head  = table.createTHead().insertRow();
  headers.forEach(h => head.appendChild(textEl('th', h)));
  const body = table.createTBody();
  rows.forEach(cells => {
    const tr = body.insertRow();
    cells.forEach(c => { tr.insertCell().textContent = c; });
  });
  return table;
}

// Keep only the number, name and quantity columns of a table.
function simplifyTable(table) {
  const headers  = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
  const isNumber = h => /^(?:part\s*)?(?:#|no\.?|number)$/i.test(h);
  const isSize   = h => /dimension|length|width|thick|size|\bmm\b|note|spec/i.test(h);
  const isQty    = h => /qty|quantity|amount|how many|count/i.test(h);
  const find     = test => headers.findIndex(h => !isNumber(h) && !isSize(h) && !isQty(h) && test(h));

  const num = headers.findIndex(isNumber);
  const qty = headers.findIndex(h => isQty(h) && !isSize(h));
  let name  = find(h => /part|item|name|piece|component|hardware|consumable|material/i.test(h));
  if (name < 0) name = find(() => true);

  const keep = [num, name, qty].filter(i => i >= 0);
  if (!keep.length) return null;

  const rows = [...table.querySelectorAll('tbody tr')].map(tr =>
    keep.map(i => stripDimensions(tr.cells[i]?.textContent ?? '')));
  return rows.length ? buildTable(keep.map(i => stripDimensions(headers[i])), rows) : null;
}

// The free materials list: part names, quantities, hardware and consumables — no dimensions.
// Anything not recognised (notes, remarks) is left out, because it belongs to the full cut list.
function buildSimplifiedMaterials(html, cutListData) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;

  const out = [];
  let inHardware = false;
  let hasParts   = false;

  for (const node of tpl.content.children) {
    const tag  = node.tagName;
    const text = node.textContent.trim();
    const isHeading = /^H[1-6]$/.test(tag) ||
      (tag === 'P' && text.length < 60 && (node.firstElementChild?.tagName === 'STRONG' || text.endsWith(':')));

    if (isHeading) {
      inHardware = HARDWARE_HEADING_RE.test(text);
      const title = stripDimensions(text);
      if (title) out.push(textEl(tag === 'H2' && !out.length ? 'h2' : 'h3', title));
    } else if (tag === 'TABLE') {
      const table = simplifyTable(node);
      if (table) {
        out.push(table);
        if (!inHardware) hasParts = true;
      }
    } else if (tag === 'UL' || tag === 'OL') {
      const list = document.createElement('ul');
      node.querySelectorAll('li').forEach(li => {
        const own = li.cloneNode(true);
        own.querySelectorAll('ul, ol').forEach(nested => nested.remove());
        const raw  = own.textContent.trim();
        const item = (inHardware || HARDWARE_ITEM_RE.test(raw)) ? stripDimensions(raw) : '';
        if (item) list.appendChild(textEl('li', item));
      });
      if (list.children.length) out.push(list);
    }
  }

  // No part table in the plan text: use the structured cut list from the server instead
  if (!hasParts && cutListData?.length) {
    const rows = cutListData.map((p, i) => [
      String(p.number || i + 1), stripDimensions(p.partName ?? ''), String(p.quantity ?? 1),
    ]);
    out.splice(out[0]?.tagName === 'H2' ? 1 : 0, 0, buildTable(['#', 'Part', 'Qty'], rows));
  }

  // Drop sub-headings that ended up with nothing under them
  return out.filter((el, i) => el.tagName !== 'H3' || (out[i + 1] && !/^H[23]$/.test(out[i + 1].tagName)));
}

function makeUnlockBanner() {
  const banner = document.createElement('aside');
  banner.className = 'unlock-banner';
  banner.innerHTML = `
    <p class="unlock-banner-title"><span aria-hidden="true">&#128274;</span> Full dimensioned cut list and Visual Reference Sheet</p>
    <p>Unlock the full plan for every measurement and note, the Visual Reference Sheet, the 3D modelling and visualisation prompts, and Print / Save as PDF.</p>
    <button type="button" class="btn-unlock" data-unlock>${UNLOCK_LABEL}</button>
    <button type="button" class="btn-unlock" data-retry-unlock hidden>Retry unlock</button>
    <p class="unlock-status" role="status" hidden></p>
    <p class="unlock-helper">Have a special code? Enter it in the 'Add promotion code' box in the payment form</p>
    <p class="unlock-privacy">We collect your name and email only to confirm your unlock and provide support. We don't sell or share them. <a href="/privacy" target="_blank" rel="noopener">Privacy policy</a></p>`;
  return banner;
}

// Render the plan from the Materials heading onwards, holding back the premium part if locked.
// `complete` is true once the whole plan has arrived.
function renderPlanTail(el, tail, complete) {
  premium.tailEl = el;
  premium.tail   = tail;
  const toHtml = md => { try { return marked.parse(md); } catch { return escHtml(md); } };

  if (premium.unlock) {
    el.innerHTML = toHtml(tail);
    return;
  }

  const { materials, rest } = splitMaterials(tail);
  el.innerHTML = '';
  el.append(...buildSimplifiedMaterials(toHtml(materials), complete ? vrCutListData : null), makeUnlockBanner());
  el.insertAdjacentHTML('beforeend', toHtml(rest));
  updatePremiumUI();
}

// Reveal everything in place — no reload, the plan is only in memory.
function applyUnlock() {
  updatePremiumUI();
  if (premium.tailEl?.isConnected) {
    renderPlanTail(premium.tailEl, premium.tail, true);
    renderVisualReference(premium.tailEl);
  }
  generateAIPrompts();
}

// ── Checkout ──

let checkout      = null;              // the open checkout: { planId, sessionId, instance, failed }
let checkoutBuild = Promise.resolve(); // Stripe allows only one embedded instance at a time
let stripeJsLoad  = null;

function loadStripeJs() {
  stripeJsLoad ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src     = STRIPE_JS_URL;
    script.onload  = resolve;
    script.onerror = () => {
      script.remove();
      stripeJsLoad = null; // allow another attempt
      reject(new Error('Stripe.js failed to load'));
    };
    document.head.appendChild(script);
  });
  return stripeJsLoad;
}

async function fetchJson(url, body) {
  const resp = await fetch(url, body && {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

function storeUnlock(planId, value) {
  try { sessionStorage.setItem(`wws_unlock:${planId}`, JSON.stringify(value)); } catch { /* memory copy is enough */ }
}

function setCheckoutStatus(text) {
  const el = document.getElementById('checkout-loading');
  el.textContent = text;
  el.hidden = !text;
}

async function openCheckout() {
  if (!premium.ready || premium.unlock || premium.pendingSessionId || checkout) return;
  gtag('event', 'unlock_clicked');

  const current = checkout = { planId: premium.planId, sessionId: null, instance: null, failed: false };
  const stale   = () => checkout !== current;

  premium.message = '';
  updatePremiumUI();
  setCheckoutStatus('Loading the secure payment form…');
  document.getElementById('checkout-test-mode').hidden = true;
  document.getElementById('checkout-modal').style.display = 'flex';
  document.getElementById('checkout-close').focus();

  try {
    const [config] = await Promise.all([fetchJson('/api/config'), loadStripeJs()]);
    if (stale()) return;
    const key = config.stripePublishableKey;
    if (!key) throw new Error('Payments are not configured');
    document.getElementById('checkout-test-mode').hidden = !key.startsWith('pk_test_');

    const session = await fetchJson('/api/create-checkout-session', { planId: current.planId });
    if (stale()) return;
    current.sessionId = session.sessionId;

    const build = checkoutBuild.then(async () => {
      if (stale()) return;
      const instance = await Stripe(key).createEmbeddedCheckoutPage({
        fetchClientSecret: async () => session.clientSecret,
        onComplete: () => completeCheckout(current),
      });
      if (stale()) { instance.destroy(); return; }
      current.instance = instance;
      setCheckoutStatus('');
      instance.mount('#checkout-container');
      gtag('event', 'checkout_opened');
    });
    checkoutBuild = build.catch(() => {});
    await build;
  } catch (err) {
    console.error('[checkout]', err.message);
    if (stale()) return;
    current.failed = true;
    setCheckoutStatus("We couldn't open the payment form. Your plan is still locked — close this window and try again.");
  }
}

function closeCheckout() {
  if (!checkout) return;
  checkout.instance?.destroy();
  checkout = null;
  document.getElementById('checkout-modal').style.display = 'none';
  document.getElementById('checkout-container').innerHTML = '';
}

function cancelCheckout() {
  const current = checkout;
  if (!current) return;
  closeCheckout();
  premium.message = current.failed
    ? "We couldn't open the payment form. Your plan is still locked — please try again."
    : 'Checkout closed — your plan is still locked.';
  updatePremiumUI();
  // If the payment went through just as the window was closed, still honour it
  if (current.sessionId) verifyUnlock(current.sessionId, { quiet: true });
}

function completeCheckout(current) {
  if (current.planId !== premium.planId || premium.unlock) return;
  premium.pendingSessionId = current.sessionId;
  storeUnlock(current.planId, { sessionId: current.sessionId });
  if (checkout === current) closeCheckout();
  verifyUnlock(current.sessionId);
}

// `quiet` is the background check after a cancel: it only acts if the session turns out complete.
async function verifyUnlock(sessionId, { quiet = false } = {}) {
  const planId = premium.planId;
  if (!sessionId || !planId || premium.unlock || (!quiet && premium.verifying)) return;

  if (!quiet) {
    premium.verifying = true;
    premium.message = 'Confirming your unlock…';
    updatePremiumUI();
  }

  let data = null;
  try {
    data = await fetchJson('/api/verify-payment', { sessionId, planId });
  } catch (err) {
    console.warn('[unlock] verification failed:', err.message);
  }
  if (premium.planId !== planId || premium.unlock) return; // plan replaced, or already unlocked
  if (!quiet) premium.verifying = false;

  if (!data?.unlocked) {
    if (!quiet) {
      premium.message = "Checkout finished, but we couldn't confirm your unlock yet. Keep this page open and press Retry unlock.";
    }
    updatePremiumUI();
    return;
  }

  premium.unlock = { sessionId, token: data.token };
  premium.pendingSessionId = null;
  premium.message = '';
  storeUnlock(planId, premium.unlock);
  closeCheckout();
  trackUnlock(sessionId, data.amountTotal);
  applyUnlock();
}

// Never send codes, names or emails to analytics.
function trackUnlock(sessionId, amountTotal) {
  if (amountTotal > 0) {
    gtag('event', 'purchase', { transaction_id: sessionId, value: amountTotal / 100, currency: 'AUD' });
  } else if (amountTotal === 0) {
    gtag('event', 'free_unlock');
  }
}

document.addEventListener('click', e => {
  if (e.target.closest('[data-unlock]')) openCheckout();
  else if (e.target.closest('[data-retry-unlock]')) verifyUnlock(premium.pendingSessionId);
});
// No close-on-backdrop-click: a stray click shouldn't throw away a half-filled payment form
document.getElementById('checkout-close').addEventListener('click', cancelCheckout);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') cancelCheckout();
});
