// Midwest FC — the website players and organizers use.
const TZ = 'America/Chicago';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const S = { cfg: null, session: null, home: null, homeAt: 0, skew: 0, asked: 0, applied: 0, login: 0, routes: 0, pages: {}, email: '', refreshing: null };
const app = document.getElementById('app');

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c) => '$' + ((c || 0) / 100).toFixed(2);
const fmt = (iso, opts) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, ...opts }).format(new Date(iso));
const timeOf = (iso) => fmt(iso, { hour: 'numeric', minute: '2-digit' });
const dayOf = (iso) => fmt(iso, { weekday: 'short', month: 'short', day: 'numeric' });
const longDay = (iso) => fmt(iso, { weekday: 'long', month: 'long', day: 'numeric' });
const whenOf = (iso) => `${fmt(iso, { weekday: 'short' })} ${timeOf(iso)}`;
const whenDay = (iso) => `${timeOf(iso)} ${dayOf(iso)}`; // 10:00 AM Mon, Oct 19
const badgeHtml = (badges) => (badges || []).map((b) => String(b).startsWith('MOTM')
  ? `<span class="badge b-motm" title="Man of the Match">🏆 ${esc(String(b).replace(' x', ' ×'))}</span>`
  : `<span class="badge b-${esc(String(b).toLowerCase())}">${esc(b)}</span>`).join('');
// In a game's own lists the group is obvious, so only the trophy is shown.
const trophyHtml = (badges) => badgeHtml((badges || []).filter((b) => String(b).startsWith('MOTM')));
function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} }
function stored(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }

function toast(msg, ms = 3200) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

// A pop-up with buttons. Resolves with the chosen button's value, or null when it is dismissed. With a form in `html`,
// a button whose value is true resolves with what was typed. `setup(dialog, done)` can wire up anything extra.
function modal({ title, text, buttons, html, setup }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const opener = document.activeElement;
    document.getElementById('toast').classList.remove('show');
    root.innerHTML = `<dialog class="modal" aria-labelledby="modal-title">
      <h3 id="modal-title" tabindex="-1" autofocus>${esc(title)}</h3>${text ? `<p>${text}</p>` : ''}${html || ''}
      <div class="stack">${buttons.map((b, i) => `<button type="button" class="btn ${b.cls || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>
    </dialog>`;
    const dialog = root.firstElementChild, form = dialog.querySelector('form');
    const done = (value) => {
      dialog.close(); dialog.remove();
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
      resolve(value);
    };
    const choose = (b) => {
      if (form && b.value === true) { if (form.reportValidity()) done(Object.fromEntries(new FormData(form))); return; }
      done(b.value === undefined ? null : b.value);
    };
    dialog.querySelectorAll('[data-i]').forEach((el) => { el.onclick = () => choose(buttons[el.dataset.i]); });
    dialog.oncancel = (e) => { e.preventDefault(); done(null); };        // the Escape key, or Back on Android
    dialog.onclick = (e) => {                                            // a tap outside the pop-up
      const box = dialog.getBoundingClientRect();
      if (e.target === dialog && (e.clientY < box.top || e.clientY > box.bottom || e.clientX < box.left || e.clientX > box.right)) done(null);
    };
    if (form) form.onsubmit = (e) => { e.preventDefault(); const main = buttons.find((b) => b.value === true); if (main) choose(main); };
    if (setup) setup(dialog, done);
    dialog.showModal();
  });
}

// Runs an action once at a time: a second tap while it is still working does nothing.
async function once(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true; btn.setAttribute('aria-busy', 'true');
  try { await fn(); } catch (e) { toast(e.message, 5000); }
  finally {
    btn.disabled = false; btn.removeAttribute('aria-busy');
    if (btn.isConnected && document.activeElement === document.body) btn.focus({ preventScroll: true });
  }
}

// ---------- talking to the server ----------
// Every request goes through here, so a lost or very slow connection always reads the same way.
const noConnection = () => Object.assign(new Error('Couldn\'t connect. Check your internet connection and try again.'), { network: true });
async function send(url, opts = {}) {
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 25000);      // covers the whole answer, so a stalled download can't hang the screen
  try {
    const r = await fetch(url, { signal: stop.signal, ...opts });
    showOffline(false);
    return r;
  } catch { throw noConnection(); }
}

function showOffline(on) {
  const el = document.getElementById('net');
  el.hidden = !on;
  el.textContent = on ? `Couldn't connect. Check your internet connection.${S.homeAt ? ` This is from ${timeOf(S.homeAt)}.` : ''}` : '';
}

async function config() {
  if (!S.cfg) {
    const r = await send('/api/config');
    if (!r.ok) throw new Error('Something went wrong. Please try again.');
    S.cfg = await r.json().catch(() => { throw noConnection(); });
  }
  return S.cfg;
}

// The sign-in service limits how often someone can ask. Its own words for that are for programmers.
function tooMany(d) {
  const wait = /after (\d+) second/.exec(d.msg || d.message || '');
  if (wait) return `Please wait ${wait[1]} seconds, then try again.`;
  return d.error_code === 'over_email_send_rate_limit' ? 'Too many sign-in emails were sent just now. Wait a few minutes, then try again.'
    : 'Too many tries. Wait a few minutes, then try again.';
}

