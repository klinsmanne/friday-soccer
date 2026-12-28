// Rules that a person or Claude could forget, checked on every change. Each rule is tried on a planted mistake first,
// so a rule that stops working fails here too. Findings name the file and line, never the value: the log is public.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const root = new URL('..', import.meta.url).pathname;
const SITE = 'https://signup.midwestfc.workers.dev';
const PREVIEW = { SUPABASE_URL: 'https://preview.invalid', SUPABASE_ANON_KEY: 'preview', SITE_URL: '', GMAIL_USER: '' };

const SECRETS = [
  /\bsb_secret_[\w-]{10,}/, /\b[sr]k_(live|test)_\w{10,}/, /\bwhsec_[\w+/=]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_\w{20,}|\bgithub_pat_\w{20,}/, /\beyJ[\w-]{15,}\.eyJ[\w-]{15,}\./,
  /\bsbp_[0-9a-f]{20,}/, /\bpostgres(ql)?:\/\/[^:\s/]+:(?!\$\{)[^@\s<[]+@/,
  /(service_?key|secret_?key|api_?key|api_?token|access_?token|private_?key|db_?password)["'`*]*\s*(:|=|\?\?|\|+|\bis\b)["'`*]*\s*["'`]?[\w+/=-]{20,}/i,
  /app[ _-]?password["'`*]*\s*(:|=|\?\?|\|+|\bis\b)?["'`*]*\s*["'`]?([a-z]{4}\s?){3}[a-z]{4}\b/i, /"d"\s*:\s*"[\w-]{40,}"/,
];
const MADE_UP_KEY = 'abcd efgh ijkl mnop'; // used by the email tests
const EMAIL = /[\w.%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
const MADE_UP = /@(?:[\w-]+\.)*(example\.(com|org|net)|example|test|invalid)$/i;
const TEST_EMAILS = ['p@x.com', 'a@x.com', 'u@x.com', 'a@b.co'];
const PUBLIC_EMAILS = ['ackerman.elitesoccer@gmail.com', 'noreply@anthropic.com']; // the game's own address, shown on the site
const PHONE = /(?<![\w.])(?:\+?1[\s./\u2010-\u2015-]*)?\(?([2-9]\d{2})\)?[\s./\u2010-\u2015-]*([2-9]\d{2})[\s./\u2010-\u2015-]*\d{4}(?!\w)/g;
const NUMBERS = ['2147483648', '4102444800']; // a power of two and a date, not phone numbers

function problems(files) {
  const found = [];
  const say = (file, what) => found.push(`${file}: ${what}`);
  for (const [file, text] of files) {
    text.split('\n').forEach((line, i) => {
      const at = `${file}:${i + 1}`;
      if (SECRETS.some((re) => re.test(line.replace(MADE_UP_KEY, '')))) say(at, 'looks like a secret key. If it was ever pushed, it has to be replaced, not only removed');
      if ((line.match(EMAIL) || []).some((e) => !MADE_UP.test(e) && !TEST_EMAILS.includes(e) && !PUBLIC_EMAILS.includes(e.toLowerCase()))) {
        say(at, 'a real email address. This repository is public: use one ending in example.com');
      }
      // Numbers with 555 in them are never given to anyone.
      if ([...line.matchAll(PHONE)].some((m) => m[1] !== '555' && m[2] !== '555' && !NUMBERS.includes(m[0]))) {
        say(at, 'a phone number that could be real. Use one with 555, like (312) 555-0142');
      }
    });
    if (/(^|\/)migrate_v2/.test(file)) say(file, 'this file deletes every game, sign-up and payment. It must not come back');
  }

  const sql = files.get('supabase/schema.sql').replace(/--.*/g, '');
  // What is inside a function runs only when it is called. A "do" block runs with the file, so it stays.
  const top = sql.replace(/(\bdo\s*(?:language\s+\w+\s*)?)?\$(\w*)\$[\s\S]*?\$\2\$/gi, (all, isDo) => (isDo ? all : "''"));
  if (/current_timestamp/i.test(sql)) say('supabase/schema.sql', 'use now(), not current_timestamp: the tests can only move now()');
  if (/\bdrop\s+(table|schema|column|type|owned)\b|\balter\s+table[^;]*\bdrop\s+(?!constraint|default|not\b|expression|identity)/i.test(sql)) say('supabase/schema.sql', 'drops a table or column. The live one holds data');
  if (/\btruncate\b/i.test(sql) || /\bdelete\s+from\b/i.test(top)) say('supabase/schema.sql', 'deletes rows each time the file is applied to the live database');

  for (const f of ['wrangler.json', 'wrangler.toml']) if (files.has(f)) say(f, 'a second settings file could replace wrangler.jsonc, which these rules read');
  const site = parse(files, 'wrangler.jsonc', say, 'comments need a line of their own, and no comma after the last item');
  if (site.name !== 'signup' || site.vars.SITE_URL !== SITE) say('wrangler.jsonc', 'the name "signup" and the site address are fixed: links and releases use them');
  if (!same(Object.keys(site.previews ?? {}), ['vars']) || !same(site.previews.vars, PREVIEW) || site.env) say('wrangler.jsonc', 'a preview is open to anyone, so it gets only the placeholders in this test, and no other environment exists');
  if (!same(Object.keys(site.vars).sort(), Object.keys(PREVIEW).sort())) say('wrangler.jsonc', 'a new setting here is public. A secret goes in the Cloudflare dashboard. If it is not one, add its name to PREVIEW in this test');

  const pkg = parse(files, 'package.json', say, 'not valid JSON');
  if (Object.keys(pkg).some((k) => /dependencies/i.test(k))) say('package.json', 'the app has no npm dependencies, on purpose. Ask the owner first');
  if (!files.get('public/index.html').includes('<main id="app"')) say('public/index.html', 'the uptime monitor looks for id="app". Change the monitor first');

  // Instructions that point at something that isn't there waste a session, and a wrong name stops a skill or agent from loading.
  const guide = files.get('CLAUDE.md');
  for (const [file, text] of files) {
    const own = /^\.claude\/(?:skills\/([\w-]+)\/SKILL|agents\/([\w-]+))\.md$/.exec(file);
    if (own) {
      const head = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
      const about = /^description: (.+)$/m.exec(head)?.[1] ?? '';
      if (/^name: (.+)$/m.exec(head)?.[1] !== (own[1] || own[2])) say(file, 'the name at the top must match the file');
      if (!about || about.length > 1024) say(file, 'needs a description of at most 1,024 characters, or it is never picked');
      if (own[2] && !/^tools: ./m.test(head)) say(file, 'needs a tools line, or the agent gets every connected service');
      if (own[1] && /(?<!\\)\$\d/.test(text)) say(file, 'Claude Code reads a dollar sign before a number as a blank to fill in. Write 8 dollars');
      if (own[2] && !guide.includes(`\`${own[2]}\``)) say(file, 'CLAUDE.md does not list this agent');
    }
    if (own || file === 'CLAUDE.md' || file === 'REVIEW.md') {
      for (const [, path] of text.matchAll(/`(?:bash )?((?:docs|scripts|tests|supabase|src|public|\.claude|\.github)\/[\w./-]*\w)[^`]*`/g)) {
        if (!files.has(path) && ![...files.keys()].some((f) => f.startsWith(`${path}/`))) say(file, `points to ${path}, which does not exist`);
      }
    }
  }
  return found;
}
// A file that can't be read is a finding too, so that it doesn't hide the others.
function parse(files, name, say, why) {
  try { return { vars: {}, ...JSON.parse(files.get(name).replace(/^\s*\/\/.*$/gm, '')) }; } catch { say(name, `can't be read: ${why}`); return { vars: {} }; }
}
function same(a, b) { return JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b).sort()); }

const names = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0');
const real = new Map(names.filter((f) => f && existsSync(root + f)).map((f) => [f, readFileSync(root + f, 'utf8')]).filter(([, t]) => !t.includes('\0')));

// The real files first: a finding here explains itself, while planting on a broken file only says that planting failed.
const found = problems(real);
if (found.length) { console.log(found.map((p) => `FAILED: ${p}`).join('\n')); process.exit(1); }
console.log(`ok - no such mistake in the ${real.size} files here`);

// Planted mistakes: [what, file, change, words the finding must have]. Written in pieces so that this file passes its own rules.
const add = (more) => (text = '') => `${text}\n${more}\n`;
const swap = (from, to) => (text) => { assert.ok(text.includes(from), `planting needs "${from}"`); return text.replace(from, to); };
const long = 'a1B2c3D4e5F6g7H8i9J0';
const planted = [
  ['a Supabase key', 'docs/x.md', add('sb_' + 'secret_' + long), 'secret key'],
  ['a live Stripe key', 'src/x.js', add('sk_' + 'live_' + long), 'secret key'],
  ['a Stripe webhook secret', 'src/x.js', add('whsec' + '_' + long), 'secret key'],
  ['an email app password', 'docs/x.md', add('GMAIL_APP_' + 'PASSWORD=qwer tyui opas dfgh'), 'secret key'],
  ['an email app password in a sentence', 'docs/x.md', add('app ' + 'password: qwer tyui opas dfgh'), 'secret key'],
  ['an email app password as a fallback', 'src/x.js', add('const p = env.GMAIL_APP_' + 'PASSWORD || "qwertyuiopasdfgh"'), 'secret key'],
  ['a Supabase account token', 'docs/x.md', add('sb' + 'p_' + '0a1b2c3d4e'.repeat(4)), 'secret key'],
  ['a Cloudflare token', 'docs/x.md', add('CLOUDFLARE_API_' + 'TOKEN: ' + long + long), 'secret key'],
  ['a push key', 'src/x.js', add('const VAPID_PRIVATE_' + 'KEY = "' + long + long + '"'), 'secret key'],
  ['a database address with its password', 'docs/x.md', add('postgres' + '://postgres:hunter22@db.example.com/x'), 'secret key'],
  ['a token as the guides write it', 'docs/x.md', add('- `CLOUDFLARE_API_' + 'TOKEN`: `' + long + long + '`'), 'secret key'],
  ['an email app password in a table', 'docs/x.md', add('| GMAIL_APP_' + 'PASSWORD | qwer tyui opas dfgh |'), 'secret key'],
  ['an app password as a newer fallback', 'src/x.js', add('env.GMAIL_APP_' + 'PASSWORD ?? "qwertyuiopasdfgh"'), 'secret key'],
  ['a push key as the app stores it', 'docs/x.md', add('{"kty":"EC","d":' + '"' + long + long + long + '"}'), 'secret key'],
  ['a private key', 'docs/x.md', add('-----BEGIN ' + 'PRIVATE KEY-----'), 'secret key'],
  ['a personal email', 'README.md', add('someone' + '@' + 'gmail.com'), 'real email'],
  ['a real phone number', 'tests/x.sql', add('(312) ' + '867-' + '5309'), 'phone number'],
  ['a real phone number without spaces', 'tests/x.sql', add('+1312' + '867' + '5309'), 'phone number'],
  ['a real phone number, ten digits', 'tests/x.sql', add('312' + '867' + '5309'), 'phone number'],
  ['a real phone number with long dashes', 'tests/x.sql', add('312\u2013867\u2013' + '5309'), 'phone number'],
  ['the old wiping script', 'supabase/migrate' + '_v2_midwest_fc.sql', add('-- x'), 'must not come back'],
  ['a dropped table', 'supabase/schema.sql', add('drop table if exists public.games;'), 'drops a table'],
  ['a dropped column', 'supabase/schema.sql', add('alter table public.games drop column price;'), 'drops a table or column'],
  ['a dropped column, short form', 'supabase/schema.sql', add('alter table games drop if exists price;'), 'drops a table or column'],
  ['rows deleted on every update', 'supabase/schema.sql', add('delete from public.games where id = 1;'), 'deletes rows'],
  ['rows deleted in a do block', 'supabase/schema.sql', add('do $$ begin delete from games; end $$;'), 'deletes rows'],
  ['rows deleted in a longer do block', 'supabase/schema.sql', add('do language plpgsql $$ begin delete from games; end $$;'), 'deletes rows'],
  ['a clock the tests cannot move', 'supabase/schema.sql', add('select current_timestamp;'), 'use now()'],
  ['a new Worker name', 'wrangler.jsonc', swap('"name": "signup"', '"name": "app"'), 'are fixed'],
  ['a new site address', 'wrangler.jsonc', swap(SITE, 'https://a.example.com'), 'are fixed'],
  ['a live value in previews', 'wrangler.jsonc', swap('https://preview.invalid', 'https://db.example.com'), 'placeholders'],
  ['a preview tied to the live site', 'wrangler.jsonc', swap('"previews": {', '"previews": { "services": [],'), 'placeholders'],
  ['a second settings file', 'wrangler.toml', add('name = "x"'), 'second settings file'],
  ['settings that cannot be read', 'wrangler.jsonc', add('}'), "can't be read"],
  ['a second environment', 'wrangler.jsonc', swap('"name": "signup"', '"env": {}, "name": "signup"'), 'placeholders'],
  ['a secret among the settings', 'wrangler.jsonc', swap('"SITE_URL": "h', '"STRIPE_SECRET_KEY": "x", "SITE_URL": "h'), 'Cloudflare dashboard'],
  ['a dependency', 'package.json', swap('{', '{ "dependencies": {},'), 'no npm dependencies'],
  ['a home page the monitor calls down', 'public/index.html', swap('id="app"', 'id="main"'), 'uptime monitor'],
  ['a skill with the wrong name', '.claude/skills/ship/SKILL.md', swap('name: ship', 'name: release'), 'must match'],
  ['a price in a skill', '.claude/skills/ship/SKILL.md', add('It costs $' + '8.'), 'dollar sign'],
  ['an agent with every tool', '.claude/agents/reviewer.md', swap('tools: ', 'x: '), 'tools line'],
  ['an agent nobody is told about', '.claude/agents/x.md', () => '---\nname: x\ndescription: y\n---\n', 'does not list'],
  ['a pointer to a missing file', 'CLAUDE.md', add('See `docs/gone.md`.'), 'does not exist'],
];
for (const [what, file, change, words] of planted) {
  const files = new Map(real).set(file, change(real.get(file)));
  assert.ok(problems(files).some((p) => p.startsWith(file) && p.includes(words)), `FAILED: the check misses ${what}`);
}
console.log(`ok - ${planted.length} planted mistakes are all caught`);
