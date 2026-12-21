const vm=require('node:vm'),fs=require('node:fs'),log=console.log;
const data={bk72_apiUrl:'fixture',bk72_key:'dummy',bk72_role:'coach'},noop=()=>{},none=()=>null,items=[];
const sync={};
const app={classList:{toggle:noop,remove:noop,add:noop},querySelector:none,querySelectorAll:()=>[],set innerHTML(s){this.html=s;items.length=0;for(const match of s.matchAll(/class="card" data-n="([^"]+)"/g))items.push({name:match[1],getAttribute:()=>match[1]})}};
const A={setInterval:noop,clearTimeout:noop,setTimeout:noop,navigator:{onLine:false},window:{addEventListener:noop},document:{addEventListener:noop,getElementById:id=>id==='app'?app:id==='sync-state'?sync:null,querySelector:none,querySelectorAll:k=>k==='.card[data-n]'?items:[],createElement:()=>({setAttribute:noop}),body:{appendChild:noop}},localStorage:{getItem:k=>data[k],setItem:(k,v)=>data[k]=v,removeItem:k=>delete data[k]},location:{hash:''},alert:msg=>log('alert',msg)};
vm.createContext(A);vm.runInContext(fs.readFileSync(__dirname+'/app.js','utf8').split("try{readList('bk72_failed');")[0],A);
const d='2026-12-21',names=['Центр','Юг'],branch=i=>({dates:[18,20,21,23].map(n=>({iso:'2026-12-'+n})),kids:Array.from({length:i?4:20},(_,j)=>({id:'b'+i+'k'+j,name:(i?'Южный ':'Миша ')+j,group:j<10?'Младшие':'Старшие',missed:j===9?4:0,visits:j%2,attendance:{}}))});
A.adopt({scope:'demo/2026/11',configured:true,role:'coach',today:d,month:{year:2026,monthIdx:11},monthLabel:'Декабрь 2026',config:{branches:names},branches:{Центр:branch(0),Юг:branch(1)}});
function act(expr,value){const found=[...app.html.matchAll(/(?:onclick|oninput|onchange)="([^"]+)"/g)].find(m=>m[1]===expr);if(!found)throw Error('missing '+expr);A.input={value};vm.runInContext('(function(){'+expr+'}).call(input)',A)}
const assert=require('node:assert/strict');
A.COACH=false;
A.S.role='owner';
A.S.config.singlePrice=650;A.S.config.abonPrice=550;
const center=A.S.branches['Центр'].kids, south=A.S.branches['Юг'].kids;
south[1].price=550;south[1].remainder=-550;south[1].visits=1;south[1].attendance[d]=true;
south[1].id=center[1].id; // duplicate ids must not cross branch boundaries
south[2].pendingNew=true;south[2].remainder=-300;
A.bi=0;A.hb=-1;A.payBranch=0;A.gf='Старшие';
A.payLog=[{date:'01.12.2026',amount:650,branch:'Центр',name:'Test 1'},
 {date:'02.12.2026',amount:4400,branch:'Юг',name:'Test 2'},
 {date:'01.12.2026',kind:'adjustment',amount:12000,branch:'Юг',name:'Test 3'}];
function fromHome(filter,action){
 A.go('home');act('setHB('+filter+')');act(action);
}
const debt="paySeg='debt';go('pay')",income="paySeg='log';go('pay')";
(async()=>{
 fromHome(-1,debt);
 assert.equal(A.homeStats(-1).debtN,1);assert.equal(A.payBranch,-1);
 assert.match(app.html,/Южный 1/);assert(!app.html.includes('Долгов нет'));assert.match(app.html,/550 ₽/);
 act('setPayBranch(0)');assert.match(app.html,/Долгов нет/);
 act('setPayBranch(1)');assert.match(app.html,/Южный 1/);
 fromHome(1,income);assert.equal(A.monthPay(A.payBranch).total,4400);
 fromHome(-1,income);assert.equal(A.monthPay(A.payBranch).total,5050);
 act("setPS('abon')");assert.match(app.html,/Южный 1/);assert.match(app.html,/Миша 1/);
 fromHome(-1,"kf='act';go('kids')");
 assert.match(app.html,/Южный 1/);assert.equal(A.kidsBranch,-1);
 act("setKF('debt')");assert.match(app.html,/Южный 1/);
 act('setKidsBranch(0)');assert(!app.html.includes('Южный 1'));
 center[0].remainder=-1000;
 fromHome(-1,debt);
 assert.equal(A.homeStats(-1).debt,-1550);
 assert.equal((app.html.match(/class="debt-row"/g)||[]).length,2);
 assert(app.html.indexOf('Миша 0')<app.html.indexOf('Южный 1'));
 const row=app.html.match(/data-branch="Юг" data-id="b0k1" onclick="openScoped\(this,true\)"/);
 assert(row);
 let panel,recorded;
 A.sheet=(html,key)=>{panel=html;A.sheetKey=key};A.setP=noop;
 A.openScoped({getAttribute:key=>key==='data-branch'?'Юг':'b0k1'},true);
 assert.match(panel,/Южный 1 · Юг/);assert.equal(A.bname(),'Юг');
 const inputs={pc:{value:'2'},forecast:{},pg:{},app};
 A.$=id=>inputs[id]||null;
 A.psum();assert.match(inputs.forecast.innerHTML,/Подставить сумму долга/);
 assert.match(inputs.forecast.innerHTML,/останется 550 ₽/);
 A.fillDebt(1);assert.match(inputs.forecast.innerHTML,/остаток 0 ₽/);
 assert.equal(inputs.pg.disabled,false);
 inputs.pc.value='1.5';A.psum();assert.equal(inputs.pg.disabled,true);
 A.fillDebt(1);
 A.send=async(op,params)=>{recorded=[op,...params];return {balance:550,price:550,remainder:0,visits:1}};
 await A.doPay('b0k1');
 assert.deepEqual(recorded,['addPayment','Юг','b0k1','abon',1]);
 assert.equal(center[1].balance,0);assert.equal(south[1].balance,550);
 assert.equal(A.bname(),'Центр');assert.equal(A.homeStats(-1).debt,-1000);
 assert(!app.html.includes('Южный 1'));
 A.S.branches['Центр']={error:'Нет данных'};
 fromHome(-1,debt);assert.match(app.html,/Неполные данные/);assert(!app.html.includes('Долгов нет'));
 A.S.branches['Центр']=branch(0);A.normalize(A.S);
 for (const view of ['home','main','kids','pay','more','tasks','sched']){A.go(view);assert(app.html.length>0);for(const m of app.html.matchAll(/onclick="([^"]+)"/g))new Function(m[1].replaceAll('&quot;','"'));}
 console.log('PASS: all/one, debt, partial load, payments, students, owner screens, posting to correct branch');
})().catch(e=>{console.error(e);process.exitCode=1});
