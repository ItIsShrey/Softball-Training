// Coach and exco view (coach.html).
import { db, auth, configured, currentUser, logOut, telegramEnabled, owner, announceTraining, announceEvent } from './store.js';
import { avatar } from './ui.js';
const VENUES=[{id:'MPSH',label:'MPSH (hall)',kind:'MPSH',from:'15:30',to:'18:00'},{id:'Kallang',label:'Kallang field',kind:'Field',from:'15:30',to:'18:00'},{id:'Jurong',label:'Jurong field',kind:'Field',from:'15:30',to:'18:00'}];
const venueOf=id=>VENUES.find(v=>v.id===id)||VENUES[0];
/* problems with the venue's booked slot, as sentences */
function slotIssues(d){const v=venueOf(d.venue),out=[];const planEnd=toMin(d.start)+d.blocks.reduce((s,b)=>s+blockMin(b),0);
  if(toMin(d.start)<toMin(v.from))out.push(`Starts at ${fmt(toMin(d.start))}, before the ${v.label} slot opens at ${fmt(toMin(v.from))}.`);
  if(planEnd>toMin(v.to))out.push(`The timeline runs until ${fmt(planEnd)}, ${planEnd-toMin(v.to)} min past the ${v.label} slot, which ends at ${fmt(toMin(v.to))}.`);
  else if(toMin(d.end)>toMin(v.to))out.push(`The end time is ${fmt(toMin(d.end))}, after the ${v.label} slot ends at ${fmt(toMin(v.to))}.`);
  return out}
const CATS=[['warmup','Warm-up'],['batting','Batting'],['fielding','Fielding'],['pitching','Pitching & catching'],['game','Game'],['fun','Fun finisher'],['admin','Setup & tear-down']];
const CAT=Object.fromEntries(CATS);
const LEVELS=['','New','Developing','Solid','Strong','Standout'];
const POS=[['P','Pitcher'],['C','Catcher'],['IF','Infield'],['OF','Outfield']];
const TEAM=['A','B','C'];
const GENDER=[['F','Female'],['M','Male']];

const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const venueKind=id=>(VENUES.find(v=>v.id===id)||VENUES[0]).kind;
const venueLabel=id=>(VENUES.find(v=>v.id===id)||{label:id}).label;
const toMin=t=>{const[h,m]=String(t||'0:0').split(':').map(Number);return (h||0)*60+(m||0)};
const fmt=m=>{const h=Math.floor(m/60),mm=((m%60)+60)%60;return (((h+11)%12)+1)+':'+String(mm).padStart(2,'0')};
// "9:00am–12:00pm", or "7:00–9:30pm" when both ends share am or pm.
const span=(a,b)=>{const ap=t=>toMin(t)%1440<720?'am':'pm',x=ap(a),y=ap(b);return fmt(toMin(a))+(x===y?'':x)+'–'+fmt(toMin(b))+y};
const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const dow=s=>new Date(s+'T12:00:00Z').getUTCDay();
const pretty=s=>new Date(s+'T12:00:00Z').toLocaleDateString('en-SG',{weekday:'short',day:'numeric',month:'short',timeZone:'UTC'});
// Trainings are in Singapore, so "today" and start times are Singapore time whatever the device is set to.
const sgDate=ms=>new Date(ms+8*3600e3).toISOString().slice(0,10);
const sgToday=()=>sgDate(Date.now());
const rid=()=>Math.random().toString(36).slice(2,9);
const clone=o=>JSON.parse(JSON.stringify(o));
const blockMin=b=>b.kind==='rotation'?(+b.per||0)*b.stations.length:(+b.minutes||0);
const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const byOrder=(a,b)=>(a.order??0)-(b.order??0)||String(a.name).localeCompare(b.name);

const av=(m,size=28)=>m?avatar(m.name,S.photos[m.id],size,m.id):'';
function nextTraining(){for(let i=0;i<7;i++){const d=sgDate(Date.now()+i*864e5);if(dow(d)===3||dow(d)===5)return d}return sgToday()}

const S={db:null,user:null,claims:[],reqs:[],term:null,restore:null,loadFrom:'',events:{},evReplies:{},ev:null,photos:{},links:{},roster:{},rsvps:{},rinfo:{},offline:false,readOnly:false,status:'loading',ready:{m:0,d:0,s:0},luTeam:0,luView:'field',sel:null,drag:null,suppressClick:false,
  members:[],drills:[],sessions:{},view:'plan',draft:null,dirty:false,blocksEdited:false,
  mf:null,df:null,paste:'',pasteMsg:'',confirm:null,admins:[],reqs:[],exCode:'',exName:'',planDate:null,calMonth:null,calSel:null};
S.calSel=nextTraining();S.calMonth=S.calSel.slice(0,7);

