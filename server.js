// CE & Tee — site server. No dependencies: run with `node server.js`.
//
// - Serves the pages in /public (clean URLs: /trips -> trips.html).
// - Stores trips, accounts and reservations as JSON files in DATA_DIR (default ./data).
// - Accounts: sign up, verify email, sign in, reset password.
//   A verified account whose email ends in @ADMIN_DOMAIN can use /admin.
// - Deposits go through Stripe Checkout once STRIPE_SECRET_KEY is set.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');

// ---- config (.env, then real environment variables win) -----------------
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = (k, d = '') => process.env[k] || d;
const PORT = Number(env('PORT')) || 4173;
const DATA = path.resolve(ROOT, env('DATA_DIR', 'data'));
const ADMIN_DOMAIN = env('ADMIN_DOMAIN', 'ce-tee.com').toLowerCase().replace(/^@/, '');
const SESSION_SECRET = env('SESSION_SECRET');
const RESEND_API_KEY = env('RESEND_API_KEY');
const MAIL_FROM = env('MAIL_FROM', 'CE & Tee <support@' + ADMIN_DOMAIN + '>');
const STRIPE_SECRET_KEY = env('STRIPE_SECRET_KEY');
const STRIPE_WEBHOOK_SECRET = env('STRIPE_WEBHOOK_SECRET');
// Stripe Tax: off until registrations and the origin address are set up in the Stripe dashboard.
const STRIPE_TAX = /^(1|on|true|yes)$/i.test(env('STRIPE_TAX'));
const STRIPE_TAX_CODE = env('STRIPE_TAX_CODE');   // e.g. a txcd_ code from Stripe's tax code list; empty = account default
const SITE_URL = env('SITE_URL').replace(/\/$/, '');
const GOOGLE_CLIENT_ID = env('GOOGLE_CLIENT_ID');
const GOOGLE_CLIENT_SECRET = env('GOOGLE_CLIENT_SECRET');
const SESSION_DAYS = 30;
// Deposit per spot, in dollars. A trip can set its own; one left at 0 uses this.
const DEFAULT_DEPOSIT = Number(env('DEFAULT_DEPOSIT')) || 1000;
// After a deposit, the rest is due this many days before the trip starts (a trip can set its own date instead).
const BALANCE_DUE_DAYS = Number(env('BALANCE_DUE_DAYS')) || 45;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  console.error('SESSION_SECRET is missing or too short. Set a long random value in .env or the environment.');
  process.exit(1);
}

// ---- storage ---------------------------------------------------------------
fs.mkdirSync(DATA, { recursive: true });
const FILES = {
  trips: path.join(DATA, 'trips.json'),
  users: path.join(DATA, 'users.json'),
  reservations: path.join(DATA, 'reservations.json'),
  tokens: path.join(DATA, 'tokens.json'),
  holds: path.join(DATA, 'holds.json'),   // spots held while someone is on the Stripe checkout page
  feedback: path.join(DATA, 'feedback.json'),   // post-trip star ratings and comments
  analytics: path.join(DATA, 'analytics.json'), // page views / unique visitors per day (no cookies, no IPs stored)
  activity: path.join(DATA, 'activity.json'),   // what happened on the site, newest first (for the admin desk)
  waitlist: path.join(DATA, 'waitlist.json'),   // "tell me about the next trip" sign-ups: { email, profession, tripId, at }
  applications: path.join(DATA, 'applications.json'),   // "teach with us" instructor applications from /instructors
};
// photos and logos uploaded from the admin desk live beside the data (on Render, the persistent disk),
// so a redeploy of the code never wipes them. Served at /uploads/<file>.
const UPLOADS = path.join(DATA, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const IMG_PATH = String.raw`\/img\/(?:logos\/)?[\w.-]+|\/uploads\/[\w.-]+|https:\/\/[^\s"'<>]+`;
const imageType = (b) => (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG' ? 'png'
  : b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'jpg'
  : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : '');
// first run on a fresh disk: start from the sample trips that ship with the code
if (!fs.existsSync(FILES.trips) && fs.existsSync(path.join(ROOT, 'data', 'trips.sample.json'))) {
  fs.copyFileSync(path.join(ROOT, 'data', 'trips.sample.json'), FILES.trips);
}
const read = (name) => { try { return JSON.parse(fs.readFileSync(FILES[name], 'utf8')); } catch { return []; } };
const write = (name, value) => {
  const tmp = FILES[name] + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, FILES[name]);
};

// ---- site analytics and activity log (for the admin desk) ---------------------------
// Visits: page views and unique visitors per day. No cookies and no IP addresses are stored: a visitor is a
// hash of IP + browser with a random salt that lives only in memory and changes every day, so it can't be
// reversed or linked across days. Bots and link-preview fetches aren't counted.
const analytics = (() => { const v = read('analytics'); return v && !Array.isArray(v) && v.days ? v : { days: {} }; })();
const activity = (() => { const v = read('activity'); return Array.isArray(v) ? v : []; })();
let statsDirty = false, activityDirty = false, saltDay = '', salt = '', seenToday = new Set();
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|curl|wget|python|node-fetch|headless|monitor|uptime|render/i;
function trackView(req, pathname) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || BOT.test(ua) || /prefetch|prerender/i.test(String(req.headers['sec-purpose'] || req.headers.purpose || ''))) return;
  if (/^\/(admin|dev)(\/|$)/.test(pathname)) return;
  const today = new Date().toISOString().slice(0, 10);
  if (saltDay !== today) { saltDay = today; salt = crypto.randomBytes(16).toString('hex'); seenToday = new Set(); }
  const d = analytics.days[today] || (analytics.days[today] = { views: 0, visitors: 0, paths: {}, referrers: {} });
  d.views++;
  const who = crypto.createHash('sha256').update(salt + clientIp(req) + ua).digest('hex').slice(0, 24);
  if (!seenToday.has(who)) { seenToday.add(who); d.visitors++; }
  const p = pathname.slice(0, 80);
  if (Object.keys(d.paths).length < 300 || d.paths[p]) d.paths[p] = (d.paths[p] || 0) + 1;
  try {
    const ref = new URL(String(req.headers.referer || '')).hostname.replace(/^www\./, '');
    if (ref && ref !== String(req.headers.host || '').split(':')[0].replace(/^www\./, '') && (Object.keys(d.referrers).length < 100 || d.referrers[ref])) d.referrers[ref] = (d.referrers[ref] || 0) + 1;
  } catch { /* no or bad referer */ }
  statsDirty = true;
}
// Activity: one line per thing that happened (sign-ups, sign-ins, checkouts, payments, refunds, feedback, admin edits)
function logEvent(type, fields = {}) {
  const e = { at: new Date().toISOString(), type };
  for (const k of ['name', 'email', 'tripId', 'tripName', 'amount', 'detail']) if (fields[k] !== undefined && fields[k] !== '') e[k] = fields[k];
  activity.unshift(e);
  if (activity.length > 5000) activity.length = 5000;
  activityDirty = true;
}
function flushStats() {
  if (statsDirty) {
    const cutoff = new Date(Date.now() - 800 * 864e5).toISOString().slice(0, 10);
    for (const k of Object.keys(analytics.days)) if (k < cutoff) delete analytics.days[k];
    write('analytics', analytics); statsDirty = false;
  }
  if (activityDirty) { write('activity', activity); activityDirty = false; }
}
setInterval(flushStats, 30_000).unref();
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { flushStats(); } finally { process.exit(0); } });

