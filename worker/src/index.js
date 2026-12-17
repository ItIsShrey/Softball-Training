// Checks a "Log in with Telegram" result and swaps it for a Firebase custom token.
// The bot token never leaves this Worker, so nobody can forge a Telegram login.
// Telegram's check: https://core.telegram.org/widgets/login#checking-authorization

// A Telegram login result is accepted for an hour after Telegram signs it, so a copied one can't be reused for long.
const MAX_AGE_SECONDS = 60 * 60;
const enc = new TextEncoder();

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    // Cloudflare's rate limiter (wrangler.toml), per visitor IP. Skipped if the binding isn't set up.
    if (request.method === 'POST' && env.LIMITER && url.pathname !== '/telegram') {
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await env.LIMITER.limit({ key: `${url.pathname}:${ip}` });
      if (!success) return json({ error: 'too_many_requests' }, 429, cors);
    }
    // Button taps on the bot's posts. Telegram sends them here with our secret header (set up in setWebhook).
    if (request.method === 'POST' && url.pathname === '/telegram') {
      return telegramUpdate(request, env).catch(e => { console.log('telegram update error', String(e && e.message || e)); return new Response('ok'); });
    }
    if (request.method === 'POST' && url.pathname === '/login/start') {
      return loginStart(request, env, cors).catch(e => { console.log('login start error', String(e && e.message || e)); return json({ error: 'failed' }, 500, cors); });
    }
    if (request.method === 'POST' && url.pathname === '/login/check') {
      return loginCheck(request, env, cors).catch(e => { console.log('login check error', String(e && e.message || e)); return json({ error: 'failed' }, 500, cors); });
    }
    if (request.method === 'POST' && url.pathname === '/notify') {
      return notifyExcos(request, env, cors).catch(e => { console.log('notify error', String(e && e.message || e)); return new Response(null, { status: 204, headers: cors }); });
    }
    if (request.method === 'POST' && url.pathname === '/link-request') {
      return linkRequestAlert(request, env, cors).catch(e => { console.log('link request error', String(e && e.message || e)); return new Response(null, { status: 204, headers: cors }); });
    }
    if (request.method === 'POST' && url.pathname === '/announce-event') {
      return announceEvent(request, env, cors).catch(e => { console.log('announce event error', String(e && e.message || e)); return json({ error: 'failed' }, 500, cors); });
    }
    if (request.method === 'POST' && url.pathname === '/announce') {
      return announceTraining(request, env, cors).catch(e => { console.log('announce error', String(e && e.message || e)); return json({ error: 'failed' }, 500, cors); });
    }
    if (request.method !== 'POST' || url.pathname !== '/auth/telegram') {
      return json({ error: 'not_found' }, 404, cors);
    }
    let data;
    try { data = await request.json(); } catch { return json({ error: 'bad_request' }, 400, cors); }

    if (!(await telegramLoginIsValid(data, env.BOT_TOKEN))) {
      return json({ error: 'invalid_login' }, 401, cors);
    }
    if (!(await inClubGroup(env, data.id))) {
      return json({ error: 'not_in_group' }, 403, cors);
    }
    const uid = 'tg:' + data.id;
    const token = await firebaseCustomToken(env, uid, {
      tg: String(data.id),
      tgUsername: data.username || '',
    });
    return json({ token, uid, name: [data.first_name, data.last_name].filter(Boolean).join(' ') }, 200, cors);
  },
};

// A member changed their reply close to a training. Anyone can call this, so it trusts nothing in the
// request: it reads the reply from Firestore and only posts a real change saved in the last few minutes,
// within 6 hours of a published training, and only once per change.
const STATUS = { yes: 'Coming', late: 'Coming late', early: 'Leaving early', no: "Can't make it" };
function excoAlertText(name, date, status, prev, time, reason) {
  const day = new Date(`${date}T12:00:00+08:00`).toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' });
  return [
    `${name}: ${STATUS[status] || status} on ${day}` + (prev && prev !== status ? ` (was ${(STATUS[prev] || prev).toLowerCase()})` : ''),
    time ? `${status === 'late' ? 'Arriving' : 'Leaving'} at ${time}.` : '',
    reason ? `Reason: ${reason}` : '',
  ].filter(Boolean).join('\n');
}
async function notifyExcos(request, env, cors) {
  const done = why => { if (why) console.log('notify skipped:', why); return new Response(null, { status: 204, headers: cors }); };
  if (!env.EXCO_CHAT_ID || !env.FIREBASE_PROJECT_ID) return done('EXCO_CHAT_ID or FIREBASE_PROJECT_ID not set');
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_request' }, 400, cors); }
  const { idToken, date, memberId } = body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || !/^[A-Za-z0-9_-]{1,64}$/.test(String(memberId))) {
    return json({ error: 'bad_request' }, 400, cors);
  }
  // Only the member who changed the reply can ask for the alert.
  const uid = await verifyIdToken(env, String(idToken || ''));
  if (!uid) return done('not signed in');
  const token = await googleAccessToken(env);
  const [reply, note, session, person] = await Promise.all([
    firestoreGet(env, token, `rsvps/${date}_${memberId}`),
    firestoreGet(env, token, `rsvpNotes/${date}_${memberId}`, true),
    firestoreGet(env, token, `sessions/${date}`),
    firestoreGet(env, token, `roster/${memberId}`),
  ]);
  if (reply && val(reply, 'uid') !== uid) return done('not this member\'s reply');
  if (!reply || !session || !person || val(session, 'published') !== true) return done(`missing data: reply=${!!reply} session=${!!session} person=${!!person} published=${session && val(session, 'published')}`);
  const now = Date.now();
  const changedAt = Date.parse(reply.updateTime);
  const startsAt = Date.parse(`${date}T${val(session, 'start') || '15:30'}:00+08:00`);
  if (!(now - changedAt < 5 * 60 * 1000)) return done('reply not changed in the last 5 minutes');
  if (!(startsAt - changedAt < 6 * 3600 * 1000 && changedAt < startsAt + 3 * 3600 * 1000)) return done('not within 6 hours of the training');
  const status = val(reply, 'status') || (val(reply, 'going') ? 'yes' : 'no');
  const prev = val(reply, 'prev') || '';
  if (status === 'yes' && !prev) return done('first yes, nothing to report');

  // Once per saved change, even if the page calls twice or someone calls again. Creating this marker fails
  // if it already exists, so only the first call for a given save gets past here.
  const marker = `${date}_${memberId}_${reply.updateTime.replace(/\D/g, '')}`;
  const claim = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/notified?documentId=${marker}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { at: { timestampValue: new Date(now).toISOString() } } }),
  });
  if (claim.status === 409) return done('already sent');
  if (!claim.ok) return done(`could not mark as sent: ${claim.status}`);

  // The time and reason are kept apart from the reply so other members can't read them.
  const time = val(note, 'time');
  const reason = val(note, 'reason');
  const text = excoAlertText(val(person, 'name'), date, status, prev, time, reason);
  const sent = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.EXCO_CHAT_ID, text, disable_web_page_preview: true }),
  });
  console.log('notify telegram', sent.status, sent.ok ? '' : await sent.text());
  return done();
}

