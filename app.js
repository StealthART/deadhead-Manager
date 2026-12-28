import {createWriteQueue} from './writeQueue.mjs';
import {normalizePomodoroSettings, pomodoroDurationSeconds, nextPomodoroPhase} from './pomodoro.mjs';
import {getWeekStart, summarizeRoutineWeek} from './routineAnalytics.mjs';
import {snapDropTime} from './calendarScheduling.mjs';
import {initializeApp} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {getAuth,onAuthStateChanged,GoogleAuthProvider,signInWithPopup,signOut} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {getFirestore,collection,doc,onSnapshot,setDoc,deleteDoc,runTransaction} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
const $=i=>document.getElementById(i);
const el=(t,p={},...k)=>{const e=Object.assign(document.createElement(t),p);e.append(...k);return e};
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const iso=(d=new Date())=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const plus=n=>{const d=new Date();d.setDate(d.getDate()+n);return iso(d)};
const dur=s=>{const m=Math.round(s/60);return m<60?m+'m':Math.floor(m/60)+'h '+(m%60)+'m'};
const items=new Map(),KEY='onething-v1';
const firebaseConfig={
  apiKey:'AIzaSyBclstCdCdK_-s8eYgZwSvdJFSJ3pOXomE',
  authDomain:'deadhead-manager.firebaseapp.com',
  databaseURL:'https://deadhead-manager-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId:'deadhead-manager',
  storageBucket:'deadhead-manager.firebasestorage.app',
  messagingSenderId:'574765815148',
  appId:'1:574765815148:web:55cff435cc488c56e7cf49',
  measurementId:'G-7TXHNJ95ZQ'
};
const firebaseApp=initializeApp(firebaseConfig),auth=getAuth(firebaseApp),db=getFirestore(firebaseApp),googleProvider=new GoogleAuthProvider();
let col=null,cloudWrites=null,ready=false,focusing=false,accountUser=null,authResolved=false,remoteEmpty=false,pendingLocalImport=new Map(),accountError='',offlineMode=false;

function local(){try{localStorage.setItem(KEY,JSON.stringify([...items]))}catch{}}
function readLocal(){try{return new Map(JSON.parse(localStorage.getItem(KEY)||'[]'))}catch{return new Map()}}
function updateWriteStatus(){
  const states=cloudWrites?.states()||[],failed=states.filter(x=>x.status==='error').length,saving=states.filter(x=>x.status==='saving').length;
  $('retryWrites').hidden=!failed;
  const state=failed||accountError?'error':saving?'saving':accountUser?(ready?'synced':'connecting'):offlineMode?'local':authResolved?'offline':'connecting';
  $('writeStatus').dataset.state=state;
  $('writeStatus').textContent=state==='error'?'Sync issue':state==='saving'?'Syncing':state==='synced'?'Synced':state==='local'?'On this device':state==='offline'?'Sign in to sync':'Connecting';
  $('writeStatus').title=failed?`${failed} change${failed===1?' is':'s are'} not synced.`:accountError||'Planner sync status';
}
function write(id){
  if(accountUser){if(col&&cloudWrites)cloudWrites.enqueue(id,items.has(id)?structuredClone(items.get(id)):null);return}
  local();
}
const save=(id,v)=>{items.set(id,v);write(id)};
const remove=id=>{items.delete(id);write(id)};
$('retryWrites').onclick=()=>cloudWrites?.retryAll();
const all=k=>[...items].filter(([,v])=>v.k===k).map(([id,v])=>({id,...v}));
const prefs=()=>items.get('prefs')||{k:'prefs',list:'main',pomo:false,timer:null};
const setPrefs=p=>save('prefs',{...prefs(),...p});
const put=(t,p)=>{const {id,...v}=t;save(id,{...v,...p})};
// Firestore rejects undefined values, so an unsorted task has the urgent/imp keys removed instead.
const setQuadrant=(id,urgent,imp)=>{const {urgent:_u,imp:_i,...rest}=items.get(id);save(id,urgent===undefined?rest:{...rest,urgent,imp})};
const curList=()=>prefs().list==='all'||items.has(prefs().list)?prefs().list:'main';
const where=t=>t.doneOn?'done':(t.due&&t.due<=iso()?'today':t.col);
const tasks=c=>all('task').filter(t=>(curList()==='all'||t.list===curList())&&where(t)===c).sort((a,b)=>a.order-b.order);
const projects=()=>all('project').sort((a,b)=>a.name.localeCompare(b.name));

function addTask(title,c,est){save('t'+uid(),{k:'task',list:curList()==='all'?'main':curList(),title,col:c,est,spent:0,order:Date.now(),notes:'',subs:[],due:'',rep:'',doneOn:''})}
function day(secs,done){const id='day_'+iso(),d=items.get(id)||{k:'day',secs:0,done:0};save(id,{...d,secs:d.secs+secs,done:Math.max(0,d.done+done)})}

const habitOf=t=>t.habit||(t.rep?{times:1,per:t.rep==='7'?'week':'day',days:'all',at:[]}:null);
const slotsOn=(h,date)=>{const d=new Date(date+'T12:00');return h.byDay?h.byDay[d.getDay()]||[]:(h.at||[]).map((t,i)=>({t,l:h.labels?.[i]||''}))};
const allowed=(h,d)=>h.byDay?(h.byDay[d.getDay()]||[]).length>0:h.days==='sunthu'?d.getDay()<5:h.days==='monfri'?d.getDay()%6>0:true;
function nextAllowed(h,from){const d=new Date(from+'T12:00');for(let i=0;i<7&&!allowed(h,d);i++)d.setDate(d.getDate()+1);return iso(d)}
const remindAt=(h,due,n)=>{const x=slotsOn(h,due)[n];return x?due+'T'+x.t:''};
const timeOn=(h,due,n)=>h.show?slotsOn(h,due)[n]?.t||'':'';
function complete(id,yes){
  if(prefs().timer?.id===id)flush(true);
  const t={id,...items.get(id)},h=habitOf(t);
  put(t,{doneOn:yes?iso():''});day(0,yes?1:-1);
  if(yes&&h){const {id:_,...v}=t,late=t.due&&t.due<iso(),n=(late?0:t.count||0)+1,more=n<(h.byDay?slotsOn(h,iso()).length:h.times);
    const due=nextAllowed(h,plus(more?(h.per==='day'?0:1):(h.per==='day'?1:7-new Date().getDay()))),count=more?n:0;
    save('t'+uid(),{...v,habit:h,rep:'',count,due,remind:remindAt(h,due,count),time:timeOn(h,due,count),reminded:false,log:[],col:'week',spent:0,doneOn:'',subs:t.subs.map(x=>({...x,d:false})),order:Date.now()});
    // Keep the habit definition on completed occurrences so reports can calculate history.
  }
}
function remindCheck(){
  if(!ready)return;const d=new Date(),now=iso(d)+'T'+d.toTimeString().slice(0,5);
  for(const t of all('task'))if(t.remind&&!t.reminded&&!t.doneOn&&t.remind<=now){put(t,{reminded:true});$('toastText').textContent='Reminder: '+t.title;$('toast').hidden=false;beep()}
}

/* timer: {id, phase:'work'|'break', since:ms or 0, used:seconds in this phase} */
const limit=tm=>!prefs().pomo?Infinity:pomodoroDurationSeconds(tm.phase, prefs().pomodoro);
const elapsed=tm=>Math.min(limit(tm),tm.used+(tm.since?(Date.now()-tm.since)/1000:0));
function flush(stop){
  const tm=prefs().timer;if(!tm)return;
  const now=elapsed(tm),add=tm.since?Math.max(0,Math.round(now-tm.used)):0,endedAt=Date.now();
  if(add>0){
    const task=items.get(tm.id);
    save('s'+uid(),{k:'session',taskId:tm.id,title:task?.title||'Deleted task',phase:tm.phase,startedAt:tm.since,endedAt,seconds:add,date:iso(new Date(tm.since))});
    if(tm.phase==='work'&&task){put({id:tm.id,...task},{spent:task.spent+add,log:[...(task.log||[]),[endedAt,add]].slice(-20)});day(add,0)}
  }
  setPrefs({timer:stop?null:{...tm,used:now,since:0}});
}
function start(id){flush(true);setPrefs({timer:{id,phase:'work',since:Date.now(),used:0}})}

let ac;
function beep(){try{const o=ac.createOscillator(),g=ac.createGain();o.connect(g).connect(ac.destination);o.frequency.value=660;g.gain.setValueAtTime(.2,ac.currentTime);g.gain.exponentialRampToValueAtTime(.001,ac.currentTime+1);o.start();o.stop(ac.currentTime+1)}catch{}}
const clockText=sec=>{sec=Math.floor(sec);const h=Math.floor(sec/3600),m=Math.floor(sec%3600/60),x=String(sec%60).padStart(2,'0');return h?h+':'+String(m).padStart(2,'0')+':'+x:m+':'+x};
function liveSpent(id){const tm=prefs().timer,base=items.get(id)?.spent||0;return tm?.id===id&&tm.since&&tm.phase==='work'?base+elapsed(tm)-tm.used:base}
function launch(id){
  audio();const t=items.get(id);if(!t)return;
  if(where(t)!=='today')act(()=>move(id,'today'));
  const tm=prefs().timer;
  if(tm?.id!==id)start(id);else if(!tm.since)setPrefs({timer:{...tm,since:Date.now()}});
  editor=adder=null;focusing=true;render();
}
function cardMenu(c,t){
  const old=c.querySelector('.menu');if(old){old.remove();return}
  const lists=select('Change list',listOptions(),t.list);
  lists.onchange=()=>act(()=>put({id:t.id,...items.get(t.id)},{list:lists.value}));
  const hist=el('div',{className:'count',hidden:true},...((t.log||[]).length?[...t.log].reverse().map(([at,sec])=>el('div',{textContent:new Date(at).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})+', '+clockText(sec)})):['No time tracked yet.']));
  const del=btn('Delete',()=>{if(del.textContent==='Delete'){del.textContent='Click again to delete';return}if(prefs().timer?.id===t.id)flush(true);act(()=>remove(t.id))},{className:'late'});
  const menu=el('div',{className:'menu'},el('label',{},'Change list ',lists));
  if(prefs().view==='matrix'){
    const options=[['unsorted','Unsorted'],['do','Do first'],['schedule','Schedule'],['delegate','Delegate'],['later','Drop or later']];
    const current=t.urgent===undefined&&t.imp===undefined?'unsorted':t.urgent&&t.imp?'do':t.imp?'schedule':t.urgent?'delegate':'later';
    const placement=select('Move to quadrant',options,current);
    placement.onchange=()=>act(()=>{
      if(placement.value==='unsorted')setQuadrant(t.id,undefined,undefined);
      else setQuadrant(t.id,placement.value==='do'||placement.value==='delegate',placement.value==='do'||placement.value==='schedule')
    });
    menu.append(el('label',{},'Matrix placement ',placement));
  }
  menu.append(btn('History',()=>{hist.hidden=!hist.hidden}),hist,del);c.append(menu);
}
function actions(c,t){
  const at=COLS.findIndex(x=>x[0]===where(t)),go=n=>act(()=>move(t.id,COLS[n][0]));
  const b=(label,key,fn,off)=>{const button=icon(key,label,fn);button.disabled=!!off;return button};
  return el('div',{className:'acts'},b('Move left','left',()=>go(at-1),at<1),b('Move right','right',()=>go(at+1),at>2),
    b('Launch','play',()=>launch(t.id),t.doneOn),b('Edit','edit',()=>edit(t.id)),b('More','more',()=>cardMenu(c,t)));
}
function tick(){
  const tm=prefs().timer,t=tm&&items.get(tm.id);
  if(t)for(const n of document.querySelectorAll('[data-run]')){
    const time=clockText(liveSpent(n.dataset.run)),status=tm.since?tm.phase==='break'?'Break':'Running':'Paused';
    n.textContent=time;n.dataset.status=status;n.title=`${status}: ${time}`;n.setAttribute('aria-label',`${status}, ${time}`);
  }
  if(!t){document.title='Deadhead Manager';return}
  let secs=elapsed(tm);
  if(tm.since&&secs>=limit(tm)){
    beep();
    if(tm.phase==='work'){const cycles=(tm.cycles||0)+1,phase=nextPomodoroPhase(cycles,prefs().pomodoro);flush();setPrefs({timer:{id:tm.id,phase,cycles,used:0,since:Date.now()}})}
    else setPrefs({timer:{id:tm.id,phase:'work',cycles:tm.cycles||0,used:0,since:0}});
    render();return;
  }
  const spent=items.get(tm.id).spent+(tm.since&&tm.phase==='work'?secs-tm.used:0);
  const shown=Math.floor(prefs().pomo?limit(tm)-secs:spent);
  const text=[shown/3600,shown%3600/60,shown%60].map(n=>String(Math.floor(n)).padStart(2,'0')).join(':');
  $('clock').textContent=text;$('clock').classList.toggle('over',tm.phase==='work'&&t.est>0&&spent>t.est*60);
  $('est').textContent=t.est?(spent>t.est*60?dur(spent-t.est*60)+' over the estimate':dur(t.est*60-spent)+' left of '+t.est+'m'):dur(spent)+' spent';
  document.title=tm.since?text+' '+t.title:'Deadhead Manager';
}

