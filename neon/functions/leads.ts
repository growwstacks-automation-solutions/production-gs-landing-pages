/**
 * Neon Function "leads": receives the website consult form and stores it in
 * Postgres (table public.consultation_leads, see ../migrations/).
 *
 * Request:  POST <invocation_url>  (Content-Type: application/json)
 *           Body = the consult form fields + `turnstile_token`.
 * Response: 201 { ok: true, id }                  lead saved
 *           400 { ok: false, error: 'validation', fields: [...] }
 *           403 { ok: false, error: 'captcha' }   Turnstile failed / missing
 *           403 { ok: false, error: 'origin' }    called from a site not on the allowlist
 *           500 { ok: false, error: 'server' }    DB problem (browser shows an error, visitor can retry)
 *
 * Environment (set with `neon functions deploy ... --env KEY=VALUE`):
 *   DATABASE_URL          injected by Neon automatically. Don't set it.
 *   TURNSTILE_SECRET_KEY  Cloudflare Turnstile secret for site key 0x4AAAAAADAAC9DrudJi3uS7.
 *                         When set, every submission must carry a valid token.
 *   ALLOWED_ORIGINS       Comma list. Default: https://growwstacks.com,https://www.growwstacks.com
 *                         Supports a leading wildcard, e.g. https://*.pages.dev
 */
import { attachDatabasePool } from '@neon/functions';
import { Pool } from 'pg';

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

if (!TURNSTILE_SECRET) {
  console.warn('[leads] TURNSTILE_SECRET_KEY is not set: submissions are NOT captcha-verified.');
}

// ── Helpers ──────────────────────────────────────────────────────────────────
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

function clientIp(req: Request): string | null {
  const xff = req.headers.get('x-forwarded-for');
  const ip = (xff ? xff.split(',')[0] : req.headers.get('x-real-ip') ?? '').trim();
  // Only keep things Postgres `inet` will accept
  return /^[0-9a-fA-F:.]{3,45}$/.test(ip) ? ip : null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-zA-Z]{2,}$/;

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

// ── Handler ──────────────────────────────────────────────────────────────────
const handler = {
  async fetch(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');

    // Browsers send Origin on cross-site POSTs. Refuse other websites.
    // (Requests with no Origin, e.g. curl, still need a valid captcha token.)
    if (origin && !originAllowed(origin)) {
      return json({ ok: false, error: 'origin' }, 403, null);
    }

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (req.method === 'GET') {
      return json({ ok: true, service: 'leads' }, 200, origin); // health check
    }
    if (req.method !== 'POST') {
      return json({ ok: false, error: 'method' }, 405, origin);
    }

    // ── Parse body ──
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return json({ ok: false, error: 'too_large' }, 413, origin);
    }
    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      return json({ ok: false, error: 'bad_json' }, 400, origin);
    }

    const ip = clientIp(req);

    // ── Captcha (server-side, the token is single-use) ──
    const token = str(body.turnstile_token ?? body['cf-turnstile-response'], 4096);
    let captchaVerified = false;
    if (TURNSTILE_SECRET) {
      if (!token || !(await verifyTurnstile(token, ip))) {
        return json({ ok: false, error: 'captcha' }, 403, origin);
      }
      captchaVerified = true;
    }

    // ── Validate ──
    const lead = {
      type: str(body.type, 50) ?? 'consultation',
      source: str(body.source, 50) ?? 'website_form',
      name: str(body.name, 200),
      email: str(body.email, 254)?.toLowerCase() ?? null,
      company: str(body.company, 200),
      country_code: str(body.country_code, 10),
      phone: str(body.phone, 40),
      phone_full: str(body.phone_full, 60),
      country: str(body.country, 100),
      country_iso: str(body.country_iso, 2)?.toUpperCase() ?? null,
      service: str(body.service, 100),
      message: str(body.message, 5000),
      page_url: str(body.page_url, 2000),
      page_title: str(body.page_title, 300),
      referrer: str(body.referrer, 2000),
      submitted_at: str(body.submitted_at, 40),
    };

    const bad: string[] = [];
    if (!lead.name || lead.name.length < 2) bad.push('name');
    if (!lead.email || !EMAIL_RE.test(lead.email)) bad.push('email');
    const digits = (lead.phone ?? '').replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) bad.push('phone');
    if (bad.length) {
      return json({ ok: false, error: 'validation', fields: bad }, 400, origin);
    }
    // Ignore a nonsense browser timestamp rather than failing the insert
    if (lead.submitted_at && Number.isNaN(Date.parse(lead.submitted_at))) lead.submitted_at = null;

    // Keep everything except the captcha token in `raw`
    const raw = { ...body };
    delete raw.turnstile_token;
    delete raw['cf-turnstile-response'];

    // ── Insert ──
    let id: string;
    try {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO public.consultation_leads
           (type, source, name, email, company, country_code, phone, phone_full,
            country, country_iso, service, message, page_url, page_title, referrer,
            submitted_at, ip_address, user_agent, captcha_verified, raw)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         RETURNING id`,
        [
          lead.type, lead.source, lead.name, lead.email, lead.company, lead.country_code,
          lead.phone, lead.phone_full, lead.country, lead.country_iso, lead.service,
          lead.message, lead.page_url, lead.page_title, lead.referrer, lead.submitted_at,
          ip, str(req.headers.get('user-agent'), 500), captchaVerified, JSON.stringify(raw),
        ],
      );
      id = rows[0].id;
    } catch (err) {
      console.error('[leads] insert failed', err);
      return json({ ok: false, error: 'server' }, 500, origin);
    }

    return json({ ok: true, id }, 201, origin);
  },
};

export default handler;
