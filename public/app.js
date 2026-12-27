// Midwest FC — the website players and organizers use.
const TZ = 'America/Chicago';
const WAIVER = 'I understand that playing soccer involves a risk of injury. I am choosing to play voluntarily, ' +
  'I am responsible for my own health and safety, and I agree not to hold the organizer or other players ' +
  'responsible for injuries that happen during the game, to the extent the law allows.';
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const S = { cfg: null, session: null, home: null, email: '', refreshing: null };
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
function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} }
function stored(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }

function toast(msg, ms = 3200) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}

function modal({ title, text, buttons, html }) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    root.innerHTML = `<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">
      <h3>${esc(title)}</h3>${text ? `<p>${text}</p>` : ''}${html || ''}
      <div class="stack">${buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}</div>
    </div></div>`;
    root.querySelector('.modal-back').addEventListener('click', (e) => {
      const i = e.target.dataset.i;
      if (i !== undefined) {
        const form = root.querySelector('form');
        const data = form ? Object.fromEntries(new FormData(form)) : null;
        root.innerHTML = ''; resolve(buttons[i].value === undefined ? null : (data && buttons[i].value === true ? data : buttons[i].value));
      } else if (e.target.classList.contains('modal-back')) { root.innerHTML = ''; resolve(null); }
    });
  });
}

// ---------- talking to the server ----------
async function config() {
  if (!S.cfg) S.cfg = await (await fetch('/api/config')).json();
  return S.cfg;
}

