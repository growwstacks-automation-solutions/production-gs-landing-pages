-- ============================================================================
-- 002_create_form_tables.sql
-- One table per website form (001 created consultation_leads).
--
--   partner_applications       /partners/                       → POST <fn>/partner
--   claude_consultation_leads  /services/claude-consultation    → POST <fn>/claude-consultation
--   webinar_registrations      /hfhhgh_webinar                  → POST <fn>/webinar
--   masterclass_registrations  /masterclass/                    → POST <fn>/masterclass
--   playbook_downloads         /sales-playbook/                 → POST <fn>/playbook
--   utm_visits                 /jdjdfjdhf_ccaf/ (not a form: logs UTM-tagged visits)
--                                                               → POST <fn>/utm-visit
--
-- Written by the Neon Function "leads" (neon/functions/leads.ts).
-- Every table has: id, created_at, updated_at, page_url, referrer, utm_*,
-- submitted_at (browser clock), ip_address, user_agent, raw (full payload).
-- Lead tables also have status + notes for follow-up.
-- Requires 001 (it defines public.set_updated_at()). Safe to re-run.
-- ============================================================================

BEGIN;

-- ── Partner applications (/partners/, has Turnstile) ────────────────────────
CREATE TABLE IF NOT EXISTS public.partner_applications (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  full_name         text        NOT NULL,
  email             text        NOT NULL,
  company           text,
  website           text,                    -- website or LinkedIn
  partner_type      text,                    -- referral | reseller | strategic | not-sure
  has_deal          boolean     NOT NULL DEFAULT false,
  client_company    text,
  client_website    text,
  client_need       text,
  client_aware      boolean     NOT NULL DEFAULT false,
  consent           boolean     NOT NULL DEFAULT false,
  page_url          text,
  referrer          text,
  utm_source        text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  submitted_at      timestamptz,
  ip_address        inet,
  user_agent        text,
  captcha_verified  boolean     NOT NULL DEFAULT false,
  status            text        NOT NULL DEFAULT 'new',
  notes             text,
  raw               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT partner_applications_status_chk
    CHECK (status IN ('new', 'contacted', 'approved', 'rejected', 'spam'))
);

-- ── Claude consultation (/services/claude-consultation) ─────────────────────
CREATE TABLE IF NOT EXISTS public.claude_consultation_leads (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  full_name         text        NOT NULL,
  email             text        NOT NULL,
  country_code      text,                    -- e.g. '+1'
  phone             text        NOT NULL,
  company           text,
  need              text,                    -- new-build | claude-integration | existing-fix | not-sure
  page_url          text,
  referrer          text,
  utm_source        text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  submitted_at      timestamptz,
  ip_address        inet,
  user_agent        text,
  status            text        NOT NULL DEFAULT 'new',
  notes             text,
  raw               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT claude_consultation_leads_status_chk
    CHECK (status IN ('new', 'contacted', 'qualified', 'proposal', 'won', 'lost', 'spam'))
);

-- ── Webinar registrations (/hfhhgh_webinar) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.webinar_registrations (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  name              text        NOT NULL,
  email             text        NOT NULL,
  phone             text        NOT NULL,    -- with dial code, e.g. '+91 9876543210'
  webinar           text,                    -- webinar title, e.g. 'Master Claude in 3 Hours'
  page_url          text,
  referrer          text,
  utm_source        text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  submitted_at      timestamptz,
  ip_address        inet,
  user_agent        text,
  status            text        NOT NULL DEFAULT 'registered',
  notes             text,
  raw               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT webinar_registrations_status_chk
    CHECK (status IN ('registered', 'reminded', 'attended', 'no_show', 'spam'))
);

-- ── Masterclass registrations (/masterclass/, then Razorpay) ────────────────
CREATE TABLE IF NOT EXISTS public.masterclass_registrations (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  name              text        NOT NULL,
  email             text        NOT NULL,
  phone             text        NOT NULL,    -- 10 digits as typed (no dial code on this form)
  source            text,                    -- 'Automation Masterclass Landing Page'
  page_url          text,
  referrer          text,
  utm_source        text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  submitted_at      timestamptz,
  ip_address        inet,
  user_agent        text,
  status            text        NOT NULL DEFAULT 'registered',  -- set 'paid' after Razorpay confirms
  notes             text,
  raw               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT masterclass_registrations_status_chk
    CHECK (status IN ('registered', 'paid', 'attended', 'refunded', 'spam'))
);

-- ── Sales playbook downloads (/sales-playbook/) ─────────────────────────────
CREATE TABLE IF NOT EXISTS public.playbook_downloads (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  name              text        NOT NULL,
  email             text        NOT NULL,
  phone             text        NOT NULL,
  source            text,                    -- 'playbook-page'
  page_url          text,
  referrer          text,
  utm_source        text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  gclid             text,
  fbclid            text,
  submitted_at      timestamptz,
  ip_address        inet,
  user_agent        text,
  status            text        NOT NULL DEFAULT 'new',
  notes             text,
  raw               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT playbook_downloads_status_chk
    CHECK (status IN ('new', 'contacted', 'qualified', 'won', 'lost', 'spam'))
);

-- ── UTM visits (/jdjdfjdhf_ccaf/, fired on page load, not a form) ──────────
CREATE TABLE IF NOT EXISTS public.utm_visits (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  utm_source        text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
  page_url          text,
  page_path         text,
  referrer          text,
  submitted_at      timestamptz,             -- browser clock ('timestamp' in the payload)
  ip_address        inet,
  user_agent        text,
  raw               jsonb       NOT NULL DEFAULT '{}'::jsonb
);

-- ── Indexes + updated_at triggers (same for every table) ────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'partner_applications', 'claude_consultation_leads', 'webinar_registrations',
    'masterclass_registrations', 'playbook_downloads', 'utm_visits'
  ] LOOP
    -- newest first
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (created_at DESC)', t || '_created_at_idx', t);
    -- per-IP rate limiting in the function
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (ip_address, created_at DESC)', t || '_ip_idx', t);
    -- keep updated_at current
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_set_updated_at', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()', t || '_set_updated_at', t);
  END LOOP;

  -- lookups by email on the lead tables
  FOREACH t IN ARRAY ARRAY[
    'partner_applications', 'claude_consultation_leads', 'webinar_registrations',
    'masterclass_registrations', 'playbook_downloads'
  ] LOOP
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (lower(email))', t || '_email_idx', t);
  END LOOP;
END
$$;

COMMENT ON TABLE public.partner_applications      IS 'Website /partners/ applications. Inserted by Neon Function "leads" (/partner).';
COMMENT ON TABLE public.claude_consultation_leads IS 'Website /services/claude-consultation leads. Inserted by Neon Function "leads" (/claude-consultation).';
COMMENT ON TABLE public.webinar_registrations     IS 'Website webinar registrations. Inserted by Neon Function "leads" (/webinar).';
COMMENT ON TABLE public.masterclass_registrations IS 'Website /masterclass/ registrations. Inserted by Neon Function "leads" (/masterclass).';
COMMENT ON TABLE public.playbook_downloads        IS 'Website /sales-playbook/ downloads. Inserted by Neon Function "leads" (/playbook).';
COMMENT ON TABLE public.utm_visits                IS 'UTM-tagged visits to /jdjdfjdhf_ccaf/. Inserted by Neon Function "leads" (/utm-visit).';

COMMIT;