// ---- trips -----------------------------------------------------------------
const TRIP_FIELDS = {
  name: 'string', club: 'string', location: 'string', startDate: 'string', endDate: 'string', image: 'string',
  tagline: 'string', blurb: 'string', itinerary: 'string', travel: 'string', architect: 'string', style: 'string', golf: 'string', lodging: 'string',
  courseCode: 'string', courseTitle: 'string', courseFormat: 'string', courseSummary: 'string', courseTopics: 'string',
  instructor: 'string', status: 'string', industry: 'string', logo: 'string', balanceDueDate: 'string',
  visibility: 'string',   // 'public' (listed on the site) or 'private' (invite-only: only reachable with its invite link)
  // CE accreditation and terms: provider name, the provider's exact required statement, objectives (one per line),
  // cancellation/refund terms in plain words, and what the price leaves out
  provider: 'string', approval: 'string', objectives: 'string', cancellation: 'string', notIncluded: 'string',
  par: 'number', yards: 'number', credits: 'number', rounds: 'number', ceTuition: 'number',   // ceTuition: optional $ of the price that is CE tuition
  price: 'number', deposit: 'number', capacity: 'number', booked: 'number',
};
const STATUSES = ['published', 'draft', 'soldout', 'archived'];
function cleanTrip(input, base = {}) {
  const trip = { ...base };
  for (const [key, type] of Object.entries(TRIP_FIELDS)) {
    if (input[key] === undefined) continue;
    if (type === 'number') { const n = Number(input[key]); trip[key] = Number.isFinite(n) && n >= 0 ? n : 0; }
    else trip[key] = String(input[key]).slice(0, 3000).trim();
  }
  if (!STATUSES.includes(trip.status)) trip.status = 'draft';
  // which profession the trip is for (an id from public/industries.json); older trips are dentistry
  trip.industry = /^[a-z0-9-]{1,40}$/.test(trip.industry || '') ? trip.industry : 'dentistry';
  if (!trip.name) throw new Error('A trip needs an event name.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trip.startDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(trip.endDate || '')) throw new Error('A trip needs a start and end date.');
  if (trip.endDate < trip.startDate) throw new Error('The last day is before the first day.');
  if (trip.balanceDueDate && !/^\d{4}-\d{2}-\d{2}$/.test(trip.balanceDueDate)) throw new Error('The balance due date must be a date.');
  if (trip.balanceDueDate > trip.startDate) throw new Error('The balance due date is after the trip starts.');
  if (trip.image && !new RegExp(`^(${IMG_PATH})$`).test(trip.image)) throw new Error('The photo must be from the library, an upload or an https:// link.');
  if (trip.logo && !new RegExp(`^(${IMG_PATH})$`).test(trip.logo)) throw new Error('The club logo must be from the logo list, an upload or an https:// link.');
  if (trip.ceTuition > 0 && trip.price > 0 && trip.ceTuition > trip.price) throw new Error('The CE tuition is more than the price.');
  if (trip.notIncluded) trip.notIncluded = trip.notIncluded.slice(0, 300);
  trip.visibility = trip.visibility === 'private' ? 'private' : 'public';
  // invite-only trips get a secret key for their link; it is kept when the trip is edited (it isn't an input field)
  if (trip.visibility === 'private' && !trip.inviteKey) trip.inviteKey = crypto.randomBytes(12).toString('hex');
  return trip;
}
const visible = (t) => t.status === 'published' || t.status === 'soldout';
// who can see a trip: public ones when visible; invite-only ones only with the matching invite key
const canSee = (t, key) => visible(t) && (t.visibility !== 'private' || (!!key && !!t.inviteKey && safeEqual(key, t.inviteKey)));
// A hold reserves spots for the life of a Stripe Checkout session so two people can't pay for the last spot.
const activeHolds = () => read('holds').filter((h) => h.exp > Date.now());
const heldSpots = (tripId, holds) => holds.filter((h) => h.tripId === tripId).reduce((n, h) => n + h.spots, 0);
function releaseHolds(match) {
  const holds = read('holds');
  const keep = holds.filter((h) => h.exp > Date.now() && !match(h));
  if (keep.length !== holds.length) write('holds', keep);
}
// What a spot costs: price is the whole amount per person; the deposit never exceeds it.
// A trip with no price set is deposit-only (total = deposit).
function tripMoney(t) {
  const price = t.price > 0 ? t.price : 0;
  const base = t.deposit > 0 ? t.deposit : DEFAULT_DEPOSIT;
  const deposit = price ? Math.min(base, price) : base;
  return { price: price || deposit, deposit, payInFull: price > deposit };
}
// The balance due date: the trip's own, or BALANCE_DUE_DAYS before it starts. '' once it has passed
// (someone booking inside that window is shown "due before the trip" and invoiced with a short due date).
function balanceDue(t) {
  const d = t.balanceDueDate || (t.startDate ? new Date(Date.parse(t.startDate + 'T00:00:00Z') - BALANCE_DUE_DAYS * 864e5).toISOString().slice(0, 10) : '');
  return d && d >= new Date().toISOString().slice(0, 10) ? d : '';
}
const publicTrip = ({ inviteKey, ...t }, holds = activeHolds()) => {   // never send the invite key out
  const spotsLeft = Math.max(0, (t.capacity || 0) - (t.booked || 0) - heldSpots(t.id, holds));
  // no course photo yet: a drawn par 4 in the brand colours stands in, so no card shows a blank or the site logo
  return { ...t, image: t.image || '/img/course-default.svg', ...ceTerms(t), ...tripMoney(t), balanceDueDate: balanceDue(t), spotsLeft, status: t.status === 'soldout' || spotsLeft === 0 ? 'soldout' : 'published' };
};
// accreditation and terms, always present (empty when a trip doesn't have them yet; never made up)
function ceTerms(t) {
  return { provider: t.provider || '', approval: t.approval || '', objectives: t.objectives || '', cancellation: t.cancellation || '',
    ceTuition: t.ceTuition > 0 ? t.ceTuition : 0, notIncluded: t.notIncluded || '' };
}
// "Mar 25–28, 2027", "Mar 30–Apr 2, 2027", "Dec 30, 2026–Jan 2, 2027"
function dateRange(a, b) {
  if (!a) return '';
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = (b || a).split('-').map(Number);
  if (y1 !== y2) return `${M[m1 - 1]} ${d1}, ${y1}–${M[m2 - 1]} ${d2}, ${y2}`;
  if (m1 !== m2) return `${M[m1 - 1]} ${d1}–${M[m2 - 1]} ${d2}, ${y1}`;
  return d1 === d2 ? `${M[m1 - 1]} ${d1}, ${y1}` : `${M[m1 - 1]} ${d1}–${d2}, ${y1}`;
}
const dollars = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const tripLink = (base, id) => `${base}/trips#trip-${encodeURIComponent(id)}`;
// the email's "Add to calendar" button opens /calendar, which lists Google, Apple, Outlook and a .ics file;
// invite-only trips carry their invite key so the page (and the .ics file) can find them
const calendarLink = (base, t) => `${base}/calendar?trip=${encodeURIComponent(t.id)}${t.visibility === 'private' && t.inviteKey ? `&invite=${encodeURIComponent(t.inviteKey)}` : ''}`;

// ---- calendar file (.ics) for a trip: one all-day event, DTEND is the day after the last day ----
function tripIcs(t, base) {
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const ymd = (s) => s.replace(/-/g, '');
  const after = new Date(Date.parse(t.endDate + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const desc = [t.courseTitle ? `CE course: ${t.courseTitle}${t.credits ? ` (${t.credits} CE hours)` : ''}` : '', `Trip details: ${tripLink(base, t.id)}`].filter(Boolean).join('\n');
  // lines longer than 75 octets are folded: CRLF then a space (counted in octets, so UTF-8 like "—" isn't split)
  const fold = (line) => {
    const out = []; let cur = '', n = 0;
    for (const ch of line) {
      const b = Buffer.byteLength(ch);
      if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0; }
      cur += ch; n += b;
    }
    out.push(cur);
    return out.join('\r\n ');
  };
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CE & Tee//Trips//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${t.id}@ce-tee.com`, `DTSTAMP:${stamp}`,
    `DTSTART;VALUE=DATE:${ymd(t.startDate)}`, `DTEND;VALUE=DATE:${ymd(after)}`,
    `SUMMARY:${esc(`${t.club || t.name} — CE & Tee`)}`,
    ...(t.location ? [`LOCATION:${esc(t.location)}`] : []),
    `DESCRIPTION:${esc(desc)}`, `URL:${tripLink(base, t.id)}`,
    'TRANSP:TRANSPARENT',
    'END:VEVENT', 'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n';
}

// ---- structured data (schema.org JSON-LD) injected into / and /trips ----
const ldScript = (data) => `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')}</script>`;
const absUrl = (base, u) => (!u ? '' : /^https?:\/\//.test(u) ? u : base + (u.startsWith('/') ? u : '/' + u));
function organizationLd(base) {
  return { '@context': 'https://schema.org', '@type': 'Organization', name: 'CE & Tee', url: base, logo: `${base}/img/og.png`, email: 'support@ce-tee.com' };
}
function eventsLd(base) {
  const today = new Date().toISOString().slice(0, 10), holds = activeHolds();
  return read('trips').filter((t) => canSee(t) && t.endDate >= today).sort((a, b) => a.startDate.localeCompare(b.startDate)).map((raw) => {
    const t = publicTrip(raw, holds);
    return {
      '@context': 'https://schema.org', '@type': 'Event',
      name: `${t.club ? t.club + ' CE golf trip' : t.name}${t.courseTitle ? ': ' + t.courseTitle : ''}`,
      startDate: t.startDate, endDate: t.endDate,
      eventStatus: 'https://schema.org/EventScheduled', eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
      location: { '@type': 'Place', name: t.club || t.name, address: t.location || '' },
      ...(t.image ? { image: [absUrl(base, t.image)] } : {}),
      description: t.blurb || t.courseSummary || '',
      organizer: { '@type': 'Organization', name: 'CE & Tee', url: base },
      ...(t.instructor ? { performer: { '@type': 'Person', name: t.instructor } } : {}),
      offers: { '@type': 'Offer', price: t.price, priceCurrency: 'USD',
        availability: t.status === 'soldout' ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
        url: tripLink(base, t.id), validFrom: t.createdAt || t.updatedAt || new Date().toISOString() },
    };
  });
}

// ---- accounts --------------------------------------------------------------
const normEmail = (e) => String(e || '').trim().toLowerCase();
const validEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) && e.length <= 200;
const isAdmin = (u) => !!u && u.verified && u.email.endsWith('@' + ADMIN_DOMAIN);
const publicUser = (u) => u && ({ id: u.id, name: u.name, email: u.email, practice: u.practice || '', phone: u.phone || '', verified: !!u.verified, admin: isAdmin(u), google: !!u.googleId, hasPassword: !!u.hash, createdAt: u.createdAt });

const scrypt = (password, salt) => new Promise((res, rej) => crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => (e ? rej(e) : res(k.toString('hex')))));
async function hashPassword(password) { const salt = crypto.randomBytes(16).toString('hex'); return { salt, hash: await scrypt(password, salt) }; }
async function checkPassword(user, password) { if (!user.hash) return false; const hash = await scrypt(password, user.salt); return safeEqual(hash, user.hash); }
const passwordProblem = (p) => (typeof p !== 'string' || p.length < 10 ? 'Use a password of at least 10 characters.' : p.length > 200 ? 'That password is too long.' : '');

// sessions: signed cookie "userId.version.expiry.signature"; bumping a user's version signs them out everywhere
const sign = (v) => crypto.createHmac('sha256', SESSION_SECRET).update(v).digest('hex');
const makeSession = (u) => { const body = `${u.id}.${u.sessionVersion || 0}.${Date.now() + SESSION_DAYS * 864e5}`; return `${body}.${sign(body)}`; };
function currentUser(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)ce_session=([^;]+)/);
  if (!m) return null;
  const parts = m[1].split('.');
  if (parts.length !== 4) return null;
  const [id, ver, exp, sig] = parts;
  if (!safeEqual(sig, sign(`${id}.${ver}.${exp}`)) || Number(exp) < Date.now()) return null;
  const u = read('users').find((x) => x.id === id);
  return u && String(u.sessionVersion || 0) === ver ? u : null;
}
const secureCookie = (req) => (req.headers['x-forwarded-proto'] === 'https' || SITE_URL.startsWith('https://') ? '; Secure' : '');
const sessionCookie = (req, u) => `ce_session=${makeSession(u)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secureCookie(req)}`;
const clearCookie = (req) => `ce_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureCookie(req)}`;

// one-time email tokens (verification, password reset); only a hash is stored
function issueToken(userId, type, hours) {
  const raw = crypto.randomBytes(32).toString('hex');
  const tokens = read('tokens').filter((t) => t.exp > Date.now() && !(t.userId === userId && t.type === type));
  tokens.push({ hash: crypto.createHash('sha256').update(raw).digest('hex'), userId, type, exp: Date.now() + hours * 36e5 });
  write('tokens', tokens);
  return raw;
}
function useToken(raw, type) {
  const hash = crypto.createHash('sha256').update(String(raw || '')).digest('hex');
  const tokens = read('tokens');
  const t = tokens.find((x) => x.hash === hash && x.type === type && x.exp > Date.now());
  if (!t) return null;
  write('tokens', tokens.filter((x) => x !== t));
  return t.userId;
}

