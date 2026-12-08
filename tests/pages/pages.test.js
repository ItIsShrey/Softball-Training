// Opens the member and coach pages in a real browser with made-up data (fake-store.js instead of Firebase)
// and clicks through the main things people do, so a broken screen can't be merged.
// Run with `npm test` in this folder after `npm ci` and `npx playwright install chromium`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = fileURLToPath(new URL('.', import.meta.url));
const site = join(here, '..', '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
let server, base, browser;

before(async () => {
  server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = path === '/js/store.js' ? join(here, 'fake-store.js') : join(site, path === '/' ? 'index.html' : path);
    try { const body = await readFile(file); res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(body); }
    catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
});
after(async () => { await browser?.close(); server?.close(); });

// Opens a page as someone, with no outside network, and collects any script errors.
async function open(path, { width = 390, downloads = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, timezoneId: 'Asia/Singapore', acceptDownloads: downloads });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.route(url => !url.href.startsWith(base), r => r.abort());
  await page.goto(base + path);
  await page.waitForTimeout(700);
  page.errors = errors;
  page.db = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__D)));
  page.done = async () => { assert.deepEqual(errors, [], 'script errors on the page'); await ctx.close(); };
  return page;
}
const tap = async (page, sel) => { await page.click(sel); await page.waitForTimeout(150); };

test('member sees upcoming trainings and events', async () => {
  const p = await open('index.html?as=member');
  const text = await p.textContent('body');
  assert.match(text, /Hi Bella/);
  assert.match(text, /Friendly vs NUS/);
  assert.ok(!text.includes('Old social'), 'past events are hidden');
  assert.ok(await p.$$eval('[data-act="rsvp"][data-s="yes"]', b => b.length) >= 2, 'reply buttons on each training');
  await p.done();
});

test('member replies, and coming late needs a time and a reason kept in a private note', async () => {
  const p = await open('index.html?as=member');
  const date = await p.getAttribute('[data-act="rsvp"][data-s="yes"]', 'data-date');
  await tap(p, `[data-act="rsvp"][data-date="${date}"][data-s="yes"]`);
  let db = await p.db();
  assert.equal(db[`rsvps/${date}_m2`].status, 'yes');

  await tap(p, `[data-act="rsvp"][data-date="${date}"][data-s="late"]`);
  await tap(p, '[data-act="rsSave"]');
  assert.match(await p.textContent('.rform'), /reason/i, 'asks for a reason');
  await p.fill('#rf-time', '16:30');
  await p.fill('#rf-reason', 'Class until 4');
  await tap(p, '[data-act="rsSave"]');
  db = await p.db();
  assert.equal(db[`rsvps/${date}_m2`].status, 'late');
  assert.equal(db[`rsvps/${date}_m2`].reason, undefined, 'the reason is not on the public reply');
  assert.equal(db[`rsvpNotes/${date}_m2`].reason, 'Class until 4');
  assert.equal(db[`rsvpNotes/${date}_m2`].time, '16:30');
  await p.done();
});

test('member replies to an event', async () => {
  const p = await open('index.html?as=member');
  await tap(p, '[data-act="evReply"][data-id="e1"][data-g="1"]');
  assert.equal((await p.db())['eventReplies/e1_m2'].going, true);
  await tap(p, '[data-act="evReply"][data-id="e1"][data-g="0"]');
  assert.equal((await p.db())['eventReplies/e1_m2'].going, false);
  await p.done();
});

test('a new login finds their name and asks to be linked', async () => {
  const p = await open('index.html?as=new');
  await tap(p, '[data-act="cancelReq"]'); // this login already asked for another name; start over
  await p.fill('#q', 'Quinn');
  await tap(p, '[data-act="pick"]');
  await tap(p, '[data-act="request"]');
  await p.waitForTimeout(200);
  assert.equal((await p.db())['linkRequests/tg:333'].memberId, 'm17');
  assert.equal(await p.evaluate(() => window.__pinged), true, 'excos are told');
  await p.done();
});

test('someone whose name was removed is sent back to pick their name', async () => {
  const p = await open('index.html?as=gone');
  assert.match(await p.textContent('body'), /find your name/i);
  assert.equal((await p.db())['claims/tg:444'], undefined, 'the stale link is cleared');
  await p.done();
});

test('coach calendar, and opening and saving a plan', async () => {
  for (const width of [390, 1280]) {
    const p = await open('coach.html?as=coach', { width });
    const cells = await p.$$('.cd.pub');
    assert.ok(cells.length >= 2, 'published trainings show on the calendar');
    await cells[0].click();
    await p.waitForTimeout(200);
    await tap(p, '[data-act="openPlan"]');
    await p.waitForTimeout(300);
    assert.ok(await p.$('[data-act="save"]'), 'the planner opens');
    await tap(p, '[data-act="save"]');
    await p.done();
  }
});

test('coach adds an event, and deleting it deletes its replies', async () => {
  const p = await open('coach.html?as=coach');
  await tap(p, '[data-act="evNew"]');
  await p.fill('#ev-title', 'Team dinner');
  await p.fill('#ev-venue', 'Lau Pa Sat');
  await tap(p, '[data-act="evType"][data-t="social"]');
  await p.check('[data-evpub]');
  await tap(p, '[data-act="evSave"]');
  let db = await p.db();
  const id = Object.keys(db).find(k => k.startsWith('events/') && db[k].title === 'Team dinner');
  assert.ok(id, 'event saved');
  assert.equal(db[id].type, 'social');
  assert.equal(db[id].published, true);
  assert.ok(await p.evaluate(k => window.__D[k].endsAt instanceof Date, id), 'end time saved so replies close');

  // The friendly has two replies; deleting it removes them too.
  await p.evaluate(() => { location.hash = ''; });
  const friendly = await p.evaluate(() => window.__D['events/e1'].date);
  await tap(p, `[data-act="calPick"][data-date="${friendly}"]`);
  await tap(p, '[data-act="evEdit"][data-id="e1"]');
  await tap(p, '[data-act="evDel"]');
  await tap(p, '[data-act="evDel"]');
  db = await p.db();
  assert.equal(db['events/e1'], undefined);
  assert.deepEqual(Object.keys(db).filter(k => k.startsWith('eventReplies/e1_')), []);
  await p.done();
});