// An exco asks the bot to post a published training to the club group, with a button to reply in the app.
const VENUES = { MPSH: 'MPSH (hall)', Kallang: 'Kallang field', Jurong: 'Jurong field' };
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const clock = t => { const [h, m] = String(t || '').split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`; };
// The training post: date, time and place, with reply buttons. `counts` adds the live tally when a reply comes in.
function trainingPost(env, date, session, counts) {
  const day = new Date(`${date}T12:00:00+08:00`).toLocaleDateString('en-SG', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Singapore' });
  const venue = VENUES[val(session, 'venue')] || val(session, 'venue') || '';
  const text = [
    '🥎 <b>TRAINING TIME!</b> 🥎',
    '',
    `📅 <b>${esc(day)}</b>`,
    `⏰ ${clock(val(session, 'start') || '15:30')} – ${clock(val(session, 'end') || '18:00')}`,
    venue ? `📍 ${esc(venue)}` : '',
    '',
    counts ? `✅ <b>${counts.yes}</b> coming · ❌ <b>${counts.no}</b> can't` : '👇 Let us know if you\'re coming!',
  ].filter((l, i, a) => l || a[i - 1]).join('\n');
  return { text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: [
    [{ text: '✅ I\'m coming', callback_data: `r|${date}|yes` }, { text: '❌ Can\'t make it', callback_data: `r|${date}|no` }],
    [{ text: '⏰ Late, leaving early or a reason', callback_data: `r|${date}|part` }],
  ] } };
}
async function announceTraining(request, env, cors) {
  const chat = env.ANNOUNCE_CHAT_ID || env.GROUP_CHAT_ID;
  if (!chat || !env.FIREBASE_PROJECT_ID) return json({ error: 'no_chat' }, 409, cors);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_request' }, 400, cors); }
  const { idToken, date } = body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return json({ error: 'bad_request' }, 400, cors);
  const uid = await verifyIdToken(env, String(idToken || ''));
  if (!uid) return json({ error: 'not_signed_in' }, 401, cors);
  const token = await googleAccessToken(env);
  const always = String(env.ALWAYS_ALLOW || '').split(',').map(s => 'tg:' + s.trim());
  if (!always.includes(uid) && !(await firestoreGet(env, token, `admins/${uid}`))) return json({ error: 'not_exco' }, 403, cors);
  const session = await firestoreGet(env, token, `sessions/${date}`);
  if (!session || val(session, 'published') !== true) return json({ error: 'not_published' }, 409, cors);

  await setWebhook(env, new URL(request.url).origin);
  const post = trainingPost(env, date, session);
  const res = await tg(env, 'sendMessage', { chat_id: chat, ...post });
  if (!res.ok) { console.log('announce telegram', res.status, await res.text()); return json({ error: 'telegram_failed' }, 502, cors); }
  const announcedAt = new Date().toISOString();
  await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/sessions/${date}?updateMask.fieldPaths=announcedAt`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { announcedAt: { stringValue: announcedAt } } }),
  });
  return json({ ok: true, announcedAt }, 200, cors);
}

// Tells the excos' chat that someone logged in and asked to be linked to a name, so they don't wait unseen.
// Only the login that made the request can trigger it, once per request, and only just after it was made.
async function linkRequestAlert(request, env, cors) {
  const done = why => { if (why) console.log('link alert skipped:', why); return new Response(null, { status: 204, headers: cors }); };
  if (!env.EXCO_CHAT_ID || !env.FIREBASE_PROJECT_ID) return done('EXCO_CHAT_ID or FIREBASE_PROJECT_ID not set');
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_request' }, 400, cors); }
  const uid = await verifyIdToken(env, String((body && body.idToken) || ''));
  if (!uid) return done('not signed in');
  const token = await googleAccessToken(env);
  const req = await firestoreGet(env, token, `linkRequests/${uid}`, true);
  if (!req) return done('no request');
  if (!(Date.now() - Date.parse(req.updateTime) < 5 * 60 * 1000)) return done('request not made in the last 5 minutes');
  const memberId = String(val(req, 'memberId') || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(memberId)) return done('bad member id');
  const person = await firestoreGet(env, token, `roster/${memberId}`, true);
  if (!person) return done('name not on roster');

  const marker = `link_${uid.replace(/\D/g, '')}_${req.updateTime.replace(/\D/g, '')}`;
  const claim = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/notified?documentId=${marker}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { at: { timestampValue: new Date().toISOString() } } }),
  });
  if (claim.status === 409) return done('already sent');
  if (!claim.ok) return done(`could not mark as sent: ${claim.status}`);

  const who = String(val(req, 'tgName') || 'Someone').slice(0, 100);
  const user = String(val(req, 'tgUsername') || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
  const text = `🔗 ${who}${user ? ` (@${user})` : ''} logged in and says they're ${val(person, 'name')}. Check it's them and approve under Members.`;
  const sent = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: env.EXCO_CHAT_ID, text, disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: 'Open New logins', url: `${String(env.ALLOWED_ORIGIN || '').replace(/\/$/, '')}/coach.html#members` }]] } }),
  });
  console.log('link alert telegram', sent.status, sent.ok ? '' : await sent.text());
  return done();
}