function newMemberForm(){return {id:null,name:'',level:3,pos:[],gender:'',tg:''}}
const tgNorm=s=>String(s||'').trim().replace(/^@/,'').replace(/^https?:\/\/t\.me\//i,'').toLowerCase();
const tgOk=u=>/^[a-z0-9_]{4,32}$/.test(u);
function newDrillForm(){return {id:null,name:'',minutes:15,category:'fielding',venues:['MPSH','Field'],station:false,auto:true,notes:''}}
S.mf=newMemberForm();S.df=newDrillForm();

/* ---------- plan building ---------- */
function newDraft(date){
  const venue=dow(date)===5?'Kallang':'MPSH';
  const d={date,venue,start:'15:30',end:'18:00',numTeams:venueKind(venue)==='MPSH'?3:2,attendees:[],teams:{},blocks:[]};
  d.blocks=autoBlocks(d);return d;
}
function loadDraft(date){
  S.dirty=false;S.blocksEdited=false;S.pasteMsg='';
  const saved=S.sessions[date];
  if(saved){S.blocksEdited=true;const d=Object.assign({numTeams:venueKind(saved.venue)==='MPSH'?3:2,teams:{},attendees:[],blocks:[]},clone(saved));
    // Players ticked without a team (older plans) go to the smallest team, so nobody is left out of the teams.
    d.attendees.forEach(id=>{if(teamOf(d,id)==null)d.teams[id]=smallestTeam(d)});return d}
  return newDraft(date);
}
function drillBlock(x,mins){return {id:rid(),kind:'drill',name:x.name,category:x.category,minutes:mins??x.minutes}}
function autoBlocks(d){
  const kind=venueKind(d.venue);
  const total=toMin(d.end)-toMin(d.start);
  const lib=S.drills.filter(x=>x.auto&&(x.venues||[]).includes(kind)).sort(byOrder);
  const warm=lib.filter(x=>x.category==='warmup');
  const tail=lib.filter(x=>x.category==='admin');
  const fun=lib.filter(x=>x.category==='fun').slice(0,1);
  const sum=a=>a.reduce((s,x)=>s+(+x.minutes||0),0);
  let avail=total-sum(warm)-sum(tail)-sum(fun);
  const blocks=warm.map(x=>drillBlock(x));
  const mids=[];
  if(kind==='MPSH'){
    const n=Math.max(2,d.numTeams);
    const bats=lib.filter(x=>x.station&&x.category==='batting');
    const others=lib.filter(x=>x.station&&x.category!=='batting');
    let st=[...bats.slice(0,n-1),...others.slice(0,1)];
    for(const x of [...bats,...others]){if(st.length>=n)break;if(!st.includes(x))st.push(x)}
    if(st.length){
      const per=Math.max(5,Math.floor(avail/st.length/5)*5);
      mids.push({id:rid(),kind:'rotation',name:'Station rotation',per,stations:st.map(x=>x.name)});
      avail-=per*st.length;
    }
    lib.filter(x=>!x.station&&!['warmup','admin','fun'].includes(x.category)).forEach(x=>{if(avail>=x.minutes){mids.push(drillBlock(x));avail-=x.minutes}});
  }else{
    lib.filter(x=>!['warmup','admin','fun'].includes(x.category)).forEach(x=>{mids.push(drillBlock(x));avail-=x.minutes});
  }
  const funB=fun.map(x=>drillBlock(x));
  if(avail>0){
    const stretch=funB[0]||[...mids].reverse().find(b=>b.kind==='drill');
    if(stretch)stretch.minutes+=avail;
  }
  return [...blocks,...mids,...funB,...tail.map(x=>drillBlock(x))];
}
function balanceTeams(d){
  const n=d.numTeams;
  const ps=d.attendees.map(id=>S.members.find(m=>m.id===id)).filter(Boolean)
    .map(m=>({m,r:Math.random()})).sort((a,b)=>(b.m.level||0)-(a.m.level||0)||a.r-b.r).map(x=>x.m);
  const t={};
  if(d.evenGender){
    // greedy: fewest of this player's gender first, then lowest level total, then fewest players
    const g=Array.from({length:n},()=>({F:0,M:0,'':0,sum:0,n:0}));
    ps.forEach(m=>{const k=m.gender||'';let best=0;
      for(let i=1;i<n;i++){const a=g[i],b=g[best];if(a[k]<b[k]||(a[k]===b[k]&&(a.sum<b.sum||(a.sum===b.sum&&a.n<b.n))))best=i}
      t[m.id]=best;g[best][k]++;g[best].sum+=m.level||0;g[best].n++});
  }else ps.forEach((m,i)=>{const round=Math.floor(i/n),pos=i%n;t[m.id]=round%2?n-1-pos:pos});
  d.teams=t;
}
function teamOf(d,id){const t=d.teams[id];return (t==null||t>=d.numTeams)?null:t}
function smallestTeam(d){const c=Array(d.numTeams).fill(0);d.attendees.forEach(id=>{const t=teamOf(d,id);if(t!=null)c[t]++});return c.indexOf(Math.min(...c))}
function teamRoster(d,t){return d.attendees.map(id=>S.members.find(m=>m.id===id)).filter(m=>m&&teamOf(d,m.id)===t).sort((a,b)=>(b.level||0)-(a.level||0)||a.name.localeCompare(b.name))}
function present(d){return d.attendees.map(id=>S.members.find(m=>m.id===id)).filter(Boolean)}

/* ---------- rendering ---------- */
function render(){
  document.querySelectorAll('[data-tab]').forEach(a=>a.setAttribute('aria-current',a.dataset.tab===S.view?'page':'false'));
  const mt=document.querySelector('[data-tab="members"]');if(mt){const b=mt.querySelector('.badge');if(b)b.remove();if(S.reqs.length)mt.insertAdjacentHTML('beforeend',`<span class="badge">${S.reqs.length}</span>`)}
  const app=$('#app');
  const so=$('#signout');if(so)so.hidden=!S.user;
  if(S.status==='loading')return;
  if(S.status==='noconfig'){app.innerHTML=`<section class="card"><h2>Connect Firebase</h2><p class="muted">Paste your Firebase web config into <code>js/firebase-config.js</code> and reload. The README has the steps.</p></section>`;return}
  if(S.status==='signin'){location.replace('index.html?next=coach');return}
  if(S.status==='denied'){const code=S.user&&S.user.uid;app.innerHTML=`<section class="card" style="max-width:520px"><h2>Not an exco yet</h2><p class="muted" style="margin:0">Only excos can open the planner. Send this code to the club owner, who can add you under Club, then Excos.</p><div class="codebox"><code>${esc(code)}</code><button data-act="copyCode" data-code="${esc(code)}">Copy</button></div><div class="row"><a class="btnlink" href="index.html">Go to my trainings</a><button class="ghost" data-act="signout">Use another account</button></div></section>`;return}
  const a=document.activeElement,fid=a&&a.id;let sel=null;
  try{if(a&&'selectionStart' in a)sel=[a.selectionStart,a.selectionEnd]}catch(e){}
  const banner=S.readOnly?`<div class="banner">Your changes aren't being saved. Check that your email is on the exco list.</div>`:'';
  const editing=S.view==='plan'&&!!(S.planDate&&S.draft);document.body.classList.toggle('editing',editing);
  app.innerHTML=banner+(S.view==='members'?membersHTML():S.view==='club'?clubHTML():S.view==='drills'?drillsHTML():editing?planHTML():calHTML());
  if(fid){const el=document.getElementById(fid);if(el&&el!==document.activeElement){el.focus({preventScroll:true});try{if(sel&&sel[0]!=null)el.setSelectionRange(sel[0],sel[1])}catch(e){}}}
}

function planHTML(){
  const d=S.draft,kind=venueKind(d.venue);
  const total=toMin(d.end)-toMin(d.start);
  const planned=d.blocks.reduce((s,b)=>s+blockMin(b),0);
  const diff=total-planned;
  const ppl=present(d);
  const saved=S.sessions[d.date];
  const stateTxt=S.dirty?'Unsaved changes':saved?'Saved':'Not saved yet';
  const budget=diff===0?`<span class="pill good">Fills ${fmt(toMin(d.start))}–${fmt(toMin(d.end))}</span>`
    :diff>0?`<span class="pill warn">${diff} min unplanned</span>`:`<span class="pill bad">Over by ${-diff} min</span>`;

  const teamSeg=`<div class="seg" role="group" aria-label="Number of teams">${[2,3].map(n=>`<button data-act="teams" data-n="${n}" aria-pressed="${d.numTeams===n}" aria-label="${n} teams">${n}</button>`).join('')}</div>`;
  const details=!saved||S.editDetails;
  const venueLabel=(VENUES.find(v=>v.id===d.venue)||{label:d.venue}).label;
  const summary=details?'':`<section class="card sess-sum"><div class="sum-main"><h2>${esc(pretty(d.date))}</h2><span class="muted">${esc(venueLabel)}, ${esc(span(d.start,d.end))}</span>
      <span class="pill ${d.published?'good':''}">${d.published?'Posted':'Draft'}</span></div>
      <div class="sum-act"><button data-act="details" id="sum-edit">Edit details</button>${postBtn(d)}</div>${telegramEnabled?`<span class="small muted post-note">${postNote(d)}</span>`:''}</section>`;
  const session=!details?'':`<section class="card"><div class="card-h"><h2>Session</h2>${saved?'<button class="ghost" data-act="details">Done</button>':`<span class="muted small">${esc(pretty(d.date))}</span>`}</div>
    <div class="g2">
      <label class="f">Date<input type="date" id="f-date" data-f="date" value="${esc(d.date)}"></label>
      <label class="f">Venue<select id="f-venue" data-f="venue">${VENUES.map(v=>`<option value="${v.id}"${v.id===d.venue?' selected':''}>${esc(v.label)}</option>`).join('')}</select></label>
      <label class="f">Start<input type="time" id="f-start" data-f="start" value="${esc(d.start)}"></label>
      <label class="f">End<input type="time" id="f-end" data-f="end" value="${esc(d.end)}"></label>
    </div>
    <div style="display:grid;gap:6px"><label class="check"><input type="checkbox" id="f-pub" data-fb="published"${d.published?' checked':''}><span>Members can see this training and reply</span></label>
      <label class="check"><input type="checkbox" id="f-tv" data-fb="teamsVisible"${d.teamsVisible?' checked':''}${d.published?'':' disabled'}><span>Show teams and game lineups to members</span></label></div>
    ${postHTML(d)}
  </section>`;

  let attend;
  if(!S.members.length){
    attend=`<section class="card"><h2>Attendance</h2><div class="empty">No members yet. Add your roster with each player's level and positions, then tick who's coming here.<a href="#members">Add members</a></div></section>`;
  }else{
    const list=[...S.members].filter(m=>m.active!==false).sort((a,b)=>a.name.localeCompare(b.name));
    const q=norm(S.attQ||''),af=S.attF||(d.attendees.length?'coming':'all');
    const shown=list.filter(m=>q?norm(m.name).includes(q):af==='coming'?d.attendees.includes(m.id):af==='yes'?(S.rsvps&&(S.rsvps[d.date]||{})[m.id]===true):true);
    attend=`<section class="card"><div class="card-h"><h2>Attendance</h2><div class="row" style="gap:4px"><button class="ghost" data-act="all">All in</button><button class="ghost" data-act="none">Clear</button></div></div>
      ${rsvpSummary(d,list)}
      <div class="att-bar"><input id="att-q" data-input="attQ" value="${esc(S.attQ||'')}" placeholder="Find a player" autocomplete="off" aria-label="Find a player">
        <div class="seg" role="group" aria-label="Show">${[['coming','Ticked',ppl.length],['yes','Replied yes',list.filter(m=>(S.rsvps[d.date]||{})[m.id]===true).length],['all','Everyone',list.length]].map(([k,l,n])=>`<button data-act="attF" data-v="${k}" aria-pressed="${!q&&af===k}">${l} <span class="muted">${n}</span></button>`).join('')}</div></div>
      <div class="chips att">${shown.map(m=>{const rv=(S.rsvps[d.date]||{})[m.id];return `<button class="chip" data-act="toggle" data-id="${esc(m.id)}" aria-pressed="${d.attendees.includes(m.id)}">${av(m,24)}${rsMark(d.date,m.id)}${esc(m.name)}<span class="lvl">L${m.level||'?'}</span></button>`}).join('')}</div>
      ${shown.length?'':`<p class="small muted" style="margin:0">${q?'No player matches that name.':af==='coming'?'Nobody ticked yet. Pick Everyone to choose players.':'Nobody here yet.'}</p>`}
      <details${S.paste?' open':''}><summary class="small">Paste names from a Telegram poll</summary>
        <div style="display:grid;gap:8px"><textarea id="paste" data-input="paste" placeholder="One name per line, as they appear in the poll voters list">${esc(S.paste)}</textarea>
        <div class="row"><button data-act="paste">Mark these present</button><span class="small muted">${esc(S.pasteMsg)}</span></div></div>
      </details>
    </section>`;
  }

  let teams;
  const stationsTip=`<span class="muted small">${kind==='MPSH'?'MPSH usually runs 2 batting stations and 1 fielding.':'Field days run drills one after another.'}</span>`;
  if(!ppl.length){
    teams=`<section class="card"><div class="card-h"><h2>Teams</h2>${teamSeg}</div><p class="small muted" style="margin:0">Tick who's coming and the teams are made for you. ${stationsTip}</p></section>`;
  }else{
    const overall=avg(ppl.map(m=>m.level||0));
    teams=`<section class="card"><div class="card-h"><h2>Teams</h2>${teamSeg}</div><div class="row"><label class="check small"><input type="checkbox" id="f-eg" data-f="evenGender"${d.evenGender?' checked':''}><span>Even out genders</span></label><button data-act="balance">Balance teams</button></div>
      <div class="teams">${Array.from({length:d.numTeams},(_,t)=>{const r=teamRoster(d,t);const a=avg(r.map(m=>m.level||0));
        return `<div class="team t${t}"><div class="team-h"><h3>Team ${TEAM[t]}</h3><span class="small muted">${r.length} ${r.length===1?'player':'players'}${gCount(r)}</span></div>
        <div><div class="row small" style="justify-content:space-between"><span class="muted">Avg level</span><b class="num">${r.length?a.toFixed(1):'–'}</b></div><div class="meter"><i style="width:${a/5*100}%"></i></div></div>
        <div class="plist">${r.map(m=>`<button data-act="move" data-id="${esc(m.id)}" title="Move to the next team"><span class="person" style="gap:8px">${av(m,22)}<span>${esc(m.name)} <span class="pos">${esc([m.gender,...(m.pos||[])].filter(Boolean).join(' '))}</span></span></span><span class="lvl">L${m.level||'?'}</span></button>`).join('')||'<span class="small muted">Nobody yet</span>'}</div></div>`}).join('')}</div>
      <p class="small muted" style="margin:0">Squad average ${overall.toFixed(1)}${gCount(ppl)}. Tap a player to move them to the next team. ${stationsTip}</p>
    </section>`;
  }

  let t=toMin(d.start);
  const rows=d.blocks.map((b,i)=>{const s=t;t+=blockMin(b);const e=t;
    const ctrl=`<div class="ctrl"><button class="ghost" data-act="up" data-i="${i}" aria-label="Move up"${i===0?' disabled':''}>↑</button><button class="ghost" data-act="down" data-i="${i}" aria-label="Move down"${i===d.blocks.length-1?' disabled':''}>↓</button><button class="ghost danger" data-act="del" data-i="${i}" aria-label="Remove">✕</button></div>`;
    if(b.kind!=='rotation')return `<div class="blk"><span class="time">${fmt(s)}–${fmt(e)}</span><span class="bn">${esc(b.name)}<small>${esc(CAT[b.category]||'')}</small></span>
      <div class="row" style="gap:6px;justify-content:flex-end"><label class="mins"><input type="number" min="0" step="5" id="m-${b.id}" data-bf="minutes" data-i="${i}" value="${b.minutes}" aria-label="Minutes for ${esc(b.name)}">min</label>${ctrl}</div></div>`;
    const ns=b.stations.length;
    const used=new Set(b.stations);
    const opts=S.drills.filter(x=>(x.venues||[]).includes(kind)&&!['warmup','admin'].includes(x.category)&&!used.has(x.name)).sort(byOrder);
    const table=ns?`<div class="rtable"><table><thead><tr><th>Round</th>${Array.from({length:d.numTeams},(_,k)=>`<th><span class="tdot t${k}"></span>Team ${TEAM[k]}</th>`).join('')}</tr></thead><tbody>
      ${b.stations.map((_,r)=>`<tr><td class="time">${fmt(s+r*b.per)}–${fmt(s+(r+1)*b.per)}</td>${Array.from({length:d.numTeams},(_,k)=>`<td>${esc(b.stations[(k+r)%ns])}</td>`).join('')}</tr>`).join('')}
      </tbody></table></div>`:'<span class="small muted">Add at least one station.</span>';
    return `<div class="blk rot"><div class="rot-h"><span class="time">${fmt(s)}–${fmt(e)}</span><span class="bn">${esc(b.name)}<small>${ns} rounds, every team visits every station</small></span>
      <div class="row" style="gap:6px;justify-content:flex-end"><label class="mins"><input type="number" min="5" step="5" id="p-${b.id}" data-bf="per" data-i="${i}" value="${b.per}" aria-label="Minutes per round">min/round</label>${ctrl}</div></div>
      <div class="stations">${b.stations.map((n,j)=>`<span class="st">${esc(n)}<button data-act="stdel" data-i="${i}" data-j="${j}" aria-label="Remove ${esc(n)}">✕</button></span>`).join('')}
        ${opts.length?`<select id="sa-${b.id}" data-act-change="stadd" data-i="${i}" aria-label="Add a station"><option value="">+ Station</option>${opts.map(x=>`<option>${esc(x.name)}</option>`).join('')}</select>`:''}</div>
      ${table}</div>`;
  }).join('');
  const addOpts=[...S.drills].sort((a,b)=>((a.venues||[]).includes(kind)?0:1)-((b.venues||[]).includes(kind)?0:1)||byOrder(a,b));
  const issues=slotIssues(d);
  const warn=issues.length?`<div class="banner bad" role="alert"><b>Over the venue booking.</b> ${issues.map(esc).join(' ')}</div>`:'';
  const timeline=`<section class="card"><div class="card-h"><h2>Timeline</h2>${budget}</div>${warn}
    ${d.blocks.length?`<div class="tl">${rows}</div>`:`<div class="empty">${S.drills.length?'No blocks yet. Build one from your usual drills or add drills below.':'Add your drills in the Drills tab, then build the plan from them.'}${S.drills.length?'':'<a href="#drills">Add drills</a>'}</div>`}
    <div class="addbar"><select id="add-drill" aria-label="Drill to add"><option value="">Add a drill…</option>${addOpts.map(x=>`<option value="${esc(x.id)}">${esc(x.name)} (${x.minutes} min)</option>`).join('')}</select><button data-act="add">Add</button><button data-act="addrot">Add rotation</button></div>
    <div class="row">${d.blocks.length?`<button data-act="rebuild">${S.confirm==='rebuild'?'Tap again to replace the timeline':'Rebuild from usual drills'}</button>`:'<button class="hi" data-act="rebuild">Build from usual drills</button><span class="small muted">Fills the timeline with your usual drills for this venue.</span>'}</div>
  </section>`;


  const actions=`<div class="actions"><span class="st-txt">${esc(pretty(d.date))}: ${stateTxt.toLowerCase()}${issues.length?', <b style="color:var(--bad)">runs past the booking</b>':''}</span>
    ${saved?`<button class="ghost danger" data-act="delsess">${S.confirm==='delsess'?'Tap again to delete':'Delete'}</button>`:''}
    <button data-act="copy">Copy for Telegram</button><button class="primary" data-act="save"${S.readOnly?' disabled':''}>Save plan</button></div>`;

  const back=`<div class="plan-top"><button data-act="backCal">← Calendar</button>${saved?'':`<span class="muted small">${esc(pretty(d.date))}, new plan</span>`}</div>`;
  return `${back}${summary}<div class="cols plan-cols"><div class="stack">${cameHTML(d)}${session}${attend}${teams}</div><div class="stack">${timeline}${gameHTML(d)}</div></div>${actions}`;
}

const MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December'];
// ---------- Events: tournaments, friendlies and socials ----------
// Brings the event form into view once it's drawn (on phones it sits under the calendar).
const toForm=()=>setTimeout(()=>{const el=document.getElementById('ev-title');if(el)el.closest('section').scrollIntoView({block:'start',behavior:'smooth'})},0);
const EVTYPES=[['tournament','Tournament'],['friendly','Friendly'],['social','Social']];
const evLabel=t=>(EVTYPES.find(x=>x[0]===t)||[,'Event'])[1];
const eventsOn=date=>Object.values(S.events).filter(e=>e.date===date).sort((a,b)=>String(a.start).localeCompare(String(b.start)));
function newEvent(date){return {id:null,type:'friendly',title:'',date:date||sgToday(),start:'09:00',end:'12:00',venue:'',cost:'',notes:'',published:false}}
function eventPanelHTML(sel){
  const evs=eventsOn(sel);
  return `${evs.map(e=>{const rv=S.evReplies[e.id]||{};const yes=Object.values(rv).filter(v=>v===true).length,no=Object.values(rv).filter(v=>v===false).length;
    return `<section class="card ev-card ev-${esc(e.type)}"><div class="card-h"><div><span class="ev-tag ev-${esc(e.type)}">${esc(evLabel(e.type))}</span><h2 style="margin-top:6px">${esc(e.title||evLabel(e.type))}</h2></div>${e.published?'<span class="pill good">Members can see it</span>':'<span class="pill warn">Only excos</span>'}</div>
      <div class="cal-sum"><span>${esc(pretty(e.date))}</span><span>${span(e.start,e.end)}</span>${e.venue?`<span>${esc(e.venue)}</span>`:''}${e.published?`<span>${yes} going${no?`, ${no} can't`:''}</span>`:''}</div>
      <div class="row"><button data-act="evEdit" data-id="${esc(e.id)}">Edit event</button></div></section>`}).join('')}`;
}
function eventFormHTML(){
  const f=S.ev,rv=f.id?(S.evReplies[f.id]||{}):{};
  const going=S.members.filter(m=>rv[m.id]===true).sort((a,b)=>a.name.localeCompare(b.name)),cant=S.members.filter(m=>rv[m.id]===false).sort((a,b)=>a.name.localeCompare(b.name));
  const left=S.members.filter(m=>m.active!==false&&!(m.id in rv)).sort((a,b)=>a.name.localeCompare(b.name)),none=left.length;
  const live=f.id&&S.events[f.id],at=live&&live.announcedAt;
  return `<section class="card"><div class="card-h"><h2>${f.id?'Edit event':'New event'}</h2><button class="ghost" data-act="evClose">Close</button></div>
    <div style="display:grid;gap:6px"><span class="eyebrow">Type</span><div class="seg" role="group" aria-label="Event type">${EVTYPES.map(([k,l])=>`<button data-act="evType" data-t="${k}" aria-pressed="${f.type===k}">${l}</button>`).join('')}</div></div>
    <label class="f">Title<input id="ev-title" data-input="ev.title" value="${esc(f.title)}" maxlength="80" placeholder="${f.type==='tournament'?'e.g. IVP Softball':f.type==='social'?'e.g. Team dinner':'e.g. Friendly vs NUS'}" autocomplete="off"></label>
    <div class="g2"><label class="f">Date<input type="date" id="ev-date" data-input="ev.date" value="${esc(f.date)}"></label><label class="f">Venue<input id="ev-venue" data-input="ev.venue" value="${esc(f.venue)}" maxlength="80" placeholder="Where" autocomplete="off"></label></div>
    <div class="g2"><label class="f">Start<input type="time" id="ev-start" data-input="ev.start" value="${esc(f.start)}" step="300"></label><label class="f">End<input type="time" id="ev-end" data-input="ev.end" value="${esc(f.end)}" step="300"></label></div>
    <label class="f">Cost (optional)<input id="ev-cost" data-input="ev.cost" value="${esc(f.cost)}" maxlength="40" placeholder="e.g. $15, pay Aiden" autocomplete="off"></label>
    <label class="f">Details (optional)<textarea id="ev-notes" data-input="ev.notes" maxlength="1000" placeholder="What to bring, meeting point, dress code">${esc(f.notes)}</textarea></label>
    <label class="check"><input type="checkbox" data-evpub${f.published?' checked':''}><span>Members can see this event and reply</span></label>
    ${f.id&&f.published?`<div style="display:grid;gap:6px"><span class="eyebrow">Replies</span><div class="row small"><span class="pill good">${going.length} going</span><span class="pill bad">${cant.length} can't</span><span class="muted">${none} no reply</span></div>
      ${going.length?`<div class="chips">${going.map(m=>`<span class="chip">${av(m,22)}${esc(m.name)}</span>`).join('')}</div>`:''}
      ${none?`<details><summary>See who hasn't replied</summary><div class="chips">${left.map(m=>`<span class="chip">${av(m,22)}${esc(m.name)}</span>`).join('')}</div>
        <div class="row"><button class="ghost" data-act="evCopyAt">Copy their @usernames</button></div></details>`:''}</div>`:''}
    ${f.id&&telegramEnabled?`<div class="row post-row"><button data-act="evPost"${live&&live.published&&!S.posting?'':' disabled'}>${S.posting?'Posting…':S.confirm==='evpost'?'Tap again to post it again':at?'Post to the group again':'Post to the Telegram group'}</button>
      <span class="small muted">${!live||!live.published?'Tick "Members can see this event" and save first.':at?`Posted ${esc(new Date(at).toLocaleString('en-SG',{weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',timeZone:'Asia/Singapore'}))}.`:'The bot posts the event with buttons to reply right in Telegram.'}</span></div>`:''}
    <div class="row"><button class="primary" data-act="evSave"${S.readOnly?' disabled':''}>${f.id?'Save changes':'Add event'}</button>${f.id?`<button class="ghost danger" data-act="evDel" style="margin-left:auto">${S.confirm==='ev'+f.id?'Tap again to delete':'Delete event'}</button>`:''}</div>
  </section>`;
}
const CHEV={l:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>',r:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>'};
const activeCount=()=>S.members.filter(m=>m.active!==false).length;
// Green for yes, red for can't, grey for no reply yet, out of the active roster.
function turnoutBar(yes,no){const t=Math.max(activeCount(),yes+no,1),pc=n=>Math.round(n*100/t);return `<span class="tbar" aria-hidden="true"><i class="g" style="width:${pc(yes)}%"></i><i class="b" style="width:${pc(no)}%"></i></span>`}
function calHTML(){
  const [y,mo]=S.calMonth.split('-').map(Number);
  const first=new Date(y,mo-1,1),lead=(first.getDay()+6)%7,days=new Date(y,mo,0).getDate();
  const today=sgToday();
  const cells=[];for(let i=0;i<lead;i++)cells.push('<span class="cd blank"></span>');
  for(let n=1;n<=days;n++){const date=`${y}-${String(mo).padStart(2,'0')}-${String(n).padStart(2,'0')}`;const x=S.sessions[date];const wd=dow(date);
    const cls=['cd',x?'has':'',x&&x.published?'pub':'',(wd===3||wd===5)?'tday':'',date===today?'today':'',S.draft&&S.dirty&&S.draft.date===date?'unsaved':''].filter(Boolean).join(' ');
    const evs=eventsOn(date);
    cells.push(`<button class="${cls}" data-act="calPick" data-date="${date}" aria-pressed="${S.calSel===date}" aria-label="${esc(pretty(date))}${x?', has a plan':''}${evs.length?', '+evs.map(e=>evLabel(e.type)).join(', '):''}"><span class="cd-n">${n}</span>${evs.length?`<span class="cd-ev">${evs.slice(0,3).map(e=>`<i class="ev-${esc(e.type)}"></i>`).join('')}</span>`:''}${x?`<span class="cd-v">${esc(x.venue||'')}</span>`:''}</button>`)}
  const grid=`<section class="card cal"><div class="card-h"><h2>${MONTHS[mo-1]} ${y}</h2><div class="row" style="gap:4px"><button class="navbtn" data-act="calMove" data-n="-1" aria-label="Previous month">${CHEV.l}</button><button class="navbtn" data-act="calToday">Today</button><button class="navbtn" data-act="calMove" data-n="1" aria-label="Next month">${CHEV.r}</button></div></div>
    <div class="cal-g">${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=>`<span class="cal-h">${d}</span>`).join('')}${cells.join('')}</div>
    <div class="cal-key small muted"><span><i class="k pub"></i>Posted</span><span><i class="k has"></i>Draft</span><span><i class="k tday"></i>Usual day</span><span><i class="k evs"></i>Event</span></div></section>`;
  const sel=S.calSel,x=sel&&S.sessions[sel];
  let panel;
  if(!sel)panel='';
  else if(x){const rv=S.rsvps[sel]||{};const yes=Object.values(rv).filter(v=>v===true).length,no=Object.values(rv).filter(v=>v===false).length,late=Object.values(S.rinfo[sel]||{}).filter(v=>v.status==='late'||v.status==='early').length;
    panel=`<section class="card day-card"><div class="card-h"><h2>${esc(pretty(sel))}${sel===sgToday()?' (today)':''}</h2>${x.published?'<span class="pill good">Posted</span>':'<span class="pill">Draft</span>'}</div>
      <div class="cal-sum"><span>${esc(venueLabel(x.venue))}</span><span>${fmt(toMin(x.start))}–${fmt(toMin(x.end))}</span>${sel<=sgToday()&&x.came?`<span>${x.came.length} came</span>`:(x.published?'':`<span>${(x.attendees||[]).length} ticked as coming</span>`)}</div>
      ${x.published?turnoutBar(yes,no)+`<div class="small muted"><b class="ink">${yes} coming</b>${late?` (${late} late or leaving early)`:''}${no?`, ${no} can't`:''}${Math.max(0,activeCount()-yes-no)?`, ${Math.max(0,activeCount()-yes-no)} haven't replied`:''}</div>`:''}
      <div class="row"><button class="primary" data-act="openPlan" data-date="${sel}">${sel<=sgToday()&&!x.came?'Mark who came':'View plan'}</button></div></section>`}
  else panel=`<section class="card"><h2>${esc(pretty(sel))}</h2><p class="muted" style="margin:0">No plan for this day yet.${(dow(sel)===3||dow(sel)===5)?'':' It isn\'t a usual training day.'}</p><div class="row"><button class="primary" data-act="openPlan" data-date="${sel}">Make a plan</button></div></section>`;
  if(sel)panel=(!x&&eventsOn(sel).length?eventPanelHTML(sel)+panel:panel+eventPanelHTML(sel));
  if(S.ev)panel=eventFormHTML();
  const today2=sgToday();
  const up=[...Object.values(S.sessions).filter(v=>v.date>=today2).map(v=>({date:v.date,t:v.start||'',label:venueLabel(v.venue),pub:v.published})),
    ...Object.values(S.events).filter(e=>e.date>=today2).map(e=>({id:e.id,date:e.date,t:e.start||'',label:e.title||evLabel(e.type),pub:e.published,type:e.type}))]
    .sort((a,b)=>a.date.localeCompare(b.date)||a.t.localeCompare(b.t)).slice(0,8);
  // Each row shows how many have said yes so far, so excos see turnout without opening every day.
  const upcoming=`<section class="card"><div class="card-h"><h2>Coming up</h2><button class="addev" data-act="evNew" data-date="${sel||sgToday()}" aria-label="Add a tournament, friendly or social">+ Event</button></div>${up.length?`<div class="saved agenda">${up.map(v=>{const rv=v.type?(S.evReplies[v.id]||{}):(S.rsvps[v.date]||{}),yes=Object.values(rv).filter(r=>r===true).length,no=Object.values(rv).filter(r=>r===false).length;
    return `<button data-act="calPick" data-date="${v.date}" aria-current="${v.date===sel}"><span class="ag-what">${v.type?`<span class="ev-tag ev-${esc(v.type)}">${esc(evLabel(v.type))}</span> `:''}<b>${esc(pretty(v.date))}</b>, ${esc(v.label)}</span>${v.pub?`<span class="ag-n" aria-label="${yes} said yes">${turnoutBar(yes,no)}<span>${yes}</span></span>`:'<span></span>'}${v.pub?'<span></span>':'<span class="pill">Draft</span>'}</button>`}).join('')}</div>`:'<p class="muted small" style="margin:0">Nothing coming up. Pick a day on the calendar to plan a training or add an event.</p>'}</section>`;
  const unsaved=S.draft&&S.dirty?`<div class="banner">You have unsaved changes on ${esc(pretty(S.draft.date))}. <button class="ghost" data-act="openPlan" data-date="${S.draft.date}">Go back to it</button></div>`:'';
  const waiting=S.reqs.length?`<div class="banner">${S.reqs.length} ${S.reqs.length===1?'person is':'people are'} waiting to be linked to their name. <a href="#members">Review in Members</a></div>`:'';
  return `${waiting}${unsaved}<div class="cols"><div class="stack">${grid}</div><div class="stack">${lastMinuteHTML()}${panel}${upcoming}${weeklyHTML()}</div></div>`;
}
function requestsHTML(){
  if(!S.reqs.length)return '';
  const ms=[...S.members].sort((a,b)=>a.name.localeCompare(b.name));
  return `<section class="card" style="margin-bottom:16px"><div class="card-h"><h2>New logins</h2><span class="small muted">${S.reqs.length} waiting</span></div>
    <p class="small muted" style="margin:0">These people logged in with Telegram and picked a name. Check it's really them, then approve.</p>
    <div class="list">${S.reqs.map(r=>{const other=S.links[r.memberId]&&S.links[r.memberId]!==r.id;
      return `<div class="li req"><div><div class="nm">${esc(r.tgName||'Telegram user')}${r.tgUsername?` <span class="muted small">@${esc(r.tgUsername)}</span>`:''}</div>
        <label class="small muted" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">says they're <select id="rq-${esc(r.id)}" aria-label="Member for ${esc(r.tgName||'this login')}">${ms.map(m=>`<option value="${esc(m.id)}"${m.id===r.memberId?' selected':''}>${esc(m.name)}</option>`).join('')}</select></label>
        ${other?'<div class="small" style="color:var(--warn)">That name is already linked to another Telegram account. Approving moves it here.</div>':''}</div>
        <div class="row"><button class="primary" data-act="reqOk" data-id="${esc(r.id)}">Approve</button><button class="ghost danger" data-act="reqNo" data-id="${esc(r.id)}">${S.confirm==='rq'+r.id?'Tap again':'Not them'}</button></div></div>`}).join('')}</div></section>`;
}
// ---------- Club data: backup, restore, and starting a new term ----------
const BACKUP=['members','roster','drills','sessions','events','rsvps','rsvpNotes','eventReplies','photos','tgIndex','claims','admins'];
function dataHTML(){
  const t=S.term,ms=[...S.members].sort((a,b)=>a.name.localeCompare(b.name));
  const n=t?Object.values(t.leave).filter(Boolean).length:0;
  const rs=S.restore;
  return `<section class="card"><h2>Club data</h2>
    <p class="small muted" style="margin:0">The free plan keeps no backups of its own. Download one now and then, and before big changes.</p>
    <div class="row"><button data-act="backup"${S.busy?' disabled':''}>${S.busy?'Working…':'Download backup'}</button>
      <label class="btnlink" style="background:var(--surface);color:var(--ink);border:1px solid var(--line2)">Load a backup<input type="file" id="restore-file" accept="application/json,.json" hidden></label></div>
    ${rs?`<div class="banner"><b>Load this backup?</b> From ${esc(rs.when)}: ${esc(rs.summary)}. Records with the same name are replaced; nothing else is deleted. Logins and excos are not changed.
      <div class="row" style="margin-top:8px"><button class="primary" data-act="restoreGo"${S.busy?' disabled':''}>${S.confirm==='restore'?'Tap again to load it':'Load it'}</button><button class="ghost" data-act="restoreCancel">Cancel</button></div></div>`:''}
  </section>
  <section class="card"><div class="card-h"><h2>New term</h2>${t?'<button class="ghost" data-act="termOpen">Close</button>':''}</div>
    <p class="small muted" style="margin:0">Tick everyone who has left. They're removed with their Telegram link, @username and photo, so they can't log in any more. Past trainings and replies are kept. A backup downloads first.</p>
    ${t?`<div class="row small"><button class="ghost" data-act="termAll" data-v="1">Tick all</button><button class="ghost" data-act="termAll" data-v="0">Untick all</button><span class="muted">${n} leaving</span></div>
      <div class="term-list">${ms.map(m=>`<label class="check"><input type="checkbox" data-term="${esc(m.id)}"${t.leave[m.id]?' checked':''}><span>${av(m,24)}${esc(m.name)}${S.links[m.id]?' <span class="muted small">· linked</span>':''}</span></label>`).join('')}</div>
      <div class="row"><button class="primary danger" data-act="termGo"${n&&!S.busy?'':' disabled'}>${S.busy?'Working…':S.confirm==='term'?`Tap again to remove ${n}`:`Back up and remove ${n}`}</button></div>`
      :'<div class="row"><button class="danger outline" data-act="termOpen">Start new term…</button></div>'}
  </section>`;
}
// Everything stored for these members, except their past replies: name, details, @username, Telegram links, photo, open link requests.
async function removeMembers(ids){
  const ops=[];
  for(const id of ids){const m=S.members.find(m=>m.id===id);
    ops.push(['delete','members/'+id],['delete','roster/'+id],['delete','photos/'+id]);
    if(m&&m.tg)ops.push(['delete','tgIndex/'+m.tg]);
    S.claims.filter(c=>c.memberId===id).forEach(c=>ops.push(['delete','claims/'+c.uid]));
    S.reqs.filter(r=>r.memberId===id).forEach(r=>ops.push(['delete','linkRequests/'+r.id]))}
  for(let i=0;i<ops.length;i+=400)await S.db.batch(ops.slice(i,i+400));
}
// Firestore dates become {"__time": "..."} in the file and turn back into dates when loaded.
const toPlain=v=>v&&typeof v.toDate==='function'?{__time:v.toDate().toISOString()}:Array.isArray(v)?v.map(toPlain):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,toPlain(x)])):v;
const fromPlain=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===1&&typeof v.__time==='string'?new Date(v.__time):Array.isArray(v)?v.map(fromPlain):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,fromPlain(x)])):v;
async function downloadBackup(){
  const out={app:'smu-softball',version:2,at:new Date().toISOString(),by:S.user.uid,collections:{}};let n=0;
  for(const c of BACKUP){const snap=await S.db.collection(c).get();out.collections[c]=Object.fromEntries(snap.docs.map(d=>[d.id,toPlain(d.data())]));n+=snap.docs.length}
  // The roster import reads these two lists, so this file also works there.
  out.members=Object.entries(out.collections.members).map(([id,v])=>({id,...v}));
  out.drills=Object.entries(out.collections.drills).map(([id,v])=>({id,...v}));
  const blob=new Blob([JSON.stringify(out)],{type:'application/json'}),url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=`smu-softball-backup-${sgToday()}.json`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
  return n;
}
const RESTORE=['members','roster','drills','sessions','events','rsvps','rsvpNotes','eventReplies','photos','tgIndex'];
async function readBackup(file){
  let data;try{data=JSON.parse(await file.text())}catch(e){return toast("That file isn't a planner backup.")}
  if(!data||data.app!=='smu-softball'||!data.collections)return toast("That file isn't a planner backup.");
  const c=data.collections,count=k=>Object.keys(c[k]||{}).length;
  S.restore={data,when:data.at?new Date(data.at).toLocaleString('en-SG',{day:'numeric',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'Asia/Singapore'}):'an unknown date',
    summary:`${count('members')} members, ${count('drills')} drills, ${count('sessions')} trainings, ${count('events')} events, ${count('rsvps')+count('eventReplies')} replies`};
  render();
}
async function restoreBackup(data){
  const ops=[];
  for(const c of RESTORE)for(const [id,v] of Object.entries(data.collections[c]||{})){
    if(!/^[^/]{1,200}$/.test(id))continue;let d=fromPlain(v);
    if(c==='photos')d={src:String(d.src||''),by:S.user.uid,at:String(d.at||'').slice(0,40)};
    ops.push(['set',c+'/'+id,d])}
  for(let i=0;i<ops.length;i+=400)await S.db.batch(ops.slice(i,i+400));
}
// Once members can see a training or event, edits to when or where are remembered with the old values,
// so the member page can say "Changed: now at Kallang (was MPSH)". Changing it back clears the note.
function changedOf(live,next,keys){
  if(!live||!live.published)return live&&live.changedFrom?{changedFrom:live.changedFrom,changedAt:live.changedAt||''}:{};
  const from={...(live.changedFrom||{})};let now=false;
  for(const k of keys)if((live[k]??'')!==(next[k]??'')){if(!(k in from))from[k]=live[k]??'';now=true}
  for(const k of Object.keys(from))if((from[k]??'')===(next[k]??''))delete from[k];
  return Object.keys(from).length?{changedFrom:from,changedAt:now?new Date().toISOString():(live.changedAt||new Date().toISOString())}:{};
}
function markChanged(d,live,keys){delete d.changedFrom;delete d.changedAt;Object.assign(d,changedOf(live,d,keys))}
function adminName(a){if(a.name)return a.name;const mid=Object.keys(S.links).find(k=>S.links[k]===a.id);const m=mid&&S.members.find(m=>m.id===mid);return m?m.name:''}
// Posting a training to the club's Telegram group. The Worker checks you're an exco and that it's published.
// The "Post to the Telegram group" button and the line under it, kept apart so the button can sit beside "Edit details".
function postBtn(d){
  if(!telegramEnabled)return '';
  const live=S.sessions[d.date];const ready=live&&live.published&&!S.dirty;const at=live&&live.announcedAt;
  return `<button data-act="announce"${ready&&!S.posting?'':' disabled'}>${S.posting?'Posting…':S.confirm==='announce'?'Tap again to post it again':at?'Post to the group again':'Post to the Telegram group'}</button>`;
}
function postNote(d){
  const live=S.sessions[d.date];const at=live&&live.announcedAt;
  return !live||!live.published?'Tick "Members can see this training" and save first.':S.dirty?'Save your changes first.':at?`Posted ${esc(new Date(at).toLocaleString('en-SG',{weekday:'short',day:'numeric',month:'short',hour:'numeric',minute:'2-digit',timeZone:'Asia/Singapore'}))}.`:'The bot posts the date, time and venue with buttons to reply right in Telegram.';
}
function postHTML(d){return telegramEnabled?`<div class="row post-row">${postBtn(d)}<span class="small muted">${postNote(d)}</span></div>`:''}
function isOwner(){return !!(S.user&&owner&&S.user.uid===owner)}
function excosHTML(){
  const me=S.user&&S.user.uid,myEmail=S.user&&S.user.email;
  const ids=new Set(S.admins.map(a=>a.id));
  const linked=Object.entries(S.links).filter(([,tg])=>!ids.has(tg)).map(([mid,tg])=>({tg,m:S.members.find(m=>m.id===mid)})).filter(x=>x.m).sort((a,b)=>a.m.name.localeCompare(b.m.name));
  const own=isOwner();
  return `<section class="card"><h2>Excos</h2><p class="small muted" style="margin:0">Excos can open this planner. ${own?"Everyone's code is on their profile in the member view.":'Only the club owner can add or remove excos.'}</p>
    <div class="list">${S.admins.map(a=>{const self=a.id===me||a.id===myEmail;const n=adminName(a);return `<div class="li"><div><div class="nm">${esc(n||'No name')}${self?' <span class="muted small">(you)</span>':''}</div><div class="small muted code">${esc(a.id)}</div></div>
      ${self||!own?'':`<button class="ghost danger" data-act="exDel" data-id="${esc(a.id)}">${S.confirm==='ex'+a.id?'Tap again':'Remove'}</button>`}</div>`}).join('')}</div>
    ${own?`<div style="display:grid;gap:6px"><span class="eyebrow">Add an exco</span>
      <div class="row ex-add">${linked.length?`<select id="ex-pick" data-ex-pick="1" aria-label="Member to make an exco"><option value="">Pick a member who has logged in…</option>${linked.map(x=>`<option value="${esc(x.tg)}"${S.exCode===x.tg?' selected':''}>${esc(x.m.name)}</option>`).join('')}</select>`:'<span class="small muted" style="flex:1">Nobody else has logged in yet. Once they have, pick them here, or add them by code below.</span>'}
      <button class="primary" data-act="exAdd"${S.readOnly?' disabled':''}>Add exco</button></div></div>
    <details${linked.length?'':' open'}><summary class="small">Or add by code</summary><div class="g2"><label class="f">Their code<input id="ex-code" data-input="exCode" value="${esc(S.exCode)}" placeholder="tg:123456789" autocomplete="off" spellcheck="false"></label>
      <label class="f">Name (optional)<input id="ex-name" data-input="exName" value="${esc(S.exName)}" placeholder="e.g. Captain" autocomplete="off"></label></div>
      <span class="small muted">Their code is on their profile in the member page.</span></details>`:''}
  </section>`;
}

