// Member view (index.html).
import { db, auth, configured, currentUser, logOut, telegramEnabled, signInTelegram, mountTelegramButton, startAppLogin, checkAppLogin, telegramProfile, notifyExcos, notifyLinkRequest } from './store.js';
import { avatar, shrinkPhoto, safePhoto } from './ui.js';

const VENUES={MPSH:'MPSH (hall)',Kallang:'Kallang field',Jurong:'Jurong field'};
// What "Open in Maps" searches for each training venue. Change these if the pin lands in the wrong place.
const MAPQ={MPSH:'SMU Multi-Purpose Hall, Singapore',Kallang:'Kallang Field, Singapore',Jurong:'Jurong West Stadium, Singapore'};
const mapUrl=q=>'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(q);
const TEAM=['A','B','C'];
const POSNAME={P:'Pitcher',C:'Catcher','1B':'First base','2B':'Second base',SS:'Shortstop','3B':'Third base',LF:'Left field',CF:'Centre field',RF:'Right field',R:'Rover'};
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const toMin=t=>{const[h,m]=String(t||'0:0').split(':').map(Number);return (h||0)*60+(m||0)};
const fmt=m=>{const h=Math.floor(m/60),mm=((m%60)+60)%60;return (((h+11)%12)+1)+':'+String(mm).padStart(2,'0')};
// "9:00am–12:00pm", or "7:00–9:30pm" when both ends share am or pm.
const span=(a,b)=>{const ap=t=>toMin(t)%1440<720?'am':'pm',x=ap(a),y=ap(b);return fmt(toMin(a))+(x===y?'':x)+'–'+fmt(toMin(b))+y};
const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const pretty=s=>new Date(s+'T12:00:00Z').toLocaleDateString('en-SG',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});
// Trainings are in Singapore, so "today" and start times are Singapore time whatever the phone is set to.
const dpart=(s,k)=>new Date(s+'T12:00:00Z').toLocaleDateString('en-SG',{[k]:k==='day'?'numeric':'short',timeZone:'UTC'});
const whenLabel=d=>{const n=Math.round((Date.parse(d)-Date.parse(sgToday()))/864e5);return n<=0?'Today':n===1?'Tomorrow':n<7?new Date(d+'T12:00:00Z').toLocaleDateString('en-SG',{weekday:'long',timeZone:'UTC'}):'In '+n+' days'};
const sgToday=()=>new Date(Date.now()+8*3600e3).toISOString().slice(0,10);
const blockMin=b=>b.kind==='rotation'?(+b.per||0)*(b.stations||[]).length:(+b.minutes||0);
const ordinal=n=>n+(['th','st','nd','rd'][(n%100-20)%10]||['th','st','nd','rd'][n%100]||'th');
const firstName=n=>{n=String(n||'');if(n.includes(','))return n.split(',')[1].trim();return n};
const norm=s=>String(s).toLowerCase().replace(/[^\p{L}\p{N}\s]/gu,'').replace(/\s+/g,' ').trim();

const NEXT=new URLSearchParams(location.search).get('next');
const M={status:'loading',gotSessions:false,notes:{},photos:{},photosLoaded:false,admin:false,showProfile:false,req:null,uid:null,me:null,roster:{},sessions:[],rsvps:{},events:[],evReplies:{},q:'',pick:null,err:'',busy:false,open:{},form:null};
function copyText(txt){const done=()=>toast('Code copied');
  const fallback=()=>{const ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();let ok=false;try{ok=document.execCommand('copy')}catch(e){}ta.remove();ok?done():toast("Couldn't copy. Press and hold the code to copy it.")};
  try{navigator.clipboard.writeText(txt).then(done,fallback)}catch(e){fallback()}}
let toastT;
function toast(msg){const el=$('#toast');el.textContent=msg;el.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>el.hidden=true,2600)}

function render(){
  const app=$('#app');
  const a=document.activeElement,fid=a&&a.id;let sel=null;
  try{if(a&&'selectionStart' in a)sel=[a.selectionStart,a.selectionEnd]}catch(e){}
  if(M.status==='noconfig')app.innerHTML=`<section class="card"><h2>Not set up yet</h2><p class="muted">The club hasn't connected this page to its database yet.</p></section>`;
  else if(M.status==='loading')app.innerHTML=LOADER;
  else if(M.status==='error')app.innerHTML=`<section class="card"><h2>Can't load trainings</h2><p class="muted">Check your connection and reload the page.</p></section>`;
  else if(M.status==='tglogin'){app.innerHTML=tgLoginHTML();mountTelegramButton(document.getElementById('tg-login'),onTelegram)}
  else if(M.status==='login')app.innerHTML=loginHTML();
  else app.innerHTML=homeHTML();
  if(fid){const el=document.getElementById(fid);if(el&&el!==document.activeElement){el.focus({preventScroll:true});try{if(sel&&sel[0]!=null)el.setSelectionRange(sel[0],sel[1])}catch(e){}}}
}

// Logging in through the Telegram app (see startAppLogin): a code is fetched when the login screen shows, the button
// opens the bot with it, and the page checks every few seconds until they tap "Log me in" in Telegram.
const PHONE=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
let AL=null,alBusy=false,alTimer=0;
const TGICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M21 4 3 11l6 2 2 6 3-4 5 4z"/><path d="m9 13 8-6"/></svg>';
async function alPrepare(){if(AL||alBusy)return;alBusy=true;
  // If the Worker can't be reached, stop and offer a retry rather than asking again on every redraw.
  try{AL={...await startAppLogin(),until:0}}catch(e){AL={failed:true}}
  alBusy=false;if(M.status==='tglogin')render()}