// Posting a tournament, friendly or social to the group. Same checks as trainings: a signed-in exco, and the event is published.
const EVHEAD = { tournament: '🏆 <b>TOURNAMENT</b> 🏆', friendly: '🥎 <b>FRIENDLY GAME</b> 🥎', social: '🎉 <b>TEAM SOCIAL</b> 🎉' };
function eventPost(env, id, ev, counts) {
  const date = String(val(ev, 'date') || '');
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T12:00:00+08:00`).toLocaleDateString('en-SG', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Singapore' }) : '';
  const type = String(val(ev, 'type') || '');
  const title = String(val(ev, 'title') || '').slice(0, 80);
  const venue = String(val(ev, 'venue') || '').slice(0, 80);
  const cost = String(val(ev, 'cost') || '').slice(0, 40);
  const notes = String(val(ev, 'notes') || '').trim().slice(0, 600);
  const text = [
    EVHEAD[type] || '📣 <b>TEAM EVENT</b> 📣',
    '',
    title ? `<b>${esc(title)}</b>` : '',
    day ? `📅 <b>${esc(day)}</b>` : '',
    val(ev, 'start') ? `⏰ ${clock(val(ev, 'start'))} – ${clock(val(ev, 'end'))}` : '',
    venue ? `📍 ${esc(venue)}` : '',
    cost ? `💵 ${esc(cost)}` : '',
    notes ? `\n${esc(notes)}` : '',
    '',
    counts ? `✅ <b>${counts.yes}</b> going · ❌ <b>${counts.no}</b> can't` : '👇 Let us know if you\'re going!',
  ].filter((l, i, a) => l || a[i - 1]).join('\n');
  return { text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: [
    [{ text: '✅ I\'m going', callback_data: `e|${id}|1` }, { text: '❌ Can\'t make it', callback_data: `e|${id}|0` }],
    [{ text: 'Open the app', url: env.ALLOWED_ORIGIN }],
  ] } };
}
async function announceEvent(request, env, cors) {
  const chat = env.ANNOUNCE_CHAT_ID || env.GROUP_CHAT_ID;
  if (!chat || !env.FIREBASE_PROJECT_ID) return json({ error: 'no_chat' }, 409, cors);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_request' }, 400, cors); }
  const { idToken, id } = body || {};
  if (!/^[A-Za-z0-9]{1,40}$/.test(String(id))) return json({ error: 'bad_request' }, 400, cors);
  const uid = await verifyIdToken(env, String(idToken || ''));
  if (!uid) return json({ error: 'not_signed_in' }, 401, cors);
  const token = await googleAccessToken(env);
  const always = String(env.ALWAYS_ALLOW || '').split(',').map(s => 'tg:' + s.trim());
  if (!always.includes(uid) && !(await firestoreGet(env, token, `admins/${uid}`))) return json({ error: 'not_exco' }, 403, cors);
  const ev = await firestoreGet(env, token, `events/${id}`);
  if (!ev || val(ev, 'published') !== true) return json({ error: 'not_published' }, 409, cors);

  await setWebhook(env, new URL(request.url).origin);
  const res = await tg(env, 'sendMessage', { chat_id: chat, ...eventPost(env, id, ev) });
  if (!res.ok) { console.log('announce event telegram', res.status, await res.text()); return json({ error: 'telegram_failed' }, 502, cors); }
  const announcedAt = new Date().toISOString();
  await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/events/${id}?updateMask.fieldPaths=announcedAt`, {
    method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { announcedAt: { stringValue: announcedAt } } }),
  });
  return json({ ok: true, announcedAt }, 200, cors);
}

// ---------- Logging in through the Telegram app ----------
// Instead of Telegram's login window, the page asks for a one-off code (/login/start), opens the bot in the Telegram
// app with it, and the person taps Start and then "Log me in". The page keeps asking /login/check until that's done
// and then gets the same Firebase token as a normal Telegram login. The page also holds a key that never goes through
// Telegram, so someone who only sees the code (a screenshot of the link) can't use it.
const LOGIN_MINUTES = 10;
const randomId = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
async function loginStart(request, env, cors) {
  if (!env.FIREBASE_PROJECT_ID || !env.BOT_TOKEN) return json({ error: 'not_set_up' }, 409, cors);
  const code = randomId(18), key = randomId(24);
  const token = await googleAccessToken(env);
  const res = await fetch(`${fsUrl(env, 'loginCodes')}?documentId=${code}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { keyHash: { stringValue: await sha256(key) }, at: { stringValue: new Date().toISOString() } } }) });
  if (!res.ok) throw new Error(`login code ${res.status}`);
  // Makes sure Telegram sends the Start tap here (the same thing posting a training does).
  await setWebhook(env, new URL(request.url).origin);
  return json({ code, key, bot: await botUsername(env) }, 200, cors);
}
const loginFresh = doc => doc && Date.now() - Date.parse(val(doc, 'at')) < LOGIN_MINUTES * 60 * 1000;
async function loginCheck(request, env, cors) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_request' }, 400, cors); }
  const code = String((body && body.code) || ''), key = String((body && body.key) || '');
  if (!/^[A-Za-z0-9_-]{24}$/.test(code) || !key) return json({ error: 'bad_request' }, 400, cors);
  const token = await googleAccessToken(env);
  const doc = await firestoreGet(env, token, `loginCodes/${code}`, true);
  if (!doc || !timingSafeEqual(await sha256(key), String(val(doc, 'keyHash') || ''))) return json({ error: 'expired' }, 410, cors);
  if (!loginFresh(doc)) { await fsDelete(env, token, `loginCodes/${code}`); return json({ error: 'expired' }, 410, cors); }
  if (val(doc, 'confirmed') !== true) return json({ pending: true }, 200, cors);
  // One use only.
  await fsDelete(env, token, `loginCodes/${code}`);
  const tgId = String(val(doc, 'tgId') || ''), username = String(val(doc, 'username') || '');
  if (!/^\d+$/.test(tgId)) return json({ error: 'expired' }, 410, cors);
  const fbToken = await firebaseCustomToken(env, 'tg:' + tgId, { tg: tgId, tgUsername: username });
  return json({ token: fbToken, uid: 'tg:' + tgId, name: String(val(doc, 'name') || ''), username }, 200, cors);
}
// "/start login_<code>" in the private chat: ask them to confirm, so a link someone else sent can't log them in by surprise.
async function loginAsk(env, message, code) {
  const token = await googleAccessToken(env);
  const doc = await firestoreGet(env, token, `loginCodes/${code}`, true);
  if (!loginFresh(doc) || val(doc, 'confirmed') === true) return dm(env, message.from.id, 'That login link has expired. Go back to the site and tap "Log in with Telegram" again.');
  return dm(env, message.from.id, 'Log in to SMU Softball on the phone or computer where you just tapped "Log in with Telegram"?\n\nOnly tap the button if you started this yourself.',
    { reply_markup: { inline_keyboard: [[{ text: '✅ Log me in', callback_data: `l|${code}` }]] } });
}
async function loginConfirm(env, q, code, answer) {
  const token = await googleAccessToken(env);
  const doc = await firestoreGet(env, token, `loginCodes/${code}`, true);
  const edit = text => q.message ? tg(env, 'editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, text }).catch(() => {}) : null;
  if (!loginFresh(doc) || val(doc, 'confirmed') === true) { await answer('That login link has expired. Start again on the site.', true); return edit('That login link has expired.'); }
  if (!(await inClubGroup(env, q.from.id))) { await answer("This is for SMU Softball members. Log in with the Telegram account you use in the club group, or ask an exco to add you.", true); return; }
  const name = [q.from.first_name, q.from.last_name].filter(Boolean).join(' ').slice(0, 100);
  await fsSet(env, token, `loginCodes/${code}`, { keyHash: val(doc, 'keyHash'), at: val(doc, 'at'), confirmed: true, tgId: String(Number(q.from.id)), username: String(q.from.username || '').slice(0, 40), name });
  await answer("✅ You're logged in");
  await edit("✅ You're logged in. Go back to the site, it will carry on by itself.");
}

// ---------- Replying from the Telegram post ----------
// Members tap ✅ or ❌ under a training or event the bot posted. Telegram sends the tap here; we work out who it is from
// their Telegram account (the login they linked in the app), apply the same checks as the database rules, save the
// reply, and update the tally on the post. Anything that needs a time or a reason (coming late, leaving early, or a
// coming that turns into a can't) carries on in a private chat with the bot, so the reason never shows in the group.
const tg = (env, method, body) => fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
// A secret derived from the bot token, so Telegram's calls can be told apart from anyone else's without a new setting.
async function webhookSecret(env) {
  const key = await crypto.subtle.importKey('raw', enc.encode(env.BOT_TOKEN), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode('telegram-webhook'))).slice(0, 48);
}
// Points the bot's button taps at this Worker. Done each time something is posted, so there's no separate setup step.
async function setWebhook(env, origin) {
  try {
    const res = await tg(env, 'setWebhook', { url: `${origin}/telegram`, secret_token: await webhookSecret(env), allowed_updates: ['callback_query', 'message'], max_connections: 10 });
    if (!res.ok) console.log('setWebhook', res.status, await res.text());
  } catch (e) { console.log('setWebhook failed', String(e && e.message || e)); }
}
const fsUrl = (env, path) => `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`;
const fsValue = v => typeof v === 'boolean' ? { booleanValue: v } : { stringValue: String(v) };
async function fsSet(env, token, path, data) {
  const res = await fetch(fsUrl(env, path), { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])) }) });
  if (!res.ok) throw new Error(`save ${path.split('/')[0]} ${res.status} ${(await res.text()).slice(0, 200)}`);
}
async function fsDelete(env, token, path) {
  const res = await fetch(fsUrl(env, path), { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok && res.status !== 404) throw new Error(`delete ${path.split('/')[0]} ${res.status}`);
}
// How many said yes and no, for the tally on the post.
async function countReplies(env, token, collection, field, value) {
  const res = await fetch(`${fsUrl(env, '').replace(/\/$/, '')}:runQuery`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: collection }], where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } } } }) });
  if (!res.ok) return null;
  let yes = 0, no = 0;
  for (const row of await res.json()) if (row.document) (row.document.fields.going && row.document.fields.going.booleanValue ? yes++ : no++);
  return { yes, no };
}
async function telegramUpdate(request, env) {
  const ok = () => new Response('ok');
  if (!env.BOT_TOKEN || !timingSafeEqual(request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '', await webhookSecret(env))) return new Response('', { status: 403 });
  let update;
  try { update = await request.json(); } catch { return ok(); }
  const incoming = update && update.message;
  // "/chatid" in any chat the bot is in: the bot replies with that chat's ID, for GROUP_CHAT_ID and EXCO_CHAT_ID.
  const text = incoming && String(incoming.text || '');
  if (text && /^\/chatid(@\w+)?\b/i.test(text)) {
    const chat = incoming.chat;
    await tg(env, 'sendMessage', { chat_id: chat.id, text: `This chat's ID is ${chat.id}`, reply_to_message_id: incoming.message_id }).catch(() => {});
    return ok();
  }
  // "/start login_<code>": opened from "Log in with Telegram" on the site's login screen.
  const login = text && /^\/start\s+login_([A-Za-z0-9_-]{24})$/.exec(text);
  if (login && incoming.chat && incoming.chat.type === 'private' && incoming.from) {
    await loginAsk(env, incoming, login[1]).catch(e => console.log('login ask error', String(e && e.message || e)));
    return ok();
  }
  // A message in someone's private chat with the bot: the time or reason they were asked for.
  if (incoming && incoming.chat && incoming.chat.type === 'private' && incoming.from) {
    try { await privateMessage(env, incoming); } catch (e) {
      console.log('telegram dm error', String(e && e.message || e));
      await dm(env, incoming.from.id, "Couldn't save that. Try again, or reply in the app.").catch(() => {});
    }
    return ok();
  }
  const q = update && update.callback_query;
  if (!q || !q.id || !q.from) return ok();
  const answer = (text, alert = false, url) => tg(env, 'answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert, ...(url ? { url } : {}) });
  const lg = /^l\|([A-Za-z0-9_-]{24})$/.exec(String(q.data || ''));
  if (lg) {
    try { await loginConfirm(env, q, lg[1], answer); } catch (e) { console.log('login confirm error', String(e && e.message || e)); await answer("Couldn't log you in. Try again.", true); }
    return ok();
  }
  // r = a training post, e = an event post, p = the choices in the private chat (late, early, or can't).
  const m = /^([rep])\|([A-Za-z0-9_-]{1,40})\|(yes|no|part|late|early|1|0)$/.exec(String(q.data || ''));
  if (!m) { await answer(''); return ok(); }
  try {
    const token = await googleAccessToken(env);
    const me = await whoIs(env, token, q.from.id);
    if (!me) { await answer('Open the app once and pick your name. After that you can reply right here.', true); return ok(); }
    const msg = q.message && q.message.chat ? { chat_id: q.message.chat.id, message_id: q.message.message_id } : null;
    if (m[1] === 'e') await replyEvent(env, token, { id: m[2], going: m[3] === '1', memberId: me.memberId, uid: me.uid, answer, msg });
    else if (m[1] === 'p') await pickPart(env, token, { date: m[2], status: m[3], tgId: q.from.id, answer, msg });
    else await replyTraining(env, token, { date: m[2], status: m[3], tgId: q.from.id, ...me, answer, msg });
  } catch (e) {
    console.log('telegram reply error', String(e && e.message || e));
    await answer("Couldn't save that. Try again, or reply in the app.", true);
  }
  return ok();
}
// Who a Telegram account is in the club: the name they linked in the app, if it's still on the roster.
async function whoIs(env, token, tgId) {
  const uid = `tg:${Number(tgId)}`;
  const claim = await firestoreGet(env, token, `claims/${uid}`, true);
  const memberId = claim && String(val(claim, 'memberId') || '');
  const person = /^[A-Za-z0-9_-]{1,64}$/.test(memberId || '') ? await firestoreGet(env, token, `roster/${memberId}`, true) : null;
  return person ? { uid, memberId, person } : null;
}
// A posted training that still takes replies (same as the rules: until 3 hours after the start), or why not.
async function openTraining(env, token, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { why: '' };
  const session = await firestoreGet(env, token, `sessions/${date}`, true);
  if (!session || val(session, 'published') !== true) return { why: 'This training is no longer posted.' };
  const startsAt = Date.parse(`${date}T${val(session, 'start') || '15:30'}:00+08:00`);
  if (Date.now() > startsAt + 3 * 3600 * 1000) return { why: 'Replies are closed for this training.' };
  return { session, startsAt };
}
const dayName = date => new Date(`${date}T12:00:00+08:00`).toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' });
const dm = (env, chatId, text, extra = {}) => tg(env, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });
const ask = (env, chatId, text, placeholder) => dm(env, chatId, text, { reply_markup: { force_reply: true, input_field_placeholder: placeholder } });
let botName = '';
async function botUsername(env) {
  if (!botName) { const b = await (await tg(env, 'getMe', {})).json().catch(() => null); botName = (b && b.ok && b.result.username) || ''; }
  return botName;
}

