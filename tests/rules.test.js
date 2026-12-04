// Checks firestore.rules against the Firestore emulator. Run with `npm test` in this folder (needs Java).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc, collection, getDocs, query, where, writeBatch } from 'firebase/firestore';

const OWNER = 'tg:834667219';
const EXCO = 'tg:100';
const MEMBER = 'tg:200';      // linked to member m1
const NEWBIE = 'tg:300';      // logged in, not linked yet
const DATE = '2030-01-08';    // a published training
const DRAFT = '2030-01-10';   // not published

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-softball',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'admins', OWNER), { name: 'Owner' });
    await setDoc(doc(db, 'admins', EXCO), { name: 'Exco' });
    for (const id of ['m1', 'm2', 'm3']) {
      await setDoc(doc(db, 'members', id), { name: id, level: 3 });
      await setDoc(doc(db, 'roster', id), { name: id });
    }
    await setDoc(doc(db, 'claims', MEMBER), { memberId: 'm1', via: 'username' });
    await setDoc(doc(db, 'tgIndex', 'newbie_user'), { memberId: 'm3' });
    await setDoc(doc(db, 'sessions', DATE), { published: true, start: '15:30' });
    await setDoc(doc(db, 'sessions', DRAFT), { published: false });
    await setDoc(doc(db, 'memberPins', 'm2'), { pin: '1234' });
  });
});

const as = (uid, claims = {}) => env.authenticatedContext(uid, claims).firestore();
const anon = () => env.authenticatedContext('anonUid123', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const reply = (over = {}) => ({ date: DATE, memberId: 'm1', going: true, status: 'yes', uid: MEMBER, at: '2030-01-07T10:00:00Z', ...over });

test('signed-out and guest logins see nothing', async () => {
  await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'roster')));
  await assertFails(getDocs(collection(anon(), 'roster')));
  await assertFails(getDoc(doc(anon(), 'sessions', DATE)));
});

test('a new Telegram login can read the roster but not trainings or replies', async () => {
  const db = as(NEWBIE);
  await assertSucceeds(getDocs(collection(db, 'roster')));
  await assertFails(getDoc(doc(db, 'sessions', DATE)));
  await assertFails(getDocs(collection(db, 'rsvps')));
  await assertFails(getDocs(collection(db, 'members')));
});

test('a linked member sees published trainings and replies, not drafts or coach data', async () => {
  const db = as(MEMBER);
  await assertSucceeds(getDoc(doc(db, 'sessions', DATE)));
  await assertFails(getDoc(doc(db, 'sessions', DRAFT)));
  await assertSucceeds(getDocs(collection(db, 'rsvps')));
  await assertFails(getDocs(collection(db, 'members')));
  await assertFails(getDocs(collection(db, 'drills')));
});

test('excos read everything they need without being linked', async () => {
  const db = as(EXCO);
  await assertSucceeds(getDocs(collection(db, 'members')));
  await assertSucceeds(getDoc(doc(db, 'sessions', DRAFT)));
  await assertSucceeds(getDocs(collection(db, 'rsvps')));
  await assertSucceeds(getDocs(collection(db, 'claims')));
});

test('the PIN route is gone', async () => {
  await assertFails(setDoc(doc(as(NEWBIE), 'claims', NEWBIE), { memberId: 'm2', pin: '1234' }));
  await assertFails(getDoc(doc(as(EXCO), 'memberPins', 'm2')));
});

test('a login links itself only through the @username an exco recorded', async () => {
  await assertSucceeds(setDoc(doc(as(NEWBIE, { tgUsername: 'Newbie_User' }), 'claims', NEWBIE), { memberId: 'm3', via: 'username' }));
  await assertFails(setDoc(doc(as(NEWBIE, { tgUsername: 'Newbie_User' }), 'claims', NEWBIE), { memberId: 'm2', via: 'username' }));
  await assertFails(setDoc(doc(as(NEWBIE, { tgUsername: 'someone_else' }), 'claims', NEWBIE), { memberId: 'm3', via: 'username' }));
  await assertFails(setDoc(doc(as(NEWBIE), 'claims', MEMBER), { memberId: 'm3', via: 'username' }));
});

test('link requests come only from Telegram logins, for themselves', async () => {
  const req = { memberId: 'm2', tgName: 'New Person', tgUsername: '', at: 'now' };
  await assertSucceeds(setDoc(doc(as(NEWBIE), 'linkRequests', NEWBIE), req));
  await assertFails(setDoc(doc(as(NEWBIE), 'linkRequests', 'tg:999'), req));
  await assertFails(setDoc(doc(anon(), 'linkRequests', 'anonUid123'), req));
});