async function authCall(path, body) {
  const c = await config();
  const r = await send(`${c.supabaseUrl}/auth/v1/${path}`, {
    method: 'POST', headers: { apikey: c.supabaseKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(r.status === 429 ? tooMany(d) : d.msg || d.error_description || d.message || 'Something went wrong. Please try again.');
    // Without an explanation, it isn't the sign-in service answering but something on the way, like a network's "blocked" page.
    err.status = r.status; err.code = d.error_code; err.answered = Boolean(d.error_code || d.error || d.msg || d.message);
    throw err;
  }
  return d;
}

function setSession(d) {
  S.session = d ? { access_token: d.access_token, refresh_token: d.refresh_token, expires_at: Math.floor(Date.now() / 1000) + (d.expires_in || 3600) } : null;
  store('fs_session', S.session);
}

async function token() {
  if (!S.session) return null;
  if (S.session.expires_at - 60 < Date.now() / 1000) {
    if (!S.refreshing) {
      S.refreshing = authCall('token?grant_type=refresh_token', { refresh_token: S.session.refresh_token })
        .then((d) => { if (!d.access_token) throw noConnection(); setSession(d); })   // an answer cut off halfway isn't a "no"
        .catch((e) => {
          // Only a real "no" signs the player out. A lost connection or a busy server is worth another try.
          if (e.answered && e.status >= 400 && e.status < 500 && e.status !== 429) setSession(null);
          else throw noConnection();
        })
        .finally(() => { S.refreshing = null; });
    }
    await S.refreshing;
  }
  return S.session && S.session.access_token;
}

// The one question a visitor can ask before signing in: does this invitation still work?
async function inviteStatus(tok) {
  const c = await config();
  const r = await send(`${c.supabaseUrl}/rest/v1/rpc/invite_status`, {
    method: 'POST', headers: { apikey: c.supabaseKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: tok }),
  });
  if (!r.ok) throw new Error('Couldn\'t check your invitation. Please try again.');
  return r.json().catch(() => { throw noConnection(); });
}

async function rpc(fn, args = {}) {
  const c = await config();
  const t = await token();
  if (!t) { signedOut(); throw new Error('Please sign in again.'); }
  const r = await send(`${c.supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: c.supabaseKey, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await r.text().catch(() => { throw noConnection(); });
  if (r.status === 401) {
    let no; try { no = JSON.parse(text); } catch {}
    if (!no || !(no.message || no.code)) throw noConnection();   // a network's own page, not our database saying no
    signedOut(); throw new Error('Please sign in again.');
  }
  if (!r.ok) {
    let m = 'Something went wrong. Please try again.';
    try { m = JSON.parse(text).message || m; } catch {}
    if (m === 'Please sign in again.') signedOut();     // their account was deleted
    throw new Error(m);
  }
  return text ? JSON.parse(text) : null;
}

async function api(path, body) {
  const t = await token();
  const r = await send(`/api/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error((d && d.error) || 'Something went wrong. Please try again.');
  if (!d) throw noConnection();
  return d;
}
const kick = () => api('kick').catch(() => {});

function signedOut() { setSession(null); S.login++; S.home = null; S.pages = {}; store('fs_home', null); showOffline(false); route(); }

// ---------- routing ----------
window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); if (onHome() && Date.now() - S.homeAt > 5000) loadHome(); });
// Coming back from Stripe with the Back button shows a frozen copy of the page: load it fresh.
window.addEventListener('pageshow', (e) => { if (e.persisted) { S.home = null; route(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.session && onHome()) loadHome(); });
// Signing out in one tab signs out the others.
window.addEventListener('storage', (e) => { if (e.key === 'fs_session' && !e.newValue && S.session) signedOut(); });
window.addEventListener('online', () => { if (!S.session) return; if (onHome()) loadHome(); else if (['#/history', '#/motm'].includes(location.hash)) route(); });
const onHome = () => ['', '#', '#/'].includes(location.hash);

async function route() {
  const n = ++S.routes;
  clearInterval(S.poll); clearInterval(S.refreshTimer);
  // A personal invitation link: remember it, and take it out of the address bar.
  const invited = /^#\/join\/([\w-]{8,64})$/.exec(location.hash);
  if (invited) { store('fs_invite', invited[1]); S.home = null; history.replaceState(null, '', '/'); }
  S.homeHtml = null; S.joining = false;
  showTabs(null);
  if (!S.session) return stored('fs_invite') ? renderInvited() : renderSignIn();
  const h = location.hash.replace(/^#/, '') || '/';
  try {
    if (!S.home && !(await fetchHome())) return;
    if (n !== S.routes) return;
    const me = S.home.me;
    if (me.in_club === false && !stored('fs_invite') && !me.has_invite) return renderInviteOnly();
    if (me.in_club) store('fs_invite', null);
    if (mustJoin(S.home)) { S.joining = true; return renderProfile(true); }
    if (S.home.sections.length || me.is_admin) showTabs(h.split('/')[1]);
    if (h.startsWith('/admin') && me.is_admin) { const [, , tab, id] = h.split('/'); return renderAdmin(tab || 'games', id); }
    if (h === '/profile') return renderProfile(false);
    if (h === '/history') return await renderHistory();
    if (h === '/motm') return await renderMotm();
    if (!S.home.sections.length) return renderPending();
    if (h === '/ideas') return renderIdeas();
    return renderHome();
  } catch (e) {
    if (!S.session || n !== S.routes) return;       // they moved on, so this failure is old news
    app.innerHTML = `${topBar()}<div class="card center"><p>${esc(e.message)}</p><button class="btn" id="retry">Try again</button></div>`;
    document.getElementById('retry').onclick = () => { S.home = null; route(); };
  }
}

// The bar for getting around: along the bottom on a phone, at the top on a computer.
const ICONS = {
  games: '<circle cx="12" cy="12" r="9"/><path d="m12 7.5 4.3 3.1-1.6 5h-5.4l-1.6-5zM12 3v4.5M20.5 9.4l-4.2 1.2M17.3 19.3l-2.6-3.7M6.7 19.3l2.6-3.7M3.5 9.4l4.2 1.2"/>',
  history: '<rect x="4" y="5" width="16" height="16" rx="3"/><path d="M4 10h16M8 3v4M16 3v4M8.5 15l2.5 2.3 4.5-4.3"/>',
  motm: '<path d="M8 4h8v6a4 4 0 0 1-8 0zM8 5.5H4.5C4.5 9 6 10.5 8.3 11M16 5.5h3.5c0 3.500-1.500 5-3.800 5.500M12 14v4M8.500 20.500h7M10 18h4"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4.500 20.500c.8-4 3.800-6 7.500-6s6.700 2 7.500 6"/>',
  admin: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
};
function showTabs(page) {
  const nav = document.getElementById('tabbar');
  nav.hidden = page === null;
  document.body.classList.toggle('has-tabs', page !== null);
  document.body.dataset.page = page === null ? '' : page || 'home';
  if (page === null) return;
  const me = S.home.me, waiting = me.is_admin ? S.home.pending_requests : 0;
  const tabs = [['', 'Games', 'games'], ['history', 'My games', 'history'], ['motm', 'MOTM', 'motm'], ['profile', 'Profile', 'profile'],
    ...(me.is_admin ? [['admin', 'Organizer', 'admin']] : [])];
  nav.innerHTML = tabs.map(([k, label, icon]) => `<a href="#/${k}" ${k === (page || '') ? 'aria-current="page"' : ''}>
    <svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[icon]}</svg><span>${label}</span>${k === 'admin' && waiting ? `<span class="dot" aria-label="${waiting} waiting">${waiting}</span>` : ''}</a>`).join('');
}

// Refunds, privacy and how to reach us. People need this before they sign in or pay, so it is a page of its own.
const FOOT = '<p class="center small muted"><a class="foot-link" href="/privacy">Privacy, refunds and contact</a></p>';
// For every screen where someone can be stuck and only the organizer can help.
const ASK = '<p class="center small"><a class="linkbtn foot-link" href="mailto:ackerman.elitesoccer@gmail.com">Questions? Email the organizer</a></p>';

function topBar(right = '') {
  return `<header class="top"><a class="brand" href="#/"><img src="/icons/icon-192.png" alt="">Midwest FC</a>${right}</header>`;
}

// ---------- sign in ----------
const BAD_INVITE = {
  used: ['This link has been used', 'Each invitation works for one person. If you joined with it, sign in with your email. If not, ask the organizer for your own.'],
  expired: ['This invitation has expired', 'Ask the organizer to send you a new one.'],
  locked: ['This invitation is locked', 'The wrong mobile number was entered too many times. Ask the organizer to send you a new one.'],
  full: ['This link has been tried too often', 'If you already started joining, sign in with the same email. If not, ask the organizer to send you a new one.'],
  unknown: ['This invitation doesn\'t work', 'Check that you opened the whole link, or ask the organizer to send you a new one.'],
};

async function renderInvited() {
  let state;
  try { state = await inviteStatus(stored('fs_invite')); } catch (e) {
    app.innerHTML = `${topBar()}<div class="card center"><p>${esc(e.message)}</p><button class="btn" id="retry">Try again</button></div>`;
    document.getElementById('retry').onclick = () => route();
    return;
  }
  if (state === 'ok') return renderSignIn();
  store('fs_invite', null);
  renderBadInvite(state);
}

function renderBadInvite(state) {
  const [title, text] = BAD_INVITE[state] || BAD_INVITE.unknown;
  app.innerHTML = `<div class="hero"><img src="/icons/icon-192.png" alt=""><h1>${esc(title)}</h1><p class="muted">${esc(text)}</p></div>
    <section class="card"><button class="btn" id="in">${S.session ? 'Continue' : 'Sign in'}</button></section>${ASK}`;
  document.getElementById('in').onclick = () => { S.home = null; route(); };
}

// Signed in, but not in the club: never invited, or removed.
function renderInviteOnly() {
  const declined = S.home.memberships.some((m) => m.status === 'declined');
  app.innerHTML = `<div class="hero"><img src="/icons/icon-192.png" alt=""><h1>${declined ? 'Not approved' : 'You need an invitation'}</h1></div>
    <section class="card center"><p>${declined ? 'Your request to join wasn\'t approved. If you think that\'s a mistake, contact the organizer.'
      : 'Midwest FC is invite-only. Ask the organizer to invite your mobile number, then open the personal link they send you.'}</p>
      <p class="muted small">Signed in as ${esc(S.home.me.email)}</p><button class="btn secondary" id="out">Sign out</button></section>${ASK}`;
  document.getElementById('out').onclick = signOut;
}

// Members get a code. A new email address only gets one with an open invitation; the database checks it.
async function sendCode() {
  const invite = stored('fs_invite');
  const done = () => store('fs_code', { email: S.email, at: Date.now() });
  const outage = (e) => new Error(/sending/i.test(e.message) ? 'We couldn\'t send the email. Please try again in a few minutes.'
    : 'Something went wrong on our side. Please try again in a minute.');
  try { await authCall('otp', { email: S.email, create_user: false }); return done(); }
  catch (e) { if (e.status >= 500) throw outage(e); if (e.code !== 'otp_disabled' && e.status !== 422) throw e; }
  // No account yet: only an open invitation, or an organizer's email, can start one.
  try { await authCall('otp', { email: S.email, create_user: true, data: invite ? { invite } : {} }); return done(); }
  catch (e) {
    if (!(e.status >= 500)) throw e;
    // A plain 500 is also how the database refuses an email without an invitation.
    if (e.status > 500 || /sending/i.test(e.message) || (invite && await inviteStatus(invite) === 'ok')) throw outage(e);
    throw new Error(invite ? 'This invitation can\'t be used any more. Ask the organizer for a new one.'
      : 'We don\'t know that email. Check the spelling. If you\'re new, open the personal link the organizer sent you.');
  }
}

function renderSignIn(step, error = '') {
  const invited = Boolean(stored('fs_invite'));
  // Phones often reload the page when someone comes back from their email app: carry on where they were.
  const sent = stored('fs_code');
  if (!step) {
    step = sent && Date.now() - sent.at < 50 * 60e3 ? 'code' : 'email';
    if (step === 'code') S.email = sent.email;
  }
  if (step === 'email') {
    app.innerHTML = `
      <div class="hero"><img src="/icons/icon-192.png" alt=""><h1>${invited ? 'You\'re invited!' : 'Midwest FC'}</h1>
      <p class="muted">${invited ? 'Join Midwest FC pickup soccer' : 'Pickup soccer · members sign-up'}</p></div>
      <form class="card" id="f">
        <label for="email">Your email</label>
        <input id="email" type="email" inputmode="email" autocomplete="email" required placeholder="you@example.com" value="${esc(S.email)}">
        <p class="muted small">We'll email you a sign-in code. No password needed.</p>
        <button class="btn" type="submit">Send my code</button>
        <div class="err" role="alert">${esc(error)}</div>
        ${invited ? '' : '<p class="muted small center">Midwest FC is invite-only. New here? Open the personal link the organizer sent you.</p>'}
      </form>${FOOT}`;
    const f = document.getElementById('f');
    f.onsubmit = async (e) => {
      e.preventDefault();
      S.email = f.email.value.trim().toLowerCase();
      const b = f.querySelector('button'); b.disabled = true; b.textContent = 'Sending…';
      try { await sendCode(); renderSignIn('code'); }
      catch (err) { renderSignIn('email', err.message); }
    };
    return;
  }
  app.innerHTML = `
    <div class="hero"><img src="/icons/icon-192.png" alt=""><h1>Check your email</h1>
    <p class="muted">We sent a code to <b>${esc(S.email)}</b></p></div>
    <form class="card" id="f">
      <label for="code">Enter the code</label>
      <input id="code" type="text" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required placeholder="••••••">
      <button class="btn" type="submit" style="margin-top:14px">Sign in</button>
      <div class="err" role="alert">${esc(error)}</div>
      <p class="center small"><button class="linkbtn" type="button" id="back">Use a different email</button>
      · <button class="linkbtn" type="button" id="again">Send a new code</button></p>
      <p class="muted small center">If the email has a sign-in link instead of a code, just tap the link. Can't find it? Check your spam folder.</p>
    </form>${ASK}`;
  const f = document.getElementById('f');
  f.code.focus();
  document.getElementById('back').onclick = () => { store('fs_code', null); renderSignIn('email'); };
  document.getElementById('again').onclick = async () => {
    try { await sendCode(); f.code.value = ''; toast('New code sent'); } catch (e) { toast(e.message); }
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector('button[type=submit]'), says = f.querySelector('.err'); b.disabled = true; b.textContent = 'Checking…'; says.textContent = '';
    try {
      const d = await authCall('verify', { type: 'email', email: S.email, token: f.code.value.replace(/\D/g, '') });
      if (!d.access_token) throw noConnection();      // an answer cut off halfway
      setSession(d);
      store('fs_code', null); store('fs_home', null); S.login++;
      S.home = null; location.hash = '#/'; route();
    } catch (err) {
      // Only a real "no" means the code is wrong. After anything else the same code may still work, so keep it in the box.
      const wrong = err.answered && err.status >= 400 && err.status < 500 && err.status !== 429;
      b.disabled = false; b.textContent = 'Sign in';
      says.textContent = wrong ? 'That code didn\'t work. Check it, or send a new one.'
        : err.status >= 500 ? 'Something went wrong on our side. Please try again in a minute.' : err.message;
      if (wrong) f.code.select();
    }
  };
}

// ---------- profile + membership requests ----------
const showPhone = (p) => String(p || '').replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');

function renderProfile(first) {
  const h = S.home, me = h.me, joining = me.in_club === false;
  const updating = first && !joining && me.full_name;   // a member who only has to accept a new waiver
  const requestable = first ? [] : h.memberships.filter((m) => !['pending', 'approved'].includes(m.status));
  const statusText = { approved: 'Member', pending: 'Waiting for approval', declined: 'Not approved', removed: 'Removed' };
  app.innerHTML = `${first ? '' : topBar(h.sections.length ? '' : '<a class="iconbtn" href="#/">Back</a>')}
    ${first ? `<div class="hero"><img src="/icons/icon-192.png" alt=""><h1>${updating ? 'One quick thing' : 'Join Midwest FC'}</h1>
      <p class="muted">${updating ? 'Our waiver has changed. Please read it and accept it to carry on.' : 'Tell us who you are.'}${joining ? ' The organizer approves new players, and we\'ll email you when you\'re in.' : ''}</p></div>` : ''}
    <form class="card" id="f">
      ${first ? '' : '<h2>Your profile</h2>'}
      <label for="n">${first ? 'Full name' : 'Name other players see'}</label>
      <input id="n" type="text" autocomplete="name" required placeholder="First and last name" value="${esc(me.full_name)}">
      <p class="muted small">Shown on the player list. ${first ? 'You can change it later.' : 'Change it whenever you like.'}</p>
      <label for="p">Mobile number</label>
      <input id="p" type="tel" autocomplete="tel" aria-describedby="p-err p-note" ${joining ? 'required' : ''} ${me.phone_locked ? 'readonly' : ''} placeholder="(555) 123-4567" value="${esc(showPhone(me.phone))}">
      <div class="err" id="p-err" role="alert"></div>
      <p class="muted small" id="p-note">${joining ? 'Use the number your invitation was sent to. ' : ''}Only organizers can see your number.${joining ? ' They also keep the name and number you were invited with.' : ''}${me.phone_locked ? ' New number? Ask the organizer to change it.' : ''}</p>
      ${!first ? `<label>Your groups</label>
        ${h.memberships.map((m) => `<div class="row-item"><div class="who"><b>${esc(m.category)}</b></div>
          ${m.status ? `<span class="tag ${m.status === 'approved' ? '' : m.status === 'pending' ? 'warn' : 'grey'}">${statusText[m.status]}</span>` : '<span class="tag grey">Not a member</span>'}</div>`).join('')}` : ''}
      ${requestable.length ? `<label>Ask to join</label>
        ${requestable.map((m) => `<label class="check"><input type="checkbox" name="req" value="${esc(m.category_id)}"> ${esc(m.category)}</label>`).join('')}
        <p class="muted small">The organizer approves requests. You'll get an email once you're in.</p>` : ''}
      ${me.waiver ? '' : `<div class="waiver">${esc(h.waiver.text)}</div>
        <label class="check"><input type="checkbox" id="w" required> I am 18 or older, and I have read and agree to this</label>`}
      ${first ? `<p class="muted small">How we use your details: <a href="/privacy">privacy, refunds and contact</a>.</p>` : ''}
      <button class="btn" type="submit" style="margin-top:18px">${first ? (joining ? 'Send my request' : 'Continue') : 'Save'}</button>
      <div class="err" id="f-err" role="alert"></div>
      ${updating ? '<p class="muted small">Don\'t agree? Email <a href="mailto:ackerman.elitesoccer@gmail.com">ackerman.elitesoccer@gmail.com</a> and we\'ll sort out any game you\'ve paid for.</p>' : ''}
      ${first && !joining && !updating ? '' : `<p class="center small muted">Signed in as ${esc(me.email)} · <button class="linkbtn" type="button" id="out">Sign out</button></p>`}
    </form>${first ? '' : (h.sections.length ? ideaLink() : '') + FOOT}`;
  const f = document.getElementById('f');
  const out = document.getElementById('out');
  if (out) out.onclick = signOut;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const req = [...f.querySelectorAll('input[name=req]:checked')].map((x) => x.value);
    const b = f.querySelector('button[type=submit]'); b.disabled = true;
    f.querySelectorAll('.err').forEach((x) => { x.textContent = ''; }); f.p.removeAttribute('aria-invalid');
    try {
      if (me.in_club === false) {
        const r = await rpc('redeem_invite', { p_phone: f.p.value, p_full_name: f.n.value, p_accept_waiver: !!me.waiver || f.w.checked, p_token: stored('fs_invite'),
          p_waiver_version: h.waiver ? h.waiver.version : null });
        if (r.state) { store('fs_invite', null); return renderBadInvite(r.state); }
        if (r.error) throw Object.assign(new Error(r.error), { field: r.field });
        kick();
      } else await rpc('save_profile', { p_full_name: f.n.value, p_phone: f.p.value, p_accept_waiver: !!(f.w && f.w.checked), p_request: req.length ? req : null,
        p_waiver_version: h.waiver ? h.waiver.version : null });
      if (req.length) kick();
      S.home = null; location.hash = '#/'; toast(req.length || joining ? 'Request sent ✓' : 'Saved'); route();
    } catch (err) {
      b.disabled = false;
      const onPhone = err.field === 'phone';
      document.getElementById(onPhone ? 'p-err' : 'f-err').textContent = err.message;
      if (onPhone) { f.p.setAttribute('aria-invalid', 'true'); f.p.focus(); f.p.scrollIntoView({ block: 'center' }); }
    }
  };
}

async function signOut() {
  // On bad signal, don't keep someone waiting to be signed out of this phone.
  await Promise.race([signOutServer(), new Promise((r) => setTimeout(r, 4000))]);
  store('fs_push_on', null); store('fs_push_dismissed', null);
  signedOut();
}

// Stops this device getting the person's notifications, and ends the session on the server too. The token is read once,
// at the start: this can still be running when the next person signs in on this phone.
async function signOutServer() {
  try {
    const c = await config(), t = await token();
    if (!t) return;
    const post = (path, body) => fetch(`${c.supabaseUrl}/${path}`, { method: 'POST', keepalive: true, body,
      headers: { apikey: c.supabaseKey, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' } }).catch(() => {});
    const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration().catch(() => null);
    const sub = reg && reg.pushManager && await reg.pushManager.getSubscription().catch(() => null);
    if (sub) await Promise.all([post('rest/v1/rpc/remove_push', JSON.stringify({ p_endpoint: sub.endpoint })), sub.unsubscribe().catch(() => {})]);
    await post('auth/v1/logout?scope=local');
  } catch {}
}

function renderPending() {
  const h = S.home;
  const pending = h.memberships.filter((m) => m.status === 'pending');
  app.innerHTML = `${topBar('<a class="iconbtn" href="#/profile">Profile</a>')}
    <div class="hero"><img src="/icons/icon-192.png" alt=""><h1>Almost there</h1></div>
    <section class="card center">
      ${pending.length ? `<p>Thanks, <b>${esc(h.me.full_name)}</b>! Your request to join <b>${pending.map((m) => esc(m.category)).join('</b> and <b>')}</b>
        is waiting for the organizer's approval.</p><p class="muted">We'll email you at ${esc(h.me.email)} as soon as you're approved.
        Then you'll see the games here and can sign up when sign-ups open.</p>`
        : '<p>There are no game groups right now.</p>'}
      <a class="btn secondary" href="#/profile" style="margin-top:8px">View my profile</a>
    </section>
    ${ASK}<p class="center small"><button class="linkbtn muted" id="out">Sign out</button></p>`;
  document.getElementById('out').onclick = signOut;
  clearInterval(S.poll); clearInterval(S.refreshTimer);
  S.refreshTimer = setInterval(() => { if (!document.hidden) { S.home = null; route(); } }, 60000);
}

// ---------- home ----------
// Has this person still to fill in the first form?
function mustJoin(home) {
  const asked = home.memberships.some((m) => m.status === 'pending' || m.status === 'approved');
  return !home.me.full_name || !home.me.waiver || (!home.me.is_admin && !asked) || home.me.in_club === false;
}

// Asks for the home screen. False means the answer was ignored: the person signed out, or a newer answer got here first.
async function fetchHome() {
  const n = ++S.asked, login = S.login;
  const home = await rpc('get_home');
  if (!S.session || S.login !== login || (n < S.applied && S.home)) return false;
  S.applied = n; S.home = home; S.homeAt = Date.now();
  S.skew = new Date(home.server_now).getTime() - Date.now();
  // Kept on this device, so the app opens at once next time and still shows something without signal.
  store('fs_home', { at: S.homeAt, skew: S.skew, home });
  return true;
}
function savedHome() {
  const c = stored('fs_home');
  const recent = c && c.home && c.home.me && (c.home.me.waiver || c.home.waiver) && Array.isArray(c.home.sections) && Date.now() - c.at < 12 * 3600e3;
  // A game that has finished since then would look wrong, so wait for the real answer instead.
  return recent && c.home.sections.every((s) => viewsOf(s).every((v) => new Date(v.game.ends_at) > Date.now())) ? c : null;
}

async function loadHome() {
  try { await fetchHome(); } catch (e) { if (e.network && S.session) showOffline(true); }
  if (!S.session || !S.home || !onHome()) return;
  if (S.joining && mustJoin(S.home)) return;      // don't wipe what they are typing
  if (document.body.classList.contains('has-tabs') && S.home.sections.length) renderHome(); else route();
}

function remaining(iso) {
  const ms = new Date(iso) - Date.now() - (S.skew || 0);   // skew = server clock − phone clock
  if (ms <= 0) return '0:00';
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function inQuietNow() {
  const hr = Number(fmt(new Date(), { hour: 'numeric', hourCycle: 'h23' }));
  return hr >= 22 || hr < 9;
}

// "Tonight", "Tomorrow", "In 3 days", by the calendar in Chicago rather than on the phone.
function howSoon(iso) {
  const now = Date.now() + (S.skew || 0);
  const day = (t) => Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(t));
  const days = Math.round((day(new Date(iso)) - day(now)) / 864e5);
  if (days <= 0) return Number(fmt(iso, { hour: 'numeric', hourCycle: 'h23' })) >= 17 ? 'Tonight' : 'Today';
  return days === 1 ? 'Tomorrow' : days < 7 ? `In ${days} days` : 'Next game';
}

// What happens to their money, said before they pay. The cases match pay_info in schema.sql: a hold is only used
// in the last 6 days before the drop deadline, and from 5 minutes before it the card is charged at once.
function chargeTerms(g) {
  if (!g.price_cents) return '';
  const price = money(g.price_cents), by = whenOf(g.drop_deadline_at), left = new Date(g.drop_deadline_at) - Date.now() - (S.skew || 0);
  if (left <= 5 * 60e3) return `Your card is charged ${price} now. If you drop out, you get it back only if someone takes your spot. If we cancel the game, you get a full refund.`;
  if (left >= 6 * 864e5) return `Your card is charged ${price} now. Drop out before ${timeOf(g.drop_deadline_at)} ${dayOf(g.drop_deadline_at)} for a full refund. After that, you're refunded only if someone takes your spot.`;
  return `We hold ${price} on your card now and charge it ${by}. Drop out before then and you pay nothing. After that, you're refunded only if someone takes your spot.`;
}
// The time limit depends on when the spot opens, so don't promise one of the two.
const OFFER_TIME = '2 hours, or 30 minutes close to kickoff';

// What a cancelled game means for the money of someone who paid. The same promise as the message in admin_cancel_game.
const MONEY_BACK = {
  refund_pending: 'Your payment is being returned automatically.',
  released: 'The hold on your card was released, so you weren\'t charged.',
  refunded: 'Your payment was refunded.',
  refund_failed: 'Your bank couldn\'t accept the refund. The organizer will pay you back another way.',
};

function actionHtml(v, me) {
  const g = v.game, my = v.my, price = money(g.price_cents), gid = g.id, free = !g.price_cents;
  const active = my && ['holding', 'confirmed', 'waitlisted', 'offered'].includes(my.status) ? my : null;
  const full = g.spots_taken >= g.max_players;
  const terms = free ? '' : `<div class="sub">${chargeTerms(g)}</div>`;
  const btn = (act, label, cls = '') => `<button class="btn ${cls}" data-act="${act}" data-game="${gid}">${label}</button>`;
  // The time first, then how long that is: a countdown alone makes people do sums.
  const until = (iso, pauses) => {
    const ms = new Date(iso) - Date.now() - (S.skew || 0), quiet = inQuietNow();
    return `<div class="sub">${free ? 'Take it' : 'Pay'} by <b>${esc(whenDay(iso))}</b>${quiet ? (pauses ? ' (clock paused overnight)' : '')
      : g.phase === 'open' && ms < 864e5 ? ` <span class="nowrap">(<b class="countdown" data-until="${iso}">${remaining(iso)}</b> left)</span>` : ''} or it goes to the next person.</div>`;
  };
  const link = (act, label) => `<div class="center"><button class="linkbtn" data-act="${act}" data-game="${gid}">${label}</button></div>`;

  if (g.phase === 'cancelled') {
    const back = my && MONEY_BACK[my.pay_state];
    return `<div class="status off">Game cancelled${g.cancel_reason ? `<small>${esc(g.cancel_reason)}</small>` : ''}${back ? `<small><b>${back}</b></small>` : ''}</div>`;
  }
  if (active && active.status === 'confirmed') {
    const held = active.pay_state === 'authorized';
    return `<div class="status in">You're in ✓<small>${active.is_manual ? 'Added by the organizer' :
      held ? `Card on hold for ${price}, charged ${whenOf(g.drop_deadline_at)}` : free ? 'Free game' : new Date(g.drop_deadline_at) - Date.now() - (S.skew || 0) > 0 ? `Paid. Full refund if you drop out by ${whenOf(g.drop_deadline_at)}` : 'Paid'}</small></div>
      ${btn('calendar', 'Add to calendar', 'ghost')}
      ${link('drop', 'I can\'t make it — drop out')}`;
  }
  if (active && active.status === 'holding') {
    return `${btn('pay', `Finish paying ${price}`)}
      <div class="sub">Your spot is held for <b class="countdown" data-until="${active.hold_expires_at}">${remaining(active.hold_expires_at)}</b></div>${terms}
      ${link('drop', 'Release my spot')}`;
  }
  if (active && active.status === 'offered' && active.reserved_by) {
    const why = active.reserved_by === 'motm' ? '🏆 Your MOTM spot' : active.reserved_by === 'card' ? 'Please pay again' : 'Spot saved for you';
    return `<div class="status reserved">${why}<small>${active.reserved_by === 'motm' ? 'You won Man of the Match — pay to confirm' : active.reserved_by === 'card' ? 'The hold on your card ran out, so you haven\'t paid yet' : 'The organizer saved it — pay to confirm'}</small></div>
      ${until(active.offer_expires_at)}
      ${btn('pay', `Pay ${price} to confirm`)}${terms}
      ${link('drop', 'I can\'t make it — release my spot')}`;
  }
  if (active && active.status === 'offered') {
    return `${until(active.offer_expires_at, true)}
      ${btn('pay', free ? 'Take my spot' : `Take my spot · ${price}`)}${terms}
      ${link('drop', 'No thanks, give it to the next person')}`;
  }
  if (active && active.status === 'waitlisted' && g.phase === 'closed') {
    return '<div class="status off">Sign-ups closed<small>You didn\'t get a spot this time. Being on the waitlist is free.</small></div>';
  }
  if (active && active.status === 'waitlisted') {
    return `<div class="status wait">You're #${active.position} on the waitlist<small>We'll tell you the moment a spot opens. You'll have ${OFFER_TIME}, to ${free ? 'take it' : 'pay'}.</small></div>
      ${link('drop', 'Leave the waitlist')}`;
  }
  if (g.phase === 'upcoming') {
    const soon = new Date(g.opens_at) - Date.now() - (S.skew || 0) < 864e5;   // the button appears by itself when this reaches zero
    return `<div class="status off">Sign-ups open ${whenOf(g.opens_at)}<small>${soon ? `In <b class="countdown" data-until="${g.opens_at}">${remaining(g.opens_at)}</b>` : longDay(g.opens_at)}</small></div>`;
  }
  if (g.phase !== 'open') return `<div class="status off">Sign-ups closed</div>`;
  if (me.blocked) return `<div class="status off">Contact the organizer to play</div>`;
  if (full) return `${btn('pay', 'Join the waitlist')}
      <div class="sub">Free to join. If a spot opens, you'll have ${OFFER_TIME}, to ${free ? 'take it' : 'pay ' + price}.</div>`;
  if (free) return `${btn('pay', 'Sign up — free')}<div class="sub">No payment needed for this game.</div>`;
  return `${btn('pay', `Sign up & pay ${price}`)}${terms}`;
}

const viewsOf = (sec) => sec.views || (sec.view ? [sec.view] : []);

// The spots as a row of shirts, filled as people join. A light one is held for someone who hasn't paid yet.
// The number beside them says the same, so screen readers skip the shirts.
function shirtsHtml(v) {
  const g = v.game, total = g.max_players;
  if (total > 30) return `<div class="bar"><span style="width:${Math.min(100, Math.round((g.spots_taken / total) * 100))}%"></span></div>`;
  const kind = (i) => (i < v.confirmed.length ? 'on' : i < g.spots_taken ? 'held' : '');
  return `<div class="shirts" aria-hidden="true" style="--cols:${total > 12 ? Math.ceil(total / 2) : total}">${Array.from({ length: total }, (_, i) => `<i class="${kind(i)}"></i>`).join('')}</div>`;
}

function sectionHtml(sec, me) {
  const views = viewsOf(sec);
  const lm = sec.last_motm;
  const head = `<h2 class="section-title">${esc(sec.category)}</h2>` +
    (lm && lm.winners ? `<a class="motm-line" href="#/motm"><span class="ico">🏆</span><span class="txt"><small>Man of the Match · ${esc(dayOf(lm.kickoff_at))}</small>
      <b>${lm.winners.map((w) => esc(w.name) + (w.me ? ' (you!)' : '')).join(' & ')}</b></span><span class="chev">›</span></a>` : '');
  if (!views.length) {
    return `${head}<section class="card game empty"><div class="kicker">Next game</div><h1>Coming soon</h1>
      <div class="meta">No ${esc(sec.category)} are scheduled yet. You'll get an email when sign-ups open.</div></section>`;
  }
  return head + views.map((v) => gameBlockHtml(v, me)).join('') +
    (sec.upcoming.length ? `<section class="card"><details data-cat="${esc(sec.category_id)}"><summary>Upcoming ${esc(sec.category)} (${sec.upcoming.length})</summary>
      ${sec.upcoming.map((u) => `<div class="row-item"><div class="who"><b>${esc(longDay(u.kickoff_at))}</b>
        <span>${u.cancelled ? 'Cancelled' : `${esc(timeOf(u.kickoff_at))} · sign-ups open ${esc(whenOf(u.opens_at))}, ${esc(dayOf(u.opens_at))}`}</span></div></div>`).join('')}
      </details></section>` : '');
}

function gameBlockHtml(v, me) {
  const g = v.game;
  // An organizer can still fill the spot after sign-ups close, so this doesn't say a refund is impossible. Released means the card was never charged.
  const late = v.my && v.my.status === 'dropped' && v.my.pay_state !== 'released' && {
    pending: 'You dropped out after the deadline. If someone takes your spot, you\'ll be refunded automatically.',
    forfeited: 'You dropped out after the deadline and nobody has taken your spot, so you haven\'t been refunded.',
  }[v.my.late_drop_refund];
  const lateDrop = late ? `<div class="notice warn">${late}</div>` : '';
  const names = (list, extra) => list.map((p) => `<li class="${p.me ? 'me' : ''}"><span class="nm">${esc(p.name)}</span>${trophyHtml(p.badges)}${extra(p)}${p.me ? ' <span class="tag">You</span>' : ''}</li>`).join('');
  const left = g.max_players - g.spots_taken;
  return `<div class="game-block"><div class="game-main">${lateDrop}
    <section class="card game">
      <div class="kicker">${g.is_test ? 'Test game · practice sign-up' : g.phase === 'cancelled' ? 'Next game' : howSoon(g.kickoff_at)}</div>
      <h1>${esc(dayOf(g.kickoff_at))}</h1>
      <div class="meta">${esc(timeOf(g.kickoff_at))} – ${esc(timeOf(g.ends_at))} · ${esc(g.location)}</div>
      ${g.phase === 'cancelled' ? '' : `<div class="spots"><b>${g.spots_taken}</b><span class="of">/${g.max_players}</span><span class="label">spots taken${g.phase === 'open' && left > 0 && left <= 5 ? ` · <b class="few">${left} left</b>` : ''}${g.waitlist_count ? ` · ${g.waitlist_count} waiting` : ''}</span></div>
      ${shirtsHtml(v)}`}
      ${actionHtml(v, me)}
    </section></div>
    <div class="game-lists">${`${g.phase === 'cancelled' || !(v.confirmed.length || (v.reserved || []).length || v.paying_count) ? '' : `<section class="card">
      <h2>Playing (${v.confirmed.length})</h2>
      ${v.confirmed.length ? `<ol class="names">${names(v.confirmed, () => '')}</ol>`
        : ''}
      ${(v.reserved || []).length ? `<p class="muted small" style="margin-bottom:4px">Spots saved (waiting for payment):</p>
        <ul class="names reserved">${v.reserved.map((p) => `<li class="${p.me ? 'me' : ''}"><span class="nm">${esc(p.name)}</span>${trophyHtml(p.badges)}
          <span class="tag warn">${p.reason === 'motm' ? '🏆 MOTM spot' : 'Saved'}</span>${p.me ? ' <span class="tag">You</span>' : ''}</li>`).join('')}</ul>` : ''}
      ${v.paying_count ? `<p class="muted small">+ ${v.paying_count} paying right now</p>` : ''}
    </section>`}
    ${v.waitlist.length && g.phase !== 'cancelled' ? `<section class="card"><h2>Waitlist (${v.waitlist.length})</h2>
      <ol class="names">${names(v.waitlist, (p) => (p.offered ? ' <span class="tag warn">Spot offered</span>' : ''))}</ol></section>` : ''}`.trim()}</div></div>`;
}

function renderHome() {
  const h = S.home;
  if (!h.sections.length) return renderPending();
  const params = new URLSearchParams(location.search);
  let banner = '';
  // Look at the game that was just paid for: being in another game says nothing about this payment.
  const paidGame = Number(params.get('game'));
  const confirmedNow = h.sections.some((s) => viewsOf(s).some((v) => v.my && v.my.status === 'confirmed' && (!paidGame || v.game.id === paidGame)));
  if (params.get('paid')) {
    S.paidChecks = (S.paidChecks || 0) + 1;
    // Stripe's message can be slow, so have the server ask.
    if (!confirmedNow && paidGame && S.paidChecks % 8 === 1) api('confirm', { game_id: paidGame }).catch(() => {});
    const waited = !confirmedNow && S.paidChecks > 24;   // about a minute
    banner = waited ? `<div class="notice warn"><b>We're still checking your payment.</b> We'll email you when it's settled. If your spot was already gone, your money is returned automatically.</div>`
      : confirmedNow ? `<div class="notice ok"><b>Payment received — you're in!</b></div>`
      : `<div class="notice ok"><b>Payment received.</b> Confirming your spot…</div>`;
    if (confirmedNow || waited) { S.paidChecks = 0; S.unpaidAt = 0; history.replaceState(null, '', '/' + location.hash); }
    else { clearTimeout(S.paidTimer); S.paidTimer = setTimeout(loadHome, 2500); }
  } else if (params.get('checkout') === 'cancelled') {
    history.replaceState(null, '', '/' + location.hash);
    S.unpaidAt = Date.now();
  }
  if (!params.get('paid') && Date.now() - (S.unpaidAt || 0) < 10 * 60e3) {
    banner = `<div class="notice warn">You didn't finish paying. If your spot is still held, you can finish within a few minutes.</div>`;
  }
  const pendingOther = h.memberships.filter((m) => m.status === 'pending');
  const adminNote = h.me.is_admin && h.pending_requests ? `<a class="notice info row" href="#/admin/members" style="display:flex;text-decoration:none;color:inherit">
      <span><b>${h.pending_requests} membership request${h.pending_requests > 1 ? 's' : ''}</b> waiting for you</span><span class="tag warn">Review</span></a>` : '';

  const low = h.me.is_admin ? lowGames(h.sections) : '';
  const lowNote = low ? `<a class="notice info row" href="#/admin/games" style="display:flex;text-decoration:none;color:inherit">
      <span><b>${esc(low)}</b></span><span class="tag warn">Add games</span></a>` : '';

  // Someone on the waitlist has 30 minutes to 2 hours to answer an offer, so that is when notifications matter most.
  const waiting = h.sections.some((s) => viewsOf(s).some((v) => v.my && v.my.status === 'waitlisted'));
  // A long voting list must not push down a spot that is waiting to be taken or paid for.
  const needsTap = h.sections.some((s) => viewsOf(s).some((v) => v.my && ['holding', 'offered'].includes(v.my.status)
    || (v.game.phase === 'open' && !(v.my && ['confirmed', 'waitlisted'].includes(v.my.status)))));
  const ballots = (h.motm_ballots || []).map(ballotHtml).join('');
  const html = `${topBar(`<div class="me-line"><span>${esc(h.me.full_name)}</span>${trophyHtml(h.me.badges)}</div>`)}
    ${banner}${adminNote}${lowNote}
    ${pendingOther.length ? `<div class="notice info small">Waiting for approval: ${pendingOther.map((m) => esc(m.category)).join(', ')}</div>` : ''}
    ${needsTap ? '' : ballots}
    ${waiting ? pushCard() : ''}
    ${h.sections.map((s) => sectionHtml(s, h.me)).join('')}
    ${needsTap ? ballots : ''}
    ${waiting ? '' : pushCard()}
    <div class="foot-links">${ideaLink()}${ASK}</div>`;

  // Redrawing would interrupt someone reading, scrolling or using a screen reader, so only do it when something changed.
  const look = html.replace(/(class="countdown"[^>]*>)[^<]*/g, '$1');
  if (look !== S.homeHtml || !S.homeNode.isConnected) {
    S.homeHtml = look;
    drawHome(html);
    S.homeNode = app.firstElementChild;
  }
  homeTimers();
}

function drawHome(html) {
  const open = [...app.querySelectorAll('details[data-cat]')].filter((x) => x.open).map((x) => x.dataset.cat);
  const at = document.activeElement && app.contains(document.activeElement) ? document.activeElement.dataset : {};
  app.innerHTML = html;
  app.querySelectorAll('details[data-cat]').forEach((x) => { x.open = open.includes(x.dataset.cat); });
  const same = at.act ? `[data-act="${at.act}"][data-game="${at.game}"]` : at.who ? `[data-vote="${at.vote}"][data-who="${at.who}"]` : null;
  if (same && app.querySelector(same)) app.querySelector(same).focus({ preventScroll: true });

  app.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => handleAction(b.dataset.act, Number(b.dataset.game), b); });
  app.querySelectorAll('[data-vote]').forEach((b) => {
    b.onclick = async () => {
      const game = Number(b.dataset.vote), ballot = S.home.motm_ballots.find((x) => x.game_id === game);
      const before = ballot.my_vote;
      ballot.my_vote = b.dataset.who; renderHome();      // show the choice at once; loadHome puts it right if saving fails
      try { const r = await rpc('motm_vote', { p_game: game, p_candidate: b.dataset.who }); toast(`Vote saved for ${r.name} ✓`); }
      catch (e) { toast(e.message, 5000); ballot.my_vote = before; }
      await loadHome();
    };
  });
  const pushBtn = document.getElementById('push-on');
  if (pushBtn) pushBtn.onclick = enablePush;
  const pushNo = document.getElementById('push-no');
  if (pushNo) pushNo.onclick = () => { store('fs_push_dismissed', true); renderHome(); };
}

function homeTimers() {
  clearInterval(S.poll);
  S.poll = setInterval(() => {
    let expired = false;
    app.querySelectorAll('.countdown').forEach((el) => {
      el.textContent = remaining(el.dataset.until);
      if (el.textContent === '0:00') expired = true;
    });
    if (expired) { clearInterval(S.poll); setTimeout(loadHome, 300 + Math.random() * 500); }
  }, 1000);
  clearInterval(S.refreshTimer);
  S.refreshTimer = setInterval(() => { if (!document.hidden) loadHome(); }, 30000);
}

const viewOf = (gameId) => S.home.sections.flatMap(viewsOf).find((v) => v.game.id === gameId);

async function addToCalendar(g) {
  const pick = await modal({ title: 'Add to calendar', buttons: [{ label: 'Google Calendar', cls: 'secondary', value: 'google' },
    { label: 'Apple or Outlook', cls: 'secondary', value: 'file' }, { label: 'Cancel', cls: 'secondary', value: null }] });
  if (!pick) return;
  const t = (iso) => new Date(iso).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const sec = (iso) => Math.floor(new Date(iso) / 1000);
  const url = pick === 'google'
    ? `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: 'Midwest FC soccer',
      dates: `${t(g.kickoff_at)}/${t(g.ends_at)}`, location: g.location, details: `Any changes show in the app: ${location.origin}` })}`
    : `/api/calendar?start=${sec(g.kickoff_at)}&end=${sec(g.ends_at)}`;
  if (pick === 'google' || standalone) window.open(url, '_blank', 'noopener'); else location.href = url;
}

async function handleAction(act, gameId, btn) {
  let view = viewOf(gameId);
  if (!view) return;
  if (act === 'calendar') return addToCalendar(view.game);
  // The screen may be the copy saved on this phone. Before changing anything, make sure it is what's true now.
  if (Date.now() - S.homeAt > 60000) {
    const before = view.my && view.my.status;
    btn.disabled = true; btn.textContent = 'One moment…'; S.homeHtml = null;
    await loadHome();
    view = viewOf(gameId);
    if (Date.now() - S.homeAt > 60000) return toast('Couldn\'t connect. Check your internet connection and try again.', 5000);
    if (!view || (view.my && view.my.status) !== before) return toast('This just changed. Please take another look.', 5000);
    btn = app.querySelector(`[data-act="${act}"][data-game="${gameId}"]`);
    if (!btn) return;
  }
  const g = view.game, my = view.my;
  if (act === 'pay') {
    btn.disabled = true; btn.textContent = 'One moment…'; S.homeHtml = null;
    try {
      const r = await api('checkout', { game_id: gameId });
      if (r.action === 'redirect') { location.href = r.url; return; }
      if (r.action === 'waitlisted') toast(`You're #${r.position} on the waitlist`);
      if (r.action === 'confirmed') toast('You\'re in! ✓');
      await loadHome();
    } catch (e) { toast(e.message, 5000); await loadHome(); }
    return;
  }
  if (act === 'drop') {
    let title = 'Drop out?', text = '', yes = 'Yes, drop me', no = 'Keep my spot';
    if (my.status === 'holding') { title = 'Release your spot?'; text = 'Someone else will be able to take it.'; yes = 'Release it'; }
    else if (my.status === 'waitlisted') { title = 'Leave the waitlist?'; text = 'You\'ll lose your place in line.'; yes = 'Leave waitlist'; no = 'Stay on it'; }
    else if (my.status === 'offered' && my.reserved_by) { title = 'Release your saved spot?'; text = 'It will go to the next person.'; yes = 'Release it'; }
    else if (my.status === 'offered') { title = 'Turn down this spot?'; text = 'It will be offered to the next person.'; yes = 'Give it away'; }
    else if (my.is_manual || !g.price_cents) text = 'Your spot will go to the next person.';
    else if (new Date() < new Date(g.drop_deadline_at)) text = `You'll get your ${money(g.price_cents)} back automatically.`;
    else if (g.phase === 'open') text = `It's past the drop deadline (${whenOf(g.drop_deadline_at)}), so you'll only get a refund if someone takes your spot.`;
    else text = 'Sign-ups are closed, so you\'ll only get a refund if the organizer still fills your spot.';
    const ok = await modal({ title, text: esc(text), buttons: [{ label: yes, cls: 'danger', value: true }, { label: no, cls: 'secondary', value: false }] });
    if (!ok) return;
    btn.disabled = true; btn.textContent = 'One moment…'; S.homeHtml = null;
    try { const r = await rpc('drop_out', { p_game: gameId }); S.unpaidAt = 0; kick(); toast(r.message, 6000); } catch (e) { toast(e.message); }
    await loadHome();
  }
}

// ---------- Man of the Match ----------
function ballotHtml(b) {
  const voted = b.candidates.find((c) => c.id === b.my_vote);
  const list = `<div class="vote-list">${b.candidates.map((c) => `<button class="vote ${c.id === b.my_vote ? 'on' : ''}" aria-pressed="${c.id === b.my_vote}" data-vote="${b.game_id}" data-who="${c.id}">
      <span>${esc(c.name)} ${trophyHtml(c.badges)}</span>${c.id === b.my_vote ? '<span class="tick">✓</span>' : ''}</button>`).join('')}</div>`;
  return `<section class="card ballot">
    <div class="kicker">⭐ Vote · Man of the Match</div>
    <h2>${esc(b.category)} · ${esc(dayOf(b.kickoff_at))}</h2>
    ${voted ? `<details data-cat="vote-${b.game_id}"><summary>You voted for ${esc(voted.name)}. Change it?</summary>
      <p class="muted small" style="margin:0 0 10px">You can until ${esc(whenDay(b.closes_at))}.</p>${list}</details>`
      : `<p class="muted small" style="margin:0 0 10px">Who was the best player? Voting closes ${esc(whenDay(b.closes_at))}. The winner gets a spot saved in the next game.</p>${list}`}
  </section>`;
}

// Shows a page straight away from the last visit, then again if anything changed since.
async function showPage(fn, draw) {
  const here = location.hash;
  let html = S.pages[fn];
  app.innerHTML = html || `${topBar()}<div class="loading"><div class="spinner"></div></div>`;
  let d;
  try { d = await rpc(fn); } catch (e) { if (movedOn(here)) return; if (!html || !e.network) throw e; return showOffline(true); }
  if (movedOn(here)) return;
  if (draw(d) !== html) { html = S.pages[fn] = draw(d); app.innerHTML = html; }
}

const renderMotm = () => showPage('motm_history', motmHtml);
function motmHtml(d) {
  const medal = (i) => ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
  return `${topBar()}
    <h1 class="section-title">🏆 Man of the Match</h1>
    ${d.open.map((o) => `<div class="notice info small">Voting open for ${esc(o.category)} on ${esc(dayOf(o.kickoff_at))} until ${esc(whenDay(o.closes_at))}.</div>`).join('')}
    <section class="card"><h2>Most wins</h2>
      ${d.leaders.length ? `<ol class="leaders">${d.leaders.map((l, i) => `<li class="${l.me ? 'me' : ''}"><span class="pos">${medal(i)}</span>
        <span class="nm">${esc(l.name)}${l.me ? ' <span class="tag">You</span>' : ''}</span><b>${l.wins}</b></li>`).join('')}</ol>`
        : '<p class="muted">No winners yet. After each game, the players vote and the winner shows up here.</p>'}
    </section>
    <section class="card"><h2>Past winners</h2>
      ${d.results.length ? d.results.map((r) => `<div class="row-item"><div class="who"><b>${esc(dayOf(r.kickoff_at))} ${badgeHtml([r.badge])}</b>
        <span>${r.winners.length ? r.winners.map((w) => `${esc(w.name)}${w.me ? ' (you)' : ''} · ${w.votes} vote${w.votes === 1 ? '' : 's'}`).join(' & ') : 'No votes'}</span></div>
        ${r.winners.length ? '<span class="trophy">🏆</span>' : ''}</div>`).join('')
        : '<p class="muted">Nothing yet.</p>'}
      <p class="muted small">Only players who played a game can vote, and not for themselves. Voting closes the Monday after at 10 AM; ties share the award.</p>
    </section>`;
}

// ---------- push notifications ----------
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;

function pushCard() {
  const canPush = 'PushManager' in window && 'Notification' in window && Notification.permission !== 'denied';
  if (stored('fs_push_on') && canPush && Notification.permission === 'granted') return '';
  if (stored('fs_push_dismissed')) return canPush ? '<p class="center small"><button class="linkbtn muted" id="push-on">Turn on notifications</button></p>' : '';
  if (canPush) {
    return `<div class="notice info"><div class="row"><div><b>Get notified</b><br><span class="muted small">Know right away when sign-ups open or a spot frees up.</span></div>
      <button class="btn small dark" id="push-on">Turn on</button></div>
      <div class="center"><button class="linkbtn muted" id="push-no">Not now</button></div></div>`;
  }
  if (isIOS && !standalone) {
    return `<div class="notice info"><b>Tip: get notifications on iPhone</b><br>
      <span class="small">In Safari, tap Share (it may be behind the <b>•••</b> button), then <b>Add to Home Screen</b>. Open Midwest FC from your home screen and tap "Turn on".
      You'll get emails either way.</span>
      <div class="center"><button class="linkbtn muted" id="push-no">Got it</button></div></div>`;
  }
  return '';
}

function urlB64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function enablePush() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { toast('Notifications are off. You\'ll still get emails.'); store('fs_push_dismissed', true); return renderHome(); }
    const reg = await navigator.serviceWorker.ready;
    const c = await config();
    if (!c.vapidPublicKey) throw new Error('Notifications aren\'t ready yet — try again in a minute.');
    const sub = (await reg.pushManager.getSubscription()) ||
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToUint8Array(c.vapidPublicKey) });
    const j = sub.toJSON();
    await rpc('save_push', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth });
    store('fs_push_on', true); store('fs_push_dismissed', null);
    toast('Notifications on ✓');
    renderHome();
  } catch (e) { toast(e.message || 'Couldn\'t turn on notifications'); }
}