async function replyTraining(env, token, { date, status, tgId, memberId, uid, person, answer, msg }) {
  if (!['yes', 'no', 'part'].includes(status)) return answer('');
  const t = await openTraining(env, token, date);
  if (!t.session) return answer(t.why, !!t.why);
  const id = `${date}_${memberId}`;
  const cur = await firestoreGet(env, token, `rsvps/${id}`, true);
  const curStatus = cur ? (val(cur, 'status') || (val(cur, 'going') ? 'yes' : 'no')) : '';
  if (status !== 'part' && curStatus === status) return answer(status === 'yes' ? "You're already down as coming." : "You're already down as can't make it.");
  // Late, leaving early, or a coming that turns into a can't: these need a reason for the excos (same as the rules),
  // so the bot asks for it in a private chat.
  if (status === 'part' || (status === 'no' && val(cur, 'going') === true)) {
    const step = status === 'part' ? 'pick' : 'reason';
    const sent = await startChat(env, token, { tgId, date, status: status === 'part' ? '' : 'no', step, msg });
    if (sent) return answer('I\'ve messaged you privately 👋 Reply to the bot there.');
    // The bot can't message someone who never opened a chat with it. This opens the chat and carries on there.
    const bot = await botUsername(env);
    return bot ? answer('', false, `https://t.me/${bot}?start=${status === 'part' ? 'p' : 'n'}_${date}`)
      : answer('Open a chat with the bot and press Start, then tap the button again.', true);
  }
  await saveTraining(env, token, { date, status, memberId, uid, person, cur, ...t, msg });
  // A question the bot asked about this training and they never answered is dropped, so a later message in the
  // private chat can't turn this reply back into a late or a can't.
  const chat = await firestoreGet(env, token, `tgChats/${Number(tgId)}`, true);
  if (chat && val(chat, 'date') === date) await fsDelete(env, token, `tgChats/${Number(tgId)}`);
  await answer(status === 'yes' ? "✅ You're down as coming. See you there!" : "❌ Got it, you can't make it.");
}
// Opens the private chat for a training: asks late / early / can't, or straight away for the reason.
async function startChat(env, token, { tgId, date, status, step, msg }) {
  const day = dayName(date);
  const res = step === 'pick'
    ? await dm(env, tgId, `Training on ${day}. Which one?`, { reply_markup: { inline_keyboard: [
      [{ text: '⏰ Coming late', callback_data: `p|${date}|late` }, { text: '🏃 Leaving early', callback_data: `p|${date}|early` }],
      [{ text: '❌ Can\'t make it after all', callback_data: `p|${date}|no` }],
    ] } })
    : await ask(env, tgId, `You were down as coming on ${day}. What's the reason you can't make it now? Only the excos see it.`, 'e.g. fell sick');
  if (!res.ok) return false;
  await fsSet(env, token, `tgChats/${Number(tgId)}`, { date, status, step, at: new Date().toISOString(), ...(msg ? { post: `${msg.chat_id}|${msg.message_id}` } : {}) });
  return true;
}
// The late / early / can't choice in the private chat.
async function pickPart(env, token, { date, status, tgId, answer }) {
  if (!['late', 'early', 'no'].includes(status)) return answer('');
  const t = await openTraining(env, token, date);
  if (!t.session) return answer(t.why, !!t.why);
  const chat = await firestoreGet(env, token, `tgChats/${Number(tgId)}`, true);
  const post = chat && val(chat, 'date') === date ? val(chat, 'post') || '' : '';
  await fsSet(env, token, `tgChats/${Number(tgId)}`, { date, status, step: status === 'no' ? 'reason' : 'time', at: new Date().toISOString(), ...(post ? { post } : {}) });
  await answer('');
  if (status === 'no') return ask(env, tgId, "What's the reason you can't make it? Only the excos see it.", 'e.g. fell sick');
  return ask(env, tgId, `What time will you ${status === 'late' ? 'get there' : 'leave'}? You can add the reason too, like "${status === 'late' ? '4:15pm class until 4' : '5:30pm dinner with family'}".`, status === 'late' ? 'e.g. 4:15pm class until 4' : 'e.g. 5:30pm');
}
// "4", "4:15", "4.15pm", "16:15", "1615" -> "16:15". Times without am/pm from 1 to 9 are taken as afternoon.
function parseTime(s) {
  const m = /^\s*(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|a|p)?(?![\w:])/i.exec(s);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] || 0), ap = (m[3] || '').toLowerCase();
  if (h > 23 || min > 59 || (ap && (h < 1 || h > 12))) return null;
  if (ap.startsWith('p') && h < 12) h += 12; else if (ap.startsWith('a') && h === 12) h = 0; else if (!ap && h >= 1 && h <= 9) h += 12;
  return { time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`, rest: s.slice(m[0].length).replace(/^[\s,;:.\-–—]+/, '').trim() };
}
async function privateMessage(env, message) {
  const tgId = message.from.id, text = String(message.text || '').trim();
  const token = await googleAccessToken(env);
  const me = await whoIs(env, token, tgId);
  const help = 'To reply to a training, tap a button under its post in the group.';
  if (!me) return dm(env, tgId, `Open the app once and pick your name. After that you can reply right here.\n${env.ALLOWED_ORIGIN || ''}`);
  // Opened from the link when the bot couldn't message them first: "/start p_<date>" (late or early) or "n_<date>" (a reason for a can't).
  const start = /^\/start(?:\s+([pn])_(\d{4}-\d{2}-\d{2}))?$/.exec(text);
  if (start) {
    if (!start[1]) return dm(env, tgId, `Hi ${String(val(me.person, 'name') || '').split(' ')[0]}! ${help}`);
    const date = start[2], t = await openTraining(env, token, date);
    if (!t.session) return dm(env, tgId, t.why || help);
    return startChat(env, token, { tgId, date, status: start[1] === 'p' ? '' : 'no', step: start[1] === 'p' ? 'pick' : 'reason' });
  }
  const path = `tgChats/${Number(tgId)}`;
  const chat = await firestoreGet(env, token, path, true);
  // A question left unanswered for more than a day is forgotten.
  if (!chat || !(Date.now() - Date.parse(val(chat, 'at')) < 24 * 3600 * 1000)) return dm(env, tgId, help);
  if (/^\/cancel\b/i.test(text)) { await fsDelete(env, token, path); return dm(env, tgId, 'OK, nothing changed.'); }
  const date = String(val(chat, 'date') || ''), status = String(val(chat, 'status') || ''), step = String(val(chat, 'step') || '');
  if (!text || text.startsWith('/')) return dm(env, tgId, step === 'pick' ? 'Tap one of the buttons above.' : 'Type your answer here, or /cancel.');
  if (step === 'pick') return dm(env, tgId, 'Tap one of the buttons above first.');
  const t = await openTraining(env, token, date);
  if (!t.session) { await fsDelete(env, token, path); return dm(env, tgId, t.why || help); }
  let time = String(val(chat, 'time') || ''), reason = '';
  if (step === 'time') {
    const p = parseTime(text);
    if (!p) return ask(env, tgId, 'I didn\'t catch the time. Send it like 4:15pm.', 'e.g. 4:15pm');
    // The time has to fall inside the training, or the excos get a meaningless "arriving at 10:00am".
    const from = val(t.session, 'start') || '15:30', to = val(t.session, 'end') || '18:00';
    if (!(p.time > from && p.time < to)) return ask(env, tgId, `Training runs ${clock(from)} to ${clock(to)}. What time between those will you ${status === 'late' ? 'get there' : 'leave'}?`, 'e.g. 4:15pm');
    time = p.time; reason = p.rest;
    if (!reason) {
      await fsSet(env, token, path, { date, status, step: 'reason', time, at: new Date().toISOString(), ...(val(chat, 'post') ? { post: val(chat, 'post') } : {}) });
      return ask(env, tgId, 'And the reason? Only the excos see it.', status === 'late' ? 'e.g. class until 4' : 'e.g. dinner with family');
    }
  } else reason = text;
  reason = reason.slice(0, 200);
  const [pc, pm] = String(val(chat, 'post') || '').split('|');
  const msg = pc && pm ? { chat_id: pc, message_id: Number(pm) } : null;
  const cur = await firestoreGet(env, token, `rsvps/${date}_${me.memberId}`, true);
  await saveTraining(env, token, { date, status, time, reason, memberId: me.memberId, uid: me.uid, person: me.person, cur, ...t, msg });
  await fsDelete(env, token, path);
  const when = time ? ` (${status === 'late' ? 'arriving' : 'at'} ${clock(time)})` : '';
  return dm(env, tgId, `${status === 'no' ? '❌' : '✅'} Got it: ${STATUS[status].toLowerCase()}${when} on ${dayName(date)}. The excos can see your reason.`);
}
// Saves a training reply the way the app does: the reply, the private note with the time and reason (or none),
// an alert to the excos for a last-minute change, and the new tally on the group post.
async function saveTraining(env, token, { date, status, time = '', reason = '', memberId, uid, person, cur, session, startsAt, msg }) {
  const id = `${date}_${memberId}`;
  const curStatus = cur ? (val(cur, 'status') || (val(cur, 'going') ? 'yes' : 'no')) : '';
  const prev = cur ? (curStatus === status ? val(cur, 'prev') || '' : curStatus) : '';
  const at = new Date().toISOString();
  if (reason) await fsSet(env, token, `rsvpNotes/${id}`, { date, memberId, reason, uid, at, ...(time && status !== 'no' && status !== 'yes' ? { time } : {}) });
  else await fsDelete(env, token, `rsvpNotes/${id}`);
  await fsSet(env, token, `rsvps/${id}`, { date, memberId, going: status !== 'no', status, uid, at, ...(prev ? { prev } : {}) });
  if (env.EXCO_CHAT_ID && startsAt - Date.now() < 6 * 3600 * 1000 && (status !== 'yes' || prev)) {
    await tg(env, 'sendMessage', { chat_id: env.EXCO_CHAT_ID, text: excoAlertText(val(person, 'name'), date, status, prev, time ? clock(time) : '', reason), disable_web_page_preview: true }).catch(() => {});
  }
  if (msg) {
    const counts = await countReplies(env, token, 'rsvps', 'date', date);
    if (counts) await tg(env, 'editMessageText', { ...msg, ...trainingPost(env, date, session, counts) }).catch(() => {});
  }
}
async function replyEvent(env, token, { id, going, memberId, uid, answer, msg }) {
  if (!/^[A-Za-z0-9]{1,40}$/.test(id)) return answer('');
  const ev = await firestoreGet(env, token, `events/${id}`, true);
  if (!ev || val(ev, 'published') !== true) return answer('This event is no longer posted.', true);
  const ends = ev.fields && ev.fields.endsAt && Date.parse(ev.fields.endsAt.timestampValue);
  // Same as the rules: replies close when the event ends.
  if (!ends || Date.now() >= ends) return answer('Replies are closed for this event.', true);
  const rid = `${id}_${memberId}`;
  const cur = await firestoreGet(env, token, `eventReplies/${rid}`, true);
  const curGoing = cur && cur.fields && cur.fields.going ? cur.fields.going.booleanValue : undefined;
  if (curGoing === going) return answer(going ? "You're already down as going." : "You're already down as can't make it.");
  await fsSet(env, token, `eventReplies/${rid}`, { eventId: id, memberId, going, uid, at: new Date().toISOString() });
  await answer(going ? "✅ You're down as going!" : "❌ Got it, you can't make it.");
  if (msg) {
    const counts = await countReplies(env, token, 'eventReplies', 'eventId', id);
    if (counts) await tg(env, 'editMessageText', { ...msg, ...eventPost(env, id, ev, counts) }).catch(() => {});
  }
}

// Checks a Firebase ID token (from the signed-in page) and returns its uid, or '' if it isn't valid.
// https://firebase.google.com/docs/auth/admin/verify-id-tokens#verify_id_tokens_using_a_third-party_jwt_library
let jwks = null;
async function verifyIdToken(env, idToken) {
  const parts = idToken.split('.');
  if (parts.length !== 3) return '';
  let header, payload;
  try { header = JSON.parse(b64urlText(parts[0])); payload = JSON.parse(b64urlText(parts[1])); } catch { return ''; }
  const now = Math.floor(Date.now() / 1000);
  if (header.alg !== 'RS256' || payload.aud !== env.FIREBASE_PROJECT_ID
    || payload.iss !== `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`
    || !(payload.exp > now) || !(payload.iat <= now + 300) || !payload.sub) return '';
  if (!jwks || jwks.exp < Date.now()) {
    const res = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
    jwks = { keys: (await res.json()).keys || [], exp: Date.now() + 3600 * 1000 };
  }
  const jwk = jwks.keys.find(k => k.kid === header.kid);
  if (!jwk) return '';
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlBytes(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  return ok ? String(payload.sub) : '';
}
function b64urlBytes(s) { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
function b64urlText(s) { return new TextDecoder().decode(b64urlBytes(s)); }

// The Worker reads Firestore as the Firebase service account (the same key it signs logins with).
let cachedToken = null;
async function googleAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - 60 > now) return cachedToken.value;
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: env.FIREBASE_CLIENT_EMAIL, scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  };
  const assertion = await signJwt(env, header, claim);
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${assertion}`,
  });
  if (!res.ok) throw new Error('google_token_failed ' + res.status + ' ' + (await res.text()).slice(0, 200));
  const { access_token, expires_in } = await res.json();
  cachedToken = { value: access_token, exp: now + (expires_in || 3600) };
  return access_token;
}
async function firestoreGet(env, token, path, quietIfMissing = false) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok && !(quietIfMissing && res.status === 404)) console.log('firestore read failed', path.split('/')[0], res.status, (await res.text()).slice(0, 200));
  return res.ok ? res.json() : null;
}
function val(doc, key) {
  const f = doc && doc.fields && doc.fields[key];
  if (!f) return undefined;
  return 'stringValue' in f ? f.stringValue : 'booleanValue' in f ? f.booleanValue : 'integerValue' in f ? Number(f.integerValue) : undefined;
}

