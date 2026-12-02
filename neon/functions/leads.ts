/**
 * Neon Function "leads": receives every website form and stores each one in
 * its own Postgres table (see ../migrations/).
 *
 *   POST /                      consult form (all pages)    → consultation_leads        (Turnstile)
 *   POST /consultation          same as /
 *   POST /partner               /partners/                  → partner_applications      (Turnstile)
 *   POST /claude-consultation   /services/claude-consultation → claude_consultation_leads (honeypot + rate limit)
 *   POST /webinar               /hfhhgh_webinar             → webinar_registrations     (honeypot + rate limit)
 *   POST /masterclass           /masterclass/               → masterclass_registrations (honeypot + rate limit)
 *   POST /playbook              /sales-playbook/            → playbook_downloads        (honeypot + rate limit)
 *   POST /utm-visit             /jdjdfjdhf_ccaf/ page load  → utm_visits                (rate limit)
 *
 * Body: JSON (Content-Type application/json or text/plain; text/plain lets
 * fire-and-forget `keepalive` requests skip the CORS preflight).
 *
 * Responses: 201 { ok: true, id }
 *            400 { ok: false, error: 'validation', fields: [...] } | 'bad_json'
 *            403 { ok: false, error: 'captcha' | 'origin' }
 *            404 { ok: false, error: 'not_found' }        unknown path
 *            429 { ok: false, error: 'rate_limited' }
 *            500 { ok: false, error: 'server' }
 * A filled honeypot gets a fake 201 { ok: true, id: null } and nothing is saved.
 *
 * Environment (set with `neon functions deploy ... --env KEY=VALUE`):
 *   DATABASE_URL          injected by Neon automatically. Don't set it.
 *   TURNSTILE_SECRET_KEY  Cloudflare Turnstile secret for site key 0x4AAAAAADAAC9DrudJi3uS7.
 *                         When set, the Turnstile-protected forms must carry a valid token.
 *   ALLOWED_ORIGINS       Comma list. Default: https://growwstacks.com,https://www.growwstacks.com
 *                         Supports a leading wildcard, e.g. https://*.pages.dev
 *   TEAMS_WEBHOOK_URL     Optional. Teams Workflows webhook: every saved submission is
 *                         posted to that channel as a card (see notify.ts).
 *   TEAMS_NOTIFY_UTM_VISITS  'true' to also post UTM visits (off by default: they fire
 *                         on every ad click, not on a form submit).
 *   TEAMS_TIMEZONE        Time zone shown on cards. Default Asia/Kolkata.
 *
 * All of these live in neon/.env (see .env.example); `npm run deploy` sends them.
 */
import { attachDatabasePool } from '@neon/functions';
import { Pool } from 'pg';
import { buildTeamsPayload, postToTeams } from './notify.ts';

// ── Setup (runs once per isolate) ────────────────────────────────────────────
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
attachDatabasePool(pool);

const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET_KEY ?? '';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ??
  'https://growwstacks.com,https://www.growwstacks.com')
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean);

const MAX_BODY_BYTES = 32 * 1024;
/** Hidden field on the no-captcha forms. Humans never see it; bots fill it. */
const HONEYPOT_FIELD = 'hp_website';

const TEAMS_WEBHOOK_URL = process.env.TEAMS_WEBHOOK_URL ?? '';
const TEAMS_NOTIFY_UTM_VISITS = (process.env.TEAMS_NOTIFY_UTM_VISITS ?? '').toLowerCase() === 'true';
const TEAMS_TIMEZONE = process.env.TEAMS_TIMEZONE || 'Asia/Kolkata';

if (!TURNSTILE_SECRET) {
  console.warn('[leads] TURNSTILE_SECRET_KEY is not set: submissions are NOT captcha-verified.');
}
if (!TEAMS_WEBHOOK_URL) {
  console.warn('[leads] TEAMS_WEBHOOK_URL is not set: no Teams notifications.');
}

/**
 * Post a saved submission to Teams. Called after the INSERT succeeded; a Teams
 * failure is only logged. It never fails the request, and the lead is already saved.
 */
async function notifyTeams(table: string, row: Row, id: string): Promise<void> {
  if (!TEAMS_WEBHOOK_URL) return;
  if (table === 'utm_visits' && !TEAMS_NOTIFY_UTM_VISITS) return;
  const payload = buildTeamsPayload({ table, row, id, timeZone: TEAMS_TIMEZONE });
  if (!payload) return;
  const res = await postToTeams(TEAMS_WEBHOOK_URL, payload, 4000);
  if (!res.ok) console.error('[leads] teams notify failed', table, id, res.status, res.error);
}

// ── Helpers ──────────────────────────────────────────────────────────────────
type Body = Record<string, unknown>;
type Row = Record<string, string | boolean | null>;