function alPoll(){clearTimeout(alTimer);if(!AL||AL.failed||!AL.until||M.status!=='tglogin')return;
  if(Date.now()>AL.until){AL=null;M.err='The login link timed out. Tap the button again.';render();alPrepare();return}
  alTimer=setTimeout(async()=>{if(!AL||M.status!=='tglogin')return;
    try{const u=await checkAppLogin(AL);if(u){AL=null;M.status='loading';render();await afterAuth(u);return}}
    catch(e){if(e.message==='expired'){AL=null;M.err='The login link expired. Tap the button again.';render();alPrepare();return}}
    alPoll()},document.hidden?6000:3000)}
// Back from Telegram: check straight away.
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&AL&&AL.until)alPoll()});
function tgLoginHTML(){
  if(!AL)alPrepare();
  const waiting=AL&&AL.until;
  const btn=AL&&AL.failed?`<button class="primary tg-app" data-act="alRetry">Couldn't reach Telegram. Try again</button>`:AL?`<a class="btnlink tg-app" data-act="alGo" href="${esc(PHONE?AL.web:AL.app)}"${PHONE?'':' rel="noopener"'}>${TGICON}Log in with Telegram</a>`:`<button class="primary tg-app" disabled>Getting ready…</button>`;
  const steps=['Telegram opens a chat with the club bot.','Tap <b>Start</b>, then <b>Log me in</b>.','Come back here. You\'re in by yourself.'];
  return `<section class="card login hero">
    <div class="hero-h"><span class="hero-tag">${NEXT==='coach'?'Coach view':'Welcome'}</span><h1 class="hero-date">${NEXT==='coach'?'Log in to the planner':'Log in'}</h1>
      <p class="hero-sub">Reply to trainings, see your team and position, all in one place.</p></div>
    <div class="row">${btn}</div>
    ${waiting?`<div class="banner">In Telegram, tap <b>Start</b>, then <b>✅ Log me in</b>. This page carries on by itself.${PHONE?'':` Telegram didn't open? <a href="${esc(AL.web)}" target="_blank" rel="noopener">Open it in the browser</a>.`}</div>`
      :`<ol class="steps">${steps.map(x=>`<li><span>${x}</span></li>`).join('')}</ol>`}
    ${M.err?`<div class="banner bad">${esc(M.err)}</div>`:''}
    <p class="small muted" style="margin:0;text-align:center">Only members of the club Telegram group can log in.</p>
    <details class="tg-alt"><summary class="small muted">Telegram didn't open? Use the login window</summary><div id="tg-login" style="min-height:48px;margin-top:8px"></div></details></section>`;
}
async function onTelegram(user){
  M.status='loading';render();
  try{const u=await signInTelegram(user);await afterAuth(u)}
  catch(e){M.err=e&&e.message==='not_in_group'?"This page is for SMU Softball members. Log in with the Telegram account you use in the club group, or ask an exco to add you to the group.":"Telegram login didn't go through. Try again.";M.status='tglogin'}
  render();
}
function loginHTML(){
  const names=Object.entries(M.roster).sort((a,b)=>a[1].localeCompare(b[1]));
  const q=norm(M.q);
  const hits=q?names.filter(([,n])=>norm(n).includes(q)).slice(0,8):[];
  const picked=M.pick&&M.roster[M.pick];
  if(M.req){const n=M.roster[M.req.memberId]||'';
    return `<section class="card"><h2>Waiting for an exco</h2><p class="muted" style="margin:0">You asked to be linked as <b>${esc(n)}</b>. An exco will confirm it, and this page will update by itself. You only do this once.</p>
      <div class="row"><button class="ghost" data-act="cancelReq">That's not my name</button></div></section>${profileHTML()}`}
  return `<section class="card"><h2>Who are you?</h2>
    <p class="muted" style="margin:0">One last step: find your name on the team list. An exco will confirm it's you, and you only do this once.</p>
    ${picked?`<div class="who"><button aria-pressed="true" data-act="unpick">${esc(picked)} <span class="small" style="float:right;opacity:.8">Change</span></button></div>
      ${M.err?`<div class="banner bad">${esc(M.err)}</div>`:''}
      <button class="primary" data-act="request" style="padding:12px;font-size:16px"${M.busy?' disabled':''}>${M.busy?'Sending…':"That's me"}</button>`
    :`<label class="f">Your name<input class="big" id="q" data-input="q" value="${esc(M.q)}" placeholder="Start typing your name" autocomplete="off"></label>
      <div class="who">${hits.map(([id,n])=>`<button data-act="pick" data-id="${esc(id)}">${esc(n)}</button>`).join('')||(q?'<p class="small muted" style="margin:0">No one by that name. Ask an exco to add you.</p>':'')}</div>`}
    ${M.admin?'<div class="row"><button class="ghost" data-act="skip">Skip for now</button></div>':''}
  </section>${profileHTML()}`;
}