test('excos approve link requests; members cannot', async () => {
  await assertSucceeds(setDoc(doc(as(EXCO), 'claims', NEWBIE), { memberId: 'm2', approvedBy: EXCO, at: 'now' }));
  await assertFails(setDoc(doc(as(MEMBER), 'claims', NEWBIE), { memberId: 'm2', approvedBy: MEMBER, at: 'now' }));
});

test('only the owner adds or removes excos', async () => {
  await assertFails(setDoc(doc(as(EXCO), 'admins', 'tg:555'), { name: 'x' }));
  await assertFails(deleteDoc(doc(as(EXCO), 'admins', OWNER)));
  await assertSucceeds(setDoc(doc(as(OWNER), 'admins', 'tg:555'), { name: 'x' }));
  await assertSucceeds(deleteDoc(doc(as(OWNER), 'admins', EXCO)));
  await assertFails(setDoc(doc(as(OWNER), 'admins', 'someone@example.com'), { name: 'x' }));
});

test('the owner is an exco even without an admins entry', async () => {
  await env.withSecurityRulesDisabled(ctx => deleteDoc(doc(ctx.firestore(), 'admins', OWNER)));
  await assertSucceeds(getDocs(collection(as(OWNER), 'members')));
});

// A reply plus its private note (time and reason), written together as the member page does.
const note = (over = {}) => ({ date: DATE, memberId: 'm1', reason: 'class until 4', uid: MEMBER, at: '2030-01-07T10:00:00Z', ...over });
async function save(db, r, n) {
  const b = writeBatch(db);
  const id = `${r.date}_${r.memberId}`;
  n ? b.set(doc(db, 'rsvpNotes', id), n) : b.delete(doc(db, 'rsvpNotes', id));
  b.set(doc(db, 'rsvps', id), r);
  return b.commit();
}

test('members reply yes, no, late or early for themselves', async () => {
  const db = as(MEMBER);
  await assertSucceeds(save(db, reply()));
  await assertSucceeds(save(db, reply({ status: 'late', prev: 'yes' }), note({ time: '16:30' })));
  await assertSucceeds(save(db, reply({ status: 'early', prev: 'late' }), note({ time: '17:00', reason: 'work' })));
  await assertFails(save(db, reply({ status: 'maybe' })));
  await assertFails(save(db, reply({ status: 'no', going: true })));
  await assertFails(save(db, reply({ memberId: 'm2' })));
  await assertFails(save(db, reply({ date: DRAFT })));
  await assertFails(save(db, reply({ at: 'x'.repeat(41) })));
});

test('late and early need a reason, kept in the private note', async () => {
  const db = as(MEMBER);
  await assertFails(save(db, reply({ status: 'late' })));
  await assertFails(save(db, reply({ status: 'early' }), note({ reason: '' })));
  await assertFails(save(db, reply({ status: 'late' }), note({ reason: 'x'.repeat(201) })));
  await assertFails(save(db, reply({ status: 'late', reason: 'class' })));
});

test('changing a yes to a no needs a reason; a first no does not', async () => {
  const db = as(MEMBER);
  await assertSucceeds(save(db, reply({ status: 'no', going: false })));
  await assertSucceeds(save(db, reply()));
  await assertFails(save(db, reply({ status: 'no', going: false, prev: 'yes' })));
  await assertSucceeds(save(db, reply({ status: 'no', going: false, prev: 'yes' }), note({ reason: 'fell sick' })));
});

test('reasons are private: only the member and excos read them', async () => {
  await assertSucceeds(save(as(MEMBER), reply({ status: 'late' }), note()));
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'claims', 'tg:201'), { memberId: 'm2', via: 'username' });
  });
  const other = as('tg:201');
  await assertSucceeds(getDoc(doc(other, 'rsvps', `${DATE}_m1`)));
  await assertFails(getDoc(doc(other, 'rsvpNotes', `${DATE}_m1`)));
  await assertFails(getDocs(collection(other, 'rsvpNotes')));
  await assertSucceeds(getDoc(doc(as(MEMBER), 'rsvpNotes', `${DATE}_m1`)));
  await assertSucceeds(getDocs(query(collection(as(MEMBER), 'rsvpNotes'), where('memberId', '==', 'm1'))));
  await assertSucceeds(getDoc(doc(as(EXCO), 'rsvpNotes', `${DATE}_m1`)));
  await assertFails(setDoc(doc(other, 'rsvpNotes', `${DATE}_m1`), note({ uid: 'tg:201' })));
});