test('coach removes a member with everything linked to them, but keeps their past replies', async () => {
  const p = await open('coach.html?as=coach#members');
  await tap(p, '[data-act="medit"][data-id="m3"]');
  await tap(p, '[data-act="mdel"]');
  await tap(p, '[data-act="mdel"]');
  await p.waitForTimeout(200);
  const db = await p.db();
  for (const k of ['members/m3', 'roster/m3', 'photos/m3', 'tgIndex/caleb', 'claims/tg:555']) assert.equal(db[k], undefined, k + ' removed');
  assert.ok(Object.keys(db).some(k => k.startsWith('rsvps/') && k.endsWith('_m3')), 'past replies kept');
  await p.done();
});

test('backup downloads everything, a new term removes the leavers, and the backup loads back', async () => {
  const p = await open('coach.html?as=coach#members', { downloads: true });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-act="backup"]')]);
  const file = await dl.path();
  const backup = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(backup.app, 'smu-softball');
  assert.equal(backup.members.length, 20);
  assert.ok(Object.keys(backup.collections.sessions).length >= 3);
  assert.deepEqual(Object.keys(backup.collections.events.e1.endsAt), ['__time'], 'dates are kept');

  await tap(p, '[data-act="termOpen"]');
  await p.check('[data-term="m14"]');
  await p.check('[data-term="m15"]');
  await Promise.all([p.waitForEvent('download'), (async () => { await tap(p, '[data-act="termGo"]'); await tap(p, '[data-act="termGo"]'); })()]);
  await p.waitForTimeout(300);
  let db = await p.db();
  assert.equal(db['members/m14'], undefined);
  assert.equal(db['members/m15'], undefined);
  assert.equal(db['linkRequests/tg:333'], undefined, "a leaver's pending request goes too");
  assert.ok(db['members/m13'], 'others stay');

  await p.setInputFiles('#restore-file', file);
  await p.waitForTimeout(200);
  assert.match(await p.textContent('.banner'), /20 members/);
  await tap(p, '[data-act="restoreGo"]');
  await tap(p, '[data-act="restoreGo"]');
  await p.waitForTimeout(300);
  db = await p.db();
  assert.ok(db['members/m14'] && db['roster/m14'], 'restored');
  assert.ok(await p.evaluate(() => window.__D['events/e1'].endsAt instanceof Date), 'dates come back as dates');
  await p.done();
});

test('coach page loads recent months, and older ones when the calendar goes back', async () => {
  const p = await open('coach.html?as=coach');
  const first = await p.evaluate(() => window.__log.filter(x => x.startsWith('sessions')));
  assert.equal(first.length, 1);
  assert.match(first[0], /__name__/, 'only recent trainings are asked for');
  const old = await p.evaluate(() => window.__oldDate);
  for (let i = 0; i < 12 && !(await p.$(`[data-date="${old}"]`)); i++) await tap(p, '[data-act="calMove"][data-n="-1"]');
  await p.waitForTimeout(200);
  assert.ok(await p.$(`[data-date="${old}"].pub`), 'an old training appears after going back');
  assert.ok((await p.evaluate(() => window.__log.filter(x => x.startsWith('sessions')))).length >= 2, 'older months were asked for');
  await p.done();
});

test('coach fills in the next weeks of trainings from the usual days, leaving planned days alone', async () => {
  const p = await open('coach.html?as=coach');
  await p.evaluate(() => localStorage.removeItem('weekly'));
  await tap(p, '[data-act="wkOpen"]');
  await p.selectOption('[data-wk="weeks"]', '2');
  await p.selectOption('[data-wk="5.venue"]', 'Jurong');
  await p.fill('[data-wk="5.start"]', '16:00');
  await p.dispatchEvent('[data-wk="5.start"]', 'change');
  await p.waitForTimeout(100);
  const before = await p.db();
  const planned = Object.keys(before).filter(k => k.startsWith('sessions/')).map(k => k.slice(9));
  const label = await p.textContent('[data-act="wkGo"]');
  const n = Number(/Add (\d+)/.exec(label)[1]);
  assert.ok(n >= 1 && n <= 4, 'about two Wednesdays and two Fridays');
  await tap(p, '[data-act="wkGo"]');
  await p.waitForTimeout(200);
  const db = await p.db();
  const added = Object.keys(db).filter(k => k.startsWith('sessions/') && !before[k]);
  assert.equal(added.length, n);
  for (const k of added) {
    const s = db[k], wd = new Date(s.date + 'T12:00:00Z').getUTCDay();
    assert.ok(wd === 3 || wd === 5);
    assert.equal(s.published, true);
    assert.ok(s.blocks.length > 0, 'gets the usual plan');
    if (wd === 5) { assert.equal(s.venue, 'Jurong'); assert.equal(s.start, '16:00'); } else assert.equal(s.venue, 'MPSH');
  }
  for (const d of planned) assert.deepEqual(db['sessions/' + d], before['sessions/' + d], 'planned days untouched');
  assert.ok(await p.evaluate(() => JSON.parse(localStorage.getItem('weekly')).days[5].venue === 'Jurong'), 'pattern remembered');
  await p.done();
});
