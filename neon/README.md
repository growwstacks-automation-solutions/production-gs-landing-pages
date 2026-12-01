# Neon leads backend

The consult form saves leads straight into a Neon Postgres table through a
Neon Function. This folder is **not** part of the static site: `_redirects`
and `robots.txt` keep `/neon/*` off the public site, and nothing here is
deployed by Cloudflare Pages.

```
browser (consult-section.html)
   │  POST JSON + turnstile_token
   ▼
Neon Function "leads"  (functions/leads.ts)
   ├─ checks Origin against ALLOWED_ORIGINS
   ├─ verifies the Turnstile token with Cloudflare (server-side)
   ├─ validates name / email / phone
   └─ INSERT INTO public.consultation_leads
```

Neon is the **only** destination: the consult form no longer sends anything to
Make. The visitor is redirected to `/thank-you-lead` only after the row is
saved. If the captcha fails or the function errors, the form shows a message,
resets the captcha, and the visitor can submit again.

| File | What it is |
|---|---|
| `migrations/001_create_consultation_leads.sql` | Creates the table, indexes and `updated_at` trigger. Safe to re-run. |
| `functions/leads.ts` | The function. `DATABASE_URL` is injected by Neon. |
| `package.json` | `pg` + `@neon/functions` (bundled by the Neon CLI at deploy). |

---

## One-time setup

### 1. Pick the Neon project

Functions only run in **AWS US East (Ohio / N. Virginia), Europe (Frankfurt) or
Asia Pacific (Singapore)**. Use an existing project in one of those regions, or
create a dedicated one, e.g. `growwstacks-website`. Note its **project id**.

### 2. Create the table

Either:

- **Neon Console** → your project → **SQL Editor** → paste
  `migrations/001_create_consultation_leads.sql` → **Run**; or
- **psql**: `psql "<connection string>" -f migrations/001_create_consultation_leads.sql`

Check it worked:

```sql
SELECT column_name, data_type FROM information_schema.columns
WHERE table_name = 'consultation_leads' ORDER BY ordinal_position;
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
curl.exe https://<invocation_url>                     # → {"ok":true,"service":"leads"}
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
```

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
