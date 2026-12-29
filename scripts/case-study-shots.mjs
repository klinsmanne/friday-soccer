// The pictures on the case-study page. Run with: bash scripts/case-study-shots.sh <folder>
// Every name, number and vote is made up. The app's own functions do the work, so the pictures show what it really does.
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const [, , DB, PORT, OUT] = process.argv;
const base = `http://localhost:${PORT}`;
const BOSS = 'organizer@example.com';
const NAMES = ['Marcus Reed', 'Jordan Ellis', 'Diego Alvarez', 'Sam Okafor', 'Luca Bianchi', 'Tom Fischer', 'Jay Patel', 'Omar Haddad', 'Chris Nolan',
  'Mateo Cruz', 'Ben Carter', 'Kofi Mensah', 'Ivan Petrov', 'Leo Santos', 'Nate Brooks', 'Eli Turner', 'Ravi Shah', 'Theo Martin', 'Will Hayes', 'Andre Lopez'];
const mail = (i) => `p${i + 1}@example.com`;
const id = (email) => `(select id from profiles where email = '${email}')`;

let now;
const sql = (q) => execFileSync('psql', ['-h', process.env.PGHOST, '-U', 'postgres', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-d', DB,
  '-c', `set test.now = '${now}'`, '-c', q], { encoding: 'utf8' }).trim();
now = '2026-09-14T12:00:00-05:00';
const server = spawn('node', ['tests/devserver.mjs', DB, PORT], { stdio: 'ignore' });
process.on('exit', () => server.kill());
for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
const at = async (iso) => { now = iso; await fetch(`${base}/__time?t=${encodeURIComponent(iso)}`); };
await at(now);

// The club: an organizer and 20 approved Friday members, two of whom also play Wednesdays
sql(`insert into auth.users (email) values ('${BOSS}')`);
for (let i = 0; i < NAMES.length; i++) sql(`insert into auth.users (email, raw_user_meta_data) values ('${mail(i)}', auth.test_invited())`);
sql(`delete from invites; update profiles set full_name = 'Olly Organizer' where email = '${BOSS}'`);
NAMES.forEach((n, i) => sql(`update profiles set full_name = '${n}', phone = '+13125550${100 + i}' where email = '${mail(i)}'`));
sql(`select record_waiver(id) from profiles;
  insert into memberships (user_id, category_id, status) select id, 'friday', 'approved' from profiles;
  insert into memberships (user_id, category_id, status) values (${id(mail(2))}, 'wednesday', 'approved'), (${id(mail(7))}, 'wednesday', 'approved')`);
const game = (d) => sql(`select id from make_game('friday', '${d}')`);

let pi = 0;
const signUp = (email, g) => {
  const c = JSON.parse(sql(`select claim_spot(${id(email)}, ${g})`));
  if (c.error) throw new Error(`${email}: ${c.error}`);
  if (c.action === 'pay') sql(`select attach_checkout(${c.registration_id}, 'cs_${++pi}', 'u'); select payment_completed(null, ${c.registration_id}, 'pi_${pi}', ${c.amount_cents}, ${c.capture === 'automatic'})`);
};
const pick = (g, voter, winner) => sql(`insert into motm_votes values (${g}, ${id(mail(voter))}, ${id(mail(winner))})`);

