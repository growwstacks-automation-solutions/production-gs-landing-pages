# Neon leads backend

Every form on the website saves straight into its own Neon Postgres table
through one Neon Function, `leads`. Nothing goes to Make any more. This folder
is **not** part of the static site: `_redirects` and `robots.txt` keep
`/neon/*` off the public site, and nothing here is deployed by Cloudflare Pages.

| Form (page) | Function path | Table | Spam protection |
|---|---|---|---|
| Consult form (shared component, ~12.7k pages) | `/` (or `/consultation`) | `consultation_leads` | Turnstile |
| Partner application (`/partners/`) | `/partner` | `partner_applications` | Turnstile |
| Claude consultation (`/services/claude-consultation`) | `/claude-consultation` | `claude_consultation_leads` | honeypot + 5 per IP per 10 min |
| Webinar (`/hfhhgh_webinar`) | `/webinar` | `webinar_registrations` | honeypot + 5 per IP per 10 min |
| Masterclass (`/masterclass/`) | `/masterclass` | `masterclass_registrations` | honeypot + 5 per IP per 10 min |
| Sales playbook (`/sales-playbook/`) | `/playbook` | `playbook_downloads` | honeypot + 5 per IP per 10 min |
| CCAF UTM tracker (`/jdjdfjdhf_ccaf/`, page load) | `/utm-visit` | `utm_visits` | 30 per IP per 10 min |

```
browser form
   │  POST JSON  (+ turnstile_token  or  hp_website honeypot)
   ▼
Neon Function "leads"  (functions/leads.ts)
   ├─ checks Origin against ALLOWED_ORIGINS
   ├─ picks the form by URL path (unknown path → 404)
   ├─ honeypot filled → fake success, nothing saved
   ├─ Turnstile forms: verifies the token with Cloudflare (server-side)
   ├─ validates the fields
   ├─ no-captcha forms: per-IP rate limit (429)
   └─ INSERT INTO public.<that form's table>
```

The honeypot is a hidden `hp_website` field: people never see it, bots fill it
in. Every table keeps the full original submission in `raw` (minus the captcha
token and honeypot), so a new form field is never lost.

| File | What it is |
|---|---|
| `migrations/001_create_consultation_leads.sql` | `consultation_leads` + the shared `set_updated_at()` trigger function. |
| `migrations/002_create_form_tables.sql` | The other six tables, their indexes and triggers. Needs 001. |
| `functions/leads.ts` | The function. `DATABASE_URL` is injected by Neon. |
| `package.json` | `pg` + `@neon/functions` (bundled by the Neon CLI at deploy). |

**Function URL:** `https://br-quiet-hat-a1jjxeyn-leads.compute.c-1.ap-southeast-1.aws.neon.tech/`
(project `grok-bot-team-infra`, branch `production`). It's set in
`SITE.leadsApiUrl` **and** hardcoded as a fallback in every form, because
browsers cache `site-config.js` for 31 days. If the URL ever changes, search
the repo for `br-quiet-hat-a1jjxeyn` and replace it everywhere.

## Adding a new form

1. Add a table in a new `migrations/00N_….sql` (copy one from 002).
2. Add an entry to `FORMS` in `functions/leads.ts` (path, table, protection, `build()`).
3. Run the migration, then redeploy the function: `neon functions deploy leads --src functions/leads.ts`.
4. In the page, POST JSON to `<function URL>/<path>`. Add the hidden `hp_website`
   field (copy it from any form) unless the form uses Turnstile.

---

## One-time setup

### 1. Pick the Neon project

Functions only run in **AWS US East (Ohio / N. Virginia), Europe (Frankfurt) or
Asia Pacific (Singapore)**. Use an existing project in one of those regions, or
create a dedicated one, e.g. `growwstacks-website`. Note its **project id**.

### 2. Create the tables

Run the migrations **in order** (001, then 002). Either:

- **Neon Console** → your project → **SQL Editor** → paste each file → **Run**; or
- **psql**: `psql "<connection string>" -f migrations/001_create_consultation_leads.sql`
  (then the same for 002).

Both are safe to re-run. Check it worked:

```sql
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name IN
  ('consultation_leads','partner_applications','claude_consultation_leads',
   'webinar_registrations','masterclass_registrations','playbook_downloads','utm_visits');
-- → 7 rows
```

### 3. Install the CLI and link this folder

```powershell
npm install -g neon@latest
neon auth                      # opens the browser to sign in
cd neon                        # this folder
npm install
neon link                      # choose the project from step 1 and its main branch
```

`neon link` writes `.neon` and `.env` here; both are git-ignored.

### 4. Get the Turnstile secret key

