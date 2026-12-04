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
    [{ text: '⏰ Late, leaving early or a reason', url: env.ALLOWED_ORIGIN }],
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

// ---------- Replying from the Telegram post ----------
// Members tap ✅ or ❌ under a training or event the bot posted. Telegram sends the tap here; we work out who it is from
// their Telegram account (the login they linked in the app), apply the same checks as the database rules, save the
// reply, and update the tally on the post. Late, leaving early and reasons still go through the app.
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
  // "/chatid" in any chat the bot is in: the bot replies with that chat's ID, for GROUP_CHAT_ID and EXCO_CHAT_ID.
  const text = update && update.message && String(update.message.text || '');
  if (text && /^\/chatid(@\w+)?\b/i.test(text)) {
    const chat = update.message.chat;
    await tg(env, 'sendMessage', { chat_id: chat.id, text: `This chat's ID is ${chat.id}`, reply_to_message_id: update.message.message_id }).catch(() => {});
    return ok();
  }
  const q = update && update.callback_query;
  if (!q || !q.id || !q.from) return ok();
  const answer = (text, alert = false) => tg(env, 'answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alert });
  const m = /^([re])\|([A-Za-z0-9_-]{1,40})\|(yes|no|1|0)$/.exec(String(q.data || ''));
  if (!m) { await answer(''); return ok(); }
  try {
    const uid = `tg:${Number(q.from.id)}`;
    const token = await googleAccessToken(env);
    const claim = await firestoreGet(env, token, `claims/${uid}`, true);
    const memberId = claim && String(val(claim, 'memberId') || '');
    const person = /^[A-Za-z0-9_-]{1,64}$/.test(memberId || '') ? await firestoreGet(env, token, `roster/${memberId}`, true) : null;
    if (!person) { await answer('Open the app once and pick your name. After that you can reply right here.', true); return ok(); }
    const msg = q.message && q.message.chat ? { chat_id: q.message.chat.id, message_id: q.message.message_id } : null;
    if (m[1] === 'r') await replyTraining(env, token, { date: m[2], status: m[3], memberId, uid, person, answer, msg });
    else await replyEvent(env, token, { id: m[2], going: m[3] === '1', memberId, uid, answer, msg });
  } catch (e) {
    console.log('telegram reply error', String(e && e.message || e));
    await answer("Couldn't save that. Try again, or reply in the app.", true);
  }
  return ok();
}
async function replyTraining(env, token, { date, status, memberId, uid, person, answer, msg }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !['yes', 'no'].includes(status)) return answer('');
  const session = await firestoreGet(env, token, `sessions/${date}`, true);
  if (!session || val(session, 'published') !== true) return answer('This training is no longer posted.', true);
  const startsAt = Date.parse(`${date}T${val(session, 'start') || '15:30'}:00+08:00`), now = Date.now();
  // Same as the rules: replies close 3 hours after the start.
  if (now > startsAt + 3 * 3600 * 1000) return answer('Replies are closed for this training.', true);
  const id = `${date}_${memberId}`;
  const cur = await firestoreGet(env, token, `rsvps/${id}`, true);
  const curStatus = cur ? (val(cur, 'status') || (val(cur, 'going') ? 'yes' : 'no')) : '';
  if (curStatus === status) return answer(status === 'yes' ? "You're already down as coming." : "You're already down as can't make it.");
  // Same as the rules: going from coming to not coming needs a reason, which only the app can collect.
  if (status === 'no' && cur && val(cur, 'going') === true) return answer("Changing from coming to can't needs a reason for the excos. Tap \"Late, leaving early or a reason\" to do it in the app.", true);
  const prev = cur ? (curStatus === status ? val(cur, 'prev') || '' : curStatus) : '';
  const at = new Date().toISOString();
  // A plain yes or a first no needs no note, so any old one is cleared, as the app does.
  await fsDelete(env, token, `rsvpNotes/${id}`);
  await fsSet(env, token, `rsvps/${id}`, { date, memberId, going: status !== 'no', status, uid, at, ...(prev ? { prev } : {}) });
  await answer(status === 'yes' ? "✅ You're down as coming. See you there!" : "❌ Got it, you can't make it.");
  // Last-minute change: tell the excos, like a reply from the app does.
  if (env.EXCO_CHAT_ID && startsAt - now < 6 * 3600 * 1000 && (status !== 'yes' || prev)) {
    await tg(env, 'sendMessage', { chat_id: env.EXCO_CHAT_ID, text: excoAlertText(val(person, 'name'), date, status, prev, '', ''), disable_web_page_preview: true }).catch(() => {});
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