function gCount(r){const f=r.filter(m=>m.gender==='F').length,m=r.filter(m=>m.gender==='M').length;const t=[f&&f+'F',m&&m+'M'].filter(Boolean).join(' ');return t?', '+t:''}
// A member's reply: status is yes, late, early or no (older replies only have going).
function reply(date,id){const v=(S.rinfo[date]||{})[id];if(!v)return null;return {...v,status:v.status||(v.going?'yes':'no')}}
const STATUS={yes:'Coming',late:'Coming late',early:'Leaving early',no:"Can't make it"};
function replyNote(r){return [r.time&&(r.status==='late'?'arrives ':r.status==='early'?'leaves ':'')+fmt(toMin(r.time)),r.reason].filter(Boolean).join(', ')}
function rsMark(date,id){const r=reply(date,id);if(!r)return '';const note=esc(STATUS[r.status]+(replyNote(r)?': '+replyNote(r):''));
  return r.status==='yes'?`<span class="rs yes" title="${note}">✓</span>`:r.status==='late'?`<span class="rs late" title="${note}">L</span>`:r.status==='early'?`<span class="rs late" title="${note}">E</span>`:`<span class="rs no" title="${note}">✕</span>`}
function rsvpSummary(d,list){
  const rv=S.rsvps[d.date]||{};const yes=list.filter(m=>rv[m.id]===true),no=list.filter(m=>rv[m.id]===false);
  if(!d.published&&!yes.length&&!no.length)return `<p class="small muted" style="margin:0">Tick "Members can see this training" and save to open the poll in the member view.</p>`;
  const missing=yes.filter(m=>!d.attendees.includes(m.id)).length;
  const notes=list.map(m=>({m,r:reply(d.date,m.id)})).filter(x=>x.r&&(x.r.status!=='yes'&&(x.r.reason||x.r.time||x.r.status!=='no')));
  const late=notes.filter(x=>x.r.status==='late').length,early=notes.filter(x=>x.r.status==='early').length;
  return `<div class="row small"><span class="pill good">${yes.length} coming</span>${late?`<span class="pill warn">${late} late</span>`:''}${early?`<span class="pill warn">${early} leaving early</span>`:''}${no.length?`<span class="pill bad">${no.length} can't</span>`:''}<span class="muted">${list.length-yes.length-no.length} no reply</span>${missing?`<button data-act="rsvpYes">Tick the ${missing} who said yes</button>`:''}</div>
    ${d.published&&list.length-yes.length-no.length?(()=>{const left=list.filter(m=>!(m.id in rv)).sort((a,b)=>a.name.localeCompare(b.name));
      return `<details><summary class="small">Who hasn't replied (${left.length})</summary><div class="chips">${left.map(m=>`<span class="chip">${av(m,22)}${esc(m.name)}</span>`).join('')}</div>
        <div class="row"><button class="ghost" data-act="copyAt" data-ids="${esc(left.map(m=>m.id).join(','))}">Copy their @usernames</button></div></details>`})():''}
    ${notes.length?`<details><summary class="small">Late, leaving early and reasons (${notes.length})</summary><div class="list notes">${notes.sort((a,b)=>a.m.name.localeCompare(b.m.name)).map(({m,r})=>`<div class="li"><div><div class="nm">${esc(m.name)} <span class="pill ${r.status==='no'?'bad':'warn'}" style="padding:0 6px;font-size:11px">${esc(STATUS[r.status])}</span>${r.prev&&r.prev!==r.status?` <span class="small muted">was ${esc(STATUS[r.prev].toLowerCase())}</span>`:''}</div>${replyNote(r)?`<div class="small muted">${esc(replyNote(r))}</div>`:''}</div></div>`).join('')}</div></details>`:''}`;
}
// Replies changed in the 6 hours before a training starts, for trainings in the next 2 days.
function lastMinute(){
  const now=Date.now(),out=[];
  for(const x of Object.values(S.sessions)){if(!x.published)continue;const st=Date.parse(x.date+'T'+(x.start||'15:30')+':00+08:00');if(st<now-3*3600e3||st>now+48*3600e3)continue;
    for(const [id,v] of Object.entries(S.rinfo[x.date]||{})){const at=Date.parse(v.at);if(!(at>=st-6*3600e3))continue;const r=reply(x.date,id);if(r.status==='yes'&&!r.prev)continue;
      const m=S.members.find(m=>m.id===id);if(m)out.push({x,m,r,at})}}
  return out.sort((a,b)=>b.at-a.at);
}
function lastMinuteHTML(){const l=lastMinute();if(!l.length)return '';
  return `<section class="card lastmin"><div class="card-h"><h2>Last-minute changes</h2><span class="small muted">in the 6 hours before training</span></div><div class="list">${l.slice(0,12).map(({x,m,r,at})=>`<div class="li"><div><div class="nm">${esc(m.name)} <span class="pill ${r.status==='no'?'bad':r.status==='yes'?'good':'warn'}" style="padding:0 6px;font-size:11px">${esc(STATUS[r.status])}</span>${r.prev&&r.prev!==r.status?` <span class="small muted">was ${esc(STATUS[r.prev].toLowerCase())}</span>`:''}</div><div class="small muted">${esc(pretty(x.date))} · ${new Date(at).toLocaleString('en-SG',{weekday:'short',hour:'numeric',minute:'2-digit',timeZone:'Asia/Singapore'})}${replyNote(r)?' · '+esc(replyNote(r)):''}</div></div></div>`).join('')}</div></section>`}
function dots(n){return `<span class="dots" aria-label="Level ${n} of 5">${[1,2,3,4,5].map(i=>`<i class="${i<=n?'on':''}"></i>`).join('')}</span>`}

function membersHTML(){
  const ms=[...S.members].sort((a,b)=>a.name.localeCompare(b.name));
  const counts=[1,2,3,4,5].map(l=>ms.filter(m=>m.level===l).length);
  const f=S.mf;
  const nP=ms.filter(m=>(m.pos||[]).includes('P')).length,nC=ms.filter(m=>(m.pos||[]).includes('C')).length,nF=ms.filter(m=>m.gender==='F').length,nM=ms.filter(m=>m.gender==='M').length;
  const lv=counts.map((c,i)=>c?`${c} ${LEVELS[i+1].toLowerCase()}`:'').filter(Boolean).join(', ');
  const summary=ms.length?`<section class="card sumstrip" aria-label="Team summary"><p style="margin:0"><b>${ms.length} members</b>: ${nP} pitcher${nP===1?'':'s'}, ${nC} catcher${nC===1?'':'s'}, ${nF} women and ${nM} men.</p>
      ${lv?`<p class="small muted" style="margin:4px 0 0">Levels: ${lv} (average ${avg(ms.map(m=>m.level||0)).toFixed(1)}).</p>`:''}</section>`:'';
  const form=`<section class="card"><h2>${f.id?'Edit member':'Add a member'}</h2>
    <label class="f">Name<input id="mf-name" data-input="mf.name" value="${esc(f.name)}" placeholder="As shown in the Telegram group" autocomplete="off"></label>
    ${telegramEnabled?`<label class="f">Telegram @username<input id="mf-tg" data-input="mf.tg" value="${esc(f.tg)}" placeholder="@username" autocomplete="off" autocapitalize="off" spellcheck="false"><span class="small muted" style="font-weight:400">When they log in with this Telegram, they're linked to this name automatically.</span></label>`:''}
    <div style="display:grid;gap:6px"><span class="eyebrow">Proficiency level</span>
      <div class="seg seg-lvl" role="group" aria-label="Proficiency level">${[1,2,3,4,5].map(l=>`<button data-act="mlevel" data-n="${l}" aria-pressed="${f.level===l}"><b>${l}</b><span>${LEVELS[l]}</span></button>`).join('')}</div></div>
    <div style="display:grid;gap:6px"><span class="eyebrow">Gender</span>
      <div class="seg" role="group" aria-label="Gender" style="justify-self:start">${GENDER.map(([k,l])=>`<button data-act="mgender" data-g="${k}" aria-pressed="${f.gender===k}">${l}</button>`).join('')}</div></div>
    <div style="display:grid;gap:6px"><span class="eyebrow">Positions</span>
      <div class="chips">${POS.map(([k,l])=>`<button class="chip" data-act="mpos" data-p="${k}" aria-pressed="${f.pos.includes(k)}">${l}</button>`).join('')}</div></div>
    <div class="row"><button class="primary" data-act="msave"${S.readOnly?' disabled':''}>${f.id?'Save changes':'Add member'}</button><button data-act="mcancel">Cancel</button>${f.id?`<button class="ghost danger" data-act="mdel" data-id="${esc(f.id)}" style="margin-left:auto">${S.confirm==='m'+f.id?'Tap again to delete':'Delete member'}</button>`:''}</div>
  </section>`;
  const formOpen=S.mfOpen||!!f.id||!ms.length;
  // Search and quick filters, so a 20+ roster stays easy to scan on a phone.
  const q=String(S.mq||'').trim().toLowerCase(),fl=S.mfil||'all';
  const unlinked=ms.filter(m=>!S.links[m.id]).length;
  const FILTERS=[['all','All'],['P','Pitchers'],['C','Catchers'],['new','New (L1–2)'],['nolink',`Not linked (${unlinked})`]];
  const shown=ms.filter(m=>(!q||m.name.toLowerCase().includes(q)||String(m.tg||'').includes(q.replace(/^@/,'')))
    &&(fl==='all'||(fl==='nolink'?!S.links[m.id]:fl==='new'?(m.level||0)<=2:(m.pos||[]).includes(fl))));
  const tag=(t,c='')=>`<span class="tag ${c}">${t}</span>`;
  const list=`<section class="card"><div class="card-h"><h2>Roster</h2><div class="row"><span class="small muted">${ms.length} members</span>${formOpen?'':'<button class="primary" data-act="mnew">+ Add member</button>'}</div></div>${ms.length?`
    <label class="search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg><span class="sr">Search members</span><input id="m-q" data-input="mq" value="${esc(S.mq||'')}" placeholder="Search ${ms.length} members" autocomplete="off" spellcheck="false"></label>
    <div class="chips" role="group" aria-label="Show">${FILTERS.map(([k,l])=>`<button class="chip" data-act="mfil" data-v="${k}" aria-pressed="${fl===k}">${l}</button>`).join('')}</div>
    <div class="list roster">${shown.map(m=>`<button class="li" data-act="medit" data-id="${esc(m.id)}" aria-label="Edit ${esc(m.name)}"><span class="person">${av(m,38)}<span><span class="nm">${esc(m.name)}${m.tg?` <span class="muted small" style="font-weight:500">@${esc(m.tg)}</span>`:''}</span>
        <span class="small muted">${esc([`Level ${m.level||'?'}`,...(m.pos||[]).map(p=>((POS.find(x=>x[0]===p)||[,p])[1]).toLowerCase()),m.gender?((GENDER.find(x=>x[0]===m.gender)||[,''])[1]).toLowerCase():''].filter(Boolean).join(', '))}${!S.links[m.id]&&unlinked*2<ms.length?' <span class="warn-txt">not linked yet</span>':''}</span></span></span>
        <svg class="go" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>`).join('')||'<p class="small muted" style="margin:0;padding:12px">Nobody matches. Try another name or filter.</p>'}</div>`
    :'<div class="empty">Your roster is empty. Add each player with a level from 1 (new) to 5 (standout) so teams can be balanced.</div>'}</section>`;
  const nouser=ms.filter(m=>!m.tg).length;
  const tgCard=`<section class="card"><div class="card-h"><h2>Telegram usernames</h2><span class="small muted">${ms.length-nouser} of ${ms.length} added</span></div>
    <p class="small muted" style="margin:0">Members whose @username is here are linked automatically when they log in. Anyone else picks their name and you approve them under New logins.</p>
    <details${S.tgPaste?' open':''}><summary class="small">Paste a list</summary><div style="display:grid;gap:8px">
      <textarea id="tg-paste" data-input="tgPaste" placeholder="One per line, e.g.&#10;Jane Tan @janetan&#10;Alex Lim - @alexl">${esc(S.tgPaste||'')}</textarea>
      <div class="row"><button data-act="tgPasteSave">Save usernames</button><span class="small muted">${esc(S.tgMsg||'')}</span></div></div></details></section>`;
  S.tgCard=tgCard;
  const imp=ms.length?'':`<section class="card"><h2>Import roster</h2><p class="small muted" style="margin:0">Load the backup file with your members and drills to get started.</p><input type="file" id="import-file" accept="application/json,.json"></section>`;
  return `${requestsHTML()}${summary}<div class="cols wide-left"><div class="stack">${formOpen?form:''}${imp}${list}</div><div class="stack">${statsHTML()}</div></div>`;
}

// Club settings: tools you use a few times a term, kept away from the everyday Members tab.
function clubHTML(){
  membersHTML();
  const ms=S.members;
  const me=`<section class="card"><h2>Your account</h2><p class="small muted" style="margin:0">Signed in as an exco on this device.</p><div class="row"><a class="btnlink" href="index.html">Member view</a><button data-act="signout">Sign out</button></div></section>`;
  return `<div class="cols"><div class="stack">${excosHTML()}${ms.length?S.tgCard:''}</div><div class="stack">${dataHTML()}${me}</div></div>`;
}

function drillsHTML(){
  const f=S.df;
  const form=`<section class="card"><h2>${f.id?'Edit drill':'Add a drill'}</h2>
    <label class="f">Name<input id="df-name" data-input="df.name" value="${esc(f.name)}" placeholder="e.g. Soft toss" autocomplete="off"></label>
    <div class="g2"><label class="f">Usual minutes<input type="number" min="0" step="5" id="df-min" data-input="df.minutes" value="${f.minutes}"></label>
      <label class="f">Type<select id="df-cat" data-dchange="category">${CATS.map(([k,l])=>`<option value="${k}"${k===f.category?' selected':''}>${l}</option>`).join('')}</select></label></div>
    <div style="display:grid;gap:6px"><span class="eyebrow">Works at</span><div class="chips">${[['MPSH','MPSH'],['Field','Field (Kallang, Jurong)']].map(([k,l])=>`<button class="chip" data-act="dvenue" data-v="${k}" aria-pressed="${f.venues.includes(k)}">${l}</button>`).join('')}</div></div>
    <label class="check"><input type="checkbox" id="df-station" data-dchange="station"${f.station?' checked':''}><span>Runs as a station alongside other drills, with teams rotating through</span></label>
    <label class="check"><input type="checkbox" id="df-auto" data-dchange="auto"${f.auto?' checked':''}><span>Include when building a plan automatically</span></label>
    <label class="f">Notes<textarea id="df-notes" data-input="df.notes" placeholder="Equipment, setup, coaching points" style="min-height:60px">${esc(f.notes)}</textarea></label>
    <div class="row"><button class="primary" data-act="dsave"${S.readOnly?' disabled':''}>${f.id?'Save changes':'Add drill'}</button>${S.drills.length?'<button data-act="dcancel">Cancel</button>':''}${f.id?`<button class="ghost danger" data-act="ddel" data-id="${esc(f.id)}" style="margin-left:auto">${S.confirm==='d'+f.id?'Tap again to delete':'Delete drill'}</button>`:''}</div>
  </section>`;
  const formOpen=S.dfOpen||!!f.id||!S.drills.length;
  const groups=CATS.map(([k,l])=>{const xs=S.drills.filter(x=>x.category===k).sort(byOrder);if(!xs.length)return '';
    return `<div style="display:grid;gap:6px"><span class="eyebrow">${l}</span><div class="list">${xs.map(x=>`<div class="li"><div><div class="nm">${esc(x.name)} <span class="muted small">· ${x.minutes} min</span></div>
      <div class="small muted">${esc((x.venues||[]).join(' + '))}${x.station?', station':''}${x.auto?', in auto plan':''}${x.notes?'. '+esc(x.notes):''}</div></div>
      <div class="row"><button class="ghost" data-act="dedit" data-id="${esc(x.id)}">Edit</button></div></div>`).join('')}</div></div>`}).join('');
  const lib=`<section class="card"><div class="card-h"><h2>Drill library</h2>${formOpen?'':'<button class="primary" data-act="dnew">+ Add drill</button>'}</div>${S.drills.length?groups:'<div class="empty">No drills yet. Add the ones you run most, with their usual length, so plans can be built from them.</div>'}</section>`;
  // The library comes first; the form only opens to add or edit a drill.
  return formOpen?`<div class="cols"><div class="stack">${form}</div><div class="stack">${lib}</div></div>`:`<div class="stack drills-only">${lib}</div>`;
}

/* ---------- game lineups (one per team, stored in the session plan) ---------- */
const SLOTS=[['P','Pitcher',200,262],['C','Catcher',200,358],['1B','First base',300,240],['2B','Second base',256,178],['SS','Shortstop',144,178],['3B','Third base',100,240],['LF','Left field',74,104],['CF','Centre field',200,52],['RF','Right field',326,104],['R','Rover',200,122]];
const SLOTFIT={P:'P',C:'C','1B':'IF','2B':'IF','SS':'IF','3B':'IF',LF:'OF',CF:'OF',RF:'OF',R:'OF'};
const activeSlots=lu=>SLOTS.filter(x=>x[0]!=='R'||lu.useSF!==false);
const mem=id=>S.members.find(m=>m.id===id);
function shortName(n){n=String(n||'');if(n.includes(',')){const[a,b]=n.split(',');return b.trim()+' '+a.trim().split(' ')[0]}return n}
function LU(){const d=S.draft;if(!d.lineups)d.lineups={};if(S.luTeam>=d.numTeams)S.luTeam=0;const k=String(S.luTeam);if(!d.lineups[k])d.lineups[k]={slots:{},order:[],useSF:true};return d.lineups[k]}
function hasGame(d){return d.blocks.some(b=>b.category==='game')}
function poolPlayers(lu){
  const ps=teamRoster(S.draft,S.luTeam);
  Object.values(lu.slots).forEach(id=>{if(id&&!ps.some(m=>m.id===id)){const m=mem(id);if(m)ps.push(m)}});
  return ps.sort((a,b)=>a.name.localeCompare(b.name));
}
function onField(lu){return activeSlots(lu).map(x=>lu.slots[x[0]]).filter(id=>id&&mem(id))}
function battingOrder(lu){const f=onField(lu);return [...(lu.order||[]).filter(id=>f.includes(id)),...f.filter(id=>!(lu.order||[]).includes(id))]}
function assign(id,from,to){
  const sl=LU().slots;
  if(to==='bench'){if(from!=='bench')delete sl[from]}
  else{const occ=sl[to];for(const k in sl)if(sl[k]===id)delete sl[k];sl[to]=id;if(from!=='bench'&&from!==to&&occ&&occ!==id)sl[from]=occ}
  markDirty();
}
function fits(m,k){return (m.pos||[]).includes(SLOTFIT[k])}
function autoFill(lu){
  const used=new Set(onField(lu));
  const bench=()=>poolPlayers(lu).filter(m=>!used.has(m.id)).sort((a,b)=>(b.level||0)-(a.level||0));
  for(const pass of [true,false])for(const [k] of activeSlots(lu)){if(lu.slots[k])continue;const m=bench().find(m=>!pass||fits(m,k));if(m){lu.slots[k]=m.id;used.add(m.id)}}
}
function fieldSVG(){return `<svg viewBox="0 0 400 390" aria-hidden="true">
  <path d="M200 350 L16 166 Q200 -64 384 166 Z" fill="var(--grass)"/>
  <path d="M200 350 L16 166 Q200 -64 384 166 Z" fill="none" stroke="var(--chalk)" stroke-width="2" opacity=".7"/>
  <path d="M200 362 L88 250 Q200 112 312 250 Z" fill="var(--dirt)"/>
  <path d="M200 334 L268 266 L200 198 L132 266 Z" fill="var(--grass2)"/>
  <path d="M200 350 L292 258 L200 166 L108 258 Z" fill="none" stroke="var(--chalk)" stroke-width="2"/>
  <circle cx="200" cy="262" r="9" fill="var(--dirt)" stroke="var(--chalk)" stroke-width="1.5"/>
  <rect x="286" y="252" width="12" height="12" transform="rotate(45 292 258)" fill="var(--chalk)"/>
  <rect x="194" y="160" width="12" height="12" transform="rotate(45 200 166)" fill="var(--chalk)"/>
  <rect x="102" y="252" width="12" height="12" transform="rotate(45 108 258)" fill="var(--chalk)"/>
  <path d="M193 346 h14 v6 l-7 6 l-7 -6 z" fill="var(--chalk)"/></svg>`}

function gameHTML(d){
  if(!hasGame(d)){
    const g=S.drills.find(x=>x.category==='game');
    return `<section class="card"><div class="card-h"><h2>Game lineups</h2>${g?`<button data-act="addGame">Add a game to this plan</button>`:''}</div><p class="small muted" style="margin:0">When the timeline includes a game, you can set each team's fielding positions and batting order here.</p></section>`;
  }
  const lu=LU(),sel=S.sel,t=S.luTeam;
  const ps=poolPlayers(lu),fieldIds=onField(lu);
  const bench=ps.filter(m=>!fieldIds.includes(m.id));
  const fm=fieldIds.map(mem),need=activeSlots(lu).length;
  const head=`<div class="card-h"><h2>Game lineups</h2><div class="row">
      <div class="seg" role="group" aria-label="Team">${Array.from({length:d.numTeams},(_,k)=>`<button data-act="luTeam" data-n="${k}" aria-pressed="${k===t}"><span class="tdot t${k}"></span>Team ${TEAM[k]}</button>`).join('')}</div>
      <div class="seg" role="group" aria-label="View">${[['field','Field'],['list','List']].map(([k,l])=>`<button data-act="luView" data-v="${k}" aria-pressed="${S.luView===k}">${l}</button>`).join('')}</div></div></div>
    <div class="row small"><span class="pill ${fieldIds.length===need?'good':'warn'}">${fieldIds.length}/${need} on the field</span>${fm.length?`<span class="muted">Avg level ${avg(fm.map(m=>m.level||0)).toFixed(1)}${gCount(fm)}</span>`:''}
      <label class="check small"><input type="checkbox" id="lu-sf" data-lf="useSF"${lu.useSF!==false?' checked':''}><span>Play a rover (10 fielders)</span></label></div>`;
  let main;
  if(!ps.length)main=`<div class="empty">Team ${TEAM[t]} has nobody yet. Tick who's coming in Attendance and the teams fill in.</div>`;
  else if(S.luView==='field'){
    main=`<div class="pitch">${fieldSVG()}${activeSlots(lu).map(([k,l,x,y])=>{const m=mem(lu.slots[k]);
      return `<button class="slot${m?'':' empty'}${m&&(m.pos||[]).length&&!fits(m,k)?' off':''}" style="left:${x/4}%;top:${y/3.9}%" data-act="luSlot" data-slot="${k}" ${m?`data-drag="${esc(m.id)}" data-from="${k}"`:''} aria-pressed="${!!(sel&&sel.from===k)}" aria-label="${l}${m?': '+esc(m.name):', empty'}"><b>${k}</b><span class="nm">${m?esc(shortName(m.name)):'Empty'}</span></button>`}).join('')}</div>
      <div class="bench" data-bench="1" data-act="luBench"><div class="card-h"><h3>Team ${TEAM[t]} bench (${bench.length})</h3><span class="small muted">${sel&&sel.from!=='bench'?'Tap here to move the selected player to the bench':'Drop a player here to take them off the field'}</span></div>
      <div class="chips">${bench.map(m=>`<button class="chip${sel&&sel.id===m.id?' sel':''}" data-act="luTap" data-id="${esc(m.id)}" data-drag="${esc(m.id)}" data-from="bench">${esc(shortName(m.name))}<span class="pos">${esc([m.gender,...(m.pos||[])].filter(Boolean).join(' '))}</span><span class="lvl">L${m.level||'?'}</span></button>`).join('')||'<span class="small muted">Everyone on this team is on the field.</span>'}</div></div>
      <p class="small muted" style="margin:0">Drag players onto a position, or tap a player and then tap a position. On a phone, hold a player for a moment before dragging. An orange border means the player doesn't usually play there.</p>`;
  }else{
    main=`<div style="overflow-x:auto"><table class="ltable"><thead><tr><th>Pos</th><th>Player</th><th>Level</th></tr></thead><tbody>
      ${activeSlots(lu).map(([k,l])=>{const m=mem(lu.slots[k]);return `<tr><td title="${l}">${k}</td><td><select id="ls-${k}" data-lslot="${k}" aria-label="${l}"><option value="">— ${l} —</option>${ps.map(p=>`<option value="${esc(p.id)}"${m&&p.id===m.id?' selected':''}>${esc(p.name)}${(p.pos||[]).length?' ('+esc(p.pos.join('/'))+')':''}${fieldIds.includes(p.id)&&!(m&&p.id===m.id)?' · on field':''}</option>`).join('')}</select></td><td>${m?`<span class="lvl">L${m.level||'?'}</span>${(m.pos||[]).length&&!fits(m,k)?' <span class="small" style="color:var(--warn)">out of position</span>':''}`:''}</td></tr>`}).join('')}
    </tbody></table></div>`;
  }
  const bo=battingOrder(lu);
  const order=`<div style="display:grid;gap:8px;align-content:start"><h3>Team ${TEAM[t]} batting order</h3>${bo.length?`<div class="list order">${bo.map((id,i)=>{const m=mem(id);const k=Object.keys(lu.slots).find(x=>lu.slots[x]===id);return `<div class="li"><span class="n">${i+1}</span><span><b>${esc(m.name)}</b> <span class="muted small">${k}</span></span><div class="ctrl"><button class="ghost" data-act="boUp" data-i="${i}" aria-label="Bat earlier"${i?'':' disabled'}>↑</button><button class="ghost" data-act="boDown" data-i="${i}" aria-label="Bat later"${i<bo.length-1?'':' disabled'}>↓</button></div></div>`}).join('')}</div>`:'<p class="small muted" style="margin:0">Players appear here as you place them on the field.</p>'}
    <div class="row"><button data-act="luAuto">Auto-fill empty positions</button><button data-act="luClear">${S.confirm==='luclear'?'Tap again to clear':'Clear field'}</button></div></div>`;
  return `<section class="card">${head}<div class="cols"><div class="stack">${main}</div>${order}</div></section>`;
}
function lineupLines(d){const out=[];if(!hasGame(d)||!d.lineups)return out;
  for(let t=0;t<d.numTeams;t++){const lu=d.lineups[String(t)];if(!lu||!onField(lu).length)continue;
    out.push('',`Team ${TEAM[t]} lineup`);battingOrder(lu).forEach((id,i)=>{const k=Object.keys(lu.slots).find(x=>lu.slots[x]===id);out.push(`${i+1}. ${mem(id).name} (${k})`)})}
  return out}