Cloudflare dashboard → **Turnstile** → the widget whose site key is
`0x4AAAAAADAAC9DrudJi3uS7` → **Settings** → copy the **Secret key**. It's the
same secret the old Google Apps Script verifier uses.

### 5. Deploy

PowerShell (one command; backticks continue the line):

```powershell
neon functions deploy leads --src functions/leads.ts `
  --env TURNSTILE_SECRET_KEY=<secret from step 4> `
  --env ALLOWED_ORIGINS="https://growwstacks.com,https://www.growwstacks.com"
```

- `TURNSTILE_SECRET_KEY`: without it the function accepts submissions with no
  captcha check (it logs a warning). Always set it in production.
- `ALLOWED_ORIGINS`: add your Cloudflare Pages preview domain if you test
  there, e.g. `https://*.<your-pages-project>.pages.dev`.

Environment variables persist across deploys. To change one, redeploy with just
that flag. To remove one, pass it empty, e.g. `--env ALLOWED_ORIGINS=`.

### 6. Get the URL and smoke-test it

```powershell
neon functions get leads       # copy the URL (invocation_url)
curl.exe https://<invocation_url>                     # → {"ok":true,"service":"leads","forms":[...]}
curl.exe -X POST https://<invocation_url> -H "content-type: application/json" `
  -d '{\"name\":\"Test\",\"email\":\"t@example.com\",\"phone\":\"5551234567\"}'
# → 403 {"ok":false,"error":"captcha"}   (correct: no token)
```

### 7. Switch the website over

In `_shared/site-config.js` set:

```js
leadsApiUrl: 'https://<branch_id>-leads.compute.<cell>.<region>.aws.neon.tech/',
```

Submit the form once on a preview deploy, check the row exists (below), then
push to `main`.

> **Don't push with `leadsApiUrl` empty.** The consult form has no other
> destination, so it would show an error and save nothing.

**Rollback:** `git revert` the commit that switched the form to Neon. That
restores the old Apps Script captcha check plus Make webhook.

**Notifications:** Make used to receive every lead. If it also emailed you or
updated a CRM, that stops now. To get alerts, poll the table, or add a step in
`leads.ts` after the INSERT (e.g. send an email via Resend or post to Slack).

---

## Working with the leads

```sql
-- Latest leads
SELECT created_at, name, email, phone_full, company, service, status, page_url
FROM consultation_leads ORDER BY created_at DESC LIMIT 50;

-- Pipeline
UPDATE consultation_leads SET status = 'contacted', notes = 'Called, demo Fri'
WHERE id = '<uuid>';
-- status ∈ new | contacted | qualified | proposal | won | lost | spam

-- Leads per day / per service
SELECT date_trunc('day', created_at) AS day, service, count(*)
FROM consultation_leads GROUP BY 1, 2 ORDER BY 1 DESC;

-- Today's activity across every form
SELECT 'consultation' AS form, count(*) FROM consultation_leads        WHERE created_at > current_date
UNION ALL SELECT 'partner',      count(*) FROM partner_applications      WHERE created_at > current_date
UNION ALL SELECT 'claude',       count(*) FROM claude_consultation_leads WHERE created_at > current_date
UNION ALL SELECT 'webinar',      count(*) FROM webinar_registrations     WHERE created_at > current_date
UNION ALL SELECT 'masterclass',  count(*) FROM masterclass_registrations WHERE created_at > current_date
UNION ALL SELECT 'playbook',     count(*) FROM playbook_downloads        WHERE created_at > current_date
UNION ALL SELECT 'utm visits',   count(*) FROM utm_visits                WHERE created_at > current_date;
```

Status values per table (enforced by a CHECK constraint):

| Table | `status` values (default first) |
|---|---|
| `consultation_leads`, `claude_consultation_leads` | new, contacted, qualified, proposal, won, lost, spam |
| `partner_applications` | new, contacted, approved, rejected, spam |
| `webinar_registrations` | registered, reminded, attended, no_show, spam |
| `masterclass_registrations` | registered, paid, attended, refunded, spam |
| `playbook_downloads` | new, contacted, qualified, won, lost, spam |
| `utm_visits` | (no status) |

Any form field without its own column is still kept in the `raw` jsonb column,
e.g. `raw->>'some_new_field'`.

## Logs

Neon Console → your branch → **Monitoring** → **Functions** tab (or Functions
list → `leads` menu → **View logs**). The function logs captcha rejections,
insert failures and forward failures with a `[leads]` prefix.

## Changing the function

Edit `functions/leads.ts`, run `npm run typecheck`, then redeploy with
`neon functions deploy leads --src functions/leads.ts`. The env vars carry
over. After a redeploy the old version can answer requests for about a minute.
