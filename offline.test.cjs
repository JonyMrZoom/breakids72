const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync(__dirname+'/app.js','utf8'), boundary=src.indexOf("try{readList('bk72_failed');");
const d='2026-12-26', prev='2026-12-25', branch='A', scope='fixture/2026/11';
const base={configured:true,today:prev,scope,month:{year:2026,monthIdx:11},monthLabel:'Декабрь',config:{branches:[branch],singlePrice:650,abonPrice:550},branches:{A:{dates:[prev,d,'2026-12-28'].map(iso=>({iso})),kids:Array.from({length:6},(_,i)=>({id:'kid'+i,name:'Test '+i,group:'G',visits:0,balance:4400,price:550,remainder:4400,attendance:{}}))}}};
const copy=x=>JSON.parse(JSON.stringify(x));
const now=new Date(2026,11,26,12).getTime(), old=now-86400000;
let clock=now;
class FakeDate extends Date{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock;}}
const data=new Map([['bk72_apiUrl','mock'],['bk72_key','owner'],['bk72_data',JSON.stringify({t:old,d:base})],['bk72_session',JSON.stringify({day:prev,branch,iso:prev})],['bk72_queue',JSON.stringify([{action:'setAttendance',params:[branch,'kid0',d,true],requestId:'old-request-id',context:{endpoint:'mock',scope},t:old}])]]);
const noop=()=>{},none=()=>null,sync={};
function boot(online=false){
 const a={Date:FakeDate,document:{visibilityState:'visible',addEventListener:noop,getElementById:id=>id==='sync-state'?sync:null,querySelector:none,querySelectorAll:()=>[],body:{appendChild:noop},createElement:()=>({setAttribute:noop})},window:{addEventListener:noop},navigator:{onLine:online},location:{hash:''},setTimeout:noop,clearTimeout:noop,setInterval:noop,localStorage:{getItem:k=>data.get(k)||null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)},alert:noop};
 vm.createContext(a);vm.runInContext(src.slice(0,boundary),a);
 Object.assign(a,{render:noop,refreshSheet:noop,toast:noop,offerUndo:noop,clearUndo:noop,closeSheet:noop});
 vm.runInContext(src.slice(boundary),a);
 return a;
}
const success=result=>({ok:true,status:200,text:async()=>JSON.stringify({ok:true,result})});
(async()=>{
 let a=boot();assert.equal(a.today(),d);assert.equal(a.screen,'start');assert.equal(a.pick.iso,d);
 a.startGo();assert(a.kid('kid0').attendance[d]);assert.equal(a.kid('kid0').visits,1);
 for(let i=1;i<=4;i++)a.toggle('kid'+i,d);
 assert.equal(JSON.parse(data.get('bk72_queue')).length,5,'writes must be durable synchronously');
 await Promise.resolve();
 assert.equal(a.B().kids.filter(k=>k.attendance[d]).length,5);
 // Simulate process death before debounced cache save. New instance reads the same legacy cache and queue.
 a=boot();assert.equal(a.screen,'main');assert.equal(a.curIso(),d);
 assert.equal(a.B().kids.filter(k=>k.attendance[d]).length,5);
 assert.equal(a.queueCount(),5);
 // The server received the first mark, but its response was lost. Retry must use the same request ID.
 const seen=new Map(),attempts=[],server=copy(base);server.today=d;let lost=true;
 a.navigator.onLine=true;
 a.fetch=async(_,o)=>{
  const q=JSON.parse(o.body);
  if(q.action==='getAppData')return success({...copy(server),sig:'server-'+seen.size});
  assert.equal(q.scope,scope);attempts.push(q.requestId);
  if(!seen.has(q.requestId)){seen.set(q.requestId,q.params);const k=server.branches.A.kids.find(k=>k.id===q.params[1]);if(q.params[3])k.attendance[q.params[2]]=true;else delete k.attendance[q.params[2]];k.visits=Object.keys(k.attendance).length;k.remainder=k.balance-k.visits*k.price;}
  if(lost){lost=false;throw Error('Failed to fetch');}
  return success({duplicate:true});
 };
 await a.flush();assert.equal(a.queueCount(),5);assert.equal(a.queueGet()[0].requestId,'old-request-id');assert(a.queueGet()[0].attempted);
 assert.equal(seen.size,1);assert(a.netDown);
 // Closing during the retry must preserve its ID and all marks.
 assert.equal(JSON.parse(data.get('bk72_queue'))[0].requestId,'old-request-id');
 await a.recover();assert.equal(a.queueCount(),0);assert.equal(attempts.filter(x=>x==='old-request-id').length,2);assert.equal(seen.size,5);
 assert.equal(a.B().kids.filter(k=>k.attendance[d]).length,5);
 assert.equal(JSON.parse(data.get('bk72_data')).d.branches.A.kids.filter(k=>k.attendance[d]).length,5);
 // Access errors may be temporary; do not move pending marks to a failed journal or drop them.
 await a.toggle('kid5',d);
 a.fetch=async()=>({ok:false,status:403});
 await a.flush();assert(a.needKey);assert.equal(a.queueCount(),1);assert.equal(a.failedGet().length,0);
 const reqId=a.queueGet()[0].requestId;
 a.fetch=async()=>success({...copy(server),sig:'auth-restored'});
 await a.load(false,true);assert(!a.needKey);assert.equal(a.queueGet()[0].requestId,reqId);
 // Simulate manual verification by the server, leaving remaining tests with a clean queue.
 server.branches.A.kids[5].attendance[d]=true;
 server.branches.A.kids[5].visits=1;
 await a.flush();assert.equal(a.queueCount(),0);
 delete server.branches.A.kids[5].attendance[d];server.branches.A.kids[5].visits=0;await a.load(false,true);
 // Temporary per-branch error must not discard the usable roster.
 a.fetch=async()=>success({...copy(server),branches:{A:{error:'temporary',kids:[],dates:[]}}});
 await a.load(false,true);assert.equal(a.B().kids.length,6);assert(a.B().stale);
 // If persistent storage is full, the optimistic mark rolls back, and previous records remain.
 a.navigator.onLine=false;const set=a.localStorage.setItem;a.localStorage.setItem=(k,v)=>{if(k==='bk72_queue')throw Error('quota');set(k,v);};
 await a.toggle('kid5',d);assert(!a.kid('kid5').attendance[d]);assert.equal(a.queueCount(),0);assert.match(a.syncProblem,/Ошибка отметки/);
 // The cache day cannot freeze after another midnight.
 a.localStorage.setItem=set;clock=now+86400000;assert.equal(a.today(),'2026-12-27');a.checkTrainingDay();assert.equal(a.session.day,'2026-12-27');
 // Worker installs one consistent shell and serves a cache hit without any request.
 const worker=fs.readFileSync(__dirname+'/sw.js','utf8'),events={},fetches=[],cache={addAll:async()=>{},match:async()=>({cached:true})};
 const w={self:{location:{origin:'https://fixture.test',href:'https://fixture.test/sw.js'},addEventListener:(k,f)=>events[k]=f,skipWaiting:async()=>{},clients:{claim:async()=>{},matchAll:async()=>[]}},Request,URL,caches:{open:async()=>cache,keys:async()=>[],delete:async()=>{}},fetch:async r=>{fetches.push(r);return{}},setTimeout,clearTimeout};
 vm.runInNewContext(worker,w);
 let done;events.install({waitUntil:p=>done=p});await done;
 events.fetch({request:{method:'GET',url:'https://fixture.test/app.js'},respondWith:p=>done=p});
 assert((await done).cached);assert.equal(fetches.length,0);
 let handled=false;events.fetch({request:{method:'POST',url:'https://fixture.test/mock'},respondWith:()=>handled=true});assert(!handled);
 console.log('PASS: offline date rollover, legacy journal replay, durable rapid taps, process restart, lost reply, same-ID retry, roster fallback, quota rollback, cache-only shell');
})().catch(e=>{console.error(e);process.exitCode=1;});
