#!/usr/bin/env node
/**
 * Deploy the "leads" Neon Function with the settings from neon/.env.
 *
 *   npm run deploy            deploy
 *   npm run deploy -- --dry   show what would be sent (values masked), don't deploy
 *
 * Only the keys listed in ENV_KEYS are sent; anything else in .env (e.g. the
 * DATABASE_URL that `neon link` writes) is ignored. Blank values are skipped,
 * so the value already on the deployed function is kept.
 *
 * The Neon CLI is run through Node directly (not through a .cmd/.ps1 shim), so
 * values containing & or % (Teams webhook URLs) are passed through untouched.
 */
import { execSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = path.join(ROOT, '.env');

/** Variables the function reads (see functions/leads.ts). */
const ENV_KEYS = [
  'TURNSTILE_SECRET_KEY',
  'ALLOWED_ORIGINS',
  'TEAMS_WEBHOOK_URL',
  'TEAMS_NOTIFY_UTM_VISITS',
  'TEAMS_TIMEZONE',
];
/** Must be present the first time; the deploy refuses without them. */
const REQUIRED = ['TURNSTILE_SECRET_KEY', 'ALLOWED_ORIGINS'];

const dry = process.argv.includes('--dry');

if (!fs.existsSync(ENV_FILE)) {
  console.error('✖ neon/.env not found. Copy .env.example to .env and fill in the values:');
  console.error('    Copy-Item .env.example .env');
  process.exit(1);
}
// Node ≥ 20.12. Doesn't override variables already set in the shell.
process.loadEnvFile(ENV_FILE);

const missing = REQUIRED.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`✖ Missing in neon/.env: ${missing.join(', ')}`);
  process.exit(1);
}

const teams = process.env.TEAMS_WEBHOOK_URL ?? '';
if (teams && !/^https:\/\//i.test(teams)) {
  console.error('✖ TEAMS_WEBHOOK_URL must start with https:// (did you paste the whole URL, inside quotes?)');
  process.exit(1);
}

const mask = (k, v) =>
  /SECRET|WEBHOOK/.test(k) ? (v.length <= 12 ? '••••' : `${v.slice(0, 8)}…${v.slice(-4)} (${v.length} chars)`) : v;

const envArgs = [];
console.log('Settings from neon/.env:');
for (const k of ENV_KEYS) {
  const v = process.env[k];
  if (v === undefined || v === '') {
    console.log(`  ${k.padEnd(24)} (blank, keeps the deployed value)`);
    continue;
  }
  console.log(`  ${k.padEnd(24)} ${mask(k, v)}`);
  envArgs.push('--env', `${k}=${v}`);
}

const args = ['functions', 'deploy', 'leads', '--src', 'functions/leads.ts', ...envArgs];

if (dry) {
  console.log('\n--dry: not deploying. Would run: neon ' + args.map((a) => (a.includes('=') ? a.split('=')[0] + '=…' : a)).join(' '));
  process.exit(0);
}

/** Path to the globally installed Neon CLI's JS entry (npm install -g neon). */
function neonCliPath() {
  let globalRoot;
  try {
    globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
  const pkgFile = path.join(globalRoot, 'neon', 'package.json');
  if (!fs.existsSync(pkgFile)) return null;
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.neon;
  return bin ? path.join(globalRoot, 'neon', bin) : null;
}

const cli = neonCliPath();
if (!cli) {
  console.error('✖ Neon CLI not found. Install it with:  npm install -g neon@latest');
  process.exit(1);
}

console.log('\nDeploying function "leads"…\n');
const res = spawnSync(process.execPath, [cli, ...args], { cwd: ROOT, stdio: 'inherit' });
process.exit(res.status ?? 1);
