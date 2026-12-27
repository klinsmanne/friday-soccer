// Sends email through Gmail (SMTP over TLS, port 465). No libraries needed.

const enc = new TextEncoder();

export function b64utf8(s) {
  const bytes = enc.encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function wrap76(s) {
  return s.replace(/(.{76})/g, '$1\r\n');
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The same message as the plain text, with one button. Everything people typed is escaped, and nothing is loaded from the web.
export function emailHtml({ name, title, body, button, url }) {
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light"></head>
<body style="margin:0;background:#eef2ec;${font};color:#0f1a13">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:16px">
<tr><td style="background:#0d5c32;color:#c8f03c;border-radius:16px 16px 0 0;padding:14px 24px;font-weight:800;letter-spacing:1px">MIDWEST FC</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 12px;font-size:22px;line-height:1.25">${esc(title)}</h1>
<p style="margin:0 0 20px;font-size:16px;line-height:1.5">Hi ${esc(name || 'there')},<br><br>${esc(body).replace(/\r?\n/g, '<br>')}</p>
<a href="${esc(url)}" style="display:block;background:#c8f03c;color:#18230a;text-decoration:none;text-align:center;font-weight:700;font-size:17px;padding:15px;border-radius:12px">${esc(button)}</a>
</td></tr></table></td></tr></table></body></html>`;
}

export function buildMessage({ from, fromName, to, subject, text, html, date = new Date() }) {
  const id = `${crypto.randomUUID()}@midwestfc`;
  const part = (type, content) => [`Content-Type: ${type}; charset=UTF-8`, 'Content-Transfer-Encoding: base64', '', wrap76(b64utf8(content))];
  const edge = `=_${id.slice(0, 36)}`;
  return [
    `From: =?UTF-8?B?${b64utf8(fromName)}?= <${from}>`,
    `To: <${to}>`,
    `Subject: =?UTF-8?B?${b64utf8(subject)}?=`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id}>`,
    'MIME-Version: 1.0',
    ...(html ? [`Content-Type: multipart/alternative; boundary="${edge}"`, '',
      `--${edge}`, ...part('text/plain', text), `--${edge}`, ...part('text/html', html), `--${edge}--`] : part('text/plain', text)),
  ].join('\r\n');
}

// Reads complete SMTP replies (handles multi-line "250-..." responses).
export function makeReplyReader(read) {
  const dec = new TextDecoder();
  let buf = '';
  return async function next() {
    for (;;) {
      const lines = buf.split('\r\n');
      for (let i = 0; i < lines.length - 1; i++) {
        if (/^\d{3}( |$)/.test(lines[i])) {
          const text = lines.slice(0, i + 1).join('\n');
          buf = lines.slice(i + 1).join('\r\n');
          return { code: Number(lines[i].slice(0, 3)), text };
        }
      }
      const { value, done } = await read();
      if (done) throw new Error('Email server closed the connection');
      buf += dec.decode(value, { stream: true });
    }
  };
}

// Sends several messages over one connection. Returns [{ok, error}] in the same order.
// `connectFn` is cloudflare:sockets' connect (passed in so this file can be tested elsewhere).
export async function sendEmails(env, connectFn, messages, waitMs = 8000) {
  const results = messages.map(() => ({ ok: false, error: 'not sent' }));
  if (!messages.length) return results;
  if (!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD) {
    return messages.map(() => ({ ok: false, error: 'Email is not set up yet', notConfigured: true }));
  }
  const user = env.GMAIL_USER;
  const pass = String(env.GMAIL_APP_PASSWORD).replace(/\s+/g, '');
  const socket = connectFn({ hostname: 'smtp.gmail.com', port: 465 }, { secureTransport: 'on' });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  // Gmail normally answers within a second. If it goes quiet, stop, so the results so far are saved and nobody is emailed twice.
  const inTime = async (work) => {
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('Email server stopped answering')), waitMs); });
    try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
  };
  const reply = makeReplyReader(() => reader.read());
  const next = () => inTime(reply());
  const write = (text) => inTime(writer.write(enc.encode(text)));
  const send = (line) => write(line + '\r\n');
  const expect = async (codes, step) => {
    const r = await next();
    if (!codes.includes(r.code)) throw new Error(`${step}: ${r.text}`);
    return r;
  };
  try {
    await expect([220], 'greeting');
    await send('EHLO midwestfc'); await expect([250], 'EHLO');
    await send('AUTH LOGIN'); await expect([334], 'AUTH');
    await send(b64utf8(user)); await expect([334], 'AUTH user');
    await send(b64utf8(pass)); await expect([235], 'Gmail login (check the app password)');
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (!/^[^\s<>]+@[^\s<>]+$/.test(m.to || '')) { results[i] = { ok: false, error: 'invalid address' }; continue; }
      await send(`MAIL FROM:<${user}>`); await expect([250], 'MAIL FROM');
      await send(`RCPT TO:<${m.to}>`);
      const rcpt = await next();
      if (![250, 251].includes(rcpt.code)) {
        results[i] = { ok: false, error: `recipient refused: ${rcpt.text}` };
        await send('RSET'); await expect([250], 'RSET');
        continue;
      }
      await send('DATA'); await expect([354], 'DATA');
      await write(buildMessage({ from: user, fromName: 'Midwest FC', ...m }) + '\r\n.\r\n');
      const done = await next();
      if (done.code === 421) throw new Error(`send: ${done.text}`);      // Gmail is ending the connection
      // A refusal is about this one message, so the others still go out.
      results[i] = done.code === 250 ? { ok: true } : { ok: false, error: `message refused: ${done.text}` };
    }
    await send('QUIT');
  } catch (e) {
    for (const r of results) if (!r.ok && r.error === 'not sent') r.error = String(e.message || e);
  } finally {
    try { await inTime(socket.close()); } catch {}
  }
  return results;
}
