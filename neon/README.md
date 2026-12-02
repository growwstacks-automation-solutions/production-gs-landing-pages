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
| `functions/notify.ts` | Teams card for each form + the sender. |
| `.env.example` | Every setting/secret the function uses. Copy to `.env` (git-ignored). |
| `scripts/deploy.mjs` | `npm run deploy`: deploys with the values from `.env`. |
| `scripts/teams-test.mjs` | `npm run teams:test`: sends sample cards to Teams. |
| `package.json` | `pg` + `@neon/functions` (bundled by the Neon CLI at deploy). |

**Function URL:** `https://br-quiet-hat-a1jjxeyn-leads.compute.c-1.ap-southeast-1.aws.neon.tech/`
(project `grok-bot-team-infra`, branch `production`). It's set in
`SITE.leadsApiUrl` **and** hardcoded as a fallback in every form, because
browsers cache `site-config.js` for 31 days. If the URL ever changes, search
the repo for `br-quiet-hat-a1jjxeyn` and replace it everywhere.

## Adding a new form

1. Add a table in a new `migrations/00N_….sql` (copy one from 002).
2. Add an entry to `FORMS` in `functions/leads.ts` (path, table, protection, `build()`),
   and a card for the table in `CARDS` in `functions/notify.ts` (no entry = no Teams card).
3. Run the migration, then redeploy the function: `npm run deploy`.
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

### 5. Create the Teams webhook (for notifications)

Every saved submission is posted to a Teams channel as a card. Teams uses a
**Workflows** webhook for this (Microsoft retired the old "Incoming Webhook"
connectors). The webhook URL is the only credential needed.

1. In Teams, open the channel → **⋯** (More options) → **Workflows**.
2. Pick the template **"Post to a channel when a webhook request is received"**
   (it may be listed as "Send webhook alerts to a channel").
3. Name it e.g. `Website leads`, confirm the team and channel, **Add workflow**.
4. Copy the URL it shows. That's your `TEAMS_WEBHOOK_URL`.

Cards are posted by the "Workflows" bot. If you remove that workflow in Teams,
the URL stops working.

### 6. Fill in `neon/.env`

```powershell
cd neon
Copy-Item .env.example .env
notepad .env
```

| Variable | Required | What |
|---|---|---|
| `TURNSTILE_SECRET_KEY` | yes | Turnstile **secret** key from step 4 (not the site key). |
| `ALLOWED_ORIGINS` | yes | Sites allowed to call the function. Add a preview domain if you test there, e.g. `https://*.<project>.pages.dev`. |
| `TEAMS_WEBHOOK_URL` | for Teams | URL from step 5, **inside double quotes**. Blank = no notifications. |
| `TEAMS_NOTIFY_UTM_VISITS` | no | `true` to also post CCAF UTM visits (fires on every ad click). Default `false`. |
| `TEAMS_TIMEZONE` | no | Time zone shown on cards. Default `Asia/Kolkata`. |

`neon/.env` is git-ignored. Don't commit it or paste the webhook URL anywhere
public: anyone with it can post to your channel. `DATABASE_URL` is not needed;
Neon injects it.

### 7. Test Teams, then deploy

```powershell
npm run teams:test             # sends one sample card per form to the channel (nothing saved)
npm run teams:test -- webinar  # just one form
npm run deploy:dry             # shows what will be deployed (secrets masked)
npm run deploy                 # deploys "leads" with the values from .env
```

`npm run deploy` sends only the variables above, skips blank ones (the deployed
value is kept) and waits until the deploy is live. Variables persist across
deploys. To **delete** one from the function, run it once by hand with an empty
value, e.g. `neon functions deploy leads --src functions/leads.ts --env TEAMS_WEBHOOK_URL=`.

**How notifications behave:** a card is sent only after the row is saved (no
card for spam-trap hits, invalid input or rate-limited requests). If Teams is
slow or down, the function waits at most 4 seconds, logs `[leads] teams notify
failed`, and still saves the lead and answers the visitor normally.

### 8. Get the URL and smoke-test it

```powershell
neon functions get leads       # copy the URL (invocation_url)
curl.exe https://<invocation_url>                     # → {"ok":true,"service":"leads","forms":[...]}
curl.exe -X POST https://<invocation_url> -H "content-type: application/json" `
  -d '{\"name\":\"Test\",\"email\":\"t@example.com\",\"phone\":\"5551234567\"}'
# → 403 {"ok":false,"error":"captcha"}   (correct: no token)
```

### 9. Switch the website over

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

**Notifications:** Teams cards (step 5–7) replace the alerts Make used to send.
Card layouts live in `functions/notify.ts` (`CARDS`, one entry per table).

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

Edit `functions/leads.ts` (or `notify.ts` for the Teams cards), run
`npm run typecheck`, then `npm run deploy`. After a redeploy the old version can
answer requests for about a minute.