async function authCall(path, body) {
  const c = await config();
  const r = await fetch(`${c.supabaseUrl}/auth/v1/${path}`, {
    method: 'POST', headers: { apikey: c.supabaseKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(d.msg || d.error_description || d.message || 'Something went wrong. Please try again.');
    err.status = r.status; err.code = d.error_code;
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
        .then(setSession, (e) => {
          // Only a real "no" signs the player out. A lost connection or a busy server is worth another try.
          if (e.status >= 400 && e.status < 500 && e.status !== 429) setSession(null);
          else throw new Error('Couldn\'t connect. Check your internet connection and try again.');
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
  const r = await fetch(`${c.supabaseUrl}/rest/v1/rpc/invite_status`, {
    method: 'POST', headers: { apikey: c.supabaseKey, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_token: tok }),
  });
  if (!r.ok) throw new Error('Couldn\'t check your invitation. Please try again.');
  return r.json();
}

async function rpc(fn, args = {}) {
  const c = await config();
  const t = await token();
  if (!t) { signedOut(); throw new Error('Please sign in again.'); }
  const r = await fetch(`${c.supabaseUrl}/rest/v1/rpc/${fn}`, {
    method: 'POST', headers: { apikey: c.supabaseKey, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  if (r.status === 401) { signedOut(); throw new Error('Please sign in again.'); }
  if (!r.ok) {
    let m = 'Something went wrong. Please try again.';
    try { m = JSON.parse(text).message || m; } catch {}
    throw new Error(m);
  }
  return text ? JSON.parse(text) : null;
}

async function api(path, body) {
  const t = await token();
  const r = await fetch(`/api/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.');
  return d;
}
const kick = () => api('kick').catch(() => {});

function signedOut() { setSession(null); S.home = null; route(); }

// ---------- routing ----------
window.addEventListener('hashchange', () => route());
// Coming back from Stripe with the Back button shows a frozen copy of the page: load it fresh.
window.addEventListener('pageshow', (e) => { if (e.persisted) { S.home = null; route(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.session && ['', '#', '#/'].includes(location.hash)) loadHome(); });

async function route() {
  clearInterval(S.poll); clearInterval(S.refreshTimer);
  // A personal invitation link: remember it, and take it out of the address bar.
  const invited = /^#\/join\/([\w-]{8,64})$/.exec(location.hash);
  if (invited) { store('fs_invite', invited[1]); S.home = null; history.replaceState(null, '', '/'); }
  if (!S.session) return stored('fs_invite') ? renderInvited() : renderSignIn();
  const h = location.hash.replace(/^#/, '') || '/';
  try {
    if (!S.home) S.home = await rpc('get_home');
    const me = S.home.me;
    if (!me.in_club) return stored('fs_invite') || me.has_invite ? renderProfile(true) : renderInviteOnly();
    store('fs_invite', null);
    if (!me.full_name || !me.waiver) return renderProfile(true);
    if (h.startsWith('/admin') && me.is_admin) { const [, , tab, id] = h.split('/'); return renderAdmin(tab || 'games', id); }
    if (h === '/profile') return renderProfile(false);
    if (h === '/history') return await renderHistory();
    if (h === '/motm') return await renderMotm();
    if (!S.home.sections.length) return renderPending();
    return renderHome();
  } catch (e) {
    if (!S.session) return;
    app.innerHTML = `${topBar()}<div class="card center"><p>${esc(e.message)}</p><button class="btn" id="retry">Try again</button></div>`;
    document.getElementById('retry').onclick = () => { S.home = null; route(); };
  }
}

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
    <section class="card"><button class="btn" id="in">${S.session ? 'Continue' : 'Sign in'}</button></section>`;
  document.getElementById('in').onclick = () => { S.home = null; route(); };
}

// Signed in, but not in the club: never invited, or removed.
function renderInviteOnly() {
  app.innerHTML = `<div class="hero"><img src="/icons/icon-192.png" alt=""><h1>You need an invitation</h1></div>
    <section class="card center"><p>Midwest FC is invite-only. Ask the organizer to invite your mobile number, then open the personal link they send you.</p>
      <p class="muted small">Signed in as ${esc(S.home.me.email)}</p><button class="btn secondary" id="out">Sign out</button></section>`;
  document.getElementById('out').onclick = signOut;
}

// Members get a code. A new email address only gets one with an open invitation; the database checks it.
async function sendCode() {
  const invite = stored('fs_invite');
  try { return await authCall('otp', { email: S.email, create_user: false }); }
  catch (e) { if (e.code !== 'otp_disabled' && e.status !== 422) throw e; }
  // No account yet: only an open invitation, or an organizer's email, can start one.
  try { return await authCall('otp', { email: S.email, create_user: true, data: invite ? { invite } : {} }); }
  catch (e) {
    if (e.status !== 500) throw e;
    if (/sending/i.test(e.message)) throw new Error('We couldn\'t send the email. Please try again in a few minutes.');
    if (invite && await inviteStatus(invite) === 'ok') throw new Error('Something went wrong on our side. Please try again in a minute.');
    throw new Error(invite ? 'This invitation can\'t be used any more. Ask the organizer for a new one.'
      : 'We don\'t know that email. Check the spelling. If you\'re new, open the personal link the organizer sent you.');
  }
}

function renderSignIn(step = 'email', error = '') {
  const invited = Boolean(stored('fs_invite'));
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
      </form>`;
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
      <input id="code" class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required placeholder="••••••">
      <button class="btn" type="submit" style="margin-top:14px">Sign in</button>
      <div class="err">${esc(error)}</div>
      <p class="center small"><button class="linkbtn" type="button" id="back">Use a different email</button>
      · <button class="linkbtn" type="button" id="again">Send a new code</button></p>
      <p class="muted small center">If the email has a sign-in link instead of a code, just tap the link. Can't find it? Check your spam folder.</p>
    </form>`;
  const f = document.getElementById('f');
  f.code.focus();
  document.getElementById('back').onclick = () => renderSignIn('email');
  document.getElementById('again').onclick = async () => {
    try { await sendCode(); toast('New code sent'); } catch (e) { toast(e.message); }
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector('button[type=submit]'); b.disabled = true; b.textContent = 'Checking…';
    try {
      setSession(await authCall('verify', { type: 'email', email: S.email, token: f.code.value.replace(/\D/g, '') }));
      S.home = null; location.hash = '#/'; route();
    } catch (err) { renderSignIn('code', 'That code didn\'t work. Check it, or send a new one.'); }
  };
}

// ---------- profile + membership requests ----------
const showPhone = (p) => String(p || '').replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');

function renderProfile(first) {
  const h = S.home, me = h.me, joining = !me.in_club;
  const requestable = first ? [] : h.memberships.filter((m) => !['pending', 'approved'].includes(m.status));
  const statusText = { approved: 'Member', pending: 'Waiting for approval', declined: 'Not approved', removed: 'Removed' };
  app.innerHTML = `${first ? '' : topBar('<a class="iconbtn" href="#/">Done</a>')}
    ${first ? `<div class="hero"><img src="/icons/icon-192.png" alt=""><h1>Join Midwest FC</h1><p class="muted">${joining ? 'Last step: tell us who you are.' : 'Tell us who you are.'}</p></div>` : ''}
    <form class="card" id="f">
      ${first ? '' : '<h2>Your profile</h2>'}
      <label for="n">${first ? 'Full name' : 'Name other players see'}</label>
      <input id="n" type="text" autocomplete="name" required placeholder="First and last name" value="${esc(me.full_name)}">
      <p class="muted small">Shown on the player list. ${first ? 'You can change it later.' : 'Change it whenever you like.'}</p>
      <label for="p">Mobile number</label>
      <input id="p" type="tel" autocomplete="tel" ${me.is_admin ? '' : 'required'} ${me.phone_locked ? 'readonly' : ''} placeholder="(555) 123-4567" value="${esc(showPhone(me.phone))}">
      <p class="muted small">${joining ? 'Use the number your invitation was sent to. ' : ''}Only the organizer can see it.${me.phone_locked ? ' New number? Ask the organizer to change it.' : ''}</p>
      ${!first ? `<label>Your groups</label>
        ${h.memberships.map((m) => `<div class="row-item"><div class="who"><b>${esc(m.category)}</b></div>
          ${m.status ? `<span class="tag ${m.status === 'approved' ? '' : m.status === 'pending' ? 'warn' : 'grey'}">${statusText[m.status]}</span>` : '<span class="tag grey">Not a member</span>'}</div>`).join('')}` : ''}
      ${requestable.length ? `<label>Ask to join</label>
        ${requestable.map((m) => `<label class="check"><input type="checkbox" name="req" value="${esc(m.category_id)}"> ${esc(m.category)}</label>`).join('')}
        <p class="muted small">The organizer approves requests. You'll get an email once you're in.</p>` : ''}
      ${me.waiver ? '' : `<div class="waiver">${esc(WAIVER)}</div>
        <label class="check"><input type="checkbox" id="w" required> I have read and agree to this</label>`}
      <button class="btn" type="submit" style="margin-top:18px">${first ? (joining ? 'Join' : 'Continue') : 'Save'}</button>
      <div class="err" role="alert"></div>
      ${first && !joining ? '' : `<p class="center small muted">Signed in as ${esc(me.email)} · <button class="linkbtn" type="button" id="out">Sign out</button></p>`}
    </form>`;
  const f = document.getElementById('f');
  const out = document.getElementById('out');
  if (out) out.onclick = signOut;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const req = [...f.querySelectorAll('input[name=req]:checked')].map((x) => x.value);
    const b = f.querySelector('button[type=submit]'); b.disabled = true;
    try {
      if (!me.in_club) {
        const r = await rpc('redeem_invite', { p_phone: f.p.value, p_token: stored('fs_invite') });
        if (r.state) { store('fs_invite', null); return renderBadInvite(r.state); }
        if (r.error) throw new Error(r.error);
        me.in_club = true;   // if saving the rest fails, trying again won't use the invitation twice
        kick();
      }
      await rpc('save_profile', { p_full_name: f.n.value, p_phone: f.p.value, p_accept_waiver: !!(f.w && f.w.checked), p_request: req.length ? req : null });
      if (req.length) kick();
      S.home = null; location.hash = '#/'; toast(req.length ? 'Request sent ✓' : joining ? 'Request sent ✓' : 'Saved'); route();
    } catch (err) { b.disabled = false; f.querySelector('.err').textContent = err.message; }
  };
}

async function signOut() {
  // Stop this device getting the person's notifications, then end the session on the server too.
  try {
    const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration();
    const sub = reg && reg.pushManager && await reg.pushManager.getSubscription();
    if (sub) { await rpc('remove_push', { p_endpoint: sub.endpoint }); await sub.unsubscribe(); }
  } catch {}
  store('fs_push_on', null); store('fs_push_dismissed', null);
  try {
    const c = await config(), t = await token();
    if (t) await fetch(`${c.supabaseUrl}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: c.supabaseKey, Authorization: `Bearer ${t}` } });
  } catch {}
  signedOut();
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
    <p class="center small"><button class="linkbtn muted" id="out">Sign out</button></p>`;
  document.getElementById('out').onclick = signOut;
  clearInterval(S.poll); clearInterval(S.refreshTimer);
  S.refreshTimer = setInterval(() => { if (!document.hidden) { S.home = null; route(); } }, 60000);
}

// ---------- home ----------
async function loadHome() {
  try {
    S.home = await rpc('get_home');
    const me = S.home.me;
    if (!me.in_club || !me.full_name || !me.waiver) { if (!document.getElementById('n')) route(); return; }   // still joining: keep what they typed
    if (['', '#', '#/'].includes(location.hash)) renderHome();
  } catch {}
}

function remaining(iso) {
  const ms = new Date(iso) - Date.now() - (S.skew || 0);   // skew = server clock − phone clock
  if (ms <= 0) return '0:00';
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

function inQuietNow() {
  const hr = Number(fmt(new Date(), { hour: 'numeric', hour12: false }));
  return hr >= 22 || hr < 9;
}

function actionHtml(v, me) {
  const g = v.game, my = v.my, price = money(g.price_cents), gid = g.id, free = !g.price_cents;
  const active = my && ['holding', 'confirmed', 'waitlisted', 'offered'].includes(my.status) ? my : null;
  const full = g.spots_taken >= g.max_players;
  const btn = (act, label, cls = '') => `<button class="btn ${cls}" data-act="${act}" data-game="${gid}">${label}</button>`;
  const link = (act, label) => `<div class="center"><button class="linkbtn" data-act="${act}" data-game="${gid}">${label}</button></div>`;

  if (g.phase === 'cancelled') return `<div class="status off">Game cancelled${g.cancel_reason ? `<small>${esc(g.cancel_reason)}</small>` : ''}</div>`;
  if (active && active.status === 'confirmed') {
    const held = active.pay_state === 'authorized';
    return `<div class="status in">You're in ✓<small>${active.is_manual ? 'Added by the organizer' :
      held ? `Card on hold for ${price} · charged ${whenOf(g.drop_deadline_at)}` : free ? 'Free game' : 'Paid'}</small></div>
      ${link('drop', 'I can\'t make it — drop out')}`;
  }
  if (active && active.status === 'holding') {
    return `${btn('pay', `Finish paying ${price}`)}
      <div class="sub">Your spot is held for <b class="countdown" data-until="${active.hold_expires_at}">${remaining(active.hold_expires_at)}</b></div>
      ${link('drop', 'Release my spot')}`;
  }
  if (active && active.status === 'offered' && active.reserved_by) {
    const why = active.reserved_by === 'motm' ? '🏆 Your MOTM spot' : 'Spot saved for you';
    const live = g.phase === 'open' && !inQuietNow();
    return `<div class="status reserved">${why}<small>${active.reserved_by === 'motm' ? 'You won Man of the Match — pay to confirm' : 'The organizer saved it — pay to confirm'}</small></div>
      ${btn('pay', `Pay ${price} to confirm`)}
      <div class="sub">${live ? `Pay within <b class="countdown" data-until="${active.offer_expires_at}">${remaining(active.offer_expires_at)}</b>`
        : `Pay by <b>${esc(whenDay(active.offer_expires_at))}</b>`} or it goes to the next person.</div>
      ${link('drop', 'I can\'t make it — release my spot')}`;
  }
  if (active && active.status === 'offered') {
    return `${btn('pay', free ? 'Spot available — take it' : `Spot available — pay ${price}`)}
      <div class="sub">${inQuietNow() ? `Pay by <b>${whenOf(active.offer_expires_at)}</b> (clock paused overnight)`
        : `Pay within <b class="countdown" data-until="${active.offer_expires_at}">${remaining(active.offer_expires_at)}</b> or it goes to the next person`}</div>
      ${link('drop', 'No thanks, give it to the next person')}`;
  }
  if (active && active.status === 'waitlisted') {
    return `<div class="status wait">You're #${active.position} on the waitlist<small>We'll notify you the moment a spot opens</small></div>
      ${link('drop', 'Leave the waitlist')}`;
  }
  if (g.phase === 'upcoming') return `<div class="status off">Sign-ups open ${whenOf(g.opens_at)}<small>${longDay(g.opens_at)}</small></div>`;
  if (g.phase !== 'open') return `<div class="status off">Sign-ups closed</div>`;
  if (me.blocked) return `<div class="status off">Contact the organizer to play</div>`;
  if (full) return `${btn('pay', 'Join the waitlist')}
      <div class="sub">Free to join. If a spot opens, you'll get ${(new Date(g.kickoff_at) - Date.now()) < 6 * 3600e3 ? '30 minutes' : '2 hours'} to ${free ? 'take it' : 'pay ' + price}.</div>`;
  if (free) return `${btn('pay', 'Sign up — free')}<div class="sub">No payment needed for this game.</div>`;
  return `${btn('pay', `Sign up & pay ${price}`)}
    <div class="sub">${new Date() < new Date(g.drop_deadline_at) && new Date(g.drop_deadline_at) - Date.now() < 6 * 864e5 ? `Your card is only charged ${whenOf(g.drop_deadline_at)}. Drop before then for free.` : 'Apple Pay, Google Pay or card.'}</div>`;
}

const viewsOf = (sec) => sec.views || (sec.view ? [sec.view] : []);

function sectionHtml(sec, me) {
  const views = viewsOf(sec);
  const lm = sec.last_motm;
  const head = `<h2 class="section-title">${esc(sec.category)} ${badgeHtml([sec.badge])}</h2>` +
    (lm && lm.winners ? `<a class="motm-line" href="#/motm"><span class="ico">🏆</span><span class="txt"><small>Man of the Match · ${esc(dayOf(lm.kickoff_at))}</small>
      <b>${lm.winners.map((w) => esc(w.name) + (w.me ? ' (you!)' : '')).join(' & ')}</b></span><span class="chev">›</span></a>` : '');
  if (!views.length) {
    return `${head}<section class="card center muted">No ${esc(sec.category)} are scheduled yet. You'll get an email when sign-ups open.</section>`;
  }
  return head + views.map((v) => gameBlockHtml(v, me)).join('') +
    (sec.upcoming.length ? `<section class="card"><details data-cat="${esc(sec.category_id)}"><summary>Upcoming ${esc(sec.category)} (${sec.upcoming.length})</summary>
      ${sec.upcoming.map((u) => `<div class="row-item"><div class="who"><b>${esc(longDay(u.kickoff_at))}</b>
        <span>${u.cancelled ? 'Cancelled' : `${esc(timeOf(u.kickoff_at))} · sign-ups open ${esc(whenOf(u.opens_at))}, ${esc(dayOf(u.opens_at))}`}</span></div></div>`).join('')}
      </details></section>` : '');
}

function gameBlockHtml(v, me) {
  const g = v.game;
  const pct = Math.min(100, Math.round((g.spots_taken / g.max_players) * 100));
  const lateDrop = v.my && v.my.status === 'dropped' && v.my.late_drop_refund === 'pending'
    ? `<div class="notice warn">You dropped after the deadline. If someone takes your spot, you'll be refunded automatically.</div>` : '';
  const names = (list, extra) => list.map((p) => `<li class="${p.me ? 'me' : ''}"><span class="nm">${esc(p.name)}</span>${badgeHtml(p.badges)}${extra(p)}${p.me ? ' <span class="tag">You</span>' : ''}</li>`).join('');
  return `${lateDrop}
    <section class="card game">
      <div class="kicker">${g.is_test ? 'Test game · practice sign-up' : g.phase === 'closed' ? 'Today' : 'Next game'}</div>
      <h1>${esc(dayOf(g.kickoff_at))}</h1>
      <div class="meta">${esc(timeOf(g.kickoff_at))} – ${esc(timeOf(g.ends_at))} · ${esc(g.location)}</div>
      <div class="spots"><b>${g.spots_taken}</b><span class="of">/${g.max_players}</span><span class="label">spots taken${g.waitlist_count ? ` · ${g.waitlist_count} waiting` : ''}</span></div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      ${actionHtml(v, me)}
    </section>
    <section class="card">
      <h2>Playing (${v.confirmed.length})</h2>
      ${v.confirmed.length ? `<ol class="names">${names(v.confirmed, () => '')}</ol>`
        : `<p class="muted">No one yet${g.phase === 'open' ? ' — be the first!' : '.'}</p>`}
      ${(v.reserved || []).length ? `<p class="muted small" style="margin-bottom:4px">Spots saved (waiting for payment):</p>
        <ul class="names reserved">${v.reserved.map((p) => `<li class="${p.me ? 'me' : ''}"><span class="nm">${esc(p.name)}</span>${badgeHtml(p.badges)}
          <span class="tag warn">${p.reason === 'motm' ? '🏆 MOTM spot' : 'Saved'}</span>${p.me ? ' <span class="tag">You</span>' : ''}</li>`).join('')}</ul>` : ''}
      ${v.paying_count ? `<p class="muted small">+ ${v.paying_count} paying right now</p>` : ''}
    </section>
    ${v.waitlist.length ? `<section class="card"><h2>Waitlist (${v.waitlist.length})</h2>
      <ol class="names">${names(v.waitlist, (p) => (p.offered ? ' <span class="tag warn">Spot offered</span>' : ''))}</ol></section>` : ''}`;
}

function renderHome() {
  const h = S.home;
  if (!h.sections.length) return renderPending();
  S.skew = new Date(h.server_now).getTime() - Date.now();
  const params = new URLSearchParams(location.search);
  let banner = '';
  // Look at the game that was just paid for: being in another game says nothing about this payment.
  const paidGame = Number(params.get('game'));
  const confirmedNow = h.sections.some((s) => viewsOf(s).some((v) => v.my && v.my.status === 'confirmed' && (!paidGame || v.game.id === paidGame)));
  if (params.get('paid')) {
    S.paidChecks = (S.paidChecks || 0) + 1;
    const waited = !confirmedNow && S.paidChecks > 24;   // about a minute
    banner = waited ? `<div class="notice warn"><b>We're still checking your payment.</b> We'll email you when it's settled. If your spot was already gone, your money is returned automatically.</div>`
      : confirmedNow ? `<div class="notice ok"><b>Payment received — you're in!</b></div>`
      : `<div class="notice ok"><b>Payment received.</b> Confirming your spot…</div>`;
    if (confirmedNow || waited) { S.paidChecks = 0; history.replaceState(null, '', '/' + location.hash); }
    else { clearTimeout(S.paidTimer); S.paidTimer = setTimeout(loadHome, 2500); }
  } else if (params.get('checkout') === 'cancelled') {
    history.replaceState(null, '', '/' + location.hash);
    banner = `<div class="notice warn">You didn't finish paying. If your spot is still held, you can finish within a few minutes.</div>`;
  }
  const pendingOther = h.memberships.filter((m) => m.status === 'pending');
  const adminNote = h.me.is_admin && h.pending_requests ? `<a class="notice info row" href="#/admin/members" style="display:flex;text-decoration:none;color:inherit">
      <span><b>${h.pending_requests} membership request${h.pending_requests > 1 ? 's' : ''}</b> waiting for you</span><span class="tag warn">Review</span></a>` : '';

  const upcomingOpen = [...app.querySelectorAll('details[data-cat]')].filter((x) => x.open).map((x) => x.dataset.cat);
  app.innerHTML = `${topBar(h.me.is_admin ? `<a class="iconbtn" href="#/admin">Organizer${h.pending_requests ? ` <span class="dot">${h.pending_requests}</span>` : ''}</a>` : '<a class="iconbtn" href="#/profile">Profile</a>')}
    ${banner}${adminNote}
    <div class="me-line">${esc(h.me.full_name)} ${badgeHtml(h.me.badges)}</div>
    ${pendingOther.length ? `<div class="notice info small">Waiting for approval: ${pendingOther.map((m) => esc(m.category)).join(', ')}</div>` : ''}
    ${(h.motm_ballots || []).map(ballotHtml).join('')}
    ${h.sections.map((s) => sectionHtml(s, h.me)).join('')}
    ${pushCard()}
    <section class="card small muted">
      <b style="color:var(--ink)">How it works</b><br>
      First come, first served. Drop before the deadline (shown on your spot) for a full refund; after that you're only refunded if someone takes your spot.
      If the game is full, join the waitlist for free and we'll notify you if a spot opens.
    </section>
    <nav class="foot"><a href="#/history">My games & payments</a><a href="#/motm">🏆 MOTM</a><a href="#/profile">Profile</a>${h.me.is_admin ? '<a href="#/admin">Organizer</a>' : ''}</nav>`;

  app.querySelectorAll('details[data-cat]').forEach((x) => { x.open = upcomingOpen.includes(x.dataset.cat); });
  app.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => handleAction(b.dataset.act, Number(b.dataset.game), b); });
  app.querySelectorAll('[data-vote]').forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      try { const r = await rpc('motm_vote', { p_game: Number(b.dataset.vote), p_candidate: b.dataset.who }); toast(`Vote saved for ${r.name} ✓`); }
      catch (e) { toast(e.message, 5000); }
      await loadHome();
    };
  });
  const pushBtn = document.getElementById('push-on');
  if (pushBtn) pushBtn.onclick = enablePush;
  const pushNo = document.getElementById('push-no');
  if (pushNo) pushNo.onclick = () => { store('fs_push_dismissed', true); renderHome(); };

  clearInterval(S.poll);
  S.poll = setInterval(() => {
    let expired = false;
    app.querySelectorAll('.countdown').forEach((el) => {
      el.textContent = remaining(el.dataset.until);
      if (el.textContent === '0:00') expired = true;
    });
    if (expired) { clearInterval(S.poll); setTimeout(loadHome, 1500); }
  }, 1000);
  clearInterval(S.refreshTimer);
  S.refreshTimer = setInterval(() => { if (!document.hidden) loadHome(); }, 30000);
}

async function handleAction(act, gameId, btn) {
  const view = S.home.sections.flatMap(viewsOf).find((v) => v.game.id === gameId);
  if (!view) return;
  const g = view.game, my = view.my;
  if (act === 'pay') {
    btn.disabled = true; btn.textContent = 'One moment…';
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
    let title = 'Drop out?', text = '', yes = 'Yes, drop me';
    if (my.status === 'holding') { title = 'Release your spot?'; text = 'Someone else will be able to take it.'; yes = 'Release it'; }
    else if (my.status === 'waitlisted') { title = 'Leave the waitlist?'; text = 'You\'ll lose your place in line.'; yes = 'Leave waitlist'; }
    else if (my.status === 'offered' && my.reserved_by) { title = 'Release your saved spot?'; text = 'It will go to the next person.'; yes = 'Release it'; }
    else if (my.status === 'offered') { title = 'Turn down this spot?'; text = 'It will be offered to the next person.'; yes = 'Give it away'; }
    else if (my.is_manual || !g.price_cents) text = 'Your spot will go to the next person.';
    else if (new Date() < new Date(g.drop_deadline_at)) text = `You'll get your ${money(g.price_cents)} back automatically.`;
    else if (g.phase === 'open') text = `It's past the drop deadline (${whenOf(g.drop_deadline_at)}), so you'll only get a refund if someone takes your spot.`;
    else text = 'Sign-ups are closed, so there\'s no refund.';
    const ok = await modal({ title, text: esc(text), buttons: [{ label: yes, cls: 'danger', value: true }, { label: 'Keep my spot', cls: 'secondary', value: false }] });
    if (!ok) return;
    try { const r = await rpc('drop_out', { p_game: gameId }); kick(); toast(r.message, 6000); } catch (e) { toast(e.message); }
    await loadHome();
  }
}

// ---------- Man of the Match ----------
function ballotHtml(b) {
  const voted = b.candidates.find((c) => c.id === b.my_vote);
  return `<section class="card ballot">
    <div class="kicker">⭐ Vote · Man of the Match</div>
    <h2>${esc(b.category)} · ${esc(dayOf(b.kickoff_at))}</h2>
    <p class="muted small" style="margin:0 0 10px">${voted ? `You voted for <b>${esc(voted.name)}</b>. You can change it until`
      : 'Who was the best player? Voting closes'} ${esc(whenDay(b.closes_at))}. The winner gets a spot saved in the next game.</p>
    <div class="vote-list">${b.candidates.map((c) => `<button class="vote ${c.id === b.my_vote ? 'on' : ''}" data-vote="${b.game_id}" data-who="${c.id}">
      <span>${esc(c.name)} ${badgeHtml(c.badges)}</span>${c.id === b.my_vote ? '<span class="tick">✓</span>' : ''}</button>`).join('')}</div>
  </section>`;
}

async function renderMotm() {
  const back = topBar('<a class="iconbtn" href="#/">Back</a>');
  app.innerHTML = `${back}<div class="loading"><div class="spinner"></div></div>`;
  let d;
  try { d = await rpc('motm_history'); } catch (e) { app.innerHTML = `${back}<section class="card">${esc(e.message)}</section>`; return; }
  const medal = (i) => ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
  app.innerHTML = `${back}
    <h2 class="section-title">🏆 Man of the Match</h2>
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
  if (stored('fs_push_dismissed') || stored('fs_push_on')) return '';
  if ('PushManager' in window && 'Notification' in window && Notification.permission !== 'denied') {
    return `<div class="notice info"><div class="row"><div><b>Get notified</b><br><span class="muted small">Know right away when sign-ups open or a spot frees up.</span></div>
      <button class="btn small dark" id="push-on">Turn on</button></div>
      <div class="center"><button class="linkbtn muted" id="push-no">Not now</button></div></div>`;
  }
  if (isIOS && !standalone) {
    return `<div class="notice info"><b>Tip: get notifications on iPhone</b><br>
      <span class="small">Tap the Share button at the bottom of Safari, then <b>Add to Home Screen</b>. Open Midwest FC from your home screen and tap "Turn on".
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
    store('fs_push_on', true);
    toast('Notifications on ✓');
    renderHome();
  } catch (e) { toast(e.message || 'Couldn\'t turn on notifications'); }
}

// ---------- history ----------
async function renderHistory() {
  app.innerHTML = `${topBar('<a class="iconbtn" href="#/">Back</a>')}<div class="loading"><div class="spinner"></div></div>`;
  const d = await rpc('my_history');
  const label = { confirmed: 'Played', dropped: 'Dropped', removed: 'Removed', cancelled: 'Cancelled', expired: 'Not completed', holding: 'Paying', offered: 'Offered', waitlisted: 'Waitlist' };
  const kind = { authorized: 'Card hold', charged: 'Charged', captured: 'Charged', released: 'Hold released', refunded: 'Refunded' };
  app.innerHTML = `${topBar('<a class="iconbtn" href="#/">Back</a>')}
    <section class="card"><h2>My games</h2>
      ${d.games.length ? `<table class="simple"><tr><th>Game</th><th>Status</th></tr>${d.games.map((x) => `<tr><td>${esc(dayOf(x.kickoff_at))}<br><span class="muted small">${esc(x.category)}</span></td>
        <td>${x.cancelled ? '<span class="tag grey">Game cancelled</span>' : `<span class="tag ${x.status === 'confirmed' ? '' : 'grey'}">${esc(x.status === 'confirmed' && new Date(x.kickoff_at) > Date.now() ? 'Signed up' : label[x.status] || x.status)}</span>`}</td></tr>`).join('')}</table>`
        : '<p class="muted">No games yet.</p>'}
    </section>
    <section class="card"><h2>Payments</h2>
      ${d.payments.length ? `<table class="simple"><tr><th>Date</th><th>What</th><th>Amount</th></tr>${d.payments.map((p) => `<tr>
        <td>${esc(dayOf(p.created_at))}</td><td>${esc(kind[p.kind] || p.kind)}${p.kickoff_at ? `<br><span class="muted small">for ${esc(dayOf(p.kickoff_at))}</span>` : ''}</td>
        <td>${['released', 'refunded'].includes(p.kind) ? '−' : ''}${money(p.amount_cents)}</td></tr>`).join('')}</table>`
        : '<p class="muted">No payments yet.</p>'}
      <p class="muted small">A "card hold" isn't a charge yet; it becomes one at the drop deadline or is released if you drop.</p>
    </section>`;
}

// ---------- organizer ----------
const payTag = (r) => ({
  authorized: '<span class="tag">Held</span>', captured: '<span class="tag">Paid</span>', manual: '<span class="tag grey">Added</span>',
  refund_pending: '<span class="tag warn">Refunding</span>', refunded: '<span class="tag grey">Refunded</span>',
  released: '<span class="tag grey">Released</span>', none: '',
}[r.pay_state] || '');
const phaseText = (g) => (g.is_test && g.phase === 'open') ? 'Test game · open until you close it' : ({ upcoming: `Opens ${whenDay(g.opens_at)}`, open: `Open until ${whenOf(g.closes_at)}`, closed: 'Sign-ups closed', done: 'Finished', cancelled: 'Cancelled' }[g.phase]);

async function renderAdmin(tab, id) {
  const pend = S.home.pending_requests;
  const tabs = [['games', 'Games'], ['members', `Members${pend ? ` <span class="dot">${pend}</span>` : ''}`], ['message', 'Message'], ['settings', 'Settings'], ['history', 'History']];
  const shell = (inner) => `${topBar('<a class="iconbtn" href="#/">Player view</a>')}
    <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/admin/${k}" class="${k === tab || (tab === 'game' && k === 'games') ? 'on' : ''}">${l}</a>`).join('')}</nav>${inner}`;
  app.innerHTML = shell('<div class="loading"><div class="spinner"></div></div>');
  try {
    if (tab === 'game') return await adminGame(shell, Number(id));
    if (tab === 'games') return await adminGames(shell);
    if (tab === 'members') return await adminMembers(shell);
    if (tab === 'message') return await adminMessage(shell);
    if (tab === 'settings') return await adminSettings(shell);
    if (tab === 'history') return await adminHistory(shell);
    return await adminGames(shell);
  } catch (e) { app.innerHTML = shell(`<div class="card">${esc(e.message)}</div>`); }
}

async function adminGames(shell) {
  const d = await rpc('admin_schedule');
  const cats = d.categories;
  app.innerHTML = shell(`
    <div class="btn-row" style="margin-bottom:14px"><button class="btn dark" id="add-weekly">Add weekly games</button><button class="btn secondary" id="add-one">Add one game</button></div>
    ${cats.map((c) => {
      const list = d.games.filter((g) => g.category_id === c.id);
      return `<h2 class="section-title">${esc(c.name)} ${badgeHtml([c.badge])}</h2><section class="card">
        ${list.length ? list.map((g) => `<a class="row-item linkrow" href="#/admin/game/${g.id}">
          <div class="who"><b>${esc(dayOf(g.kickoff_at))} · ${esc(timeOf(g.kickoff_at))}</b><span>${esc(phaseText(g))}</span></div>
          <span class="tag ${g.phase === 'open' ? '' : 'grey'}">${g.spots_taken}/${g.max_players}</span><span class="chev">›</span></a>`).join('')
          : '<p class="muted">No games scheduled. Use "Add weekly games".</p>'}
      </section>`;
    }).join('')}`);
  const catOptions = cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  const addForm = (weekly) => `<form class="stack-form">
      <label>Group</label><select name="cat">${catOptions}</select>
      <label>${weekly ? 'First game date' : 'Game date'}</label><input name="first" type="date" required>
      ${weekly ? '<label>Last game date</label><input name="last" type="date" required>' : ''}
      <label>Kickoff time (blank = the group\'s usual time)</label><input name="time" type="time">
      <p class="muted small">Sign-ups open, the drop deadline and closing time follow the group's settings.</p></form>`;
  const add = async (weekly) => {
    const f = await modal({ title: weekly ? 'Add weekly games' : 'Add one game', html: addForm(weekly),
      buttons: [{ label: 'Add', cls: 'dark', value: true }, { label: 'Cancel', cls: 'secondary', value: false }] });
    if (!f || !f.first) return;
    try {
      const r = await rpc('admin_add_games', { p_category: f.cat, p_first: f.first, p_last: weekly ? f.last : f.first, p_time: f.time || null });
      toast(`${r.added} game${r.added === 1 ? '' : 's'} added`); adminGames(shell);
    } catch (e) { toast(e.message, 5000); }
  };
  document.getElementById('add-weekly').onclick = () => add(true);
  document.getElementById('add-one').onclick = () => add(false);
}

async function adminGame(shell, gameId) {
  const b = await rpc('admin_board', { p_game: gameId });
  const g = b.game, regs = b.registrations;
  const playing = regs.filter((r) => ['confirmed', 'holding'].includes(r.status) || (r.status === 'offered' && r.reserved_by));
  const waiting = regs.filter((r) => ['waitlisted', 'offered'].includes(r.status) && !r.reserved_by);
  const m = b.motm || {};
  const gone = regs.filter((r) => !['confirmed', 'holding', 'waitlisted', 'offered'].includes(r.status));
  const row = (r, i, movable) => `<div class="row-item">
      <div class="who"><b>${i + 1}. ${esc(r.name || r.email)} ${badgeHtml(r.badges)}</b><span>${r.status === 'offered' && r.reserved_by ? `Unpaid · due ${esc(whenOf(r.offer_expires_at))}` : esc(r.email) + (r.phone ? ' · ' + esc(r.phone) : '')}</span></div>
      ${r.status === 'holding' ? '<span class="tag warn">Paying…</span>' : r.status === 'offered' && r.reserved_by ? `<span class="tag warn">${r.reserved_by === 'motm' ? '🏆 Saved' : 'Saved'}</span>` : r.status === 'offered' ? '<span class="tag warn">Offered</span>' : payTag(r)}
      ${movable ? `<button class="mini" data-move="up" data-id="${r.id}" aria-label="Move up">↑</button><button class="mini" data-move="down" data-id="${r.id}" aria-label="Move down">↓</button>` : ''}
      <button class="mini bad" data-remove="${r.id}" data-name="${esc(r.name || r.email)}" data-paid="${['authorized', 'captured'].includes(r.pay_state) ? 1 : 0}">✕</button>
    </div>`;
  app.innerHTML = shell(`
    <p class="small"><a href="#/admin/games">‹ All games</a></p>
    <section class="card"><h2>${esc(g.category)} ${badgeHtml([g.badge])}</h2>
      <p style="margin:0"><b>${esc(longDay(g.kickoff_at))}</b> · ${esc(timeOf(g.kickoff_at))} · ${esc(g.location)}</p>
      <p class="muted small" style="margin:4px 0 0">${esc(phaseText(g))}${g.is_test ? ' · drop any time for a refund' : ` · drop deadline ${esc(whenOf(g.drop_deadline_at))}`}</p></section>
    ${b.failed_tasks ? `<div class="notice warn">${b.failed_tasks} payment action(s) failed. Check your Stripe dashboard.</div>` : ''}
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
    <section class="card"><h2>Playing (${playing.length})</h2>${playing.map((r, i) => row(r, i, true)).join('') || '<p class="muted">No one yet.</p>'}</section>
    <section class="card"><h2>Waitlist (${waiting.length})</h2>${waiting.map((r, i) => row(r, i, true)).join('') || '<p class="muted">Empty.</p>'}</section>
    ${m.state && m.state !== 'skipped' ? `<section class="card"><h2>🏆 Man of the Match</h2>
      <p class="muted small" style="margin-top:0">${m.state === 'open' ? `Voting open until ${esc(whenDay(m.closes_at))}` : 'Voting closed'} · ${m.voters} of ${m.players} players voted</p>
      ${m.tally.length ? m.tally.map((t) => `<div class="row-item"><div class="who"><b>${esc(t.name)}</b></div>${t.winner ? '<span class="tag">Winner</span>' : ''}<b>${t.votes}</b></div>`).join('') : '<p class="muted">No votes yet.</p>'}
    </section>` : ''}
    ${gone.length ? `<section class="card"><details><summary>Dropped / removed (${gone.length})</summary>
      ${gone.map((r) => `<div class="row-item"><div class="who"><b>${esc(r.name || r.email)}</b><span>${esc(r.status)}${r.late_drop_refund ? ` · late drop, refund ${esc(r.late_drop_refund)}` : ''}</span></div>${payTag(r)}</div>`).join('')}
    </details></section>` : ''}
    ${!['cancelled', 'done'].includes(g.phase) ? `<section class="card"><h2>Change this game</h2>
      <p class="muted small">Everyone on the list is told if you change the place or time.</p>
      <form id="eg">
        <label>Location</label><input name="loc" type="text" value="${esc(g.location)}">
        <div class="grid2">
          <div><label>Max players</label><input name="max" type="number" min="2" max="100" value="${g.max_players}"></div>
          <div><label>Kickoff</label><input name="ko" type="time" value="${fmt(g.kickoff_at, { hour: '2-digit', minute: '2-digit', hour12: false })}"></div>
        </div>
        <button class="btn secondary" style="margin-top:14px">Save changes</button>
      </form>
    </section>
    ` : ''}
    ${g.phase === 'cancelled' ? '' : regs.length ? '<button class="btn danger" id="cancel-game">Cancel this game & refund everyone</button>'
      : '<button class="btn danger" id="delete-game">Remove this game from the schedule</button>'}`);

  app.querySelectorAll('[data-move]').forEach((el) => {
    el.onclick = async () => { try { await rpc('admin_move', { p_reg: Number(el.dataset.id), p_direction: el.dataset.move }); adminGame(shell, gameId); } catch (e) { toast(e.message); } };
  });
  app.querySelectorAll('[data-remove]').forEach((el) => {
    el.onclick = async () => {
      const paid = el.dataset.paid === '1';
      const choice = await modal({
        title: `Remove ${el.dataset.name}?`, text: paid ? 'They paid. Do you want to refund them?' : 'Their spot goes to the next person.',
        buttons: paid ? [{ label: 'Remove & refund', cls: 'danger', value: 'refund' }, { label: 'Remove, no refund', cls: 'secondary', value: 'keep' }, { label: 'Cancel', cls: 'secondary', value: null }]
          : [{ label: 'Remove', cls: 'danger', value: 'refund' }, { label: 'Cancel', cls: 'secondary', value: null }],
      });
      if (!choice) return;
      try { await rpc('admin_remove', { p_reg: Number(el.dataset.remove), p_refund: choice === 'refund' }); kick(); toast('Removed'); adminGame(shell, gameId); } catch (e) { toast(e.message); }
    };
  });
  const addMe = document.getElementById('add-me');
  if (addMe) addMe.onclick = async () => {
    try { await rpc('admin_add', { p_game: gameId, p_user: S.home.me.id }); toast('Spot saved — pay for it on your home screen', 5000); S.home = null; adminGame(shell, gameId); } catch (e) { toast(e.message, 5000); }
  };
  const addPlayer = document.getElementById('add-player');
  if (addPlayer) addPlayer.onclick = async () => {
    const m = await rpc('admin_members');
    const onList = new Set(regs.filter((r) => ['confirmed', 'holding', 'waitlisted', 'offered'].includes(r.status)).map((r) => r.user_id));
    const options = m.people.filter((p) => !onList.has(p.id) && p.name && (p.is_admin || (p.memberships[g.category_id] || {}).status === 'approved'));
    if (!options.length) return toast(`Every approved ${g.category} member is already on the list`);
    const pick = await modal({ title: 'Add a player', text: `Approved ${esc(g.category)} members. Their spot is saved and they get an email to pay ${money(g.price_cents)} (same pay-by window as a waitlist offer).`,
      buttons: [...options.map((p) => ({ label: p.name, cls: 'secondary', value: p.id })), { label: 'Cancel', cls: 'secondary', value: null }] });
    if (!pick) return;
    try { await rpc('admin_add', { p_game: gameId, p_user: pick }); kick(); toast('Spot saved — they\'ve been told to pay', 5000); adminGame(shell, gameId); } catch (e) { toast(e.message, 5000); }
  };
  const eg = document.getElementById('eg');
  if (eg) eg.onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await rpc('admin_update_game', { p_game: gameId, p_location: f.loc.value, p_max_players: f.max.value ? Number(f.max.value) : null, p_kickoff_time: f.ko.value || null }); kick(); toast('Game updated'); S.home = null; adminGame(shell, gameId); }
    catch (err) { toast(err.message, 5000); }
  };
  const cg = document.getElementById('cancel-game');
  if (cg) cg.onclick = async () => {
    const reason = await modal({ title: 'Cancel this game?', text: 'Everyone is refunded automatically and gets a notification. This can\'t be undone.',
      buttons: [{ label: 'Cancel game (bad weather)', cls: 'danger', value: 'bad weather' }, { label: 'Cancel game (other reason)', cls: 'danger', value: ' ' }, { label: 'Keep the game', cls: 'secondary', value: null }] });
    if (!reason) return;
    try { const r = await rpc('admin_cancel_game', { p_game: gameId, p_reason: reason.trim() }); kick(); toast(`Cancelled. ${r.players} player(s) notified.`); S.home = null; adminGame(shell, gameId); } catch (e) { toast(e.message); }
  };
  const dg = document.getElementById('delete-game');
  if (dg) dg.onclick = async () => {
    const ok = await modal({ title: 'Remove this game?', text: 'It disappears from the schedule. Nobody has signed up yet.',
      buttons: [{ label: 'Remove game', cls: 'danger', value: true }, { label: 'Keep it', cls: 'secondary', value: false }] });
    if (!ok) return;
    try { await rpc('admin_delete_game', { p_game: gameId }); toast('Game removed'); location.hash = '#/admin/games'; } catch (e) { toast(e.message, 6000); }
  };
}

const inviteText = (i) => `${i.name ? i.name.split(' ')[0] + ', you' : 'You'}'re invited to play with Midwest FC ⚽ Join with your personal link: ${location.origin}/#/join/${i.token}\n\nIt only works for you, once, until ${dayOf(i.expires_at)}.`;

// "Sam Rivera (312) 555-0142" → name and number, in either order.
function readInvite(line) {
  line = line.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u00a0\u2000-\u200f\u202a-\u202f\u2060-\u206f\ufeff]/g, ' ').trim();
  const m = /\+?\(?\d[\d\s().-]{6,}\d/.exec(line);
  if (!m) return { name: null, phone: line };
  const name = (line.slice(0, m.index) + ' ' + line.slice(m.index + m[0].length)).replace(/[,;:\t]+/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '').replace(/\s+/g, ' ');
  return { name: name || null, phone: m[0] };
}

