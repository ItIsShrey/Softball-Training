// Stand-in for public/js/store.js in the page tests: made-up members and trainings kept in memory, no Firebase.
// Pick who is logged in with ?as=coach (an exco), member (linked), new (not linked yet) or gone (their name was removed).
// The tests read and change window.__D, the fake database.
const P=new URLSearchParams(location.search);const AS=P.get('as')||'member';
const UID={coach:'tg:111',member:'tg:222',new:'tg:333',gone:'tg:444'}[AS];
export const telegram={bot:'demo_bot',authUrl:''};export const owner='tg:111';
export const telegramEnabled=true,configured=true,auth={currentUser:{uid:UID}};
const sg=ms=>new Date(ms+8*3600e3).toISOString().slice(0,10);
const dayMs=864e5,now=Date.now();
// Days from tomorrow on, so trainings are never already over whatever time the tests run.
const nextDow=(w,skip=0)=>{for(let i=1;i<22;i++){const d=sg(now+i*dayMs);if(new Date(d+'T12:00:00Z').getUTCDay()===w){if(skip--<=0)return d}}};
const wed=nextDow(3),fri=nextDow(5),wed2=nextDow(3,1),sat=nextDow(6);
const names=['Aiden Koh','Bella Tan','Caleb Ong','Dana Lim','Ethan Goh','Fiona Chua','Gabriel Ng','Hannah Teo','Isaac Wong','Jasmine Lee','Kai Yeo','Lara Sim','Marcus Ho','Nadia Tay','Owen Chan','Priya Nair','Quinn Low','Rachel Foo','Sean Toh','Tara Seah'];
const pos=[['P'],['C'],['IF'],['OF'],['IF','OF']];
const D={};const put=(p,v)=>D[p]=v;window.__D=D;
names.forEach((n,i)=>{const id='m'+(i+1);put('members/'+id,{name:n,level:1+(i*7)%5,pos:pos[i%5],gender:i%2?'F':'M',active:true,...(i<6?{tg:n.split(' ')[0].toLowerCase()}:{})});put('roster/'+id,{name:n});if(i<6)put('tgIndex/'+n.split(' ')[0].toLowerCase(),{memberId:id})});
put('admins/tg:111',{name:'Aiden Koh'});put('claims/tg:111',{memberId:'m1'});put('claims/tg:222',{memberId:'m2'});put('claims/tg:444',{memberId:'m99'});put('claims/tg:555',{memberId:'m3',via:'username'});
put('linkRequests/tg:333',{memberId:'m14',tgName:'Nadia T',tgUsername:'nadiat',at:new Date(now-3600e3).toISOString()});
put('photos/m3',{src:'',by:'x',at:'now'});
const drills=[['5 min warm-up',5,'warmup'],['Warm-up throws',10,'warmup'],['Tee work',15,'batting',1],['Soft toss',15,'batting',1],['Fungo',20,'fielding',1],['Game',40,'game'],['Tear-down',10,'admin']];
drills.forEach(([name,minutes,category,station],i)=>put('drills/d'+i,{name,minutes,category,venues:['MPSH','Field'],station:!!station,auto:true,notes:'',order:i}));
put('sessions/'+wed,{date:wed,venue:'MPSH',start:'15:30',end:'18:00',published:true,attendees:['m1','m2','m3'],blocks:[]});
put('sessions/'+fri,{date:fri,venue:'Kallang',start:'15:30',end:'18:00',published:true,attendees:[],blocks:[]});
put('sessions/'+wed2,{date:wed2,venue:'MPSH',start:'15:30',end:'18:00',published:false,attendees:[],blocks:[]});
const old=sg(now-240*dayMs);window.__oldDate=old;
put('sessions/'+old,{date:old,venue:'MPSH',start:'15:30',end:'18:00',published:true,attendees:['m1'],blocks:[]});
put('events/e1',{type:'friendly',title:'Friendly vs NUS',date:sat,start:'09:00',end:'12:00',venue:'Kallang field',published:true,endsAt:{toDate:()=>new Date(now+5*dayMs)}});
put('events/old',{type:'social',title:'Old social',date:old,start:'19:00',end:'21:00',published:true});
['m1','m3'].forEach(id=>put(`eventReplies/e1_${id}`,{eventId:'e1',memberId:id,going:true}));
['m1','m3','m5'].forEach(id=>put(`rsvps/${wed}_${id}`,{date:wed,memberId:id,status:'yes',going:true,uid:'x',at:'now'}));
const past=sg(now-3*dayMs);window.__pastDate=past;
put('sessions/'+past,{date:past,venue:'Kallang',start:'15:30',end:'18:00',published:true,attendees:[],blocks:[]});
['m1','m3'].forEach(id=>put(`rsvps/${past}_${id}`,{date:past,memberId:id,status:'yes',going:true,uid:'x',at:'now'}));
put(`rsvps/${past}_m2`,{date:past,memberId:'m2',status:'no',going:false,uid:'x',at:'now'});
// tiny reactive store
const subs=new Set();const notify=()=>subs.forEach(f=>f());
const docsIn=c=>Object.keys(D).filter(k=>k.startsWith(c+'/')&&k.split('/').length===c.split('/').length+1).map(k=>({id:k.split('/').pop(),data:()=>D[k]}));
const match=(d,[f,op,x])=>{const v=f==='__name__'?d.id:d.data()[f];return op==='=='?v===x:op==='>='?v>=x:op==='<='?v<=x:op==='in'?x.includes(v):true};
const copy=v=>v instanceof Date?v:Array.isArray(v)?v.map(copy):v&&typeof v==='object'&&typeof v.toDate!=='function'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,copy(x)])):v;
window.__log=[];
function ref(path){return{id:path.split('/').pop(),path,
  get:async()=>({id:path.split('/').pop(),exists:path in D,data:()=>D[path]}),
  set:async v=>{D[path]=copy(v);notify()},update:async v=>{D[path]={...D[path],...v};notify()},
  delete:async()=>{delete D[path];notify()},
  onSnapshot:(next)=>{const f=()=>next({id:path.split('/').pop(),exists:path in D,data:()=>D[path]});subs.add(f);setTimeout(f);return()=>subs.delete(f)}}}