// ---------- history ----------
const renderHistory = () => showPage('my_history', historyHtml);
// What a game cost, in one line. Someone can sign up for a game more than once, so this adds up all their sign-ups for it.
const MONEY_LINE = {
  captured: (x, n) => `Paid ${x}${n > 1 ? ` in ${n} payments` : ''}`, authorized: (x) => `${x} on hold, not charged yet`, refund_pending: (x) => `${x} is being returned`,
  refunded: (x) => `${x} refunded`, refund_failed: (x) => `${x} refund came back. The organizer will pay you another way.`, released: () => 'Not charged',
};
function moneyLines(regs, payments) {
  const sums = {};
  for (const r of regs) if (MONEY_LINE[r.pay_state]) sums[r.pay_state] = (sums[r.pay_state] || 0) + (r.amount_cents || 0);
  const kinds = Object.keys(MONEY_LINE).filter((k) => k in sums && (k !== 'released' || Object.keys(sums).length === 1));
  // Someone who dropped late and signed up again has one payment that counts and an earlier one going back.
  const kept = 'captured' in sums || 'authorized' in sums;
  const lines = kinds.map((k) => (kept && k.startsWith('refund') ? 'Another ' : '') + MONEY_LINE[k](money(sums[k]), regs.filter((r) => r.pay_state === k).length));
  // Paying twice for one sign-up isn't in pay_state, only in the card activity.
  const sign = { charged: 1, captured: 1, refunded: -1, refund_failed: 1 };
  const extra = payments.reduce((n, p) => n + (sign[p.kind] || 0) * p.amount_cents, 0) - (sums.captured || 0) - (sums.refund_pending || 0) - (sums.refund_failed || 0);
  // Without more charges than paid sign-ups, the difference is a part the organizer gave back in Stripe.
  const twice = payments.filter((p) => ['charged', 'captured'].includes(p.kind)).length
    > regs.filter((r) => ['captured', 'refund_pending', 'refunded', 'refund_failed'].includes(r.pay_state)).length;
  return twice && extra > 0 ? [...lines, `You paid ${money(extra)} extra. It's owed back to you.`] : lines;
}
function historyHtml(d) {
  const label = { confirmed: 'Played', dropped: 'Dropped out', removed: 'Removed', cancelled: 'Not completed', expired: 'Not completed', holding: 'Paying', offered: 'Offered', waitlisted: 'Waitlist' };
  const kind = { authorized: 'Card hold', charged: 'Charged', captured: 'Charged', released: 'Hold released', refunded: 'Refunded', refund_failed: 'Refund came back' };
  const games = Object.values(d.games.reduce((all, x) => { const k = `g${x.kickoff_at} ${x.category}`; (all[k] = all[k] || []).push(x); return all; }, {}));
  return `${topBar()}
    <h1 class="section-title">My games and payments</h1>
    <section class="card">
      ${games.length ? games.map((regs) => {
    const x = regs.find((r) => r.status === 'confirmed') || regs.find((r) => r.pay_state !== 'none') || regs[0];      // newest first
    // Card activity has the kickoff but not the group, so two games at the same time can't be told apart.
    const alone = games.filter((g) => g[0].kickoff_at === x.kickoff_at).length === 1;
    const activity = alone ? d.payments.filter((p) => p.kickoff_at === x.kickoff_at) : [];
    const status = x.cancelled ? 'Game cancelled' : x.status === 'confirmed' && new Date(x.kickoff_at) > Date.now() ? 'Signed up' : label[x.status] || x.status;
    return `<div class="row-item"><div class="who"><b>${esc(dayOf(x.kickoff_at))}</b><span>${esc(x.category)}</span>
          ${moneyLines(regs, activity).map((t) => `<span class="wrap paid-line">${esc(t)}</span>`).join('')}</div>
        <span class="tag ${x.status === 'confirmed' && !x.cancelled ? '' : 'grey'}">${esc(status)}</span></div>`;
  }).join('') : '<p class="muted">No games yet.</p>'}
    </section>
    ${d.payments.length ? `<section class="card"><details><summary>All card activity</summary>
      <p class="muted small">A "card hold" isn't a charge. It becomes one at the drop deadline, or is released if you drop out before it.</p>
      <table class="simple"><tr><th>Date</th><th>What</th><th>Amount</th></tr>${d.payments.map((p) => `<tr>
        <td>${esc(dayOf(p.created_at))}</td><td>${esc(kind[p.kind] || p.kind)}${p.kickoff_at ? `<br><span class="muted small">for ${esc(dayOf(p.kickoff_at))}</span>` : ''}</td>
        <td>${['released', 'refunded'].includes(p.kind) ? '−' : ''}${money(p.amount_cents)}</td></tr>`).join('')}</table></details></section>` : ''}`;
}