// Local development without an email service: emails are kept in a small in-memory outbox you can read at
// /dev/outbox. Only when RESEND_API_KEY and SITE_URL are both unset (never on the live site) and only to
// requests from this computer, so nobody can read someone else's confirmation link.
const DEV_MAIL = !RESEND_API_KEY && !SITE_URL;
const outbox = [];
const isLocal = (req) => !req.headers['x-forwarded-for'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
// ---- branded email --------------------------------------------------------------
// Email clients ignore most modern CSS, so this is table layout with inline styles and hex colors
// (Navy #162540, Cloud Gray #A1B6BF and tints, Sky #A1B6BF for the button only). Images must be
// absolute URLs on the public site.
const EMAIL_ASSETS = SITE_URL || 'https://ce-tee.com';
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function brandedEmail({ preheader, heading, greeting, paras = [], button, stars, note }) {
  const starText = stars ? [1, 2, 3, 4, 5].map((n) => `${n} star${n > 1 ? 's' : ''}: ${stars(n)}`).join('\n') : '';
  const text = [greeting, '', ...paras.flatMap((p) => [p, '']), starText, button ? `${button.label}: ${button.url}` : '', '', note || '', '', '— CE & Tee', EMAIL_ASSETS.replace(/^https?:\/\//, '')].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  // five tappable stars, each a link that opens the feedback page with that rating picked (44px+ targets).
  // Email apps drop SVG and flexbox, so each star is a fixed 46px table cell centred with align/valign, holding a
  // block link whose line-height equals the cell height; one font (Arial) keeps the glyph's baseline the same everywhere.
  const starRow = stars ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 8px;"><tr>${[1, 2, 3, 4, 5].map((n) => `<td style="padding:0 6px 0 0;">
<table role="presentation" cellpadding="0" cellspacing="0" width="48" style="width:48px;border-collapse:separate;"><tr><td width="46" height="46" align="center" valign="middle" bgcolor="#edf4f6" style="width:46px;height:46px;padding:0;text-align:center;vertical-align:middle;border:1px solid #A1B6BF;border-radius:8px;background:#edf4f6;">
<a href="${escHtml(stars(n))}" title="${n} out of 5" style="display:block;width:46px;height:46px;line-height:46px;mso-line-height-rule:exactly;text-align:center;font-family:Arial,Helvetica,sans-serif;font-size:28px;color:#A1B6BF;text-decoration:none;">&#9733;</a>
</td></tr></table>
<div style="${"font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;"}font-size:13px;line-height:1.6;color:#425c6b;text-align:center;">${n}</div></td>`).join('')}</tr></table>
<p style="margin:0 0 16px;font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:14px;color:#425c6b;">1 = poor, 5 = excellent. Tap a star; you can add a comment on the next page.</p>` : '';
  // IBM Plex Sans where the email app loads web fonts (Apple Mail, iOS), clean system sans elsewhere (Gmail, Outlook).
  // The logo + wordmark is one image (public/img/email-header.png) so it looks the same everywhere.
  const font = "font-family:'IBM Plex Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;";
  const head = "font-family:'Big Shoulders Display','Arial Narrow',Arial,sans-serif;";   // only for the header's alt text
  const p = (s) => `<p style="margin:0 0 16px;${font}font-size:16px;line-height:1.55;color:#162540;">${escHtml(s)}</p>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;600;700&amp;display=swap" rel="stylesheet"><title>${escHtml(heading)}</title></head>
<body style="margin:0;padding:0;background:#edf4f6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escHtml(preheader || '')}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#edf4f6;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
<tr><td style="padding:0 4px 18px;"><a href="${EMAIL_ASSETS}" style="text-decoration:none;">
<img src="${EMAIL_ASSETS}/img/email-header.png" width="150" height="48" alt="CE &amp; Tee" style="display:block;border:0;width:150px;height:48px;${head}font-size:24px;font-weight:800;color:#162540;"></a></td></tr>
<tr><td style="background:#ffffff;border:1px solid #c5d6dd;border-radius:8px;padding:32px 28px;">
<h1 style="margin:0 0 16px;${font}font-size:26px;line-height:1.2;font-weight:700;letter-spacing:-.01em;color:#162540;">${escHtml(heading)}</h1>
${greeting ? p(greeting) : ''}${paras.map(p).join('')}${starRow}
${button ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px;"><tr><td style="background:#A1B6BF;border-radius:8px;">
<a href="${escHtml(button.url)}" style="display:inline-block;padding:14px 24px;${font}font-size:16px;font-weight:700;color:#162540;text-decoration:none;border-radius:8px;">${escHtml(button.label)}</a></td></tr></table>
<p style="margin:0 0 16px;${font}font-size:14px;line-height:1.5;color:#425c6b;">Button not working? Paste this into your browser:<br><a href="${escHtml(button.url)}" style="color:#164040;word-break:break-all;">${escHtml(button.url)}</a></p>` : ''}
${note ? `<p style="margin:0;${font}font-size:14px;line-height:1.5;color:#425c6b;">${escHtml(note)}</p>` : ''}
</td></tr>
<tr><td style="padding:18px 4px 0;${font}font-size:13px;line-height:1.5;color:#425c6b;">CE &amp; Tee · Golf by day. CE by night.<br><a href="${EMAIL_ASSETS}" style="color:#425c6b;">${escHtml(EMAIL_ASSETS.replace(/^https?:\/\//, ''))}</a></td></tr>
</table></td></tr></table></body></html>`;
  return { text, html };
}

async function sendMail(to, subject, content) {
  const { text, html } = typeof content === 'string' ? { text: content } : content;
  if (!RESEND_API_KEY) {
    console.log(`\n--- email (not sent: RESEND_API_KEY is not set) ---\nTo: ${to}\nSubject: ${subject}\n\n${text}\n---------------------------------------------------\n`);
    if (DEV_MAIL) { outbox.unshift({ to, subject, text, at: new Date().toISOString() }); outbox.length = Math.min(outbox.length, 25); }
    return;
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: MAIL_FROM, to: [to], subject, text, ...(html ? { html } : {}) }),
  });
  if (!r.ok) console.error('Email failed:', r.status, await r.text().catch(() => ''));
}
const verifyEmail = (u, url) => brandedEmail({
  preheader: 'One click to finish setting up your account.',
  heading: 'Confirm your email', greeting: `Hi ${u.name.split(' ')[0]},`,
  paras: ['Confirm your email to finish setting up your CE & Tee account. You’ll need this before reserving a trip.'],
  button: { label: 'Confirm email', url },
  note: 'This link works for 48 hours. If you didn’t sign up, you can ignore this email.',
});
const resetEmail = (u, url) => brandedEmail({
  preheader: 'Choose a new password for your account.',
  heading: 'Reset your password', greeting: `Hi ${u.name.split(' ')[0]},`,
  paras: ['Use the button below to choose a new password.'],
  button: { label: 'Choose a new password', url },
  note: 'This link works for one hour. If you didn’t ask for this, you can ignore this email; your password won’t change.',
});
// ---- booking confirmation: one email per reservation, on its first successful payment ----
const TAX_LINE = 'CE tuition may be deductible for some self-employed professionals; consult your tax advisor.';
const confirmEmail = (r, t, trips) => {
  const base = siteBase(), l = ledger(r, trips), first = paymentsOf(r)[0] || {};
  const spots = `${r.spots} spot${r.spots > 1 ? 's' : ''}`;
  const where = [t.club, t.location].filter(Boolean).join(', ');
  const paid = first.amount || 0;
  const paras = [
    `Your ${spots} on the ${t.name || r.tripName}${where ? ` at ${where}` : ''}, ${dateRange(t.startDate, t.endDate)}, ${r.spots > 1 ? 'are' : 'is'} reserved.`,
    `Paid today: ${dollars(paid)}${first.kind === 'full' ? ' (paid in full)' : first.kind === 'deposit' ? ' (deposit)' : ''}.${r.demo ? ' This was a preview booking: no card was charged.' : ''}`,
    l.balance > 0 ? `Balance: ${dollars(l.balance)}${l.balanceDueDate ? `, due ${dateRange(l.balanceDueDate)}` : ', due before the trip'}.${STRIPE_SECRET_KEY && !r.demo ? ' Stripe will email you an invoice for it.' : ''} You can also pay it from My trips: ${base}/account` : 'Nothing more is due.',
    ...(t.cancellation ? [`Cancellation: ${t.cancellation}`] : []),
    ...(t.ceTuition > 0 ? [`CE tuition: ${dollars(t.ceTuition)} of the price${r.spots > 1 ? ' per person' : ''}.`] : []),
    TAX_LINE,
  ];
  return brandedEmail({
    preheader: `${dateRange(t.startDate, t.endDate)}${t.club ? ' at ' + t.club : ''}. Add it to your calendar.`,
    heading: 'You’re booked', greeting: `Hi ${String(r.name || '').split(' ')[0] || 'there'},`,
    paras, button: { label: 'Add to calendar', url: calendarLink(base, { ...t, id: t.id || r.tripId }) },
    note: `Trip details: ${tripLink(base, t.id || r.tripId)}. Questions? Write to support@ce-tee.com.`,
  });
};
async function sendConfirmation(reservationId) {
  const reservations = read('reservations'), r = reservations.find((x) => x.id === reservationId);
  if (!r || !r.email || r.confirmationSentAt) return false;   // once per reservation, even if the webhook repeats
  r.confirmationSentAt = new Date().toISOString();
  write('reservations', reservations);
  const trips = read('trips'), t = trips.find((x) => x.id === r.tripId) || { id: r.tripId, name: r.tripName };
  await sendMail(r.email, `You’re booked: ${t.name || r.tripName}`, confirmEmail(r, t, trips));
  return true;
}

// ---- post-trip feedback (CSAT) ---------------------------------------------------
// The day after a trip ends, each guest gets one email with five star links. A link carries a signed token for
// that reservation, so no sign-in is needed and nobody can rate someone else's trip.
const surveyToken = (reservationId) => `${reservationId}.${sign('survey:' + reservationId).slice(0, 32)}`;
function readSurveyToken(t) {
  const [id, sig] = String(t || '').split('.');
  return id && sig && safeEqual(sig, sign('survey:' + id).slice(0, 32)) ? id : '';
}
const siteBase = () => SITE_URL || `http://localhost:${PORT}`;
const surveyEmail = (r, t) => {
  const link = (n) => `${siteBase()}/feedback?t=${surveyToken(r.id)}${n ? '&r=' + n : ''}`;
  return brandedEmail({
    preheader: 'Two seconds: tap a star.',
    heading: `How was the ${t.name}?`, greeting: `Hi ${String(r.name || '').split(' ')[0] || 'there'},`,
    paras: [`Thanks for joining us${t.club ? ' at ' + t.club : ''}. How would you rate the trip overall?`],
    stars: link,
    note: 'Your answer goes straight to the CE & Tee team and helps us plan the next trip.',
  });
};
// Send the feedback email to everyone on a trip who hasn't had it (or everyone, with resend). One per email address.
async function sendSurveys(tripId, { resend = false } = {}) {
  const trips = read('trips'), t = trips.find((x) => x.id === tripId);
  if (!t) throw new Error('Trip not found.');
  const reservations = read('reservations');
  const guests = reservations.filter((r) => r.tripId === tripId && r.status !== 'refunded' && r.email && (resend || !r.surveySentAt));
  const seen = new Set(); let sent = 0;
  for (const r of guests) {
    if (seen.has(r.email)) continue;
    seen.add(r.email);
    await sendMail(r.email, `How was the ${t.name}? (one tap)`, surveyEmail(r, t));
    sent++;
  }
  const now = new Date().toISOString();
  for (const r of reservations) if (r.tripId === tripId && seen.has(r.email)) r.surveySentAt = now;
  write('reservations', reservations);
  if (sent) { const all = read('trips'), tt = all.find((x) => x.id === tripId); tt.surveySentAt = now; write('trips', all); logEvent('survey_sent', { tripId, tripName: t.name, amount: sent, detail: `${sent} guest${sent > 1 ? 's' : ''}` }); }
  return sent;
}
// Hourly: send the morning after a trip's last day (from 15:00 UTC, about 9–10am US Central), for trips that ended
// within the last week, so the first run on a new server never emails guests from old trips.
async function surveyTick() {
  const now = new Date(), today = now.toISOString().slice(0, 10);
  for (const t of read('trips')) {
    if (!t.endDate || t.endDate >= today) continue;
    const daysSince = Math.round((Date.parse(today) - Date.parse(t.endDate)) / 864e5);
    if (daysSince > 7 || (daysSince === 1 && now.getUTCHours() < 15)) continue;
    if (read('reservations').some((r) => r.tripId === t.id && r.status !== 'refunded' && !r.surveySentAt)) {
      try { const n = await sendSurveys(t.id); if (n) console.log(`Feedback email sent to ${n} guest(s) of ${t.name}`); }
      catch (e) { console.error('Feedback email failed:', e.message); }
    }
  }
  // keep balance invoices' due dates in step with the rule and each trip's dates
  if (STRIPE_SECRET_KEY) for (const r of read('reservations')) {
    if (r.balanceInvoice && r.status !== 'refunded') await ensureBalanceInvoice(r.id).catch((e) => console.error('Invoice check failed:', e.message));
  }
}

const sendVerify = (req, u) => sendMail(u.email, 'Confirm your CE & Tee account', verifyEmail(u, `${baseUrl(req)}/account?verify=${issueToken(u.id, 'verify', 48)}`));

// ---- helpers ---------------------------------------------------------------
const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
const readBody = (req, limit = 200_000) => new Promise((resolve, reject) => {
  const chunks = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('Too large')); req.destroy(); } else chunks.push(c); });
  req.on('end', () => resolve(Buffer.concat(chunks)));
  req.on('error', reject);
});
const jsonBody = async (req) => { try { return JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch { return null; } };
const safeEqual = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
const baseUrl = (req) => SITE_URL || `http://${req.headers.host}`;
// Google must send people back to the host they started on (ce-tee.onrender.com, ce-tee.com or localhost),
// and every one of those callback URLs has to be listed on the Google OAuth client.
const googleRedirect = (req) => `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}/api/auth/google/callback`;
const redirect = (res, location, cookies) => {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store', ...(cookies ? { 'Set-Cookie': cookies } : {}) });
  res.end();
};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'trip';
const clientIp = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';

// simple fixed-window limiter for sign-in style routes
const hits = new Map();
function limited(req, key, max = 10, windowMs = 15 * 60_000) {
  const k = key + '|' + clientIp(req), now = Date.now();
  const h = hits.get(k);
  if (!h || h.reset < now) { hits.set(k, { n: 1, reset: now + windowMs }); return false; }
  h.n += 1;
  return h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.reset < now) hits.delete(k); }, 60_000).unref();

// ---- reservations and their payments -------------------------------------------
// A reservation: { tripId, spots, price (per spot, when booked), total, status, payments: [...] }
//   status: 'paid' (money taken), 'demo' (preview mode, no card) or 'refunded' (everything given back)
//   payment: { session, paymentIntent, amount, kind: 'deposit' | 'full' | 'balance', at, refunded, demo }
// Paid and balance are always worked out from the payments, never stored, so they can't drift.
// Rows saved before payments existed (one deposit, no list) are read as a single deposit payment.
function paymentsOf(r) {
  if (Array.isArray(r.payments)) return r.payments;
  return [{ session: r.stripeSession || '', paymentIntent: r.paymentIntent || '', amount: r.deposit || 0, kind: 'deposit',
    at: r.createdAt, refunded: r.status === 'refunded' ? r.deposit || 0 : 0, demo: !!r.demo }];
}
function ledger(r, trips) {
  const payments = paymentsOf(r);
  const t = trips && trips.find((x) => x.id === r.tripId);
  const total = r.total > 0 ? r.total : t ? tripMoney(t).price * r.spots : payments.reduce((n, p) => n + p.amount, 0);
  const charged = payments.reduce((n, p) => n + p.amount, 0);
  const paid = Math.max(0, charged - payments.reduce((n, p) => n + (p.refunded || 0), 0));   // net of refunds
  // a refund is treated as a discount or cancellation, never as money owed again
  const balance = r.status === 'refunded' ? 0 : Math.max(0, Math.round((total - charged) * 100) / 100);
  return { total, paid, balance, paidInFull: r.status !== 'refunded' && balance === 0, balanceDueDate: (t && balanceDue(t)) || (r.balanceInvoice && r.balanceInvoice.due) || '',
    payments: payments.map((p) => ({ amount: p.amount, kind: p.kind, at: p.at, refunded: p.refunded || 0 })) };
}
// match by email only once the member has proved they own it, so nobody can sign up with
// someone else's address and see (or pay toward) that person's bookings
const ownedBy = (me) => (r) => r.userId === me.id || (me.verified && r.email === me.email);
const hasSession = (reservations, id) => !!id && reservations.some((r) => r.stripeSession === id || paymentsOf(r).some((p) => p.session === id));

function recordReservation(entry) {
  const reservations = read('reservations');
  if (hasSession(reservations, entry.stripeSession)) return false;
  const id = crypto.randomUUID();
  reservations.push({ id, createdAt: new Date().toISOString(), status: entry.demo ? 'demo' : 'paid', ...entry });
  write('reservations', reservations);
  sendConfirmation(id).catch((e) => console.error('Booking confirmation email failed:', e.message));
  const first = (entry.payments && entry.payments[0]) || {};
  logEvent('payment', { name: entry.name, email: entry.email, tripId: entry.tripId, tripName: entry.tripName, amount: first.amount != null ? first.amount : entry.deposit,
    detail: (first.kind || 'deposit') + (entry.demo ? ' (preview)' : '') });
  const trips = read('trips');
  const trip = trips.find((t) => t.id === entry.tripId);
  if (trip) { trip.booked = (trip.booked || 0) + entry.spots; write('trips', trips); }
  return true;
}

// ---- Stripe (REST API over fetch; no SDK) ---------------------------------------
const STRIPE_VERSION = '2024-06-20';   // pinned so a Stripe-side default change can't alter responses
const STRIPE_MODE = !STRIPE_SECRET_KEY ? 'demo' : STRIPE_SECRET_KEY.startsWith('sk_live_') || STRIPE_SECRET_KEY.startsWith('rk_live_') ? 'live' : 'test';
async function stripe(method, pathname, params, idempotencyKey) {
  const headers = { Authorization: `Bearer ${STRIPE_SECRET_KEY}`, 'Stripe-Version': STRIPE_VERSION };
  if (params) headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const r = await fetch('https://api.stripe.com/v1' + pathname, { method, headers, body: params ? new URLSearchParams(params) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error((data.error && data.error.message) || `Stripe responded ${r.status}`);
    e.code = data.error && data.error.code; e.status = r.status;
    throw e;
  }
  return data;
}
const idOf = (v) => (typeof v === 'string' ? v : (v && v.id) || '');

// Every member who pays gets one Stripe Customer, stored on their account, so receipts,
// refunds and payment history in the Stripe dashboard line up with the account.
async function stripeCustomer(user, fresh = false) {
  if (user.stripeCustomerId && !fresh) return user.stripeCustomerId;
  const c = await stripe('POST', '/customers', { email: user.email, name: user.name, 'metadata[userId]': user.id },
    `customer-${user.id}-${crypto.createHash('sha256').update(user.email + '|' + user.name).digest('hex').slice(0, 12)}${fresh ? '-' + Date.now() : ''}`);
  const users = read('users'), u = users.find((x) => x.id === user.id);
  if (u) { u.stripeCustomerId = c.id; write('users', users); }
  user.stripeCustomerId = c.id;
  return c.id;
}

// Add a balance payment to an existing reservation (idempotent by session).
function addPayment(reservationId, payment) {
  const reservations = read('reservations');
  const r = reservations.find((x) => x.id === reservationId);
  if (!r || (payment.session && hasSession(reservations, payment.session))) return false;
  r.payments = [...paymentsOf(r), payment];
  write('reservations', reservations);
  logEvent('payment', { name: r.name, email: r.email, tripId: r.tripId, tripName: r.tripName, amount: payment.amount,
    detail: (payment.kind || 'balance') + (payment.demo ? ' (preview)' : payment.outOfBand ? ' (marked paid in Stripe)' : '') });
  return true;
}

// Turn a paid Checkout Session into a reservation or a balance payment.
// Safe to call more than once (webhook + return page); returns whether the session is paid.
function finalizeCheckout(s) {
  const md = s.metadata || {};
  if (!['paid', 'no_payment_required'].includes(s.payment_status)) return false;
  // amounts are kept before tax, so paid/balance compare like with like; any tax is stored beside it
  const sub = s.amount_subtotal != null ? s.amount_subtotal : s.amount_total || 0;
  const payment = { session: s.id, paymentIntent: idOf(s.payment_intent), amount: sub / 100, tax: ((s.amount_total || 0) - sub) / 100, kind: md.kind || 'deposit', at: new Date().toISOString(), refunded: 0 };
  if (md.kind === 'balance') {
    if (!md.reservationId) return false;
    addPayment(md.reservationId, payment);
    return true;
  }
  if (!md.tripId) return false;
  const spots = Number(md.spots) || 1;
  const isNew = !hasSession(read('reservations'), s.id);
  recordReservation({
    tripId: md.tripId, tripName: md.tripName || '', userId: md.userId || s.client_reference_id || '', name: md.name || '',
    email: (s.customer_details && s.customer_details.email) || s.customer_email || '',
    spots, price: Number(md.price) || 0, total: Number(md.total) || payment.amount, currency: s.currency || 'usd',
    deposit: payment.amount, stripeSession: s.id, paymentIntent: payment.paymentIntent, stripeCustomer: idOf(s.customer), demo: false,
    payments: [payment],
  });
  releaseHolds((h) => h.session === s.id);
  if (isNew && payment.kind === 'deposit') {   // bill the rest now, due on the balance date
    const r = read('reservations').find((x) => x.stripeSession === s.id);
    if (r) ensureBalanceInvoice(r.id).catch((e) => console.error('Balance invoice failed (the member can still pay from My trips):', e.message));
  }
  return true;
}

// A balance invoice was paid (card on Stripe's page, or marked paid in the dashboard for a check or wire).
// Webhook payloads use the endpoint's API version, and newer versions drop invoice.payment_intent
// (needed to match refunds), so re-read the invoice at our pinned version when it's missing.
async function invoicePaid(inv) {
  const md = inv.metadata || {};
  if (md.kind !== 'balance' || !md.reservationId) return;
  if (!('payment_intent' in inv) && STRIPE_SECRET_KEY && !inv.paid_out_of_band) {
    try { inv = { ...inv, payment_intent: (await stripe('GET', `/invoices/${inv.id}`)).payment_intent }; }
    catch (e) { console.error('Could not re-read paid invoice:', e.message); }
  }
  const sub = inv.subtotal != null ? inv.subtotal : inv.amount_paid || 0;
  addPayment(md.reservationId, { session: inv.id, paymentIntent: idOf(inv.payment_intent), amount: sub / 100, tax: ((inv.total || 0) - sub) / 100,
    kind: 'balance', at: new Date().toISOString(), refunded: 0, ...(inv.paid_out_of_band ? { outOfBand: true } : {}) });
}

// Stripe reports refunds per charge, with the running refunded amount. Record it on the matching payment;
// once everything on a reservation has been refunded, it's marked refunded and its spots are freed.
function refundPayment(paymentIntent, refundedDollars) {
  if (!paymentIntent) return;
  const reservations = read('reservations');
  const r = reservations.find((x) => paymentsOf(x).some((p) => p.paymentIntent === paymentIntent));
  if (!r) return;
  const before = paymentsOf(r).find((p) => p.paymentIntent === paymentIntent);
  const newly = Math.min(before.amount, refundedDollars) - (before.refunded || 0);
  if (newly > 0) logEvent('refund', { name: r.name, email: r.email, tripId: r.tripId, tripName: r.tripName, amount: newly, detail: before.kind });
  r.payments = paymentsOf(r).map((p) => (p.paymentIntent === paymentIntent ? { ...p, refunded: Math.min(p.amount, refundedDollars) } : p));
  const left = r.payments.reduce((n, p) => n + p.amount - (p.refunded || 0), 0);
  const freeSpots = left <= 0 && r.status !== 'refunded';
  if (freeSpots) Object.assign(r, { status: 'refunded', refundedAt: new Date().toISOString() });
  write('reservations', reservations);
  if (freeSpots) {
    const trips = read('trips'), trip = trips.find((t) => t.id === r.tripId);
    if (trip) { trip.booked = Math.max(0, (trip.booked || 0) - r.spots); write('trips', trips); }
    // a cancelled booking shouldn't keep billing: void its unpaid balance invoice
    if (r.balanceInvoice && STRIPE_SECRET_KEY) stripe('POST', `/invoices/${r.balanceInvoice.id}/void`, {}).catch(() => {});   // already paid or voided: fine
  }
}

// ---- balance invoices (Stripe Invoicing) ----
// After a deposit, the rest is billed as a Stripe invoice due on the trip's balance date (or the day before
// it starts). Stripe emails it, sends reminders (Settings > Billing > Invoices) and hosts the pay page; it can
// also be marked paid in the dashboard for a check or wire. invoice.paid records it as a balance payment.
const unix = (ymd) => Math.floor(new Date(ymd + 'T17:00:00Z').getTime() / 1000);
async function ensureBalanceInvoice(reservationId) {
  if (!STRIPE_SECRET_KEY) return null;
  const trips = read('trips');
  let r = read('reservations').find((x) => x.id === reservationId);
  if (!r || r.demo || r.status === 'refunded') return null;
  const t = trips.find((x) => x.id === r.tripId) || {};
  const dayBefore = t.startDate ? new Date(Date.parse(t.startDate + 'T00:00:00Z') - 864e5).toISOString().slice(0, 10) : '';
  const dueAt = [balanceDue(t), dayBefore].filter(Boolean).map(unix).find((s) => s > Date.now() / 1000 + 3600);
  const dueDay = dueAt ? new Date(dueAt * 1000).toISOString().slice(0, 10) : '';
  if (r.balanceInvoice && r.balanceInvoice.url) {
    // the due date rule or the trip's date changed since this invoice was made: replace it if it's still unpaid
    if (!dueDay || r.balanceInvoice.due === dueDay) return r.balanceInvoice;
    const old = await stripe('GET', `/invoices/${r.balanceInvoice.id}`).catch(() => null);
    if (old && old.status === 'paid') return r.balanceInvoice;
    if (old && old.status === 'open') await stripe('POST', `/invoices/${old.id}/void`, {});
    else if (old && old.status === 'draft') await stripe('DELETE', `/invoices/${old.id}`);
    const all = read('reservations'), rr = all.find((x) => x.id === r.id);
    delete rr.balanceInvoice; write('reservations', all);
    r = rr;
  }
  const { balance } = ledger(r, trips);
  if (balance <= 0) return null;
  const users = read('users'), u = users.find((x) => x.id === r.userId);
  if (!u) return null;
  const name = t.name || r.tripName || 'your trip';
  const customer = await stripeCustomer(u);
  // same reservation + amount + due date = same invoice, even if two requests race
  const key = `balance-${r.id}-${Math.round(balance * 100)}-${dueDay || 'soon'}`;
  const inv = await stripe('POST', '/invoices', {
    customer, collection_method: 'send_invoice', auto_advance: 'true', pending_invoice_items_behavior: 'exclude',
    ...(dueAt ? { due_date: String(dueAt) } : { days_until_due: '3' }),
    description: `Balance for ${name}${t.startDate ? `, ${t.startDate} to ${t.endDate}` : ''}`,
    'metadata[kind]': 'balance', 'metadata[reservationId]': r.id, 'metadata[tripId]': r.tripId, 'metadata[userId]': u.id,
    ...(STRIPE_TAX ? { 'automatic_tax[enabled]': 'true' } : {}),
  }, key + '-inv');
  await stripe('POST', '/invoiceitems', {
    customer, invoice: inv.id, currency: 'usd', amount: String(Math.round(balance * 100)),
    description: `Balance, ${r.spots} spot${r.spots > 1 ? 's' : ''}: ${name}${t.club ? ' at ' + t.club : ''}`,
    ...(STRIPE_TAX_CODE ? { tax_code: STRIPE_TAX_CODE } : {}),
  }, key + '-item');
  let fin = await stripe('POST', `/invoices/${inv.id}/finalize`, {}, key + '-fin').catch(async (e) => {
    if (/already been finalized|status of `open`/i.test(e.message)) return stripe('GET', `/invoices/${inv.id}`);
    throw e;
  });
  if (fin.status === 'open') fin = await stripe('POST', `/invoices/${inv.id}/send`, {}, key + '-send').catch(() => fin);   // emails it
  const reservations = read('reservations');
  r = reservations.find((x) => x.id === reservationId);
  r.balanceInvoice = { id: fin.id, url: fin.hosted_invoice_url, amount: balance, due: fin.due_date ? new Date(fin.due_date * 1000).toISOString().slice(0, 10) : '' };
  write('reservations', reservations);
  return r.balanceInvoice;
}

// Start a Stripe Checkout for one amount. Retries once with a fresh customer if the saved one was deleted in Stripe.
async function stripeCheckout(me, build) {
  try { return await stripe('POST', '/checkout/sessions', build(await stripeCustomer(me))); }
  catch (e) {
    if (e.code !== 'resource_missing') throw e;
    return stripe('POST', '/checkout/sessions', build(await stripeCustomer(me, true)));
  }
}

// ---- API -------------------------------------------------------------------
async function api(req, res, url) {
  const route = `${req.method} ${url.pathname}`;

  // Requests that change something must come from this site (blocks cross-site form posts).
  if (req.method !== 'GET' && url.pathname !== '/api/stripe/webhook') {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) return send(res, 403, { error: 'Cross-site request blocked.' });
  }

  // calendar file for a published trip (linked from the booking confirmation email)
  const ics = req.method === 'GET' && url.pathname.match(/^\/api\/trips\/([a-z0-9-]{1,80})\/calendar\.ics$/);
  if (ics) {
    const t = read('trips').find((x) => x.id === ics[1] && canSee(x, url.searchParams.get('invite')));
    if (!t) return send(res, 404, { error: 'Trip not found.' });
    res.writeHead(200, { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="${t.id}.ics"`, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    return res.end(tripIcs(t, baseUrl(req)));
  }

  // "Tell me about the next trip": email capture, no account needed
  if (route === 'POST /api/waitlist') {
    if (limited(req, 'waitlist', 10)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    const b = await jsonBody(req) || {};
    const email = normEmail(b.email);
    if (!validEmail(email)) return send(res, 400, { error: 'Please enter a valid email.' });
    const profession = String(b.profession || '').trim().slice(0, 80);
    let tripId = String(b.tripId || '').trim();
    if (tripId && !(/^[a-z0-9-]{1,80}$/.test(tripId) && read('trips').some((t) => t.id === tripId))) tripId = '';   // unknown trip: keep the email anyway
    const list = read('waitlist');
    if (list.some((w) => w.email === email && w.tripId === tripId && w.profession === profession)) return send(res, 200, { ok: true });
    const entry = { email, profession, tripId, at: new Date().toISOString() };
    list.push(entry); write('waitlist', list);
    const t = tripId ? read('trips').find((x) => x.id === tripId) : null;
    logEvent('waitlist', { email, tripId: tripId || undefined, tripName: t ? t.name : undefined, detail: profession || undefined });
    return send(res, 201, { ok: true });
  }

  // ---- "Teach with us": instructor applications from /instructors ----
  if (route === 'POST /api/instructor-apply') {
    if (limited(req, 'apply', 5)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    const b = await jsonBody(req) || {};
    const str = (k, max = 200) => String(b[k] || '').trim().slice(0, max);
    const a = {
      id: crypto.randomUUID(), at: new Date().toISOString(),
      name: str('name', 120), credentials: str('credentials', 80), email: normEmail(b.email), phone: str('phone', 40),
      profession: str('profession', 80), location: str('location', 120), title: str('title', 200), specialties: str('specialties', 200),
      bio: str('bio', 4000), experience: str('experience', 3000), courseTitle: str('courseTitle', 200), courseSummary: str('courseSummary', 3000),
      hours: str('hours', 20), provider: str('provider', 80), links: str('links', 500), availability: str('availability', 500), notes: str('notes', 2000),
    };
    const missing = [['name', 'your name'], ['profession', 'your profession'], ['bio', 'a short bio'], ['courseTitle', 'a course idea']].filter(([k]) => !a[k]).map(([, l]) => l);
    if (!validEmail(a.email)) return send(res, 400, { error: 'Please enter a valid email.' });
    if (missing.length) return send(res, 400, { error: `Please add ${missing.join(', ')}.` });
    const all = read('applications');
    if (all.some((x) => x.email === a.email && x.courseTitle === a.courseTitle)) return send(res, 200, { ok: true });   // a double submit
    all.push(a); write('applications', all);
    logEvent('instructor_application', { name: a.name, email: a.email, detail: `${a.profession}: ${a.courseTitle}` });
    // the team gets every field; the applicant gets a short receipt
    const lines = [
      ['Name', [a.name, a.credentials].filter(Boolean).join(', ')], ['Email', a.email], ['Phone', a.phone], ['Profession', a.profession],
      ['Location', a.location], ['Current role', a.title], ['Specialties', a.specialties], ['Proposed course', a.courseTitle],
      ['Course summary', a.courseSummary], ['CE hours', a.hours], ['CE provider', a.provider], ['Teaching experience', a.experience],
      ['Bio', a.bio], ['Links / CV', a.links], ['Availability', a.availability], ['Anything else', a.notes],
    ].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n\n');
    sendMail('support@ce-tee.com', `Instructor application: ${a.name} (${a.profession})`, `A new instructor application came in from ce-tee.com/instructors.\n\n${lines}\n\nAll applications are in the admin under Applications.`).catch(() => {});
    sendMail(a.email, 'We got your application to teach with CE & Tee', brandedEmail({
      preheader: 'Thanks for applying to teach. We read every application.',
      heading: 'Application received', greeting: `Hi ${a.name.replace(/^dr\.?\s+/i, 'Dr. ').split(' ').slice(0, 2).join(' ')},`,
      paras: [`Thanks for applying to teach with CE & Tee. We read every application, and we'll be in touch about "${a.courseTitle}" once we've looked it over.`, 'In the meantime, if you have questions or want to send anything else, just reply to this email or write to support@ce-tee.com.'],
    })).catch(() => {});
    return send(res, 201, { ok: true });
  }

  if (route === 'GET /api/trips') {
    const holds = activeHolds();
    const invite = url.searchParams.get('invite') || '';
    const trips = read('trips').filter((t) => canSee(t, invite)).map((t) => publicTrip(t, holds)).sort((a, b) => a.startDate.localeCompare(b.startDate));
    // payments: 'live' whenever Stripe is connected (test or live key); paymentsMode tells them apart
    return send(res, 200, { trips, payments: STRIPE_SECRET_KEY ? 'live' : 'demo', paymentsMode: STRIPE_MODE });
  }

  // ---- auth ----
  if (route === 'GET /api/auth/me') return send(res, 200, { user: publicUser(currentUser(req)), google: !!(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET), devOutbox: DEV_MAIL && isLocal(req) });

  if (route === 'POST /api/auth/signup') {
    if (limited(req, 'signup', 8)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    const b = await jsonBody(req) || {};
    const name = String(b.name || '').trim().slice(0, 120), email = normEmail(b.email);
    if (!name) return send(res, 400, { error: 'Please enter your name.' });
    if (!validEmail(email)) return send(res, 400, { error: 'Please enter a valid email.' });
    const problem = passwordProblem(b.password);
    if (problem) return send(res, 400, { error: problem });
    const users = read('users');
    if (users.some((u) => u.email === email)) return send(res, 409, { error: 'An account with that email already exists. Try signing in.' });
    const { salt, hash } = await hashPassword(b.password);
    const user = {
      id: crypto.randomUUID(), name, email, salt, hash, verified: false, sessionVersion: 0, createdAt: new Date().toISOString(),
      practice: String(b.practice || '').trim().slice(0, 160), phone: String(b.phone || '').trim().slice(0, 40),
    };
    users.push(user); write('users', users);
    logEvent('signup', { name, email });
    await sendVerify(req, user);
    return send(res, 201, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(req, user) });
  }

  if (route === 'POST /api/auth/login') {
    const b = await jsonBody(req) || {};
    const email = normEmail(b.email);
    if (limited(req, 'login', 10) || limited(req, 'login:' + email, 6)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    const user = read('users').find((u) => u.email === email);
    if (user && !user.hash) return send(res, 401, { error: 'This account signs in with Google. Use the Google button above.' });
    const ok = user ? await checkPassword(user, String(b.password || '')) : (await scrypt('x', 'pad'), false);
    if (!ok) { logEvent('login_failed', { email }); return send(res, 401, { error: 'That email and password don\'t match.' }); }
    logEvent('login', { name: user.name, email });
    return send(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(req, user) });
  }

  if (route === 'POST /api/auth/logout') return send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(req) });

  // ---- Sign in with Google (OAuth authorization-code flow, server side) ----
  if (route === 'GET /api/auth/google') {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) return redirect(res, '/account?error=google-off');
    const next = String(url.searchParams.get('next') || '');
    const state = crypto.randomBytes(24).toString('hex');
    const value = `${state}.${Buffer.from(/^\/(?!\/)/.test(next) ? next : '').toString('base64url')}`;
    const q = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID, redirect_uri: googleRedirect(req), response_type: 'code',
      scope: 'openid email profile', state, prompt: 'select_account',
    });
    return redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + q,
      `ce_oauth=${value}.${sign(value)}; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=600${secureCookie(req)}`);
  }

  if (route === 'GET /api/auth/google/callback') {
    const done = `ce_oauth=; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=0${secureCookie(req)}`;
    const fail = (why) => redirect(res, '/account?error=' + why, done);
    const m = (req.headers.cookie || '').match(/(?:^|;\s*)ce_oauth=([^;]+)/);
    const [state, nextB64, sig] = m ? m[1].split('.') : [];
    if (!state || !safeEqual(sig, sign(`${state}.${nextB64}`)) || !safeEqual(state, url.searchParams.get('state') || '')) return fail('google-state');
    if (url.searchParams.get('error') || !url.searchParams.get('code')) return fail('google-cancelled');
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: url.searchParams.get('code'), client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET, redirect_uri: googleRedirect(req), grant_type: 'authorization_code' }),
    });
    const tok = await r.json().catch(() => ({}));
    if (!r.ok || !tok.id_token) { console.error('Google token exchange failed:', r.status, tok.error || ''); return fail('google-failed'); }
    // The ID token came straight from Google over TLS, so its claims can be read without re-checking the signature
    // (Google's guidance for the server-side code flow); the audience, issuer and expiry are still checked.
    let c; try { c = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString('utf8')); } catch { return fail('google-failed'); }
    if (c.aud !== GOOGLE_CLIENT_ID || !['accounts.google.com', 'https://accounts.google.com'].includes(c.iss) || c.exp * 1000 < Date.now()) return fail('google-failed');
    const email = normEmail(c.email);
    if (!c.email_verified || !validEmail(email)) return fail('google-unverified');
    const users = read('users');
    let u = users.find((x) => x.googleId === c.sub) || users.find((x) => x.email === email);
    logEvent(u ? 'login' : 'signup', { name: (u && u.name) || String(c.name || ''), email, detail: 'Google' });
    if (!u) {
      u = { id: crypto.randomUUID(), name: String(c.name || email.split('@')[0]).slice(0, 120), email, verified: true, sessionVersion: 0, createdAt: new Date().toISOString(), practice: '', phone: '' };
      users.push(u);
    } else if (!u.verified) {
      // someone signed up with this address but never proved they own it; Google just did, so drop that unproven password
      delete u.salt; delete u.hash; u.sessionVersion = (u.sessionVersion || 0) + 1;
    }
    Object.assign(u, { googleId: c.sub, verified: true });
    if (!u.picture && c.picture) u.picture = String(c.picture).slice(0, 500);
    write('users', users);
    let next = ''; try { next = Buffer.from(nextB64 || '', 'base64url').toString('utf8'); } catch { /* ignore */ }
    return redirect(res, /^\/(?!\/)/.test(next) ? next : '/account', [done, sessionCookie(req, u)]);
  }

  if (route === 'POST /api/auth/verify') {
    const b = await jsonBody(req) || {};
    const id = useToken(b.token, 'verify');
    if (!id) return send(res, 400, { error: 'That confirmation link has expired or was already used.' });
    const users = read('users'), u = users.find((x) => x.id === id);
    if (!u) return send(res, 400, { error: 'Account not found.' });
    u.verified = true; write('users', users);
    logEvent('verified', { name: u.name, email: u.email });
    return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': sessionCookie(req, u) });
  }

  if (route === 'POST /api/auth/resend') {
    const u = currentUser(req);
    if (!u) return send(res, 401, { error: 'Please sign in.' });
    if (u.verified) return send(res, 200, { ok: true });
    if (limited(req, 'resend', 4)) return send(res, 429, { error: 'Please wait a few minutes before asking again.' });
    await sendVerify(req, u);
    return send(res, 200, { ok: true });
  }

  if (route === 'POST /api/auth/forgot') {
    if (limited(req, 'forgot', 5)) return send(res, 429, { error: 'Please wait a few minutes before asking again.' });
    const b = await jsonBody(req) || {};
    const u = read('users').find((x) => x.email === normEmail(b.email));
    if (u) {
      await sendMail(u.email, 'Reset your CE & Tee password', resetEmail(u, `${baseUrl(req)}/account?reset=${issueToken(u.id, 'reset', 1)}`));
    }
    return send(res, 200, { ok: true });   // same answer either way, so emails can't be probed
  }

  if (route === 'POST /api/auth/reset') {
    const b = await jsonBody(req) || {};
    const problem = passwordProblem(b.password);
    if (problem) return send(res, 400, { error: problem });
    const id = useToken(b.token, 'reset');
    if (!id) return send(res, 400, { error: 'That reset link has expired or was already used.' });
    const users = read('users'), u = users.find((x) => x.id === id);
    if (!u) return send(res, 400, { error: 'Account not found.' });
    Object.assign(u, await hashPassword(b.password), { verified: true, sessionVersion: (u.sessionVersion || 0) + 1 });
    write('users', users);
    logEvent('password_reset', { name: u.name, email: u.email });
    return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': sessionCookie(req, u) });
  }

  // ---- post-trip feedback (from the emailed link; no sign-in) ----
  if (url.pathname === '/api/feedback') {
    const b = req.method === 'POST' ? await jsonBody(req) || {} : {};
    const rid = readSurveyToken(req.method === 'POST' ? b.t : url.searchParams.get('t'));
    if (!rid) return send(res, 400, { error: 'That feedback link isn’t valid. Please use the link from your email.' });
    const r = read('reservations').find((x) => x.id === rid);
    if (!r) return send(res, 404, { error: 'We couldn’t find that trip.' });
    const t = read('trips').find((x) => x.id === r.tripId) || {};
    const all = read('feedback'), mine = all.find((f) => f.reservationId === rid);
    if (req.method === 'GET') {
      return send(res, 200, { tripName: t.name || r.tripName || '', club: t.club || '', image: t.image || '', logo: t.logo || '', firstName: String(r.name || '').split(' ')[0],
        rating: mine ? mine.rating : 0, comment: mine ? mine.comment : '' });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed.' });
    if (limited(req, 'feedback', 30)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    const rating = Math.floor(Number(b.rating));
    if (!(rating >= 1 && rating <= 5)) return send(res, 400, { error: 'Pick from 1 to 5 stars.' });
    const comment = String(b.comment || '').trim().slice(0, 4000);
    const entry = { id: mine ? mine.id : crypto.randomUUID(), reservationId: rid, tripId: r.tripId, tripName: t.name || r.tripName || '', userId: r.userId || '',
      name: r.name || '', email: r.email || '', rating, comment, at: new Date().toISOString() };
    write('feedback', mine ? all.map((f) => (f === mine ? entry : f)) : [...all, entry]);
    logEvent('feedback', { name: entry.name, email: entry.email, tripId: entry.tripId, tripName: entry.tripName, amount: rating, detail: `${rating} star${rating > 1 ? 's' : ''}${comment ? ' + comment' : ''}` });
    return send(res, 200, { ok: true });
  }

  // ---- signed-in member ----
  if (url.pathname.startsWith('/api/account/')) {
    const me = currentUser(req);
    if (!me) return send(res, 401, { error: 'Please sign in.' });
    if (route === 'GET /api/account/reservations') {
      const trips = read('trips');
      const mine = read('reservations').filter(ownedBy(me))
        .map((r) => {
          const t = trips.find((x) => x.id === r.tripId) || {};
          return {
            id: r.id, tripId: r.tripId, spots: r.spots, createdAt: r.createdAt, demo: !!r.demo, status: r.status || (r.demo ? 'demo' : 'paid'), ...ledger(r, trips),
            trip: { name: t.name || r.tripName, club: t.club, location: t.location, startDate: t.startDate, endDate: t.endDate, courseTitle: t.courseTitle, credits: t.credits, image: t.image, price: t.price },
          };
        })
        .sort((a, b) => (a.trip.startDate || '').localeCompare(b.trip.startDate || ''));
      return send(res, 200, { reservations: mine });
    }
    // pay what's left on a reservation
    const pay = route.match(/^POST \/api\/account\/reservations\/([0-9a-f-]{36})\/pay$/);
    if (pay) {
      if (limited(req, 'checkout', 20)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
      const trips = read('trips');
      const r = read('reservations').find((x) => x.id === pay[1] && ownedBy(me)(x));
      if (!r) return send(res, 404, { error: 'Reservation not found.' });
      if (r.status === 'refunded') return send(res, 409, { error: 'This reservation was refunded.' });
      const { balance } = ledger(r, trips);
      if (balance <= 0) return send(res, 400, { error: 'This reservation is paid in full.' });
      const t = trips.find((x) => x.id === r.tripId) || {};
      const name = t.name || r.tripName || 'your trip';
      if (!STRIPE_SECRET_KEY) {
        addPayment(r.id, { session: '', paymentIntent: '', amount: balance, kind: 'balance', at: new Date().toISOString(), refunded: 0, demo: true });
        return send(res, 200, { url: `/reserved?demo=1&kind=balance&id=${encodeURIComponent(r.tripId)}&trip=${encodeURIComponent(name)}` });
      }
      // the balance is always paid through its Stripe invoice, so there's one bill and it can't be paid twice
      try {
        const inv = await ensureBalanceInvoice(r.id);
        if (!inv) return send(res, 400, { error: 'There’s nothing to pay on this reservation.' });
        return send(res, 200, { url: inv.url });
      } catch (e) {
        console.error('Stripe invoice error:', e.message);
        return send(res, 502, { error: 'Payment is unavailable right now. Please try again shortly.' });
      }
    }
    if (route === 'PUT /api/account/profile') {
      const b = await jsonBody(req) || {};
      const users = read('users'), u = users.find((x) => x.id === me.id);
      if (b.name !== undefined) { const n = String(b.name).trim().slice(0, 120); if (!n) return send(res, 400, { error: 'Your name can\'t be empty.' }); u.name = n; }
      if (b.practice !== undefined) u.practice = String(b.practice).trim().slice(0, 160);
      if (b.phone !== undefined) u.phone = String(b.phone).trim().slice(0, 40);
      write('users', users);
      // keep the Stripe customer's name in step with the account (best effort; never blocks the save)
      if (STRIPE_SECRET_KEY && u.stripeCustomerId && u.name !== me.name) {
        stripe('POST', `/customers/${u.stripeCustomerId}`, { name: u.name }).catch((e) => console.error('Stripe customer update failed:', e.message));
      }
      return send(res, 200, { user: publicUser(u) });
    }
    if (route === 'POST /api/account/password') {
      const b = await jsonBody(req) || {};
      if (me.hash && !(await checkPassword(me, String(b.current || '')))) return send(res, 400, { error: 'Your current password is wrong.' });
      const problem = passwordProblem(b.password);
      if (problem) return send(res, 400, { error: problem });
      const users = read('users'), u = users.find((x) => x.id === me.id);
      Object.assign(u, await hashPassword(b.password), { sessionVersion: (u.sessionVersion || 0) + 1 });
      write('users', users);
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, u) });
    }
    return send(res, 404, { error: 'Not found.' });
  }

  // ---- reserve: pay a deposit or the whole amount (members only) ----
  if (route === 'POST /api/checkout') {
    const me = currentUser(req);
    if (!me) return send(res, 401, { error: 'Please sign in to reserve.' });
    if (!me.verified) return send(res, 403, { error: 'Please confirm your email before reserving. We sent you a link; you can send it again from your account page.', code: 'verify-email' });
    if (limited(req, 'checkout', 20)) return send(res, 429, { error: 'Too many attempts. Try again in a few minutes.' });
    const b = await jsonBody(req) || {};
    const spots = Math.floor(Number(b.spots));
    if (!(spots >= 1 && spots <= 4)) return send(res, 400, { error: 'You can reserve between 1 and 4 spots.' });
    // starting a new checkout replaces this member's earlier unfinished one for the same trip
    const mine = (h) => h.userId === me.id && h.tripId === b.tripId;
    const otherHolds = activeHolds().filter((h) => !mine(h));
    const trip = read('trips').filter((t) => canSee(t, String(b.invite || ''))).map((t) => publicTrip(t, otherHolds)).find((t) => t.id === b.tripId);
    if (!trip) return send(res, 404, { error: 'That trip is no longer available.' });
    if (spots > trip.spotsLeft) return send(res, 409, { error: trip.spotsLeft ? `Only ${trip.spotsLeft} spot${trip.spotsLeft > 1 ? 's' : ''} left on this trip.` : 'This trip is sold out.' });
    // what's charged now: the deposit, or (when the trip has a price above its deposit) the whole amount
    const plan = b.plan === 'full' && trip.payInFull ? 'full' : 'deposit';
    const perSpot = plan === 'full' ? trip.price : trip.deposit;
    const total = trip.price * spots;
    logEvent('checkout_started', { name: me.name, email: me.email, tripId: trip.id, tripName: trip.name, amount: perSpot * spots, detail: `${plan}, ${spots} spot${spots > 1 ? 's' : ''}` });

    if (!STRIPE_SECRET_KEY) {
      const amount = perSpot * spots;
      recordReservation({ tripId: trip.id, tripName: trip.name, userId: me.id, name: me.name, email: me.email, spots, price: trip.price, total, deposit: amount, demo: true,
        payments: [{ session: '', paymentIntent: '', amount, kind: plan, at: new Date().toISOString(), refunded: 0, demo: true }] });
      return send(res, 200, { url: `/reserved?demo=1&kind=${plan}&id=${encodeURIComponent(trip.id)}&trip=${encodeURIComponent(trip.name)}` });
    }

    const stale = activeHolds().filter(mine);
    releaseHolds(mine);
    for (const h of stale) stripe('POST', `/checkout/sessions/${h.session}/expire`).catch(() => {});   // already finished or expired: fine

    const expiresAt = Math.floor(Date.now() / 1000) + 31 * 60;   // Stripe's minimum is 30 minutes
    const params = (customer) => ({
      mode: 'payment',
      customer,
      client_reference_id: me.id,
      success_url: `${baseUrl(req)}/reserved?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl(req)}/api/checkout/cancel?trip=${encodeURIComponent(trip.id)}`,
      expires_at: String(expiresAt),
      'line_items[0][quantity]': String(spots),
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(Math.round(perSpot * 100)),
      'line_items[0][price_data][product_data][name]': `${plan === 'full' ? 'Paid in full' : 'Deposit'}: ${trip.name}${trip.club ? ' at ' + trip.club : ''}`,
      'line_items[0][price_data][product_data][description]': `${trip.startDate} to ${trip.endDate} · ${trip.credits} CE credits`,
      ...(STRIPE_TAX ? {
        'automatic_tax[enabled]': 'true', 'customer_update[address]': 'auto', billing_address_collection: 'required',
        ...(STRIPE_TAX_CODE ? { 'line_items[0][price_data][product_data][tax_code]': STRIPE_TAX_CODE } : {}),
      } : {}),
      'metadata[kind]': plan, 'metadata[tripId]': trip.id, 'metadata[tripName]': trip.name, 'metadata[spots]': String(spots),
      'metadata[price]': String(trip.price), 'metadata[total]': String(total),
      'metadata[userId]': me.id, 'metadata[name]': me.name,
      // copy the booking onto the payment too, so refunds and disputes in the dashboard show what they're for
      'payment_intent_data[description]': `${plan === 'full' ? 'Paid in full' : 'Deposit'}, ${spots} spot${spots > 1 ? 's' : ''}: ${trip.name}`,
      'payment_intent_data[metadata][tripId]': trip.id, 'payment_intent_data[metadata][userId]': me.id, 'payment_intent_data[metadata][spots]': String(spots),
    });
    let session;
    try {
      session = await stripeCheckout(me, params);
    } catch (e) {
      console.error('Stripe checkout error:', e.message);
      return send(res, 502, { error: 'Checkout is unavailable right now. Please try again shortly.' });
    }
    const holds = activeHolds();
    holds.push({ session: session.id, tripId: trip.id, userId: me.id, spots, exp: (session.expires_at || expiresAt) * 1000 + 5 * 60_000 });
    write('holds', holds);
    return send(res, 200, { url: session.url });
  }

  // Stripe sends people here when they press back on the checkout page: free their held spots.
  if (route === 'GET /api/checkout/cancel') {
    const me = currentUser(req), tripId = String(url.searchParams.get('trip') || '');
    if (me && STRIPE_SECRET_KEY) {
      const mine = (h) => h.userId === me.id && h.tripId === tripId;
      const stale = activeHolds().filter(mine);
      releaseHolds(mine);
      for (const h of stale) stripe('POST', `/checkout/sessions/${h.session}/expire`).catch(() => {});
      const t = read('trips').find((x) => x.id === tripId);
      logEvent('checkout_cancelled', { name: me.name, email: me.email, tripId, tripName: t ? t.name : '' });
    }
    return redirect(res, /^[a-z0-9-]{1,80}$/.test(tripId) ? `/trips?checkout=cancelled#trip-${tripId}` : '/trips');
  }

  // The thank-you page asks here whether the payment really went through. This also records the
  // reservation if the webhook hasn't arrived yet (or isn't set up, e.g. when testing locally).
  if (route === 'GET /api/checkout/status') {
    const id = String(url.searchParams.get('session_id') || '');
    if (!STRIPE_SECRET_KEY || !/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) return send(res, 400, { error: 'We couldn’t find that checkout.' });
    if (limited(req, 'checkout-status', 60)) return send(res, 429, { error: 'Too many requests. Try again in a few minutes.' });
    let s;
    try { s = await stripe('GET', `/checkout/sessions/${id}`); } catch { return send(res, 404, { error: 'We couldn’t find that checkout.' }); }
    const md = s.metadata || {};
    const status = finalizeCheckout(s) ? 'paid' : s.status === 'expired' ? 'expired' : s.status === 'complete' ? 'processing' : 'open';
    return send(res, 200, { status, kind: md.kind || 'deposit', tripId: md.tripId || '', tripName: md.tripName || '', spots: Number(md.spots) || 1, amount: (s.amount_total || 0) / 100 });
  }

  if (route === 'POST /api/stripe/webhook') {
    const raw = await readBody(req, 1_000_000);
    if (!STRIPE_WEBHOOK_SECRET) return send(res, 400, { error: 'Webhook not configured.' });
    const header = String(req.headers['stripe-signature'] || '');
    const t = (header.match(/t=(\d+)/) || [])[1];
    const sigs = [...header.matchAll(/v1=([0-9a-f]+)/g)].map((m) => m[1]);
    const expected = crypto.createHmac('sha256', STRIPE_WEBHOOK_SECRET).update(`${t}.${raw.toString('utf8')}`).digest('hex');
    if (!t || Math.abs(Date.now() / 1000 - Number(t)) > 300 || !sigs.some((s) => safeEqual(s, expected))) return send(res, 400, { error: 'Bad signature.' });
    let event; try { event = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'Bad body.' }); }
    const obj = event.data && event.data.object || {};
    switch (event.type) {
      case 'checkout.session.completed':              // card payments arrive here already paid
      case 'checkout.session.async_payment_succeeded': // bank debits etc. settle later
        finalizeCheckout(obj); break;
      case 'checkout.session.expired':
      case 'checkout.session.async_payment_failed':
        releaseHolds((h) => h.session === obj.id); break;
      case 'invoice.paid':
        await invoicePaid(obj); break;
      case 'charge.refunded':
        refundPayment(idOf(obj.payment_intent), (obj.amount_refunded || 0) / 100); break;   // partial or full
      default: break;
    }
    return send(res, 200, { received: true });
  }

  // ---- admin (verified @ADMIN_DOMAIN accounts) ----
  if (url.pathname.startsWith('/api/admin/')) {
    const me = currentUser(req);
    if (!me) return send(res, 401, { error: 'Please sign in.' });
    if (!isAdmin(me)) return send(res, 403, { error: `Admin pages are for verified @${ADMIN_DOMAIN} accounts.` });

    if (route === 'GET /api/admin/overview') {
      const pics = (dir, url) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => /\.(jpe?g|png|webp)$/i.test(f)).map((f) => `${url}/${f}`);
      const uploaded = pics(UPLOADS, '/uploads');
      const images = [...pics(path.join(PUBLIC, 'img'), '/img'), ...uploaded.filter((u) => u.includes('/photo-'))];
      const logos = [...pics(path.join(PUBLIC, 'img', 'logos'), '/img/logos'), ...uploaded.filter((u) => u.includes('/logo-'))];
      const users = read('users').map(publicUser).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const trips = read('trips');
      const reservations = read('reservations').map((r) => { const l = ledger(r, trips); return { ...r, status: r.status || (r.demo ? 'demo' : 'paid'), total: l.total, paid: l.paid, balance: l.balance, paidInFull: l.paidInFull, payments: paymentsOf(r) }; });
      const feedback = read('feedback').sort((a, b) => b.at.localeCompare(a.at));
      const waitlist = read('waitlist').sort((a, b) => String(b.at).localeCompare(String(a.at)));
      const applications = read('applications').sort((a, b) => String(b.at).localeCompare(String(a.at)));
      flushStats();
      const since = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
      const days = Object.fromEntries(Object.entries(analytics.days).filter(([k]) => k >= since));
      return send(res, 200, { trips, reservations, feedback, waitlist, applications, analytics: { days }, activity: activity.slice(0, 1000), users, images, logos, holds: activeHolds(), adminDomain: ADMIN_DOMAIN, payments: STRIPE_SECRET_KEY ? 'live' : 'demo', paymentsMode: STRIPE_MODE });
    }
    // upload a course photo or club logo: the raw file is the request body, ?kind=photo|logo
    if (route === 'POST /api/admin/upload') {
      const kind = url.searchParams.get('kind') === 'logo' ? 'logo' : 'photo';
      let buf; try { buf = await readBody(req, 8_000_000); } catch { return send(res, 413, { error: 'That file is too big. Keep it under 8 MB.' }); }
      const ext = imageType(buf);
      if (!ext) return send(res, 400, { error: 'Upload a JPG, PNG or WebP image.' });
      const name = `${kind}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(UPLOADS, name), buf);
      return send(res, 201, { url: `/uploads/${name}` });
    }
    if (route === 'POST /api/admin/trips') {
      const b = await jsonBody(req);
      if (!b) return send(res, 400, { error: 'Bad request.' });
      let trip; try { trip = cleanTrip(b, { booked: 0 }); } catch (e) { return send(res, 400, { error: e.message }); }
      const trips = read('trips');
      let id = slug(`${trip.name}-${trip.startDate.slice(0, 4)}`);
      while (trips.some((t) => t.id === id)) id += '-' + crypto.randomBytes(2).toString('hex');
      trip.id = id; trip.updatedBy = me.email; trip.updatedAt = trip.createdAt = new Date().toISOString();
      trips.push(trip); write('trips', trips);
      logEvent('trip_saved', { name: me.name, email: me.email, tripId: trip.id, tripName: trip.name, detail: 'created' });
      return send(res, 201, { trip });
    }
    // delete a booking record (test bookings, mistakes). Site records only: nothing is refunded in Stripe.
    const dr = route.match(/^DELETE \/api\/admin\/reservations\/([\w-]{8,64})$/);
    if (dr) {
      const all = read('reservations'), r = all.find((x) => x.id === dr[1]);
      if (!r) return send(res, 404, { error: 'Booking not found.' });
      write('reservations', all.filter((x) => x !== r));
      if (r.status !== 'refunded') {   // a refunded booking already gave its spots back
        const trips = read('trips'), t = trips.find((x) => x.id === r.tripId);
        if (t) { t.booked = Math.max(0, (t.booked || 0) - (r.spots || 1)); write('trips', trips); }
      }
      write('feedback', read('feedback').filter((f) => f.reservationId !== r.id));   // its rating goes with it
      logEvent('booking_deleted', { name: me.name, email: me.email, tripId: r.tripId, tripName: r.tripName, detail: `${r.name || r.email || 'guest'}, ${r.status || 'paid'}` });
      return send(res, 200, { ok: true });
    }
    const da = route.match(/^DELETE \/api\/admin\/applications\/([\w-]{8,64})$/);
    if (da) {
      const all = read('applications'), a = all.find((x) => x.id === da[1]);
      if (!a) return send(res, 404, { error: 'Application not found.' });
      write('applications', all.filter((x) => x !== a));
      logEvent('application_deleted', { name: me.name, email: me.email, detail: `${a.name}, ${a.profession}` });
      return send(res, 200, { ok: true });
    }
    const df = route.match(/^DELETE \/api\/admin\/feedback\/([\w-]{8,64})$/);
    if (df) {
      const all = read('feedback'), f = all.find((x) => x.id === df[1]);
      if (!f) return send(res, 404, { error: 'Rating not found.' });
      write('feedback', all.filter((x) => x !== f));
      logEvent('rating_deleted', { name: me.name, email: me.email, tripId: f.tripId, tripName: f.tripName, detail: `${f.rating} stars from ${f.name || f.email || 'guest'}` });
      return send(res, 200, { ok: true });
    }
    // send the post-trip feedback email now (normally automatic the day after the trip)
    const sv = route.match(/^POST \/api\/admin\/trips\/([a-z0-9-]+)\/survey$/);
    if (sv) {
      const b = await jsonBody(req) || {};
      try { return send(res, 200, { sent: await sendSurveys(sv[1], { resend: !!b.resend }) }); }
      catch (e) { return send(res, 400, { error: e.message }); }
    }
    const m = url.pathname.match(/^\/api\/admin\/trips\/([a-z0-9-]+)$/);
    if (m) {
      const trips = read('trips'), i = trips.findIndex((t) => t.id === m[1]);
      if (i < 0) return send(res, 404, { error: 'Trip not found.' });
      if (req.method === 'PUT') {
        const b = await jsonBody(req);
        if (!b) return send(res, 400, { error: 'Bad request.' });
        const was = trips[i].status;
        try { trips[i] = { ...cleanTrip(b, trips[i]), id: trips[i].id, updatedBy: me.email, updatedAt: new Date().toISOString() }; } catch (e) { return send(res, 400, { error: e.message }); }
        write('trips', trips);
        logEvent('trip_saved', { name: me.name, email: me.email, tripId: trips[i].id, tripName: trips[i].name, detail: was !== trips[i].status ? `${was} → ${trips[i].status}` : 'edited' });
        return send(res, 200, { trip: trips[i] });
      }
      if (req.method === 'DELETE') {
        if (trips[i].status !== 'archived') return send(res, 400, { error: 'Archive a trip before deleting it.' });
        if (read('reservations').some((r) => r.tripId === trips[i].id)) return send(res, 400, { error: 'This trip has reservations, so it stays in the archive.' });
        logEvent('trip_deleted', { name: me.name, email: me.email, tripId: trips[i].id, tripName: trips[i].name });
        trips.splice(i, 1); write('trips', trips);
        return send(res, 200, { ok: true });
      }
    }
    return send(res, 404, { error: 'Not found.' });
  }

  return send(res, 404, { error: 'Not found.' });
}

// ---- local outbox page (development only; see DEV_MAIL) ----------------------
function devOutbox(res) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const body = (t) => esc(t).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  const items = outbox.map((m) => `<article><p class="meta">${esc(new Date(m.at).toLocaleString())} · to <b>${esc(m.to)}</b></p><h2>${esc(m.subject)}</h2><pre>${body(m.text)}</pre></article>`).join('');
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Local outbox — CE &amp; Tee</title><style>
html{background:#edf4f6;color:#162540;color-scheme:light;font:16px/1.5 "IBM Plex Sans",system-ui,sans-serif}
body{max-width:46rem;margin:0 auto;padding:40px 20px}h1{margin:0 0 4px}p.note{margin:0 0 28px;color:#425c6b}
article{background:#f8fbfd;border:1px solid #c5d6dd;border-radius:8px;padding:18px 20px;margin-bottom:14px}
h2{font-size:18px;margin:0 0 10px}.meta{margin:0 0 4px;font-size:14px;color:#425c6b}pre{white-space:pre-wrap;font:inherit;margin:0}
a{color:#164040;word-break:break-all}a:focus-visible{outline:2px solid #A1B6BF;outline-offset:2px}</style></head><body>
<h1>Local outbox</h1><p class="note">Emails the site would have sent. This page only exists on your computer while email (Resend) isn't set up. Newest first; refresh after signing up or resetting a password.</p>
${items || '<p>No emails yet. Sign up or ask for a password reset, then refresh.</p>'}</body></html>`);
}

