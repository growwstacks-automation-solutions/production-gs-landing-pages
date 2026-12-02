#!/usr/bin/env node
/**
 * Send sample cards to the Teams channel in neon/.env (TEAMS_WEBHOOK_URL),
 * so you can check the webhook and the card layout before deploying.
 *
 *   npm run teams:test                 one sample card per form (7 cards)
 *   npm run teams:test -- webinar      only one form: consultation | partner |
 *                                      claude | webinar | masterclass | playbook | utm
 *
 * Nothing is written to the database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTeamsPayload, postToTeams } from '../functions/notify.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);

const url = process.env.TEAMS_WEBHOOK_URL ?? '';
if (!/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/i.test(url)) {
  console.error('✖ TEAMS_WEBHOOK_URL is not set in neon/.env (copy .env.example to .env first).');
  process.exit(1);
}

const utm = { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'test-campaign' };
const SAMPLES = {
  consultation: ['consultation_leads', {
    name: 'Test Lead', email: 'test.lead@example.com', phone_full: '+1 555 123 4567', company: 'Example Inc',
    country: 'United States', service: 'ai-agents', message: 'TEST: please ignore. We want to automate lead follow-up.',
    page_url: 'https://growwstacks.com/', ...utm,
  }],
  partner: ['partner_applications', {
    full_name: 'Test Partner', email: 'partner@example.com', company: 'Example Agency', website: 'example.com',
    partner_type: 'reseller', has_deal: true, client_company: 'Acme Ltd', client_website: 'acme.example',
    client_aware: true, client_need: 'TEST: HubSpot lead routing', page_url: 'https://growwstacks.com/partners/', ...utm,
  }],
  claude: ['claude_consultation_leads', {
    full_name: 'Test Claude Lead', email: 'claude@example.com', country_code: '+1', phone: '(555) 000-0000',
    company: 'Example Co', need: 'claude-integration', page_url: 'https://growwstacks.com/services/claude-consultation',
  }],
  webinar: ['webinar_registrations', {
    name: 'Test Attendee', email: 'webinar@example.com', phone: '+91 9876543210', webinar: 'Master Claude in 3 Hours',
    page_url: 'https://growwstacks.com/hfhhgh_webinar',
  }],
  masterclass: ['masterclass_registrations', {
    name: 'Test Student', email: 'student@example.com', phone: '9876543210', page_url: 'https://growwstacks.com/masterclass/',
  }],
  playbook: ['playbook_downloads', {
    name: 'Test Reader', email: 'reader@example.com', phone: '+91 98765 43210', gclid: 'test',
    page_url: 'https://growwstacks.com/sales-playbook/', ...utm,
  }],
  utm: ['utm_visits', {
    utm_source: 'facebook', utm_medium: 'paid', utm_campaign: 'ccaf-test', page_url: 'https://growwstacks.com/jdjdfjdhf_ccaf/',
  }],
};

const pick = process.argv[2];
if (pick && !SAMPLES[pick]) {
  console.error(`✖ Unknown form "${pick}". Use one of: ${Object.keys(SAMPLES).join(', ')}`);
  process.exit(1);
}
const todo = pick ? [pick] : Object.keys(SAMPLES);

let failed = 0;
for (const key of todo) {
  const [table, row] = SAMPLES[key];
  const payload = buildTeamsPayload({
    table, row, id: '00000000-test', timeZone: process.env.TEAMS_TIMEZONE || 'Asia/Kolkata',
  });
  const res = await postToTeams(url, payload, 10000);
  console.log(`${res.ok ? '✔' : '✖'} ${key.padEnd(12)} HTTP ${res.status}${res.error ? '  ' + res.error : ''}`);
  if (!res.ok) failed++;
}
if (failed) {
  console.error('\nSome cards failed. Check the URL, and that the workflow is turned on in Teams.');
  process.exit(1);
}
console.log('\nDone. Check your Teams channel (Workflows cards can take a few seconds).');