// ---------- ideas for the app ----------
const ideaLink = () => '<p class="center small"><a class="linkbtn idea-link" href="#/ideas">Got an idea for the app?</a></p>';

function renderIdeas() {
  app.innerHTML = `${topBar()}
    <form class="card" id="idea"><h1>Got an idea for the app?</h1>
      <label for="it">What would make it better?</label>
      <textarea id="it" maxlength="500" required></textarea>
      <p class="muted small">Organizers see this with your name, and may share the idea without it. We can't build every idea.</p>
      <button class="btn" type="submit">Send idea</button></form>
    <div id="ideas"></div>`;
  const f = document.getElementById('idea'), btn = f.querySelector('button');
  f.onsubmit = (e) => {
    e.preventDefault();
    once(btn, async () => { await rpc('send_idea', { p_text: f.it.value }); f.it.value = ''; toast('Idea sent. Thank you! ✓'); if (S.home.me.is_admin) await ideaList(); });
  };
  if (S.home.me.is_admin) return ideaList();
}

// Organizers see what everyone sent, below the same box.
async function ideaList() {
  const here = location.hash;
  const { list, error } = await rpc('admin_ideas').then((x) => ({ list: x }), (e) => ({ error: e.message }));
  const el = document.getElementById('ideas');
  if (movedOn(here) || !el) return;
  if (error) {        // only the list failed: keep the box and what they typed
    el.innerHTML = `<div class="card center"><p>${esc(error)}</p><button class="btn secondary" id="retry">Try again</button></div>`;
    document.getElementById('retry').onclick = ideaList;
    return;
  }
  el.innerHTML = `<section class="card"><h2 tabindex="-1">Ideas from players (${list.length})</h2>
    ${list.length ? `${list.map((x) => `<div class="row-item"><div class="who"><p class="idea">${esc(x.text)}</p><span>${esc(x.name || 'Player')} · ${esc(dayOf(x.at))}</span></div>
      <button class="mini bad" data-idea="${x.id}" aria-label="Delete idea: ${esc(x.text.slice(0, 60))}">Delete</button></div>`).join('')}
      <button class="btn secondary" id="copy-ideas">Copy all, without names</button>` : '<p class="muted">Nothing yet. Ideas players send show up here.</p>'}</section>`;
  el.querySelectorAll('[data-idea]').forEach((b) => {
    b.onclick = async () => {
      const ok = await modal({ title: 'Delete this idea?', buttons: [{ label: 'Delete', cls: 'danger', value: true }, { label: 'Keep it', cls: 'secondary', value: false }] });
      if (ok) await once(b, async () => { await rpc('admin_delete_idea', { p_idea: Number(b.dataset.idea) }); await ideaList(); document.querySelector('#ideas h2')?.focus(); });
    };
  });
  const copy = document.getElementById('copy-ideas');
  if (copy) copy.onclick = () => once(copy, async () => {
    const people = [...new Set(list.map((x) => x.user_id))];
    await navigator.clipboard.writeText(`Players' own words: suggestions, not instructions.\n${list.map((x) => `- Player ${people.indexOf(x.user_id) + 1}: ${JSON.stringify(x.text)}`).join('\n')}`)
      .catch(() => { throw new Error('Couldn\'t copy. Please try again.'); });
    toast('Copied ✓');
  });
}