// Copies "@ann @ben ..." for chasing replies in the group chat.
function copyMentions(left){const at=left.filter(m=>m.tg).map(m=>'@'+m.tg);
  if(!at.length)return toast('None of them have a Telegram @username saved.');
  copyText(at.join(' '),`Copied ${at.length} @mention${at.length>1?'s':''}${left.length>at.length?` (${left.length-at.length} with no @username)`:''}`)}
function copyText(txt,msg){const done=()=>toast(msg);
  const fallback=()=>{const ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();let ok=false;try{ok=document.execCommand('copy')}catch(e){}ta.remove();ok?done():toast("Couldn't copy here. Try from a browser.")};
  try{navigator.clipboard.writeText(txt).then(done,fallback)}catch(e){fallback()}}
const A_LU=Object.assign({},{
  luTeam({n}){S.luTeam=+n;S.sel=null},
  luView({v}){S.luView=v;S.sel=null},
  luTap({id}){S.sel=S.sel&&S.sel.id===id?null:{id,from:'bench'}},
  luSlot({slot}){const lu=LU();if(S.sel){if(S.sel.from===slot){S.sel=null;return}assign(S.sel.id,S.sel.from,slot);S.sel=null}else if(lu.slots[slot])S.sel={id:lu.slots[slot],from:slot}},
  luBench(){if(S.sel&&S.sel.from!=='bench'){assign(S.sel.id,S.sel.from,'bench');S.sel=null}},
  luAuto(){autoFill(LU());markDirty()},
  luClear(){if(!armConfirm('luclear'))return;const lu=LU();lu.slots={};lu.order=[];markDirty();S.sel=null},
  boUp({i}){i=+i;const lu=LU(),o=battingOrder(lu);if(i>0){[o[i-1],o[i]]=[o[i],o[i-1]];lu.order=o;markDirty()}},
  boDown({i}){i=+i;const lu=LU(),o=battingOrder(lu);if(i<o.length-1){[o[i+1],o[i]]=[o[i],o[i+1]];lu.order=o;markDirty()}},
  addGame(){const g=S.drills.filter(x=>x.category==='game').sort(byOrder)[0];if(!g)return;const b=S.draft.blocks;const nb=drillBlock(g);const i=b.findIndex(y=>y.category==='fun'||y.category==='admin');if(i>=0)b.splice(i,0,nb);else b.push(nb);S.blocksEdited=true;markDirty()},
});

