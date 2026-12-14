// Firebase setup plus a small wrapper so page code reads like the original planner:
// db.collection(path).onSnapshot(...), db.doc(path).set(...), db.collection(path).doc() for a new id.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, onAuthStateChanged, signOut, signInWithCustomToken } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, setDoc, deleteDoc, updateDoc, getDoc, getDocs, query, where, writeBatch } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig, telegram, owner } from './firebase-config.js';
export { telegram, owner };
export const telegramEnabled = !!(telegram && telegram.bot && telegram.authUrl);

export const configured = !String(firebaseConfig.apiKey).includes('REPLACE_ME');
const app = configured ? initializeApp(firebaseConfig) : null;
export const auth = app ? getAuth(app) : null;
// Keeps a copy of the data on the device, so reopening the page loads fast and re-downloads only what changed.
const fs = app ? initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }) : null;

export function currentUser() {
  return new Promise(resolve => { const stop = onAuthStateChanged(auth, u => { stop(); resolve(u); }); });
}
export const logOut = () => signOut(auth);

// Sends the Telegram widget's result to the Worker, which checks it and returns a Firebase token.
export async function signInTelegram(tgUser) {
  const res = await fetch(telegram.authUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(tgUser) });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || 'telegram_login_failed');
  }
  const { token, name } = await res.json();
  await signInWithCustomToken(auth, token);
  try { localStorage.setItem('tgProfile', JSON.stringify({ name: name || '', username: tgUser.username || '', photo: tgUser.photo_url || '' })); } catch (e) {}
  return auth.currentUser;
}
// Logging in through the Telegram app: get a one-off code, open the bot with it, then wait for "Log me in".
const workerUrl = route => telegram.authUrl.replace(/\/auth\/telegram$/, route);
export async function startAppLogin() {
  const res = await fetch(workerUrl('/login/start'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!res.ok) throw new Error('login_start_failed');
  const { code, key, bot } = await res.json();
  const b = bot || telegram.bot;
  return { code, key, web: `https://t.me/${b}?start=login_${code}`, app: `tg://resolve?domain=${b}&start=login_${code}` };
}
// Resolves to the user once they've confirmed in Telegram, null while waiting; throws 'expired' or 'not_in_group'.
export async function checkAppLogin({ code, key }) {
  const res = await fetch(workerUrl('/login/check'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, key }) });
  const body = await res.json().catch(() => ({}));
  if (res.status === 410) throw new Error('expired');
  if (!res.ok) return null;
  if (!body.token) return null;
  await signInWithCustomToken(auth, body.token);
  try { localStorage.setItem('tgProfile', JSON.stringify({ name: body.name || '', username: body.username || '', photo: '' })); } catch (e) {}
  return auth.currentUser;
}
// Telegram name and @username of the person logged in, for link requests. The username comes from the signed token.
export async function telegramProfile() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem('tgProfile') || '{}'); } catch (e) {}
  const claims = auth.currentUser ? (await auth.currentUser.getIdTokenResult()).claims : {};
  return { name: saved.name || '', username: claims.tgUsername || '', photo: saved.photo || '' };
}
// Tells the excos' Telegram chat about a last-minute reply change. The Worker reads the reply itself and
// only posts real changes made in the 6 hours before a training, and only for the member who made them.
export async function notifyExcos(date, memberId) {
  if (!telegram.authUrl) return;
  try {
    const idToken = await auth.currentUser.getIdToken();
    await fetch(telegram.authUrl.replace(/\/auth\/telegram$/, '/notify'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken, date, memberId }) });
  } catch (e) {}
}
// Tells the excos' chat that this login asked to be linked to a name. Best effort.
export async function notifyLinkRequest() {
  if (!telegram.authUrl) return;
  try {
    const idToken = await auth.currentUser.getIdToken();
    await fetch(telegram.authUrl.replace(/\/auth\/telegram$/, '/link-request'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
  } catch (e) {}
}
// Asks the bot to post a published training to the club's Telegram group. Only excos can.
export const announceTraining = date => postToGroup('/announce', { date });
export const announceEvent = id => postToGroup('/announce-event', { id });
async function postToGroup(route, data) {
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch(telegram.authUrl.replace(/\/auth\/telegram$/, route), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken, ...data }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'announce_failed');
  return body;
}
// Draws Telegram's official login button into el; onUser gets the signed login data.
export function mountTelegramButton(el, onUser) {
  if (!el || el.dataset.mounted) return;
  el.dataset.mounted = '1';
  window.onTelegramAuth = onUser;
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://telegram.org/js/telegram-widget.js?22';
  s.setAttribute('data-telegram-login', telegram.bot);
  s.setAttribute('data-size', 'large');
  s.setAttribute('data-radius', '8');
  s.setAttribute('data-request-access', 'write');
  s.setAttribute('data-onauth', 'onTelegramAuth(user)');
  el.appendChild(s);
}

const wrapSnap = s => ({ id: s.id, exists: s.exists(), data: () => s.data() });
const wrapQuery = s => ({ docs: s.docs.map(d => ({ id: d.id, data: () => d.data() })) });

function ref(path) {
  const r = () => doc(fs, path);
  return {
    id: path.split('/').pop(), path,
    get: () => getDoc(r()).then(wrapSnap),
    set: data => setDoc(r(), data),
    update: data => updateDoc(r(), data),
    delete: () => deleteDoc(r()),
    onSnapshot: (next, err) => onSnapshot(r(), s => next(wrapSnap(s)), err),
  };
}
function col(path, filters = []) {
  const q = () => filters.length ? query(collection(fs, path), ...filters.map(f => where(...f))) : collection(fs, path);
  return {
    path,
    doc: id => ref(path + '/' + (id || doc(collection(fs, path)).id)),
    where: (field, op, value) => col(path, [...filters, [field, op, value]]),
    get: () => getDocs(q()).then(wrapQuery),
    onSnapshot: (next, err) => onSnapshot(q(), s => next(wrapQuery(s)), err),
  };
}
// Several writes that land together or not at all: [['set', path, data], ['delete', path]].
async function batch(ops) {
  const b = writeBatch(fs);
  for (const [op, path, data] of ops) op === 'delete' ? b.delete(doc(fs, path)) : b.set(doc(fs, path), data);
  await b.commit();
}
// Listens to the docs whose `field` is one of `ids` and calls next with all of them together.
// Firestore takes at most 30 values per "in" query, so longer lists are split. Returns a function that stops listening.
function watchIn(path, field, ids, next, err) {
  const list = [...new Set(ids)].sort(), chunks = [];
  for (let i = 0; i < list.length; i += 30) chunks.push(list.slice(i, i + 30));
  if (!chunks.length) { next({ docs: [] }); return () => {}; }
  const parts = chunks.map(() => null);
  const stops = chunks.map((c, i) => onSnapshot(query(collection(fs, path), where(field, 'in', c)), s => {
    parts[i] = wrapQuery(s).docs;
    if (parts.every(Boolean)) next({ docs: parts.flat() });
  }, err));
  return () => stops.forEach(f => f());
}
export const db = { collection: col, doc: ref, batch, watchIn };
