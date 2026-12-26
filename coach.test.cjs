const vm=require('node:vm'),fs=require('node:fs'),log=console.log;
const data={bk72_apiUrl:'fixture',bk72_key:'dummy',bk72_role:'coach'},noop=()=>{},none=()=>null,items=[];
const sync={};
const app={classList:{toggle:noop,remove:noop,add:noop},querySelector:none,querySelectorAll:()=>[],set innerHTML(s){this.html=s;items.length=0;for(const match of s.matchAll(/class="card" data-n="([^"]+)"/g))items.push({name:match[1],getAttribute:()=>match[1]})}};
const A={setInterval:noop,clearTimeout:noop,setTimeout:noop,navigator:{onLine:false},window:{addEventListener:noop},document:{addEventListener:noop,getElementById:id=>id==='app'?app:id==='sync-state'?sync:null,querySelector:none,querySelectorAll:k=>k==='.card[data-n]'?items:[],createElement:()=>({setAttribute:noop}),body:{appendChild:noop}},localStorage:{getItem:k=>data[k],setItem:(k,v)=>data[k]=v,removeItem:k=>delete data[k]},location:{hash:''},alert:msg=>log('alert',msg)};
vm.createContext(A);vm.runInContext(fs.readFileSync(__dirname+'/app.js','utf8').split("try{readList('bk72_failed');")[0],A);
const d='2026-12-21',names=['Центр','Юг'],branch=i=>({dates:[18,20,21,23].map(n=>({iso:'2026-12-'+n})),kids:Array.from({length:i?4:20},(_,j)=>({id:'b'+i+'k'+j,name:(i?'Южный ':'Миша ')+j,group:j<10?'Младшие':'Старшие',missed:j===9?4:0,visits:j%2,attendance:{}}))});
A.adopt({scope:'demo/2026/11',configured:true,role:'coach',today:d,month:{year:2026,monthIdx:11},monthLabel:'Декабрь 2026',config:{branches:names},branches:{Центр:branch(0),Юг:branch(1)}});
function act(expr,value){const found=[...app.html.matchAll(/(?:onclick|oninput|onchange)="([^"]+)"/g)].find(m=>m[1]===expr);if(!found)throw Error('missing '+expr);A.input={value};vm.runInContext('(function(){'+expr+'}).call(input)',A)}
const wait=ms=>new Promise(r=>setTimeout(r,ms)),mark=(j,date=d,i=0)=>act("toggle('b"+i+"k"+j+"','"+date+"')");
const assert=require('node:assert/strict');
(async()=>{
 A.route();assert.match(app.html,/rhythm-art/);act('startGo()');act('setGF(this.value)','Младшие');
 for(let j=0;j<8;j++)mark(j);
 await A.sendChain;
 assert.match(sync.textContent,/8 на устройстве/);A.undoLastMark();await A.sendChain;
 mark(9);await A.sendChain;
 assert.match(app.html,/Отмечено <b>8<\/b> из 10/);
 assert.match(app.html,/Младшие<\/span><span>8 \/ 10/);
 act("setAttendanceMode('out')");assert.equal(items.length,2);
 act("setAttendanceMode('in')");assert.equal(items.length,8);
 act("setAttendanceMode('all')");assert.equal(items.length,10);
 act("q=this.value;filter()","миша 9");assert.equal(items.filter(x=>!x.hidden).length,1);
 act("setBranch(1)");assert.equal(A.q,'');assert.equal(items.length,4);
 assert(!app.html.includes("pickDate('2026-12-18')"));
 assert(!app.html.includes("pickDate('2026-12-23')"));
 act("pickDate('2026-12-20')");assert.equal(A.session.iso,'2026-12-20');
 assert.equal(A.session.branch,'Юг');
 assert.equal(A.queueCount(),9);
 let sent=[];A.navigator.onLine=true;
 A.fetch=async(_,o)=>{let b=JSON.parse(o.body);if(b.action==='setAttendance')sent.push(b.params);
 return {ok:true,status:200,text:async()=>JSON.stringify({ok:true,result:b.action==='getAppData'?{...A.S,sig:'updated'}:{visits:1}})}};
 await A.flush();
 assert.equal(sent.length,9);assert.equal(sent.find(p=>p[1]==='b0k7')[3],false);
 assert.equal(sync.textContent,'Все отметки сохранены');assert.equal(A.queueCount(),0);assert.equal(A.bname(),'Юг');assert.equal(A.curIso(),'2026-12-20');
 let finish;
 const authoritative=JSON.parse(JSON.stringify(A.S));
 A.fetch=(_,o)=>JSON.parse(o.body).action==='setAttendance'
   ?new Promise(resolve=>finish=()=>resolve({ok:true,status:200,text:async()=>JSON.stringify({ok:false,error:'test'})}))
   :Promise.resolve({ok:true,status:200,text:async()=>JSON.stringify({ok:true,result:authoritative})});
 mark(0,'2026-12-20',1);assert.match(sync.textContent,/на устройстве/);
 assert.equal(A.queueCount(),1);await wait(1);
 const flushing=A.flush();await wait(1);act('setBranch(0)');finish();await flushing;
 assert(!A.S.branches['Юг'].kids[0].attendance['2026-12-20']);assert.equal(A.failedGet().length,1);assert.equal(sync.className,'sync-state error');
 // Switching off coach mode should retain the owner navigation and attendance view.
 A.COACH=false;A.render();assert.match(app.html,/Основная навигация/);
 assert.equal(A.bname(),'Центр');assert.equal(A.curIso(),d);
 A.COACH=true;A.render();assert(!app.html.includes('Основная навигация'));
 console.log('PASS: group counts, returning student, undo, filters, search, dates, offline, session refresh, cross-branch rejection');
})().catch(e=>{console.error(e);process.exitCode=1});