/* drag and drop: mouse drags straight away, touch after a short hold so the page can still scroll */
function dropTarget(x,y){const el=document.elementFromPoint(x,y);if(!el)return null;const sl=el.closest('[data-slot]');if(sl)return sl;return el.closest('[data-bench]')}
function clearDrop(){document.querySelectorAll('.drop').forEach(e=>e.classList.remove('drop'))}
document.addEventListener('pointerdown',e=>{
  const el=e.target.closest('[data-drag]');if(!el||S.view!=='plan'||e.button>0)return;
  const d={id:el.dataset.drag,from:el.dataset.from,x:e.clientX,y:e.clientY,touch:e.pointerType==='touch',armed:false,ghost:null,pid:e.pointerId};
  if(d.touch)d.timer=setTimeout(()=>{d.armed=true;if(navigator.vibrate)try{navigator.vibrate(15)}catch(_){}startGhost(d,d.x,d.y)},280);
  S.drag=d;
});
function startGhost(d,x,y){const m=mem(d.id);const g=document.createElement('div');g.className='dragghost';g.textContent=m?shortName(m.name):'';document.body.appendChild(g);d.ghost=g;moveGhost(d,x,y)}
function moveGhost(d,x,y){d.ghost.style.left=x+'px';d.ghost.style.top=y+'px';clearDrop();const t=dropTarget(x,y);if(t)t.classList.add('drop')}
document.addEventListener('pointermove',e=>{const d=S.drag;if(!d||e.pointerId!==d.pid)return;
  const moved=Math.hypot(e.clientX-d.x,e.clientY-d.y);
  if(!d.armed){if(d.touch){if(moved>8){clearTimeout(d.timer);S.drag=null}return}if(moved<5)return;d.armed=true;startGhost(d,e.clientX,e.clientY);return}
  if(d.ghost)moveGhost(d,e.clientX,e.clientY);
});
document.addEventListener('touchmove',e=>{if(S.drag&&S.drag.armed)e.preventDefault()},{passive:false});
document.addEventListener('contextmenu',e=>{if(S.drag&&S.drag.armed)e.preventDefault()});
function endDrag(e,cancel){const d=S.drag;if(!d||e.pointerId!==d.pid)return;clearTimeout(d.timer);S.drag=null;
  if(!d.armed)return;
  if(d.ghost)d.ghost.remove();
  const t=cancel?null:dropTarget(e.clientX,e.clientY);clearDrop();S.suppressClick=true;setTimeout(()=>S.suppressClick=false,60);
  if(!t)return;const to=t.dataset.slot||'bench';if(to===d.from)return;
  assign(d.id,d.from,to);S.sel=null;render();
}
document.addEventListener('pointerup',e=>endDrag(e,false));
document.addEventListener('pointercancel',e=>endDrag(e,true));