function col(path,filters=[]){const q=()=>({docs:docsIn(path).filter(d=>filters.every(fl=>match(d,fl)))});return{path,doc:id=>ref(path+'/'+(id||Math.random().toString(36).slice(2,10))),
  where:(f,op,x)=>col(path,[...filters,[f,op,x]]),get:async()=>q(),
  onSnapshot:(next)=>{window.__log.push(path+JSON.stringify(filters));const f=()=>next(q());subs.add(f);setTimeout(f);return()=>subs.delete(f)}}}
export const db={collection:col,doc:ref,watchIn:(p,f,ids,next)=>col(p,[[f,'in',ids]]).onSnapshot(next),batch:async ops=>{window.__batches=(window.__batches||0)+1;for(const [op,p,d] of ops){if(op==='delete')delete D[p];else D[p]=copy(d)}notify()}};
export const currentUser=async()=>AS==='out'?null:({uid:UID});export const logOut=async()=>{};
export const signInTelegram=async()=>({uid:UID});export const mountTelegramButton=(el)=>{el.innerHTML='<button class="primary">Log in with Telegram</button>'};
// Logging in through the Telegram app: the test sets window.__alOk once "Log me in" was tapped.
export const startAppLogin=async()=>{window.__alStarted=(window.__alStarted||0)+1;return {code:'c'.repeat(24),key:'k',web:'https://t.me/demo_bot?start=login_cccc',app:'tg://resolve?domain=demo_bot&start=login_cccc'}};
export const checkAppLogin=async()=>{window.__alChecks=(window.__alChecks||0)+1;if(!window.__alOk)return null;auth.currentUser={uid:'tg:222'};return auth.currentUser};
export const telegramProfile=async()=>({name:'Demo',username:'demo',photo:''});
export const notifyExcos=()=>{};export const notifyLinkRequest=()=>{window.__pinged=true};
export const announceTraining=async()=>({announcedAt:new Date().toISOString()});export const announceEvent=async()=>({announcedAt:new Date().toISOString()});
