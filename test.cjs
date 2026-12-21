const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=f=>fs.readFileSync(__dirname+'/'+f,'utf8');
const cfg={key:'owner',coachKey:'coach',single:650,abon:550,month:{year:2026,monthIdx:11}};
const rows=[], props=new Map(),noop=()=>{};
let locked=false, balance=0, count=0, fail=false;
const journal={
 appendRow:r=>rows.push(r),getLastRow:()=>rows.length,
 getRange:(i,j,h,w)=>({
  getValues:()=>[rows[i-1].slice(j-1,j-1+w)],
  setValue:v=>rows[i-1][j-1]=v,
  createTextFinder:id=>({matchCase(){return this},matchEntireCell(){return this},findNext(){
    const n=rows.findIndex(r=>r[0]===id);return n<0?null:{getRow:()=>n+1}
  }})
 })
};
const ss={getId:()=> 'table',getSheetByName:()=>rows.length?journal:null,insertSheet:()=>journal};
const g={ContentService:{MimeType:{JSON:1},createTextOutput:s=>({setMimeType:()=>JSON.parse(s)})},
 LockService:{getScriptLock:()=>({waitLock(){assert(!locked);locked=true},releaseLock(){locked=false}})},
 SpreadsheetApp:{getActive:()=>ss,flush:noop},PropertiesService:{getScriptProperties:()=>({getProperty:k=>props.get(k),setProperty:(k,v)=>props.set(k,v),getProperties:()=>({})})}};
vm.runInNewContext(src('Code.gs'),g);
Object.assign(g,{config_:()=>cfg,monthTransition_:()=>null,requestFingerprint_:(a,p)=>JSON.stringify([a,p]),
 branchSheet_:()=>({getRange:()=>({getValues:()=>[[balance]]})}),layout_:()=>({col:{balance:1},lastCol:1}),
 rowById_:()=>1,setCells_:(sh,l,r,x)=>{assert(locked);balance=x.balance},recalc_:noop,
 appendPaymentLog_:()=>{if(fail)throw Error('interrupted'); count++},kidResult_:()=>({balance,price:550,visits:0,remainder:balance})});
function post(over={}){
 const body={action:'addPayment',params:['A','K','abon',8],key:'owner',requestId:'test-0001',scope:'table/2026/11',singlePrice:650,abonPrice:550,...over};
 const out=g.doPost({postData:{contents:JSON.stringify(body)}});assert(!locked);return out;
}
async function test(){
 for(const p of [{key:'coach'},{key:'wrong'},{scope:null},{scope:'other/2026/11'},{scope:'table/2027/0'},{abonPrice:600},{requestId:''}])assert(!post(p).ok);
 cfg.key='';assert(!post().ok);cfg.key='owner';assert.equal(balance,0);
 assert.equal(post().result.balance,4400);assert(post().result.duplicate);
 assert(!post({params:['A','K','abon',9]}).ok);assert.equal(count,1);
 fail=true;assert(!post({requestId:'test-0002'}).ok);fail=false;
 assert(!post({requestId:'test-0002'}).ok);assert.equal(balance,8800);assert.equal(rows[2][2],'pending');
 ss.getName=()=> 'demo';
 assert.equal(post({action:'getAppData',params:[true,'',true]}).result.scope,'table/2026/11');
 assert.equal(post({action:'getAppData',params:[true,'',true],key:'coach'}).result.role,'coach');
 assert.equal(post({action:'getAppData',key:'invalid'}).needKey,true);
 assert.equal(post({action:'addPayment',params:['A','K','abon',1.5],requestId:'fractional'}).ok,false);
 const data=new Map(),kid={balance:0},messages=[];
 const a={document:{addEventListener:noop},window:{addEventListener:noop},location:{hash:''},navigator:{onLine:true},
  setTimeout:noop,clearTimeout:noop,setInterval:noop,localStorage:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}};
 vm.runInNewContext(src('app.js').split("try{readList('bk72_failed');")[0],a);
 Object.assign(a,{API:'mock',KEY:'owner',S:{scope:'table/2026/11',config:{singlePrice:650,abonPrice:550}},
  $:()=>({value:'8'}),bname:()=> 'A',kid:()=>kid,toast:m=>messages.push(m),load:noop,loadPayLog:noop,
  render:noop,refreshSheet:noop,closeSheet:noop,branchScreen:()=>false});
 let requests=0;
 a.fetch=async(u,o)=>{requests++;return {ok:true,status:200,text:async()=>JSON.stringify(post(JSON.parse(o.body)))}};
 data.set('bk72_apiUrl','mock');data.set('bk72_key','coach');a.KEY='coach';await a.doPay('K');assert.equal(kid.balance,0);assert.equal(a.failedGet().length,1);
 data.delete('bk72_failed');data.set('bk72_key','owner');a.KEY='owner';a.navigator.onLine=false;
 await a.doPay('K');assert.equal(kid.balance,0);assert.equal(a.queueCount(),1);
 await a.doPay('K');assert.equal(a.queueCount(),1);
 a.navigator.onLine=true;await a.flush();assert.equal(count,2);assert.equal(a.queueCount(),0);
 await a.doPay('K');assert.equal(kid.balance,balance);assert.equal(count,3);
 a.navigator.onLine=false;await a.doPay('K');cfg.month.monthIdx=0;a.navigator.onLine=true;
 await a.flush();assert.equal(count,3);assert.equal(a.failedGet().length,1);
 const before=requests;a.queueSet([{action:'addPayment',params:[],t:1}]);await a.flush();
 assert.equal(requests,before);assert.equal(a.failedGet().length,2);
 a.navigator.onLine=false;await a.send('setAttendance',['A','K','2026-12-21',true]);
 await a.send('setAttendance',['A','K','2026-12-21',false]);assert.equal(a.queueCount(),1);assert.equal(a.queueGet()[0].params[3],false);
 a.localStorage.setItem=()=>{throw Error('quota')};
 await assert.rejects(a.send('addPayment',['A','K','abon',8]),/Нет места/);
 assert.equal(a.queueCount(),1);assert.equal(a.pending,0);
 console.log('PASS: access, scope, prices, locks, replay, interruption, payment rejection, offline, legacy, attendance, quota');
}
test().catch(e=>{console.error(e);process.exitCode=1});