const meAv=size=>avatar(M.roster[M.me]||'?',M.photos[M.me],size,M.me||'');
const ICON={pin:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-5.6 7-11.5a7 7 0 1 0-14 0C5 15.4 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  cal:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
  clock:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  cost:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg>'};
// "Add to Home Screen": Android and desktop Chrome offer a prompt we can show on a button; iPhones need the Share menu.
let installPrompt=null;
addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;render()});
addEventListener('appinstalled',()=>{installPrompt=null;toast('Added to your home screen');render()});
const standalone=()=>matchMedia('(display-mode: standalone)').matches||navigator.standalone===true;
function installHTML(){
  if(standalone())return '';
  const ios=/iPhone|iPad|iPod/.test(navigator.userAgent);
  if(!installPrompt&&!ios)return '';
  return `<div style="display:grid;gap:6px"><span class="eyebrow">Get the app</span>
    ${installPrompt?`<div class="row"><button data-act="install">Add to home screen</button><span class="small muted">Opens like an app, no app store needed.</span></div>`
      :`<span class="small muted">In Safari, tap the Share button, then <b>Add to Home Screen</b>. It opens like an app.</span>`}</div>`;
}
const calBtn=k=>`<button class="ghost small cal-btn" data-act="ics" data-k="${esc(k)}" aria-label="Add to calendar">${ICON.cal}Calendar</button>`;
function profileHTML(){
  const photo=M.me&&safePhoto(M.photos[M.me]);
  return `<section class="card"><h2>Your profile</h2>
    ${M.me?`<div class="prof">${meAv(64)}<div style="display:grid;gap:8px;min-width:0"><div class="nm">${esc(M.roster[M.me]||'')}</div>
      <div class="photo-btns"><label class="btnlink" style="background:var(--surface);color:var(--ink);border:1px solid var(--line2)">${photo?'Change photo':'Add a photo'}<input type="file" accept="image/*" data-photo></label>${photo?'<button class="ghost" data-act="photoRemove">Remove</button>':''}</div></div></div>
      ${M.photoErr?`<div class="banner bad">${esc(M.photoErr)}</div>`:''}`:''}
    ${(()=>{const box=`<div class="codebox"><code>${esc(M.uid||'')}</code><button data-act="copyCode">Copy</button></div>`;
      return M.admin?`<div style="display:grid;gap:6px"><span class="eyebrow">Your code</span>${box}<span class="small muted">You're an exco, so you can open the coach view.</span></div>`
        :`<details><summary class="small">Joining the exco?</summary><div style="display:grid;gap:6px;margin-top:8px"><span class="small muted">Send this code to the club owner so they can give you access to the planner.</span>${box}</div></details>`})()}
    ${installHTML()}
    <div class="row">${M.me?'<button class="ghost" data-act="switch">Not you? Unlink this name</button>':'<button class="ghost" data-act="logout">Log out</button>'}</div></section>`;
}
function myRsvp(date){const r=(M.rsvps[date]||{})[M.me];return r?{...r,...(M.notes[date]||{})}:null}
const CHECK='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
// Who's coming: faces, a bar (coming / can't / no reply yet) and the full list when opened. Nothing in gold at zero.
function turnoutHTML(key,yes,no,label,chipNote){
  const total=Object.keys(M.roster).length,none=Math.max(0,total-yes.length-no);
  const pc=n=>total?Math.round(n*100/total):0;
  const line=!yes.length&&!no?'<span class="muted">Nobody has replied yet</span>'
    :`<span><b>${yes.length} ${label}</b>${chipNote.extra||''} · ${no} can't${none?` · ${none} haven't replied`:''}</span>`;
  return `<details class="turnout"${M.open[key]?' open':''} data-open="${esc(key)}"><summary><span class="going">${yes.length?`<span class="av-stack">${yes.slice(0,5).map(id=>avatar(M.roster[id],M.photos[id],28,id)).join('')}${yes.length>5?`<span class="av-more">+${yes.length-5}</span>`:''}</span>`:''}${line}</span>${total&&(yes.length||no)?`<span class="tbar" aria-hidden="true"><i class="g" style="width:${pc(yes.length)}%"></i><i class="b" style="width:${pc(no)}%"></i></span>`:''}</summary>
    <div class="going-list">${yes.map(id=>`<span class="chip">${avatar(M.roster[id],M.photos[id],24,id)}${esc(firstName(M.roster[id]))}${chipNote.of?chipNote.of(id):''}</span>`).join('')||'<span class="muted small">Nobody yet</span>'}</div></details>`;
}
// The top of a card: a big navy header for the next training, otherwise a date tile row.
function headHTML({hero,date,tag,title,heroTitle,meta,pill,cal}){
  if(hero)return `<div class="hero-h"><div class="hero-top"><span class="hero-tag">${tag}</span>${cal}</div>
    <div class="hero-date">${heroTitle||esc(pretty(date))}</div><div class="tr-meta">${meta}</div></div>`;
  return `<div class="tr"><div class="dtile" aria-hidden="true"><span class="dw">${esc(dpart(date,'weekday'))}</span><span class="dn">${esc(dpart(date,'day'))}</span><span class="dm">${esc(dpart(date,'month'))}</span></div>
    <div style="min-width:0">${tag?`<span class="tr-tag">${tag}</span>`:''}<div class="tr-title">${title}</div><div class="tr-meta">${meta}</div></div>${pill}</div>`;
}
// Later trainings and events you've already replied to fold down to one line; tap to open them again.
function cardHTML(cls,key,fold,head,body){
  if(!fold)return `<section class="card ${cls}">${head}${body}</section>`;
  return `<section class="card ${cls} foldcard"><details${M.open[key]?' open':''} data-open="${esc(key)}"><summary>${head}</summary><div class="fold-body">${body}</div></details></section>`;
}
function trainingHTML(x,hero){
  const start=toMin(x.start),end=toMin(x.end);
  const rv=M.rsvps[x.date]||{};const yes=Object.keys(rv).filter(id=>rv[id].going&&M.roster[id]);const no=Object.keys(rv).filter(id=>!rv[id].going).length;
  const late=yes.filter(id=>rv[id].status!=='yes').length;
  const yesSorted=[...yes].sort((a,b)=>firstName(M.roster[a]).localeCompare(firstName(M.roster[b])));
  const mine=myRsvp(x.date),st=mine&&mine.status;
  const shut=closed(x.date);
  const f=!shut&&M.form&&M.form.date===x.date?M.form:null;
  const team=x.teamsVisible&&(x.attendees||[]).includes(M.me)?(x.teams||{})[M.me]:null;
  let teamBox='';
  if(x.teamsVisible){
    if(team==null)teamBox=st==='no'?'':`<div class="myteam plain"><span class="muted">Teams are out, and you're not on the list for this one. Tell an exco if you're coming.</span></div>`;
    else{
      const mates=(x.attendees||[]).filter(id=>(x.teams||{})[id]===team&&id!==M.me&&M.roster[id]).map(id=>[id,M.roster[id]]).sort((a,b)=>a[1].localeCompare(b[1]));
      const hasGame=(x.blocks||[]).some(b=>b.category==='game');
      const lu=hasGame&&x.lineups&&x.lineups[String(team)];
      let game='';
      if(lu){const k=Object.keys(lu.slots||{}).find(s=>lu.slots[s]===M.me);
        const order=(lu.order&&lu.order.length?lu.order:Object.values(lu.slots||{}));const bat=order.indexOf(M.me);
        game=k?`<div>Game: <b>${esc(POSNAME[k]||k)}</b>${bat>=0?`, batting <b>${ordinal(bat+1)}</b>`:''}</div>`:`<div class="muted">Game: you start on the bench.</div>`}
      teamBox=`<div class="myteam t${team}"><div class="tname">You're in Team ${TEAM[team]}</div>${game}
        <div class="going-list">${mates.map(([id,n])=>`<span class="chip">${avatar(n,M.photos[id],24,id)}${esc(firstName(n))}</span>`).join('')||'<span class="muted small">No teammates yet</span>'}</div></div>`;
    }
  }
  let t=start;
  const rows=(x.blocks||[]).map(b=>{const s=t;t+=blockMin(b);
    let what=esc(b.name);
    if(b.kind==='rotation'&&(b.stations||[]).length){
      if(team!=null){const n=b.stations.length;what+=`<div class="small muted">${b.stations.map((_,r)=>`${fmt(s+r*b.per)} ${esc(b.stations[(team+r)%n])}`).join('<br>')}</div>`}
      else what+=`<div class="small muted">${b.stations.map(esc).join(', ')}</div>`}
    return `<div class="plan-row"><span class="time">${fmt(s)}–${fmt(t)}</span><span>${what}</span></div>`}).join('');
  const fold=!hero&&!!st&&!f&&!x.changedFrom,shutFold=fold&&!M.open['c'+x.date];
  const place=esc(VENUES[x.venue]||x.venue);
  // A folded card's header is the tap target that opens it, so it holds no link until it's open.
  const meta=`${shutFold?`<span>${ICON.pin}${place}</span>`:`<a class="maplink" href="${esc(mapUrl(MAPQ[x.venue]||((VENUES[x.venue]||x.venue)+', Singapore')))}" target="_blank" rel="noopener">${ICON.pin}${place}</a>`}<span>${ICON.clock}<i class="nw">${fmt(start)}–${fmt(end)}pm</i></span>`;
  const pill=st?`<span class="pill ${st==='no'?'bad':st==='yes'?'good':'warn'}">${esc(STATUS[st])}</span>`:'<span class="pill">No reply yet</span>';
  const head=headHTML({hero,date:x.date,tag:hero?'Training · '+esc(whenLabel(x.date)):'Training',title:esc(whenLabel(x.date)),meta,pill,cal:shut?'':calBtn('t'+x.date)});
  const le=st==='late'||st==='early';
  const reply=shut?`<div class="mynote">Replies are closed for this training.${st?` You said: <b>${esc(STATUS[st])}</b>.`:''}</div>`
    :`<div class="rsvp r3" role="group" aria-label="Are you coming?">
      <button class="y" data-act="rsvp" data-date="${x.date}" data-s="yes" aria-pressed="${st==='yes'}">${st==='yes'?CHECK:''}Coming</button>
      <button class="m" data-act="rsvp" data-date="${x.date}" data-s="${st==='early'?'early':'late'}" aria-pressed="${le}">${st==='late'?'Coming late':st==='early'?'Leaving early':'Late / early'}</button>
      <button class="n" data-act="rsvp" data-date="${x.date}" data-s="no" aria-pressed="${st==='no'}">Can't</button></div>
    ${f?replyFormHTML(x,f):mine&&(mine.reason||mine.time)&&st!=='yes'?`<div class="mynote">${esc(STATUS[st])}${mine.time?`, ${st==='late'?'arriving':'leaving'} ${fmt(toMin(mine.time))}`:''}${mine.reason?` · ${esc(mine.reason)}`:''} <button class="ghost" data-act="rsvp" data-date="${x.date}" data-s="${st}" style="padding:2px 8px;font-size:13px">Change</button></div>`:''}`;
  const body=`${changedHTML(x,v=>VENUES[v]||v)}${teamBox}${reply}
    ${turnoutHTML(x.date,yesSorted,no,'coming',{extra:late?` (${late} late or early)`:'',of:id=>rv[id].status==='late'?' <span class="muted">· late</span>':rv[id].status==='early'?' <span class="muted">· leaves early</span>':''})}
    ${!hero&&!shut?`<div class="card-foot">${calBtn('t'+x.date)}</div>`:''}
    ${rows?`<details><summary>Training plan</summary><div>${rows}</div></details>`:''}`;
  return cardHTML(hero?'hero':'','c'+x.date,fold,head,body);
}

