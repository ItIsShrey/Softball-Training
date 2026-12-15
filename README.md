# SMU Softball Planner

Two pages, hosted on Firebase:

- **`/` (member view)**: members log in with Telegram, get linked to their name once, then see upcoming trainings and reply "I'm coming", "Coming late", "Leaving early" or "Can't make it". They see their team, game position and batting spot once excos publish them.
- **`/coach` (coach and exco view)**: opens on a month calendar with planned days highlighted. Tap a day to view its plan or make one. Plan sessions from attendance and the drill library, balance teams by level and gender, set game lineups on a field or list view, manage members, and see replies with reasons and last-minute changes.

No build step. The pages are plain HTML and JavaScript that load the Firebase SDK from Google's CDN.

## One-time setup

1. **Create a Firebase project** at https://console.firebase.google.com (the free Spark plan is enough).
2. **Add a web app**: Project settings → Your apps → Web. Copy the `firebaseConfig` values into `public/js/firebase-config.js`.
3. **Turn on Authentication**: Authentication → Get started. No sign-in providers need to be on: logins come from the Telegram Worker below. Leave **Anonymous** and **Google** off.
4. **Create the database**: Firestore Database → Create database → production mode, region `asia-southeast1` (Singapore).
5. **Set the owner**: the owner is the only one who can add or remove excos. Put your code (`tg:<number>`, shown on your profile) in `owner` in `public/js/firebase-config.js` and in `isOwner()` in `firestore.rules`. The owner counts as an exco without an `admins` entry.
6. **Deploy**:
   ```sh
   npm install -g firebase-tools
   firebase login
   firebase use --add        # pick your project
   firebase deploy           # uploads the pages and the security rules
   ```
   The site is then live at `https://<project-id>.web.app`.
7. **Import the roster**: open `/coach`, log in, go to Members, and load the backup file (`members` and `drills` JSON) with **Import roster**.
8. **Link members**: add each member's Telegram @username on Members, one at a time or with **Paste a list**. They're linked automatically when they log in. Anyone without a match picks their name and an exco approves them under **New logins**.

## Telegram login

Telegram signs each login with your bot's token, and a small Cloudflare Worker (`worker/`) checks that signature and hands back a Firebase login. The token stays in Cloudflare.

1. **Create the bot**: in Telegram, message @BotFather → `/newbot` → pick a name and a username ending in `bot`. Keep the token private.
2. **Allow your site**: to @BotFather send `/setdomain`, pick the bot, enter `softball-training-a2e32.web.app`.
3. **Get a Firebase service account key**: Firebase console → ⚙️ Project settings → Service accounts → **Generate new private key**. A JSON file downloads. Don't commit it, and delete it once the secrets below are set.
4. **Deploy the Worker** (free Cloudflare account, no card):
   ```sh
   cd worker
   npx wrangler login
   npx wrangler secret put BOT_TOKEN              # paste the BotFather token
   npx wrangler secret put FIREBASE_CLIENT_EMAIL  # paste "client_email" from the JSON
   npx wrangler secret put FIREBASE_PRIVATE_KEY   # paste "private_key" from the JSON, including the BEGIN/END lines
   npx wrangler deploy
   ```
   It prints a URL like `https://softball-telegram-auth.<you>.workers.dev`.
5. **Turn it on in the site**: in `public/js/firebase-config.js` set `telegram.bot` to the bot username (no @) and `telegram.authUrl` to the Worker URL plus `/auth/telegram`. Run `firebase deploy` again.

### Logging in through the Telegram app

The login screen's main button, **Open Telegram to log in**, opens the bot in the Telegram app (phone or computer) with a one-off code. The person taps Start, then **✅ Log me in**, and the page logs them in by itself, with no login window or phone number. The bot checks they're in the club group first, as a normal login does. Codes last 10 minutes and work once. The page also keeps a key that never goes through Telegram, so seeing someone's link isn't enough to use it. Codes are kept in the `loginCodes` collection, which only the Worker uses. Telegram's own login window is still there under "Or log in with Telegram's login window".

### Club group only

Set `GROUP_CHAT_ID` in `worker/wrangler.toml` to the club's Telegram group ID and add the bot to that group. Then only people in the group can log in. `ALWAYS_ALLOW` lists Telegram IDs that can always log in (the owner), so a wrong group ID can't lock you out. Run `npx wrangler deploy` after changing either.

To find a group's ID, open the group in Telegram Web (web.telegram.org/a): the address ends in `#-100…`, and that number, minus sign included, is the ID.

### Exco alerts for last-minute changes

Set `EXCO_CHAT_ID` in `worker/wrangler.toml` to the excos' Telegram chat ID and add the bot to that chat, then `npx wrangler deploy`. When a member changes their reply in the 6 hours before a training (coming late, leaving early, or a yes turned into a no), the bot posts it there with their reason. The coach view also shows these under **Last-minute changes** on the calendar.