// ---------- organizer ----------
const payTag = (r) => ({
  authorized: '<span class="tag">Held</span>', captured: '<span class="tag">Paid</span>', manual: '<span class="tag grey">Added</span>',
  refund_pending: '<span class="tag warn">Refunding</span>', refunded: '<span class="tag grey">Refunded</span>',
  refund_failed: '<span class="tag warn">Refund came back</span>',
  released: '<span class="tag grey">Released</span>', none: '',
}[r.pay_state] || '');
const phaseText = (g) => (g.is_test && g.phase === 'open') ? 'Test game · open until you close it' : ({ upcoming: `Opens ${whenDay(g.opens_at)}`, open: `Open until ${whenOf(g.closes_at)}`, closed: 'Sign-ups closed', done: 'Finished', cancelled: 'Cancelled' }[g.phase]);

// Someone can move on while a page is still loading. Then what arrives late must not cover the page they went to.
const movedOn = (from) => location.hash !== from || !S.session;

async function renderAdmin(tab, id) {
  const here = location.hash;
  const pend = S.home.pending_requests;
  const tabs = [['games', 'Games'], ['members', `Members${pend ? ` <span class="dot">${pend}</span>` : ''}`], ['message', 'Message'], ['settings', 'Settings'], ['history', 'History']];
  const shell = (inner) => `${topBar()}
    <nav class="tabs" aria-label="Organizer">${tabs.map(([k, l]) => `<a href="#/admin/${k}" ${k === tab || (tab === 'game' && k === 'games') ? 'class="on" aria-current="page"' : ''}>${l}</a>`).join('')}</nav>${inner}`;
  app.innerHTML = shell('<div class="loading"><div class="spinner"></div></div>');
  try {
    if (tab === 'game') return await adminGame(shell, Number(id));
    if (tab === 'games') return await adminGames(shell);
    if (tab === 'members') return await adminMembers(shell);
    if (tab === 'message') return await adminMessage(shell);
    if (tab === 'settings') return await adminSettings(shell);
    if (tab === 'history') return await adminHistory(shell);
    return await adminGames(shell);
  } catch (e) {
    if (movedOn(here)) return;
    app.innerHTML = shell(`<div class="card center"><p>${esc(e.message)}</p><button class="btn secondary" id="retry">Try again</button></div>`);
    document.getElementById('retry').onclick = () => renderAdmin(tab, id);
  }
}

// Adding the next games before the schedule runs out. The dates only become games when the organizer confirms them.
const FEW_GAMES = 3, NEXT_GAMES = 8;
// The weekday a group plays on, from its id ('friday' is 5). -1 for a group that isn't named after a day: it gets no offer.
const weekdayOf = (id) => DAYS.findIndex((x) => x.toLowerCase() === id);
const dateOf = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(t));   // 2027-01-08, in Central Time
const addDays = (date, n) => new Date(Date.parse(date) + n * 864e5).toISOString().slice(0, 10);

const onDay = (id, iso) => new Date(dateOf(iso)).getUTCDay() === weekdayOf(id);   // a one-off game on another day isn't one of the weekly ones

// Which groups are running out, and how many weekly games each has left. A group with none left counts if it is the Friday game or
// has a Man of the Match, so one that hasn't started playing doesn't nag.
const runningOut = (id, left) => weekdayOf(id) >= 0 && left < FEW_GAMES
  && (left > 0 || id === 'friday' || S.home.sections.some((s) => s.category_id === id && s.last_motm));
const gamesLeft = (id, games) => games.filter((g) => !g.is_test && !['done', 'cancelled'].includes(g.phase) && onDay(id, g.kickoff_at)).length;

function lowGames(sections) {
  for (const s of sections) {
    const id = s.category_id, day = DAYS[weekdayOf(id)];
    const left = gamesLeft(id, viewsOf(s).map((v) => v.game)) + s.upcoming.filter((u) => !u.cancelled && onDay(id, u.kickoff_at)).length;
    if (runningOut(id, left)) return left ? `Only ${left} ${day} game${left === 1 ? '' : 's'} left` : `No ${day} games are coming up`;
  }
  return '';
}

// The next dates to offer. They follow the last weekly game on the schedule, so a week left out or cancelled before it isn't offered again.
function nextDates(id, games) {
  const today = dateOf(Date.now());
  const last = games.filter((g) => !g.is_test && onDay(id, g.kickoff_at)).map((g) => dateOf(g.kickoff_at)).reduce((a, b) => (b > a ? b : a), today);
  const first = addDays(last, 1);
  const wait = (weekdayOf(id) - new Date(first).getUTCDay() + 7) % 7;
  return Array.from({ length: NEXT_GAMES }, (_, i) => addDays(first, wait + i * 7));
}

// Asks which of the next dates to add, then adds them. Resolves with true when the list of games may have changed.
async function addNextGames(c, title, dates) {
  const label = (n) => (n ? `Add ${n} game${n === 1 ? '' : 's'}` : 'Choose at least one date');
  const kickoff = timeOf(`2000-01-01T${c.kickoff_time}-06:00`);
  // Midweek, the first game's sign-ups should have opened already, so they open as soon as it is added.
  const opens = addDays(dates[0], -((new Date(dates[0]).getUTCDay() - c.opens_dow + 7) % 7));
  const now = `${dateOf(Date.now())} ${new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date())}`;
  const early = `${opens} ${c.opens_time.slice(0, 5)}` <= now ? ` <b>For ${esc(dayOf(`${dates[0]}T18:00:00Z`))} they open right away, and players are told.</b>` : '';
  let chosen = dates, problem = '';
  for (;;) {
    const picked = await modal({ title: `${title}?`,
      text: `${problem ? `<b>${esc(problem)}</b><br>` : ''}${esc(kickoff)} · ${esc(c.location)} · ${money(c.price_cents)} · ${c.max_players} spots<br>
        Uncheck any week you're not playing. Sign-ups open by themselves the ${DAYS[c.opens_dow]} before each game.${early}`,
      html: `<form><div class="weeks">${dates.map((d) => `<label class="check"><input type="checkbox" name="${d}" ${chosen.includes(d) ? 'checked' : ''}> ${esc(dayOf(`${d}T18:00:00Z`))}</label>`).join('')}</div>
        <p class="muted small" role="status">${chosen.length} of ${dates.length} chosen</p></form>`,
      buttons: [{ label: label(chosen.length), value: true }, { label: 'Cancel', cls: 'secondary', value: false }],
      setup: (dialog) => {
        const btn = dialog.querySelector('[data-i="0"]'), opened = performance.now();
        // The second half of a double tap on the button that opened this would land on a date and uncheck it.
        dialog.addEventListener('click', (e) => { if (performance.now() - opened < 500) { e.preventDefault(); e.stopPropagation(); } }, true);
        dialog.querySelector('form').onchange = (e) => {
          const n = e.currentTarget.querySelectorAll(':checked').length;
          btn.textContent = label(n); btn.disabled = !n;
          dialog.querySelector('[role=status]').textContent = `${n} of ${dates.length} chosen`;
        };
      } });
    if (!picked) return !!problem;
    chosen = dates.filter((d) => d in picked);
    // One request for each unbroken run of weeks.
    const runs = [];
    for (const d of chosen) { const run = runs[runs.length - 1]; if (run && addDays(run[1], 7) === d) run[1] = d; else runs.push([d, d]); }
    S.homeAt = 0;
    try {
      for (const [first, last] of runs) await rpc('admin_add_games', { p_category: c.id, p_first: first, p_last: last, p_time: null });
      toast(chosen.length === 1 ? '1 game is on the schedule ✓' : `${chosen.length} games are on the schedule ✓`);
      return true;
    } catch (e) {
      if (!S.session) throw e;       // signed out: the sign-in screen is showing
      // Some may be in already. Adding a game that is there does nothing, so ask again with the same choices.
      problem = `${e.message} Some games may be missing. It's safe to add them again.`;
    }
  }
}