test('a member who is not linked cannot reply', async () => {
  await assertFails(setDoc(doc(as(NEWBIE), 'rsvps', `${DATE}_m3`), reply({ memberId: 'm3', uid: NEWBIE })));
});

test('replies close 3 hours after the training starts (Singapore time)', async () => {
  const PAST = '2020-01-08';
  const sgNow = new Date(Date.now() + 8 * 3600e3);
  const hhmm = d => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  // Today in Singapore, with one training that started 4 hours ago and one that started 2 hours ago.
  const today = sgNow.toISOString().slice(0, 10);
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'sessions', PAST), { published: true, start: '15:30' });
    await setDoc(doc(db, 'sessions', today), { published: true, start: hhmm(new Date(sgNow - 2 * 3600e3)) });
  });
  const db = as(MEMBER);
  await assertFails(setDoc(doc(db, 'rsvps', `${PAST}_m1`), reply({ date: PAST })));
  if (sgNow.getUTCHours() >= 2) await assertSucceeds(setDoc(doc(db, 'rsvps', `${today}_m1`), reply({ date: today })));
  await assertSucceeds(setDoc(doc(as(EXCO), 'rsvps', `${PAST}_m2`), reply({ date: PAST, memberId: 'm2', uid: EXCO })));
});

test('nobody can read or write the alert markers', async () => {
  await assertFails(getDoc(doc(as(OWNER), 'notified', 'x')));
  await assertFails(setDoc(doc(as(OWNER), 'notified', 'x'), { at: 1 }));
});

test('members set only their own photo, and only a small image or their Telegram photo', async () => {
  const db = as(MEMBER);
  const img = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
  await assertSucceeds(setDoc(doc(db, 'photos', 'm1'), { src: img, by: MEMBER, at: 'now' }));
  await assertSucceeds(setDoc(doc(db, 'photos', 'm1'), { src: 'https://t.me/i/userpic/320/abc.jpg', by: MEMBER, at: 'now' }));
  await assertSucceeds(setDoc(doc(db, 'photos', 'm1'), { src: '', by: MEMBER, at: 'now' }));
  await assertSucceeds(getDoc(doc(db, 'photos', 'm2')));
  await assertFails(setDoc(doc(db, 'photos', 'm2'), { src: img, by: MEMBER, at: 'now' }));
  await assertFails(setDoc(doc(db, 'photos', 'm1'), { src: 'javascript:alert(1)', by: MEMBER, at: 'now' }));
  await assertFails(setDoc(doc(db, 'photos', 'm1'), { src: 'https://evil.example/x.png', by: MEMBER, at: 'now' }));
  await assertFails(setDoc(doc(db, 'photos', 'm1'), { src: 'data:image/svg+xml;base64,AAAA', by: MEMBER, at: 'now' }));
  await assertFails(setDoc(doc(db, 'photos', 'm1'), { src: 'data:image/jpeg;base64,' + 'A'.repeat(40000), by: MEMBER, at: 'now' }));
  await assertFails(setDoc(doc(db, 'photos', 'm1'), { src: img, by: OWNER, at: 'now' }));
  await assertFails(getDoc(doc(as(NEWBIE), 'photos', 'm1')));
  await assertSucceeds(setDoc(doc(as(EXCO), 'photos', 'm2'), { src: img, by: EXCO, at: 'now' }));
});

