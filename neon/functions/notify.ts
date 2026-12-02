/**
 * Microsoft Teams notifications for saved form submissions.
 *
 * Posts an Adaptive Card to a Teams channel through a **Workflows** webhook
 * ("Post to a channel when a webhook request is received"). The old Office 365
 * "Incoming Webhook" connectors are retired; their URLs accept the same payload
 * while they still work.
 *
 * No dependencies and only type annotations, so Node can run this file
 * directly (scripts/teams-test.mjs) and esbuild bundles it into leads.ts.
 */

type Row = Record<string, unknown>;
type Fact = [label: string, value: unknown];

interface CardDef {
  /** Card heading, e.g. "🆕 New consultation request". */
  title: string;
  facts(row: Row): Fact[];
  /** Optional free text shown under the facts (e.g. the visitor's message). */
  text?(row: Row): unknown;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Plain, short, safe text for the card. Square brackets are removed so a
 * visitor can't plant a disguised Markdown link like [Click me](evil.example).
 */
function clean(v: unknown, max: number): string {
  if (v === undefined || v === null || v === '') return '';
  const s = (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v))
    .replace(/[[\]]/g, '')
    .replace(/\r\n?/g, '\n')
    .trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function utmFact(row: Row): Fact {
  const parts = [row.utm_source, row.utm_medium, row.utm_campaign].filter(Boolean);
  return ['Campaign', parts.join(' / ')];
}

function phoneWithCode(row: Row): string {
  const phone = clean(row.phone, 40);
  const cc = clean(row.country_code, 10);
  if (!phone) return '';
  return cc && !phone.startsWith('+') ? `${cc} ${phone}` : phone;
}

// ── One card per table ───────────────────────────────────────────────────────

export const CARDS: Record<string, CardDef> = {
  consultation_leads: {
    title: '🆕 New consultation request',
    facts: (r) => [
      ['Name', r.name],
      ['Email', r.email],
      ['Phone', r.phone_full || phoneWithCode(r)],
      ['Company', r.company],
      ['Country', r.country],
      ['Service', r.service],
      utmFact(r),
    ],
    text: (r) => r.message,
  },
  partner_applications: {
    title: '🤝 New partner application',
    facts: (r) => [
      ['Name', r.full_name],
      ['Email', r.email],
      ['Company', r.company],
      ['Website', r.website],
      ['Partner type', r.partner_type],
      ['Registering a client', r.has_deal],
      ['Client company', r.has_deal ? r.client_company : ''],
      ['Client website', r.has_deal ? r.client_website : ''],
      ['Client knows', r.has_deal ? r.client_aware : ''],
      utmFact(r),
    ],
    text: (r) => (r.has_deal && r.client_need ? `Client need: ${r.client_need}` : ''),
  },
  claude_consultation_leads: {
    title: '🧠 New Claude consultation request',
    facts: (r) => [
      ['Name', r.full_name],
      ['Email', r.email],
      ['Phone', phoneWithCode(r)],
      ['Company', r.company],
      ['Needs help with', r.need],
      utmFact(r),
    ],
  },
  webinar_registrations: {
    title: '🎥 New webinar registration',
    facts: (r) => [
      ['Name', r.name],
      ['Email', r.email],
      ['Phone', r.phone],
      ['Webinar', r.webinar],
      utmFact(r),
    ],
  },
  masterclass_registrations: {
    title: '🎓 New masterclass registration',
    facts: (r) => [
      ['Name', r.name],
      ['Email', r.email],
      ['Phone', r.phone],
      ['Payment', 'Sent to Razorpay, not confirmed yet'],
      utmFact(r),
    ],
  },
  playbook_downloads: {
    title: '📘 Sales playbook downloaded',
    facts: (r) => [
      ['Name', r.name],
      ['Email', r.email],
      ['Phone', r.phone],
      utmFact(r),
      ['Ad click', r.gclid ? 'Google Ads' : r.fbclid ? 'Meta Ads' : ''],
    ],
  },
  utm_visits: {
    title: '📈 UTM-tagged visit (CCAF page)',
    facts: (r) => [
      ['Source', r.utm_source],
      ['Medium', r.utm_medium],
      ['Campaign', r.utm_campaign],
      ['Content', r.utm_content],
      ['Term', r.utm_term],
      ['Referrer', r.referrer],
    ],
  },
};

// ── Payload ──────────────────────────────────────────────────────────────────

export interface NotifyInput {
  table: string;
  row: Row;
  id?: string | null;
  when?: Date;
  timeZone?: string;
}

/** Teams webhook body: a message with one Adaptive Card attachment. Null for unknown tables. */
export function buildTeamsPayload({ table, row, id, when = new Date(), timeZone = 'Asia/Kolkata' }: NotifyInput) {
  const def = CARDS[table];
  if (!def) return null;

  // e.g. "2 Dec 2026, 1:07 pm IST". (dateStyle/timeStyle can't be combined
  // with timeZoneName, so the parts are listed explicitly.)
  let time: string;
  try {
    time = new Intl.DateTimeFormat('en-IN', {
      day: 'numeric', month: 'short', year: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'short',
    }).format(when);
  } catch {
    time = when.toISOString();
  }

  const facts = def
    .facts(row)
    .map(([title, value]) => ({ title, value: clean(value, 300) }))
    .filter((f) => f.value);

  // Teams needs a blank line between lines for a visible line break.
  const text = def.text ? clean(def.text(row), 1500).replace(/\n+/g, '\n\n') : '';
  const pageUrl = clean(row.page_url, 2000);

  const body: unknown[] = [
    { type: 'TextBlock', text: def.title, weight: 'Bolder', size: 'Medium', wrap: true },
    { type: 'TextBlock', text: `growwstacks.com · ${time}`, isSubtle: true, spacing: 'None', wrap: true },
    { type: 'FactSet', facts },
  ];
  if (text) body.push({ type: 'TextBlock', text, wrap: true, spacing: 'Medium' });
  body.push({
    type: 'TextBlock',
    text: `Saved to ${table}${id ? ` · id ${id}` : ''}`,
    isSubtle: true, size: 'Small', wrap: true, spacing: 'Medium',
  });

  const actions: unknown[] = [];
  if (/^https?:\/\//i.test(pageUrl)) {
    actions.push({ type: 'Action.OpenUrl', title: 'Open form page', url: pageUrl });
  }

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          msteams: { width: 'Full' },
          body,
          ...(actions.length ? { actions } : {}),
        },
      },
    ],
  };
}

/** POST the payload. Never throws; returns whether Teams accepted it (2xx). */
export async function postToTeams(
  webhookUrl: string,
  payload: unknown,
  timeoutMs = 5000,
): Promise<{ ok: boolean; status: number; error?: string }> {
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) return { ok: true, status: res.status };
    const detail = (await res.text().catch(() => '')).slice(0, 300);
    return { ok: false, status: res.status, error: detail };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : String(err) };
  }
}
