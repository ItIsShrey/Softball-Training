// Opens the member and coach pages in a real browser with made-up data (fake-store.js instead of Firebase)
// and clicks through the main things people do, so a broken screen can't be merged.
// Run with `npm test` in this folder after `npm ci` and `npx playwright install chromium`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = fileURLToPath(new URL('.', import.meta.url));
const site = join(here, '..', '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
let server, base, browser;

before(async () => {
  server = createServer(async (req, res) => {
    const path = posix.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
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
  // Once replied, a later event folds down to one line showing the answer; tapping it opens it again.
  assert.match(await p.textContent('[data-open="cee1"] > summary'), /Going/);
  assert.ok(!(await p.isVisible('[data-act="evReply"][data-id="e1"][data-g="0"]')), 'folded after replying');
  await tap(p, '[data-open="cee1"] > summary');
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
  const p = await open('coach.html?as=coach#club', { downloads: true });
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

test('changing the place of a posted training tells members what changed', async () => {
  const c = await open('coach.html?as=coach');
  const date = await c.evaluate(() => Object.values(window.__D).find(v => v && v.venue === 'MPSH' && v.published && v.date > new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)).date);
  await c.evaluate(d => { location.hash = 'plan/' + d; }, date);
  await c.waitForTimeout(400);
  assert.equal(await c.$('#f-venue'), null, 'a saved training shows a summary, not the form');
  await tap(c, '[data-act="details"]');
  await c.selectOption('#f-venue', 'Kallang');
  await tap(c, '[data-act="save"]');
  const s = (await c.db())['sessions/' + date];
  assert.equal(s.venue, 'Kallang');
  assert.deepEqual(s.changedFrom, { venue: 'MPSH' });
  await c.selectOption('#f-venue', 'MPSH');
  await tap(c, '[data-act="save"]');
  assert.equal((await c.db())['sessions/' + date].changedFrom, undefined, 'changing it back clears the note');
  await c.done();

  const m = await open('index.html?as=member');
  await m.evaluate(d => import('./js/store.js').then(x => x.db.doc('sessions/' + d).update({ venue: 'Kallang', changedFrom: { venue: 'MPSH' } })), date);
  await m.waitForTimeout(200);
  const note = await m.textContent('.changed');
  assert.match(note, /Now at Kallang field, not MPSH \(hall\)/);
  await m.done();
});

test('venues open in Maps, and trainings and events go into the calendar', async () => {
  const p = await open('index.html?as=member', { downloads: true });
  const href = await p.getAttribute('a.maplink', 'href');
  assert.match(href, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/);
  for (const k of ['[data-act="ics"][data-k^="t"]', '[data-act="ics"][data-k="ee1"]']) {
    const [dl] = await Promise.all([p.waitForEvent('download'), p.click(k)]);
    const ics = await readFile(await dl.path(), 'utf8');
    assert.match(dl.suggestedFilename(), /^smu-softball-\d{4}-\d{2}-\d{2}\.ics$/);
    assert.match(ics, /BEGIN:VEVENT[\s\S]*DTSTART:\d{8}T\d{6}Z[\s\S]*DTEND:\d{8}T\d{6}Z[\s\S]*SUMMARY:SMU Softball: /);
  }
  await p.done();
});

test('excos see who has not replied to a training and can copy their @usernames', async () => {
  const p = await open('coach.html?as=coach');
  const date = await p.evaluate(() => Object.values(window.__D).find(v => v && v.venue === 'MPSH' && v.published && (v.attendees || []).length).date);
  await p.evaluate(d => { location.hash = 'plan/' + d; }, date);
  await p.waitForTimeout(400);
  const summary = await p.textContent('details:has([data-act="copyAt"]) summary');
  assert.match(summary, /Who hasn't replied \(17\)/);
  await p.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await tap(p, 'details:has([data-act="copyAt"]) summary');
  await tap(p, '[data-act="copyAt"]');
  assert.match(await p.textContent('#toast'), /Copied 3 @mentions \(14 with no @username\)/);
  await p.done();
});

test('the site can be added to the home screen', async () => {
  const p = await open('index.html?as=member');
  const href = await p.getAttribute('link[rel="manifest"]', 'href');
  const res = await p.request.get(base + href);
  const m = await res.json();
  assert.equal(m.display, 'standalone');
  for (const icon of m.icons) assert.equal((await p.request.get(base + icon.src)).status(), 200, icon.src);
  await p.done();
});

test('coach marks who came to a past training, and the attendance stats count it', async () => {
  const p = await open('coach.html?as=coach');
  const past = await p.evaluate(() => window.__pastDate);
  await p.evaluate(d => { location.hash = 'plan/' + d; }, past);
  await p.waitForTimeout(400);
  assert.match(await p.textContent('.came-card'), /Not marked yet/);
  await tap(p, '[data-act="cameYes"]');
  let db = await p.db();
  assert.deepEqual([...db['sessions/' + past].came].sort(), ['m1', 'm3']);
  await tap(p, '[data-act="came"][data-id="m3"]');
  await tap(p, '[data-act="cameAll"]');
  await tap(p, '[data-act="came"][data-id="m2"]');
  db = await p.db();
  assert.deepEqual([...db['sessions/' + past].came].sort(), ['m1', 'm2']);
  assert.match(await p.textContent('.came-card'), /1 said yes but didn't come/);
  // Saving the plan keeps who came.
  await tap(p, '[data-act="save"]');
  assert.deepEqual([...(await p.db())['sessions/' + past].came].sort(), ['m1', 'm2']);

  await p.evaluate(() => { location.hash = 'members'; });
  await p.waitForTimeout(300);
  const text = await p.textContent('.stat-table');
  assert.match(text, /100% \(1\/1\)/, 'someone who came shows 100%');
  assert.match(await p.textContent('body'), /Most regular:/);
  await p.done();
});

test('logging in through the Telegram app: the button opens the bot, and the page carries on once it is confirmed', async () => {
  const p = await open('index.html?as=out');
  const href = await p.getAttribute('[data-act="alGo"]', 'href');
  assert.ok(href.startsWith('tg://resolve?domain=demo_bot&start=login_'), 'on a computer it opens the Telegram app');
  await p.route(u => u.href.startsWith('tg:'), r => r.abort());
  await p.evaluate(() => { const a = document.querySelector('[data-act="alGo"]'); a.removeAttribute('href'); a.click(); });
  await p.waitForTimeout(500);
  assert.match(await p.textContent('.banner'), /Log me in/);
  await p.evaluate(() => { window.__alOk = true; });
  await p.waitForTimeout(3800);
  assert.ok(await p.evaluate(() => window.__alChecks) >= 1, 'it checks');
  assert.match(await p.textContent('body'), /Hi Bella/, 'logged in');
  await p.done();
});

test('a linked member sees a loader, never the "Link your name" screen, while the page works out who they are', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 }, timezoneId: 'Asia/Singapore' });
  await ctx.addInitScript(() => {
    window.__seen = [];
    new MutationObserver(() => { const t = document.body && document.body.innerText; if (t) window.__seen.push(/Link your name/.test(t) ? 'link' : /Hi Bella/.test(t) ? 'home' : /Loading/.test(t) ? 'loader' : 'other'); })
      .observe(document, { childList: true, subtree: true, characterData: true });
  });
  const page = await ctx.newPage();
  await page.route(url => !url.href.startsWith(base), r => r.abort());
  await page.goto(base + 'index.html?as=member');
  await page.waitForTimeout(800);
  const seen = await page.evaluate(() => window.__seen);
  assert.ok(seen.includes('loader'), 'a loader shows first');
  assert.ok(!seen.includes('link'), 'the link screen never shows');
  assert.equal(seen.at(-1), 'home');
  await ctx.close();
});

test('coming late needs a time inside the training', async () => {
  const p = await open('index.html?as=member');
  const date = await p.getAttribute('[data-act="rsvp"][data-s="yes"]', 'data-date');
  await tap(p, `[data-act="rsvp"][data-date="${date}"][data-s="yes"]`);
  await tap(p, `[data-act="rsvp"][data-date="${date}"][data-s="late"]`);
  await p.fill('#rf-time', '10:00');
  await p.fill('#rf-reason', 'Class');
  await tap(p, '[data-act="rsSave"]');
  assert.match(await p.textContent('.rform'), /Pick a time in between/);
  assert.equal((await p.db())[`rsvps/${date}_m2`].status, 'yes', 'not saved');
  await p.fill('#rf-time', '16:00');
  await tap(p, '[data-act="rsSave"]');
  assert.equal((await p.db())[`rsvps/${date}_m2`].status, 'late');
  await p.done();
});

test('changing the date with unsaved changes keeps them, and never drops them on a day that has a plan', async () => {
  const p = await open('coach.html?as=coach');
  const db0 = await p.db();
  const planned = Object.keys(db0).filter(k => k.startsWith('sessions/')).map(k => k.slice(9)).sort();
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  let free = today; for (let i = 1; i < 40; i++) { free = new Date(Date.now() + 8 * 3600e3 + i * 864e5).toISOString().slice(0, 10); if (!planned.includes(free)) break; }
  const fri = Object.values(db0).find(v => v && v.venue === 'Kallang' && v.date > today).date;
  await p.evaluate(d => { location.hash = 'plan/' + d; }, fri);
  await p.waitForTimeout(400);
  await tap(p, '[data-act="details"]');
  await p.selectOption('#f-venue', 'Jurong');
  const other = planned.find(d => d !== fri && d > today);
  await p.fill('#f-date', other); await p.dispatchEvent('#f-date', 'change'); await p.waitForTimeout(150);
  assert.equal(await p.inputValue('#f-date'), fri, 'stays put when the other day has a plan');
  assert.equal(await p.inputValue('#f-venue'), 'Jurong', 'changes kept');
  await p.fill('#f-date', free); await p.dispatchEvent('#f-date', 'change'); await p.waitForTimeout(150);
  assert.equal(await p.inputValue('#f-venue'), 'Jurong', 'changes carried to the empty day');
  await tap(p, '[data-act="save"]');
  const db = await p.db();
  assert.equal(db['sessions/' + free].venue, 'Jurong');
  assert.equal(db['sessions/' + fri].venue, 'Kallang', 'the original day is untouched');
  await p.done();
});

test('members tab keeps the roster first, and club tools live in the Club tab', async () => {
  const p = await open('coach.html?as=coach#members', { width: 1280 });
  assert.equal(await p.$('#mf-name'), null, 'the add form is closed until asked for');
  assert.equal(await p.$('[data-act="backup"]'), null, 'backups are not on Members');
  await tap(p, '[data-act="mnew"]');
  await p.fill('#mf-name', 'Uma Rao');
  await tap(p, '[data-act="msave"]');
  assert.ok(Object.values(await p.db()).some(v => v && v.name === 'Uma Rao'), 'member added');
  assert.equal(await p.$('#mf-name'), null, 'the form closes after saving');
  await p.evaluate(() => { location.hash = 'club'; });
  await p.waitForTimeout(300);
  const text = await p.textContent('#app');
  for (const t of ['Excos', 'Club data', 'New term', 'Telegram usernames', 'Sign out']) assert.ok(text.includes(t), t + ' is in Club');
  await p.done();
});

test('on a phone the plan editor hides the tab bar, and a station rotation keeps its team columns', async () => {
  const p = await open('coach.html?as=coach', { width: 390 });
  const date = await p.evaluate(() => Object.values(window.__D).find(v => v && v.venue === 'MPSH' && v.published && v.date > new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)).date);
  await p.evaluate(d => { location.hash = 'plan/' + d; }, date);
  await p.waitForTimeout(400);
  assert.equal(await p.isVisible('nav.tabs'), false, 'tab bar hidden while editing');
  await tap(p, '[data-act="rebuild"]');
  assert.ok(await p.$('.blk .time'), 'an empty timeline is built in one tap');
  const rot = await p.$('.blk.rot');
  assert.ok(rot, 'MPSH plan has a station rotation');
  const cols = await rot.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  assert.equal(cols, 1, 'rotation block uses the full width');
  assert.ok(await p.$$eval('.blk.rot th', th => th.length) >= 3, 'round plus a column for each team');
  await p.evaluate(() => { location.hash = 'plan'; });
  await p.waitForTimeout(300);
  assert.equal(await p.isVisible('nav.tabs'), true, 'tab bar back on the calendar');
  await p.done();
});

test('member reply: one 3-way choice, and late or early can be switched inside the form', async () => {
  const p = await open('index.html?as=member');
  const date = await p.getAttribute('.hero [data-act="rsvp"][data-s="yes"]', 'data-date');
  assert.match(await p.textContent('.hero .hero-tag'), /Next training/);
  await tap(p, `.hero .rsvp [data-s="late"]`);
  await tap(p, '.rform [data-s="early"]');
  assert.equal(await p.getAttribute('.rform [data-s="early"]', 'aria-pressed'), 'true');
  await p.fill('#rf-time', '17:00');
  await p.fill('#rf-reason', 'Exam prep');
  await tap(p, '[data-act="rsSave"]');
  assert.equal((await p.db())[`rsvps/${date}_m2`].status, 'early');
  assert.equal(await p.getAttribute('.hero .rsvp .m', 'aria-pressed'), 'true', 'the middle choice stays filled');
  assert.match(await p.textContent('.hero .rsvp .m'), /Leaving early/);
  await p.done();
});

test('coach: clearer attendance filters, the exco picker and drills behind a button', async () => {
  const p = await open('coach.html?as=coach', { width: 1280 });
  const date = await p.evaluate(() => Object.values(window.__D).find(v => v && v.venue && v.published && v.date > new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10)).date);
  await p.evaluate(d => { location.hash = 'plan/' + d; }, date);
  await p.waitForTimeout(400);
  const seg = await p.textContent('[data-act="attF"][data-v="coming"]') + await p.textContent('[data-act="attF"][data-v="yes"]') + await p.textContent('[data-act="attF"][data-v="all"]');
  assert.match(seg, /Ticked.*Replied yes.*Everyone/s);
  await p.evaluate(() => { location.hash = 'club'; });
  await p.waitForTimeout(300);
  await p.selectOption('#ex-pick', 'tg:222');
  await p.waitForTimeout(150);
  await tap(p, '[data-act="exAdd"]');
  assert.ok((await p.db())['admins/tg:222'], 'a logged-in member was picked and made an exco');
  await p.evaluate(() => { location.hash = 'drills'; });
  await p.waitForTimeout(300);
  assert.equal(await p.$('#df-name'), null, 'the drill form is closed until asked for');
  await tap(p, '[data-act="dnew"]');
  await p.fill('#df-name', 'Bunting ladder');
  await tap(p, '[data-act="dsave"]');
  assert.ok(Object.values(await p.db()).some(v => v && v.name === 'Bunting ladder'), 'drill added');
  assert.equal(await p.$('#df-name'), null, 'the form closes after saving');
  await p.done();
});