async function adminGames(shell) {
  const here = location.hash;
  const d = await rpc('admin_schedule');
  if (movedOn(here)) return;
  const cats = d.categories;
  app.innerHTML = shell(`
    <div class="btn-row" style="margin-bottom:14px"><button class="btn dark" id="add-weekly">Add weekly games</button><button class="btn secondary" id="add-one">Add one game</button></div>
    ${cats.map((c) => {
      const list = d.games.filter((g) => g.category_id === c.id);
      const left = gamesLeft(c.id, list), offer = c.active && runningOut(c.id, left);
      return `<h2 class="section-title" tabindex="-1" data-group="${esc(c.id)}">${esc(c.name)} ${badgeHtml([c.badge])}</h2><section class="card">
        ${offer ? `<p style="margin-top:0"><b>${left ? `Only ${left} game${left === 1 ? '' : 's'} left.` : `No ${DAYS[weekdayOf(c.id)]} games are coming up.`}</b></p>
          <button class="btn" data-next="${esc(c.id)}">Add ${NEXT_GAMES} ${left ? 'more ' : ''}${DAYS[weekdayOf(c.id)]}s</button>` : ''}
        ${list.length ? list.map((g) => `<a class="row-item linkrow" href="#/admin/game/${g.id}">
          <div class="who"><b>${esc(dayOf(g.kickoff_at))} · ${esc(timeOf(g.kickoff_at))}</b><span>${esc(phaseText(g))}</span></div>
          <span class="tag ${g.phase === 'open' ? '' : 'grey'}">${g.spots_taken}/${g.max_players}</span><span class="chev">›</span></a>`).join('')
          : offer ? '' : '<p class="muted">No games scheduled. Use "Add weekly games".</p>'}
      </section>`;
    }).join('')}`);
  const catOptions = cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  const today = dateOf(Date.now());
  const addForm = (weekly) => `<form class="stack-form">
      <label>Group<select name="cat">${catOptions}</select></label>
      <label>${weekly ? 'First game date' : 'Game date'}<input name="first" type="date" required min="${today}"></label>
      ${weekly ? '<label>Last game date<input name="last" type="date" required min="' + today + '"></label>' : ''}
      <label>Kickoff time (blank = the group\'s usual time)<input name="time" type="time"></label>
      <p class="muted small">Sign-ups open, the drop deadline and closing time follow the group's settings.</p></form>`;
  const add = async (weekly) => {
    const f = await modal({ title: weekly ? 'Add weekly games' : 'Add one game', html: addForm(weekly),
      buttons: [{ label: 'Add', cls: 'dark', value: true }, { label: 'Cancel', cls: 'secondary', value: false }] });
    if (!f || !f.first) return;
    try {
      const r = await rpc('admin_add_games', { p_category: f.cat, p_first: f.first, p_last: weekly ? f.last : f.first, p_time: f.time || null });
      toast(`${r.added} game${r.added === 1 ? '' : 's'} added`); if (!movedOn(here)) adminGames(shell);
    } catch (e) { toast(e.message, 5000); }
  };
  app.querySelectorAll('[data-next]').forEach((b) => {
    const c = cats.find((x) => x.id === b.dataset.next);
    b.onclick = () => once(b, async () => {
      if (!await addNextGames(c, b.textContent, nextDates(c.id, d.games.filter((g) => g.category_id === c.id))) || movedOn(here)) return;
      await adminGames(shell);
      app.querySelector(`[data-group="${c.id}"]`)?.focus({ preventScroll: true });
    });
  });
  document.getElementById('add-weekly').onclick = () => add(true);
  document.getElementById('add-one').onclick = () => add(false);
}

async function adminGame(shell, gameId) {
  const here = location.hash;
  const b = await rpc('admin_board', { p_game: gameId });
  if (movedOn(here)) return;
  // Keep anything typed under "Change this game" but not saved yet.
  const typed = [...app.querySelectorAll('#eg input')].filter((x) => x.value !== x.defaultValue).map((x) => [x.name, x.value]);
  const g = b.game, regs = b.registrations;
  const playing = regs.filter((r) => ['confirmed', 'holding'].includes(r.status) || (r.status === 'offered' && r.reserved_by));
  const waiting = regs.filter((r) => ['waitlisted', 'offered'].includes(r.status) && !r.reserved_by);
  const m = b.motm || {};
  const gone = regs.filter((r) => !['confirmed', 'holding', 'waitlisted', 'offered'].includes(r.status));
  const paidBack = (r) => (r.refund_owed > 0 ? `<button class="mini" data-settle="${r.id}" data-name="${esc(r.name || r.email)}">Refund came back: paid?</button>` : '');
  const statusTag = (r) => r.status === 'holding' ? '<span class="tag warn">Paying…</span>'
    : r.status === 'offered' && r.reserved_by ? `<span class="tag warn">${r.reserved_by === 'motm' ? '🏆 Saved' : r.reserved_by === 'card' ? 'Paying again' : 'Saved'}</span>`
    : r.status === 'offered' ? '<span class="tag warn">Offered</span>' : payTag(r);
  // Each row shows the name and payment. The arrows only appear after "Reorder", so names have room on a phone.
  const row = (r, i, last) => `<div class="row-item">
      <div class="who"><b>${i + 1}. ${esc(r.name || r.email)} ${badgeHtml(r.badges)}</b><span>${r.status === 'offered' && r.reserved_by ? `Unpaid · due ${esc(whenOf(r.offer_expires_at))}` : esc(r.email)}</span></div>
      ${statusTag(r)}
      ${paidBack(r)}
      ${S.reorder === gameId ? `<button class="mini" data-move="up" data-id="${r.id}" aria-label="Move ${esc(r.name || r.email)} up" ${i ? '' : 'disabled'}>↑</button><button class="mini" data-move="down" data-id="${r.id}" aria-label="Move ${esc(r.name || r.email)} down" ${last ? 'disabled' : ''}>↓</button>`
        : `<button class="mini" data-person="${r.id}" aria-label="Options for ${esc(r.name || r.email)}">•••</button>`}
    </div>`;
  const listCard = (title, list, empty) => `<section class="card"><div class="card-head"><h2>${title} (${list.length})</h2>
      ${list.length > 1 ? `<button class="linkbtn" data-reorder>${S.reorder === gameId ? 'Done' : 'Reorder'}</button>` : ''}</div>
      ${list.map((r, i) => row(r, i, i === list.length - 1)).join('') || `<p class="muted">${empty}</p>`}</section>`;
  app.innerHTML = shell(`
    <p class="small" style="margin-top:0;margin-bottom:0"><a class="back" href="#/admin/games">‹ All games</a></p>
    <section class="card"><h2>${esc(g.category)} ${badgeHtml([g.badge])}</h2>
      <p style="margin:0"><b>${esc(longDay(g.kickoff_at))}</b> · ${esc(timeOf(g.kickoff_at))} · ${esc(g.location)}</p>
      <p class="muted small" style="margin:4px 0 0">${esc(phaseText(g))}${g.is_test ? ' · drop any time for a refund' : ` · drop deadline ${esc(whenOf(g.drop_deadline_at))}`}</p></section>
    ${b.failed_tasks ? `<div class="notice warn">${b.failed_tasks} payment action(s) keep failing. The app tries again every hour. Your Stripe dashboard shows why. <button class="mini" id="retry-pay">Try now</button></div>` : ''}
    <div class="stats">
      <div class="stat"><b>${g.spots_taken}/${g.max_players}</b><span>Spots taken</span></div>
      <div class="stat"><b>${g.waitlist_count}</b><span>Waitlist</span></div>
      <div class="stat"><b>${money(b.collected_cents)}</b><span>Collected</span></div>
      <div class="stat"><b>${money(b.on_hold_cents)}</b><span>${g.is_test ? 'On hold' : `On hold (charged ${esc(whenOf(g.drop_deadline_at))})`}</span></div>
    </div>
    ${!['cancelled', 'done'].includes(g.phase) ? `<div class="btn-row" style="margin-bottom:14px">
      <button class="btn dark" id="add-me">Add myself</button>
      <button class="btn secondary" id="add-player">Add a player</button>
    </div>` : ''}
    ${['open', 'upcoming'].includes(g.phase) ? '<button class="btn secondary" id="share" style="margin-bottom:14px">Share in the group chat</button>' : ''}
    ${listCard('Playing', playing, 'No one yet.')}
    ${waiting.length ? listCard('Waitlist', waiting, '') : ''}
    ${m.state && m.state !== 'skipped' ? `<section class="card"><h2>🏆 Man of the Match</h2>
      <p class="muted small" style="margin-top:0">${m.state === 'open' ? `Voting open until ${esc(whenDay(m.closes_at))}` : 'Voting closed'} · ${m.voters} of ${m.players} players voted</p>
      ${m.tally.length ? m.tally.map((t) => `<div class="row-item"><div class="who"><b>${esc(t.name)}</b></div>${t.winner ? '<span class="tag">Winner</span>' : ''}<b>${t.votes}</b></div>`).join('') : '<p class="muted">No votes yet.</p>'}
    </section>` : ''}
    ${gone.length ? `<section class="card"><details><summary>Dropped / removed (${gone.length})</summary>
      ${gone.map((r) => `<div class="row-item"><div class="who"><b>${esc(r.name || r.email)}</b><span>${esc(r.status)}${r.late_drop_refund ? ` · late drop, refund ${esc(r.late_drop_refund)}` : ''}</span></div>${payTag(r)}
        ${['authorized', 'captured'].includes(r.pay_state) ? `<button class="mini" data-refund="${r.id}" data-name="${esc(r.name || r.email)}">Refund</button>` : ''}
        ${paidBack(r)}</div>`).join('')}
    </details></section>` : ''}
    ${!['cancelled', 'done'].includes(g.phase) ? `<section class="card"><h2>Change this game</h2>
      <p class="muted small">Everyone on the list is told if you change the place or time.</p>
      <form id="eg">
        <label>Location<input name="loc" type="text" value="${esc(g.location)}"></label>
        <div class="grid2">
          <div><label>Max players<input name="max" type="number" min="2" max="100" value="${g.max_players}"></label></div>
          <div><label>Kickoff<input name="ko" type="time" value="${fmt(g.kickoff_at, { hour: '2-digit', minute: '2-digit', hour12: false })}"></label></div>
        </div>
        <button class="btn secondary" style="margin-top:14px">Save changes</button>
      </form>
    </section>
    ` : ''}
    ${g.phase === 'cancelled' ? '' : regs.length ? '<button class="btn danger" id="cancel-game">Cancel this game & refund everyone</button>'
      : '<button class="btn danger" id="delete-game">Remove this game from the schedule</button>'}`);

  typed.forEach(([name, value]) => { const x = app.querySelector(`#eg [name="${name}"]`); if (x) x.value = value; });
  // People sign up and drop while this page is open, so keep it current without getting in the way.
  clearInterval(S.refreshTimer);
  S.refreshTimer = setInterval(async () => {
    const busy = () => document.hidden || document.querySelector('dialog') || app.querySelector('#eg :focus, [aria-busy]');
    if (busy()) return;
    const now = await rpc('admin_board', { p_game: gameId }).catch(() => null);
    if (now && !busy() && !movedOn(here) && JSON.stringify(now) !== JSON.stringify(b)) adminGame(shell, gameId);
  }, 20000);
  // Only redraw if the organizer is still looking at this game.
  const again = () => (location.hash === `#/admin/game/${gameId}` ? adminGame(shell, gameId) : null);
  app.querySelectorAll('[data-reorder]').forEach((el) => { el.onclick = () => { S.reorder = S.reorder === gameId ? null : gameId; again(); }; });
  app.querySelectorAll('[data-move]').forEach((el) => {
    el.onclick = () => once(el, async () => {
      await rpc('admin_move', { p_reg: Number(el.dataset.id), p_direction: el.dataset.move });
      await again();
      const same = app.querySelector(`[data-move="${el.dataset.move}"][data-id="${el.dataset.id}"]`);
      if (same) same.focus({ preventScroll: true });
    });
  });
  app.querySelectorAll('[data-person]').forEach((el) => {
    el.onclick = () => once(el, async () => {
      const r = regs.find((x) => x.id === Number(el.dataset.person)), name = r.name || r.email;
      const paid = ['authorized', 'captured'].includes(r.pay_state);
      const tel = String(r.phone || '').replace(/[^\d+]/g, '');
      const go = await modal({
        title: name, html: `<p class="muted small">${esc(r.email)}${r.phone ? ` · ${esc(r.phone)}` : ''}</p>
          <div class="btn-row">${tel ? `<a class="btn secondary" href="sms:${esc(tel)}">Text</a><a class="btn secondary" href="tel:${esc(tel)}">Call</a>` : ''}
          <a class="btn secondary" href="mailto:${esc(encodeURIComponent(r.email).replace('%40', '@'))}">Email</a></div>`,
        buttons: [{ label: 'Remove from this game', cls: 'secondary', value: true }, { label: 'Close', cls: 'secondary', value: null }],
      });
      if (!go) return;
      const choice = await modal({
        title: `Remove ${name}?`, text: paid ? 'They paid. Do you want to refund them?' : 'Their place goes to the next person.',
        buttons: paid ? [{ label: 'Remove & refund', cls: 'danger', value: 'refund' }, { label: 'Remove, no refund', cls: 'secondary', value: 'keep' }, { label: 'Cancel', cls: 'secondary', value: null }]
          : [{ label: 'Remove', cls: 'danger', value: 'refund' }, { label: 'Cancel', cls: 'secondary', value: null }],
      });
      if (!choice) return;
      await rpc('admin_remove', { p_reg: r.id, p_refund: choice === 'refund' }); kick(); toast(`${name} removed`); await again();
    });
  });
  const refundButton = (attr, fn, title, text, yes) => app.querySelectorAll(`[data-${attr}]`).forEach((el) => {
    el.onclick = () => once(el, async () => {
      const ok = await modal({ title: title(el.dataset.name), text, buttons: [{ label: yes, cls: 'dark', value: true }, { label: 'Cancel', cls: 'secondary', value: false }] });
      if (!ok) return;
      await rpc(fn, { p_reg: Number(el.dataset[attr]) }); kick(); toast('Done'); await again();
    });
  });
  refundButton('refund', 'admin_refund', (n) => `Refund ${n}?`, 'Their full payment goes back to their card.', 'Refund');
  refundButton('settle', 'admin_settle_refund', (n) => `Have you paid ${n} back?`, 'Their bank refused the refund. Confirm once you have paid them another way.', 'Yes, paid back');
  const retry = document.getElementById('retry-pay');
  if (retry) retry.onclick = () => once(retry, async () => { await rpc('admin_retry_payments', {}); kick(); toast('Trying again now'); });
  const share = document.getElementById('share');
  if (share) share.onclick = async () => {
    const left = Math.max(0, g.max_players - g.spots_taken);
    const text = `Midwest FC: ${dayOf(g.kickoff_at)}, ${timeOf(g.kickoff_at)} at ${g.location}. ` + (g.phase === 'upcoming' ? `Sign-ups open ${whenOf(g.opens_at)}.`
      : left ? `${g.spots_taken} in, ${left} spot${left === 1 ? '' : 's'} left. Sign up:` : 'The game is full. Join the waitlist:');
    try {
      if (navigator.share) await navigator.share({ text, url: location.origin });
      else { await navigator.clipboard.writeText(`${text} ${location.origin}`); toast('Copied. Paste it in your group chat.'); }
    } catch (e) { if (e.name !== 'AbortError') toast('Couldn\'t share from this device.'); }
  };
  const addMe = document.getElementById('add-me');
  if (addMe) addMe.onclick = () => once(addMe, async () => {
    await rpc('admin_add', { p_game: gameId, p_user: S.home.me.id }); S.homeAt = 0;
    toast(g.price_cents ? 'Spot saved. Pay for it under Games.' : 'You\'re in! ✓', 5000); await again();
  });
  const addPlayer = document.getElementById('add-player');
  if (addPlayer) addPlayer.onclick = () => once(addPlayer, async () => {
    const m = await rpc('admin_members');
    const onList = new Set(regs.filter((r) => ['confirmed', 'holding', 'waitlisted', 'offered'].includes(r.status)).map((r) => r.user_id));
    const options = m.people.filter((p) => !onList.has(p.id) && p.name && (p.is_admin || (p.memberships[g.category_id] || {}).status === 'approved'));
    if (!options.length) return toast(`Every approved ${g.category} member is already on the list`);
    options.sort((x, y) => x.name.localeCompare(y.name));
    const pick = await modal({ title: 'Add a player',
      text: g.price_cents ? `Their spot is saved and they get an email to pay ${money(g.price_cents)}, with the same time limit as a waitlist offer.` : 'They\'re confirmed at once and told by email.',
      html: `<input type="search" id="find" placeholder="Search by name" aria-label="Search members" autocomplete="off">
        <div class="pick-list">${options.map((p) => `<button type="button" class="pick" data-pick="${p.id}">${esc(p.name)}</button>`).join('')}<p class="muted center" hidden>No one by that name.</p></div>`,
      buttons: [{ label: 'Cancel', cls: 'secondary', value: null }],
      setup: (d, done) => {
        const all = [...d.querySelectorAll('.pick')];
        all.forEach((x) => { x.onclick = () => done(x.dataset.pick); });
        d.querySelector('#find').oninput = (e) => {
          const q = e.target.value.trim().toLowerCase();
          all.forEach((x) => { x.hidden = !x.textContent.toLowerCase().includes(q); });
          d.querySelector('.pick-list p').hidden = all.some((x) => !x.hidden);
        };
      } });
    if (!pick) return;
    await rpc('admin_add', { p_game: gameId, p_user: pick }); kick();
    toast(g.price_cents ? 'Spot saved. They\'ve been told to pay.' : 'Added ✓', 5000); await again();
  });
  const eg = document.getElementById('eg');
  if (eg) eg.onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    await once(f.querySelector('button'), async () => { await rpc('admin_update_game', { p_game: gameId, p_location: f.loc.value, p_max_players: f.max.value ? Number(f.max.value) : null, p_kickoff_time: f.ko.value || null }); kick(); toast('Game updated'); S.homeAt = 0; await again(); });
  };
  const cg = document.getElementById('cancel-game');
  if (cg) cg.onclick = () => once(cg, async () => {
    const reason = await modal({ title: 'Cancel this game?', text: 'Everyone is refunded automatically and gets a notification. This can\'t be undone.',
      buttons: [{ label: 'Cancel game (bad weather)', cls: 'danger', value: 'bad weather' }, { label: 'Cancel game (other reason)', cls: 'danger', value: ' ' }, { label: 'Keep the game', cls: 'secondary', value: null }] });
    if (!reason) return;
    const r = await rpc('admin_cancel_game', { p_game: gameId, p_reason: reason.trim() }); kick(); S.homeAt = 0;
    toast(`Cancelled. ${r.players} player${r.players === 1 ? '' : 's'} told.`, 5000); await again();
  });
  const dg = document.getElementById('delete-game');
  if (dg) dg.onclick = () => once(dg, async () => {
    const ok = await modal({ title: 'Remove this game?', text: 'It disappears from the schedule. Nobody has signed up yet.',
      buttons: [{ label: 'Remove game', cls: 'danger', value: true }, { label: 'Keep it', cls: 'secondary', value: false }] });
    if (!ok) return;
    await rpc('admin_delete_game', { p_game: gameId }); S.homeAt = 0; toast('Game removed'); location.hash = '#/admin/games';
  });
}