test('members see published events and reply until the event ends', async () => {
  const later = new Date(Date.now() + 7 * 864e5), past = new Date(Date.now() - 864e5);
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'events', 'e1'), { type: 'friendly', title: 'vs NUS', date: '2030-01-01', published: true, endsAt: later });
    await setDoc(doc(db, 'events', 'e2'), { type: 'social', title: 'Draft', date: '2030-01-02', published: false, endsAt: later });
    await setDoc(doc(db, 'events', 'e3'), { type: 'tournament', title: 'Done', date: '2020-01-01', published: true, endsAt: past });
  });
  const db = as(MEMBER);
  const ev = (o = {}) => ({ eventId: 'e1', memberId: 'm1', going: true, uid: MEMBER, at: 'now', ...o });
  await assertSucceeds(getDoc(doc(db, 'events', 'e1')));
  await assertFails(getDoc(doc(db, 'events', 'e2')));
  await assertSucceeds(getDocs(query(collection(db, 'events'), where('published', '==', true))));
  await assertFails(getDoc(doc(as(NEWBIE), 'events', 'e1')));
  await assertFails(setDoc(doc(db, 'events', 'e1'), { title: 'hacked' }));
  await assertSucceeds(setDoc(doc(as(EXCO), 'events', 'e4'), { type: 'social', title: 'BBQ', published: false }));

  await assertSucceeds(setDoc(doc(db, 'eventReplies', 'e1_m1'), ev()));
  await assertSucceeds(setDoc(doc(db, 'eventReplies', 'e1_m1'), ev({ going: false })));
  await assertFails(setDoc(doc(db, 'eventReplies', 'e1_m2'), ev({ memberId: 'm2' })));
  await assertFails(setDoc(doc(db, 'eventReplies', 'e2_m1'), ev({ eventId: 'e2' })));
  await assertFails(setDoc(doc(db, 'eventReplies', 'e3_m1'), ev({ eventId: 'e3' })));
  await assertFails(setDoc(doc(db, 'eventReplies', 'e1_m1'), ev({ going: 'yes' })));
  await assertFails(setDoc(doc(db, 'eventReplies', 'e1_m1'), ev({ extra: 1 })));
  await assertFails(deleteDoc(doc(db, 'eventReplies', 'e1_m1')));
  await assertSucceeds(getDocs(collection(db, 'eventReplies')));
});

test('the member page queries: upcoming posted trainings, and replies for a few events', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'sessions', '2020-01-01'), { published: true });
    await setDoc(doc(db, 'sessions', '2030-01-01'), { published: true });
    await setDoc(doc(db, 'sessions', '2030-01-03'), { published: false });
    await setDoc(doc(db, 'eventReplies', 'e1_m1'), { eventId: 'e1', memberId: 'm1', going: true });
    await setDoc(doc(db, 'eventReplies', 'e9_m1'), { eventId: 'e9', memberId: 'm1', going: true });
  });
  const db = as(MEMBER);
  const s = await assertSucceeds(getDocs(query(collection(db, 'sessions'), where('published', '==', true), where('__name__', '>=', '2025-01-01'))));
  const ids = s.docs.map(d => d.id);
  assert.ok(ids.includes('2030-01-01') && !ids.includes('2020-01-01') && !ids.includes('2030-01-03'));
  const r = await assertSucceeds(getDocs(query(collection(db, 'eventReplies'), where('eventId', 'in', ['e1', 'e2']))));
  assert.deepEqual(r.docs.map(d => d.id), ['e1_m1']);
  await assertFails(getDocs(query(collection(db, 'sessions'), where('__name__', '>=', '2025-01-01'))));
});

test('a removed member loses access even if their old link is left behind', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'events', 'e1'), { type: 'social', date: '2030-01-01', published: true, endsAt: new Date(Date.now() + 864e5) });
    await deleteDoc(doc(db, 'roster', 'm1'));
    await deleteDoc(doc(db, 'members', 'm1'));
  });
  const db = as(MEMBER);
  await assertFails(getDoc(doc(db, 'sessions', DATE)));
  await assertFails(getDocs(collection(db, 'rsvps')));
  await assertFails(setDoc(doc(db, 'rsvps', `${DATE}_m1`), reply()));
  await assertFails(setDoc(doc(db, 'eventReplies', 'e1_m1'), { eventId: 'e1', memberId: 'm1', going: true, uid: MEMBER, at: 'now' }));
  await assertFails(getDoc(doc(db, 'photos', 'm2')));
});

test('excos remove a member and everything linked to them in one go', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'photos', 'm1'), { src: '', by: 'x', at: 'now' });
    await setDoc(doc(db, 'linkRequests', 'tg:777'), { memberId: 'm1', tgName: 'x', tgUsername: '', at: 'now' });
  });
  const db = as(EXCO), b = writeBatch(db);
  for (const p of ['members/m1', 'roster/m1', 'claims/' + MEMBER, 'photos/m1', 'linkRequests/tg:777', 'tgIndex/newbie_user']) b.delete(doc(db, p));
  await assertSucceeds(b.commit());
  await assertFails(deleteDoc(doc(as(MEMBER), 'claims', 'tg:201')));
});