async function adminMembers(shell) {
  const d = await rpc('admin_members');
  const cats = d.categories;
  const catName = Object.fromEntries(cats.map((c) => [c.id, c.name]));
  const catBadge = Object.fromEntries(cats.map((c) => [c.id, c.badge]));
  const requests = [];   // one per person, with every group they are waiting for
  d.people.forEach((p) => {
    const waiting = cats.map((c) => c.id).filter((cid) => (p.memberships[cid] || {}).status === 'pending');
    if (waiting.length) requests.push({ p, cids: waiting, at: p.memberships[waiting[0]].requested_at });
  });
  requests.sort((a, b) => new Date(a.at) - new Date(b.at));
  const approvedBadges = (p) => badgeHtml(cats.filter((c) => (p.memberships[c.id] || {}).status === 'approved').map((c) => c.badge));
  app.innerHTML = shell(`
    <section class="card"><h2>Requests (${requests.length})</h2>
      ${requests.length ? requests.map((r) => `<div class="row-item">
        <div class="who"><b>${esc(r.p.name || '(no name yet)')}</b>
          ${r.p.phone ? `<a class="phone" href="tel:${esc(r.p.phone)}">${esc(showPhone(r.p.phone))}</a>` : ''}
          <span class="wrap">${!r.p.invited ? 'Joined before invitations' : r.p.invited.phone === r.p.phone
            ? `<span class="tag">✓ Typed the invited number</span>${r.p.invited.name ? ` as <b>${esc(r.p.invited.name)}</b>` : ''}`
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
      <textarea id="nums" rows="3" required aria-label="Mobile numbers, one per line" placeholder="Sam Rivera (312) 555-0142&#10;312-555-0143"></textarea>
      <div class="inline-checks">${cats.map((c, i) => `<label class="check"><input type="checkbox" name="cat" value="${esc(c.id)}" ${i === 0 ? 'checked' : ''}> ${esc(c.name)}</label>`).join('')}</div>
      <button class="btn dark" type="submit">Make the links</button>
      <div class="err" role="alert"></div>
    </form>
    ${d.invites.length ? `<section class="card" id="invites"><h2>Invited, not joined yet (${d.invites.length})</h2>
      ${d.invites.map((i) => `<div class="invite"><div class="row-item"><div class="who"><b>${esc(i.name || showPhone(i.phone))}
          ${i.state !== 'ok' ? `<span class="tag bad">${i.state === 'expired' ? 'Expired' : 'Locked'}</span>` : i.sent_at ? '<span class="tag">Sent</span>' : '<span class="tag warn">Not sent</span>'}</b>
          <span>${i.name ? esc(showPhone(i.phone)) + ' · ' : ''}${i.categories.map((c) => esc(catName[c] || c)).join(', ')} · ${i.state === 'ok' ? `until ${esc(dayOf(i.expires_at))}` : 'link no longer works'}</span></div>
          <button class="mini bad" data-uninvite="${i.id}" aria-label="Cancel this invitation">✕</button></div>
        <div class="send-row">${i.state === 'ok' ? `<a class="mini" data-sent="${i.id}" target="_blank" rel="noopener" href="https://wa.me/${esc(i.phone.slice(1))}?text=${esc(encodeURIComponent(inviteText(i)))}">WhatsApp</a>
          <a class="mini" data-sent="${i.id}" href="sms:${esc(i.phone)}?&amp;body=${esc(encodeURIComponent(inviteText(i)))}">Text</a>
          <button class="mini" data-copy="${i.id}">Copy</button>` : `<button class="mini" data-renew="${i.id}">Make a new link</button>`}</div></div>`).join('')}
    </section>` : ''}
    <section class="card"><h2>Everyone (${d.people.length})</h2>
      <div class="filters">${['all', ...cats.map((c) => c.id)].map((f) => `<button class="chip ${f === 'all' ? 'on' : ''}" data-filter="${f}">${f === 'all' ? 'All' : esc(catName[f])}</button>`).join('')}</div>
      <input type="text" id="q" placeholder="Search name, number or email" style="margin:8px 0">
      <div id="pl">${d.people.map((p) => `<div class="person" data-q="${esc(`${p.name || ''} ${(p.invited || {}).name || ''} ${p.email} ${p.phone || ''} ${showPhone(p.phone)}`.toLowerCase())}"
          data-cats="${cats.filter((c) => (p.memberships[c.id] || {}).status === 'approved').map((c) => c.id).join(' ')}">
        <div class="row-item"><div class="who"><b>${esc(p.name || '(no name yet)')} ${approvedBadges(p)}${p.is_admin ? ' <span class="tag">Organizer</span>' : ''}${p.blocked ? ' <span class="tag bad">Blocked</span>' : ''}</b>
          <span>${p.phone ? esc(showPhone(p.phone)) + ' · ' : ''}${esc(p.email)} · ${p.games_played} game(s)</span>
          ${p.invited && p.invited.name && p.invited.name !== p.name ? `<span>Invited as <b class="inline">${esc(p.invited.name)}</b></span>` : ''}</div>
          <button class="mini" data-more="${p.id}">Manage</button></div>
      </div>`).join('')}</div>
    </section>`);

  app.querySelectorAll('[data-mem]').forEach((el) => {
    el.onclick = async () => {
      el.disabled = true;
      try { for (const c of el.dataset.cats.split(' ')) await rpc('admin_set_membership', { p_user: el.dataset.mem, p_category: c, p_status: el.dataset.st }); kick();
        toast(el.dataset.st === 'approved' ? 'Approved ✓ — they\'ve been emailed' : 'Declined'); S.home = await rpc('get_home'); adminMembers(shell); } catch (e) { el.disabled = false; toast(e.message); }
    };
  });
  const byId = (id) => d.invites.find((i) => String(i.id) === id);
  const inviteForm = document.getElementById('invite');
  inviteForm.onsubmit = async (e) => {
    e.preventDefault();
    const err = inviteForm.querySelector('.err'), box = inviteForm.nums, b = inviteForm.querySelector('button');
    const groups = [...inviteForm.querySelectorAll('input[name=cat]:checked')].map((x) => x.value);
    if (!groups.length) { err.textContent = 'Choose at least one game group.'; return; }
    b.disabled = true; err.textContent = '';
    const problems = [], left = [];
    let made = 0;
    for (const line of box.value.split('\n').map((l) => l.trim()).filter(Boolean)) {
      const { name, phone } = readInvite(line);
      try { await rpc('admin_invite', { p_phone: phone, p_name: name, p_categories: groups }); made++; }
      catch (x) { problems.push(`${line}: ${x.message}`); left.push(line); }
    }
    if (made) { toast(`${made} link${made === 1 ? '' : 's'} ready to send`); await adminMembers(shell); }
    const f = document.getElementById('invite');
    if (!f) return;
    f.nums.value = left.join('\n'); f.querySelector('button').disabled = false; f.querySelector('.err').textContent = problems.join(' · ');
    if (made) document.getElementById('invites')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const sent = (id) => rpc('admin_invite_sent', { p_invite: Number(id) }).then(() => { const t = app.querySelector(`[data-uninvite="${id}"]`)?.closest('.row-item').querySelector('.tag'); if (t) { t.className = 'tag'; t.textContent = 'Sent'; } }).catch(() => {});
  app.querySelectorAll('[data-sent]').forEach((el) => { el.addEventListener('click', () => sent(el.dataset.sent)); });
  app.querySelectorAll('[data-copy]').forEach((el) => { el.onclick = async () => {
    try { await navigator.clipboard.writeText(inviteText(byId(el.dataset.copy))); toast('Copied. Paste it in a message to this person only.'); sent(el.dataset.copy); }
    catch { toast('Couldn\'t copy. Use WhatsApp or Text instead.'); }
  }; });
  app.querySelectorAll('[data-renew]').forEach((el) => { el.onclick = async () => {
    const i = byId(el.dataset.renew);
    try { await rpc('admin_invite', { p_phone: i.phone, p_name: i.name, p_categories: i.categories }); toast('New link ready to send'); adminMembers(shell); } catch (e) { toast(e.message, 5000); }
  }; });
  app.querySelectorAll('[data-uninvite]').forEach((el) => { el.onclick = async () => {
    const i = byId(el.dataset.uninvite);
    if (!await modal({ title: 'Cancel this invitation?', text: `The link for ${esc(i.name || showPhone(i.phone))} will stop working.`,
      buttons: [{ label: 'Cancel invitation', cls: 'danger', value: true }, { label: 'Keep it', cls: 'secondary', value: false }] })) return;
    try { await rpc('admin_invite_cancel', { p_invite: i.id }); toast('Invitation cancelled'); adminMembers(shell); } catch (e) { toast(e.message, 5000); }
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
      if (!isMe) buttons.push({ label: p.is_admin ? 'Remove as organizer' : 'Make organizer', cls: 'secondary', value: ['org', !p.is_admin] });
      if (!isMe && !p.is_admin) buttons.push({ label: p.blocked ? 'Unblock' : 'Block', cls: p.blocked ? 'secondary' : 'danger', value: ['block', !p.blocked] });
      buttons.push({ label: 'Change mobile number', cls: 'secondary', value: ['phone'] });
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
        } else if (choice[0] === 'org') await rpc('admin_set_organizer', { p_user: p.id, p_on: choice[1] });
        else if (choice[0] === 'block') await rpc('admin_block', { p_user: p.id, p_blocked: choice[1] });
        else await rpc('admin_set_membership', { p_user: p.id, p_category: choice[1], p_status: choice[0] });
        kick(); toast('Updated'); S.home = await rpc('get_home'); adminMembers(shell);
      } catch (e) { toast(e.message, 5000); }
    };
  });
}

async function adminMessage(shell) {
  const d = await rpc('admin_schedule');
  const games = d.games.filter((g) => !['done', 'cancelled'].includes(g.phase));
  if (!games.length) { app.innerHTML = shell('<section class="card"><h2>Message players</h2><p class="muted">There are no upcoming games to message about.</p></section>'); return; }
  app.innerHTML = shell(`<form class="card" id="m"><h2>Message players</h2>
    <p class="muted small">Goes to everyone signed up for the chosen game (playing and waitlist), by email and notification.</p>
    <label>Game</label><select name="g">${games.map((g) => `<option value="${g.id}">${esc(g.category)} · ${esc(dayOf(g.kickoff_at))} (${g.spots_taken + g.waitlist_count} signed up)</option>`).join('')}</select>
    <label>Title</label><input name="t" type="text" placeholder="e.g. Bring a dark shirt">
    <label>Message</label><textarea name="b" required placeholder="Write your message"></textarea>
    <button class="btn" style="margin-top:14px">Send</button></form>`);
  document.getElementById('m').onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await rpc('admin_message', { p_game: Number(e.target.g.value), p_title: e.target.t.value, p_body: e.target.b.value }); kick(); toast(`Sent to ${r.sent_to} player(s)`); e.target.reset(); } catch (err) { toast(err.message); }
  };
}

async function adminSettings(shell) {
  const d = await rpc('admin_settings');
  const s = d.settings;
  const t = (v) => String(v).slice(0, 5);
  const daySel = (name, v) => `<select name="${name}">${DAYS.map((x, i) => `<option value="${i}" ${i === v ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
  app.innerHTML = shell(`
    ${d.categories.map((c) => `<form class="card cat-form" data-cat="${esc(c.id)}"><h2>${esc(c.name)} ${badgeHtml([c.badge])}</h2>
      <p class="muted small">Used for new games you add. Games already on the schedule keep their own details (change those under Games).</p>
      <label>Name</label><input name="name" type="text" value="${esc(c.name)}">
      <div class="grid2">
        <div><label>Price ($)</label><input name="price" type="number" step="0.01" min="0.50" value="${(c.price_cents / 100).toFixed(2)}"></div>
        <div><label>Max players</label><input name="max_players" type="number" min="2" max="100" value="${c.max_players}"></div>
      </div>
      <label>Location</label><input name="location" type="text" value="${esc(c.location)}">
      <div class="grid2">
        <div><label>Kickoff</label><input name="kickoff_time" type="time" value="${t(c.kickoff_time)}"></div>
        <div><label>Length (minutes)</label><input name="duration_minutes" type="number" value="${c.duration_minutes}"></div>
        <div><label>Sign-ups open day</label>${daySel('opens_dow', c.opens_dow)}</div>
        <div><label>Open time</label><input name="opens_time" type="time" value="${t(c.opens_time)}"></div>
        <div><label>Drop deadline day</label>${daySel('drop_deadline_dow', c.drop_deadline_dow)}</div>
        <div><label>Deadline time</label><input name="drop_deadline_time" type="time" value="${t(c.drop_deadline_time)}"></div>
        <div><label>Close sign-ups (min before)</label><input name="close_minutes_before" type="number" value="${c.close_minutes_before}"></div>
        <div></div>
        <div><label>MOTM voting closes</label>${daySel('motm_close_dow', c.motm_close_dow)}</div>
        <div><label>at</label><input name="motm_close_time" type="time" value="${t(c.motm_close_time)}"></div>
      </div>
      <label class="check" style="margin-top:12px"><input type="checkbox" name="motm_enabled" value="true" ${c.motm_enabled ? 'checked' : ''}> Man of the Match voting after each game</label>
      <button class="btn secondary" style="margin-top:16px">Save ${esc(c.name)}</button></form>`).join('')}
    <form class="card" id="club"><h2>Club-wide</h2>
      <label>Club name</label><input name="club_name" type="text" value="${esc(s.club_name)}">
      <div class="grid2">
        <div><label>Checkout hold (min)</label><input name="hold_minutes" type="number" value="${s.hold_minutes}"></div>
        <div><label>Waitlist offer (min)</label><input name="offer_minutes" type="number" value="${s.offer_minutes}"></div>
        <div><label>Offer on game day (min)</label><input name="late_offer_minutes" type="number" value="${s.late_offer_minutes}"></div>
        <div></div>
        <div><label>Pause offers from</label><input name="quiet_start" type="time" value="${t(s.quiet_start)}"></div>
        <div><label>Pause offers until</label><input name="quiet_end" type="time" value="${t(s.quiet_end)}"></div>
      </div>
      <button class="btn secondary" style="margin-top:16px">Save club settings</button></form>`);
  app.querySelectorAll('.cat-form').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(form));
      const p = { ...f, price_cents: Math.round(Number(f.price) * 100), motm_enabled: !!f.motm_enabled };
      delete p.price;
      try { await rpc('admin_update_category', { p_category: form.dataset.cat, p }); toast('Saved'); } catch (err) { toast(err.message, 5000); }
    };
  });
  document.getElementById('club').onsubmit = async (e) => {
    e.preventDefault();
    try { await rpc('admin_update_settings', { p: Object.fromEntries(new FormData(e.target)) }); toast('Saved'); } catch (err) { toast(err.message, 5000); }
  };
}

async function adminHistory(shell) {
  const [games, pays] = await Promise.all([rpc('admin_games'), rpc('admin_payments')]);
  app.innerHTML = shell(`<section class="card"><h2>Past games</h2>
    ${games.length ? `<table class="simple"><tr><th>Game</th><th>Players</th><th>Collected</th></tr>
    ${games.map((g) => `<tr><td>${esc(dayOf(g.kickoff_at))}<br><span class="muted small">${esc(g.category)}</span>${g.cancelled ? ' <span class="tag grey">Cancelled</span>' : ''}</td><td>${g.players}</td><td>${money(g.collected_cents)}</td></tr>`).join('')}</table>`
      : '<p class="muted">No past games yet.</p>'}</section>
    <section class="card"><h2>Payments</h2><p class="muted small">${pays.length} payment record(s).</p>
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
// Signing in from the link in the email: the sign-in details arrive in the address bar.
if (location.hash.includes('access_token=')) {
  const p = new URLSearchParams(location.hash.slice(1));
  setSession({ access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: Number(p.get('expires_in') || 3600) });
  history.replaceState(null, '', '/');
} else if (location.hash.includes('error_description=')) {
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', '/');
  setTimeout(() => toast(p.get('error_description') || 'That sign-in link didn\'t work. Please request a new one.', 6000), 300);
}
route();