const STATUS={yes:'Coming',late:'Coming late',early:'Leaving early',no:"Can't make it"};
// Asks for a reason when coming late, leaving early, or changing a yes to a no.
function replyFormHTML(x,f){
  const top=f.status==='no'?'<b>Changing to a no</b>'
    :`<div class="seg" role="group" aria-label="Coming late or leaving early?"><button data-act="rsvp" data-date="${x.date}" data-s="late" aria-pressed="${f.status==='late'}">Coming late</button><button data-act="rsvp" data-date="${x.date}" data-s="early" aria-pressed="${f.status==='early'}">Leaving early</button></div>`;
  return `<div class="rform">${top}
    <div class="g">${f.status==='no'?'':`<label class="f">${f.status==='late'?'Arriving at':'Leaving at'}<input type="time" id="rf-time" data-input="form.time" value="${esc(f.time||'')}" step="300"></label>`}
      <label class="f" style="${f.status==='no'?'grid-column:1/-1':''}">Reason<input id="rf-reason" data-input="form.reason" value="${esc(f.reason||'')}" maxlength="200" placeholder="${f.status==='no'?'e.g. fell sick':'e.g. class until 4'}" autocomplete="off"></label></div>
    ${M.err?`<div class="banner bad">${esc(M.err)}</div>`:''}
    <div class="row"><button class="primary" data-act="rsSave"${M.busy?' disabled':''}>${M.busy?'Saving…':'Save'}</button><button class="ghost" data-act="rsCancel">Cancel</button></div></div>`;
}
function startsAt(date){const x=M.sessions.find(s=>s.date===date);return Date.parse(date+'T'+((x&&x.start)||'15:30')+':00+08:00')}
// Replies close 3 hours after the start (the database enforces this too).
const closed=date=>Date.now()>startsAt(date)+3*3600e3;