// Five games already played, each with a vote
const dates = ['2026-09-18', '2026-09-25', '2026-10-02', '2026-10-09', '2026-10-16'];
const games = dates.map(game), next = game('2026-10-23'); game('2026-10-30');
const winners = [[4, 7], [0, 6], [2, 8], [4, 9], [0, 7]];      // who won, with how many votes
const day = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const people = {};
const browser = await chromium.launch();
async function person(email, link = base) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: 'light' })).newPage();
  page.setDefaultTimeout(8000);
  await page.clock.setSystemTime(new Date(now));
  await page.goto(link);
  await page.fill('#email', email); await page.click('text=Send my code');
  await page.fill('#code', '123456'); await page.click('button:has-text("Sign in")');
  await page.waitForFunction(() => localStorage.fs_session);
  return (people[email] = page);
}
const see = (page, text) => page.locator(`text=${text}`).first().waitFor();
async function shot(page, name) {
  await page.evaluate(() => { window.scrollTo(0, 0); return document.fonts.ready; });
  await page.locator('.toast').waitFor({ state: 'hidden' }).catch(() => {});
  await page.screenshot({ path: path.join(OUT, `${name}.png`), animations: 'disabled' });
  console.log('saved', `${name}.png`);
}
const show = async (page, hash) => { await page.clock.setSystemTime(new Date(now)); await page.goto(`${base}/${hash}`); await page.reload(); };

for (let k = 0; k < games.length; k++) {
  await at(`${day(dates[k], -4)}T14:05:00-05:00`);
  for (let i = 0; i < 18; i++) signUp(mail(i), games[k]);
  await at(`${day(dates[k], 1)}T09:00:00-05:00`);
  sql('select tick_motm()');
  const [w, votes] = winners[k];
  const voters = NAMES.map((_, i) => i).filter((i) => i < 18 && i !== w && i !== 1);
  voters.forEach((v, n) => { if (n < votes + 5) pick(games[k], v, n < votes ? w : [3, 5, 8, 9, 10].map((x) => (x === v ? 11 : x))[n % 5]); });
  if (k === games.length - 1) { const p = await person(mail(1)); await see(p, 'Man of the Match'); await shot(p, 'ballot'); }
  await at(`${day(dates[k], 3)}T10:01:00-05:00`);
  sql('select tick_motm()');
}

// Monday: the winner's saved spot, then sign-ups open
const jordan = people[mail(1)];
await at('2026-10-19T14:02:00-05:00');
const marcus = await person(mail(0)); await see(marcus, 'saved'); await shot(marcus, 'motmspot');
for (let i = 2; i < 14; i++) signUp(mail(i), next);
await show(jordan, ''); await see(jordan, 'Sign up & pay $8.05'); await shot(jordan, 'signup');
await jordan.click('text=Sign up & pay $8.05'); await see(jordan, "you're in!"); await see(jordan, 'Card on hold'); await jordan.waitForTimeout(4000); await shot(jordan, 'in');
await show(jordan, '#/motm'); await see(jordan, 'Most wins'); await shot(jordan, 'history');
signUp(mail(0), next);
for (let i = 14; i < 20; i++) signUp(mail(i), next);
const last = await person(mail(19)); await see(last, 'waitlist'); await shot(last, 'waitlist');

// The organizer invites three people by mobile number, one joins, and the organizer approves
const boss = await person(BOSS);
await show(boss, '#/admin/members');
await boss.fill('#nums', 'Alex Moreno 312-555-0142\nFelix Wagner 312-555-0143\nHugo Laurent 312-555-0144'); await shot(boss, 'invite');
await boss.click('text=Make the links'); await see(boss, 'not joined yet (3)');
const wa = await boss.locator('.invite', { hasText: 'Alex Moreno' }).locator('a:has-text("WhatsApp")').getAttribute('href');
const alex = await person('alex@example.com', /http\S+\/#\/join\/\w+/.exec(decodeURIComponent(wa))[0]);
await see(alex, 'Tell us who you are');
await alex.fill('#n', 'Alex Moreno'); await alex.fill('#p', '(312) 555-0142'); await alex.check('#w'); await alex.evaluate(() => document.activeElement.blur()); await shot(alex, 'join');
await alex.click('button:has-text("Send my request")'); await see(alex, 'Almost there');
await show(boss, '#/admin/members'); await see(boss, 'Typed the number you invited'); await shot(boss, 'members');
await show(boss, `#/admin/game/${next}`); await see(boss, 'Playing (18)'); await shot(boss, 'board');
await browser.close();
process.exit(0);