function originAllowed(origin: string): boolean {
  return ALLOWED_ORIGINS.some((rule) => {
    if (rule === '*') return true;
    if (rule.includes('://*.')) {
      const [scheme, host] = rule.split('://*.');
      return origin.startsWith(scheme + '://') && origin.endsWith('.' + host);
    }
    return rule === origin;
  });
}

function corsHeaders(origin: string | null): Record<string, string> {
  const h: Record<string, string> = { Vary: 'Origin' };
  if (origin && originAllowed(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'content-type';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

function json(body: unknown, status: number, origin: string | null): Response {
  return Response.json(body, { status, headers: corsHeaders(origin) });
}

/** Trimmed string or null; clipped to `max` chars. */
function str(v: unknown, max: number): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

/** Lower-cased email or null. */
function email(v: unknown): string | null {
  return str(v, 254)?.toLowerCase() ?? null;
}

/** 'yes' / true / 'true' / 'on' → true. */
function yes(v: unknown): boolean {
  return v === true || ['yes', 'true', 'on', '1'].includes(String(v ?? '').toLowerCase());
}

/** ISO timestamp from the browser, or null if missing / unparseable. */
function ts(v: unknown): string | null {
  const s = str(v, 40);
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
}

function utm(b: Body): Row {
  return {
    utm_source: str(b.utm_source, 200),
    utm_medium: str(b.utm_medium, 200),
    utm_campaign: str(b.utm_campaign, 200),
    utm_content: str(b.utm_content, 200),
    utm_term: str(b.utm_term, 200),
  };
}

// The same rules run in every form's browser code; these are the final guard.
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[a-zA-Z]{2,}$/;
const TWO_LETTERS_RE = /\p{L}.*\p{L}/u; // any language
const PHONE_CHARS_RE = /^[0-9+\-().\s]+$/;

/** At least 2 characters including 2 letters: rejects '', '   ', 'J', '12345'. */
function checkName(v: string | null, field: string, bad: string[]) {
  if (!v || v.length < 2 || !TWO_LETTERS_RE.test(v)) bad.push(field);
}
function checkEmail(v: string | null, bad: string[]) {
  if (!v || !EMAIL_RE.test(v)) bad.push('email');
}
/** Only phone characters, 7-15 actual digits: rejects '----------', 'abc', '12345'. */
function checkPhone(v: string | null, bad: string[]) {
  const digits = (v ?? '').replace(/\D/g, '');
  if (!v || !PHONE_CHARS_RE.test(v) || digits.length < 7 || digits.length > 15) bad.push('phone');
}
/** Required free-text / select value (str() already turned blank/whitespace into null). */
function checkRequired(v: string | boolean | null, field: string, bad: string[]) {
  if (v === null || v === false || v === '') bad.push(field);
}

function clientIp(req: Request): string | null {
  const xff = req.headers.get('x-forwarded-for');
  const ip = (xff ? xff.split(',')[0] : req.headers.get('x-real-ip') ?? '').trim();
  // Only keep things Postgres `inet` will accept
  return /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : null;
}

async function verifyTurnstile(token: string, ip: string | null): Promise<boolean> {
  const body = new URLSearchParams({ secret: TURNSTILE_SECRET, response: token });
  if (ip) body.set('remoteip', ip);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()) as { success?: boolean; 'error-codes'?: string[] };
    if (!data.success) console.warn('[leads] turnstile rejected', data['error-codes']);
    return data.success === true;
  } catch (err) {
    console.error('[leads] turnstile verify error', err);
    return false;
  }
}

// ── Forms ────────────────────────────────────────────────────────────────────
interface FormDef {
  /** Table in schema public. Constant from this file, never from the request. */
  table: string;
  /** 'captcha' = Turnstile token required (when the secret is set). */
  protection: 'captcha' | 'honeypot' | 'none';
  /** Max rows per IP per window, checked against the table itself. */
  rateLimit?: { max: number; minutes: number };
  /** Table has a captcha_verified column. */
  captchaColumn?: boolean;
  build(b: Body): { row: Row; bad: string[] };
}

const consultation: FormDef = {
  table: 'consultation_leads',
  protection: 'captcha',
  captchaColumn: true,
  build(b) {
    const row: Row = {
      type: str(b.type, 50) ?? 'consultation',
      source: str(b.source, 50) ?? 'website_form',
      name: str(b.name, 200),
      email: email(b.email),
      company: str(b.company, 200),
      country_code: str(b.country_code, 10),
      phone: str(b.phone, 40),
      phone_full: str(b.phone_full, 60),
      country: str(b.country, 100),
      country_iso: str(b.country_iso, 2)?.toUpperCase() ?? null,
      service: str(b.service, 100),
      message: str(b.message, 5000),
      page_url: str(b.page_url, 2000),
      page_title: str(b.page_title, 300),
      referrer: str(b.referrer, 2000),
      submitted_at: ts(b.submitted_at),
    };
    const bad: string[] = [];
    checkName(row.name as string | null, 'name', bad);
    checkEmail(row.email as string | null, bad);
    checkPhone(row.phone as string | null, bad);
    checkRequired(row.service, 'service', bad);
    return { row, bad };
  },
};

const FORMS: Record<string, FormDef> = {
  '/': consultation,
  '/consultation': consultation,

  '/partner': {
    table: 'partner_applications',
    protection: 'captcha',
    captchaColumn: true,
    build(b) {
      const hasDeal = yes(b.hasDeal);
      const row: Row = {
        full_name: str(b.fullName ?? b.name, 200),
        email: email(b.email),
        company: str(b.company, 200),
        website: str(b.website, 500),
        partner_type: str(b.partnerType, 50),
        has_deal: hasDeal,
        client_company: hasDeal ? str(b.clientCompany, 200) : null,
        client_website: hasDeal ? str(b.clientWebsite, 500) : null,
        client_need: hasDeal ? str(b.clientNeed, 2000) : null,
        client_aware: hasDeal && yes(b.clientAware),
        consent: yes(b.consent),
        page_url: str(b.page_url, 2000),
        referrer: str(b.referrer, 2000),
        ...utm(b),
        submitted_at: ts(b.submitted_at ?? b.submittedAt),
      };
      const bad: string[] = [];
      checkName(row.full_name as string | null, 'fullName', bad);
      checkEmail(row.email as string | null, bad);
      checkRequired(row.company, 'company', bad);
      checkRequired(row.website, 'website', bad);
      checkRequired(row.partner_type, 'partnerType', bad);
      checkRequired(row.consent, 'consent', bad);
      if (hasDeal) checkRequired(row.client_company, 'clientCompany', bad);
      return { row, bad };
    },
  },

  '/claude-consultation': {
    table: 'claude_consultation_leads',
    protection: 'honeypot',
    rateLimit: { max: 5, minutes: 10 },
    build(b) {
      const row: Row = {
        full_name: str(b.full_name ?? b.name, 200),
        email: email(b.email),
        country_code: str(b.country_code, 10),
        phone: str(b.phone, 40),
        company: str(b.company, 200),
        need: str(b.need, 100),
        page_url: str(b.page_url, 2000),
        referrer: str(b.referrer, 2000),
        ...utm(b),
        submitted_at: ts(b.submitted_at),
      };
      const bad: string[] = [];
      checkName(row.full_name as string | null, 'full_name', bad);
      checkEmail(row.email as string | null, bad);
      checkPhone(row.phone as string | null, bad);
      checkRequired(row.company, 'company', bad);
      checkRequired(row.need, 'need', bad);
      return { row, bad };
    },
  },

  '/webinar': {
    table: 'webinar_registrations',
    protection: 'honeypot',
    rateLimit: { max: 5, minutes: 10 },
    build(b) {
      const row: Row = {
        name: str(b.name, 200),
        email: email(b.email),
        phone: str(b.phone, 40),
        webinar: str(b.webinar, 200),
        // The page historically sent its URL as `source`
        page_url: str(b.page_url ?? b.source, 2000),
        referrer: str(b.referrer, 2000),
        ...utm(b),
        submitted_at: ts(b.submitted_at),
      };
      const bad: string[] = [];
      checkName(row.name as string | null, 'name', bad);
      checkEmail(row.email as string | null, bad);
      checkPhone(row.phone as string | null, bad);
      return { row, bad };
    },
  },

  '/masterclass': {
    table: 'masterclass_registrations',
    protection: 'honeypot',
    rateLimit: { max: 5, minutes: 10 },
    build(b) {
      const row: Row = {
        name: str(b.name, 200),
        email: email(b.email),
        phone: str(b.phone, 40),
        source: str(b.source, 200),
        page_url: str(b.page_url, 2000),
        referrer: str(b.referrer, 2000),
        ...utm(b),
        submitted_at: ts(b.submitted_at ?? b.createdAt),
      };
      const bad: string[] = [];
      checkName(row.name as string | null, 'name', bad);
      checkEmail(row.email as string | null, bad);
      checkPhone(row.phone as string | null, bad);
      return { row, bad };
    },
  },

  '/playbook': {
    table: 'playbook_downloads',
    protection: 'honeypot',
    rateLimit: { max: 5, minutes: 10 },
    build(b) {
      const row: Row = {
        name: str(b.name, 200),
        email: email(b.email),
        phone: str(b.phone, 40),
        source: str(b.source, 200),
        page_url: str(b.page_url, 2000),
        referrer: str(b.referrer, 2000),
        ...utm(b),
        gclid: str(b.gclid, 300),
        fbclid: str(b.fbclid, 300),
        submitted_at: ts(b.submitted_at ?? b.timestamp),
      };
      const bad: string[] = [];
      checkName(row.name as string | null, 'name', bad);
      checkEmail(row.email as string | null, bad);
      checkPhone(row.phone as string | null, bad);
      return { row, bad };
    },
  },

  '/utm-visit': {
    table: 'utm_visits',
    protection: 'none',
    rateLimit: { max: 30, minutes: 10 },
    build(b) {
      const row: Row = {
        ...utm(b),
        page_url: str(b.page_url, 2000),
        page_path: str(b.page_path, 500),
        referrer: str(b.referrer, 2000),
        submitted_at: ts(b.submitted_at ?? b.timestamp),
      };
      const bad: string[] = [];
      if (!row.utm_source && !row.utm_medium && !row.utm_campaign && !row.utm_content && !row.utm_term) {
        bad.push('utm');
      }
      return { row, bad };
    },
  },
};

async function overRateLimit(def: FormDef, ip: string | null): Promise<boolean> {
  if (!def.rateLimit || !ip) return false;
  try {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${def.table}
        WHERE ip_address = $1 AND created_at > now() - make_interval(mins => $2)`,
      [ip, def.rateLimit.minutes],
    );
    return rows[0].n >= def.rateLimit.max;
  } catch (err) {
    console.error('[leads] rate-limit check failed', def.table, err);
    return false; // never block a real visitor because the check itself failed
  }
}

// ── Handler ──────────────────────────────────────────────────────────────────
const handler = {
  async fetch(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');

    // Browsers send Origin on cross-site POSTs. Refuse other websites.
    if (origin && !originAllowed(origin)) {
      return json({ ok: false, error: 'origin' }, 403, null);
    }

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const path = new URL(req.url).pathname.replace(/\/+$/, '') || '/';

    if (req.method === 'GET') {
      // health check
      return json({ ok: true, service: 'leads', forms: Object.keys(FORMS) }, 200, origin);
    }
    if (req.method !== 'POST') {
      return json({ ok: false, error: 'method' }, 405, origin);
    }

    const def = FORMS[path];
    if (!def) {
      return json({ ok: false, error: 'not_found' }, 404, origin);
    }

    // ── Parse body ──
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return json({ ok: false, error: 'too_large' }, 413, origin);
    }
    let body: Body;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      body = parsed as Body;
    } catch {
      return json({ ok: false, error: 'bad_json' }, 400, origin);
    }

    const ip = clientIp(req);

    // ── Honeypot: pretend success so bots don't learn anything ──
    if (str(body[HONEYPOT_FIELD], 500)) {
      console.warn('[leads] honeypot filled, dropped', def.table);
      return json({ ok: true, id: null }, 201, origin);
    }

    // ── Captcha (server-side, the token is single-use) ──
    let captchaVerified = false;
    if (def.protection === 'captcha' && TURNSTILE_SECRET) {
      const token = str(body.turnstile_token ?? body['cf-turnstile-response'], 4096);
      if (!token || !(await verifyTurnstile(token, ip))) {
        return json({ ok: false, error: 'captcha' }, 403, origin);
      }
      captchaVerified = true;
    }

    // ── Validate ──
    const { row, bad } = def.build(body);
    if (bad.length) {
      return json({ ok: false, error: 'validation', fields: bad }, 400, origin);
    }

    // ── Rate limit ──
    if (await overRateLimit(def, ip)) {
      console.warn('[leads] rate limited', def.table, ip);
      return json({ ok: false, error: 'rate_limited' }, 429, origin);
    }

    // Keep everything except the captcha token / honeypot in `raw`
    const raw = { ...body };
    delete raw.turnstile_token;
    delete raw['cf-turnstile-response'];
    delete raw[HONEYPOT_FIELD];

    const full: Row = {
      ...row,
      ip_address: ip,
      user_agent: str(req.headers.get('user-agent'), 500),
      raw: JSON.stringify(raw),
    };
    if (def.captchaColumn) full.captcha_verified = captchaVerified;

    // ── Insert (column names come from FORMS, values are parameters) ──
    const cols = Object.keys(full);
    let id: string;
    try {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO public.${def.table} (${cols.join(', ')})
         VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')})
         RETURNING id`,
        cols.map((c) => full[c]),
      );
      id = rows[0].id;
    } catch (err) {
      console.error('[leads] insert failed', def.table, err);
      return json({ ok: false, error: 'server' }, 500, origin);
    }

    // ── Teams (only for rows that were actually saved; max ~4 s, never fails the request) ──
    try {
      await notifyTeams(def.table, row, id);
    } catch (err) {
      console.error('[leads] teams notify error', def.table, id, err);
    }

    return json({ ok: true, id }, 201, origin);
  },
};

export default handler;