### Posting trainings to the group

In the coach view, a training that's saved with "Members can see this training" ticked has a **Post to the Telegram group** button. The bot posts the date, time and venue with a "Reply in the app" button. It posts to `ANNOUNCE_CHAT_ID`, or to `GROUP_CHAT_ID` when that's empty, so add the bot to that chat. Only excos can post: the Worker checks the Firebase login and the `admins` list.

How it works for people:
- **Members** tap "Log in with Telegram". If an exco recorded their @username they're in straight away; otherwise they pick their name once and an exco approves it.
- **Excos** log in on the same page as members. Their code (`tg:<number>`) is on their profile, under **Joining the exco?**. The owner pastes it under Club, then Excos, and they get a Coach view button.


### Replying from the group post

Posts from the bot have **✅ I'm coming** and **❌ Can't make it** buttons (for events, I'm going / Can't make it). A tap saves the reply straight away and updates the tally on the post; only the person who tapped sees the confirmation. It works for anyone who has logged in to the app once and linked their name. The bot applies the same checks as the app: replies close 3 hours after a training starts (or when an event ends), and last-minute changes alert the exco chat.

Anything that needs a reason carries on in a private chat with the bot, so the reason never shows in the group: changing from coming to can't, and the **⏰ Late, leaving early or a reason** button (the bot asks which, then the time and reason; "4:15pm class until 4" in one message works too). The reason is saved privately, as in the app. Logging in to the app lets the bot message people; for anyone it can't message yet, the tap opens a chat with the bot and carries on there. `/cancel` drops a half-finished answer, and an unanswered question is forgotten after a day (kept in the `tgChats` collection, which only the Worker uses).

Posting something also points the bot's button taps at the Worker (Telegram's `setWebhook`), so there's nothing to set up. Because of that, the bot no longer answers `getUpdates`. To find a chat's ID, add the bot to the chat and send `/chatid`.
## Deploy on merge

`.github/workflows/deploy.yml` puts the site live whenever something is merged into `main`. It needs one GitHub secret, `FIREBASE_SERVICE_ACCOUNT`: the whole service account JSON from step 3 of Telegram login (or a new key from the same page). Add it on GitHub under Settings → Secrets and variables → Actions → New repository secret, or from the repo folder:

```sh
gh secret set FIREBASE_SERVICE_ACCOUNT < path/to/key.json
```

Until the secret is added, the deploy is skipped with a warning instead of failing.

Every pull request also runs two checks: **Code check** (syntax errors in the pages and the Worker) and **Rules tests** (below). To stop anything merging until both pass: Settings → Branches → Add rule for `main` → tick **Require status checks to pass before merging** → pick `code` and `rules`.

`.github/workflows/deploy-backend.yml` does the same for the rest: when a change to `firestore.rules` is merged it deploys the rules, and when a change under `worker/` is merged it deploys the Worker. You can also run it by hand from the Actions tab (Deploy rules and Worker → Run workflow), which deploys both. Each part is skipped with a warning until it has what it needs:

- **Rules** use the same `FIREBASE_SERVICE_ACCOUNT` secret, but that account needs two more roles. In Google Cloud → IAM (project softball-training-a2e32), edit the `github-action-…` service account and add **Firebase Rules Admin** and **Service Usage Consumer**.
- **Worker** needs two more secrets. `CLOUDFLARE_API_TOKEN`: Cloudflare → My Profile → API Tokens → Create Token → the **Edit Cloudflare Workers** template. `CLOUDFLARE_ACCOUNT_ID`: on the Workers & Pages overview page. The Worker's own secrets (bot token, Firebase key) stay in Cloudflare and aren't touched by a deploy.

Until then, deploy by hand: `firebase deploy --only firestore:rules` for rules, and `npx wrangler deploy` in `worker/` for the Worker.

## Handing over the club

The owner (the only one who can add or remove excos) is set in two places. To hand over, put the new owner's code (`tg:<number>`, on their profile) in both, then merge and run `firebase deploy --only firestore:rules`:
- `owner` in `public/js/firebase-config.js`
- `isOwner()` in `firestore.rules`

Also change `ALWAYS_ALLOW` in `worker/wrangler.toml` to the new owner's number and run `npx wrangler deploy`.

## Rules tests

`tests/rules.test.js` checks `firestore.rules` against the Firestore emulator. GitHub runs it on every pull request. To run it yourself (needs Java 11 or newer):

```sh
cd tests
npm install
npm test
```

The tests use a fake project, so they never touch the real database or its daily limits.


## Page tests