const COLS=[['backlog','Backlog'],['week','This Week'],['today','Today'],['done','Done']];
let editor=null,adder=null,month=0,lastView=null,previousTaskStates=null,calendarRailCollapsed=false,reportTab='overview';const taskMotion=new Map(),undos=[],redos=[];
function act(fn){
  return actWithPrefs(fn,false);
}
function actWithPrefs(fn,includePrefs){
  const a=new Map(items);fn();const ch=[];
  for(const id of new Set([...a.keys(),...items.keys()]))if((includePrefs||id!=='prefs')&&a.get(id)!==items.get(id))ch.push([id,a.get(id),items.get(id)]);
  if(ch.length){undos.push(ch);redos.length=0}render();
}
function replay(from,to,n){const ch=from.pop();if(!ch)return;flush(true);ch.forEach(c=>c[n]?save(c[0],c[n]):remove(c[0]));to.push(ch);editor=null;render()}
const listData=id=>id==='main'?prefs().main||{}:items.get(id)||{};
const listName=id=>listData(id).name||'My tasks';
const listOptions=()=>[['main',listName('main')],...all('list').map(l=>[l.id,l.name])];
const projectData=id=>items.get(id)||{};
function setListProject(id,projectId){
  const data={...listData(id)};
  if(projectId)data.projectId=projectId;else delete data.projectId;
  if(id==='main')setPrefs({main:data});else save(id,data);
}
const NONE='#9a9aa2',LIST_COLORS=[NONE,'#ff3b55','#b5c94c','#5b8def','#67d1ff','#4ac26b','#ee82ee'],TAG_COLORS=['#06c38a','#5b8def','#a97be8','#e879a0','#f59e0b','#ef4444'],EMOJI=['✨','🔥','🎯','💡','🚀','✅'];
function badge(name,id){const b=el('span',{className:'badge',textContent:name[0].toUpperCase(),title:name});b.style.background=listData(id).color||`hsl(${[...id].reduce((a,c)=>a+c.charCodeAt(0),0)*47%360} 70% 66%)`;return b}
function swatches(colors,cur,pick){
  const row=el('div',{className:'swatches'});
  const mark=v=>{for(const x of row.children)x.classList.toggle('sel',x.dataset.c===v)};
  for(const c of colors){const b=btn('',()=>{mark(c);pick(c)},{className:'sw',ariaLabel:c===NONE?'No colour':'Colour '+c});b.dataset.c=c;b.style.background=c;row.append(b)}
  const own=el('input',{type:'color',ariaLabel:'Custom colour',title:'Custom colour',value:'#888888',oninput:e=>{mark('');pick(e.target.value)}});row.append(own);mark(cur);return row;
}
const tagInfo=n=>all('tag').find(x=>x.name===n);
function tagChip(n,onclick){const x=tagInfo(n),c=el(onclick?'button':'span',{className:'tag',textContent:(x?.emoji?x.emoji+' ':'')+n+(onclick?' ×':'')});if(onclick){c.type='button';c.onclick=onclick}if(x?.color){c.style.borderColor=x.color;c.style.background=x.color+'33'}return c}
function tagPicker(chosen){
  let color=TAG_COLORS[0],emoji='';
  const chips=el('div',{className:'row'}),panel=el('div',{className:'box',hidden:true}),input=el('input',{placeholder:'Add tags',ariaLabel:'Add tags',maxLength:30,autocomplete:'off'});
  const node=el('div',{className:'picker'},chips,input,panel);
  const drawChips=()=>chips.replaceChildren(...chosen.map(n=>tagChip(n,()=>{chosen.splice(chosen.indexOf(n),1);drawChips();draw()})));
  function add(){
    const n=input.value.trim().replace(/,/g,'');if(!n)return;
    if(!tagInfo(n))save('tag_'+uid(),{k:'tag',name:n,color,emoji});
    if(!chosen.includes(n))chosen.push(n);input.value='';emoji='';drawChips();draw();
  }
  function draw(){
    const q=input.value.trim(),names=[...new Set([...all('tag').map(x=>x.name),...all('task').flatMap(t=>t.tags||[])])].filter(n=>!chosen.includes(n)&&n.toLowerCase().includes(q.toLowerCase()));
    const fresh=q&&!tagInfo(q);
    const emo=el('div',{className:'swatches'},...EMOJI.map(e=>btn(e,()=>{emoji=emoji===e?'':e;draw()},{className:'em'+(emoji===e?' sel':'')})),
      el('input',{ariaLabel:'Custom emoji',placeholder:'+',maxLength:4,className:'own',value:EMOJI.includes(emoji)?'':emoji,onchange:e=>{emoji=e.target.value.trim();draw()}}));
    panel.replaceChildren(...(fresh?[btn(`+ Create "${q}"`,add,{className:'flat'}),emo,swatches(TAG_COLORS,color,c=>color=c)]:[]),
      el('div',{className:'row'},...names.map(n=>{const c=tagChip(n),b=btn(c.textContent,()=>{chosen.push(n);input.value='';drawChips();draw()},{className:'tag'});b.style.cssText=c.style.cssText;return b})),
      el('div',{className:'count',textContent:'Select or create tags'}));
  }
  input.onfocus=input.oninput=()=>{panel.hidden=false;draw()};
  input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();add()}if(e.key==='Escape'&&!panel.hidden){e.stopPropagation();panel.hidden=true}};
  drawChips();return{node,input,add};
}
const shown=t=>{const q=$('search').value.trim().toLowerCase(),g=$('tagFilter').value;return(!q||(t.title+' '+t.notes).toLowerCase().includes(q))&&(!g||(t.tags||[]).includes(g))};
const btn=(text,onclick,p={})=>el('button',{type:'button',textContent:text,onclick,...p});

