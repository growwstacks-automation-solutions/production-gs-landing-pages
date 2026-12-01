-- ============================================================================
-- 001_create_consultation_leads.sql
-- Stores every "Book a Free Automation Audit" submission from the shared
-- consult form (_shared/components/consult-section.html).
--
-- Written by the Neon Function in neon/functions/leads.ts. Safe to re-run:
-- every statement is idempotent.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.consultation_leads (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at        timestamptz NOT NULL DEFAULT now(),   -- server receive time
  updated_at        timestamptz NOT NULL DEFAULT now(),

  -- What kind of lead / where it came from
  type              text        NOT NULL DEFAULT 'consultation',
  source            text        NOT NULL DEFAULT 'website_form',

  -- Contact details (form field names kept as-is)
  name              text        NOT NULL,
  email             text        NOT NULL,
  company           text,
  country_code      text,                    -- e.g. '+1'
  phone             text        NOT NULL,    -- as typed, without the dial code
  phone_full        text,                    -- '+1 555 123 4567'
  country           text,                    -- 'United States'
  country_iso       text,                    -- 'US'

  -- What they want
  service           text,                    -- select value, e.g. 'ai-agents'
  message           text,

  -- Page context
  page_url          text,
  page_title        text,
  referrer          text,
  submitted_at      timestamptz,             -- browser clock (may be wrong; created_at is authoritative)

  -- Request metadata
  ip_address        inet,
  user_agent        text,
  captcha_verified  boolean     NOT NULL DEFAULT false,

  -- Sales pipeline (edit these by hand / from your CRM sync)
  status            text        NOT NULL DEFAULT 'new',
  notes             text,

  -- Full original payload, so a new form field is never lost
  raw               jsonb       NOT NULL DEFAULT '{}'::jsonb,

  CONSTRAINT consultation_leads_status_chk
    CHECK (status IN ('new', 'contacted', 'qualified', 'proposal', 'won', 'lost', 'spam')),
  CONSTRAINT consultation_leads_name_len_chk    CHECK (char_length(name)  BETWEEN 1 AND 200),
  CONSTRAINT consultation_leads_email_len_chk   CHECK (char_length(email) BETWEEN 3 AND 254),
  CONSTRAINT consultation_leads_message_len_chk CHECK (message IS NULL OR char_length(message) <= 5000)
);

COMMENT ON TABLE public.consultation_leads IS
  'Website consultation / audit leads. Inserted by the Neon Function "leads".';

-- Newest-first listing, lookups by email, pipeline views
CREATE INDEX IF NOT EXISTS consultation_leads_created_at_idx
  ON public.consultation_leads (created_at DESC);
CREATE INDEX IF NOT EXISTS consultation_leads_email_idx
  ON public.consultation_leads (lower(email));
CREATE INDEX IF NOT EXISTS consultation_leads_status_idx
  ON public.consultation_leads (status, created_at DESC);

-- Keep updated_at current when you change status / notes
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS consultation_leads_set_updated_at ON public.consultation_leads;
CREATE TRIGGER consultation_leads_set_updated_at
  BEFORE UPDATE ON public.consultation_leads
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMIT;