// Shown when an exco changes the date, time or place after posting, so nobody turns up at the old one.
function changedHTML(x,place){
  const c=x.changedFrom;if(!c||typeof c!=='object')return '';
  const out=[];
  if('date' in c&&c.date!==x.date)out.push(`Moved to <b>${esc(pretty(x.date))}</b> (was ${esc(pretty(c.date))})`);
  if(('start' in c&&c.start!==x.start)||('end' in c&&c.end!==x.end))out.push(`New time <b>${span(x.start,x.end)}</b> (was ${span(c.start||x.start,c.end||x.end)})`);
  if('venue' in c&&c.venue!==x.venue)out.push(`Now at <b>${esc(place(x.venue)||'a new place')}</b>${c.venue?`, not ${esc(place(c.venue))}`:''}`);
  return out.length?`<div class="changed" role="status"><span class="pill warn">Changed</span><span>${out.join('<br>')}</span></div>`:'';
}
// A calendar file for a training or event, which phones open in their calendar app. Times are Singapore time.
function icsFile(k){
  const t=k[0]==='t'?M.sessions.find(x=>x.date===k.slice(1)):M.events.find(x=>x.id===k.slice(1));if(!t)return null;
  const ev=k[0]==='e',start=t.start||'15:30',end=t.end||'18:00';
  const at=(d,hm)=>new Date(Date.parse(d+'T'+hm+':00+08:00')).toISOString().replace(/[-:]/g,'').replace(/\.\d+/,'');
  const endMs=Date.parse(t.date+'T'+end+':00+08:00')+(end<=start?864e5:0);
  const line=v=>String(v||'').replace(/[\\;,]/g,m=>'\\'+m).replace(/\r?\n/g,'\\n');
  const title=ev?(t.title||EVLABEL[t.type]||'Event'):'Softball training';
  const where=ev?(t.venue||''):(VENUES[t.venue]||t.venue||'');
  const ics=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//SMU Softball//EN','BEGIN:VEVENT',
    `UID:${ev?'event-'+t.id:'training-'+t.date}@smu-softball`,`DTSTAMP:${new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+/,'')}`,
    `DTSTART:${at(t.date,start)}`,`DTEND:${new Date(endMs).toISOString().replace(/[-:]/g,'').replace(/\.\d+/,'')}`,
    `SUMMARY:${line('SMU Softball: '+title)}`,where?`LOCATION:${line(where)}`:'',`URL:${location.origin}/`,
    'END:VEVENT','END:VCALENDAR'].filter(Boolean).join('\r\n');
  return {name:`smu-softball-${t.date}.ics`,ics};
}
// Tournaments, friendlies and socials. Replies stay open until the event ends (the database enforces this too).
const EVLABEL={tournament:'Tournament',friendly:'Friendly',social:'Social'};
const evEnds=e=>Date.parse(e.date+'T'+(e.end||'23:59')+':00+08:00')+(e.end&&e.start&&e.end<=e.start?864e5:0);
const evOver=e=>Date.now()>=evEnds(e);
function eventHTML(e,hero){
  const rv=M.evReplies[e.id]||{};const yes=Object.keys(rv).filter(id=>rv[id]===true&&M.roster[id]).sort((a,b)=>firstName(M.roster[a]).localeCompare(firstName(M.roster[b])));
  const no=Object.keys(rv).filter(id=>rv[id]===false).length;
  const mine=rv[M.me],shut=evOver(e),label=EVLABEL[e.type]||'Event';
  const notes=e.notes?esc(e.notes).replace(/\n/g,'<br>'):'';
  // The date tile already shows the day, so the time line only says "Tomorrow" or "Today" when it helps.
  const wl=whenLabel(e.date),soon=wl==='Today'||wl==='Tomorrow';
  const fold=!hero&&mine!=null&&!e.changedFrom,shutFold=fold&&!M.open['ce'+e.id];
  const meta=`${e.venue?shutFold?`<span>${ICON.pin}${esc(e.venue)}</span>`:`<a class="maplink" href="${esc(mapUrl(e.venue+', Singapore'))}" target="_blank" rel="noopener">${ICON.pin}${esc(e.venue)}</a>`:''}<span>${ICON.clock}<span>${soon&&!hero?esc(wl)+', ':''}<i class="nw">${span(e.start,e.end)}</i></span></span>${e.cost?`<span>${ICON.cost}${esc(e.cost)}</span>`:''}`;
  const pill=mine===true?'<span class="pill good">Going</span>':mine===false?`<span class="pill bad">Can't go</span>`:'<span class="pill">No reply yet</span>';
  const head=headHTML({hero,date:e.date,tag:hero?esc(label)+' · '+esc(pretty(e.date)):`<span class="ev-tag ev-${esc(e.type)}">${esc(label)}</span>`,title:esc(e.title||label),heroTitle:esc(e.title||label),meta,pill,cal:shut?'':calBtn('e'+e.id)});
  const body=`${changedHTML(e,v=>v)}
    ${notes?`<div class="ev-notes">${notes}</div>`:''}
    ${shut?`<div class="mynote">Replies are closed for this event.</div>`:`<div class="rsvp" role="group" aria-label="Are you going?">
      <button class="y" data-act="evReply" data-id="${esc(e.id)}" data-g="1" aria-pressed="${mine===true}"${M.busy?' disabled':''}>${mine===true?CHECK:''}Going</button>
      <button class="n" data-act="evReply" data-id="${esc(e.id)}" data-g="0" aria-pressed="${mine===false}"${M.busy?' disabled':''}>Can't</button></div>`}
    ${turnoutHTML('ev'+e.id,yes,no,'going',{})}
    ${!hero&&!shut?`<div class="card-foot">${calBtn('e'+e.id)}</div>`:''}`;
  return cardHTML(`ev-card ev-${esc(e.type)}${hero?' hero':''}`,'ce'+e.id,fold,head,body);
}
async function saveEventReply(id,going){
  const e=M.events.find(x=>x.id===id);if(!e||evOver(e))return;
  if((M.evReplies[id]||{})[M.me]===going)return;
  M.busy=true;render();
  const d={eventId:id,memberId:M.me,going,uid:M.uid,at:new Date().toISOString()};
  try{await db.doc('eventReplies/'+id+'_'+M.me).set(d);(M.evReplies[id]=M.evReplies[id]||{})[M.me]=going;toast(going?"You're down as going":'Thanks for letting us know')}
  catch(err){toast(evOver(e)?'Replies are closed for this event.':"Couldn't save your reply. Try again.")}
  M.busy=false;render();
}

// Shown until we know who's logged in and their trainings have arrived, so nobody taps a screen that's about to change.
const LOADER='<div class="loader" role="status"><span class="spin" aria-hidden="true"></span><span class="muted">Loading…</span></div>';
function homeHTML(){
  const today=sgToday();
  const up=M.sessions.filter(x=>x.date>=today).sort((a,b)=>a.date.localeCompare(b.date));
  const evs=M.events.filter(e=>e.date>=today&&!evOver(e));
  const items=[...up.map(x=>({k:x.date+' '+(x.start||'15:30'),html:h=>trainingHTML(x,h)})),...evs.map(e=>({k:e.date+' '+(e.start||''),html:h=>eventHTML(e,h)}))].sort((a,b)=>a.k.localeCompare(b.k));
  // How many open trainings and events are still waiting for this member's reply.
  const need=up.filter(x=>!closed(x.date)&&!myRsvp(x.date)).length+evs.filter(e=>(M.evReplies[e.id]||{})[M.me]==null).length;
  const sub=[up.length?`${up.length} training${up.length>1?'s':''}`:'',evs.length?`${evs.length} event${evs.length>1?'s':''}`:''].filter(Boolean).join(' and ');
  const bar=`<div class="hello">${M.me?`<button class="avbtn" data-act="profile" aria-label="Your profile">${meAv(44)}</button>`:''}<div><div class="hi">Hi${M.me?` ${esc(firstName(M.roster[M.me]||''))}`:''}</div><div class="small muted">${!sub?'Nothing posted yet':need?`${need} ${need>1?'replies':'reply'} needed`:"You've replied to everything"}</div></div><div class="row">${M.admin?'<a class="btnlink" href="coach.html">Coach view</a>':''}<button class="ghost" data-act="profile" aria-expanded="${M.showProfile}">${M.showProfile?'Close':'Profile'}</button></div></div>${M.showProfile?profileHTML():''}`;
  if(M.me&&!M.gotSessions)return LOADER;
  if(!M.me)return bar+`<section class="card"><h2>Link your name</h2><p class="muted" style="margin:0">To reply to trainings, find your name and an exco will confirm it. You only do this once.</p><div class="row"><button class="primary" data-act="tolink">Find my name</button></div></section>`;
  return `${bar}
    ${items.length?items.map((i,n)=>i.html(n===0)).join(''):`<section class="card"><h2>Nothing posted yet</h2><p class="muted" style="margin:0">When the excos post the next training or event, it'll show here and you can reply.</p></section>`}`;
}

const A={
  // Returns a promise so the click handler doesn't redraw the link while the browser is following it.
  alRetry(){AL=null;alPrepare()},
  alGo(){if(AL){AL.until=Date.now()+9*60e3;M.err='';alPoll();setTimeout(render,400)}return Promise.resolve()},
  pick({id}){M.pick=id;M.err=''},
  unpick(){M.pick=null;M.err=''},
  skip(){M.status='home'},
  tolink(){M.status='login';M.q='';M.pick=null;M.err=''},
  profile(){M.showProfile=!M.showProfile},
  copyCode(){copyText(M.uid||'')},
  async logout(){await logOut();location.reload()},
  async request(){
    M.busy=true;M.err='';render();
    try{const p=await telegramProfile();await db.doc('linkRequests/'+M.uid).set({memberId:M.pick,tgName:p.name.slice(0,100),tgUsername:p.username,at:new Date().toISOString()});notifyLinkRequest()}
    catch(e){M.err="Couldn't send that. Try again."}
    M.busy=false;render();
  },
  async cancelReq(){try{await db.doc('linkRequests/'+M.uid).delete()}catch(e){}M.req=null;M.pick=null;M.q='';render()},
  async switch(){try{await db.doc('claims/'+M.uid).delete()}catch(e){}M.me=null;M.pick=null;await logOut();location.reload()},
  rsvp({date,s:status}){
    if(closed(date))return;
    const cur=myRsvp(date);M.err='';
    if(status==='late'||status==='early'){M.form={date,status,time:cur&&cur.status===status?cur.time||'':'',reason:cur&&cur.status===status?cur.reason||'':''};return}
    if(status==='no'&&cur&&cur.going){M.form={date,status,reason:''};return}
    M.form=null;if(cur&&cur.status===status)return;
    return saveReply(date,status,'','');
  },
  rsCancel(){M.form=null;M.err=''},
  evReply({id,g}){return saveEventReply(id,g==='1')},
  ics({k}){const f=icsFile(k);if(!f)return;const url=URL.createObjectURL(new Blob([f.ics],{type:'text/calendar'}));
    const a=document.createElement('a');a.href=url;a.download=f.name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000)},
  async install(){const p=installPrompt;if(!p)return;installPrompt=null;try{await p.prompt()}catch(e){}render()},
  async photoRemove(){M.photoErr='';try{await db.doc('photos/'+M.me).set({src:'',by:M.uid,at:new Date().toISOString()});M.photos[M.me]='';toast('Photo removed')}catch(e){M.photoErr="Couldn't remove it. Try again."}render()},
  rsSave(){const f=M.form;if(!f)return;const reason=String(f.reason||'').trim();
    if(!reason){M.err=f.status==='no'?'Let the excos know why you can no longer make it.':'Add a reason so the excos can plan around it.';return}
    if(f.time&&f.status!=='no'){const x=M.sessions.find(v=>v.date===f.date)||{},from=x.start||'15:30',to=x.end||'18:00';
      if(!(f.time>from&&f.time<to)){M.err=`Training runs ${fmt(toMin(from))}–${fmt(toMin(to))}. Pick a time in between.`;return}}
    return saveReply(f.date,f.status,f.time||'',reason)},
};
document.addEventListener('click',e=>{const el=e.target.closest('[data-act]');if(!el||el.disabled)return;const r=A[el.dataset.act](el.dataset);if(!(r instanceof Promise))render()});
document.addEventListener('change',async e=>{if(!e.target.matches('[data-photo]'))return;const file=e.target.files&&e.target.files[0];if(!file)return;
  M.photoErr='';
  try{const src=await shrinkPhoto(file);await db.doc('photos/'+M.me).set({src,by:M.uid,at:new Date().toISOString()});M.photos[M.me]=src;toast('Photo saved')}
  catch(err){M.photoErr=err&&err.message==='not_image'?"That file isn't a photo. Pick a JPG or PNG.":"Couldn't save the photo. Try a different one."}
  render()});
document.addEventListener('input',e=>{const k=e.target.dataset.input;if(!k)return;const [a,b]=k.split('.');if(b){if(M[a])M[a][b]=e.target.value}else M[k]=e.target.value;if(k==='q')render()});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.id==='q'){const first=document.querySelector('.who button');if(first)first.click()}});
document.addEventListener('toggle',e=>{const d=e.target.dataset&&e.target.dataset.open;if(!d||M.open[d]===e.target.open)return;M.open[d]=e.target.open;
  // Opening a folded card turns its place back into a Maps link.
  if(/^c/.test(d))render()},true);

async function saveReply(date,status,time,reason){
  const cur=myRsvp(date);
  const d={date,memberId:M.me,going:status!=='no',status,uid:M.uid,at:new Date().toISOString()};
  // The time and reason go in a separate record only this member and the excos can read.
  const note=reason?{date,memberId:M.me,reason:reason.slice(0,200),uid:M.uid,at:d.at,...(time&&status!=='no'&&status!=='yes'?{time}:{})}:null;
  const prev=cur?(cur.status===status?cur.prev||'':cur.status):'';if(prev)d.prev=prev;
  M.busy=true;render();
  const id=date+'_'+M.me;
  try{await db.batch([note?['set','rsvpNotes/'+id,note]:['delete','rsvpNotes/'+id],['set','rsvps/'+id,d]]);(M.rsvps[date]=M.rsvps[date]||{})[M.me]=d;if(note)M.notes[date]=note;else delete M.notes[date];M.form=null;M.err='';
    toast(status==='no'?'Thanks for letting us know':status==='yes'?"You're down as coming":"Saved. The excos can see it");
    const t=startsAt(date),now=Date.now();if(t-now<6*3600e3&&now<t+3*3600e3&&(status!=='yes'||prev))notifyExcos(date,M.me)}
  catch(e){M.err=closed(date)?'Replies are closed for this training.':"Couldn't save your reply. Try again.";if(!M.form)toast(M.err)}
  M.busy=false;render();
}
let rosterStarted=false;
async function afterAuth(u){
  M.uid=u.uid;
  if(!rosterStarted){rosterStarted=true;db.collection('roster').onSnapshot(s=>{M.roster=Object.fromEntries(s.docs.map(x=>[x.id,x.data().name]));if(M.status!=='loading')render()},()=>{M.status='error';render()})}
  try{M.admin=(await db.doc('admins/'+M.uid).get()).exists}catch(e){M.admin=false}
  if(M.admin&&NEXT==='coach'){location.replace('coach.html');return}
  let c=await db.doc('claims/'+M.uid).get();
  // A link to a name that has since been removed from the roster (e.g. after a new term) is cleared, so they can pick again.
  if(c.exists&&c.data().memberId&&!(await db.doc('roster/'+c.data().memberId).get()).exists){try{await db.doc('claims/'+M.uid).delete()}catch(e){}c={exists:false,data:()=>({})}}
  // Stays on the loader until we know for sure whether they're linked (including by their @username), so the
  // "Link your name" screen never flashes up for someone who is.
  if(c.exists&&c.data().memberId){M.me=c.data().memberId;M.status='home';startData()}
  else{await autoLink();if(!M.me){M.status=M.admin?'home':'login';watchLink()}}
}
// If an exco recorded this login's @username on a member, link straight away.
async function autoLink(){
  try{const p=await telegramProfile();const u=p.username.toLowerCase();if(!u)return;
    const ix=await db.doc('tgIndex/'+u).get();if(!ix.exists)return;const mid=ix.data().memberId;
    await db.doc('claims/'+M.uid).set({memberId:mid,via:'username'});M.me=mid;M.status='home';startData()}catch(e){}
}
// Waits for an exco to approve this login's link request.
let linkWatched=false;
function watchLink(){
  if(linkWatched)return;linkWatched=true;
  db.doc('linkRequests/'+M.uid).onSnapshot(s=>{M.req=s.exists?s.data():null;if(M.status==='login')render()},()=>{});
  db.doc('claims/'+M.uid).onSnapshot(s=>{if(s.exists&&s.data().memberId&&!M.me){M.me=s.data().memberId;M.req=null;M.status='home';startData();toast("You're linked. Welcome!");render()}},()=>{});
}
// The first time a member is linked, use their Telegram profile photo (they can change or remove it later).
async function useTelegramPhoto(hasDoc){
  if(hasDoc||!M.me)return;
  try{const p=await telegramProfile();if(safePhoto(p.photo))await db.doc('photos/'+M.me).set({src:p.photo,by:M.uid,at:new Date().toISOString()})}catch(e){}
}
let dataStarted=false;
function startData(){
  if(dataStarted)return;dataStarted=true;
  const today=sgToday();
  const fail=()=>{M.status='error';render()};
  // Only today's and later trainings (their ids are dates). If that query is ever refused, load all posted ones instead.
  const gotSessions=s=>{M.sessions=s.docs.map(x=>({...x.data(),date:x.id}));M.gotSessions=true;render()};
  db.collection('sessions').where('published','==',true).where('__name__','>=',today).onSnapshot(gotSessions,()=>db.collection('sessions').where('published','==',true).onSnapshot(gotSessions,fail));
  db.collection('photos').onSnapshot(s=>{M.photos=Object.fromEntries(s.docs.map(x=>[x.id,x.data().src||'']));
    if(!M.photosLoaded){M.photosLoaded=true;useTelegramPhoto(s.docs.some(x=>x.id===M.me))}render()},()=>{});
  db.collection('rsvpNotes').where('memberId','==',M.me).onSnapshot(s=>{M.notes=Object.fromEntries(s.docs.map(x=>[x.data().date,x.data()]));render()},()=>{});
  // Replies are loaded only for the upcoming events on screen, not for every event ever held.
  let evKey='',stopEv=()=>{};
  db.collection('events').where('published','==',true).onSnapshot(s=>{M.events=s.docs.map(x=>({...x.data(),id:x.id}));
    const ids=M.events.filter(e=>e.date>=today&&!evOver(e)).map(e=>e.id).sort(),k=ids.join();
    if(k!==evKey){evKey=k;stopEv();stopEv=db.watchIn('eventReplies','eventId',ids,s=>{const o={};s.docs.forEach(x=>{const v=x.data();(o[v.eventId]=o[v.eventId]||{})[v.memberId]=v.going});M.evReplies=o;render()},()=>{})}
    render()},()=>{});
  db.collection('rsvps').where('date','>=',today).onSnapshot(s=>{const o={};s.docs.forEach(x=>{const v=x.data();(o[v.date]=o[v.date]||{})[v.memberId]={...v,status:v.status||(v.going?'yes':'no')}});M.rsvps=o;render()},fail);
}

(async()=>{
  if(!configured){M.status='noconfig';render();return}
  try{
    let u=await currentUser();
    if(!u||!u.uid.startsWith('tg:')){if(u)await logOut();M.status='tglogin';render();return}
    await afterAuth(u);
  }catch(e){M.status='error'}
  render();
})();