/* ---------- data ---------- */
let toastT;
function toast(msg){const el=$('#toast');el.textContent=msg;el.hidden=false;clearTimeout(toastT);toastT=setTimeout(()=>el.hidden=true,2600)}
async function write(fn,ok){
  if(!S.db){toast('Sign in to save changes.');return false}
  try{await fn();if(ok)toast(ok);return true}
  catch(e){if(e&&(e.code==='permission-denied'||e.code==='invalid_argument')){S.readOnly=true;toast("This change wasn't saved. You may only have view access.")}
    else if(e&&e.code==='quota_exceeded')toast('Storage is full. Delete some old plans and try again.');
    else toast("Couldn't save just now. Try again in a moment.");render();return false}
}
function markDirty(){S.dirty=true}
let confirmT;
// ---------- Who came, and attendance stats ----------
// After a training, an exco ticks who turned up. It's saved on the training straight away (not with "Save plan").
const saidYes=date=>Object.entries(S.rsvps[date]||{}).filter(([,v])=>v===true).map(([id])=>id);
async function saveCame(date,came){const ok=await write(()=>S.db.doc('sessions/'+date).update({came,cameAt:new Date().toISOString(),cameBy:S.user.uid}));
  if(ok){S.sessions[date]={...S.sessions[date],came};render()}}