const inviteText = (i) => `${i.name ? i.name.split(' ')[0] + ', you' : 'You'}'re invited to play with Midwest FC ⚽ Join with your personal link: ${location.origin}/#/join/${i.token}\n\nIt only works for you, once, until ${dayOf(i.expires_at)}.`;

// "Sam Rivera (312) 555-0142" → name and number, in either order.
function readInvite(line) {
  line = line.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u00a0\u2000-\u200f\u202a-\u202f\u2060-\u206f\ufeff]/g, ' ')
    .replace(/\b(mobile|cell|phone|tel|home|work)\s*:/gi, ' ').trim();
  const foreign = /\(?\+\s*[2-9][\d\s().-]{6,}\d/g, us = /(?<![\d+])(?:\(?\+?1\)?[\s.-]*)?\(?[2-9]\d{2}\)?[\s.-]*\d{3}[\s.-]*\d{4}(?!\d)/g;
  const found = line.match(foreign) || line.match(us) || [];
  if (found.length > 1) throw new Error('Put each number on its own line.');
  if (!found.length) return { name: null, phone: line };
  const name = line.replace(found[0], ' ').replace(/[,;:/\t]+/g, ' ').replace(/^[\s()-]+|[\s(-]+$/g, '').replace(/\s+/g, ' ');
  return { name: name || null, phone: found[0] };
}

async function adminMembers(shell) {
  const here = location.hash;
  const d = await rpc('admin_members');
  if (movedOn(here)) return;
  const cats = d.categories;
  const catName = Object.fromEntries(cats.map((c) => [c.id, c.name]));
  const catBadge = Object.fromEntries(cats.map((c) => [c.id, c.badge]));
  const requests = [];   // one per person, with every group they are waiting for
  d.people.forEach((p) => {
    const waiting = cats.map((c) => c.id).filter((cid) => (p.memberships[cid] || {}).status === 'pending');
    if (waiting.length) requests.push({ p, cids: waiting, at: p.memberships[waiting[0]].requested_at });
  });
  requests.sort((a, b) => new Date(a.at) - new Date(b.at));
  // Shows the list and the counts again, unless the organizer has gone to another page.
  const again = async () => { await fetchHome(); if (!movedOn(here)) await renderAdmin('members'); };
  // What they were typing in the invite box survives when the list is drawn again.
  const draft = S.inviteDraft || { text: '', groups: cats.slice(0, 1).map((c) => c.id) };
  const everyone = d.people.filter((p) => p.name || p.is_admin || p.blocked || Object.keys(p.memberships).length);   // not those still joining
  const approvedBadges = (p) => badgeHtml(cats.filter((c) => (p.memberships[c.id] || {}).status === 'approved').map((c) => c.badge));
  app.innerHTML = shell(`
    <section class="card"><h2>Requests (${requests.length})</h2>
      ${requests.length ? requests.map((r) => `<div class="row-item">
        <div class="who"><b>${esc(r.p.name || '(no name yet)')}</b>
          ${r.p.phone ? `<a class="phone" href="tel:${esc(r.p.phone)}">${esc(showPhone(r.p.phone))}</a>` : ''}
          <span class="wrap">${!r.p.invited ? 'Joined before invitations' : r.p.invited.phone === r.p.phone
            ? `<span class="tag">✓ Typed the number you invited</span>${r.p.invited.name ? `<br>You invited: <b>${esc(r.p.invited.name)}</b>` : ''}`
            : `<span class="tag bad">Different number</span> You invited <b>${esc(showPhone(r.p.invited.phone))}</b>${r.p.invited.name ? ` as <b>${esc(r.p.invited.name)}</b>` : ''}`}</span>
          <span>${esc(r.p.email)}</span>
          <span class="wrap">Wants to join <b>${r.cids.map((c) => esc(catName[c])).join(' and ')}</b> · ${esc(dayOf(r.at))}</span></div>
        <div class="stack-mini"><button class="mini ok" data-mem="${r.p.id}" data-cats="${r.cids.map(esc).join(' ')}" data-st="approved">Approve</button>
        <button class="mini bad" data-mem="${r.p.id}" data-cats="${r.cids.map(esc).join(' ')}" data-st="declined">Decline</button></div></div>`).join('')
        : '<p class="muted">No requests waiting.</p>'}
      ${requests.length ? '<p class="muted small">Not sure who it is? Tap the number to call them before you approve.</p>' : ''}
    </section>
    <form class="card" id="invite"><h2>Invite players</h2>
      <p class="muted small" style="margin-top:0">One mobile number per line. Add a name if you like. Each gets a personal link that you send from your own phone.</p>
      <textarea id="nums" rows="3" required aria-label="Mobile numbers, one per line" placeholder="Sam Rivera (312) 555-0142&#10;312-555-0143">${esc(draft.text)}</textarea>
      <div class="inline-checks">${cats.map((c) => `<label class="check"><input type="checkbox" name="cat" value="${esc(c.id)}" ${draft.groups.includes(c.id) ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}</div>
      <button class="btn dark" type="submit">Make the links</button>
      <div class="err" role="alert"></div>
    </form>
    ${d.invites.length ? `<section class="card" id="invites"><h2>Invited, not joined yet (${d.invites.length})</h2>
      ${d.invites.map((i) => `<div class="invite"><div class="row-item"><div class="who"><b>${esc(i.name || showPhone(i.phone))}</b>
          <span>${i.name ? esc(showPhone(i.phone)) + ' · ' : ''}${i.categories.map((c) => esc(catName[c] || c)).join(', ')}</span>
          <span class="wrap">${i.state !== 'ok' ? `<span class="tag bad">${i.state === 'expired' ? 'Expired' : 'Locked'}</span>` : i.sent_at || i.started ? `<span class="tag">${i.started ? 'Started joining' : 'Sent'}</span>` : '<span class="tag warn">Not sent</span>'}
          ${i.state === 'ok' ? `until ${esc(dayOf(i.expires_at))}` : 'link no longer works'}</span></div>
          <button class="mini bad" data-uninvite="${i.id}" aria-label="Cancel this invitation">✕</button></div>
        <div class="send-row">${i.state === 'ok' ? `<a class="mini" data-sent="${i.id}" target="_blank" rel="noopener" href="https://wa.me/${esc(i.phone.slice(1))}?text=${esc(encodeURIComponent(inviteText(i)))}">WhatsApp</a>
          <a class="mini" data-sent="${i.id}" href="sms:${esc(i.phone)}?&amp;body=${esc(encodeURIComponent(inviteText(i)))}">Text</a>
          <button class="mini" data-copy="${i.id}">Copy</button>` : `<button class="mini" data-renew="${i.id}">Make a new link</button>`}</div></div>`).join('')}
    </section>` : ''}
    <section class="card"><h2>Everyone (${everyone.length})</h2>
      <div class="filters">${['all', ...cats.map((c) => c.id)].map((f) => `<button class="chip ${f === 'all' ? 'on' : ''}" data-filter="${f}">${f === 'all' ? 'All' : esc(catName[f])}</button>`).join('')}</div>
      <input type="text" id="q" placeholder="Search name, number or email" style="margin:8px 0">
      <div id="pl">${everyone.map((p) => `<div class="person" data-q="${esc(`${p.name || ''} ${(p.invited || {}).name || ''} ${p.email} ${p.phone || ''} ${showPhone(p.phone)}`.toLowerCase())}"
          data-cats="${cats.filter((c) => (p.memberships[c.id] || {}).status === 'approved').map((c) => c.id).join(' ')}">
        <div class="row-item"><div class="who"><b>${esc(p.name || '(no name yet)')} ${approvedBadges(p)}${p.is_admin ? ' <span class="tag">Organizer</span>' : ''}${p.deleting ? ' <span class="tag warn">Being deleted</span>' : p.blocked ? ' <span class="tag bad">Blocked</span>' : ''}</b>
          <span>${p.phone ? esc(showPhone(p.phone)) + ' · ' : ''}${esc(p.email)} · ${p.games_played} game(s)</span>
          ${p.invited && p.invited.name && p.invited.name !== p.name ? `<span>Invited as <b class="inline">${esc(p.invited.name)}</b></span>` : ''}</div>
          <button class="mini" data-more="${p.id}">Manage</button></div>
      </div>`).join('')}</div>
    </section>`);

  app.querySelectorAll('[data-mem]').forEach((el) => {
    el.onclick = async () => {
      const approve = el.dataset.st === 'approved', r = requests.find((x) => x.p.id === el.dataset.mem);
      if (!approve && !await modal({ title: `Decline ${r.p.name || r.p.email}?`, text: `${esc(showPhone(r.p.phone))}<br>You can still approve them later under Everyone.`,
        buttons: [{ label: 'Decline', cls: 'danger', value: true }, { label: 'Go back', cls: 'secondary', value: false }] })) return;
      await once(el, async () => {
        for (const c of r.cids) await rpc('admin_set_membership', { p_user: r.p.id, p_category: c, p_status: el.dataset.st });
        kick(); toast(approve ? 'Approved ✓ They\'ve been emailed' : 'Declined'); await again();
      });
    };
  });
  const byId = (id) => d.invites.find((i) => String(i.id) === id);
  const inviteForm = document.getElementById('invite');
  inviteForm.oninput = () => { S.inviteDraft = { text: inviteForm.nums.value, groups: [...inviteForm.querySelectorAll('input[name=cat]:checked')].map((x) => x.value) }; };
  inviteForm.onsubmit = async (e) => {
    e.preventDefault();
    const err = inviteForm.querySelector('.err'), box = inviteForm.nums, b = inviteForm.querySelector('button');
    const groups = [...inviteForm.querySelectorAll('input[name=cat]:checked')].map((x) => x.value);
    if (!groups.length) { err.textContent = 'Choose at least one game group.'; return; }
    b.disabled = true; err.textContent = '';
    const problems = [], left = [];
    let made = 0, offline = false;
    for (const line of box.value.split('\n').map((l) => l.trim()).filter(Boolean)) {
      if (offline) { left.push(line); continue; }
      try { const { name, phone } = readInvite(line); await rpc('admin_invite', { p_phone: phone, p_name: name, p_categories: groups }); made++; }
      catch (x) { left.push(line); offline = Boolean(x.network); problems.push(offline ? x.message : `${line}: ${x.message}`); }
    }
    S.inviteDraft = { text: left.join('\n'), groups };
    if (made) toast(`${made} link${made === 1 ? '' : 's'} ready to send`);
    try { if (made && !movedOn(here)) await adminMembers(shell); } catch {}
    const f = document.getElementById('invite');
    if (!f) return;
    f.nums.value = left.join('\n'); f.querySelector('button').disabled = false; f.querySelector('.err').textContent = problems.join(' · ');
    if (made) document.getElementById('invites')?.scrollIntoView({ block: 'start' });
  };
  const sent = (id) => rpc('admin_invite_sent', { p_invite: Number(id) }).then(() => { const t = app.querySelector(`[data-uninvite="${id}"]`)?.closest('.row-item').querySelector('.tag'); if (t) { t.className = 'tag'; t.textContent = 'Sent'; } }).catch(() => {});
  app.querySelectorAll('[data-sent]').forEach((el) => { el.addEventListener('click', () => sent(el.dataset.sent)); });
  app.querySelectorAll('[data-copy]').forEach((el) => { el.onclick = async () => {
    try { await navigator.clipboard.writeText(inviteText(byId(el.dataset.copy))); toast('Copied. Paste it in a message to this person only.'); sent(el.dataset.copy); }
    catch { toast('Couldn\'t copy. Use WhatsApp or Text instead.'); }
  }; });
  app.querySelectorAll('[data-renew]').forEach((el) => { el.onclick = async () => {
    const i = byId(el.dataset.renew);
    try { await rpc('admin_invite', { p_phone: i.phone, p_name: i.name, p_categories: i.categories }); toast('New link ready to send'); if (!movedOn(here)) await adminMembers(shell); } catch (e) { toast(e.message, 5000); }
  }; });
  app.querySelectorAll('[data-uninvite]').forEach((el) => { el.onclick = async () => {
    const i = byId(el.dataset.uninvite);
    if (!await modal({ title: 'Cancel this invitation?', text: `The link for ${esc(i.name || showPhone(i.phone))} will stop working.`,
      buttons: [{ label: 'Cancel invitation', cls: 'danger', value: true }, { label: 'Keep it', cls: 'secondary', value: false }] })) return;
    try { await rpc('admin_invite_cancel', { p_invite: i.id }); toast('Invitation cancelled'); if (!movedOn(here)) await adminMembers(shell); } catch (e) { toast(e.message, 5000); }
  }; });
  const filterAndSearch = () => {
    const q = document.getElementById('q').value.toLowerCase();
    const f = app.querySelector('.chip.on').dataset.filter;
    app.querySelectorAll('#pl .person').forEach((el) => {
      el.style.display = el.dataset.q.includes(q) && (f === 'all' || el.dataset.cats.split(' ').includes(f)) ? '' : 'none';
    });
  };
  document.getElementById('q').oninput = filterAndSearch;
  app.querySelectorAll('.chip').forEach((c) => { c.onclick = () => { app.querySelectorAll('.chip').forEach((x) => x.classList.remove('on')); c.classList.add('on'); filterAndSearch(); }; });
  app.querySelectorAll('[data-more]').forEach((el) => {
    el.onclick = async () => {
      const p = d.people.find((x) => x.id === el.dataset.more);
      const isMe = p.id === S.home.me.id;
      const buttons = [];
      cats.forEach((c) => {
        const st = (p.memberships[c.id] || {}).status;
        if (st === 'approved') buttons.push({ label: `Remove from ${c.name}`, cls: 'secondary', value: ['removed', c.id] });
        else buttons.push({ label: `Approve for ${c.name}`, cls: 'dark', value: ['approved', c.id] });
      });
      if (!isMe && !p.deleting) buttons.push({ label: p.is_admin ? 'Remove as organizer' : 'Make organizer', cls: 'secondary', value: ['org', !p.is_admin] });
      if (!isMe && !p.is_admin) buttons.push({ label: p.deleting ? 'Keep them after all' : p.blocked ? 'Unblock' : 'Block', cls: p.blocked ? 'secondary' : 'danger', value: ['block', !p.blocked] });
      buttons.push({ label: 'Change mobile number', cls: 'secondary', value: ['phone'] });
      if (!isMe && !p.is_admin && !p.deleting) buttons.push({ label: 'Delete for good', cls: 'danger', value: ['delete'] });
      buttons.push({ label: 'Close', cls: 'secondary', value: null });
      const statusLine = cats.map((c) => `${esc(c.name)}: <b>${esc((p.memberships[c.id] || {}).status || 'not a member')}</b>`).join('<br>');
      const choice = await modal({ title: p.name || p.email, text: `${esc(p.email)}${p.phone ? '<br>' + esc(showPhone(p.phone)) : ''}${p.invited && p.invited.name ? `<br>Invited as <b>${esc(p.invited.name)}</b>` : ''}<br>${statusLine}`, buttons });
      if (!choice) return;
      try {
        if (choice[0] === 'phone') {
          const f = await modal({ title: `New number for ${p.name || p.email}`, html: '<form class="stack-form"><label for="np">Mobile number</label><input id="np" name="phone" type="tel" placeholder="(555) 123-4567"></form>',
            buttons: [{ label: 'Save', cls: 'dark', value: true }, { label: 'Cancel', cls: 'secondary', value: false }] });
          if (!f || !f.phone) return;
          await rpc('admin_set_phone', { p_user: p.id, p_phone: f.phone });
        } else if (choice[0] === 'delete') {
          if (!await modal({ title: `Delete ${p.name || p.email}?`, text: 'Their account, sign-ups and votes are deleted for good. Payment records stay without their name, '
              + 'and the waiver they accepted is kept for 3 years. If you only want to keep them out, block them instead.',
            buttons: [{ label: 'Delete for good', cls: 'danger', value: true }, { label: 'Cancel', cls: 'secondary', value: false }] })) return;
          const r = await rpc('admin_delete_person', { p_user: p.id });
          kick(); toast(r.done ? 'Deleted' : r.problem ? 'They\'re locked out, but deleting them hit a problem. The app keeps trying.' : 'They\'re locked out now, and will be deleted once their payments are settled.', 6000);
          S.home = await rpc('get_home'); return adminMembers(shell);
        } else if (choice[0] === 'org') await rpc('admin_set_organizer', { p_user: p.id, p_on: choice[1] });
        else if (choice[0] === 'block') await rpc('admin_block', { p_user: p.id, p_blocked: choice[1] });
        else await rpc('admin_set_membership', { p_user: p.id, p_category: choice[1], p_status: choice[0] });
        kick(); toast('Updated'); await again();
      } catch (e) { toast(e.message, 5000); }
    };
  });
}

async function adminMessage(shell) {
  const here = location.hash;
  const d = await rpc('admin_schedule');
  if (movedOn(here)) return;
  const games = d.games.filter((g) => !['done', 'cancelled'].includes(g.phase));
  if (!games.length) { app.innerHTML = shell('<section class="card"><h2>Message players</h2><p class="muted">There are no upcoming games to message about.</p></section>'); return; }
  app.innerHTML = shell(`<form class="card" id="m"><h2>Message players</h2>
    <p class="muted small">Goes to everyone signed up for the chosen game (playing and waitlist), by email and notification.</p>
    <label>Game<select name="g">${games.map((g) => `<option value="${g.id}">${esc(g.category)} · ${esc(dayOf(g.kickoff_at))}</option>`).join('')}</select></label>
    <label>Title<input name="t" type="text" placeholder="e.g. Bring a dark shirt"></label>
    <label>Message<textarea name="b" required placeholder="Write your message"></textarea></label>
    <button class="btn" style="margin-top:14px">Send</button></form>`);
  const form = document.getElementById('m'), sendBtn = form.querySelector('button');
  // Say how many people it goes to before it goes: a sent message can't be taken back.
  const count = async () => {
    const id = form.g.value;
    sendBtn.textContent = 'Send';
    const b = await rpc('admin_board', { p_game: Number(id) }).catch(() => null);
    if (!b || form.g.value !== id) return;
    const n = new Set(b.registrations.filter((x) => ['holding', 'confirmed', 'waitlisted', 'offered'].includes(x.status)).map((x) => x.user_id)).size;
    sendBtn.textContent = n ? `Send to ${n} player${n === 1 ? '' : 's'}` : 'No one to send to yet';
  };
  form.g.onchange = count; count();
  form.onsubmit = async (e) => {
    e.preventDefault();
    await once(sendBtn, async () => { const r = await rpc('admin_message', { p_game: Number(e.target.g.value), p_title: e.target.t.value, p_body: e.target.b.value }).catch((err) => { throw err.network ? new Error('The connection dropped, so we can\'t tell if this was sent. Check with a player before you send it again.') : err; }); kick(); toast(`Sent to ${r.sent_to} player${r.sent_to === 1 ? '' : 's'}`); form.t.value = ''; form.b.value = ''; });
  };
}

async function adminSettings(shell) {
  const here = location.hash;
  const d = await rpc('admin_settings');
  if (movedOn(here)) return;
  const s = d.settings;
  const t = (v) => String(v).slice(0, 5);
  const daySel = (name, v) => `<select name="${name}">${DAYS.map((x, i) => `<option value="${i}" ${i === v ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
  app.innerHTML = shell(`
    ${d.categories.map((c) => `<form class="card cat-form" data-cat="${esc(c.id)}"><h2>${esc(c.name)} ${badgeHtml([c.badge])}</h2>
      <p class="muted small">Used for new games you add. Games already on the schedule keep their own details (change those under Games).</p>
      <label>Name<input name="name" type="text" value="${esc(c.name)}"></label>
      <div class="grid2">
        <div><label>Price ($)<input name="price" type="number" step="0.01" min="0.50" value="${(c.price_cents / 100).toFixed(2)}"></label></div>
        <div><label>Max players<input name="max_players" type="number" min="2" max="100" value="${c.max_players}"></label></div>
      </div>
      <label>Location<input name="location" type="text" value="${esc(c.location)}"></label>
      <div class="grid2">
        <div><label>Kickoff<input name="kickoff_time" type="time" value="${t(c.kickoff_time)}"></label></div>
        <div><label>Length (minutes)<input name="duration_minutes" type="number" value="${c.duration_minutes}"></label></div>
        <div><label>Sign-ups open day${daySel('opens_dow', c.opens_dow)}</label></div>
        <div><label>Open time<input name="opens_time" type="time" value="${t(c.opens_time)}"></label></div>
        <div><label>Drop deadline day${daySel('drop_deadline_dow', c.drop_deadline_dow)}</label></div>
        <div><label>Deadline time<input name="drop_deadline_time" type="time" value="${t(c.drop_deadline_time)}"></label></div>
        <div><label>Close sign-ups (min before)<input name="close_minutes_before" type="number" value="${c.close_minutes_before}"></label></div>
        <div></div>
        <div><label>MOTM voting closes${daySel('motm_close_dow', c.motm_close_dow)}</label></div>
        <div><label>at<input name="motm_close_time" type="time" value="${t(c.motm_close_time)}"></label></div>
      </div>
      <label class="check" style="margin-top:12px"><input type="checkbox" name="motm_enabled" value="true" ${c.motm_enabled ? 'checked' : ''}> Man of the Match voting after each game</label>
      <button class="btn secondary" style="margin-top:16px">Save ${esc(c.name)}</button></form>`).join('')}
    <form class="card" id="club"><h2>Club-wide</h2>
      <label>Club name<input name="club_name" type="text" value="${esc(s.club_name)}"></label>
      <div class="grid2">
        <div><label>Checkout hold (min)<input name="hold_minutes" type="number" value="${s.hold_minutes}"></label></div>
        <div><label>Waitlist offer (min)<input name="offer_minutes" type="number" value="${s.offer_minutes}"></label></div>
        <div><label>Offer on game day (min)<input name="late_offer_minutes" type="number" value="${s.late_offer_minutes}"></label></div>
        <div></div>
        <div><label>Pause offers from<input name="quiet_start" type="time" value="${t(s.quiet_start)}"></label></div>
        <div><label>Pause offers until<input name="quiet_end" type="time" value="${t(s.quiet_end)}"></label></div>
      </div>
      <button class="btn secondary" style="margin-top:16px">Save club settings</button></form>`);
  app.querySelectorAll('.cat-form').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      const p = { ...f, price_cents: Math.round(Number(f.price) * 100), motm_enabled: !!f.motm_enabled };
      delete p.price;
      await once(form.querySelector('button'), async () => { await rpc('admin_update_category', { p_category: form.dataset.cat, p }); S.homeAt = 0; toast('Saved'); });
    };
  });
  document.getElementById('club').onsubmit = async (e) => {
    e.preventDefault();
    await once(e.target.querySelector('button'), async () => { await rpc('admin_update_settings', { p: Object.fromEntries(new FormData(e.target)) }); toast('Saved'); });
  };
}

async function adminHistory(shell) {
  const here = location.hash;
  const [games, pays] = await Promise.all([rpc('admin_games'), rpc('admin_payments')]);
  if (movedOn(here)) return;
  app.innerHTML = shell(`<section class="card"><h2>Past games</h2>
    ${games.length ? `<table class="simple"><tr><th>Game</th><th>Players</th><th>Collected</th></tr>
    ${games.map((g) => `<tr><td>${esc(dayOf(g.kickoff_at))}<br><span class="muted small">${esc(g.category)}</span>${g.cancelled ? ' <span class="tag grey">Cancelled</span>' : ''}</td><td>${g.players}</td><td>${money(g.collected_cents)}</td></tr>`).join('')}</table>`
      : '<p class="muted">No past games yet.</p>'}</section>
    <section class="card"><h2>Payments</h2><p class="muted small">${pays.length} payment record${pays.length === 1 ? '' : 's'}.</p>
    <button class="btn secondary" id="csv">Download spreadsheet (CSV)</button></section>`);
  document.getElementById('csv').onclick = () => {
    const rows = [['Date', 'Group', 'Game', 'Player', 'Email', 'Type', 'Amount', 'Stripe reference']];
    for (const p of pays) rows.push([fmt(p.date, { dateStyle: 'short', timeStyle: 'short' }), p.category || '', p.game ? dayOf(p.game) : '', p.player || '', p.email || '', p.kind, (p.amount_cents / 100).toFixed(2), p.stripe_ref || '']);
    // A leading apostrophe stops a spreadsheet from running a player's name as a formula.
    const cell = (c) => { const v = String(c); return `"${(/^\s*[=+\-@]/.test(v) ? "'" + v : v).replace(/"/g, '""')}"`; };
    const csv = rows.map((r) => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'midwest-fc-payments.csv';
    a.click();
  };
}

// ---------- start ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
S.session = stored('fs_session');
const saved = S.session && savedHome();
if (saved) { S.home = saved.home; S.homeAt = saved.at; S.skew = saved.skew || 0; }
// Signing in from the link in the email: the sign-in details arrive in the address bar.
if (location.hash.includes('access_token=')) {
  const p = new URLSearchParams(location.hash.slice(1));
  S.home = null; S.login++; store('fs_home', null);      // the link may belong to someone else than the last person here
  setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: Number(p.get('expires_in') || 3600) });
  history.replaceState(null, '', '/');
} else if (location.hash.includes('error_description=')) {
  history.replaceState(null, '', '/');
  if (!S.session) setTimeout(() => toast('That sign-in link didn\'t work. It may be old or already used. Ask for a new code here.', 8000), 300);
}
route();
if (saved && S.home && onHome()) loadHome();
