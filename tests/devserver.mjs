// Local preview server: serves the website and fakes Supabase/Stripe using a local Postgres.
// node tests/devserver.mjs <database> [port]
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { calendarFile } from '../src/calendar.js';

const DB = process.argv[2] || 'dev';
const PORT = Number(process.argv[3] || 8787);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../public');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
// Use the live site's page rules here too, so anything they block shows up in the preview.
const pageRules = /Content-Security-Policy: (.*)/.exec(readFileSync(path.join(ROOT, '_headers'), 'utf8'))[1];
let fakeNow = process.env.FAKE_NOW || '';

const lit = (v) => v === null || v === undefined ? 'null'
  : Array.isArray(v) ? `array[${v.map((x) => `$q$${x}$q$`).join(',')}]::text[]`
  : typeof v === 'number' || typeof v === 'boolean' ? String(v)
  : typeof v === 'object' ? `$j$${JSON.stringify(v)}$j$::jsonb` : `$q$${v}$q$`;

function sql(q, sub) {
  const pre = [`set test.now = '${fakeNow}';`, sub ? `set request.jwt.claim.sub = '${sub}';` : ''].join(' ');
  return new Promise((resolve, reject) => {
    execFile('psql', ['-h', process.env.PGHOST || '/tmp/pg', '-U', 'postgres', '-X', '-q', '-t', '-A', '-d', DB, '-c', pre, '-c', q], (err, out, errout) => {
      if (err) reject(new Error((errout || err.message).replace(/^.*ERROR:\s*/s, '').split('\n')[0]));
      else resolve(out.trim());
    });
  });
}
const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
const body = (req) => new Promise((r) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => r(b ? JSON.parse(b) : {})); });
const userFrom = (req) => (req.headers.authorization || '').replace('Bearer dev:', '') || null;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (p === '/__time') { fakeNow = url.searchParams.get('t') || ''; return send(res, 200, { now: fakeNow }); }
    if (p === '/api/config') return send(res, 200, { supabaseUrl: `http://localhost:${PORT}/sb`, supabaseKey: 'dev', vapidPublicKey: null });
    if (p === '/sb/auth/v1/otp') {
      // Like Supabase: an unknown email gets an account only if asked for, and the database can refuse it.
      const { email, create_user, data } = await body(req);
      if (await sql(`select id from auth.users where email = ${lit(email)}`)) return send(res, 200, {});
      if (email === 'mail-down@example.com' && create_user) return send(res, 500, { error_code: 'unexpected_failure', msg: 'Error sending confirmation email' });
      if (!create_user) return send(res, 422, { error_code: 'otp_disabled', msg: 'Signups not allowed for otp' });
      try { await sql(`insert into auth.users (email, raw_user_meta_data) values (${lit(email)}, ${lit(data || {})})`); }
      catch { return send(res, 500, { error_code: 'unexpected_failure', msg: 'Unexpected failure, please check server logs for more information' }); }
      return send(res, 200, {});
    }
    if (p === '/sb/auth/v1/verify') {
      const { email, token } = await body(req);
      if (token !== '123456') return send(res, 400, { msg: 'Token has expired or is invalid' });
      const id = await sql(`select id from auth.users where email = ${lit(email)}`);
      if (!id) return send(res, 400, { msg: 'Token has expired or is invalid' });
      return send(res, 200, { access_token: 'dev:' + id, refresh_token: id, expires_in: 3600 });
    }
    if (p === '/sb/auth/v1/token') { const { refresh_token: id } = await body(req); return send(res, 200, { access_token: 'dev:' + id, refresh_token: id, expires_in: 3600 }); }
    if (p === '/sb/auth/v1/logout') return send(res, 200, {});
    if (p.startsWith('/sb/rest/v1/rpc/')) {
      const fn = p.split('/').pop();
      const args = await body(req);
      const call = `select to_json(public.${fn}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(', ')}))`;
      try { return send(res, 200, JSON.parse((await sql(call, userFrom(req))) || 'null')); }
      catch (e) { return send(res, 400, { message: e.message }); }
    }
    if (p === '/api/checkout') {
      const uid = userFrom(req);
      const { game_id } = await body(req);
      const claim = JSON.parse(await sql(`select to_json(claim_spot(${lit(uid)}, ${Number(game_id)}))`));
      if (claim.error) return send(res, 400, { error: claim.error });
      if (claim.action !== 'pay') return send(res, 200, claim);
      // Pretend the player paid on Stripe.
      await sql(`select attach_checkout(${claim.registration_id}, 'cs_dev_${claim.registration_id}_${Date.now()}', 'u')`);
      await sql(`select payment_completed(null, ${claim.registration_id}, 'pi_dev_${Date.now()}', ${claim.amount_cents}, ${claim.capture === 'automatic'})`);
      return send(res, 200, { action: 'redirect', url: `/?paid=1&game=${Number(game_id)}` });
    }
    if (p === '/api/calendar') {
      const file = calendarFile(url.searchParams, `http://localhost:${PORT}`, Math.floor((fakeNow ? new Date(fakeNow) : new Date()) / 1000));
      if (!file) return send(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'text/calendar' }); return res.end(file);
    }
    if (p === '/api/kick' || p === '/api/confirm') return send(res, 200, { ok: true });
    const file = path.join(ROOT, p === '/' ? 'index.html' : p === '/privacy' ? 'privacy.html' : p);
    const data = await readFile(file);
    const head = { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Security-Policy': pageRules };
    // Text is sent compressed, as Cloudflare does, so tests/speed_test.mjs measures realistic downloads.
    const small = /\.(html|js|css|webmanifest)$/.test(file) && /gzip/.test(req.headers['accept-encoding'] || '');
    res.writeHead(200, small ? { ...head, 'Content-Encoding': 'gzip' } : head);
    res.end(small ? gzipSync(data) : data);
  } catch (e) {
    send(res, 404, { error: e.message });
  }
}).listen(PORT, () => console.log(`preview on http://localhost:${PORT} (db ${DB})`));