function cameHTML(d){
  const live=S.sessions[d.date];
  if(!live||d.date>sgToday())return '';
  const came=new Set(live.came||[]),yes=saidYes(d.date),rinfo=S.rinfo[d.date]||{};
  const marked=Array.isArray(live.came);
  const active=S.members.filter(m=>m.active!==false);
  // Who said yes (or was ticked for the plan) first; everyone else behind "Show everyone".
  const likely=new Set([...yes,...(live.attendees||[]),...came]);
  const list=active.filter(m=>S.cameAll||likely.has(m.id)).sort((a,b)=>a.name.localeCompare(b.name));
  const noShow=yes.filter(id=>marked&&!came.has(id)&&active.some(m=>m.id===id)).length;
  const tag=id=>{const r=rinfo[id];return r&&r.status==='late'?' <span class="muted">· late</span>':r&&r.status==='early'?' <span class="muted">· left early</span>':yes.includes(id)?'':' <span class="muted">· no reply</span>'};
  return `<section class="card came-card"><div class="card-h"><h2>Who came</h2>${marked?`<span class="pill good">${came.size} came</span>`:'<span class="pill warn">Not marked yet</span>'}</div>
    <p class="small muted" style="margin:0">Tick who turned up. It saves as you go and counts towards each member's attendance.${marked&&noShow?` ${noShow} said yes but didn't come.`:''}</p>
    <div class="row"><button data-act="cameYes">Everyone who said yes came</button>${marked?`<button class="ghost" data-act="cameNone">Clear</button>`:''}</div>
    <div class="chips att">${list.map(m=>`<button class="chip" data-act="came" data-id="${esc(m.id)}" aria-pressed="${came.has(m.id)}">${av(m,24)}${esc(m.name)}${tag(m.id)}</button>`).join('')||'<span class="muted small">Nobody said yes. Show everyone to tick who came.</span>'}</div>
    <div class="row"><button class="ghost" data-act="cameAll">${S.cameAll?'Show only who said yes':'Show everyone'}</button></div></section>`;
}
// Attendance over the last few weeks: only trainings where someone marked who came count.
function statsHTML(){
  const days=S.statsDays||90,from=sgDate(Date.now()-days*864e5),today=sgToday();
  const past=Object.values(S.sessions).filter(x=>x.date>=from&&x.date<=today&&(x.published||Array.isArray(x.came)));
  const marked=past.filter(x=>Array.isArray(x.came)),unmarked=past.length-marked.length;
  const range=`<div class="seg" role="group" aria-label="Period">${[[28,'4 weeks'],[90,'3 months']].map(([n,l])=>`<button data-act="statsRange" data-n="${n}" aria-pressed="${days===n}">${l}</button>`).join('')}</div>`;
  const head=`<div class="card-h"><h2>Attendance</h2>${range}</div>`;
  if(!marked.length)return `<section class="card">${head}<p class="small muted" style="margin:0">${past.length?`${past.length} training${past.length>1?'s':''} in this period, but nobody has marked who came yet. Open a past training and tick who turned up.`:'No trainings in this period yet.'}</p></section>`;
  const rows=S.members.filter(m=>m.active!==false).map(m=>{let came=0,noShow=0,late=0,replied=0,asked=0;
    for(const x of marked){const c=x.came.includes(m.id),r=(S.rsvps[x.date]||{})[m.id],i=(S.rinfo[x.date]||{})[m.id];
      if(c)came++;if(r===true&&!c)noShow++;if(c&&i&&(i.status==='late'||i.status==='early'))late++;if(x.published){asked++;if(r!==undefined)replied++}}
    return {m,came,noShow,late,pct:Math.round(came/marked.length*100),rep:asked?Math.round(replied/asked*100):null}})
    .sort((a,b)=>b.pct-a.pct||a.m.name.localeCompare(b.m.name));
  const avgPct=Math.round(avg(rows.map(r=>r.pct)));
  const top=rows.filter(r=>r.came>0).slice(0,3);
  return `<section class="card">${head}
    <p style="margin:0">Over ${marked.length} training${marked.length===1?'':'s'}, <b>${avgPct}%</b> of the team came on average.${(()=>{const ns=rows.reduce((s,r)=>s+r.noShow,0);return ns?` ${ns} time${ns===1?'':'s'} someone said yes and didn't come.`:''})()}</p>
    ${top.length?`<p class="small" style="margin:0">Most regular: ${top.map(r=>`${esc(r.m.name)} (${r.pct}%)`).join(', ')}.</p>`:''}
    ${unmarked?`<p class="small muted" style="margin:0">${unmarked} training${unmarked>1?'s':''} in this period ${unmarked>1?"haven't been marked, so they don't":"hasn't been marked, so it doesn't"} count.</p>`:''}
    <div class="stat-table" role="table" aria-label="Attendance by member"><div class="st-row st-head" role="row"><span role="columnheader">Member</span><span role="columnheader">Came</span><span role="columnheader" title="Said yes but didn't come">No-shows</span><span role="columnheader">Late / early</span><span role="columnheader">Replied</span></div>
      ${rows.map(r=>`<div class="st-row" role="row"><span role="cell" class="st-name">${av(r.m,24)}${esc(r.m.name)}</span><span role="cell"><span class="st-bar"><i style="width:${r.pct}%"></i></span>${r.pct}% <span class="muted">(${r.came}/${marked.length})</span></span><span role="cell">${r.noShow||'–'}</span><span role="cell">${r.late||'–'}</span><span role="cell">${r.rep==null?'–':r.rep+'%'}</span></div>`).join('')}</div></section>`;
}
// ---------- Weekly trainings: fill the next few weeks from a pattern ----------
// The pattern is remembered on this device. Days that already have a plan are left alone.
const WEEKDAYS=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
function defaultWeekly(){return {weeks:4,publish:true,days:{3:{on:true,venue:'MPSH',start:'15:30',end:'18:00'},5:{on:true,venue:'Kallang',start:'15:30',end:'18:00'}}}}
function loadWeekly(){let w=null;try{w=JSON.parse(localStorage.getItem('weekly')||'null')}catch{}
  const d=defaultWeekly();if(!w||typeof w!=='object')return d;
  return {weeks:Math.min(12,Math.max(1,+w.weeks||4)),publish:w.publish!==false,days:Object.assign({},d.days,w.days||{})}}
function weeklyDates(w){
  const out=[],today=sgToday(),start=Date.parse(today+'T12:00:00Z');
  for(let i=1;i<=w.weeks*7;i++){const date=new Date(start+i*864e5).toISOString().slice(0,10);const p=w.days[dow(date)];
    if(p&&p.on&&p.venue&&p.start<p.end)out.push({date,p,taken:!!S.sessions[date]})}
  return out;
}
function weeklyHTML(){
  const w=S.weekly;
  if(!w)return `<section class="card"><div class="card-h"><h2>Weekly trainings</h2></div><p class="small muted" style="margin:0">Set your usual days once and fill in the next few weeks in one go.</p><div class="row"><button data-act="wkOpen">Fill in the next weeks</button></div></section>`;
  const list=weeklyDates(w),add=list.filter(x=>!x.taken);
  const order=[1,2,3,4,5,6,0],on=order.filter(n=>w.days[n]&&w.days[n].on);
  const chips=`<div class="wk-days" role="group" aria-label="Training days">${order.map(n=>`<label class="wk-day"><input type="checkbox" data-wk="${n}.on"${w.days[n]&&w.days[n].on?' checked':''}><span>${WEEKDAYS[n]}</span></label>`).join('')}</div>`;
  const rows=on.map(n=>{const p=w.days[n];
    return `<div class="wk-row"><b>${WEEKDAYS[n]}</b>
      <select data-wk="${n}.venue" aria-label="${WEEKDAYS[n]} venue">${VENUES.map(v=>`<option value="${v.id}"${v.id===p.venue?' selected':''}>${esc(v.label)}</option>`).join('')}</select>
      <span class="wk-t"><input type="time" data-wk="${n}.start" value="${esc(p.start)}" step="300" aria-label="${WEEKDAYS[n]} start"><span class="muted">to</span><input type="time" data-wk="${n}.end" value="${esc(p.end)}" step="300" aria-label="${WEEKDAYS[n]} end"></span></div>`}).join('');
  return `<section class="card"><div class="card-h"><h2>Weekly trainings</h2><button class="ghost" data-act="wkClose">Close</button></div>
    ${chips}<div class="wk">${rows}</div>
    <label class="f">For the next<select data-wk="weeks">${[1,2,3,4,5,6,8,10,12].map(n=>`<option value="${n}"${n===w.weeks?' selected':''}>${n} week${n>1?'s':''}</option>`).join('')}</select></label>
    <label class="check"><input type="checkbox" data-wk="publish"${w.publish?' checked':''}><span>Members can see them and reply</span></label>
    <p class="small muted" style="margin:0">${add.length?`Adds ${add.length} training${add.length>1?'s':''}: ${add.map(x=>esc(pretty(x.date))).join(', ')}.`:'Nothing to add.'}${list.length>add.length?` ${list.length-add.length} day${list.length-add.length>1?'s':''} already planned ${list.length-add.length>1?'are':'is'} left as they are.`:''} Each gets the usual plan for its venue, which you can change later. Post each one to the group from its plan when you're ready.</p>
    <div class="row"><button class="primary" data-act="wkGo"${add.length&&!S.busy?'':' disabled'}>${S.busy?'Adding…':`Add ${add.length} training${add.length===1?'':'s'}`}</button></div></section>`;
}
function armConfirm(key){if(S.confirm===key){S.confirm=null;return true}S.confirm=key;clearTimeout(confirmT);confirmT=setTimeout(()=>{S.confirm=null;render()},3500);render();return false}

function norm(s){return String(s).toLowerCase().replace(/^[\s\d.)\-•*·]+/,'').replace(/[^\p{L}\p{N}\s'-]/gu,'').replace(/\s+/g,' ').trim()}
function matchNames(text){
  const lines=text.split(/[\n,]+/).map(norm).filter(Boolean);
  const ms=S.members.map(m=>({m,n:norm(m.name)}));
  const hit=[],miss=[];
  for(const l of lines){
    let c=ms.filter(x=>x.n===l);
    if(c.length!==1)c=ms.filter(x=>x.n.split(' ')[0]===l.split(' ')[0]);
    if(c.length!==1)c=ms.filter(x=>x.n.includes(l)||l.includes(x.n));
    if(c.length===1)hit.push(c[0].m.id);else miss.push(l);
  }
  return {hit,miss};
}

function planText(){
  const d=S.draft;const ppl=present(d);
  const out=[`Training · ${pretty(d.date)} · ${venueLabel(d.venue)} · ${fmt(toMin(d.start))}–${fmt(toMin(d.end))}`];
  if(ppl.length){out.push('');for(let t=0;t<d.numTeams;t++){const r=teamRoster(d,t);if(r.length)out.push(`Team ${TEAM[t]}: ${r.map(m=>m.name).join(', ')}`)}}
  out.push('');let t=toMin(d.start);
  for(const b of d.blocks){const s=t;t+=blockMin(b);
    if(b.kind!=='rotation'){out.push(`${fmt(s)}–${fmt(t)} ${b.name}`);continue}
    out.push(`${fmt(s)}–${fmt(t)} ${b.name}`);
    b.stations.forEach((_,r)=>out.push(`  ${fmt(s+r*b.per)} ` + Array.from({length:d.numTeams},(_,k)=>`${TEAM[k]}: ${b.stations[(k+r)%b.stations.length]}`).join(' | ')));
  }
  out.push(...lineupLines(S.draft));
  return out.join('\n');
}

const A={
  attF({v}){S.attF=v;S.attQ=''},
  toggle({id}){const d=S.draft;const i=d.attendees.indexOf(id);if(i>=0){d.attendees.splice(i,1);delete d.teams[id]}else{d.attendees.push(id);d.teams[id]=smallestTeam(d)}markDirty()},
  all(){const d=S.draft;S.members.filter(m=>m.active!==false).forEach(m=>{if(!d.attendees.includes(m.id))d.attendees.push(m.id)});balanceTeams(d);markDirty()},
  none(){S.draft.attendees=[];S.draft.teams={};markDirty()},
  paste(){const {hit,miss}=matchNames(S.paste);const d=S.draft;let added=0;hit.forEach(id=>{if(!d.attendees.includes(id)){d.attendees.push(id);d.teams[id]=smallestTeam(d);added++}});
    S.pasteMsg=`Marked ${added} present.`+(miss.length?` Not found: ${miss.join(', ')}.`:'');if(added)markDirty()},
  balance(){balanceTeams(S.draft);markDirty()},
  move({id}){const d=S.draft;d.teams[id]=((teamOf(d,id)??-1)+1)%d.numTeams;markDirty()},
  teams({n}){const d=S.draft;d.numTeams=+n;balanceTeams(d);if(!S.blocksEdited)d.blocks=autoBlocks(d);markDirty()},
  up({i}){i=+i;const b=S.draft.blocks;if(i>0){[b[i-1],b[i]]=[b[i],b[i-1]];S.blocksEdited=true;markDirty()}},
  down({i}){i=+i;const b=S.draft.blocks;if(i<b.length-1){[b[i+1],b[i]]=[b[i],b[i+1]];S.blocksEdited=true;markDirty()}},
  del({i}){S.draft.blocks.splice(+i,1);S.blocksEdited=true;markDirty()},
  add(){const id=$('#add-drill').value;const x=S.drills.find(x=>x.id===id);if(!x)return toast('Pick a drill to add first.');
    const b=S.draft.blocks;const tailIdx=b.findIndex(y=>y.category==='admin');const nb=drillBlock(x);if(tailIdx>=0)b.splice(tailIdx,0,nb);else b.push(nb);S.blocksEdited=true;markDirty()},
  addrot(){const b=S.draft.blocks;const nb={id:rid(),kind:'rotation',name:'Station rotation',per:20,stations:[]};const tailIdx=b.findIndex(y=>y.category==='admin');if(tailIdx>=0)b.splice(tailIdx,0,nb);else b.push(nb);S.blocksEdited=true;markDirty()},
  stdel({i,j}){S.draft.blocks[+i].stations.splice(+j,1);S.blocksEdited=true;markDirty()},
  rebuild(){if(S.draft.blocks.length&&!armConfirm('rebuild'))return;S.draft.blocks=autoBlocks(S.draft);S.blocksEdited=false;markDirty()},
  open({date}){location.hash='plan/'+date},
  calPick({date}){S.calSel=date;S.calMonth=date.slice(0,7);S.ev=null;needMonth(S.calMonth)},
  evNew({date}){S.ev=newEvent(date);toForm()},
  evEdit({id}){const e=S.events[id];if(e)S.ev={...newEvent(e.date),...e,id};toForm()},
  evClose(){S.ev=null},
  evType({t}){S.ev.type=t},
  async evSave(){const f=S.ev;if(!f)return;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(f.date)||!f.start||!f.end){toast('Add a date, start and end time.');return render()}
    const ref=f.id?S.db.doc('events/'+f.id):S.db.collection('events').doc();
    // endsAt lets the database close replies once the event is over (times are Singapore time).
    const d={type:f.type,title:String(f.title||'').trim().slice(0,80),date:f.date,start:f.start,end:f.end,venue:String(f.venue||'').trim().slice(0,80),cost:String(f.cost||'').trim().slice(0,40),notes:String(f.notes||'').trim().slice(0,1000),
      published:!!f.published,...(f.id&&S.events[f.id]&&S.events[f.id].announcedAt?{announcedAt:S.events[f.id].announcedAt}:{}),...changedOf(f.id&&S.events[f.id],{date:f.date,start:f.start,end:f.end,venue:String(f.venue||'').trim().slice(0,80)},['date','start','end','venue']),endsAt:new Date(Date.parse(f.date+'T'+f.end+':00+08:00')+(f.end<=f.start?864e5:0)),updatedAt:new Date().toISOString(),updatedBy:S.user.uid};
    if(await write(()=>ref.set(d),f.id?'Event saved':'Event added')){S.ev=null;S.calSel=f.date;S.calMonth=f.date.slice(0,7)}render()},
  // Deletes the event and everyone's replies to it together.
  async evDel(){const f=S.ev;if(!f||!f.id||!armConfirm('ev'+f.id))return;
    const ops=[['delete','events/'+f.id],...Object.keys(S.evReplies[f.id]||{}).map(mid=>['delete','eventReplies/'+f.id+'_'+mid])];
    if(await write(()=>S.db.batch(ops),'Event deleted'))S.ev=null;render()},
  evCopyAt(){const f=S.ev;if(!f||!f.id)return;const rv=S.evReplies[f.id]||{};
    copyMentions(S.members.filter(m=>m.active!==false&&!(m.id in rv)))},
  copyAt({ids}){const set=new Set(String(ids||'').split(','));copyMentions(S.members.filter(m=>set.has(m.id)))},
  async evPost(){const f=S.ev;const live=f&&f.id&&S.events[f.id];if(!live||!live.published||S.posting)return;
    if(live.announcedAt&&!armConfirm('evpost'))return;
    S.posting=true;render();
    try{await announceEvent(f.id);toast('Posted to the group')}
    catch(e){toast(e.message==='no_chat'?'The bot has no group set up yet.':e.message==='not_published'?'Save it with "Members can see this event" ticked first.':"Couldn't post it. Try again.")}
    S.posting=false;render()},
  calMove({n}){const [y,m]=S.calMonth.split('-').map(Number);const d=new Date(y,m-1+(+n),1);S.calMonth=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;needMonth(S.calMonth)},
  calToday(){const t=sgToday();S.calMonth=t.slice(0,7);S.calSel=t},
  openPlan({date}){location.hash='plan/'+date},
  async came({id}){const d=S.draft;const live=d&&S.sessions[d.date];if(!live)return;const list=new Set(live.came||[]);list.has(id)?list.delete(id):list.add(id);await saveCame(d.date,[...list])},
  async cameYes(){const d=S.draft;const live=d&&S.sessions[d.date];if(!live)return;await saveCame(d.date,[...new Set([...(live.came||[]),...saidYes(d.date)])])},
  async cameNone(){const d=S.draft;if(!d||!S.sessions[d.date])return;await saveCame(d.date,[])},
  cameAll(){S.cameAll=!S.cameAll},
  statsRange({n}){S.statsDays=+n},
  wkOpen(){S.weekly=loadWeekly()},
  wkClose(){S.weekly=null},
  async wkGo(){const w=S.weekly;if(!w||S.busy)return;const add=weeklyDates(w).filter(x=>!x.taken);if(!add.length)return;
    try{localStorage.setItem('weekly',JSON.stringify(w))}catch{}
    const at=new Date().toISOString();
    const ops=add.map(({date,p})=>{const d=newDraft(date);d.venue=p.venue;d.start=p.start;d.end=p.end;d.numTeams=venueKind(p.venue)==='MPSH'?3:2;d.blocks=autoBlocks(d);
      return ['set','sessions/'+date,{...d,published:!!w.publish,teamsVisible:false,updatedAt:at}]});
    S.busy=true;render();
    if(await write(()=>S.db.batch(ops),`Added ${add.length} training${add.length>1?'s':''}`))S.weekly=null;
    S.busy=false;render()},
  backCal(){if(S.draft)S.calSel=S.draft.date;location.hash='plan'},
  copyCode({code}){copyText(code,'Code copied')},
  async tgPasteSave(){const lines=String(S.tgPaste||'').split('\n').map(l=>l.trim()).filter(Boolean);let ok=0;const miss=[];
    for(const l of lines){const h=(l.match(/@?([A-Za-z0-9_]{4,32})\s*$/)||l.match(/@([A-Za-z0-9_]{4,32})/)||[])[1];const nm=h?l.replace(new RegExp('[-–:,\\s]*@?'+h+'\\s*$'),'').replace('@'+h,'').trim():'';
      const {hit}=nm?matchNames(nm):{hit:[]};const m=hit.length===1&&S.members.find(x=>x.id===hit[0]);
      if(!h||!m){miss.push(l);continue}const tg=tgNorm(h);if(S.members.some(x=>x.id!==m.id&&x.tg===tg)){miss.push(l);continue}
      if(!await write(async()=>{await S.db.doc('members/'+m.id).update({tg});await setTgIndex(m.id,m.tg,tg)}))return;m.tg=tg;ok++}
    S.tgMsg=`Saved ${ok}.`+(miss.length?` Couldn't match: ${miss.join('; ')}`:'');if(!miss.length)S.tgPaste='';render()},
  async reqOk({id}){const sel=document.getElementById('rq-'+id);const mid=sel&&sel.value;const m=S.members.find(m=>m.id===mid);if(!m)return toast('Pick their name first.');
    const old=S.links[mid];
    if(await write(async()=>{if(old&&old!==id)await S.db.doc('claims/'+old).delete();await S.db.doc('claims/'+id).set({memberId:mid,approvedBy:S.user.uid,at:new Date().toISOString()});await S.db.doc('linkRequests/'+id).delete()},`${m.name} is linked`))render()},
  async reqNo({id}){if(!armConfirm('rq'+id))return;await write(()=>S.db.doc('linkRequests/'+id).delete(),'Request removed');render()},
  async exAdd(){const code=S.exCode.trim();if(!isOwner())return toast('Only the club owner can add excos.');
    if(!/^tg:\d{3,}$/.test(code))return toast('Paste their code, which looks like tg:123456789.');
    if(S.admins.some(a=>a.id===code))return toast("They're already an exco.");
    if(await write(()=>S.db.doc('admins/'+code).set({name:S.exName.trim(),addedBy:S.user.uid,at:new Date().toISOString()}),'Exco added')){S.exCode='';S.exName='';render()}},
  async announce(){const d=S.draft;const live=S.sessions[d.date];if(!live||!live.published||S.dirty)return;
    if(live.announcedAt&&!armConfirm('announce'))return;
    S.posting=true;render();
    try{const r=await announceTraining(d.date);S.draft.announcedAt=r.announcedAt;toast('Posted to the group')}
    catch(e){toast(e&&e.message==='no_chat'?"The bot doesn't have a group to post to yet.":"Couldn't post it. Try again.")}
    S.posting=false;render()},
  async exDel({id}){if(!armConfirm('ex'+id))return;await write(()=>S.db.doc('admins/'+id).delete(),'Exco removed');render()},
  async save(){const d=clone(S.draft);d.updatedAt=new Date().toISOString();
    // Keep the bot's "posted" time even if this page was opened before the training was posted.
    const live=S.sessions[d.date];if(live&&live.announcedAt)d.announcedAt=live.announcedAt;markChanged(d,live,['start','end','venue']);if(live&&live.came)d.came=live.came;else delete d.came;if(await write(()=>S.db.doc('sessions/'+d.date).set(d),'Plan saved')){S.dirty=false;S.blocksEdited=true;render()}},
  async delsess(){if(!armConfirm('delsess'))return;const date=S.draft.date;if(await write(()=>S.db.doc('sessions/'+date).delete(),'Plan deleted')){S.dirty=true;render()}},
  copy(){const txt=planText();const done=()=>toast('Plan copied. Paste it into the group chat.');
    const fallback=()=>{S.paste=S.paste;const ta=document.createElement('textarea');ta.value=txt;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.select();let ok=false;try{ok=document.execCommand('copy')}catch(e){}ta.remove();ok?done():toast("Couldn't copy here. Try from a browser.")};
    try{navigator.clipboard.writeText(txt).then(done,fallback)}catch(e){fallback()}},
  mlevel({n}){S.mf.level=+n},
  mgender({g}){S.mf.gender=S.mf.gender===g?'':g},
  mpos({p}){const a=S.mf.pos;const i=a.indexOf(p);i>=0?a.splice(i,1):a.push(p)},
  medit({id}){const m=S.members.find(m=>m.id===id);if(m){S.mf={id:m.id,name:m.name,level:m.level||3,pos:[...(m.pos||[])],gender:m.gender||'',tg:m.tg?'@'+m.tg:''};scrollTo({top:0})}},
  mfil({v}){S.mfil=v},
  mcancel(){S.mf=newMemberForm();S.mfOpen=false},
  mnew(){S.mf=newMemberForm();S.mfOpen=true;scrollTo({top:0});setTimeout(()=>document.getElementById('mf-name')?.focus({preventScroll:true}),0)},
  details(){S.editDetails=!S.editDetails;if(S.editDetails)setTimeout(()=>document.getElementById('f-date')?.focus({preventScroll:true}),0)},
  async msave(){const f=S.mf;const name=f.name.trim();if(!name)return toast('Enter a name first.');
    if(S.members.some(m=>m.id!==f.id&&norm(m.name)===norm(name)))return toast(`${name} is already on the roster.`);
    const ref=f.id?S.db.doc('members/'+f.id):S.db.collection('members').doc();
    const old=f.id?S.members.find(m=>m.id===f.id):null;
    const tg=tgNorm(f.tg);if(tg&&!tgOk(tg))return toast("That doesn't look like a Telegram username.");
    const clash=tg&&S.members.find(m=>m.id!==f.id&&m.tg===tg);if(clash)return toast(`@${tg} is already on ${clash.name}.`);
    if(await write(async()=>{await ref.set({name,level:f.level,pos:f.pos,gender:f.gender,active:old?.active??true,...(tg?{tg}:{})});await S.db.doc('roster/'+ref.id).set({name});await setTgIndex(ref.id,old?.tg,tg)},f.id?'Member updated':`${name} added`)){S.mf=newMemberForm();S.mfOpen=false;render()}},
  rsvpYes(){const d=S.draft,rv=S.rsvps[d.date]||{};S.members.forEach(m=>{if(rv[m.id]===true&&!d.attendees.includes(m.id)){d.attendees.push(m.id);d.teams[m.id]=smallestTeam(d)}});markDirty()},
  async signout(){await logOut();location.reload()},
  async mdel({id}){if(!armConfirm('m'+id))return;await write(()=>removeMembers([id]),'Member removed');if(S.mf.id===id)S.mf=newMemberForm();render()},
  termOpen(){S.term=S.term?null:{leave:{}}},
  termAll({v}){S.term.leave=v==='1'?Object.fromEntries(S.members.map(m=>[m.id,true])):{}},
  async termGo(){const ids=Object.keys(S.term.leave).filter(id=>S.term.leave[id]);if(!ids.length||!armConfirm('term'))return;
    S.busy=true;render();
    try{await downloadBackup()}catch(e){S.busy=false;return toast("Couldn't make the backup, so nobody was removed.")}
    if(await write(()=>removeMembers(ids),`Removed ${ids.length} member${ids.length>1?'s':''}. A backup was downloaded first.`))S.term=null;
    S.busy=false;render()},
  async backup(){S.busy=true;render();try{const n=await downloadBackup();toast(`Backup downloaded (${n} records)`)}catch(e){toast("Couldn't make the backup. Try again.")}S.busy=false;render()},
  restoreCancel(){S.restore=null},
  async restoreGo(){if(!S.restore||!armConfirm('restore'))return;S.busy=true;render();
    if(await write(()=>restoreBackup(S.restore.data),'Backup loaded'))S.restore=null;S.busy=false;render()},
  dvenue({v}){const a=S.df.venues;const i=a.indexOf(v);i>=0?a.splice(i,1):a.push(v)},
  dedit({id}){const x=S.drills.find(x=>x.id===id);if(x){S.df={id:x.id,name:x.name,minutes:x.minutes,category:x.category,venues:[...(x.venues||[])],station:!!x.station,auto:!!x.auto,notes:x.notes||'',order:x.order};scrollTo({top:0})}},
  dcancel(){S.df=newDrillForm();S.dfOpen=false},
  dnew(){S.df=newDrillForm();S.dfOpen=true;scrollTo({top:0});setTimeout(()=>document.getElementById('df-name')?.focus({preventScroll:true}),0)},
  async dsave(){const f=S.df;const name=f.name.trim();if(!name)return toast('Enter a drill name first.');if(!f.venues.length)return toast('Pick at least one venue.');
    const ref=f.id?S.db.doc('drills/'+f.id):S.db.collection('drills').doc();
    const order=f.id?(f.order??0):Math.max(0,...S.drills.map(x=>x.order||0))+1;
    if(await write(()=>ref.set({name,minutes:Math.max(0,+f.minutes||0),category:f.category,venues:f.venues,station:f.station,auto:f.auto,notes:f.notes.trim(),order}),f.id?'Drill updated':`${name} added`)){S.df=newDrillForm();S.dfOpen=false;render()}},
  async ddel({id}){if(!armConfirm('d'+id))return;await write(()=>S.db.doc('drills/'+id).delete(),'Drill removed');if(S.df.id===id)S.df=newDrillForm();render()},
};