// Only people in the club's Telegram group can log in. GROUP_CHAT_ID unset means anyone with Telegram can.
// The bot has to be in that group for Telegram to answer. ALWAYS_ALLOW lists Telegram IDs let in regardless (the owner).
async function inClubGroup(env, userId) {
  const group = String(env.GROUP_CHAT_ID || '').trim();
  if (!group) return true;
  const always = String(env.ALWAYS_ALLOW || '').split(',').map(s => s.trim()).filter(Boolean);
  if (always.includes(String(userId))) return true;
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(group)}&user_id=${encodeURIComponent(userId)}`);
  if (!res.ok) return false;
  const body = await res.json().catch(() => null);
  const m = body && body.ok && body.result;
  if (!m) return false;
  return ['creator', 'administrator', 'member'].includes(m.status) || (m.status === 'restricted' && m.is_member === true);
}

async function telegramLoginIsValid(data, botToken) {
  if (!data || !data.hash || !data.id || !data.auth_date) return false;
  if (Date.now() / 1000 - Number(data.auth_date) > MAX_AGE_SECONDS) return false;
  const checkString = Object.keys(data)
    .filter(k => k !== 'hash' && data[k] !== undefined && data[k] !== null)
    .sort()
    .map(k => `${k}=${data[k]}`)
    .join('\n');
  const secret = await crypto.subtle.digest('SHA-256', enc.encode(botToken));
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(checkString));
  return timingSafeEqual(hex(sig), String(data.hash).toLowerCase());
}

// https://firebase.google.com/docs/auth/admin/create-custom-tokens#create_custom_tokens_using_a_third-party_jwt_library
async function firebaseCustomToken(env, uid, claims) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = {
    iss: env.FIREBASE_CLIENT_EMAIL,
    sub: env.FIREBASE_CLIENT_EMAIL,
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: now,
    exp: now + 3600,
    uid,
    claims,
  };
  return signJwt(env, header, payload);
}
async function signJwt(env, header, payload) {
  const unsigned = b64url(JSON.stringify(header)) + '.' + b64url(JSON.stringify(payload));
  const key = await crypto.subtle.importKey(
    'pkcs8', pemToBytes(env.FIREBASE_PRIVATE_KEY),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned));
  return unsigned + '.' + b64url(new Uint8Array(sig));
}

function pemToBytes(pem) {
  const body = String(pem).replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  return Uint8Array.from(atob(body), c => c.charCodeAt(0));
}
function b64url(input) {
  const bytes = typeof input === 'string' ? enc.encode(input) : input;
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function hex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); }
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