const ICON={
  cal:'<path d="M5 6h14v14H5zM5 10h14M9 4v4M15 4v4"/>',
  subs:'<path d="M4 7l2 2 3-3M4 16l2 2 3-3M12 8h8M12 17h8"/>',
  notes:'<path d="M7 4h7l4 4v12H7zM10 12h5M10 16h5"/>',
  tag:'<path d="M4 4h8l8 8-8 8-8-8zM8.5 8.5h.01"/>',
  search:'<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4 4"/>',
  list:'<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  user:'<circle cx="12" cy="8" r="3.5"/><path d="M5 21a7 7 0 0 1 14 0"/>',
  report:'<path d="M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7"/>',
  theme:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
  edit:'<path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  close:'<path d="m6 6 12 12M18 6 6 18"/>',
  left:'<path d="m14 18-6-6 6-6"/>',
  right:'<path d="m10 18 6-6-6-6"/>',
  play:'<path d="m8 5 11 7-11 7z"/>',
  more:'<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  chevronDown:'<path d="m6 9 6 6 6-6"/>',
  chevronUp:'<path d="m6 15 6-6 6 6"/>',
  collapse:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16m5-11-3 3 3 3"/>',
  railExpand:'<path d="m9 18 6-6-6-6"/>',
  railCollapse:'<path d="m15 18-6-6 6-6"/>',
  folder:'<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9h18"/>',
  move:'<path d="M12 3v18m0-18 4 4m-4-4L8 7m4 14 4-4m-4 4-4-4"/><path d="M3 12h18m-18 0 4-4m-4 4 4 4m14-4-4-4m4 4-4 4"/>'
};
const svgMarkup=k=>`<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;
function icon(k,label,onclick){const b=btn('',onclick,{className:'ico',title:label,ariaLabel:label});b.innerHTML=svgMarkup(k);return b}
function iconLabel(k,label,onclick,p={}){const b=btn('',onclick,p);b.append(el('span',{className:'button-icon',innerHTML:svgMarkup(k),'aria-hidden':'true'}),el('span',{textContent:label}));return b}
for(const [id,key,label] of [['openSearch','search','Search'],['openLists','list','Manage lists'],['openAccount','user','Account'],['reportBtn','report','Reports'],['mode','theme','Theme']]){
  $(id).innerHTML=svgMarkup(key);$(id).append(el('span',{className:'rail-label',textContent:label}));
}
for(const [id,key] of [['newList','plus'],['closeDrawer','close']])$(id).innerHTML=svgMarkup(key);
function updateSidebar(){
  const expanded=!!prefs().sidebarExpanded,label=expanded?'Collapse sidebar':'Expand sidebar',toggle=$('sidebarToggle');
  document.documentElement.dataset.sidebar=expanded?'expanded':'collapsed';
  toggle.setAttribute('aria-expanded',String(expanded));toggle.setAttribute('aria-label',label);toggle.title=label;
  toggle.innerHTML=svgMarkup(expanded?'railCollapse':'railExpand');
}
$('sidebarToggle').onclick=()=>{setPrefs({sidebarExpanded:!prefs().sidebarExpanded});render()};
document.querySelector('main').addEventListener('click',e=>{
  if(e.target===e.currentTarget&&matchMedia('(max-width:760px)').matches&&prefs().sidebarExpanded){setPrefs({sidebarExpanded:false});render()}
});

let activeDrawer=null,lastDrawerTrigger=null;
function openDrawer(name,trigger){
  if(activeDrawer===name){closeDrawer();return}
  activeDrawer=name;lastDrawerTrigger=trigger;
  const names={search:'Search',lists:'Lists',account:'Account'};
  $('drawerTitle').textContent=names[name];
  for(const panel of document.querySelectorAll('.drawer-panel'))panel.hidden=panel.id!==name+'Panel';
  $('sideDrawer').hidden=false;$('drawerBackdrop').hidden=false;
  for(const id of ['openSearch','openLists','openAccount'])$(id).setAttribute('aria-expanded',String($(id)===trigger));
  (name==='search'?$('search'):$('drawerTitle')).focus();
}
function closeDrawer(){
  if(!activeDrawer)return;
  activeDrawer=null;$('sideDrawer').hidden=true;$('drawerBackdrop').hidden=true;
  for(const id of ['openSearch','openLists','openAccount'])$(id).setAttribute('aria-expanded','false');
  if(lastDrawerTrigger?.isConnected)lastDrawerTrigger.focus();
  lastDrawerTrigger=null;
}
$('openSearch').onclick=()=>openDrawer('search',$('openSearch'));
$('openAccount').onclick=()=>openDrawer('account',$('openAccount'));
$('openLists').onclick=()=>{
  if(!prefs().sidebarExpanded){setPrefs({sidebarExpanded:true});render()}
  const lists=$('sidebarLists');lists.scrollIntoView({block:'start'});
  document.querySelector('[data-focus-key="sidebar-lists-title"]')?.focus();
  lists.classList.add('flash');setTimeout(()=>lists.classList.remove('flash'),900);
};
$('closeDrawer').onclick=closeDrawer;$('drawerBackdrop').onclick=closeDrawer;
document.addEventListener('keydown',e=>{
  if($('sideDrawer').hidden)return;
  if(e.key==='Escape'){e.preventDefault();closeDrawer();return}
  if(e.key==='Tab'){
    const focusable=[...$('sideDrawer').querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex="0"]')].filter(x=>!x.closest('[hidden]'));
    if(!focusable.length)return;
    const first=focusable[0],last=focusable.at(-1);
    const index=focusable.indexOf(document.activeElement);
    if(e.shiftKey&&(index===0||index<0)){e.preventDefault();last.focus()}
    else if(!e.shiftKey&&(index===focusable.length-1||index<0)){e.preventDefault();first.focus()}
  }
});
const field=(label,p={})=>el('input',{ariaLabel:label,placeholder:label,...p});
const select=(label,opts,val)=>{const x=el('select',{ariaLabel:label},...opts.map(([v,n])=>el('option',{value:v,textContent:n})));x.value=val;return x};
const hm=m=>m?Math.floor(m/60)+':'+String(m%60).padStart(2,'0'):'';
const mins=v=>{const [a,b]=v.trim().split(':');return Math.max(0,b===undefined?Math.round(+a||0):(+a||0)*60+(+b||0))};

function schedulePop(d,done){
  const x={due:d.due||'',time:d.time||'',deadline:d.deadline||'',remind:d.remind||'',habit:d.habit?{...d.habit,at:[...(d.habit.at||[])]}:null};
  let tab=x.habit?'habit':x.remind?'remind':'sched';let diff=!!x.habit?.byDay,pickDay=new Date().getDay();
  const h=x.habit||{times:1,per:'day',days:'all',start:iso(),at:[],show:false};let set=h.at.length>0||diff;
  const same=(h.at||[]).map((t,i)=>({t,l:h.labels?.[i]||''})),byDay=JSON.parse(JSON.stringify(h.byDay||{}));
  const pop=el('div',{className:'pop'});
  const seg=(list,cur,pick)=>el('div',{className:'seg'},...list.map(([v,n])=>btn(n,()=>pick(v),{className:v===cur?'on':''})));
  const line=(name,node)=>el('label',{className:'line'},name,node);
  const date=(label,key)=>field(label,{type:'date',value:x[key],onchange:e=>x[key]=e.target.value});
  function draw(){
    const body=[];
    if(tab==='sched')body.push(el('p',{textContent:'Moves to Today on its do date. Add a time to place it precisely on your calendar.'}),line('Do date',date('Do date','due')),line('Time',field('Time',{type:'time',value:x.time,onchange:e=>x.time=e.target.value})),line('Deadline',date('Deadline','deadline')));
    if(tab==='remind')body.push(el('p',{textContent:'Alerts you here while this page is open.'}),line('Remind me',field('Reminder time',{type:'datetime-local',value:x.remind,onchange:e=>x.remind=e.target.value})));
    if(tab==='habit'){
      body.push(el('p',{textContent:'Repeats on its own rhythm. Missed turns never pile up as overdue.'}),seg([['any','Anytime'],['set','At set times']],set?'set':'any',v=>{set=v==='set';if(set&&!same.length)same.push({t:'09:00',l:''});draw()}));
      const per=select('Per',[['day','day'],['week','week']],h.per);per.onchange=()=>h.per=per.value;
      if(!set)body.push(el('div',{className:'line'},'Times',el('span',{},btn('−',()=>{h.times=Math.max(1,h.times-1);draw()},{ariaLabel:'Fewer'}),` ${h.times} `,btn('+',()=>{h.times=Math.min(20,h.times+1);draw()},{ariaLabel:'More'})),'per',per));
      else{
        body.push(seg([['same','Same each day'],['diff','Different by day']],diff?'diff':'same',v=>{diff=v==='diff';if(diff&&!Object.keys(byDay).length)for(let i=0;i<7;i++)byDay[i]=same.map(a=>({...a}));draw()}));
        if(diff)body.push(el('div',{className:'seg'},...['S','M','T','W','T','F','S'].map((n,i)=>btn(n,()=>{pickDay=i;draw()},{className:i===pickDay?'on':'',ariaLabel:['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][i]}))));
        const rows=diff?(byDay[pickDay]||=[]):same;
        body.push(...rows.map((a,i)=>el('div',{className:'line slotrow'},field('Time '+(i+1),{type:'time',value:a.t,onchange:e=>a.t=e.target.value}),field('Label (optional)',{type:'text',value:a.l,maxLength:40,oninput:e=>a.l=e.target.value}),btn('×',()=>{rows.splice(i,1);draw()},{ariaLabel:'Remove time'}))),
          ...(diff&&!rows.length?[el('p',{textContent:'No turns on this day.'})]:[]),btn('+ Add time',()=>{rows.push({t:'18:00',l:''});draw()}));
      }
      const days=select('Days',[['all','Every day'],['sunthu','Sun to Thu'],['monfri','Mon to Fri']],h.days);days.onchange=()=>h.days=days.value;
      if(!(set&&diff))body.push(line('Days',days));
      body.push(line('Starts',field('Starts',{type:'date',value:h.start||iso(),onchange:e=>h.start=e.target.value})),line('Show on calendar',el('input',{type:'checkbox',checked:!!h.show,onchange:e=>h.show=e.target.checked})));
    }
    pop.replaceChildren(seg([['sched','Scheduled'],['remind','Reminder'],['habit','Habit']],tab,v=>{tab=v;draw()}),...body,
      el('div',{className:'line'},btn('Cancel',()=>done(null)),btn('Confirm',()=>{
        if(tab==='habit'){
          const sorted=a=>a.filter(z=>z.t).sort((p,q)=>p.t.localeCompare(q.t)),rows=set&&!diff?sorted(same):[];
          const days=set&&diff?Object.fromEntries(Object.entries(byDay).map(([k,v])=>[k,sorted(v)])):null;
          if(days&&!Object.values(days).some(v=>v.length)){pop.append(el('p',{className:'late',textContent:'Add a time to at least one day.'}));return}
          const habit={times:set?rows.length||1:h.times,per:set?'day':h.per,days:h.days,start:h.start||iso(),show:!!h.show,at:rows.map(z=>z.t),labels:rows.map(z=>z.l),byDay:days};
          const due=nextAllowed(habit,habit.start<iso()?iso():habit.start);
          if(days)habit.times=slotsOn(habit,due).length;
          Object.assign(x,{habit,due,remind:remindAt(habit,due,0),time:timeOn(habit,due,0)})}
        else x.habit=null;
        done(x)},{className:'p'})));
  }
  draw();return pop;
}

function composer(id,col){
  const t=id?items.get(id):{title:'',list:curList()==='all'?'main':curList(),est:0,spent:0,subs:[],notes:'',tags:[],col};
  const d={time:t.time||'',due:t.due||'',deadline:t.deadline||'',remind:t.remind||'',habit:habitOf(t)},subs=t.subs.map(x=>({...x}));
  const where0=id?(t.doneOn?'today':where(t)):col;
  const f=el('form',{className:'editor comp'});
  const title=field(id?'Task name':'Enter your task name',{value:t.title,maxLength:200});
  const list=select('List',listOptions(),t.list);
  const spent=field('Time spent',{placeholder:'0min',value:hm(Math.round(t.spent/60))}),spent0=spent.value;
  const est=field('Estimate',{placeholder:'+ EST',value:hm(t.est)});
  const chips=el('div',{className:'chips'},...[[15,'15m'],[30,'30m'],[60,'1h'],[90,'1.5h'],[120,'2h']].map(([m,n])=>btn(n,()=>est.value=hm(m),{onmousedown:e=>e.preventDefault()})));
  const dateLabel=el('span',{className:'dlabel'});
  const time=el('div',{className:'time'+(id?' editing':'' )},el('div',{className:'line'},...(id?[spent,el('span',{textContent:'/'})]:[]),est,...(id?[dateLabel]:[])),chips);
  time.addEventListener('focusin',()=>time.classList.remove('editing'));
  const listBadge=el('span',{className:'lp'}),drawList=()=>listBadge.replaceChildren(badge(listName(list.value),list.value),el('span',{textContent:'⌄'}),list);
  list.onchange=drawList;drawList();
  for(const [x,h] of [[spent,'HH:MM'],[est,'HH:MM']]){const rest=x.placeholder;x.onfocus=()=>x.placeholder=h;x.onblur=()=>x.placeholder=rest}
  const chosen=[...(t.tags||[])],picker=tagPicker(chosen),tags=picker.node;
  const notes=el('textarea',{ariaLabel:'Notes',placeholder:'Notes',rows:3,value:t.notes});

  const subList=el('div'),subHead=btn('',()=>{subBody.hidden=!subBody.hidden;drawSubs()},{className:'flat'});
  const subIn=field('Enter subtask',{type:'text',maxLength:200});
  const addSub=()=>{const v=subIn.value.trim();if(v){subs.push({t:v,d:false});subIn.value='';drawSubs()}};
  subIn.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();addSub()}};
  const clearSub=icon('close','Clear subtask',()=>{subIn.value='';subIn.focus()});clearSub.classList.add('sub-action');
  const subBody=el('div',{},subList,el('div',{className:'line'},subIn,clearSub));
  const subBox=el('div',{className:'box'},subHead,subBody);
  function drawSubs(){
    subHead.textContent=`Subtasks: ${subs.filter(x=>x.d).length}/${subs.length} ${subBody.hidden?'▾':'▴'}`;
    subList.replaceChildren(...subs.map((x,i)=>{
      const remove=icon('close','Remove subtask',()=>{subs.splice(i,1);drawSubs()});remove.classList.add('sub-action');
      return el('div',{className:'line'},el('input',{type:'checkbox',checked:x.d,ariaLabel:'Done: '+x.t,onchange:e=>{x.d=e.target.checked;drawSubs()}}),el('span',{textContent:x.t}),remove);
    }));
  }
  drawSubs();

  let pop=null,popBg=null;const closePop=()=>{pop?.remove();popBg?.remove();pop=popBg=null};
  const calB=icon('cal','Schedule',()=>{if(pop)return closePop();popBg=el('div',{className:'pop-backdrop',onclick:closePop});pop=schedulePop(d,x=>{if(x)Object.assign(d,x);closePop();mark()});f.append(popBg,pop)});
  const toggle=(node,focus)=>()=>{node.hidden=!node.hidden;mark();if(!node.hidden)focus.focus()};
  const subB=icon('subs','Subtasks',toggle(subBox,subIn)),noteB=icon('notes','Notes',toggle(notes,notes)),tagB=icon('tag','Tags',toggle(tags,picker.input));
  subBox.hidden=!subs.length;notes.hidden=!t.notes;tags.hidden=!id&&!t.tags?.length;
  function mark(){dateLabel.textContent=d.due?'📅 '+when({due:d.due}):'';dateLabel.title=d.due?when({due:d.due,time:d.time}):'';calB.classList.toggle('sel',!!(d.due||d.deadline||d.remind||d.habit));subB.classList.toggle('sel',!subBox.hidden);noteB.classList.toggle('sel',!notes.hidden);tagB.classList.toggle('sel',!tags.hidden)}
  mark();

  const close=()=>{if(id)editor=null;else adder=null;render()};
  const tagRow=id?el('div',{className:'tagrow'},icon('tag','Tags',()=>picker.input.focus()),tags):el('div',{className:'tagrow'},tagB,tags);
  const save_=el('button',{className:'save'},id?'Save ':'Add task ',el('kbd',{textContent:'↵'}));
  f.append(el('div',{className:'top'},title,listBadge),time,tagRow,
    el('div',{className:'line foot2'},calB,subB,noteB,el('span'),btn('Esc',close,{className:'flat'}),save_),subBox,notes);
  f.onsubmit=e=>{
    e.preventDefault();addSub();picker.add();const name=title.value.trim();if(!name){title.focus();return}
    const now=id?items.get(id):null;if(id&&!now)return close();
    const data={title:name,list:list.value,est:mins(est.value),notes:notes.value,tags:chosen,subs,rep:'',...d,reminded:!!now?.reminded&&now.remind===d.remind};
    if(id){if(spent.value!==spent0)data.spent=mins(spent.value)*60;editor=null}else adder=null;
    act(()=>{
      const key=id||'t'+uid();
      if(id)put({id,...now},data);else save(key,{k:'task',col,spent:0,order:Date.now(),doneOn:'',...data});
      if(items.get(key).doneOn)return;
      if(data.due>iso()&&items.get(key).col==='today')put({id:key,...items.get(key)},{col:'week'});
    });
    if(!id)openAdder(col);
  };
  f.onkeydown=e=>{if(e.key==='Escape'){if(pop)closePop();else close()}};
  return {f,title};
}
function edit(id){const c=composer(id);editor={id,node:c.f};render();c.title.focus()}

const long=m=>{const h=Math.floor(m/60),x=Math.round(m%60);return h?h+'hr'+(x?' '+x+'min':''):x+'min'};
const openSubs=new Set();
const when=t=>{if(!t.due)return'';const clock=t.time?new Date('2000-01-01T'+t.time).toLocaleTimeString([],{hour:'numeric',minute:t.time.endsWith(':00')?undefined:'2-digit'}):'';
  if(t.due===iso())return clock||'Today';
  const d=new Date(t.due+'T12:00').toLocaleDateString([],t.due<=plus(6)&&t.due>iso()?{weekday:'short'}:{month:'short',day:'numeric'});return d+(clock?' '+clock:'')};
function persistedDetails(key,label,children,className){
  const saved=prefs().disclosures||{},section=el('details',{className});
  section.open=saved[key]??true;
  section.append(el('summary',{textContent:label}),...children);
  section.addEventListener('toggle',()=>{
    const current=prefs().disclosures||{};
    if((current[key]??true)===section.open)return;
    setPrefs({disclosures:{...current,[key]:section.open}});
  });
  return section;
}
function scheduledDayLabel(day){
  if(day===iso())return'Today';
  if(day===plus(1))return'Tomorrow';
  const date=new Date(day+'T12:00');
  if(day>plus(1)&&day<=plus(6))return date.toLocaleDateString([],{weekday:'long'});
  const options=date.getFullYear()===new Date().getFullYear()?{month:'short',day:'numeric'}:{month:'short',day:'numeric',year:'numeric'};
  return date.toLocaleDateString([],options);
}
function card(t){
  if(editor?.id===t.id)return editor.node;
  const completed=!!t.doneOn,motion=taskMotion.get(t.id),c=el('div',{className:'task'+(completed?' done':'')+(motion?' task-'+motion:''),draggable:!completed});
  if(motion)taskMotion.delete(t.id);
  const box=el('input',{type:'checkbox',checked:!!t.doneOn,ariaLabel:'Done: '+t.title,onchange:e=>act(()=>complete(t.id,e.target.checked))});
  const hb=habitOf(t),turn=hb&&t.due&&slotsOn(hb,t.due)[t.count||0];
  const date=el('span',{className:'when'+(t.due?' scheduled':'')+(t.due&&t.due<iso()&&!hb?' late':''),textContent:when(t)+(turn?.l?' '+turn.l:'')+(hb?' ↻':'')});
  c.append(box,btn(t.title,()=>edit(t.id),{className:'name'}),el('span',{className:'right'},badge(listName(t.list),t.list)));
  const tm=prefs().timer,mine=!completed&&tm?.id===t.id;
  const time=el('span',{className:'spent-est',textContent:completed?long(t.spent/60):`${long(t.spent/60)} / ${t.est?long(t.est):'+ EST'}`});
  const clock=mine?el('span',{className:'timer-readout',textContent:clockText(liveSpent(t.id))}):null;
  if(clock){
    const status=tm.since?tm.phase==='break'?'Break':'Running':'Paused';
    clock.dataset.run=t.id;clock.dataset.status=status;clock.title=`${status}: ${clock.textContent}`;
    clock.setAttribute('aria-label',`${status}, ${clock.textContent}`);
  }
  c.append(el('div',{className:'task-meta'},time,...(clock?[clock]:[]),date));
  if(t.tags?.length)c.append(el('div',{className:'tags'},...t.tags.map(g=>tagChip(g))));
  if(t.notes)c.append(el('div',{className:'note',textContent:t.notes,title:t.notes}));
  if(t.subs.length){
    const n=t.subs.filter(x=>x.d).length,open=openSubs.has(t.id),ring=el('i',{className:'ring'});ring.style.setProperty('--p',n/t.subs.length*100+'%');
    const flip=()=>{open?openSubs.delete(t.id):openSubs.add(t.id);render()};
    const setSubs=subs=>act(()=>put({id:t.id,...items.get(t.id)},{subs}));
    const addSub=icon('plus','Add subtask',()=>{openSubs.add(t.id);render();document.querySelector(`[data-sub="${t.id}"]`)?.focus()});
    const toggleSubs=icon(open?'chevronUp':'chevronDown',(open?'Hide':'Show')+' subtasks',flip);
    addSub.classList.add('sub-action');toggleSubs.classList.add('sub-action','end');
    const wrap=el('div',{className:'subs'},el('div',{className:'subrow'},ring,el('span',{textContent:`${n}/${t.subs.length} Subtasks`}),addSub,toggleSubs));
    if(open){
      const add=el('input',{placeholder:'Add subtask, then Enter',ariaLabel:'Add subtask',maxLength:200});add.dataset.sub=t.id;
      add.onkeydown=e=>{if(e.key==='Enter'&&add.value.trim()){setSubs([...t.subs,{t:add.value.trim(),d:false}]);document.querySelector(`[data-sub="${t.id}"]`)?.focus()}};
      wrap.append(...t.subs.map((x,i)=>el('label',{},el('input',{type:'checkbox',checked:x.d,onchange:e=>setSubs(t.subs.map((y,j)=>j===i?{...y,d:e.target.checked}:y))}),' '+x.t)),add);
    }
    c.append(wrap);
  }
  if(mine)c.classList.add('live');
  c.append(...(completed?[]:[actions(c,t)]));
  c.ondragstart=e=>{e.dataTransfer.setData('text',t.id);c.classList.add('dragging')};
  c.ondragend=()=>c.classList.remove('dragging');
  return c;
}
function move(id,c){
  const t={id,...items.get(id)};if(!t.k)return;
  if(c==='done'){if(!t.doneOn)complete(id,true);return}
  if(t.doneOn)day(0,-1);
  if(c!=='today'&&prefs().timer?.id===id)flush(true);
  put({id,...items.get(id)},{col:c,doneOn:'',order:Date.now(),due:c!=='today'&&t.due&&t.due<=iso()?'':t.due});
}
function droppable(box,fn){
  box.ondragover=e=>{e.preventDefault();box.classList.add('over')};box.ondragleave=e=>{if(!box.contains(e.relatedTarget))box.classList.remove('over')};
  box.ondrop=e=>{e.preventDefault();box.classList.remove('over');const id=e.dataTransfer.getData('text');if(items.get(id)?.k==='task')act(()=>fn(id,e))};
}
function openAdder(c){const x=composer(null,c);adder={col:c,node:x.f};render();x.title.focus()}
function quick(v,c,due){
  v=v.trim();const m=v.match(/\s+(\d{1,3})\s*(m|h)$/i);if(m)v=v.slice(0,m.index);
  addTask(v,c,m?+m[1]*(m[2].toLowerCase()==='h'?60:1):0);
  if(due){const [id,t]=[...items].filter(([,x])=>x.k==='task').pop();save(id,{...t,due})}
}

function renderBoard(){
  const hidden=prefs().hidden||[];
  $('board').replaceChildren(...COLS.map(([c,name])=>{
    const every=tasks(c);let ts=every.filter(shown);
    if(c==='done')ts=ts.filter(t=>t.doneOn>=plus(-6)).sort((a,b)=>b.doneOn.localeCompare(a.doneOn));
    const toggle=()=>{setPrefs({hidden:hidden.includes(c)?hidden.filter(x=>x!==c):[...hidden,c]});render()};
    const box=el('div',{className:'col '+c});droppable(box,id=>move(id,c));
    if(hidden.includes(c)){
      box.classList.add('shut');
      const expand=btn(`${name} · ${ts.length}`,toggle,{className:'flat',title:'Expand '+name,ariaLabel:'Expand '+name});
      expand.setAttribute('aria-expanded','false');box.append(expand);return box;
    }
    const month=every.filter(t=>t.doneOn?.startsWith(iso().slice(0,7))).length;
    const totalLabel=c==='done'&&month?`${month} completed this month`:'';
    const adding=adder?.col===c;
    const addControl=c==='done'?null:icon(adding?'close':'plus',adding?'Cancel adding task':`Add task to ${name}`,()=>{
      if(adder?.col===c){adder=null;render()}else openAdder(c);
    });
    const collapse=icon('collapse',`Collapse ${name}`,toggle);collapse.classList.add('collapse-button');collapse.setAttribute('aria-expanded','true');
    box.append(el('div',{className:'ch'},el('h2',{textContent:name}),el('span',{className:'count column-total',textContent:totalLabel,title:totalLabel}),
      ...(addControl?[addControl]:[]),collapse));
    if(c==='done'){
      for(const d of new Set(ts.map(t=>t.doneOn))){const g=ts.filter(t=>t.doneOn===d);box.append(el('div',{className:'dayhead'},new Date(d+'T12:00').toLocaleDateString([],{weekday:'short',month:'short',day:'numeric'}),el('span',{textContent:g.length+(g.length===1?' task':' tasks')})),...g.map(doneCard))}
      if(!ts.length)box.append(el('p',{className:'count',textContent:'Finished tasks land here.'}));return box}
    const cols=c==='week'?['week','today']:[c],done=tasks('done').filter(t=>cols.includes(t.col)&&t.doneOn>=plus(c==='today'?0:-6)).length,n=done+cols.flatMap(tasks).length;
    if(n)box.append(el('div',{className:'bar'},el('progress',{max:n,value:done}),`${done}/${n} DONE${c==='week'?' · incl. Today':''}`));
    if(adding)box.append(adder.node);
    const recurring=c==='today'?[]:ts.filter(habitOf),scheduled=ts.filter(t=>!recurring.includes(t)&&(t.due||t.time));
    const taskItems=ts.filter(t=>!scheduled.includes(t)),taskEstimate=taskItems.reduce((sum,t)=>sum+t.est,0);
    const regular=taskItems.filter(t=>!recurring.includes(t)),taskContent=[];
    if(regular.length)taskContent.push(...regular.map(card));
    if(recurring.length)taskContent.push(el('div',{className:'sect',textContent:'Recurring'}),...recurring.map(card));
    if(!taskContent.length)taskContent.push(el('p',{className:'count',textContent:'No tasks.'}));
    const taskLabel=`Tasks · ${taskItems.length}`+(taskEstimate?` · ${long(taskEstimate)}`:'');
    box.append(persistedDetails(`tasks:${c}`,taskLabel,taskContent,'task-section tasks-section'));
    const byDate=new Map();
    for(const t of scheduled){const day=t.due||iso();if(!byDate.has(day))byDate.set(day,[]);byDate.get(day).push(t)}
    const scheduleContent=byDate.size?[...byDate].sort(([a],[b])=>a.localeCompare(b)).map(([day,group])=>
      persistedDetails(`scheduled-day:${c}:${day}`,`${scheduledDayLabel(day)} · ${group.length}`,group.map(card),'schedule-day')
    ): [el('p',{className:'count',textContent:'No scheduled tasks.'})];
    box.append(persistedDetails(`scheduled:${c}`,`Scheduled · ${scheduled.length}`,scheduleContent,'task-section scheduled-section'));
    if(c==='today')box.append(iconLabel('play','Start focusing',()=>$('focusBtn').click(),{className:'blitz'}));
    return box;
  }));
}
function renderMatrix(){
  const open=['backlog','week','today'].flatMap(tasks).filter(shown);
  const unsorted=open.filter(t=>t.urgent===undefined&&t.imp===undefined);
  const side=el('aside',{className:'matrix-unsorted'},el('h2',{textContent:'Unsorted'}),el('div',{className:'count',textContent:`${unsorted.length} ${unsorted.length===1?'task':'tasks'} · Not urgent or important`}),...unsorted.map(card));
  droppable(side,id=>setQuadrant(id,undefined,undefined));
  const grid=el('div',{className:'matrix-grid'},...[['Do first','q-do',true,true],['Schedule','q-schedule',false,true],['Delegate','q-delegate',true,false],['Drop or later','q-later',false,false]].map(([name,cls,u,i])=>{
    const itemsInQuadrant=open.filter(t=>(!u&&!i?(t.urgent!==undefined||t.imp!==undefined):true)&&!!t.urgent===u&&!!t.imp===i);
    const box=el('section',{className:`matrix-quadrant ${cls}`},el('div',{className:'matrix-quadrant-heading'},el('h2',{textContent:name}),el('span',{className:'matrix-count',textContent:itemsInQuadrant.length})),el('div',{className:'count',textContent:`${u?'Urgent':'Not urgent'} · ${i?'Important':'Not important'}`}),...itemsInQuadrant.map(card));
    droppable(box,id=>put({id,...items.get(id)},{urgent:u,imp:i}));
    return box
  }));
  $('matrix').replaceChildren(el('div',{className:'matrix-layout'},side,grid));
}
const addDays=(d,n)=>{const x=new Date(d);x.setDate(x.getDate()+n);return x};
function setSlot(id,due,time,event){
  const t={id,...items.get(id)};
  if(time&&event?.currentTarget?.dataset?.time){
    const cell=event.currentTarget,rect=cell.getBoundingClientRect();
    time=snapDropTime(Number(time.slice(0,2)),event.clientY-rect.top,rect.height);
  }
  put(t,{due,time,col:due>iso()?'week':due?'today':t.col});
}
function slotAdder(due,time){
  const i=field('Task name, then Enter',{maxLength:200}),f=el('form',{},i),key=due+time;
  f.onsubmit=e=>{e.preventDefault();const v=i.value.trim();if(!v)return;adder=null;act(()=>{quick(v,due>iso()?'week':'today');const [id]=[...items].filter(([,x])=>x.k==='task').pop();setSlot(id,due,time)})};
  f.onkeydown=e=>{if(e.key==='Escape'){adder=null;render()}};
  adder={col:'cal',key,node:f};render();i.focus();
}
const CAL_HEADER_HEIGHT=50,CAL_ALL_DAY_HEIGHT=30,CAL_HOUR_HEIGHT=64;
let calendarMinute='';
function updateCalendarClock(force=false){
  const grid=$('cal').querySelector('.times'),now=new Date(),minute=iso(now)+' '+now.getHours()+':'+now.getMinutes();
  if(!grid||!force&&minute===calendarMinute)return;
  calendarMinute=minute;
  for(const cell of grid.querySelectorAll('.cal-slot[data-time]:not([data-time=""])')){
    const day=cell.dataset.due,hour=Number(cell.dataset.time.slice(0,2));
    cell.classList.toggle('today-col',day===iso(now));
    cell.classList.toggle('past',day<iso(now)||day===iso(now)&&hour<now.getHours());
  }
  const line=grid.querySelector('.current-time-line');
  if(!line)return;
  const time=String(now.getHours()).padStart(2,'0')+':00';
  const cell=grid.querySelector(`.cal-slot[data-due="${iso(now)}"][data-time="${time}"]`);
  if(!cell){line.remove();return}
  cell.append(line);
  line.style.top=`${now.getMinutes()/60*CAL_HOUR_HEIGHT}px`;
}
function renderCal(){
  const mode=prefs().cal||(innerWidth<768?'day':'week'),now=new Date(),today=iso(now);
  let start=new Date(now.getFullYear(),now.getMonth(),now.getDate(),12),n=1;
  if(mode==='day')start=addDays(start,month);
  if(mode==='week'){start=addDays(start,month*7-(start.getDay()+6)%7);n=7}
  if(mode==='month')start=new Date(now.getFullYear(),now.getMonth()+month,1,12);
  const open=['backlog','week','today'].flatMap(tasks).filter(shown).filter(t=>!habitOf(t)||habitOf(t).show),last=addDays(start,n-1);
  const fmt=(d,o)=>d.toLocaleDateString([],o);
  const label=mode==='month'?fmt(start,{month:'long',year:'numeric'}):mode==='day'?fmt(start,{weekday:'long',month:'short',day:'numeric',year:'numeric'}):`${fmt(start,{month:'short',day:'numeric'})} – ${fmt(last,{month:'short',day:'numeric',year:'numeric'})}`;
  const subtitle={day:'Daily schedule',week:'Weekly schedule',month:'Monthly schedule'}[mode];
  const chip=t=>{const b=btn(t.title,()=>{setPrefs({view:'board',hidden:[]});edit(t.id)},{draggable:true,title:t.title});b.ondragstart=e=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text',t.id)};if(t.time){b.replaceChildren(el('span',{className:'cal-event-time',textContent:t.time}),el('span',{className:'cal-event-title',textContent:t.title}));if(t.est)b.append(el('span',{className:'cal-event-est',textContent:t.est+'m'}))}return b};
  const slot=(due,time,cls,list,row=null,colIndex=null)=>{
    const c=el('div',{className:cls+(row===null?'':' cal-slot')},...list.map(t=>{const b=chip(t);if(time){const minutes=Number(t.est)||30;const height=Math.max(22,minutes/60*CAL_HOUR_HEIGHT),minute=Number(time.slice(3,5))||0;b.classList.add('cal-event');b.style.top=(2+minute/60*CAL_HOUR_HEIGHT)+'px';b.style.height=height+'px';b.title=`${t.title} · ${time}${t.est?' · '+t.est+'m estimate':''}`}return b}));
    if(row!==null){
      c.dataset.slotRow=row;c.dataset.slotCol=colIndex;c.dataset.due=due;c.dataset.time=time;
      const date=new Date(due+'T12:00').toLocaleDateString([],{weekday:'long',month:'long',day:'numeric'});
      const add=btn('Add',()=>slotAdder(due,time),{className:'slot-add',ariaLabel:`Add task on ${date}${time?' at '+time:' all day'}`});
      add.tabIndex=-1;c.prepend(add)
    }
    if(adder?.col==='cal'&&adder.key===due+time){c.classList.add('editing-slot');c.append(adder.node)}
    c.onclick=e=>{if(e.target===c)slotAdder(due,time)};droppable(c,id=>setSlot(id,due,time));return c};

  const side=el('aside',{className:'side'+(calendarRailCollapsed?' rail-collapsed':'')});
  const sideHeading=el('div',{className:'side-heading'},
    el('div',{className:'side-heading-copy'},el('h2',{textContent:'Unscheduled'}),el('p',{textContent:'Drag tasks into a time slot'})),
    btn(calendarRailCollapsed?'›':'‹',()=>{calendarRailCollapsed=!calendarRailCollapsed;renderCal()},{className:'rail-toggle',ariaLabel:calendarRailCollapsed?'Expand unscheduled tasks':'Collapse unscheduled tasks',title:calendarRailCollapsed?'Expand task rail':'Collapse task rail'}));
  side.append(sideHeading,el('div',{className:'side-summary',textContent:'Tasks without a scheduled date'}));
  droppable(side,id=>setSlot(id,'',''));
  for(const [c,name] of [['today','Today'],['week','This week'],['backlog','Backlog']]){
    const ts=tasks(c).filter(t=>!t.due&&shown(t));
    const group=el('details',{className:'unscheduled-group'});group.open=true;
    const summary=el('summary',{},el('span',{textContent:name}),el('span',{className:'unscheduled-count',textContent:ts.length}));
    group.append(summary,...(ts.length?ts.map(card):[el('div',{className:'count',textContent:'All scheduled.'})]));
    side.append(group);
  }

  let grid;
  if(mode==='month'){
    const cells=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=>el('div',{className:'calendar-weekhead',textContent:d}));
    for(let i=0;i<start.getDay();i++)cells.push(el('div'));
    const len=new Date(start.getFullYear(),start.getMonth()+1,0).getDate();
    for(let d=1;d<=len;d++){const key=iso(new Date(start.getFullYear(),start.getMonth(),d,12));
      const c=slot(key,'','day'+(key===today?' now':''),open.filter(t=>t.due===key));c.prepend(btn(String(d),()=>slotAdder(key,''),{className:'flat',ariaLabel:`Add task on ${fmt(new Date(key+'T12:00'),{weekday:'long',month:'long',day:'numeric'})}`}));cells.push(c)}
    grid=el('div',{className:'grid'},...cells);
  }else{
    const days=[...Array(n)].map((_,i)=>addDays(start,i));
    const cells=[el('div',{className:'hd','aria-hidden':'true'}),...days.map(d=>el('div',{className:'hd'+(iso(d)===today?' now':''),title:fmt(d,{weekday:'long',month:'long',day:'numeric'}),ariaLabel:fmt(d,{weekday:'long',month:'long',day:'numeric'})},
      el('span',{className:'day-label',textContent:fmt(d,{weekday:'short'}).toLocaleUpperCase()}),el('span',{className:'day-number',textContent:String(d.getDate())}))),
      el('div',{textContent:'All day',className:'ad'}),...days.map((d,i)=>slot(iso(d),'','ad'+(iso(d)===today?' today-col':''),open.filter(t=>t.due===iso(d)&&!t.time),0,i))];
    for(let h=0;h<24;h++){
      const time=String(h).padStart(2,'0')+':00';
      cells.push(el('div',{textContent:new Date(2000,0,1,h).toLocaleTimeString([],{hour:'numeric'}),id:'h'+h,className:'time-label'}),
        ...days.map((d,i)=>{const key=iso(d),past=key<today||key===today&&h<now.getHours(),todayCol=key===today?' today-col':'';return slot(key,time,(past?'past':'')+todayCol,open.filter(t=>t.due===key&&t.time?.slice(0,2)===time.slice(0,2)),h+1,i)}));
    }
    grid=el('div',{className:'times',role:'group',ariaLabel:'Calendar schedule'},...cells);
    grid.style.setProperty('--n',n);grid.style.setProperty('--hd-h',CAL_HEADER_HEIGHT+'px');
    grid.style.setProperty('--ad-h',CAL_ALL_DAY_HEIGHT+'px');grid.style.setProperty('--hour-height',CAL_HOUR_HEIGHT+'px');
    const todayColumn=days.findIndex(d=>iso(d)===today);
    if(todayColumn>=0)grid.querySelector(`.cal-slot[data-due="${today}"][data-time="${String(now.getHours()).padStart(2,'0')}:00"]`)?.append(el('span',{className:'current-time-line',ariaHidden:'true'}));
    const focusDay=Math.max(0,days.findIndex(d=>iso(d)===today)),focusRow=now.getHours()+1;
    const activeSlot=grid.querySelector(`[data-slot-row="${focusRow}"][data-slot-col="${focusDay}"] .slot-add`)||grid.querySelector('.slot-add');
    if(activeSlot)activeSlot.tabIndex=0;
    grid.onkeydown=e=>{
      const add=e.target.closest('.slot-add'),cell=add?.closest('.cal-slot');if(!cell)return;
      const row=Number(cell.dataset.slotRow),column=Number(cell.dataset.slotCol),move={ArrowLeft:[row,column-1],ArrowRight:[row,column+1],ArrowUp:[row-1,column],ArrowDown:[row+1,column]}[e.key];
      if(move){
        const [nextRow,nextColumn]=move,target=grid.querySelector(`[data-slot-row="${nextRow}"][data-slot-col="${nextColumn}"] .slot-add`);
        if(target){e.preventDefault();add.tabIndex=-1;target.tabIndex=0;target.focus()}
      }
    };
  }
  const old=$('cal').querySelector('.times')?.scrollTop,oldSide=$('cal').querySelector('.side')?.scrollTop;
  const heading=el('div',{className:'schedule-heading'},el('span',{className:'schedule-icon',innerHTML:svgMarkup('cal'),ariaHidden:'true'}),
    el('div',{className:'schedule-title'},el('h2',{textContent:label}),el('p',{textContent:subtitle})));
  const modes=el('div',{className:'calendar-segment',role:'group',ariaLabel:'Calendar view'});
  for(const [v,name] of [['day','Day'],['week','Week'],['month','Month']]){
    const button=btn(name,()=>{month=0;adder=null;setPrefs({cal:v});render()},{className:v===mode?'on':''});
    button.setAttribute('aria-pressed',String(v===mode));modes.append(button);
  }
  const controls=el('div',{className:'schedule-controls'},btn('‹',()=>{month--;render()},{className:'calendar-arrow',ariaLabel:'Previous '+(mode==='month'?'month':mode==='day'?'day':'week')}),
    btn('Today',()=>{month=0;render()},{className:'calendar-today flat',disabled:month===0}),btn('›',()=>{month++;render()},{className:'calendar-arrow',ariaLabel:'Next '+(mode==='month'?'month':mode==='day'?'day':'week')}),modes);
  const sched=el('div',{className:'sched'},el('div',{className:'schedule-toolbar'},heading,controls),grid);
  $('cal').replaceChildren(el('div',{className:'calwrap'},side,sched));
  if(oldSide!=null)side.scrollTop=oldSide;
  if(mode!=='month')grid.scrollTop=old??Math.max(0,now.getHours()-2)*CAL_HOUR_HEIGHT;
  updateCalendarClock(true);
}
function doneCard(t){
  return card(t);
}

function updateReportTabs(){
  for(const button of document.querySelectorAll('[data-report-tab]')){
    const active=button.dataset.reportTab===reportTab;
    button.classList.toggle('on',active);
    button.setAttribute('aria-selected',String(active));
  }
  for(const [tab,id] of [['overview','reportOverview'],['sessions','reportSessions'],['habits','reportHabits']]){
    $(id).hidden=tab!==reportTab;
  }
}
document.querySelectorAll('[data-report-tab]').forEach(button=>button.addEventListener('click',()=>{
  reportTab=button.dataset.reportTab;
  updateReportTabs();
}));
function render(){
  const focused=document.activeElement,focusKey=focused?.dataset.focusKey,cur=curList(),view=prefs().view||'board';
  const taskStates=new Map(all('task').map(t=>[t.id,!!t.doneOn]));
  if(previousTaskStates)for(const [id,done] of taskStates){
    if(!previousTaskStates.has(id))taskMotion.set(id,'entering');
    else if(!previousTaskStates.get(id)&&done)taskMotion.set(id,'completing');
  }
  previousTaskStates=taskStates;
  updateSidebar();
  document.documentElement.dataset.mode=prefs().mode||'dark';
  const light=prefs().mode==='light';
  $('mode').setAttribute('aria-label',`Switch to ${light?'dark':'light'} mode`);
  $('mode').setAttribute('data-tooltip',`Switch to ${light?'dark':'light'} mode`);
  $('mode').title=`Switch to ${light?'dark':'light'} mode`;
  const open=all('task').filter(t=>!t.doneOn);
  const listEntries=[['all','All lists'],...listOptions()];
  const selectList=id=>{setPrefs({list:id});editor=adder=null;render()};
  const taskCount=id=>open.filter(t=>id==='all'||t.list===id).length;
  $('lists').replaceChildren(...listEntries.map(([id,name])=>{
    const b=btn('',()=>selectList(id),{className:'flat pick'+(id===cur?' on':'')});
    b.append(badge(name,id),name,el('small',{textContent:taskCount(id)}));
    const edit=id==='all'?null:icon('edit','Edit or delete list',()=>listEditor(id));
    if(edit)edit.classList.add('list-edit');
    return el('div',{className:'lrow'},b,...(edit?[edit]:[]))}));
  renderSidebarLists(listEntries,cur,taskCount,selectList);
  const groupedProject=projects().find(project=>project.id===listData(cur).projectId);
  $('heading').textContent=cur==='all'?'All lists':groupedProject?.name||listName(cur);
  const g=$('tagFilter').value,all_=[...new Set(all('task').flatMap(t=>t.tags||[]))];
  $('tagFilter').replaceChildren(el('option',{value:'',textContent:'All tags'}),...all_.map(x=>el('option',{value:x,textContent:x})));$('tagFilter').value=all_.includes(g)?g:'';
  $('tagFilter').hidden=!all_.length;
  $('undo').disabled=!undos.length;$('redo').disabled=!redos.length;
  const viewChanged=lastView!==null&&lastView!==view;lastView=view;
  document.querySelectorAll('#views button').forEach(b=>{b.classList.toggle('on',b.dataset.v===view);b.setAttribute('aria-pressed',String(b.dataset.v===view))});
  $('focusBtn').hidden=view==='board'&&!(prefs().hidden||[]).includes('today');
  for(const [v,i,f] of [['board','board',renderBoard],['matrix','matrix',renderMatrix],['cal','cal',renderCal],['routines','routines',renderRoutines]]){
    const root=$(i);root.hidden=view!==v;
    if(view===v){
      if(viewChanged){root.classList.remove('view-entering');void root.offsetWidth;root.classList.add('view-entering')}
      root.onanimationend=e=>{if(e.target===root&&e.animationName==='viewEnter')root.classList.remove('view-entering')};
      f()
    }else if(i!=='routines')root.replaceChildren()
  }
  if(ready&&!all('task').length&&view==='board')$('board').querySelector('.today')?.append(btn('Add example tasks',()=>act(()=>[['Plan the day','today',10],['Write project proposal','today',45],['Review budget','week',30]].forEach(([a,c,e],i)=>save('t'+uid()+i,{k:'task',list:'main',title:a+' (example)',col:c,est:e,spent:0,order:Date.now()+i,notes:'',subs:[],due:'',rep:'',doneOn:''})))));
  const left=tasks('today').reduce((a,t)=>a+Math.max(0,t.est*60-t.spent),0);
  const filterNote=$('search').value.trim()?`Filtered by "${$('search').value.trim()}"`:'';
  $('plan').textContent=[left?`${dur(left)} of work left today. Finish around ${new Date(Date.now()+left*1000).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}.`:'',filterNote].filter(Boolean).join(' · ');
  const range=Math.max(7,Math.min(90,Number($('reportRange').value)||7));
  const rawDays=[...Array(range)].map((_,i)=>{const d=plus(i-(range-1));return{d,...(items.get('day_'+d)||{secs:0,done:0})}});
  const days=range===90?rawDays.reduce((groups,d,i)=>{const n=Math.floor(i/7);(groups[n]||= {d:d.d,secs:0,done:0}).secs+=d.secs;groups[n].done+=d.done;return groups},[]):rawDays;
  const max=Math.max(1,...days.map(d=>d.secs));
  $('reportHeading').textContent=range===7?'Last 7 days':`Last ${range} days`;
  const totalFocusSeconds=rawDays.reduce((a,d)=>a+d.secs,0),totalCompleted=rawDays.reduce((a,d)=>a+d.done,0);
  $('total').textContent=`${dur(totalFocusSeconds)} focused · ${totalCompleted} tasks completed`;
  $('bars').style.gridTemplateColumns=`repeat(${days.length}, minmax(0,1fr))`;
  $('bars').replaceChildren(...days.map(d=>{const bar=el('i');bar.style.height=d.secs?Math.max(2,d.secs/max*62)+'%':'0%';const date=new Date(d.d+'T12:00');const label=range===7?date.toLocaleDateString([],{weekday:'short'}):date.toLocaleDateString([],{month:'numeric',day:'numeric'});return el('div',{},dur(d.secs),bar,label,el('span',{textContent:d.done+' done'}))}));
  const from=plus(-(range-1)),sessions=all('session').filter(x=>x.date>=from&&x.date<=iso()).sort((x,y)=>y.startedAt-x.startedAt);
  const work=sessions.filter(x=>x.phase==='work'),breaks=sessions.filter(x=>x.phase!=='work');
  const workSeconds=work.reduce((n,x)=>n+x.seconds,0),breakSeconds=breaks.reduce((n,x)=>n+x.seconds,0);
  $('sessionSummary').textContent=`${work.length} focus sessions · ${dur(workSeconds)} focused · ${dur(breakSeconds)} on breaks`;
  const rows=sessions.slice(0,50).map(x=>el('div',{className:'session-row'},
    el('span',{className:'session-phase '+(x.phase==='work'?'focus':'break'),textContent:x.phase==='work'?'Focus':x.phase==='longBreak'?'Long break':'Break'}),
    el('span',{className:'session-task',textContent:x.title}),
    el('time',{textContent:new Date(x.startedAt).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})}),
    el('strong',{textContent:dur(x.seconds)})));
  $('sessionHistory').replaceChildren(...(rows.length?rows:[el('p',{className:'empty-sessions',textContent:'No sessions in this date range yet. Start a focus timer to build your history.'})]));
  const completedHabits=all('task').filter(t=>t.doneOn&&habitOf(t));
  const habitGroups=new Map();
  for(const task of completedHabits){const key=task.title.trim().toLocaleLowerCase(),group=habitGroups.get(key)||{title:task.title,dates:[]};group.dates.push(task.doneOn);habitGroups.set(key,group)}
  const habitRows=[...habitGroups.values()].map(group=>{
    const dates=[...new Set(group.dates)].sort(),recent=dates.filter(d=>d>=from&&d<=iso()).length;
    const dateSet=new Set(dates);let streak=0,cursor=new Date(iso()+'T12:00');
    if(!dateSet.has(iso()))cursor.setDate(cursor.getDate()-1);
    while(dateSet.has(iso(cursor))){streak++;cursor.setDate(cursor.getDate()-1)}
    const rate=Math.round(recent/Math.max(1,range)*100);
    return el('div',{className:'habit-report-row'},
      el('div',{className:'habit-report-name'},el('strong',{textContent:group.title}),el('span',{textContent:recent+' completions · '+streak+' day streak'})),
      el('div',{className:'habit-rate'},el('div',{className:'habit-rate-track'},el('i',{style:{width:Math.min(100,rate)+'%'}})),el('span',{textContent:rate+'%'})));
  }).sort((x,y)=>x.textContent.localeCompare(y.textContent));
  $('habitReportSummary').textContent=habitRows.length?completedHabits.length+' completed habit occurrences recorded':'No completed habits recorded yet.';
  $('reportMetrics').replaceChildren(
    ...[
      ['Focus time',dur(totalFocusSeconds),'Across the selected period'],
      ['Tasks completed',String(totalCompleted),'Daily completion total'],
      ['Focus sessions',String(work.length),dur(workSeconds)+' focused'],
      ['Habit completions',String(completedHabits.filter(t=>t.doneOn>=from&&t.doneOn<=iso()).length),'In the selected period']
    ].map(([label,value,note])=>el('article',{className:'report-metric'},el('span',{textContent:label}),el('strong',{textContent:value}),el('small',{textContent:note})))
  );
  updateReportTabs();
  $('habitReportList').replaceChildren(...(habitRows.length?habitRows:[el('p',{className:'empty-sessions',textContent:'Complete a recurring task to start building habit analytics.'})]));
  renderFocus();taskMotion.clear();
  if((editor?.node.contains(focused)||adder?.node.contains(focused))&&focused.isConnected)focused.focus();
  else if(focusKey)document.querySelector(`[data-focus-key="${focusKey}"]`)?.focus();
}
function renderRoutines(){
  const date=iso(),weekStart=getWeekStart(date),habitTasks=all('task').filter(t=>habitOf(t));
  const todayHabits=habitTasks.filter(t=>!t.doneOn&&(t.due||date)<=date);
  const completed=habitTasks.filter(t=>t.doneOn===date);
  const active=todayHabits.sort((a,b)=>(a.time||'').localeCompare(b.time||'')||a.title.localeCompare(b.title));
  const groups=new Map();
  for(const t of habitTasks){
    const key=(t.list||'main')+'::'+t.title.trim().toLocaleLowerCase(),g=groups.get(key)||{title:t.title,list:t.list||'main',dates:[],tasks:[]};
    if(t.doneOn)g.dates.push(t.doneOn);
    if(!t.doneOn)g.tasks.push(t);
    groups.set(key,g);
  }
  const streakFor=dates=>{const set=new Set(dates);let cursor=new Date(date+'T12:00'),n=0;if(!set.has(date))cursor.setDate(cursor.getDate()-1);while(set.has(iso(cursor))){n++;cursor.setDate(cursor.getDate()-1)}return n};
  const weekly=summarizeRoutineWeek(habitTasks,weekStart,date);
  const total=active.length+completed.length,done=completed.length;
  $('routineDate').textContent=new Date(date+'T12:00').toLocaleDateString([],{weekday:'long',month:'long',day:'numeric'});
  $('routineSummary').textContent=total?done+' of '+total+' due today completed · '+Math.round(done/total*100)+'%':'No routines scheduled for today.';
  $('routineProgressBar').style.width=(total?Math.round(done/total*100):0)+'%';
  $('routineWeekSummary').textContent=weekly.scheduled?weekly.completed+' of '+weekly.scheduled+' scheduled occurrences completed · '+weekly.missed+' missed':'No routine occurrences scheduled this week yet.';
  const weekRows=weekly.groups.map(group=>{
    const streak=streakFor(groups.get(group.key)?.dates||[]);
    const rate=Math.round(group.completed/Math.max(1,group.scheduled)*100);
    return el('article',{className:'routine-week-row'},
      el('div',{className:'routine-week-copy'},el('strong',{textContent:group.title}),el('span',{textContent:group.completed+'/'+group.scheduled+' completed · '+group.missed+' missed'+(streak?' · '+streak+' day streak':'')})),
      el('div',{className:'routine-week-meter'},el('div',{className:'routine-week-track'},el('i',{style:{width:Math.min(100,rate)+'%'}})),el('span',{textContent:rate+'%'})));
  });
  $('routineWeekList').replaceChildren(...(weekRows.length?weekRows:[el('p',{className:'empty-sessions',textContent:'Your weekly routine progress will appear here as recurring tasks come due.'})]));
  const missed=weekly.missedTasks.sort((a,b)=>(a.due||'').localeCompare(b.due||'')).slice(0,20);
  $('routineMissedSummary').textContent=weekly.missed?weekly.missed+' overdue occurrence'+(weekly.missed===1?'':'s')+' from this week':'No missed routines this week.';
  $('routineMissedList').replaceChildren(...(missed.length?missed.map(t=>el('article',{className:'routine-missed-row'},el('div',{},el('strong',{textContent:t.title}),el('span',{textContent:'Due '+new Date(t.due+'T12:00').toLocaleDateString([],{month:'short',day:'numeric'})})),btn('Complete',()=>act(()=>{complete(t.id,true);render()}),{className:'p routine-complete'}))):[el('p',{className:'empty-sessions',textContent:'Nothing missed. Keep your momentum going.'})]));
  const cards=active.map(t=>{
    const h=habitOf(t),group=groups.get((t.list||'main')+'::'+t.title.trim().toLocaleLowerCase()),streak=streakFor(group?.dates||[]);
    const slot=t.time||slotsOn(h,t.due||date)[t.count||0]?.t||'';
    const button=btn('Complete',()=>act(()=>{complete(t.id,true);render()}),{className:'p routine-complete'});
    return el('article',{className:'routine-card'},
      el('div',{className:'routine-card-main'},
        el('div',{className:'routine-time',textContent:slot||'Anytime'}),
        el('div',{className:'routine-copy'},el('strong',{textContent:t.title}),el('span',{textContent:(streak?streak+' day streak · ':'')+(t.due&&t.due<date?'Overdue':'Scheduled today')}))),
      button);
  });
  for(const t of completed){
    const group=groups.get((t.list||'main')+'::'+t.title.trim().toLocaleLowerCase()),streak=streakFor(group?.dates||[]);
    cards.push(el('article',{className:'routine-card routine-done'},el('div',{className:'routine-card-main'},el('div',{className:'routine-time',textContent:t.time||'Done'}),el('div',{className:'routine-copy'},el('strong',{textContent:t.title}),el('span',{textContent:streak+' day streak'}))),el('span',{className:'routine-check',textContent:'Completed'})));
  }
  $('routineList').replaceChildren(...(cards.length?cards:[el('p',{className:'empty-sessions',textContent:'No habits or recurring tasks scheduled today. Create a recurring task to build your routine.'})]));
}
function renderFocus(){
  $('focus').hidden=!focusing;if(!focusing)return;
  const tm=prefs().timer,q=tasks('today'),t=q.find(x=>x.id===tm?.id);
  $('pomo').checked=prefs().pomo;
  $('fname').textContent=t?t.title:'Today is clear';
  const fin=tasks('done').filter(x=>x.doneOn===iso()).length;$('fbar').max=fin+q.length||1;$('fbar').value=fin;$('fcount').textContent=`${fin}/${fin+q.length} done`;
  $('upn').textContent='Up next · '+q.filter(x=>x.id!==t?.id).length;
  $('phase').textContent=t?(tm.phase==='longBreak'?'Long break':tm.phase==='break'?'Break':tm.since?'Focusing on':'Paused'):'';
  const pomodoro=normalizePomodoroSettings(prefs().pomodoro);
  for(const [key,value] of Object.entries(pomodoro)){$('pomo-'+key).value=value;}
  $('play').textContent=tm?.since?'Pause':'Resume';
  for(const i of ['play','doneBtn','skip','clock','est'])$(i).hidden=!t;
  $('subs').replaceChildren(...(t?.subs||[]).map((s,n)=>el('li',{},el('label',{},el('input',{type:'checkbox',checked:s.d,onchange:e=>{put({id:t.id,...items.get(t.id)},{subs:t.subs.map((x,i)=>i===n?{...x,d:e.target.checked}:x)});render()}}),' '+s.t))));
  $('queue').replaceChildren(...q.filter(x=>x.id!==t?.id).map(x=>el('li',{textContent:x.title+(x.est?' · '+x.est+'m':'')})));
  if(t&&q.length===1)$('queue').append(el('li',{className:'none',textContent:'Last one for today. Finish it and you are all clear.'}));
  tick();
}
function next(after){
  const q=tasks('today');if(!q.length){flush(true);return}
  const i=q.findIndex(t=>t.id===after);start(q[(i+1)%q.length].id);
}

$('add').onsubmit=e=>{e.preventDefault();const v=$('title').value.trim();if(!v||!ready)return;$('title').value='';act(()=>quick(v,$('addCol').value))};
$('search').oninput=()=>render();$('tagFilter').onchange=()=>render();
$('undo').onclick=()=>replay(undos,redos,1);$('redo').onclick=()=>replay(redos,undos,2);
$('mode').onclick=()=>{setPrefs({mode:prefs().mode==='light'?'dark':'light'});render()};
document.querySelectorAll('#views button').forEach(b=>b.onclick=()=>{month=0;setPrefs({view:b.dataset.v});editor=adder=null;render()});
let listColor=NONE,listEditing=null,armed=false,projectEditing=null,projectDeleteArmed=false;
function listEditor(id){
  projectEditing=null;document.querySelector('.sidebar-project-editor')?.remove();
  listEditing=id;armed=false;const data=id?listData(id):{};listColor=data.color||NONE;
  $('listName').value=id?listName(id):'';$('listColors').replaceChildren(swatches(LIST_COLORS,listColor,c=>listColor=c));
  $('listProject').replaceChildren(el('option',{value:'',textContent:'Ungrouped'}),...projects().map(project=>el('option',{value:project.id,textContent:project.name})));
  $('listProject').value=data.projectId||'';
  $('listDelete').hidden=!id||id==='main';$('listDelete').textContent='Delete list';$('listForm').hidden=false;render();$('listName').focus();
}
const closeList=()=>{
  const key=listEditing?`list-edit-${listEditing}`:'sidebar-new-list';
  $('listForm').hidden=true;listEditing=null;
  document.querySelector(`[data-focus-key="${key}"]`)?.focus();
};
$('newList').onclick=()=>{if(!$('listForm').hidden&&!listEditing)return closeList();listEditor(null)};
$('listCancel').onclick=closeList;
$('listForm').onsubmit=e=>{
  e.preventDefault();if(!ready)return;
  const name=$('listName').value.trim();if(!name)return;
  const id=listEditing,projectId=$('listProject').value;
  closeList();
  if(id==='main'){
    const main={...listData(id),name,color:listColor};
    if(projectId)main.projectId=projectId;else delete main.projectId;
    actWithPrefs(()=>setPrefs({main}),true);return;
  }
  const key=id||'l'+uid(),next={...(id?listData(id):{}),k:'list',name,color:listColor};
  if(projectId)next.projectId=projectId;else delete next.projectId;
  actWithPrefs(()=>{if(!id)setPrefs({list:key});save(key,next)},true);
};
$('listDelete').onclick=()=>{
  const id=listEditing;if(!id||id==='main')return;
  if(!armed){armed=true;$('listDelete').textContent='Move tasks to My tasks?';return}
  if(all('task').some(t=>t.list===id&&t.id===prefs().timer?.id))flush(true);
  const switchToMain=prefs().list===id;
  listEditing=null;armed=false;$('listForm').hidden=true;editor=adder=null;
  actWithPrefs(()=>{
    all('task').filter(t=>t.list===id).forEach(t=>put(t,{list:'main'}));
    remove(id);
    if(switchToMain)setPrefs({list:'main'});
  },true);
  document.querySelector('[data-focus-key="sidebar-new-list"]')?.focus();
};

function projectEditor(id){
  closeList();
  if(!prefs().sidebarExpanded)setPrefs({sidebarExpanded:true});
  projectEditing={id,color:id?projectData(id).color||NONE:NONE,name:id?projectData(id).name:''};projectDeleteArmed=false;
  render();$('projectName')?.focus();
}
function renderProjectEditor(){
  if(!projectEditing)return null;
  const state=projectEditing,form=el('form',{className:'sidebar-editor sidebar-project-editor'});
  const name=el('input',{id:'projectName',value:state.name,placeholder:'Project name',required:true,maxLength:40,ariaLabel:'Project name'});
  name.oninput=()=>{state.name=name.value};
  const colors=swatches(LIST_COLORS,state.color,color=>{state.color=color});
  const buttons=el('div',{className:'sidebar-editor-actions'});
  const saveButton=btn(state.id?'Save project':'Create project',()=>{}, {className:'p'});saveButton.type='submit';
  const cancel=btn('Cancel',()=>{projectEditing=null;render();document.querySelector('[data-focus-key="sidebar-new-project"]')?.focus()},{className:'flat'});
  buttons.append(saveButton,cancel);
  if(state.id){
    const removeButton=btn(projectDeleteArmed?'Confirm and ungroup lists':'Delete project',()=>{
      if(!projectDeleteArmed){projectDeleteArmed=true;removeButton.textContent='Confirm and ungroup lists';return}
      const id=state.id,collapsed=(prefs().collapsedProjects||[]).filter(x=>x!==id);
      projectEditing=null;
      actWithPrefs(()=>{
        for(const list of all('list'))if(list.projectId===id)setListProject(list.id,'');
        if(listData('main').projectId===id)setListProject('main','');
        remove(id);setPrefs({collapsedProjects:collapsed});
      },true);
      document.querySelector('[data-focus-key="sidebar-new-project"]')?.focus();
    },{className:'late'});
    removeButton.type='button';removeButton.title='Lists and tasks will be kept and moved to ungrouped lists.';
    buttons.append(removeButton);
  }
  form.append(name,colors,buttons);
  form.onsubmit=e=>{
    e.preventDefault();const projectName=name.value.trim();if(!projectName||!ready)return;
    const key=state.id||'p'+uid();projectEditing=null;
    act(()=>save(key,{...(state.id?projectData(key):{}),k:'project',name:projectName,color:state.color}));
    document.querySelector('[data-focus-key="sidebar-new-project"]')?.focus();
  };
  return form;
}
function sidebarListRow(id,name,count,selected,selectList){
  const row=el('div',{className:'sidebar-list-row'+(id==='all'?' virtual-list':'')});
  const select=btn('',()=>selectList(id),{className:'sidebar-list'+(selected?' on':'')});
  select.setAttribute('aria-pressed',String(selected));select.dataset.focusKey=`list-select-${id}`;
  select.append(badge(name,id),el('span',{className:'sidebar-list-name',textContent:name}),el('small',{textContent:count}));
  row.append(select);
  if(id==='all')return row;
  select.draggable=true;
  select.ondragstart=e=>{e.dataTransfer.setData('application/x-deadhead-list',id);e.dataTransfer.setData('text/plain',id);e.dataTransfer.effectAllowed='move';row.classList.add('dragging-list')};
  select.ondragend=()=>row.classList.remove('dragging-list');
  const edit=icon('edit',`Edit ${name}`,()=>listEditor(id));edit.classList.add('sidebar-row-action');edit.dataset.focusKey=`list-edit-${id}`;
  row.append(edit);
  return row;
}
function acceptListDrop(target,projectId){
  target.ondragover=e=>{
    if([...e.dataTransfer.types].includes('application/x-deadhead-list')){e.preventDefault();target.classList.add('drop-target')}
  };
  target.ondragleave=e=>{if(!target.contains(e.relatedTarget))target.classList.remove('drop-target')};
  target.ondrop=e=>{
    const id=e.dataTransfer.getData('application/x-deadhead-list');if(!id)return;
    e.preventDefault();target.classList.remove('drop-target');
    if((listData(id).projectId||'')!==projectId)actWithPrefs(()=>setListProject(id,projectId),id==='main');
  };
}
function renderSidebarLists(listEntries,cur,taskCount,selectList){
  const root=$('sidebarLists'),expanded=!!prefs().sidebarExpanded,form=$('listForm');
  // The editor opens directly under the list being edited (or under the heading for a new list).
  const withEditor=(row,id)=>!form.hidden&&listEditing===id&&id?[row,form]:[row];
  root.replaceChildren();
  if(!expanded){$('listsPanel').append(form);return}
  const availableProjects=projects(),known=new Set(availableProjects.map(p=>p.id));
  const listIds=listEntries.filter(([id])=>id!=='all');
  const ungrouped=listIds.filter(([id])=>!known.has(listData(id).projectId));
  const title=el('span',{className:'sidebar-list-title',textContent:'Lists',tabIndex:-1});
  title.dataset.focusKey='sidebar-lists-title';
  const header=el('div',{className:'sidebar-list-heading'},title,
    icon('plus','New list',()=>listEditor(null)),icon('folder','New project',()=>projectEditor(null)));
  header.querySelectorAll('button').forEach((b,i)=>{b.classList.add('sidebar-heading-action');b.dataset.focusKey=i?'sidebar-new-project':'sidebar-new-list'});
  root.append(header,...(!form.hidden&&!listEditing?[form]:[]),sidebarListRow('all','All lists',taskCount('all'),cur==='all',selectList));
  const projectCount=id=>listIds.filter(([listId])=>listData(listId).projectId===id).reduce((n,[listId])=>n+taskCount(listId),0);
  for(const project of availableProjects){
    const collapsed=(prefs().collapsedProjects||[]).includes(project.id);
    const section=el('section',{className:'sidebar-project'});
    const toggle=btn('',()=>{
      const current=prefs().collapsedProjects||[],next=collapsed?current.filter(id=>id!==project.id):[...current,project.id];
      setPrefs({collapsedProjects:next});render();
    },{className:'sidebar-project-toggle'});
    toggle.setAttribute('aria-expanded',String(!collapsed));toggle.dataset.focusKey=`project-toggle-${project.id}`;
    const iconNode=el('span',{className:'sidebar-project-icon',innerHTML:svgMarkup('folder'),ariaHidden:'true'});
    iconNode.style.setProperty('--project-color',project.color||'var(--go)');
    toggle.append(el('span',{className:'sidebar-project-chevron',textContent:collapsed?'›':'⌄','aria-hidden':'true'}),iconNode,el('span',{className:'sidebar-list-name',textContent:project.name}),el('small',{textContent:projectCount(project.id)}));
    const edit=icon('edit',`Edit project ${project.name}`,()=>projectEditor(project.id));edit.classList.add('sidebar-row-action');edit.dataset.focusKey=`project-edit-${project.id}`;
    const heading=el('div',{className:'sidebar-project-heading'},toggle,edit);
    acceptListDrop(heading,project.id);section.append(heading);
    if(!collapsed){
      const nested=el('div',{className:'sidebar-project-lists'});
      for(const [id,name] of listIds.filter(([listId])=>listData(listId).projectId===project.id))nested.append(...withEditor(sidebarListRow(id,name,taskCount(id),cur===id,selectList),id));
      section.append(nested);
    }
    root.append(section);
  }
  const ungroupedGroup=el('div',{className:'sidebar-unassigned'});
  if(availableProjects.length)ungroupedGroup.append(el('div',{className:'sidebar-unassigned-label',textContent:'Ungrouped'}));
  for(const [id,name] of ungrouped)ungroupedGroup.append(...withEditor(sidebarListRow(id,name,taskCount(id),cur===id,selectList),id));
  acceptListDrop(ungroupedGroup,'');root.append(ungroupedGroup);
  const projectForm=renderProjectEditor();if(projectForm)root.append(projectForm);
  if(!form.isConnected||form.parentNode===$('listsPanel'))root.append(form);
}
$('reportRange').onchange=()=>render();
$('reportBtn').onclick=()=>{$('report').hidden=!$('report').hidden;document.querySelector('main').classList.toggle('report-open',!$('report').hidden);$('reportBtn').setAttribute('aria-pressed',String(!$('report').hidden));if(!$('report').hidden)$('report').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'})};
const audio=()=>{try{ac||=new AudioContext();ac.resume()}catch{}};
document.addEventListener('click',()=>audio(),{once:true});
$('focusBtn').onclick=()=>{if(!ready)return;audio();focusing=true;const q=tasks('today');if(!q.some(t=>t.id===prefs().timer?.id)&&q.length)start(q[0].id);render()};
$('fadd').onsubmit=e=>{e.preventDefault();const v=$('fnew').value.trim();if(!v)return;$('fnew').value='';act(()=>quick(v,'today'));if(!prefs().timer){const q=tasks('today');if(q.length){start(q[0].id);render()}}};
$('exit').onclick=()=>{focusing=false;render()};
$('play').onclick=()=>{audio();const tm=prefs().timer;if(tm.since)flush();else setPrefs({timer:{...tm,since:Date.now()}});render()};
$('doneBtn').onclick=()=>{const id=prefs().timer.id;complete(id,true);const q=tasks('today');if(q.length)start(q[0].id);render()};
$('skip').onclick=()=>{next(prefs().timer.id);render()};
$('pomo').onchange=e=>{const tm=prefs().timer,running=tm?.since;flush();setPrefs({pomo:e.target.checked});const c=prefs().timer;if(c)setPrefs({timer:{...c,phase:'work',used:0,since:running?Date.now():0}});render()};
for(const key of ['work','shortBreak','longBreak','longBreakEvery'])$('pomo-'+key).onchange=e=>{const pomodoro=normalizePomodoroSettings({...prefs().pomodoro,[key]:e.target.value});const tm=prefs().timer,running=tm?.since;flush();setPrefs({pomodoro});const current=prefs().timer;if(current)setPrefs({timer:{...current,used:0,since:running?Date.now():0}});render()};

function boot(){ready=true;render()}
function useLocal(){
  items.clear();for(const [k,v] of readLocal())items.set(k,v);
  $('msg').textContent='';$('msg').hidden=true;boot();updateWriteStatus();
}
function updateAccountUI(){
  $('openLogin').hidden=!!accountUser;
  $('signOut').hidden=!accountUser;
  $('importLocal').hidden=!(accountUser&&pendingLocalImport.size);
  if(!authResolved){$('accountStatus').textContent='Connecting to Firebase…';return}
  if(accountError){$('accountStatus').textContent=accountError;return}
  $('accountStatus').textContent=accountUser
    ?`Signed in as ${accountUser.displayName||accountUser.email||'Google account'}. Your planner syncs to this account.${pendingLocalImport.size?(remoteEmpty?' Browser tasks are available to import.':' Browser tasks can be imported without overwriting cloud items.'):''}`
    :'Not signed in. Tasks are saved in this browser.';
}
function googleSignInError(error){
  switch(error?.code){
    case 'auth/unauthorized-domain':return 'Firebase does not authorize this website yet. In Firebase Console, open Authentication → Settings → Authorized domains and add deadhead-manager.vercel.app.';
    case 'auth/operation-not-allowed':return 'Google sign-in is disabled for this Firebase project. Enable Google under Authentication → Sign-in method.';
    case 'auth/popup-blocked':return 'The sign-in popup was blocked. Allow popups for this site, then try again.';
    case 'auth/popup-closed-by-user':return 'The Google sign-in window was closed before sign-in finished. Try again when ready.';
    case 'auth/network-request-failed':return 'Firebase could not reach Google. Check your connection and try again.';
    default:return `Google sign-in failed (${error?.code||'unknown error'}). ${error?.message||'Check the Firebase Authentication settings and try again.'}`;
  }
}
function queueFor(userCollection){
  return createWriteQueue(async(id,value)=>{
    const ref=doc(userCollection,id);
    if(value===null)await deleteDoc(ref);else await setDoc(ref,value);
  },updateWriteStatus);
}
window.claude?.hot?.snapshot(()=>({title:$('title').value}));
window.claude?.hot?.ready?.(d=>{if(d?.title)$('title').value=d.title});
render();setInterval(()=>{tick();remindCheck();updateCalendarClock()},500);
$('openLogin').onclick=()=>{
  closeDrawer();offlineMode=false;$('app').hidden=true;$('loginPage').hidden=false;$('loginError').hidden=true;
};
$('continueOffline').onclick=()=>{
  offlineMode=true;$('loginPage').hidden=true;$('app').hidden=false;useLocal();updateAccountUI();
};
$('signInGoogle').onclick=async()=>{
  accountError='';$('loginError').hidden=true;updateAccountUI();
  try{await signInWithPopup(auth,googleProvider)}
  catch(error){accountError=googleSignInError(error);$('loginError').textContent=accountError;$('loginError').hidden=false;updateAccountUI()}
};
$('signOut').onclick=async()=>{
  accountError='';
  try{await signOut(auth)}catch{accountError='Could not sign out. Please try again.';updateAccountUI()}
};
$('importLocal').onclick=async()=>{
  const user=accountUser,userCollection=col,entries=[...pendingLocalImport];
  if(!user||!userCollection||!entries.length)return;
  if(!confirm(`Import ${entries.length} browser items into ${user.email||'this account'}? Items already in the cloud account will be kept.`))return;
  try{
    let imported=0,skipped=0;
    for(const [id,value] of entries){
      if(accountUser?.uid!==user.uid)return;
      const added=await runTransaction(db,async transaction=>{
        const ref=doc(userCollection,id),existing=await transaction.get(ref);
        if(existing.exists())return false;
        transaction.set(ref,value);return true;
      });
      if(added)imported++;else skipped++;
    }
    pendingLocalImport.clear();accountError='';updateAccountUI();
    $('msg').textContent=`Imported ${imported} browser item${imported===1?'':'s'}; kept ${skipped} existing cloud item${skipped===1?'':'s'}. Your original browser copy is still preserved.`;
    $('msg').hidden=false;
  }catch{accountError='Import failed. Your browser copy is still available; check Firestore rules and try again.';updateAccountUI()}
};
let stopSnapshot=null;
onAuthStateChanged(auth,user=>{
  stopSnapshot?.();stopSnapshot=null;
  accountUser=user;authResolved=true;accountError='';remoteEmpty=false;ready=false;
  items.clear();editor=adder=null;pendingLocalImport=readLocal();
  col=null;cloudWrites=null;updateAccountUI();updateWriteStatus();render();
  if(!user){
    $('app').hidden=!offlineMode;$('loginPage').hidden=offlineMode;
    if(offlineMode)useLocal();else $('msg').textContent='Sign in or continue without an account.';
    updateAccountUI();return;
  }
  offlineMode=false;$('app').hidden=false;$('loginPage').hidden=true;
  col=collection(db,'data','users',user.uid);cloudWrites=queueFor(col);
  stopSnapshot=onSnapshot(col,snapshot=>{
    if(accountUser?.uid!==user.uid)return;
    remoteEmpty=snapshot.empty;items.clear();
    snapshot.forEach(item=>items.set(item.id,structuredClone(item.data())));
    $('msg').textContent='';$('msg').hidden=true;
    ready=true;updateAccountUI();updateWriteStatus();render();
  },error=>{
    if(accountUser?.uid!==user.uid)return;
    ready=false;accountError='Could not load planner data. Check your internet connection and Firestore security rules.';
    $('msg').textContent='Your account data did not load. No local data was shown.';$('msg').hidden=false;
    updateAccountUI();updateWriteStatus();render();
  });
});