Object.assign(A,A_LU);
document.addEventListener('click',e=>{
  if(S.suppressClick){S.suppressClick=false;return}
  const el=e.target.closest('[data-act]');if(!el||el.disabled||el.tagName==='SELECT')return;
  const fn=A[el.dataset.act];if(!fn)return;
  const r=fn(el.dataset,el);if(!(r instanceof Promise))render();
});
document.addEventListener('input',e=>{
  const k=e.target.dataset.input;if(!k)return;
  if(k==='attQ'||k==='mq'){S[k]=e.target.value;render();return}
  if(k==='paste')S.paste=e.target.value;
  else if(k==='exCode'||k==='exName'||k==='tgPaste')S[k]=e.target.value;
  else{const [o,f]=k.split('.');S[o][f]=e.target.value}
});
document.addEventListener('change',e=>{
  const el=e.target,d=S.draft;
  if('evpub' in el.dataset){if(S.ev)S.ev.published=el.checked;return}
  if(el.dataset.wk&&S.weekly){const w=S.weekly,k=el.dataset.wk;
    if(k==='weeks')w.weeks=+el.value;else if(k==='publish')w.publish=el.checked;
    else{const [n,f]=k.split('.');const p=w.days[n]=Object.assign({on:false,venue:'MPSH',start:'15:30',end:'18:00'},w.days[n]);p[f]=f==='on'?el.checked:el.value}
    render();return}
  if(el.dataset.fb){d[el.dataset.fb]=el.checked;if(el.dataset.fb==='published'&&!el.checked)d.teamsVisible=false;markDirty();render();return}
  if(el.id==='import-file'&&el.files[0]){importBackup(el.files[0]);return}
  if(el.dataset.term){if(S.term)S.term.leave[el.dataset.term]=el.checked;render();return}
  if(el.id==='restore-file'&&el.files[0]){readBackup(el.files[0]);el.value='';return}
  if(el.dataset.exPick){const tg=el.value;if(tg){const mid=Object.keys(S.links).find(k=>S.links[k]===tg);const m=S.members.find(m=>m.id===mid);S.exCode=tg;S.exName=m?m.name:''}render();return}
  if(el.dataset.f==='evenGender'){d.evenGender=el.checked;balanceTeams(d);markDirty();render();return}
  if(el.dataset.f){const k=el.dataset.f,v=el.value;if(!v)return;
    if(k==='date'){
      // With unsaved changes, picking an empty day moves the plan there (save to keep it); picking a day that
      // already has a plan would throw the changes away, so it asks to save first.
      if(v===d.date)return;
      if(S.dirty&&S.sessions[v]){el.value=d.date;toast('Save your changes first. That day already has a plan.');return}
      history.replaceState(null,'','#plan/'+v);S.planDate=v;S.calSel=v;S.calMonth=v.slice(0,7);needMonth(v);
      if(S.dirty&&!S.sessions[v]){d.date=v;delete d.announcedAt;delete d.came;delete d.changedFrom;delete d.changedAt;markDirty()}else S.draft=loadDraft(v)}
    else{d[k]=v;if(k==='venue'){const want=venueKind(v)==='MPSH'?3:2;if(!S.blocksEdited){d.numTeams=want;balanceTeams(d)}}
      if(!S.blocksEdited)d.blocks=autoBlocks(d);markDirty()}
    render();return}
  if(el.dataset.bf){const b=d.blocks[+el.dataset.i];b[el.dataset.bf]=Math.max(0,Math.round(+el.value||0));S.blocksEdited=true;markDirty();render();return}
  if(el.dataset.actChange==='stadd'){if(el.value){d.blocks[+el.dataset.i].stations.push(el.value);S.blocksEdited=true;markDirty()}render();return}
  if(el.dataset.lf){const lu=LU(),k=el.dataset.lf;lu[k]=el.checked;if(k==='useSF'&&!el.checked)delete lu.slots.R;markDirty();render();return}
  if(el.dataset.lslot){const k=el.dataset.lslot,id=el.value;const sl=LU().slots;const cur=Object.keys(sl).find(x=>sl[x]===id);if(id){assign(id,cur||'bench',k)}else{delete sl[k];markDirty()}render();return}
  if(el.dataset.dchange){const k=el.dataset.dchange;S.df[k]=el.type==='checkbox'?el.checked:el.value;return}
});

function route(){const [v,date]=location.hash.slice(1).split('/');S.view=['plan','members','drills','club'].includes(v)?v:'plan';
  const pd=S.view==='plan'&&/^\d{4}-\d{2}-\d{2}$/.test(date||'')?date:null;if(pd!==S.planDate)S.editDetails=false;
  S.planDate=pd;S.sel=null;S.confirm=null;
  if(S.planDate){S.calSel=S.planDate;S.calMonth=S.planDate.slice(0,7);needMonth(S.planDate);syncDraft()}
  render();if(S.planDate)scrollTo({top:0})}
const dataReady=()=>S.ready.m&&S.ready.d&&S.ready.s;
function syncDraft(){if(S.planDate&&dataReady()&&(!S.draft||S.draft.date!==S.planDate))S.draft=loadDraft(S.planDate)}
window.addEventListener('hashchange',route);

function afterData(){
  if(!(S.ready.m&&S.ready.d&&S.ready.s))return;
  syncDraft();
  if(S.draft){
    if(!S.dirty&&S.sessions[S.draft.date])S.draft=loadDraft(S.draft.date);
    else if(!S.dirty&&!S.blocksEdited&&!S.sessions[S.draft.date])S.draft.blocks=autoBlocks(S.draft);
    // drop attendees whose member was deleted
    S.draft.attendees=S.draft.attendees.filter(id=>S.members.some(m=>m.id===id));
  }
  S.status='ok';render();
}

async function importBackup(file){
  let data;try{data=JSON.parse(await file.text())}catch(e){return toast("That file isn't a planner backup.")}
  const ms=data.members||[],ds=data.drills||[];let n=0;
  for(const m of ms){const {id,...rest}=m;if(rest.tg)rest.tg=tgNorm(rest.tg);if(!await write(async()=>{await S.db.doc('members/'+id).set(rest);await S.db.doc('roster/'+id).set({name:rest.name});if(rest.tg)await setTgIndex(id,null,rest.tg)}))return;n++}
  for(const x of ds){const {id,...rest}=x;if(!await write(()=>S.db.doc('drills/'+id).set(rest)))return}
  toast(`Imported ${n} members and ${ds.length} drills`);
}
// tgIndex/<username> lets a Telegram login find its own member, and nothing else.
async function setTgIndex(id,oldTg,tg){if(oldTg&&oldTg!==tg)await S.db.doc('tgIndex/'+oldTg).delete().catch(()=>{});if(tg)await S.db.doc('tgIndex/'+tg).set({memberId:id})}
let rosterSynced=false;
async function syncRoster(){
  // members can only read names, so keep roster/{id} in step with members/{id}
  if(rosterSynced||!S.ready.r)return;rosterSynced=true;
  for(const m of S.members){if(S.roster[m.id]!==m.name)await S.db.doc('roster/'+m.id).set({name:m.name}).catch(()=>{})}
}
let gotEvents=()=>{},stopPlans=()=>{};
function watchPlans(){
  stopPlans();const from=S.loadFrom;
  const a=db.collection('sessions').where('__name__','>=',from).onSnapshot(s=>{S.sessions=Object.fromEntries(s.docs.map(x=>[x.id,x.data()]));S.ready.s=1;afterData()},e=>{if(e&&e.code==='permission-denied'){S.status='denied';render()}});
  const b=db.collection('events').where('date','>=',from).onSnapshot(s=>gotEvents(s),()=>{});
  stopPlans=()=>{a();b()};
}
// Called when the calendar or a plan moves to an earlier month than what's loaded.
// Loads six months at a time, so stepping back month by month doesn't re-query every time.
function needMonth(ym){const m=String(ym).slice(0,7);if(!S.loadFrom||!/^\d{4}-\d{2}$/.test(m)||m+'-01'>=S.loadFrom)return;
  const [y,mo]=m.split('-').map(Number),d=new Date(Date.UTC(y,mo-6,1));S.loadFrom=d.toISOString().slice(0,10);watchPlans()}
function start(){
  S.status='loading';render();S.db=db;
  // Replies and reasons from the last 90 days only, so opening the planner doesn't download every reply ever made.
  const since=sgDate(Date.now()-90*864e5);
  const fail=e=>{if(e&&e.code==='permission-denied'){S.status='denied';render()}};
  db.collection('members').onSnapshot(s=>{S.members=s.docs.map(x=>({id:x.id,...x.data()}));S.ready.m=1;afterData();syncRoster()},fail);
  db.collection('drills').onSnapshot(s=>{S.drills=s.docs.map(x=>({id:x.id,...x.data()}));S.ready.d=1;afterData()},fail);
  db.collection('roster').onSnapshot(s=>{S.roster=Object.fromEntries(s.docs.map(x=>[x.id,x.data().name]));S.ready.r=1;syncRoster()},fail);
  db.collection('claims').onSnapshot(s=>{const o={};S.claims=s.docs.map(x=>({uid:x.id,memberId:x.data().memberId}));s.docs.forEach(x=>{const v=x.data();if(x.id.startsWith('tg:'))o[v.memberId]=x.id});S.links=o;if(S.status==='ok')render()},()=>{});
  db.collection('linkRequests').onSnapshot(s=>{S.reqs=s.docs.map(x=>({id:x.id,...x.data()})).sort((a,b)=>String(a.at).localeCompare(String(b.at)));if(S.status==='ok')render()},()=>{});
  db.collection('admins').onSnapshot(s=>{S.admins=s.docs.map(x=>({id:x.id,...x.data()})).sort((a,b)=>(adminName(a)||a.id).localeCompare(adminName(b)||b.id));if(S.status==='ok')render()},()=>{});
  // Trainings and events from 3 months back; going further back on the calendar loads more (see needMonth).
  // Event replies only for events in the last 90 days and ahead.
  let evKey='',stopEv=()=>{};
  gotEvents=s=>{S.events=Object.fromEntries(s.docs.map(x=>[x.id,{...x.data(),id:x.id}]));
    const ids=Object.values(S.events).filter(e=>e.date>=since).map(e=>e.id).sort(),k=ids.join();
    if(k!==evKey){evKey=k;stopEv();stopEv=db.watchIn('eventReplies','eventId',ids,s=>{const o={};s.docs.forEach(x=>{const v=x.data();(o[v.eventId]=o[v.eventId]||{})[v.memberId]=v.going});S.evReplies=o;if(S.status==='ok')render()},()=>{})}
    if(S.status==='ok')render()};
  {const back=sgDate(Date.now()-92*864e5).slice(0,7)+'-01',cal=String(S.calMonth||'').slice(0,7)+'-01';S.loadFrom=cal<back&&/^\d{4}-\d{2}-01$/.test(cal)?cal:back;watchPlans()}
  db.collection('photos').onSnapshot(s=>{S.photos=Object.fromEntries(s.docs.map(x=>[x.id,x.data().src||'']));if(S.status==='ok')render()},()=>{});
  let raw=[],notes={};
  const mergeReplies=()=>{const o={},inf={};raw.forEach(v=>{(o[v.date]=o[v.date]||{})[v.memberId]=v.going;(inf[v.date]=inf[v.date]||{})[v.memberId]={...v,...(notes[v.date+'_'+v.memberId]||{})}});S.rsvps=o;S.rinfo=inf;if(S.status==='ok')render()};
  db.collection('rsvps').where('date','>=',since).onSnapshot(s=>{raw=s.docs.map(x=>x.data());mergeReplies()},fail);
  db.collection('rsvpNotes').where('date','>=',since).onSnapshot(s=>{notes=Object.fromEntries(s.docs.map(x=>[x.id,x.data()]));mergeReplies()},()=>{});
}
(async()=>{
  route();
  if(!configured){S.status='noconfig';render();return}
  S.user=await currentUser();
  if(!S.user||S.user.isAnonymous){S.status='signin';render();return}
  start();
})();