`tests/pages` opens the member and coach pages in a headless browser with made-up data (`fake-store.js` stands in for Firebase) and clicks through replying, events, planning, removing members, backups and a new term. They run on every PR as part of the `code` check. To run them yourself: `cd tests/pages`, `npm ci`, `npx playwright install chromium`, `npm test`.

If you add something to `public/js/store.js` that the pages use, add a matching stand-in to `fake-store.js`.
## Running a training

1. In `/coach`, pick the date. Tick **Members can see this training and reply** and press **Save plan**. The training now shows on the member page.
2. Replies show in Attendance: ✓ coming, L coming late, E leaving early, ✕ can't make it. **Late, leaving early and reasons** lists who and why, and a button ticks everyone who's coming.
3. Build the plan and teams. When you're ready, tick **Show teams and game lineups to members** and save again.

## Weekly trainings

On the coach calendar, **Weekly trainings → Fill in the next weeks** adds trainings for your usual days (Wed at MPSH and Fri at Kallang to start with; change the days, venues and times as needed) for the next 1 to 12 weeks. Each gets the usual plan for its venue, and days that already have a plan are left alone. The days you pick are remembered on that phone or computer. Post each training to the group from its plan when you're ready.

## Who came and attendance

After a training, open it from the calendar (**Mark who came**) and tick who turned up; it saves as you go. **Everyone who said yes came** ticks everyone who replied yes, then untick anyone who didn't show. Members → **Attendance** shows each member's attendance over the last 4 weeks or 3 months, counting only trainings where someone marked who came, plus no-shows (said yes, didn't come), late or early, and how often they replied.

## Tournaments, friendlies and socials

On the Plan tab, pick a day and tap **+ Add a tournament, friendly or social**. Give it a title, time, place, and optionally a cost and details. Tick **Members can see this event and reply** to post it. Members see it in their list with the trainings and tap I'm going or Can't make it; replies close when the event ends. Open the event again to see who's going and who hasn't replied (with a button to copy their @usernames), or to post it to the Telegram group. Deleting an event deletes its replies too.

## On members' phones

- **Add to home screen:** the site has an app icon, so members can add it to their home screen and open it like an app. Android shows an "Add to home screen" button under Profile; on iPhone it's Share, then Add to Home Screen.
- **Changed:** if an exco changes the date, time or place of a posted training or event, members see a "Changed" note with the old and new details. Changing it back removes the note.
- **Maps and calendar:** tapping a venue opens Google Maps, and "Add to calendar" saves the training or event to the phone's calendar. The map searches are set in `MAPQ` at the top of `public/js/member.js`.
- **Who hasn't replied:** in a posted training's Attendance, excos can see who hasn't replied and copy their @usernames to chase them in the group.

## Backups and a new term

On the Club tab, **Club data** has **Download backup**, which saves every member, drill, plan, event and reply to one file. The free plan keeps no backups, so download one now and then. **Load a backup** puts the records from a file back; it replaces records with the same name and deletes nothing.

At the start of a semester, open **New term** on the Club tab, tick everyone who has left and tap **Back up and remove**. A backup downloads first, then they're removed together with their Telegram link, @username and photo, so they can no longer log in. Their past replies stay. Then add the new members or import the roster.

When someone logs in and picks their name, the bot tells the exco chat so they can approve it under New logins.

## Security

`firestore.rules` controls access:
- Only Telegram logins get anything. With `GROUP_CHAT_ID` set, only club group members can log in.
- A new login can read the list of names, to find their own. Trainings and replies need a login linked to a name.
- Levels, genders and drills are visible to excos only. Only the owner adds or removes excos.
- A login only counts as linked while its member is still on the roster, so removing a member cuts off their access even if an old link is left behind.
- Members can only reply for themselves. Coming late, leaving early, or changing a yes to a no needs a reason. Reasons and times are stored apart from the reply (`rsvpNotes`), so only that member and the excos can read them.
- Replies close 3 hours after a training starts.
- The site sends a Content-Security-Policy and other security headers (`firebase.json`). If you add a new outside service (a script, font or API), add its address there too or the browser will block it.
- The Worker rate-limits login, alert and post requests per visitor (`worker/wrangler.toml`).
- Profile photos are small images kept in the database (no Firebase Storage, so no paid plan). Members change only their own; a member's Telegram photo is used until they pick one.
- Don't put anything sensitive in a training plan.

## Files

```
public/index.html          member view (code in public/js/member.js)
public/coach.html          coach and exco view (code in public/js/coach.js)
public/css/app.css         shared styles (light and dark)
public/js/store.js         Firebase setup and a small database wrapper
public/js/firebase-config.js   your project's config, Telegram settings and the owner
worker/                    Cloudflare Worker for Telegram login and exco alerts
firestore.rules            database security rules
tests/                     rules tests (Firestore emulator)
.github/workflows/         deploy on merge, rules tests on pull requests
firebase.json              hosting, rules and emulator config
```