// ---- static files ------------------------------------------------------------
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end('Bad request'); }
  if (rel === '/') rel = '/index.html';
  else if (!path.extname(rel)) rel = rel.replace(/\/+$/, '') + '.html';
  if (rel.endsWith('.html') && url.pathname.endsWith('.html') && rel !== '/index.html') {   // /trips.html -> /trips
    res.writeHead(301, { Location: url.pathname.slice(0, -5) + url.search }); return res.end();
  }
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      const nf = path.join(PUBLIC, '404.html');
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
      return fs.existsSync(nf) ? fs.createReadStream(nf).pipe(res) : res.end('Not found');
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': /\.(jpe?g|png|webp|woff2)$/.test(ext) ? 'public, max-age=3600' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      ...(ext === '.html' ? { 'X-Frame-Options': 'DENY' } : {}),
    });
    if (req.method === 'HEAD') return res.end();
    if (ext === '.html') trackView(req, url.pathname);
    fs.createReadStream(file).pipe(res);
  });
}
// The home page and /trips get schema.org JSON-LD added to <head>: the organization on /, the upcoming trips as
// Events on /trips. Anything else (or a page without </head>) is served as is.
function serveWithLd(req, res, url, rel) {
  const file = path.join(PUBLIC, rel);
  let html; try { html = fs.readFileSync(file, 'utf8'); } catch { return serveStatic(req, res, url); }
  const base = baseUrl(req);
  let ld = '';
  try { ld = ldScript(rel === '/index.html' ? organizationLd(base) : eventsLd(base)); } catch (e) { console.error('Structured data failed:', e.message); }
  if (ld && html.includes('</head>')) html = html.replace('</head>', `${ld}\n</head>`);
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(200, {
    'Content-Type': TYPES['.html'], 'Content-Length': buf.length, 'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY',
  });
  if (req.method === 'HEAD') return res.end();
  trackView(req, url.pathname);
  res.end(buf);
}
const LD_PAGES = { '/': '/index.html', '/trips': '/trips.html', '/trips/': '/trips.html' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
    if (url.pathname === '/dev/outbox' && DEV_MAIL && isLocal(req)) return devOutbox(res);
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (url.pathname.startsWith('/uploads/')) {   // admin uploads, from the data folder
      const name = url.pathname.slice('/uploads/'.length);
      const file = path.join(UPLOADS, name);
      if (!/^[\w.-]+\.(png|jpg|webp)$/.test(name) || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES['.' + name.split('.').pop()], 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end('Method not allowed'); }
    if (LD_PAGES[url.pathname]) return serveWithLd(req, res, url, LD_PAGES[url.pathname]);
    return serveStatic(req, res, url);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'Something went wrong.' });
  }
}).listen(PORT, () => {
  setTimeout(() => surveyTick().catch((e) => console.error(e)), 10_000);
  setInterval(() => surveyTick().catch((e) => console.error(e)), 60 * 60_000).unref();
  console.log(`CE & Tee running at http://localhost:${PORT}`);
  console.log(`Data folder:  ${DATA}`);
  console.log(`Admins:       verified @${ADMIN_DOMAIN} accounts`);
  console.log(`Email:        ${RESEND_API_KEY ? 'sending through Resend' : 'printed here in the log (RESEND_API_KEY not set)'}`);
  console.log(`Google:       ${GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET ? 'Sign in with Google is on' : 'off (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET not set)'}`);
  console.log(`Payments:     ${STRIPE_MODE === 'demo' ? 'preview mode (STRIPE_SECRET_KEY not set)' : `Stripe ${STRIPE_MODE.toUpperCase()} mode`}`);
  if (STRIPE_SECRET_KEY) console.log(`              Tax: ${STRIPE_TAX ? 'Stripe Tax on' + (STRIPE_TAX_CODE ? ` (${STRIPE_TAX_CODE})` : '') : 'off (STRIPE_TAX not set)'} · balances billed as Stripe invoices`);
  if (STRIPE_SECRET_KEY && !STRIPE_WEBHOOK_SECRET) console.log('              ! STRIPE_WEBHOOK_SECRET not set: payments are still recorded when buyers return to the site,\n                but refunds, async payments and abandoned checkouts won\'t sync. Locally: stripe listen --forward-to localhost:' + PORT + '/api/stripe/webhook');
});
