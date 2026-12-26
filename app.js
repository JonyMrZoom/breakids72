// ======== сервер ========
var API = null;
var KEY = '';
try { API = localStorage.getItem('bk72_apiUrl'); KEY = localStorage.getItem('bk72_key') || ''; } catch (e) {}
// Режим тренера: только проведение занятия и отметки. Включается ссылкой вида …/#coach=<код>,
// которую руководитель берёт в Настройках. Ограничения проверяет и сервер (по ключу тренера).
var COACH = false;
try { COACH = localStorage.getItem('bk72_role') === 'coach'; } catch (e) {}
(function(){
  var m = String(location.hash||'').match(/coach=([A-Za-z0-9_\-]+)/);
  if (!m) return;
  var o = null;
  try { var b = m[1].replace(/-/g,'+').replace(/_/g,'/'); while (b.length%4) b+='='; o = JSON.parse(atob(b)); } catch (e) {}
  if (!o || !/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(o.u||'') || !o.k) return;
  if (COACH && API===o.u && KEY===o.k) return;                               // уже настроено этой же ссылкой
  if (API && !COACH && KEY && KEY!==o.k &&
      !confirm('Это ссылка для тренера. Переключить это устройство в режим тренера?\n\nПолный доступ на этом устройстве отключится — вернуть его можно, введя адрес и ключ в настройках.')) return;
  if (!(COACH && API===o.u) && hasUnresolved()){ alert('Сначала сверьте неотправленные записи в настройках.'); return; }
  API = o.u; KEY = o.k; COACH = true;
  try {
    localStorage.setItem('bk72_apiUrl', API); localStorage.setItem('bk72_key', KEY); localStorage.setItem('bk72_role', 'coach');
    ['bk72_data','bk72_session','bk72_paylog'].forEach(function(k){ localStorage.removeItem(k); });   // чужие данные не показываем
  } catch (e) {}
})();
function coachMin(){ return addDays(today(), -1); }                 // тренер отмечает сегодня и вчера (как и сервер)
var QUEUEABLE = { setAttendance:1, addPayment:1, updateChild:1, addLead:1, addChild:1, moveChild:1, deleteLead:1, convertLead:1 };   // что можно отложить до интернета
var netDown = false;        // последний запрос не дошёл: считаем, что связи нет, и больше не ждём таймаутов
var retryDelay = 8000;      // пауза между попытками восстановить связь (растёт до минуты)
var epoch = 0;              // растёт при любом локальном изменении: устаревший ответ сервера не затрёт экран

function mkErr(msg, flag){ var e = new Error(msg); if (flag) e[flag] = true; return e; }
/** Ошибка «связи нет / сервер временно не отвечает» — такое можно повторить позже, данные не теряем. */
function netErr(e){
  if (e && (e.net || e.transient)) return true;
  if (e && e.http) return false;
  var m = String(e && e.message || e);
  return !navigator.onLine || /Failed to fetch|NetworkError|aborted|The operation|Load failed|timed out/i.test(m);
}
function isOnline(){ return navigator.onLine && !netDown; }
function setDown(v){
  if (netDown === v) return;
  netDown = v;
  // Do not replace attendance buttons under the user's finger on a network event.
  updateSync();
  if (screen!=='main' && screen!=='start' && (branchScreen(screen)||screen==='more') && !loading) render();
}
function contextNow(){
  return {scope:S && S.scope, endpoint:API, singlePrice:S && S.config && S.config.singlePrice, abonPrice:S && S.config && S.config.abonPrice};
}
function hasUnresolved(){
  try{
    return !!(flushing || pending || (sending && sending.length) ||
      ['bk72_queue','bk72_sending','bk72_failed'].some(function(key){
        var a=JSON.parse(localStorage.getItem(key)||'[]'); return !Array.isArray(a)||a.length;
      }));
  }catch(e){return true;}
}
function api(action, params, timeout, force, requestId, context, target){
  context=context||contextNow();
  if (!target && action!=='getAppData' && (!context.scope || context.endpoint!==API))
    return Promise.reject(mkErr('Обновите данные и проверьте подключение','http'));
  if (!target && action!=='getAppData' && (localStorage.getItem('bk72_apiUrl')!==API || localStorage.getItem('bk72_key')!==KEY)) return Promise.reject(mkErr('Подключение изменилось. Перезагрузите приложение.','http'));
  if (!API && !target) return Promise.reject(mkErr('Сервер не подключён — откройте Настройки'));
  if (!navigator.onLine) return Promise.reject(mkErr('Нет интернета (offline)', 'net'));          // без сети не ждём таймаут
  if (netDown && !force) return Promise.reject(mkErr('Нет связи с сервером', 'net'));              // связь только что пропала — не зависаем
  var ctl = window.AbortController ? new AbortController() : null, timer = null;
  if (ctl) timer = setTimeout(function(){ ctl.abort(); }, timeout || 25000);   // чтобы запрос не висел вечно
  return fetch(target?target.url:API, { method:'POST', headers:{'Content-Type':'text/plain;charset=utf-8'}, signal: ctl?ctl.signal:undefined, body:JSON.stringify({action:action, params:params||[], key:target?target.key:KEY, requestId:requestId||'', scope:context.scope, singlePrice:context.singlePrice, abonPrice:context.abonPrice}) })
    .then(function(r){
      if (r.status===404) throw mkErr('По этому адресу ничего нет (404). В Apps Script: Развернуть → Управление развертываниями → возьмите АКТИВНОЕ развертывание и скопируйте «URL веб-приложения», он заканчивается на /exec.', 'http');
      if (r.status===401 || r.status===403){ if(!target)needKey=true; throw mkErr('Google не пускает (доступ). При публикации выберите «Запуск от имени: Я» и «Доступ: Все».', 'http'); }
      if (r.status>=500 || r.status===429) throw mkErr('Сервер Google временно не отвечает ('+r.status+')', 'transient');
      if (!r.ok) throw mkErr('Сервер ответил ' + r.status, 'http');
      return r.text().then(function(t){
        var d; try { d = JSON.parse(t); } catch (x) { throw mkErr('Сервер вернул не тот ответ — похоже на временный сбой Google', 'transient'); }
        if (d && d.ok) {
          if(action==='getAppData' && !(d.result && (d.result.unchanged || d.result.scope)))
            throw mkErr('Требуется обновление Apps Script','http');
          if(!target && action==='getAppData')needKey=false;
          setDown(false);
          return d.result;
        }
        var e = (d && d.error) || 'Ошибка сервера';
        if (!target && d && d.needKey) { needKey = true; }
        if (/Неизвестное действие/i.test(e)) e = 'Таблица отвечает старым кодом. В Apps Script: Развернуть → Управление развертываниями → карандаш → Версия: Новая версия → Развернуть.';
        if(/Service invoked too many times|Lock timeout|Could not acquire lock|Lock acquisition timed out|Exceeded maximum execution time|Service unavailable|temporarily unavailable|timed out|try again later|Internal error|Too many simultaneous invocations|Слишком много запросов/i.test(e)) throw mkErr(e,'transient');
        throw mkErr(e, 'http');
      });
    })
    .then(function(v){ clearTimeout(timer); return v; }, function(e){
      clearTimeout(timer);
      if (e && e.transient){setDown(true);throw e;}
      if (e && e.http) throw e;
      setDown(true);                                        // запрос не дошёл или не вернулся
      throw mkErr((e && e.name==='AbortError') ? 'Сервер не ответил вовремя (timed out)' : String(e && e.message || e), 'net');
    });
}

// ======== офлайн: кеш данных и очередь отправки ========
var cacheTimer = null, cacheRef = null;
/** Запись кеша откладывается: на каждом тапе гонять весь JSON в localStorage — это и есть «подлагивание». */
function cacheSave(d){ cacheRef = d; if (!cacheTimer) cacheTimer = setTimeout(cacheNow, 700); }
function cacheNow(){
  if (cacheTimer){ clearTimeout(cacheTimer); cacheTimer = null; }
  if (!cacheRef) return false;
  try{ localStorage.setItem('bk72_data', JSON.stringify({t:Date.now(), d:cacheRef, clock:{day:SERVER_TODAY, local:SERVER_LOCAL_DAY}})); return true; }catch(e){ return false; }
}
window.addEventListener('pagehide', cacheNow);
document.addEventListener('visibilitychange', function(){ if (document.visibilityState==='hidden') cacheNow(); });
function cacheLoad(){ try{ var v=JSON.parse(localStorage.getItem('bk72_data')||'null'); return v&&v.d?v:null; }catch(e){ return null; } }
function readList(key){
  var a=JSON.parse(localStorage.getItem(key)||'[]');
  if(!Array.isArray(a)) throw Error('Проверьте локальные данные');
  return a;
}
function writeList(key,a){
  try{ localStorage.setItem(key,JSON.stringify(a)); }
  catch(e){ throw mkErr('Нет места для сохранения. Не очищайте данные приложения.','http'); }
}
function queueGet(){ return readList('bk72_queue'); }
function queueSet(a){ writeList('bk72_queue',a); }
/** В очередь; повторная отметка того же ребёнка в тот же день заменяет прежнюю (уходит только последнее решение). */
function queueAdd(action, params, requestId, ctx, recovered){
  ctx=ctx||contextNow();
  if(!ctx.scope || ctx.endpoint!==API) throw Error('Не подтверждена таблица');
  requestId=requestId||('bk72-'+Date.now()+'-'+Math.random().toString(36).slice(2));
  var a=queueGet(), from=flushing?1:0;                      // первую запись при отправке не трогаем
  if (action==='setAttendance' && !recovered){
    for (var i=a.length-1;i>=from;i--){
      if(a[i].action!==action || a[i].attempted!==false) break; // don't reorder across payments or an ambiguous send
      var p=a[i].params;
      if (a[i].context && a[i].context.scope===ctx.scope && a[i].context.endpoint===ctx.endpoint && a[i].action===action && p[0]===params[0] && p[1]===params[1] && p[2]===params[2]){ a[i].params=params; a[i].requestId=requestId||a[i].requestId||''; queueSet(a); return; }
    }
  }
  a.push({context:ctx, action:action, params:params, requestId:requestId, t:Date.now(), attempted:!!recovered}); queueSet(a);
}
function queueCount(){ return queueGet().length; }
function failedGet(){ return readList('bk72_failed'); }
function failedAdd(it,msg){
  if(!it) return;
  var a=failedGet();
  if(it.requestId && a.some(function(f){return f.requestId===it.requestId;})) return;
  a.push(Object.assign({},it,{msg:String(msg||'Проверьте запись')}));
  writeList('bk72_failed',a);
}

var flushing=false, flushTimer=null;
/** Назначить попытку восстановить связь / отправить накопленное. */
function kick(delay){
  if (flushTimer || !API) return;
  flushTimer=setTimeout(function(){ flushTimer=null; recover(); }, delay||0);
}
function recover(){
  if (!API) return Promise.resolve();
  if (queueCount()) return flush();
  if (netDown && navigator.onLine){                          // лёгкая проверка: появилась ли связь
    return load(true, true); // one real request, not a probe followed by another heavy request
  }
  return Promise.resolve();
}
/** Отправляет отложенное строго по порядку; вызывается при появлении связи. */
function flush(){
  if (flushing || sending.length || needKey || !API || !navigator.onLine) return Promise.resolve(0);
  if (!queueCount()) return Promise.resolve(0);
  flushing=true;
  var sent=0, retry=false;
  var step=function(){
    var list=queueGet();
    if (!list.length) return Promise.resolve();
    var it=list[0];
    function removeFirst(){
      var rest=queueGet();
      if(JSON.stringify(rest[0])!==JSON.stringify(it)) throw Error('Очередь изменилась. Проверьте другие вкладки.');
      rest.shift(); queueSet(rest);
    }
    function review(msg){
      failedAdd(it,msg); removeFirst(); epoch++;
      if(it.action==='setAttendance' && it.context && S && it.context.scope===S.scope){
        // Only a fresh server response can resolve a rejected offline write.
        S.sig=''; lastSig=''; syncProblem='Отметка не подтверждена · обновить';
      }
      toast('Сверьте запись в настройках. '+msg);
      return step();
    }
    if(!it.context || !it.context.scope || it.context.endpoint!==API || !it.requestId || !QUEUEABLE[it.action])
      return Promise.resolve().then(function(){return review('Старая запись без подтверждённой таблицы или месяца');});
    // Persist the fact that this operation may reach the server before making the request.
    if(!it.attempted){ it.attempted=true; queueSet(list); }
    return api(it.action,it.params,30000,true,it.requestId,it.context).then(function(){
      if(it.action==='setAttendance' && S && S.scope===it.context.scope){
        // Write the optimistic state before deleting its durable operation.
        cacheSave(S);
        if(!cacheNow()) throw Error('Нет места для сохранения. Отметка остаётся в очереди.');
      }
      removeFirst(); epoch++; sent++; retryDelay=8000; return step();
    },function(e){
      if(needKey){toast(e.message);return;}
      if(netErr(e)){setDown(true);retry=true;return;}
      return review(e.message);
    });
  };
  return Promise.resolve().then(step).then(function(){
    flushing=false;
    if (retry){ retryDelay=Math.min(retryDelay*2,60000); kick(retryDelay); }
    if (screen==='main') updateSync();
    else if (branchScreen(screen)||screen==='more') render();
    if (!retry && !queueCount()){ lastSig=""; if(S) S.sig=""; return load(true); }
  }, function(e){ flushing=false; syncProblem=e.message; updateSync(); toast(e.message); });
}
/** Запросы, которые уже ушли на сервер, но ответа ещё нет. Если приложение закроют
 *  в эту секунду, отметка потерялась бы: держим их список на устройстве и разбираем при запуске. */
var sending = [];
function checkOutbox(){
  if(JSON.stringify(readList('bk72_sending'))!==JSON.stringify(sending))
    throw Error('Операции изменились в другой вкладке. Проверьте синхронизацию.');
}
function sendingAdd(it){
  checkOutbox();
  writeList('bk72_sending',sending.concat([it])); sending.push(it);
}
function sendingDone(it){
  checkOutbox();
  var rest=sending.filter(function(x){return x!==it;});
  writeList('bk72_sending',rest); sending=rest;
}
function sendingRecover(){
  var left=readList('bk72_sending');
  if(!left.length) return;
  left.forEach(function(it){
    if(it.requestId && queueGet().some(function(q){return q.requestId===it.requestId;})) return;
    if(it.action==='setAttendance' && it.context && it.context.endpoint===API && it.context.scope)
      queueAdd(it.action,it.params,it.requestId,it.context,true);
    else failedAdd(it,'Отправка прервалась. Сверьте с таблицей до повторного ввода.');
  });
  writeList('bk72_sending',[]);
  if(queueCount()) kick(400);
  if(failedGet().length) setTimeout(function(){alert('Есть прерванные операции. Сверьте их с таблицей.');},800);
}

var sendChain = Promise.resolve();
/** Отправка изменения. Все записи идут строго по очереди: офлайн — в очередь, онлайн — сразу,
 *  а если очередь не пуста, новая запись встаёт за ней (иначе отметка «снять» может обогнать «поставить»). */
function send(action, params){
  if (!QUEUEABLE[action]) return api(action, params);
  // Берём запись на учёт сразу, ещё до того как она дойдёт до сервера: при частых тапах
  // несколько отметок ждут своей очереди, и если приложение закрыть — мы будем знать, что они не ушли.
  var it={action:action, params:params, requestId:(window.crypto && crypto.randomUUID ? crypto.randomUUID() : ('bk72-'+Date.now()+'-'+Math.random().toString(36).slice(2))), t:Date.now()};
  it.context=contextNow();
  if(!it.context.scope || monthBusy) return Promise.reject(mkErr('Обновите данные перед записью','http'));
  // Attendance uses the persistent FIFO immediately, before any network wait.
  // Older/mixed outstanding writes keep their existing ordering through sendChain.
  if(action==='setAttendance' && !sending.length){
    try{
      if(localStorage.getItem('bk72_apiUrl')!==API || (localStorage.getItem('bk72_key')||'')!==KEY) throw Error('Подключение изменилось. Обновите приложение.');
      queueAdd(action,params,it.requestId,it.context);
      kick(0); updateSync();
      return Promise.resolve({queued:true});
    }catch(e){return Promise.reject(e);}
  }
  try{ sendingAdd(it); }catch(e){ return Promise.reject(e); }
  var enqueue=function(attempted){ queueAdd(action,params,it.requestId,it.context,!!attempted); sendingDone(it); kick(netDown ? retryDelay : 0); if(screen==='main')updateSync();else render(); return { queued:true }; };
  var run=function(){
    if (it.context.endpoint!==API || localStorage.getItem("bk72_apiUrl")!==API || localStorage.getItem("bk72_key")!==KEY){failedAdd(it,'Подключение изменилось. Сверьте операцию.');sendingDone(it);throw Error("Проверьте подключение и обновите страницу");}
    if (!API){ sendingDone(it); return Promise.reject(mkErr('Сервер не подключён — откройте Настройки')); }
    if (queueCount() || !isOnline()) return enqueue();
    return api(action, params, 30000, false, it.requestId,it.context).then(function(r){
      if(action==='setAttendance' && S && S.scope===it.context.scope){cacheSave(S);if(!cacheNow())return enqueue(true);}
      sendingDone(it); return r;
    }, function(e){
      if (netErr(e) || (action==='setAttendance' && needKey)) return enqueue(true);
      if (['setAttendance','addPayment','convertLead','addChild'].indexOf(action)>=0) failedAdd(it,e.message);
      sendingDone(it);
      throw e;
    });
  };
  var p = sendChain.then(run);
  sendChain = p.catch(function(){});
  return p;
}
window.addEventListener('online', function(){ netDown=false; retryDelay=8000; updateSync(); if (queueCount()) flush(); else load(true,true); });
window.addEventListener('offline', function(){ updateSync(); if (screen!=='main' && screen!=='start' && (branchScreen(screen)||screen==='more')) render(); });

/** Применяет к свежим данным то, что ещё не ушло в таблицу, — чтобы отметки не «пропадали» после обновления. */
function applyQueue(d, only, attendanceOnly){
  if (!d || !d.branches) return d;
  queueGet().forEach(function(it){
    if(attendanceOnly && it.action!=='setAttendance') return;
    if(!it.context || it.context.endpoint!==API || it.context.scope!==(only && S ? S.scope : d.scope)) return;
    try{
      var p=it.params;
      if (it.action==='convertLead'){
        var lead=(d.leads||[]).filter(function(x){ return String(x.id)===String(p[0]); })[0];
        if (!lead || (only && lead.branch!==only)) return;
        var cb=d.branches[lead.branch]; if(!cb||!cb.kids||!d.config) return;
        var sg2=p[2]==='single', cnt2=Math.max(0,Math.min(100,Math.round(Number(p[3])||0)));
        var price2=sg2?d.config.singlePrice:d.config.abonPrice, amount2=cnt2?(sg2?d.config.singlePrice:cnt2*d.config.abonPrice):0;
        cb.kids.push({id:'tmp-cq'+it.t,name:lead.name,group:p[1],phone1:lead.phone||'',phone2:'',payType:sg2?'РАЗОВОЕ':'АБОНЕМЕНТ',balance:amount2,price:price2,remainder:amount2,visits:0,attendance:{},missed:0,lastVisit:'',pendingNew:true});
        d.leads=(d.leads||[]).filter(function(x){return String(x.id)!==String(p[0]);});
        return;
      }
      var b=d.branches[p[0]]; if (!b || !b.kids || (only && p[0]!==only) || (b.stale && it.action!=='setAttendance')) return;
      var k=null;
      if (it.action!=='addChild') for (var i=0;i<b.kids.length;i++) if (b.kids[i].id===p[1]){ k=b.kids[i]; break; }
      if (it.action==='setAttendance' && k){
        var had=!!k.attendance[p[2]];
        if (p[3] && !had){ k.attendance[p[2]]=true; k.visits++; } else if (!p[3] && had){ delete k.attendance[p[2]]; k.visits--; }
        k.remainder=k.balance-k.visits*k.price;
      } else if (it.action==='updateChild' && k && p[2] && p[2].expectedBalance===k.balance){
        var f=p[2]; k.name=f.name||k.name; k.group=f.group||k.group; k.phone1=f.phone1; k.phone2=f.phone2; k.payType=f.payType||k.payType;
        k.price=Number(f.price)||k.price; k.balance=Number(f.balance)||0; k.remainder=k.balance-k.visits*k.price;
      } else if (it.action==='addChild' && d.config){
        var sg=p[5]==='single', cnt=Math.max(0,Math.min(100,Math.round(Number(p[6])||0)));
        var price=sg?d.config.singlePrice:d.config.abonPrice, amount=cnt?(sg?d.config.singlePrice:cnt*d.config.abonPrice):0;
        b.kids.push({ id:'tmp-q'+it.t, name:p[1], group:p[2], phone1:p[3]||'', phone2:p[4]||'', payType: sg?'РАЗОВОЕ':'АБОНЕМЕНТ', balance:amount,
          price:price, remainder:amount, visits:0, attendance:{}, missed:0, lastVisit:'', pendingNew:true });
      }
    }catch(e){}
  });
  return d;
}
/** Данные с сервера в нормальный вид: пустые поля, повторы и порядок дат — чтобы экран не падал от одной кривой строки. */
function normalize(d){
  if (!d || !d.branches) return d;
  Object.keys(d.branches).forEach(function(n){
    var b=d.branches[n]; if (!b || b.error) return;
    b.kids = Array.isArray(b.kids) ? b.kids : [];
    var seen={}, ds=[]; (Array.isArray(b.dates)?b.dates:[]).forEach(function(x){
      if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(String(x.iso||'')) || seen[x.iso]) return;
      seen[x.iso]=1;
      x.dow=isoDow(x.iso); x.label=lbl(x.iso);          // подпись всегда из самой даты — не разойдётся с числом
      ds.push(x);
    });
    ds.sort(function(x,y){ return x.iso<y.iso?-1:(x.iso>y.iso?1:0); }); b.dates=ds;
    b.kids.forEach(function(k){
      k.attendance = k.attendance || {};
      ['visits','balance','price','remainder','missed'].forEach(function(f){ k[f]=Number(k[f])||0; });
      k.name=String(k.name==null?'':k.name); k.group=String(k.group==null?'':k.group);
      k.phone1=k.phone1||''; k.phone2=k.phone2||''; k.payType=k.payType||'АБОНЕМЕНТ';
    });
  });
  return d;
}
/** Принять данные с сервера как текущие. */
function adopt(d){
  if (d && d.configured && (!d.branches || !d.config || !d.month)) throw mkErr('Сервер вернул неполные данные — попробуйте обновить', 'transient');
  if (d) setServerDay(d.today);
  // A temporary per-branch server error must not erase the last usable roster.
  if(S && S.scope && S.scope===d.scope && d.branches && S.branches){
    Object.keys(d.branches).forEach(function(n){
      var old=S.branches[n], fresh=d.branches[n];
      if(fresh && fresh.error && old && !old.error && Array.isArray(old.kids) && Array.isArray(old.dates)){
        d.branches[n]=Object.assign({},old,{stale:true}); d.sig='';
      }
    });
  }
  if(S && d.configured && S.configured){
    var old=branches(), next=d.config.branches;
    function remap(i){return i<0?-1:next.indexOf(old[i]);}
    hb=remap(hb); payBranch=remap(payBranch); kidsBranch=remap(kidsBranch);
    if(S.scope!==d.scope || (detailBranch!==null && next.indexOf(detailBranch)<0)){
      closeSheet(); payLog=null; payLogAt=0; kidLog={}; kidsGroup='';
    }
  }
  normalize(d); applyQueue(d);
  epoch++; S=d; cacheSave(d);
  return d;
}
/** Подставить свежие данные одного филиала (ответ на запись), не теряя того, что ещё в очереди. */
function putBranch(name, b){
  var t={branches:{}, config:S.config}; t.branches[name]=b; normalize(t);
  S.branches[name]=t.branches[name]; applyQueue(S, name);
}
function begin(){ pending++; epoch++; }
function end(){ pending=Math.max(0,pending-1); }

// ======== состояние ========
var needKey = false;
var loadErr = '', gf = '';
var S = null, screen = 'main', bi = 0, sel = {}, q = '', loading = false, pending = 0, lastLoad = 0, sheetKey = null, lastSig = '', updateReady = false;
var session = null;      // {branch, iso} — подтверждено на стартовом экране
try { var _s=JSON.parse(localStorage.getItem('bk72_session')||'null'); if (_s && _s.day) session=_s; } catch (e) {}
/** Подтверждение держится до конца дня: приложение, закрытое и открытое снова, не спрашивает заново. */
function sessionSave(){ try{ if (session) localStorage.setItem('bk72_session', JSON.stringify(session)); else localStorage.removeItem('bk72_session'); }catch(e){} }
var pick = { bi: 0, iso: null }, startFresh = true;
try { bi = Number(localStorage.getItem('bk72_branch')) || 0; } catch (e) {}
var DOW = ['ВС','ПН','ВТ','СР','ЧТ','ПТ','СБ'];
var MONTHS = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
var GEN = ['января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря'];
var IC = {
  refresh:'<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>',
  gear:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  link:'<svg viewBox="0 0 24 24"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4L12 5.6"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>',
  back:'<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
  check:'<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  plus:'<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  x:'<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  down:'<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
  sort:'<svg viewBox="0 0 24 24"><path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3"/></svg>',
  home:'<svg viewBox="0 0 24 24"><path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/></svg>',
  cal:'<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  users:'<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.5"/><path d="M17 14c2.4 0 4 1.8 4 4.5"/></svg>',
  wallet:'<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="14" rx="3"/><path d="M3 10h18M16 15h2"/></svg>',
  more:'<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  chev:'<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  warn:'<svg viewBox="0 0 24 24"><path d="M12 3.5l9.5 16.5h-19z"/><path d="M12 10v4.5M12 17.5v.01"/></svg>',
  task:'<svg viewBox="0 0 24 24"><rect x="4" y="3.5" width="16" height="17" rx="3"/><path d="M8.5 9.5l1.7 1.7 3.3-3.4M8.5 15.5h7"/></svg>',
  phone:'<svg viewBox="0 0 24 24"><path d="M6.6 3.5h3l1.5 4-2 1.3a11 11 0 0 0 6.1 6.1l1.3-2 4 1.5v3a2 2 0 0 1-2.2 2A17 17 0 0 1 4.6 5.7a2 2 0 0 1 2-2.2z"/></svg>',
  mega:'<svg viewBox="0 0 24 24"><path d="M4 10v4h3l7 4V6L7 10z"/><path d="M17.5 9a4 4 0 0 1 0 6"/></svg>',
  shirt:'<svg viewBox="0 0 24 24"><path d="M8.5 4L4 6.5l1.8 4L8 9.6V20h8V9.6l2.2.9 1.8-4L15.5 4a3.5 3.5 0 0 1-7 0z"/></svg>'
};

function $(id){ return document.getElementById(id); }
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
function pad(n){ return String(n).padStart(2,'0'); }
/** Телефон в едином виде «+7 922 111-22-33» — по нему сразу звонят из карточки. */
function fmtPhone(s){
  var d=String(s==null?'':s).replace(/\D/g,'');
  if(!d) return '';
  if(d.charAt(0)==='7'||d.charAt(0)==='8') d=d.slice(1);   // это наш собственный «+7» в начале поля
  while(d.length>10 && (d.charAt(0)==='7'||d.charAt(0)==='8')) d=d.slice(1);   // номер вставили поверх «+7»
  d=d.slice(0,10);
  var o='+7';
  if(d.length) o+=' '+d.slice(0,3);
  if(d.length>3) o+=' '+d.slice(3,6);
  if(d.length>6) o+='-'+d.slice(6,8);
  if(d.length>8) o+='-'+d.slice(8,10);
  return o;
}
function phoneOut(id){ var e=$(id); return e && /\d/.test(e.value) ? fmtPhone(e.value) : ''; }
function isTel(t){ return t && t.tagName==='INPUT' && t.type==='tel'; }
document.addEventListener('input', function(e){ if(isTel(e.target)) e.target.value=fmtPhone(e.target.value); });
document.addEventListener('focus', function(e){ if(isTel(e.target) && !e.target.value) e.target.value='+7 '; }, true);
document.addEventListener('blur', function(e){ if(isTel(e.target) && e.target.value.replace(/\D/g,'').length<2) e.target.value=''; }, true);
var SERVER_TODAY = '', SERVER_LOCAL_DAY = '';
function localDay(at){ var d=at===undefined?new Date():new Date(at); return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); }
function setServerDay(day, local){
  if(/^\d{4}-\d{2}-\d{2}$/.test(day||'')){SERVER_TODAY=day; SERVER_LOCAL_DAY=local||localDay();}
}
function today(){
  var local=localDay();
  if(!SERVER_TODAY || !SERVER_LOCAL_DAY) return local;
  // Advance the last verified table day by elapsed local calendar days, including after offline midnight.
  var offset=Math.round((Date.parse(local)-Date.parse(SERVER_LOCAL_DAY))/86400000);
  return addDays(SERVER_TODAY,offset);
}
function lbl(iso){ return iso.slice(8,10)+'.'+iso.slice(5,7); }
/** Сдвиг даты 'yyyy-mm-dd' на n дней без часовых поясов. */
function addDays(iso, n){ var p=String(iso).split('-'), t=new Date(Date.UTC(+p[0],+p[1]-1,+p[2]+n)); return t.getUTCFullYear()+'-'+pad(t.getUTCMonth()+1)+'-'+pad(t.getUTCDate()); }
/** День недели даты 'yyyy-mm-dd' без часовых поясов. */
function isoDow(iso){ var p=String(iso).split('-'); return DOW[new Date(Date.UTC(+p[0],+p[1]-1,+p[2])).getUTCDay()]; }
function rub(n){ return (Number(n)||0).toLocaleString('ru-RU')+' ₽'; }
/** Понятная расшифровка остатка занятиями. */
function moneyNote(k){
  var p=Number(k.price)||0;
  if (!p) return 'Цена занятия не указана — остаток посчитать нельзя.';
  if (k.remainder>0){ var n=Math.floor(k.remainder/p); return 'Оплачено вперёд: ещё '+n+' '+plural(n,'занятие','занятия','занятий')+' ('+rub(k.remainder)+' при цене '+rub(p)+').'; }
  if (k.remainder<0){ var d=Math.ceil(-k.remainder/p); return 'Долг '+rub(-k.remainder)+' — это '+d+' '+plural(d,'занятие','занятия','занятий')+' сверх оплаты.'; }
  return 'Ровно по нулям: оплачено столько, сколько отходил.';
}
function money(n){ return n<0?'debt':(n>0?'ok':'zero'); }
function srub(n){ return (n>0?'+':'')+rub(n); }
function plural(n,a,b,c){ var m=n%10,h=n%100; return m===1&&h!==11?a:(m>=2&&m<=4&&(h<12||h>14)?b:c); }
function toast(t){ clearUndo(); var o=document.querySelector('.toast'); if(o) o.remove(); var e=document.createElement('div'); e.className='toast'; e.setAttribute('role','status'); e.setAttribute('aria-live','polite'); e.textContent=t; document.body.appendChild(e); setTimeout(function(){e.remove();},2800); }
function branches(){ return S && S.config ? S.config.branches : []; }
// Opening a student from another branch must not change the coach's session.
var detailBranch=null, kidsBranch=-1, kidsGroup='';
function bname(){ return detailBranch!==null ? detailBranch : (branches()[bi] || branches()[0]); }
function childAt(name,id){
  var b=S && S.branches && S.branches[name];
  return b && !b.error && b.kids && b.kids.find(function(k){return k.id===id;});
}
function openScoped(el, payment){
  var name=el.getAttribute('data-branch'), id=el.getAttribute('data-id');
  var k=childAt(name,id);
  if(!k || k.pendingNew || COACH){toast('Обновите список учеников');return;}
  detailBranch=name;
  if(payment) openPay(id); else openKid(id);
}
function childAttrs(row){
  return ' data-branch="'+esc(row.branch)+'" data-id="'+esc(row.k.id)+'"';
}
function isDebtor(k){return !k.pendingNew && k.remainder<0;}
function scopedRoster(sel){
  var rows=[], missing=[];
  branches().forEach(function(name,i){
    if(sel>=0 && sel!==i) return;
    var b=S.branches[name];
    if(!b || b.error || !Array.isArray(b.kids)){missing.push(name);return;}
    if(b.stale)missing.push(name);
    b.kids.forEach(function(k){ rows.push({branch:name,k:k}); });
  });
  var confirmed=rows.filter(function(r){return !r.k.pendingNew;});
  var debts=confirmed.filter(function(r){return isDebtor(r.k);});
  debts.sort(function(a,b){return a.k.remainder-b.k.remainder || a.k.name.localeCompare(b.k.name,'ru');});
  return {rows:rows,confirmed:confirmed,missing:missing,debts:debts,
    amount:debts.reduce(function(total,r){return total-r.k.remainder;},0)};
}
function missingNotice(names){
  return names.length?'<div class="branch-alert" role="status">Неполные данные. Не загрузились филиалы: '+esc(names.join(', '))+
    '. <button onclick="load(false)">Повторить</button></div>':'';
}
function scopeLabel(sel){return sel<0?'Все филиалы':branches()[sel];}
function scopeBar(sel,handler){
  return '<div class="branch-picker" role="group" aria-label="Филиал">'+['Все филиалы'].concat(branches()).map(function(n,i){
    return '<button aria-pressed="'+(sel===i-1)+'" onclick="'+handler+'('+(i-1)+')">'+esc(n)+'</button>';
  }).join('')+'</div>';
}
function B(){ return S && S.branches ? S.branches[bname()] : null; }
function kid(id){ var b=B(); if(!b) return null; for (var i=0;i<b.kids.length;i++) if (b.kids[i].id===id) return b.kids[i]; return null; }
function groups(b){ var order=[], map=Object.create(null); b.kids.forEach(function(k){ if(!map[k.group]){ map[k.group]=[]; order.push(k.group); } map[k.group].push(k); }); return {order:order, map:map}; }
function curIso(){
  var b=B(), n=bname();
  if (!b || !b.dates.length) return today();
  if (b.dates.some(function(d){ return d.iso===sel[n] && !lockedDate(d.iso); })) return sel[n];
  var t=today(), best=b.dates[0].iso;
  b.dates.forEach(function(d){ if (d.iso<=t) best=d.iso; });
  return sel[n]=best;
}

// ======== загрузка ========
function load(silent, force){
  if (!API){ S=null; render(); return Promise.resolve(); }
  if (loading) return Promise.resolve();
  if (queueCount() && navigator.onLine && !flushing && !sending.length && !needKey) return flush();
  if (flushing || sending.length || pending) return Promise.resolve();
  if (!navigator.onLine || (silent && !force && netDown)){ if(navigator.onLine) kick(retryDelay); else if(!S){loadErr='Нет интернета и сохранённого списка. Подключитесь к сети один раз.';render();} return Promise.resolve(); }   // связи нет — не дёргаем сеть и не перерисовываем зря
  loading=true; var ep=epoch; if(!silent) render();
  return api('getAppData',[!!silent, (silent && S) ? (S.sig||'') : ''], silent ? 15000 : 25000, !!force || !silent).then(function(d){
    loading=false; loadErr=''; retryDelay=8000; lastLoad=Date.now(); updateSync();
    if (d && d.unchanged){ setServerDay(d.today); if(S)cacheSave(S); checkTrainingDay(); return; }
    if (S && (ep!==epoch || pending || queueCount() || flushing)){ if(queueCount()&&!needKey)kick(0); else if(!pending && !flushing) setTimeout(function(){load(true);},500); return; }                // пока шёл запрос, на экране что-то изменилось — старый ответ не затираем
    setServerDay(d && d.today);
    var sig=JSON.stringify(d);
    if (silent && !syncProblem && sig===lastSig && S){cacheSave(S);checkTrainingDay();return;}               // ничего не изменилось — не перерисовываем
    adopt(d); syncProblem=''; lastSig=d.sig?sig:'';
    if (bi>=branches().length) bi=0;
    if (route()) return;
    render(); refreshSheet();
  }).catch(function(e){
    loading=false;
    if (netErr(e)){
      setDown(true); loadErr=e.message; retryDelay=Math.min(retryDelay*2,60000); kick(retryDelay);
      if(S){ if(!silent) toast('Нет связи — работаю с сохранёнными данными'); updateSync(); checkTrainingDay(); return; }
    }   // офлайн — работаем на кеше
    if (needKey){ if(!S){screen='settings';render();} else updateSync(); toast(e.message); return; }   // сервер просит ключ — сразу в настройки
    loadErr=e.message; updateSync();
    if(!silent){ render(); }
    toast(e.message);
  });
}
/** Куда попадаем после получения данных: стартовый экран только в день тренировки. */
function route(){
  if (!S || !S.configured || screen==='settings' || screen==='leads') return false;
  shownTrainingDay=today();
  if (session && session.day !== today()){ resetRoster(); sel={}; session = null; sessionSave(); if(screen==='start')pick.iso=suggestIso(pick.bi); }   // наступил новый день — спросим заново
  if (session && session.skipped && !session.iso && trainsToday().length && screen!=='start'){session=null;sessionSave();}
  if (session && branches().indexOf(session.branch)>=0){      // вернулись в тот же день — восстановим выбор
    bi = branches().indexOf(session.branch);
    if(!groupRestored){ gf=session.group||''; groupRestored=true; }
    if (session.iso && !sel[session.branch]) sel[session.branch] = session.iso;
  }
  if (session && branches().indexOf(session.branch)<0){ session=null;sessionSave();resetRoster(); }
  if (screen==='start'){ fixPick(); render(); return true; }
  if (session) return false;          // уже на стартовом экране: не сбрасываем выбор человека
  var tr = trainsToday();
  if (tr.length) { openStart(tr[0]); return true; }                  // сегодня тренировка — стартовый экран
  session = { branch: bname(), iso: null, day: today(), skipped: true }; sessionSave();
  return false;
}
var shownTrainingDay='';
function checkTrainingDay(){
  if(!S || !S.configured || sheetKey || pending || !/^(main|home|start)$/.test(screen)) return;
  var day=today(); if(shownTrainingDay===day) return;
  shownTrainingDay=day;
  if(screen==='start' && (!session || session.day!==day)){ pick.iso=suggestIso(pick.bi); }
  if(!route()) render();
}
setInterval(function(){
  if(document.visibilityState==='visible') checkTrainingDay();
  var a=document.activeElement;
  if (API && (branchScreen(screen)||screen==='more'||screen==='start') && !sheetKey && !pending && !loading && document.visibilityState==='visible' && !(a && a.tagName==='INPUT')) load(true);
}, 45000);
document.addEventListener('visibilitychange', function(){ if (API && document.visibilityState==='visible'){ checkTrainingDay(); if((branchScreen(screen)||screen==='more'||screen==='start') && !pending && Date.now()-lastLoad>8000) load(true); } });

// ======== главный экран ========
function reloadSafely(){
  if(sending.length || pending){toast('Подождите, сохраняются операции.');return;}
  if(cacheRef && !cacheNow()){toast('Не удалось сохранить данные. Не очищайте приложение.');return;}
  location.reload();
}
function themeColor(){
  var m=document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', screen==='home' ? '#24272D' : '#F4F5F7');
}
var lastScreen=null;
function render(){
  var c=document.querySelector('.content'), y=(c && lastScreen===screen && !motionRequested)?c.scrollTop:0;
  var ae=document.activeElement, kq=(ae && ae.id==='q')?[ae.selectionStart,ae.selectionEnd]:null;
  renderInner();
  var c2=document.querySelector('.content'); if (c2) c2.scrollTop=y;
  if (kq){ var nq=$('q'); if (nq && document.activeElement!==nq){ nq.focus(); try{ nq.setSelectionRange(kq[0],kq[1]); }catch(e){} } }
  if(screen!=='main') clearUndo();
  var changed=lastScreen!==screen || motionRequested;
  lastScreen=screen; motionRequested=false;
  decorate();
  var root=$('app');
  if(root && root.classList){
    root.classList.toggle('coach-view',COACH); root.classList.toggle('roll-call',screen==='main' && !!S);
    root.classList.remove('enter-screen');
    if(changed) root.classList.add('enter-screen');
  }
  updateSync();
  var picker=document.querySelector('.branch-picker');
  if(picker){
    var current=picker.querySelector('[aria-pressed=true]');
    if(current) picker.scrollLeft=current.offsetLeft-(picker.clientWidth-current.clientWidth)/2;
  }
}
/** Общие штрихи после отрисовки: плашка «нет связи», иллюстрация пустого списка, доступность для клавиатуры. */
function decorate(){
  var app=$('app'); if (!app) return;
  var old=app.querySelector('.netbar'); if (old) old.remove();
  var c=app.querySelector('.content'), qn=queueCount();
  if (screen!=='main' && c && !app.querySelector('.home') && (!isOnline() || qn) && S && S.configured){
    var n=document.createElement('div'); n.className='netbar'; n.setAttribute('role','status');
    n.innerHTML=(isOnline()?'Отправляю накопленное…':'Нет связи. Отметки сохраняются на телефоне и уйдут сами.')+(qn?' <b>'+qn+' '+plural(qn,'запись ждёт','записи ждут','записей ждут')+'</b>':'');
    c.insertBefore(n,c.firstChild);
  }
  [].slice.call(app.querySelectorAll('.empty')).forEach(function(e){
    if (!e.querySelector('img') && !e.hasAttribute('data-noimg')) e.insertAdjacentHTML('afterbegin','<img class="eimg" src="assets/empty-state.svg" alt="">');
  });
  [].slice.call(document.querySelectorAll('.gseg')).forEach(function(e){ e.classList.toggle('fade', e.scrollWidth>e.clientWidth+2); });
  a11y();
}
/** Кликабельные блоки без кнопки получают роль и фокус, чтобы ими можно было пользоваться с клавиатуры. */
function a11y(){
  [].slice.call(document.querySelectorAll('[onclick]')).forEach(function(e){
    var t=e.tagName; if (t==='BUTTON'||t==='A'||t==='INPUT'||t==='SELECT'||t==='TEXTAREA') return;
    if (!e.hasAttribute('tabindex')){ e.setAttribute('tabindex','0'); e.setAttribute('role','button'); }
  });
}
document.addEventListener('keydown', function(ev){
  if (ev.key==='Escape' && $('bk')){ closeSheet(); return; }
  if (ev.key!=='Enter' && ev.key!==' ') return;
  var t=ev.target; if (t && t.getAttribute && t.getAttribute('role')==='button' && t.tagName!=='BUTTON'){ ev.preventDefault(); t.click(); }
});
function renderInner(){
  themeColor();
  if (COACH && screen!=='settings' && screen!=='start' && screen!=='main') screen='main';
  if (screen==='settings') return renderSettings();
  if (screen==='start' && S && S.configured) return renderStart();
  if (screen==='start') screen='main';
  if (screen==='leads') return renderLeads();
  if (branchScreen(screen)||screen==='more'){
    if (!S || !S.configured){ if (screen!=='main') screen='main'; }
    else if (screen==='home') return renderHome();
    else if (screen==='kids') return renderKids();
    else if (screen==='pay') return renderPay();
    else if (screen==='more') return renderMore();
    else if (screen==='sched') return renderSched();
    else if (screen==='tasks') return renderTasks();
  }
  var c=document.querySelector('.content'), y=c?c.scrollTop:0, st=document.querySelector('.strip'), x=st?st.scrollLeft:null;
  var ae=document.activeElement, keepQ=(ae && ae.id==='q') ? [ae.selectionStart, ae.selectionEnd] : null;   // не терять поиск, пока человек печатает
  if (S && B() && B().kids && gf && !B().kids.some(function(k){return k.group===gf;})) gf='';
  var tabs=tabsHtml();
  var h='<div class="top"><div class="row"><div class="logo"><img src="assets/crew-mark.svg" alt=""></div>'+
    '<div class="grow"><div class="title"><img class="wmimg" src="assets/crew-wordmark-blue.svg" alt="CREW"></div><div class="sub">'+(S&&S.configured?esc(S.monthLabel)+(COACH?' · режим тренера':''):'не подключено')+'</div></div>'+
    '<button class="ib" onclick="openSettings()" aria-label="Настройки">'+IC.gear+'</button></div>'+
    tabs+'</div>';

  if (!S && loading) h+='<div class="center"><div class="spinner"></div></div>';
  else if (API && !S) h+='<div class="content"><div class="empty"><h3>Не удалось загрузить данные</h3>'+esc(loadErr||'Проверьте интернет и повторите.')+'<button class="btn p" style="max-width:260px;margin:18px auto 0" onclick="loadErr=\'\';load()">Повторить</button><button class="btn q" style="max-width:260px;margin:4px auto 0" onclick="openSettings()">Настройки</button></div></div>';
  else if (!S || !S.configured) h+='<div class="content"><div class="empty"><h3>Приложение не подключено</h3>Укажите адрес сервера в настройках — он выдаётся при публикации скрипта из таблицы.<button class="btn p" style="max-width:260px;margin:18px auto 0" onclick="openSettings()">Открыть настройки</button></div></div>';
  else {
    var b=B();
    h+='<div class="content">';
    if (!b || b.error) h+='<div class="err">'+esc(b&&b.error||'Филиал не загрузился. Повторите при появлении связи.')+'</div>';
    else h+=(updateReady?'<div class="banner"><span>Вышла новая версия приложения.</span><button onclick="reloadSafely()">Обновить</button></div>':'')+
      (S.transition?'<div class="banner"><span>Смена месяца не завершилась (сбой связи с Google). Отметки сохранены в архиве.</span><button onclick="newMonth(true)">Завершить</button></div>':(monthBehind()?('<div class="banner"><span>Начался новый месяц, а таблица ещё за <b>'+esc(S.monthLabel)+'</b>.</span><button onclick="newMonth()">Открыть новый месяц</button></div>'):''))+
      (b.stale?'<div class="hint">Сохранённый список: филиал временно не загрузился. Отметки доступны.</div>':'')+calWarn(bname())+
      strip(b)+summary(b)+'<input class="search" id="q" type="search" placeholder="Найти ребёнка" value="'+esc(q)+'" oninput="q=this.value;filter()">'+list(b);
    h+='</div>';
    // кнопки «+» здесь нет намеренно: плавающая кнопка перекрывала бы собой отметку одного из детей.
    // Добавить ребёнка можно на вкладке «Ученики».
  }
  if (S && S.configured && !COACH) h+=navHtml('main');
  $('app').innerHTML=h;
  filter();
  c=document.querySelector('.content'); if(c) c.scrollTop=y;
  if (keepQ){ var nq=$('q'); if (nq){ nq.focus(); try{ nq.setSelectionRange(keepQ[0],keepQ[1]); }catch(e){} } }
  st=document.querySelector('.strip');
  if (st){ if (x!==null) st.scrollLeft=x; else { var s=st.querySelector('.sel'); if(s) st.scrollLeft=s.offsetLeft-st.clientWidth/2+s.clientWidth/2; } }
}
function tabsHtml(){
  if (!S || !S.configured) return '';
  var t=branches().map(function(n,i){
    return '<div class="tab'+(i===bi?' on':'')+'" onclick="setBranch('+i+')">'+esc(n)+'</div>';
  }).join('');
  return '<div class="tabs">'+t+'</div>';
}
/** Таблица отстала от реального месяца (на случай, если сервер сам этого не пометил). */
function monthBehind(){
  if (COACH) return false;
  if (S.monthBehind) return true;
  if (!S.month) return false;
  var n=new Date();
  return (S.month.year*12+S.month.monthIdx) < (n.getFullYear()*12+n.getMonth());
}
/** Сравнивает даты тренировок в таблице с расписанием (днями недели). Дни с отметками — не ошибка, их сервер оставляет сознательно. */
function calendarProblem(d, name){
  try{
    var b=d.branches[name], days=d.days && d.days[name];
    if (!b || b.error || !days || !days.length || !d.month) return null;
    var y=d.month.year, m=d.month.monthIdx, n=new Date(y,m+1,0).getDate(), want={}, have={}, missing=[], extra=[];
    for (var i=1;i<=n;i++){ var wi=y+'-'+pad(m+1)+'-'+pad(i); if (days.indexOf(isoDow(wi))>=0) want[wi]=1; }
    (b.dates||[]).forEach(function(x){ have[x.iso]=1; });
    Object.keys(want).sort().forEach(function(iso){ if (!have[iso]) missing.push(iso); });
    Object.keys(have).sort().forEach(function(iso){
      if (want[iso]) return;
      if ((b.kids||[]).some(function(k){ return k.attendance && k.attendance[iso]; })) return;
      extra.push(iso);
    });
    return (missing.length||extra.length) ? {missing:missing, extra:extra} : null;
  }catch(e){ return null; }
}
function calKey(name, p){ return 'bk72_calok_'+S.month.year+'-'+S.month.monthIdx+'_'+name+'_'+p.missing.join(',')+'|'+p.extra.join(','); }
function calWarn(name){
  if (!S || !S.configured || COACH) return '';
  var p=calendarProblem(S, name); if (!p) return '';
  try{ if (localStorage.getItem(calKey(name,p))) return ''; }catch(e){}
  var parts=[];
  if (p.missing.length) parts.push('нет дней: <b>'+p.missing.map(lbl).join(', ')+'</b>');
  if (p.extra.length) parts.push('лишние: <b>'+p.extra.map(lbl).join(', ')+'</b>');
  return '<div class="banner"><span>Даты в календаре не совпадают с расписанием ('+parts.join('; ')+').</span>'+
    '<button onclick="fixCalendar(\''+esc(name)+'\')">Исправить</button>'+
    '<button class="alt" onclick="calOk(\''+esc(name)+'\')">Так и надо</button></div>';
}
function calOk(name){
  var p=calendarProblem(S,name); if (!p) return;
  try{ localStorage.setItem(calKey(name,p),'1'); }catch(e){}
  if (screen==='start') renderStart(); else render();
}
/** Пересобрать календарь филиала по расписанию (дни с отметками сервер оставляет). */
function fixCalendar(name){
  var days=(S.days&&S.days[name])||[]; if (!days.length) return;
  begin(); toast('Исправляю календарь…');
  api('setBranchDays',[name,days],90000).then(function(d){
    adopt(d); lastSig=''; toast('Календарь приведён к расписанию'); render();
  }).catch(function(e){ toast('Не получилось: '+e.message); }).then(function(){ end(); });
}
function leads(){ return (S && S.leads) ? S.leads.filter(function(l){ return l.status!==DONE; }) : []; }   // зачисленные из списка пропадают
function activeLeads(){ return leads().filter(function(l){ return l.status!==DONE; }); }
var DONE='Занимается';
var motionRequested=false, attendanceMode='all', syncProblem='', groupRestored=false;
function rememberClass(){
  if(!S || !B() || B().error || !B().dates) return;
  session={day:today(),branch:bname(),iso:curIso(),group:gf};
  sessionSave();
}
function resetRoster(){
  groupRestored=true;
  q=''; gf=''; attendanceMode='all'; sortMode='sheet'; showSort=false; motionRequested=true;
  setArmed(null); clearUndo();
}
function setBranch(i){ bi=i; resetRoster(); rememberClass(); if(!branchScreen(screen)||screen==='home') screen='main'; try{localStorage.setItem('bk72_branch',i);}catch(e){} var st=document.querySelector('.strip'); if(st) st.remove(); var c=document.querySelector('.content'); if(c) c.scrollTop=0; render(); }

function roster(b){return gf ? b.kids.filter(function(k){return k.group===gf;}) : b.kids;}
function lockedDate(iso){return COACH && (iso>today() || iso<coachMin());}
function strip(b){
  if (!b.dates.length) return '<div class="err">В таблице нет дат тренировок (строка 2, начиная со столбца K).</div>';
  var s=curIso(), t=today(), visibleKids=roster(b);
  return '<div class="strip">'+b.dates.map(function(d){
    var n=visibleKids.filter(function(k){return k.attendance[d.iso];}).length;
    return '<button type="button" class="chip'+(d.iso===s?' sel':'')+(d.iso===t?' today':'')+'" aria-pressed="'+(d.iso===s)+'" '+
      (lockedDate(d.iso)?'disabled':'onclick="pickDate(\''+d.iso+'\')"')+'><span class="dw">'+d.dow+'</span><span class="dd">'+d.label.slice(0,2)+'</span><span class="ct">'+(n||'–')+'</span></button>';
  }).join('')+'</div>';
}
function pickDate(iso){
  if(lockedDate(iso)) return;
  sel[bname()]=iso; q=''; attendanceMode='all'; clearUndo(); setArmed(null); rememberClass(); motionRequested=true; render();
}
function setAttendanceMode(mode){
  attendanceMode=mode; q=''; sortMode='sheet'; render();
}
function inspectSync(){
  if(failedGet().length || needKey){openSettings();}
  else if(queueCount() && navigator.onLine){flush();}
  else if(syncProblem || loadErr || netDown){if(navigator.onLine)load(false,true);else toast('Проверьте соединение');}
  else openSettings();
}
function updateSync(){
  if(!document.getElementById)return;
  var el=$('sync-state'); if(!el) return;
  var n=queueCount(), busy=sending.length, bad=failedGet().length;
  var type='ok', msg='Все отметки сохранены';
  if(syncProblem || bad){ type='error'; msg=syncProblem || 'Требуют сверки: '+bad; }
  else if(needKey){type='error';msg='Проверьте доступ';}
  else if(n || !isOnline()){type='wait'; msg=(!isOnline()?'Нет сети':flushing?'Отправляем':'В очереди')+(n?' · '+n+' на устройстве':'');}
  else if(busy || flushing){type='busy';msg='Сохраняем'+(busy?' · '+busy:'…');}
  else if(loadErr){type='error';msg='Сбой связи · обновить';}
  else if(!S || !S.scope || loading){type='busy';msg='Проверяем связь…';}
  el.className='sync-state '+type;
  el.textContent=msg;
}
function summary(b){
  var s=curIso(), all=roster(b), n=all.filter(function(k){return k.attendance[s];}).length;
  var total=all.length, percent=total?Math.round(n/total*100):0;
  var choices=[['all','Все',total],['in','Пришли',n],['out','Не отмечены',total-n]];
  return '<section class="session-panel">'+rhythmArt()+'<div class="session-head"><button class="session-date" onclick="openStart(bi)">'+
    (s===today()?'Сегодня':s===addDays(today(),-1)?'Вчера':s>today()?'Впереди':'Прошедшее')+' · '+esc(lbl(s))+IC.down+'</button>'+
    '<button id="sync-state" class="sync-state" onclick="inspectSync()" aria-live="polite"></button></div>'+
    '<div class="roll-total"><strong>'+esc(gf||'Все группы')+'</strong><span>Отмечено <b>'+n+'</b> из '+total+'</span></div>'+
    '<div class="meter" role="progressbar" aria-label="Посещаемость" aria-valuemin="0" aria-valuemax="'+total+'" aria-valuenow="'+n+'"><i style="width:'+percent+'%"></i></div></section>'+
    '<div class="roll-filters">'+choices.map(function(x){return '<button aria-pressed="'+(attendanceMode===x[0])+'" onclick="setAttendanceMode(\''+x[0]+'\')">'+x[1]+' <b>'+x[2]+'</b></button>';}).join('')+'</div>';
}
var AWAY = 4;                       // столько пропущенных подряд = «давно не было»
var sortMode = 'sheet';          // по умолчанию порядок спокойный, никто не «прыгает»
var showSort = false;            // переключатель порядка открывается по кнопке и не занимает строку постоянно
function toggleSort(){ showSort=!showSort; render(); }
var SORTNAME = {sheet:'', visits:'по посещаемости', debt:'только долги'};
function setSort(m){ if(m==='debt') attendanceMode='all'; sortMode=m; showSort=false; render(); }   // режим не запоминается: после перезапуска — снова обычный порядок
function away(k){ return (k.missed||0) >= AWAY; }
function sortKids(a){
  if (sortMode!=='visits') return a;
  return a.slice().sort(function(x,y){ return (y.visits-x.visits) || x.name.localeCompare(y.name,'ru'); });
}
function kidCard(k, s){
  var on=!!k.attendance[s], future=s>today(), valid=B() && (B().dates||[]).some(function(d){return d.iso===s;});
  if (k.pendingNew) return '<div class="card" data-n="'+esc(k.name.toLowerCase())+'"><div class="main"><div class="nm">'+esc(k.name)+'</div>'+
    '<div class="meta"><span class="pill miss">ждёт отправки в таблицу</span></div></div></div>';
  return '<div class="card" data-n="'+esc(k.name.toLowerCase())+'"><div class="main"'+(COACH?'':' onclick="openKid(\''+k.id+'\')"')+'><div class="nm">'+esc(k.name)+'</div>'+
    '<div class="meta"><span class="pill v">'+k.visits+' зан.</span>'+(COACH?'':'<span class="pill '+money(k.remainder)+'">'+srub(k.remainder)+'</span>')+
    (away(k)&&!on?'<span class="pill miss">'+k.missed+' '+plural(k.missed,'пропуск','пропуска','пропусков')+' подряд</span>':'')+'</div></div>'+
    '<button '+(!valid||lockedDate(s)||future?'disabled ':'')+'aria-pressed="'+on+'" class="mark'+(on?' on':'')+(future&&!on?' future':'')+(on&&isArmed(k.id,s)?' armed':'')+'" data-k="'+esc(markKey(k.id,s))+'" onclick="toggle(\''+k.id+'\',\''+s+'\')" aria-label="'+(on?'Снять отметку (нажать дважды)':'Отметить')+' · '+esc(k.name)+'">'+(isArmed(k.id,s)?IC.x:IC.check)+'</button></div>';
}
/** Выбор группы: «Все группы» + по одной кнопке на группу. Показывается, только если групп больше одной. */
function gchips(kids){
  var g=groups({kids:kids}).order;
  if (gf && g.indexOf(gf)<0) gf='';
  if (g.length<2) return '';
  return '<label class="group-filter"><span>Группа</span><select aria-label="Фильтр по группе" onchange="setGF(this.value)">'+
    '<option value=""'+(gf===''?' selected':'')+'>Все группы</option>'+
    g.map(function(n){ return '<option value="'+esc(n)+'"'+(gf===n?' selected':'')+'>'+esc(n)+'</option>'; }).join('')+
    '</select></label>';
}
function setGF(n){
  gf=n; q=''; attendanceMode='all';
  if(screen==='main') rememberClass();
  render();
}
function list(b){
  if (COACH && lockedDate(curIso())) return '<div class="roll-empty">В этом филиале нет занятия за сегодня или вчера. Выберите другой филиал.</div>';
  if (!b.kids.length) return COACH ? '<div class="empty"><h3>Пока нет детей</h3>В этом филиале ещё нет учеников.</div>' : '<div class="empty"><h3>Пока нет детей</h3>Добавьте первого на вкладке «Ученики».<button class="btn p" style="max-width:260px;margin:16px auto 0" onclick="go(\'kids\')">Открыть «Ученики»</button></div>';
  var s=curIso();
  var full=roster(b);
  var pool=full.filter(function(k){return attendanceMode==='all'||!!k.attendance[s]===(attendanceMode==='in');});
  var act=pool;
  var debts=pool.filter(isDebtor);
  var h='<div class="filterrow">'+gchips(b.kids)+
      '<button class="sortbtn'+(sortMode!=='sheet'?' on':'')+(showSort?' open':'')+'" onclick="toggleSort()" aria-expanded="'+(showSort?'true':'false')+'" aria-label="Порядок списка">'+
      IC.sort+(SORTNAME[sortMode]?'<span>'+SORTNAME[sortMode]+'</span>':'')+'</button></div>'+
    (showSort?('<div class="sortbar"><button class="'+(sortMode==='sheet'?'on':'')+'" onclick="setSort(\'sheet\')">Свой порядок</button>'+
        '<button class="'+(sortMode==='visits'?'on':'')+'" onclick="setSort(\'visits\')">Посещаемость</button>'+
        (COACH?'':'<button class="'+(sortMode==='debt'?'on':'')+'" onclick="setSort(\'debt\')">Долги'+(debts.length?' <b>'+debts.length+'</b>':'')+'</button>')+'</div>'):'');
  if (sortMode==='debt'){
    if (!debts.length) return h+'<div class="empty"><h3>Долгов нет</h3>У всех детей баланс в плюсе или в нуле.</div>';
    var dk=debts.slice().sort(function(x,y){ return x.remainder-y.remainder; });
    var total=dk.reduce(function(a,k){ return a+k.remainder; },0);
    return h+'<div class="grp"><div class="gh"><span>Должники</span><span>'+rub(-total)+'</span></div>'+
      dk.map(function(k){ return kidCard(k,s); }).join('')+'</div>';
  }
  if(!act.length) return h+'<div class="roll-empty">'+(attendanceMode==='out'?'Все отмечены':'Пока никто не отмечен')+'</div>';
  h+='<div id="no-matches" class="roll-empty" hidden>Никого не нашли. Проверьте имя или группу.</div>';
  var g=groups({kids:act}), totals=groups({kids:full});
  h+=g.order.map(function(name){
    var kk=sortKids(g.map[name]);
    var came=totals.map[name].filter(function(k){return k.attendance[s];}).length;
    return '<div class="grp"><div class="gh"><span>'+esc(name)+'</span><span>'+came+' / '+totals.map[name].length+'</span></div>'+
      kk.map(function(k){ return kidCard(k,s); }).join('')+'</div>';
  }).join('');
  return h;
}
function filter(){
  var v=q.trim().toLowerCase();
  document.querySelectorAll('.card[data-n]').forEach(function(e){ e.hidden = !!v && e.getAttribute('data-n').indexOf(v)<0; });
  var empty=$('no-matches'); if(empty) empty.hidden=!v || !!document.querySelector('.card[data-n]:not([hidden])');
  document.querySelectorAll('.grp').forEach(function(g){ g.hidden = !!v && !g.querySelector('.card:not([hidden])'); });
}

function moveKid(id, dir){
  var branch=bname(), b0=B(), k=kid(id);
  if (!k) return;
  var same=b0.kids.filter(function(x){ return x.group===k.group; });
  var i=same.indexOf(k), j=i+(dir<0?-1:1);
  if (i>=0 && j>=0 && j<same.length){                    // меняем местами сразу на экране
    var a=b0.kids.indexOf(same[i]), b2=b0.kids.indexOf(same[j]);
    b0.kids[a]=same[j]; b0.kids[b2]=same[i];
    cacheSave(S); render(); openKid(id);
  }
  begin();
  send('moveChild',[branch,id,dir]).then(function(b){
    if (b && b.queued) return;
    if (b && b.kids){ putBranch(branch,b); cacheSave(S); render(); refreshSheet(); }
  }).catch(function(e){ toast('Порядок не сохранился: '+e.message); }).then(function(){ end(); });
}

// ======== новая навигация и экраны ========
function branchScreen(s){ return s==='main'||s==='home'||s==='kids'||s==='pay'||s==='sched'||s==='tasks'; }
function navHtml(active){
  var n=activeLeads().length;
  var it=[['home','Главная',IC.home],['main','Отметки',IC.cal],['kids','Ученики',IC.users],['pay','Оплаты',IC.wallet],['more','Ещё',IC.more]];
  return '<nav class="bar" aria-label="Основная навигация">'+it.map(function(x){
    return '<button class="'+(x[0]===active?'on':'')+'"'+(x[0]===active?' aria-current="page"':'')+' onclick="go(\''+x[0]+'\')">'+x[2]+'<span>'+x[1]+'</span>'+(x[0]==='more'&&n?'<b class="nb">'+n+'</b>':'')+'</button>';
  }).join('')+'</nav>';
}
function go(s){
  if (COACH && s!=='main' && s!=='start') s='main';           // тренеру доступны только отметки
  closeSheet();
  if(screen!==s){
    q=''; clearUndo();
    if(screen==='home' && s==='pay') payBranch=hb;
    if(screen==='home' && s==='kids'){ kidsBranch=hb; kidsGroup=''; }
  }
  screen=s; render();
  if (s==='home'||s==='pay') loadPayLog();
}
function topbar(t, sub, br){
  return '<div class="top"><div class="row"><div class="logo"><img src="assets/crew-mark.svg" alt=""></div>'+
    '<div class="grow"><div class="title">'+t+'</div><div class="sub">'+sub+'</div></div>'+
    '<button class="ib" onclick="openSettings()" aria-label="Настройки">'+IC.gear+'</button></div>'+(br?tabsHtml():'')+'</div>';
}
function initials(n){ var w=String(n).trim().split(/\s+/); return ((w[0]||'?').charAt(0)+(w[1]?w[1].charAt(0):'')).toUpperCase(); }
var AVC=[['#E8EDFF','#4058D8'],['#E8EDF5','#334155'],['#E7F3F5','#176B78'],['#E9F5EF','#24764F'],['#EEE9FF','#6546A5'],['#E4F0FF','#245C9A']];
function avatar(n){ var c=AVC[(String(n).charCodeAt(0)+String(n).length)%AVC.length]; return '<div class="av" style="background:'+c[0]+';color:'+c[1]+'">'+esc(initials(n))+'</div>'; }

// --- журнал оплат (для «Оплаты» и плитки на главной) ---
var logError=false, reloadLog=false, payLog=null, payLogAt=0, payLogLoading=false, paySeg='log', payBranch=-1, kf='all', hb=-1;
function curPayLog(){
  if (payLog) return payLog;
  try{ var v=JSON.parse(localStorage.getItem('bk72_paylog')||'null'); if (v && S && v.scope===S.scope && v.k===S.monthLabel && Array.isArray(v.l) && (!v.l.length || v.l.every(function(x){return Number(x.row)>1 && x.childId && x.branch;}))){ payLog=v.l; payLogAt=v.t||0; return v.l; } }catch(e){}
  return null;
}
function loadPayLog(force){
  if (!API || !S || !isOnline() || COACH) return;
  if(payLogLoading){if(force)reloadLog=true;return;}
  if (!force && curPayLog() && Date.now()-payLogAt < 120000) return;      // свежее — хватит и сохранённого
  var scope=S.scope;
  payLogLoading=true; logError=false;
  api('getPaymentLog',[10000]).then(function(l){
    if(!S || S.scope!==scope || reloadLog) return;
    if(!Array.isArray(l) || l.length>=10000) throw Error('Неполный журнал');
    payLog=l; payLogAt=Date.now();
    try{ localStorage.setItem('bk72_paylog', JSON.stringify({scope:scope,k:S.monthLabel, t:payLogAt, l:payLog})); }catch(e){}
  }).catch(function(){logError=true;}).then(function(){
    payLogLoading=false;
    if(reloadLog || (S && S.scope!==scope)){reloadLog=false;loadPayLog(true);}
    if(screen==='home'||screen==='pay')render();
  });
}
function monthPay(sel){
  var source=curPayLog(); if(!source||!S||!S.month) return null;
  var branchName = (typeof sel==='number' && sel>=0) ? branches()[sel] : null;
  var list=source.filter(function(r){
    if (branchName && r.branch!==branchName) return false;
    var parts=String(r.date||'').split('.');
    var month=Number(parts[1]), year=Number(parts[2]);
    return (!month || month===S.month.monthIdx+1) && (!year || year===S.month.year);
  });
  var payments=list.filter(function(r){ return r.kind!=='adjustment'; });
  var n=new Date(S.month.year,S.month.monthIdx+1,0).getDate(), by=[], total=0, i;
  for(i=0;i<=n;i++) by.push(0);
  payments.forEach(function(r){
    var d=parseInt(String(r.date).slice(0,2),10), amount=Number(r.amount)||0;
    total+=amount; if (d>=1 && d<=n && Number(String(r.date).slice(3,5))===S.month.monthIdx+1) by[d]+=amount;
  });
  return {total:total, by:by, days:n, list:list, payments:payments};
}

// --- Главная ---
function setHB(i){ hb=i; render(); }
var GOES_DAYS = 28;                 // «ходит» = был хотя бы раз за последние 4 недели
/** Ходит ли ребёнок: была отметка за последние 4 недели (этот месяц + прошлый из архива). */
function goes(k){
  var t=today(), lim=addDays(t,-GOES_DAYS);
  var hit=function(iso){ return iso>lim && iso<=t; };
  return Object.keys(k.attendance||{}).some(hit) || (k.hist||[]).some(hit);
}
function homeStats(sel){
  var data=scopedRoster(sel);
  return {kids:data.confirmed.length,goes:data.confirmed.filter(function(r){return goes(r.k);}).length,
    debt:-data.amount,debtN:data.debts.length,missing:data.missing};
}

// --- Задачи: появляются сами по данным таблицы ---
var CALL_SNOOZE = 14, ADS_SNOOZE = 30, ADS_DROP = 0.15, SHIRT_DAYS = 365;
function tstate(){ var t=(S&&S.tasks)||{}; t.call=t.call||{}; t.shirt=t.shirt||{}; t.ads=t.ads||''; if(S) S.tasks=t; return t; }
/** Средняя посещаемость: последние 4 недели против 4 недель до них. */
function attTrend(sel){
  var t=today(), a1=addDays(t,-28), a0=addDays(t,-56), now=[], was=[];
  branches().forEach(function(n,i){
    if (sel>=0 && sel!==i) return;
    var b=S.branches[n]; if(!b||b.error) return;
    (b.sessions||[]).forEach(function(x){ if (x.iso>a1 && x.iso<=t) now.push(x.n); else if (x.iso>a0 && x.iso<=a1) was.push(x.n); });
  });
  var avg=function(a){ return a.length ? a.reduce(function(s,x){ return s+x; },0)/a.length : 0; };
  return {now:avg(now), was:avg(was), nNow:now.length, nWas:was.length, drop: (was.length && avg(was)) ? 1-avg(now)/avg(was) : 0};
}
function homeTasks(sel){
  var T=tstate(), t=today(), out=[], calls=[], shirts=[];
  branches().forEach(function(n,i){
    if (sel>=0 && sel!==i) return;
    var b=S.branches[n]; if(!b||b.error) return;
    var gs={};
    b.kids.forEach(function(k){
      if (k.pendingNew) return;
      gs[k.group]=1;
      if (k.missed>=AWAY && !(T.call[k.id] && T.call[k.id]>addDays(t,-CALL_SNOOZE))) calls.push({k:k, branch:n});
    });
    Object.keys(gs).forEach(function(g){ var key=n+'|'+g, d=T.shirt[key]; if (!d || d<=addDays(t,-SHIRT_DAYS)) shirts.push({key:key, branch:n, group:g, last:d||''}); });
  });
  if (calls.length){
    calls.sort(function(x,y){ return (y.k.missed-x.k.missed) || x.k.name.localeCompare(y.k.name,'ru'); });
    out.push({type:'call', ic:IC.phone, title:'Обзвонить '+calls.length+' '+plural(calls.length,'ребёнка','детей','детей'),
      sub:'не были '+AWAY+' и больше занятий подряд', items:calls});
  }
  var tr=attTrend(sel);
  if (tr.nNow>=2 && tr.nWas>=2 && tr.drop>=ADS_DROP && !(T.ads && T.ads>addDays(t,-ADS_SNOOZE))){
    out.push({type:'ads', ic:IC.mega, title:'Заказать рекламу', bad:true,
      sub:'посещаемость упала на '+Math.round(tr.drop*100)+'%: '+tr.now.toFixed(1).replace('.',',')+' вместо '+tr.was.toFixed(1).replace('.',',')+' детей на занятии', trend:tr});
  }
  if (shirts.length){
    out.push({type:'shirt', ic:IC.shirt, title:'Сделать футболки', sub:shirts.length+' '+plural(shirts.length,'группа','группы','групп')+' · раз в год', items:shirts});
  }
  return out;
}
/** Экран «Задачи»: открывается плиткой на главной и из «Ещё». */
function renderTasks(){
  var list=homeTasks(hb);
  var h='<div class="top"><div class="row"><button class="ib" onclick="go(\'home\')" aria-label="Назад">'+IC.back+'</button>'+
    '<div class="grow"><div class="title">Задачи</div><div class="sub">'+(hb>=0?esc(branches()[hb]):'все филиалы')+' · появляются сами</div></div>'+
    '<button class="ib" onclick="openSettings()" aria-label="Настройки">'+IC.gear+'</button></div>'+
    '<div class="tabs">'+['Все филиалы'].concat(branches()).map(function(n,i){ return '<div class="tab'+(i-1===hb?' on':'')+'" onclick="hb='+(i-1)+';render()">'+esc(n)+'</div>'; }).join('')+'</div></div>'+
    '<div class="content">';
  if (!list.length) h+='<div class="empty"><h3>Задач нет</h3>Никого не нужно обзванивать, посещаемость не падает, футболки в этом году сделаны.</div>';
  else h+=list.map(function(x){
    return '<button class="row2 task'+(x.bad?' bad':'')+'" onclick="openTask(\''+x.type+'\')">'+x.ic+'<div class="grow"><b>'+esc(x.title)+'</b><span>'+esc(x.sub)+'</span></div>'+IC.chev+'</button>';
  }).join('');
  h+='<div class="hint" style="margin-top:14px">Задачи ставятся автоматически по данным таблицы: <b>обзвонить</b> — кто пропустил '+AWAY+' занятия подряд; <b>реклама</b> — если посещаемость за 4 недели упала на '+Math.round(ADS_DROP*100)+'% и больше; <b>футболки</b> — каждой группе раз в год.</div>';
  $('app').innerHTML=h+'</div>'+navHtml('home');
}
function telHref(p){ var d=String(p||'').replace(/\D/g,''); if(d.length===11&&d[0]==='8') d='7'+d.slice(1); if(d.length===10) d='7'+d; return d.length>=11?'tel:+'+d:''; }
var taskBusy=false;
function taskMark(type, key, undo){
  if (taskBusy) return;
  if (!isOnline()){ toast('Нет связи — отметьте задачу, когда появится интернет'); return; }
  var T=tstate(), d=today();                                   // сразу на экране
  if (type==='ads') T.ads=undo?'':d; else if (undo) delete T[type][key]; else T[type][key]=d;
  render(); openTask(type, true);
  taskBusy=true; begin();
  api('taskDone',[type,key||'',!!undo],20000).then(function(r){ if (r) S.tasks=r; cacheSave(S); })
    .catch(function(e){ toast('Не сохранилось: '+e.message); load(true); })
    .then(function(){ taskBusy=false; end(); render(); if (sheetKey==='task:'+type) openTask(type, true); });
}
function openTask(type, keep){
  var x=homeTasks(hb).filter(function(z){ return z.type===type; })[0], h='';
  if (type==='call'){
    h='<h2>Обзвонить</h2><div class="sub">Дети, которые не были '+AWAY+' и больше занятий подряд. После звонка нажмите «Готово» — ребёнок пропадёт из списка на '+CALL_SNOOZE+' дней.</div>';
    h+= x ? x.items.map(function(it){
      var k=it.k, tels=[k.phone1,k.phone2].filter(function(p){ return telHref(p); });
      return '<div class="tcard"><div class="main"><div class="nm">'+esc(k.name)+'</div><div class="hint" style="margin:2px 0 0">'+esc(k.group)+' · '+esc(it.branch)+' · '+(k.lastVisit?'был '+lbl(k.lastVisit):'ещё не был')+' · '+k.missed+' '+plural(k.missed,'пропуск','пропуска','пропусков')+'</div>'+
        '<div class="tact">'+(tels.length?tels.map(function(p){ return '<a class="mini-btn ghost" href="'+telHref(p)+'">'+IC.phone+esc(p)+'</a>'; }).join(''):'<span class="hint">телефона нет</span>')+
        '<button class="mini-btn" onclick="taskMark(\'call\',\''+k.id+'\')">Готово</button></div></div></div>';
    }).join('') : '<div class="hint" style="margin-top:12px">Список пуст — всех обзвонили.</div>';
  } else if (type==='ads'){
    var tr=x?x.trend:attTrend(hb);
    h='<h2>Заказать рекламу</h2><div class="sub">Задача появляется сама, когда средняя посещаемость за последние 4 недели падает на '+Math.round(ADS_DROP*100)+'% и больше.</div>'+
      '<div class="tstats"><div><b>'+tr.now.toFixed(1).replace('.',',')+'</b><span>детей на занятии<br>последние 4 недели</span></div><div><b>'+tr.was.toFixed(1).replace('.',',')+'</b><span>детей на занятии<br>4 недели до этого</span></div></div>'+
      '<div class="hint">Новых записей на пробное за 30 дней: <b>'+recentLeads()+'</b>. Ссылка на форму записи для рекламы — в Настройках.</div>'+
      (x?'<button class="btn p" onclick="taskMark(\'ads\')">Заказал(а) рекламу</button><div class="hint" style="text-align:center">Задача скроется на '+ADS_SNOOZE+' дней.</div>':'<div class="hint">Сейчас задачи нет.</div>');
  } else if (type==='shirt'){
    var T=tstate(), all=[];
    branches().forEach(function(n,i){
      if (hb>=0 && hb!==i) return;
      var b=S.branches[n]; if(!b||b.error) return; var gs={};
      b.kids.forEach(function(k){ if(!k.pendingNew) gs[k.group]=(gs[k.group]||0)+1; });
      Object.keys(gs).forEach(function(g){ all.push({key:n+'|'+g, branch:n, group:g, n:gs[g], last:T.shirt[n+'|'+g]||''}); });
    });
    h='<h2>Футболки группам</h2><div class="sub">Раз в год у каждой группы. Когда сделали — нажмите «Сделали», задача вернётся через год.</div>';
    h+=all.map(function(g){
      var due=!g.last || g.last<=addDays(today(),-SHIRT_DAYS);
      return '<div class="tcard"><div class="main"><div class="nm">'+esc(g.group)+'</div><div class="hint" style="margin:2px 0 0">'+esc(g.branch)+' · '+g.n+' '+plural(g.n,'ребёнок','ребёнка','детей')+' · '+(g.last?'последний раз '+lbl(g.last)+'.'+g.last.slice(0,4):'ещё не отмечали')+'</div></div>'+
        (due?'<button class="mini-btn" onclick="taskMark(\'shirt\',this.getAttribute(\'data-k\'))" data-k="'+esc(g.key)+'">Сделали</button>'
            :'<button class="mini-btn ghost" onclick="taskMark(\'shirt\',this.getAttribute(\'data-k\'),true)" data-k="'+esc(g.key)+'">Отменить</button>')+'</div>';
    }).join('');
  }
  sheet(h+'<button class="btn q" onclick="closeSheet()">Закрыть</button>', 'task:'+type);
}
function recentLeads(){ var lim=addDays(today(),-30), n=0; (S.leads||[]).forEach(function(l){ var c=String(l.created||''), iso=c.length===10?c.slice(6)+'-'+c.slice(3,5)+'-'+c.slice(0,2):''; if (iso>lim) n++; }); return n; }

function whenLbl(iso){
  var t=today(), d=new Date(iso+'T12:00:00'), tm=addDays(t,1);
  if (iso===t) return 'Сегодня'; if (iso===tm) return 'Завтра';
  return DOW[d.getDay()].toLowerCase()+', '+d.getDate()+' '+GEN[d.getMonth()];
}
function upcoming(sel){
  var t=today(), out=[], p=t.split('-'), w=(new Date(Date.UTC(+p[0],+p[1]-1,+p[2])).getUTCDay()+6)%7, end=addDays(t,6-w);
  branches().forEach(function(n,i){
    if (sel>=0 && sel!==i) return;
    var b=S.branches[n]; if(!b||b.error) return;
    (b.dates||[]).forEach(function(d){ if (d.iso>=t && d.iso<=end) out.push({bi:i,name:n,iso:d.iso,kids:b.kids.length}); });
  });
  out.sort(function(x,y){ return x.iso<y.iso?-1:(x.iso>y.iso?1:x.bi-y.bi); });
  return out;
}
function goTrain(i, iso){ bi=i; resetRoster(); try{localStorage.setItem('bk72_branch',i);}catch(e){} sel[bname()]=iso; rememberClass(); q=''; screen='main'; render(); }
function alertsHtml(names){
  return (updateReady?'<div class="banner"><span>Вышла новая версия приложения.</span><button onclick="reloadSafely()">Обновить</button></div>':'')+
    (S.transition?'<div class="banner"><span>Смена месяца не завершилась (сбой связи с Google). Отметки сохранены в архиве.</span><button onclick="newMonth(true)">Завершить</button></div>':(monthBehind()?('<div class="banner"><span>Начался новый месяц, а таблица ещё за <b>'+esc(S.monthLabel)+'</b>.</span><button onclick="newMonth()">Открыть новый месяц</button></div>'):''))+
    names.map(calWarn).join('');
}
// A decorative ribbon, separate from the actual payment chart.
function orbitArt(){
  var lines='';
  for(var i=0;i<25;i++){
    lines+='<ellipse cx="124" cy="90" rx="'+(45+i*2.35)+'" ry="38" transform="rotate('+(-65+i*3.7)+' 124 90)" stroke-opacity="'+(.33+.022*i)+'"/>';
  }
  return '<svg aria-hidden="true" class="orbit" viewBox="0 0 240 180" fill="none" stroke="currentColor" stroke-width="1.3">'+lines+'</svg>';
}
function metric(ic,label,value,caption,click,kind){
  return '<button class="metric '+kind+'" onclick="'+click+'"><span class="metric-cap">'+ic+esc(label)+IC.chev+'</span>'+
    '<strong>'+esc(value)+'</strong><small>'+esc(caption)+'</small></button>';
}
function renderHome(){
  var st=homeStats(hb), mp=monthPay(hb), nl=activeLeads().length, tk=homeTasks(hb);
  var names=hb>=0?[branches()[hb]]:branches();
  var h='<div class="content home overview"><header class="mast"><strong class="overview-title">Главная</strong><img src="assets/crew-wordmark-blue.svg" alt="CREW">'+
    '<span>'+esc(humanDate(today()))+(isOnline()?'':' · офлайн')+'</span><button class="ib" onclick="openSettings()" aria-label="Настройки">'+IC.gear+'</button></header>'+
    scopeBar(hb,'setHB')+missingNotice(st.missing)+
    '<section class="hub"><button class="income-panel" onclick="paySeg=\'log\';go(\'pay\')">'+orbitArt()+
    '<span class="income-caption">Поступления · '+esc(S.monthLabel.toLowerCase())+'</span>'+
    '<strong>'+(mp?rub(mp.total):payLogLoading?'…':'Нет данных')+'</strong>'+
    '<span class="income-link">'+(logError?'Журнал не обновлён':'История оплат')+' '+IC.chev+'</span></button>'+
    '<div class="metrics">'+
    metric(IC.warn,'Долги',st.missing.length && !st.debtN?'—':rub(-st.debt),st.debtN?st.debtN+' '+plural(st.debtN,'должник','должника','должников'):st.missing.length?'Проверьте филиалы':'Нет долгов',
      "paySeg='debt';go('pay')",st.debtN?'due':'')+
    metric(IC.users,'Ходят',st.goes+' из '+st.kids,'За 4 недели',"kf='act';go('kids')",'students')+
    metric(IC.task,'Задачи',tk.length,tk.length?'К выполнению':'Всё сделано',"go('tasks')",'plans')+
    '</div></section>'+alertsHtml(names);
  if (nl) h+='<button class="row2" onclick="openLeads()"><div class="grow"><b>Записались на пробное</b><span>ждут зачисления в группу</span></div><i class="cnt2">'+nl+'</i>'+IC.chev+'</button>';
  var up=upcoming(hb);
  h+='<div class="home-layout"><section class="home-schedule"><div class="home-section-head"><div><div class="eyebrow">ТРЕНИРОВКИ</div><h2>На этой неделе</h2></div><button class="text-action" onclick="openSchedule()">Расписание '+IC.chev+'</button></div>';
  h+='<div class="up-list">'+(up.length ? up.map(function(u){
      return '<div class="up'+(u.iso===today()?' today':'')+'" onclick="goTrain('+u.bi+',\''+u.iso+'\')"><div class="up-date"><span>'+esc(whenLbl(u.iso))+'</span><i></i></div><div class="grow"><div class="uw">'+esc(u.name)+'</div><div class="us">'+u.kids+' '+plural(u.kids,'ребёнок','ребёнка','детей')+'</div></div><span class="chev">'+IC.chev+'</span></div>';
    }).join('') : '<div class="hint" style="padding:12px 2px">На этой неделе занятий больше нет. Весь месяц — в «Все расписание».</div>')+'</div></section>';
  h+='<aside class="home-aside"><section class="aside-card"><div class="aside-title"><div><div class="eyebrow">СТРУКТУРА CREW</div><h2>Площадки</h2></div><span class="aside-count">'+branches().length+'</span></div>';
  h+=branches().map(function(n,i){
    var kids=scopedRoster(i).confirmed.map(function(r){return r.k;}), gn=kids.filter(goes).length;
    return '<button class="branch-row'+(hb===i?' active':'')+'" onclick="setHB('+i+')"><span class="branch-dot"></span><span class="branch-copy"><b>'+esc(n)+'</b><small>ходят '+gn+' из '+kids.length+'</small></span><strong>'+gn+'</strong>'+IC.chev+'</button>';
  }).join('');
  h+='</section></aside></div>';
  $('app').innerHTML=h+'</div>'+navHtml('home');
}

// --- Ученики ---
function setKF(f){ kf=f; q=''; render(); }
function setKidsBranch(i){ kidsBranch=i; kidsGroup=''; q=''; motionRequested=true; render(); }
function chooseAdd(){
  if(kidsBranch>=0 || branches().length===1){addIn(kidsBranch>=0?kidsBranch:0);return;}
  sheet('<h2>Выберите филиал</h2>'+branches().map(function(name,i){
    return '<button class="btn s" onclick="addIn('+i+')">'+esc(name)+'</button>';
  }).join('')+'<button class="btn q" onclick="closeSheet()">Отмена</button>','choose-branch');
}
function addIn(i){
  if(scopedRoster(i).missing.length){toast('Сначала обновите филиал');return;}
  detailBranch=branches()[i]; openAdd();
}
function renderKids(){
  var data=scopedRoster(kidsBranch), all=data.rows;
  var names=Array.from(new Set(all.map(function(r){return r.k.group;})));
  if(names.indexOf(kidsGroup)<0) kidsGroup='';
  var pool=all.filter(function(r){return !kidsGroup || r.k.group===kidsGroup;});
  var sets={all:pool,act:pool.filter(function(r){return !r.k.pendingNew && goes(r.k);}),
    debt:pool.filter(function(r){return isDebtor(r.k);})};
  var list=sets[kf]||pool;
  var h=topbar('Ученики',esc(scopeLabel(kidsBranch)),false)+'<div class="content directory">'+scopeBar(kidsBranch,'setKidsBranch')+
    missingNotice(data.missing)+'<input class="search" id="q" type="search" placeholder="Поиск по имени" value="'+esc(q)+'" oninput="q=this.value;filter()">'+
    (names.length>1?'<label class="group-filter"><span>Группа</span><select onchange="kidsGroup=this.value;q=\'\';render()"><option value="">Все группы</option>'+
       names.map(function(n){return '<option value="'+esc(n)+'"'+(kidsGroup===n?' selected':'')+'>'+esc(n)+'</option>';}).join('')+'</select></label>':'')+
    '<div class="seg">'+[['all','Все'],['act','Ходят'],['debt','Долги']].map(function(x){
      return '<button class="'+(kf===x[0]?'on':'')+'" onclick="setKF(\''+x[0]+'\')">'+x[1]+' <b>'+sets[x[0]].length+'</b></button>';
    }).join('')+'</div>';
  if(!list.length && !data.missing.length) h+='<div class="roll-empty">'+(kf==='debt'?'По выбранным фильтрам долгов нет':'Нет учеников по выбранным фильтрам')+'</div>';
  if(list.length) h+='<div id="no-matches" class="roll-empty" hidden>Никого не нашли. Проверьте имя или группу.</div>';
  var sections=new Map();
  list.forEach(function(r){
    var key=JSON.stringify([r.branch,r.k.group]);
    if(!sections.has(key)) sections.set(key,[]);
    sections.get(key).push(r);
  });
  sections.forEach(function(rows){
    var title=(kidsBranch===-1?rows[0].branch+' · ':'')+rows[0].k.group;
    h+='<div class="grp"><div class="gh"><span>'+esc(title)+'</span><span>'+rows.length+'</span></div>'+
      rows.map(function(r){
        var k=r.k;
        return '<div class="card" data-n="'+esc(k.name.toLowerCase())+'"'+childAttrs(r)+(k.pendingNew?'':' onclick="openScoped(this,false)"')+'>'+avatar(k.name)+
          '<div class="main"><div class="nm">'+esc(k.name)+'</div><div class="meta">'+
          (k.pendingNew?'<span class="pill miss">Ждёт отправки</span>':'<span class="pill grp0">'+k.visits+' зан.'+(k.payType==='РАЗОВОЕ'?' · разовое':'')+'</span>')+
          (isDebtor(k)?'<span class="pill debt">Долг '+rub(-k.remainder)+'</span>':'')+
          (away(k)?'<span class="pill miss">'+k.missed+' '+plural(k.missed,'пропуск','пропуска','пропусков')+' подряд</span>':'')+
          '</div></div><span class="chev">'+IC.chev+'</span></div>';
      }).join('')+'</div>';
  });
  $('app').innerHTML=h+'</div><button class="fab" onclick="chooseAdd()" aria-label="Добавить ребёнка">'+IC.plus+'</button>'+navHtml('kids');
  filter();
}

// --- Оплаты ---
var deletingPaymentRows={};
function removePayment(rowNum, childIdEncoded, amount, branchEncoded){
  var childId='', branch='';
  try{ childId=decodeURIComponent(childIdEncoded||''); branch=decodeURIComponent(branchEncoded||''); }catch(e){}
  if (!rowNum || !childId || !branch || !(Number(amount)>0)) { toast('Не удалось определить оплату. Обновите список.'); return; }
  if (deletingPaymentRows[rowNum]) return;
  if (!confirm('Удалить оплату '+rub(amount)+' для '+(payLog||[]).filter(function(x){return Number(x.row)===Number(rowNum);}).map(function(x){return x.name;})[0]+'?\n\nСумма будет вычтена из баланса ребёнка. Это действие нельзя отменить.')) return;
  deletingPaymentRows[rowNum]=true;
  var requestId=(window.crypto && crypto.randomUUID ? crypto.randomUUID() : ('bk72-del-'+Date.now()+'-'+Math.random().toString(36).slice(2)));
  api('deletePayment',[Number(rowNum),childId,Number(amount),branch],30000,false,requestId).then(function(){
    toast('Оплата удалена, баланс пересчитан');
    payLog=null; payLogAt=0; kidLog={};
    try{ localStorage.removeItem('bk72_paylog'); }catch(e){}
    load(false);
    loadPayLog(true);
  }).catch(function(e){ toast('Не удалось удалить оплату: '+e.message); loadPayLog(true); }).then(function(){
    delete deletingPaymentRows[rowNum];
    if(screen==='pay') render();
  });
}
function openBalanceAdjust(id){
  var k=kid(id); if(!k) return;
  sheet('<h2>Корректировка баланса</h2><div class="sub">'+esc(k.name)+' · сейчас '+rub(k.balance)+'</div><div style="height:12px"></div>'+
    '<div class="field"><label for="badelta">Сумма, ₽</label><input id="badelta" type="number" inputmode="decimal" placeholder="Например, 500 или -300"></div>'+
    '<div class="hint">Положительное число увеличит баланс, отрицательное уменьшит. Это не оплата — операция попадёт в отдельный журнал корректировок.</div>'+
    '<div class="field"><label for="bareason">Причина</label><input id="bareason" maxlength="200" placeholder="Например, возврат или исправление ошибки"></div>'+
    '<button class="btn p" id="bago" onclick="doBalanceAdjust(\''+id+'\')">Сохранить корректировку</button><button class="btn q" onclick="openKid(\''+id+'\')">Отмена</button>', 'balance-adjust:'+id);
}
function doBalanceAdjust(id){
  var delta=Number($('badelta').value), reason=$('bareason').value.trim(), branch=bname();
  if(!Number.isFinite(delta)||!delta||Math.abs(delta)>10000000){toast('Укажите корректную ненулевую сумму');return;}
  if(!reason){toast('Укажите причину корректировки');return;}
  if(!isOnline()){toast('Корректировка доступна только при подключении к интернету');return;}
  $('bago').disabled=true;
  var pendingKey='bk72_adjust_'+encodeURIComponent(branch)+'_'+encodeURIComponent(id), requestId='';
  try {
    var saved=JSON.parse(localStorage.getItem(pendingKey)||'null');
    if(saved && saved.scope!==S.scope){
      toast('Сначала сверьте предыдущую корректировку с журналом');$('bago').disabled=false;return;
    }
    if(saved&&Number(saved.delta)===delta&&String(saved.reason)===reason) requestId=String(saved.id||'');
  } catch(e) {}
  if(!requestId) {
    requestId=(window.crypto&&crypto.randomUUID?crypto.randomUUID():('bk72-adj-'+Date.now()+'-'+Math.random().toString(36).slice(2)));
    try{localStorage.setItem(pendingKey,JSON.stringify({id:requestId,scope:S.scope,delta:delta,reason:reason}));}catch(e){
      toast('Не удалось сохранить номер операции');$('bago').disabled=false;return;
    }
  }
  begin();
  api('adjustBalance',[branch,id,delta,reason,requestId],30000,false,requestId).then(function(r){
    var k=branch===bname()?kid(id):childAt(branch,id); if(k&&r&&r.balance!==undefined){k.balance=r.balance;k.price=r.price;k.remainder=r.remainder;k.visits=r.visits;}
    cacheSave(S); payLog=null; payLogAt=0; delete kidLog[JSON.stringify([S.scope,branch,id])];
    try{localStorage.removeItem('bk72_paylog');localStorage.removeItem(pendingKey);}catch(e){}
    if(sheetKey==='balance-adjust:'+id && bname()===branch){closeSheet();render();detailBranch=branch;openKid(id);}else render(); loadPayLog(true); toast('Баланс скорректирован на '+(delta>0?'+':'')+rub(delta));
  }).catch(function(e){toast('Не удалось изменить баланс: '+e.message+'. Если повторяете ту же операцию, не меняйте сумму и причину.');var x=$('bago');if(x)x.disabled=false;}).then(function(){end();});
}

function setPS(s){ paySeg=s; motionRequested=true; render(); if (s==='log') loadPayLog(); }
function setPayBranch(i){ payBranch=i; motionRequested=true; render(); }
function renderPay(){
  var data=scopedRoster(payBranch), mp=monthPay(payBranch), debts=data.debts;
  var h=topbar('Оплаты',esc(scopeLabel(payBranch))+' · '+esc(S.monthLabel),false)+'<div class="content finance">'+
    scopeBar(payBranch,'setPayBranch')+
    '<div class="seg">'+[['log','Оплаты',''],['abon','Абонементы',''],['debt','Долги',debts.length]].map(function(x){
      return '<button class="'+(paySeg===x[0]?'on':'')+'" onclick="setPS(\''+x[0]+'\')">'+x[1]+(x[2]!==''?' <b>'+x[2]+'</b>':'')+'</button>';
    }).join('')+'</div>';
  if(paySeg!=='log') h+=missingNotice(data.missing);
  if (paySeg==='log'){
    if(logError) h+='<div class="branch-alert">Журнал не обновлён. '+(mp?'Показана сохранённая копия. ':'')+'<button onclick="loadPayLog(true)">Повторить</button></div>';
    if (!mp && !logError) h+='<div class="empty"><h3>'+(isOnline()?'Загружаю оплаты…':'Нет связи')+'</h3>'+(isOnline()?'':'История оплат появится, когда будет интернет.')+'</div>';
    if(mp){
      var max=0, i; for(i=1;i<=mp.days;i++) if (mp.by[i]>max) max=mp.by[i];
      var ax=[1,8,15,22,mp.days].filter(function(v,j,a){ return a.indexOf(v)===j && v<=mp.days; });
      var single=mp.payments.filter(function(r){ return /разов/i.test(String(r.type)); }).length, abon=mp.payments.length-single;
      var avg=mp.payments.length?Math.round(mp.total/mp.payments.length):0;
      var days=0; for(i=1;i<=mp.days;i++) if (mp.by[i]) days++;
      h+='<div class="big">'+rub(mp.total)+'</div><div class="bigs">Поступления за '+esc(S.monthLabel.toLowerCase())+'</div>'+
        '<div class="pstats">'+mp.payments.length+' '+plural(mp.payments.length,'оплата','оплаты','оплат')+
        ' · в среднем <b>'+rub(avg)+'</b> · '+abon+' '+plural(abon,'абонемент','абонемента','абонементов')+
        (single?(', '+single+' '+plural(single,'разовое','разовых','разовых')):'')+
        ' · '+days+' '+plural(days,'день','дня','дней')+' с оплатами</div>'+
        '<div class="bars">'+(function(){ var s=''; for(var d=1;d<=mp.days;d++) s+='<i class="'+(mp.by[d]?'':'z')+'" style="height:'+(mp.by[d]&&max?Math.max(8,Math.round(mp.by[d]/max*100)):4)+'%" title="'+d+': '+rub(mp.by[d])+'"></i>'; return s; })()+'</div>'+
        '<div class="axis">'+ax.map(function(d){ return '<span>'+d+'</span>'; }).join('')+'</div>'+
        '<div class="sech"><b>Последние операции</b></div>';
      h+= mp.list.length ? mp.list.slice(0,100).map(function(r){
        var isAdj=r.kind==='adjustment', amount=isAdj?(r.amount<0?'−':' +')+rub(Math.abs(r.amount)):rub(r.amount);
        return '<div class="card pay-item"><div class="main"><div class="nm">'+esc(r.name)+'</div><div class="hint pay-meta">'+esc(String(r.date).slice(0,5))+' · '+esc(r.type)+(r.branch?' · '+esc(r.branch):'')+(r.reason?' · '+esc(r.reason):'')+'</div></div><div class="am2">'+amount+'</div>'+
          (isAdj?'':'<button class="pay-delete" type="button" title="Удалить оплату" aria-label="Удалить оплату" onclick="removePayment('+Number(r.row)+',\''+encodeURIComponent(String(r.childId||''))+'\','+Number(r.amount)+',\''+encodeURIComponent(String(r.branch||''))+'\')">Удалить</button>')+'</div>';
      }).join('') : '<div class="hint">Операций за этот месяц нет.</div>';
    }
  } else if (paySeg==='abon'){
    var ab=data.confirmed.filter(function(r){return r.k.payType!=='РАЗОВОЕ';});
    h+=ab.length?ab.map(function(r){
      var k=r.k, left=k.price>0?Math.floor(k.remainder/k.price):0;
      var note=k.remainder<0?'Долг':left>0?'Осталось '+left+' '+plural(left,'занятие','занятия','занятий'):k.remainder>0?'Частичная оплата':'Баланс исчерпан';
      return '<div class="card"'+childAttrs(r)+' onclick="openScoped(this,false)">'+avatar(k.name)+'<div class="main"><div class="nm">'+esc(k.name)+'</div>'+
        '<div class="student-meta">'+esc(r.branch)+' · '+esc(k.group)+' · '+note+'</div></div><span class="pill '+money(k.remainder)+'">'+srub(k.remainder)+'</span></div>';
    }).join(''):data.missing.length?'':'<div class="roll-empty">Нет абонементов</div>';
  } else if(!debts.length){
    if(!data.missing.length) h+='<div class="empty"><h3>Долгов нет</h3>'+esc(scopeLabel(payBranch))+' · нет отрицательных остатков</div>';
  } else {
    h+='<section class="debt-total"><div><span>'+(data.missing.length?'По доступным филиалам':'К оплате')+'</span><strong>'+rub(data.amount)+'</strong></div>'+
      '<b>'+debts.length+' '+plural(debts.length,'должник','должника','должников')+'</b></section>'+
      '<div class="debt-list">'+debts.map(function(r){
        var k=r.k;
        return '<article class="debt-row"><button class="debt-person"'+childAttrs(r)+' onclick="openScoped(this,false)">'+avatar(k.name)+
          '<span><strong>'+esc(k.name)+'</strong><small>'+esc(r.branch)+' · '+esc(k.group)+'</small></span></button>'+
          '<div class="debt-actions"><b>'+rub(-k.remainder)+'</b><button'+childAttrs(r)+' onclick="openScoped(this,true)" aria-label="Внести оплату · '+esc(k.name)+'">Оплата</button></div></article>';
      }).join('')+'</div>';
  }
  $('app').innerHTML=h+'</div>'+navHtml('pay');
}

// --- Расписание месяца ---
var MSH=['янв','фев','мар','апр','мая','июн','июл','авг','сен','окт','ноя','дек'];
function monday(iso){ var d=new Date(iso+'T12:00:00'), w=(d.getDay()+6)%7; d.setDate(d.getDate()-w); return d; }
function openSchedule(){
  if(hb>=0){bi=hb;resetRoster();rememberClass();}
  go('sched');
}
function renderSched(){
  var b=B(), t=today();
  var h=topbar('Расписание', esc(S.monthLabel)+' · '+esc(bname()), true)+'<div class="content">';
  if (!b || b.error || !b.dates.length){
    h+='<div class="empty"><h3>Нет дат тренировок</h3>'+(b&&b.error?esc(b.error):'Дни недели выбираются в настройках, календарь собирается по ним.')+'<button class="btn s" style="max-width:260px;margin:14px auto 0" onclick="openSettings()">Открыть настройки</button></div>';
  } else {
    h+=calWarn(bname());
    var weeks=[], map={};
    b.dates.forEach(function(d){ var m=monday(d.iso), k=m.getTime(); if(!map[k]){ map[k]={m:m,list:[]}; weeks.push(map[k]); } map[k].list.push(d); });
    weeks.forEach(function(w){
      var e=new Date(w.m.getTime()); e.setDate(e.getDate()+6);
      var lab=w.m.getDate()+(w.m.getMonth()===e.getMonth()?'':' '+MSH[w.m.getMonth()])+'–'+e.getDate()+' '+MSH[e.getMonth()];
      h+='<div class="grp"><div class="gh"><span>'+lab+'</span><span>'+w.list.length+' '+plural(w.list.length,'занятие','занятия','занятий')+'</span></div>'+
        w.list.map(function(d){
          var n=b.kids.filter(function(k){ return k.attendance[d.iso]; }).length, st=d.iso===t?['g','сегодня']:(d.iso>t?['f','впереди']:['w','прошло']);
          return '<div class="up'+(d.iso===t?' today':'')+'" onclick="goTrain('+bi+',\''+d.iso+'\')"><div class="dbadge"><small>'+d.dow+'</small><b>'+d.label.slice(0,2)+'</b></div>'+
            '<div class="grow"><div class="uw">'+esc(humanDate(d.iso))+' <span class="tag '+st[0]+'">'+st[1]+'</span></div><div class="us">'+esc(bname())+' · '+(d.iso>t?b.kids.length+' '+plural(b.kids.length,'ребёнок','ребёнка','детей'):'пришли '+n+' из '+b.kids.length)+'</div></div><span class="chev">'+IC.chev+'</span></div>';
        }).join('')+'</div>';
    });
    h+='<div class="hint" style="margin-top:6px">Тап по дню открывает отметки на эту дату. Дни недели меняются в настройках.</div>';
  }
  $('app').innerHTML=h+'</div>'+navHtml('more');
}

// --- Ещё ---
function moreRow(ic, t, s, click, badge){
  return '<button class="row2" onclick="'+click+'">'+ic+'<div class="grow"><b>'+t+'</b>'+(s?'<span>'+s+'</span>':'')+'</div>'+(badge?'<i class="cnt2">'+badge+'</i>':'')+IC.chev+'</button>';
}
function renderMore(){
  var n=activeLeads().length, qn=queueCount(), fl=failedGet().length;
  var h=topbar('Ещё', esc(S.ssName||''), false)+'<div class="content">'+
    moreRow(IC.users,'Записались','новички до зачисления в группу',"openLeads()", n||'')+
    moreRow(IC.wallet,'История оплат','все оплаты месяца и график',"paySeg='log';go('pay')")+
    moreRow(IC.cal,'Расписание месяца','все дни тренировок по неделям',"go('sched')")+
    moreRow(IC.task,'Задачи','обзвон, реклама, футболки',"go('tasks')", homeTasks(-1).length||'')+
    moreRow(IC.link,'Тренерский доступ','ссылка для тренера на замену',"openCoachAccess()")+
    moreRow(IC.refresh,'Обновить данные', qn?('ждут отправки: '+qn):(isOnline()?'связь есть':'нет связи'),"toast('Обновляю…');load(true)")+
    moreRow(IC.check,'Проверка таблицы','что скрипт видит в листах',"openDiag()")+
    (fl?moreRow(IC.warn,'Не ушло в таблицу','записи, которые таблица не приняла',"openSettings()",fl):'')+
    '<div class="hint" style="text-align:center;margin-top:18px">Таблица: '+esc(S.ssName||'')+' · '+esc(S.monthLabel)+'</div></div>'+navHtml('more');
  $('app').innerHTML=h;
}

// ======== записались (новички до зачисления) ========
function openLeads(){ closeSheet(); screen='leads'; q=''; render(); load(true); }
function renderLeads(){
  var act=activeLeads(), done=[];
  var h='<div class="top"><div class="row"><div class="logo"><img src="assets/crew-mark.svg" alt=""></div>'+
    '<div class="grow"><div class="title">Записались</div><div class="sub">новички до зачисления в группу</div></div>'+
    '<button class="ib" onclick="openSettings()" aria-label="Настройки">'+IC.gear+'</button></div></div><div class="content">';
  if (!act.length) h+='<div class="empty"><h3>Пока никого нет</h3>Нажмите «+», чтобы записать новичка на пробное занятие. Когда зачислите его в группу — он переедет из этого списка в группу.</div>';
  else {
    if (act.length){
      h+='<div class="grp"><div class="gh"><span>Ждут пробного</span><span>'+act.length+'</span></div>';
      h+=act.map(function(l){
        var when=l.trialLabel?('пробное '+esc(l.trialLabel)):'дата не выбрана';
        return '<div class="card"><div class="main" onclick="openLead(\''+l.id+'\')"><div class="nm">'+esc(l.name)+(l.age?(' <span style="color:var(--muted);font-weight:600">'+esc(l.age)+' лет</span>'):'')+'</div>'+
          '<div class="meta"><span class="pill v">'+esc(when)+'</span><span class="pill ok">'+esc(l.branch||'—')+'</span>'+
          (l.source?('<span class="pill grp">'+esc(l.source)+'</span>'):'')+'</div></div>'+
          '<button class="mark join" onclick="openJoin(\''+l.id+'\')" aria-label="Зачислить">'+IC.plus+'</button></div>';
      }).join('')+'</div>';
    }
    if (done.length){
      h+='<div class="grp"><div class="gh"><span>Зачислены</span><span>'+done.length+'</span></div>';
      h+=done.slice(0,20).map(function(l){
        return '<div class="card"><div class="main" onclick="openLead(\''+l.id+'\')"><div class="nm">'+esc(l.name)+'</div>'+
          '<div class="meta"><span class="pill ok">'+esc(l.group||'в группе')+'</span><span class="pill v">'+esc(l.branch||'')+'</span></div></div></div>';
      }).join('')+'</div>';
    }
  }
  $('app').innerHTML=h+'</div><button class="fab" onclick="openAddLead()" aria-label="Записать новичка">'+IC.plus+'</button>'+navHtml('more');
}
var lbranch=0, ltrial=null;
function openAddLead(){
  lbranch=bi; ltrial=null;
  sheet('<h2>Записать новичка</h2><div class="sub">попадёт во вкладку «Записались», не в таблицу</div><div style="height:12px"></div>'+
    '<div class="field"><label for="ln">Имя ребёнка</label><input id="ln" autocomplete="off"></div>'+
    '<div class="field"><label for="lp">Телефон родителя</label><input id="lp" type="tel" inputmode="tel" placeholder="+7 922 111-22-33"></div>'+
    '<div class="field"><label>Филиал</label><div class="tags" id="lbt">'+branches().map(function(n,i){
      return '<button type="button" class="tag'+(i===lbranch?' on':'')+'" onclick="pickLeadBranch('+i+')">'+esc(n)+'</button>';
    }).join('')+'</div></div>'+
    '<div class="field"><label>Когда придёт на пробное</label><div class="tags" id="ldt">'+leadDays()+'</div></div>'+
    '<div class="field"><label for="lc">Комментарий</label><input id="lc" placeholder="возраст, откуда узнали"></div>'+
    '<button class="btn p" id="lgo" onclick="doAddLead()">Записать</button><button class="btn q" onclick="closeSheet()">Отмена</button>', 'lead');
}
function leadDays(){
  var b=S.branches[branches()[lbranch]]||{}, t=today();
  var ds=(b.dates||[]).filter(function(d){ return d.iso>=t; }).slice(0,8);
  if(!ds.length) ds=(b.dates||[]).slice(-4);
  return ds.map(function(d){
    return '<button type="button" class="tag'+(d.iso===ltrial?' on':'')+'" onclick="pickTrial(\''+d.iso+'\')">'+d.dow+' '+d.label.slice(0,2)+'</button>';
  }).join('')||'<span class="hint">нет дат тренировок</span>';
}
function pickLeadBranch(i){ lbranch=i; ltrial=null; $('lbt').querySelectorAll('.tag').forEach(function(b,j){ b.classList.toggle('on', j===i); }); $('ldt').innerHTML=leadDays(); }
function pickTrial(iso){ ltrial = ltrial===iso ? null : iso; $('ldt').innerHTML=leadDays(); }
function doAddLead(){
  var name=$('ln').value.trim();
  if(!name){ toast('Укажите имя'); return; }
  $('lgo').disabled=true; begin();
  var br=branches()[lbranch], ph=phoneOut('lp'), note=$('lc').value.trim();
  send('addLead',[br, name, ph, ltrial, note])
    .then(function(ls){
      if (ls && ls.queued){
        var d=ltrial?new Date(ltrial+'T12:00:00'):null;
        S.leads=(S.leads||[]); S.leads.unshift({created:'—',branch:br,name:name,phone:ph,trial:ltrial||'',
          trialLabel:d?(pad(d.getDate())+'.'+pad(d.getMonth()+1)):'',status:'Записался',group:'',note:note,id:'tmp-'+Date.now(),offline:true});
        cacheSave(S); closeSheet(); screen='leads'; render(); toast('Запишется в таблицу, когда появится интернет'); return;
      }
      S.leads=ls; cacheSave(S); closeSheet(); screen='leads'; render(); toast(name+' — записан(а)');
    })
    .catch(function(e){ toast('Ошибка: '+e.message); var x=$('lgo'); if(x) x.disabled=false; }).then(function(){ end(); });
}
function lead(id){ var l=leads().filter(function(x){ return x.id===id; }); return l[0]||null; }
function openLead(id){
  var l=lead(id); if(!l) return;
  var ph=l.phone?('<div class="two" style="margin-bottom:12px"><a class="btn s" href="tel:'+esc(l.phone.replace(/[^\d+]/g,''))+'">Позвонить</a>'+
    '<a class="btn g" href="https://wa.me/'+esc(l.phone.replace(/\D/g,''))+'" target="_blank" rel="noopener">WhatsApp</a></div>'):'';
  var facts=[];
  if (l.age) facts.push(esc(l.age)+' лет');
  if (l.parent) facts.push('родитель: '+esc(l.parent));
  if (l.source) facts.push('источник: '+esc(l.source));
  if (l.created) facts.push('заявка '+esc(l.created));
  sheet('<h2>'+esc(l.name)+'</h2><div class="sub">'+esc(l.branch)+' · '+esc(l.status)+(l.trialLabel?' · пробное '+esc(l.trialLabel):'')+'</div><div style="height:12px"></div>'+
    (facts.length?'<div class="hint" style="margin-bottom:8px">'+facts.join(' · ')+'</div>':'')+
    (l.note?'<div class="hint" style="margin-bottom:12px">'+esc(l.note)+'</div>':'')+
    (l.phone?'<div class="field"><label>Телефон</label><div style="font-size:17px;font-weight:650">'+esc(l.phone)+'</div></div>':'')+ph+
    (l.status!==DONE?'<button class="btn p" onclick="openJoin(\''+id+'\')">Зачислить в группу</button>':'<div class="hint">Уже занимается в группе «'+esc(l.group)+'».</div>')+
    '<button class="btn q" onclick="delLead(\''+id+'\')">Удалить запись</button>'+
    '<button class="btn q" onclick="closeSheet()">Закрыть</button>', 'lead:'+id);
}
function isTmp(id){ return String(id).indexOf('tmp-')===0; }
/** Запись, созданная офлайн и ещё не ушедшая в таблицу: убираем её из очереди. */
function dropQueuedLead(l){
  var a=queueGet(), i=-1;
  for (var j=0;j<a.length;j++) if (a[j].action==='addLead' && a[j].params[0]===l.branch && a[j].params[1]===l.name){ i=j; break; }
  if (i>=0){ a.splice(i,1); queueSet(a); }
}
function delLead(id){
  if(!confirm('Удалить запись?')) return;
  var l0=lead(id);
  if (isTmp(id)){
    if (flushing){toast('Дождитесь отправки');return;}
    if (l0) dropQueuedLead(l0);
    S.leads=(S.leads||[]).filter(function(x){ return x.id!==id; });
    cacheSave(S); closeSheet(); render(); toast('Удалено'); return;
  }
  begin();
  send('deleteLead',[id]).then(function(ls){
    if (ls && ls.queued) S.leads=(S.leads||[]).filter(function(x){ return x.id!==id; });
    else S.leads=ls;
    cacheSave(S); closeSheet(); render(); toast('Удалено');
  }).catch(function(e){ toast('Ошибка: '+e.message); }).then(function(){ end(); });
}
var jtype='abon';
function openJoin(id){
  var l=lead(id); if(!l) return;
  jtype='abon';
  var i=branches().indexOf(l.branch); if(i>=0) bi=i;
  var g=groups(B()).order;
  sheet('<h2>Зачислить</h2><div class="sub">'+esc(l.name)+' · '+esc(l.branch)+'</div><div style="height:12px"></div>'+
    '<div class="field"><label>Группа</label><div class="tags" id="jgt">'+
      g.map(function(x,k){ return '<button type="button" class="tag'+(k===0?' on':'')+'" data-g="'+esc(x)+'" onclick="pickGroup(\'jg\',this)">'+esc(x)+'</button>'; }).join('')+
      '<button type="button" class="tag new'+(g.length?'':' on')+'" data-g="__new" onclick="pickGroup(\'jg\',this)">+ новая</button>'+
    '</div><input id="jgn" placeholder="Название новой группы"'+(g.length?' hidden':'')+'></div>'+
    '<div class="field"><label>Как платит</label><div class="pick" id="jp"><button class="on" data-t="abon" onclick="setJ(\'abon\')">Абонемент</button><button data-t="single" onclick="setJ(\'single\')">Разово</button></div></div>'+
    '<div class="field"><label><input id="jfirst" type="checkbox" onchange="toggleJoinPay()"> Сразу принять первый платёж</label></div>'+
    '<div class="field" id="jcountWrap" hidden><label for="jcount">Количество занятий в первом абонементе</label><input id="jcount" type="number" inputmode="numeric" min="1" max="100" value="'+(B().dates.length||8)+'"></div>'+
    '<div class="hint" style="margin-bottom:12px">Ребёнок появится в таблице филиала, телефон перенесётся. Запись получит статус «Занимается».</div>'+
    '<button class="btn p" id="jgo" onclick="doJoin(\''+id+'\')">Зачислить</button><button class="btn q" onclick="openLead(\''+id+'\')">Назад</button>', 'join:'+id);
}
function setJ(t){
  jtype=t;
  document.querySelectorAll('#jp button').forEach(function(b){ b.classList.toggle('on', b.getAttribute('data-t')===t); });
  toggleJoinPay();
}
function toggleJoinPay(){
  var on=$('jfirst')&&$('jfirst').checked, wrap=$('jcountWrap');
  if(wrap) wrap.hidden=!on || jtype==='single';
}
function doJoin(id){
  var g=groupVal('jg');
  if(!g){ toast('Выберите группу'); return; }
  var l=lead(id); if(!l) return;
  var branch=l.branch, type=jtype;
  var initialCount=$('jfirst')&&$('jfirst').checked?(type==='single'?1:Math.max(1,Math.min(100,Math.round(Number($('jcount').value)||1)))):0;
  $('jgo').disabled=true; begin();
  var initialAmount=initialCount?(type==='single'?S.config.singlePrice:initialCount*S.config.abonPrice):0;
  /** Ребёнок сразу переезжает в группу на экране, а запись пропадает из «Записались». */
  var applyLocal=function(){
    S.leads=(S.leads||[]).filter(function(x){ return x.id!==id; });
    var b=S.branches[branch];
    if (b && b.kids) b.kids.push({ id:'tmp-'+Date.now(), name:l.name, group:g, phone1:l.phone||'', phone2:'',
      payType: type==='single'?'РАЗОВОЕ':'АБОНЕМЕНТ', balance:initialAmount, price: type==='single'?S.config.singlePrice:S.config.abonPrice,
      remainder:initialAmount, visits:0, attendance:{}, missed:0, lastVisit:'', pendingNew:true });
    cacheSave(S); closeSheet(); render(); toast(initialCount?'Зачислен(а), первый платёж '+rub(initialAmount):'Зачислен(а) в «'+g+'»');
  };
  if (isTmp(id)){
    end(); toast('Сначала дождитесь отправки заявки в таблицу.'); return;
  }
  send('convertLead',[id,g,type,initialCount]).then(function(r){
    if (r && r.queued){ applyLocal(); return; }
    putBranch(r.branch,r.data); S.leads=r.leads; cacheSave(S);
    closeSheet(); render(); toast(initialCount?'Зачислен(а), первый платёж '+rub(initialAmount):'Зачислен(а) в «'+g+'»');
  }).catch(function(e){ toast('Ошибка: '+e.message); var x=$('jgo'); if(x) x.disabled=false; }).then(function(){ end(); });
}

// ======== стартовый экран: адрес и дата тренировки ========
/** Индексы филиалов, у которых тренировка сегодня. */
function trainsToday(){
  var t=today(), out=[];
  branches().forEach(function(n,i){
    var b=S.branches[n];
    if (b && !b.error && (b.dates||[]).some(function(d){ return d.iso===t; })) out.push(i);
  });
  return out;
}
/** Выбор на стартовом экране должен оставаться допустимым после обновления данных. */
function fixPick(){
  if (pick.bi>=branches().length) pick.bi=0;
  var b=S.branches[branches()[pick.bi]], ok=b && b.dates && b.dates.some(function(d){ return d.iso===pick.iso; });
  if (!ok) pick.iso=suggestIso(pick.bi);
}
function openStart(pref){
  closeSheet();
  var tr = trainsToday(), def = (typeof pref==='number') ? pref : (tr.length ? tr[0] : bi);
  pick.bi = Math.min(Math.max(def,0), Math.max(branches().length-1,0));
  pick.iso = suggestIso(pick.bi);
  startFresh = true; screen = 'start'; render();
}
function suggestIso(idx){
  var b = S.branches[branches()[idx]];
  if (!b || !b.dates || !b.dates.length) return null;
  var t = today(), past = b.dates.filter(function(d){ return d.iso<=t && (!COACH || d.iso>=coachMin()); });
  if (COACH && !past.length) return null;
  if (past.length) return past[past.length-1].iso;          // сегодня или последняя прошедшая
  return b.dates[0].iso;
}
/** Приветствие по времени суток. */
function greet(){
  var h=new Date().getHours();
  if (h<5) return 'Доброй ночи!';
  if (h<12) return 'Доброе утро!';
  if (h<17) return 'Добрый день!';
  return 'Добрый вечер!';
}
function humanDate(iso){
  if (!iso) return '';
  var d = new Date(iso+'T12:00:00');
  return DOW[d.getDay()].toLowerCase()+', '+d.getDate()+' '+GEN[d.getMonth()];
}
function rhythmArt(){
  var paths='';
  for(var i=0;i<13;i++){
    paths+='<path d="M-15 '+(76+i*2)+' C94 '+(80-i*5)+' 105 '+(8+i*8)+' 179 '+(53+i*3)+' S270 '+(-30+i*7)+' 365 '+(23+i*4)+'" />';
  }
  return '<svg class="rhythm-art" viewBox="0 0 340 112" preserveAspectRatio="none" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3">'+paths+'</svg>';
}
function renderStart(){
  var list = branches().map(function(n,i){
    var b = S.branches[n] || {};
    var note = b.error ? 'лист не читается' : ((b.kids||[]).length+' '+plural((b.kids||[]).length,'ребёнок','ребёнка','детей')+' · '+(b.dates||[]).length+' тренировок в месяце');
    return '<button class="'+(i===pick.bi?'on':'')+'" onclick="pickBranch('+i+')"><div class="grow"><div class="t">'+esc(n)+'</div><div class="s">'+esc(note)+'</div></div><span class="rad"></span></button>';
  }).join('');

  var b = S.branches[branches()[pick.bi]] || {}, t = today();
  var dates = (b.dates||[]).map(function(d){
    var later = d.iso>t || (COACH && d.iso<coachMin());
    var note = d.iso===t ? 'сегодня' : (d.iso>t ? 'позже' : 'прошло');
    return '<div class="dbtn'+(d.iso===pick.iso?' on':'')+(later?' dis':'')+'"'+(later?'':' onclick="pickDay(\''+d.iso+'\')"')+'><div class="dw">'+d.dow+'</div><div class="dd">'+d.label.slice(0,2)+'</div><div class="nt">'+note+'</div></div>';
  }).join('') || '<div class="hint">В таблице нет столбцов с датами на '+esc(S.monthLabel)+'.<br>Откройте таблицу → меню «БРЕЙКИДС72» → «Обновить календарь по расписанию».'+
    '<button class="btn s" style="margin-top:10px" onclick="openDiag()">Проверить таблицу</button></div>';
  var warn = calWarn(branches()[pick.bi]);

  var all = b.dates||[], past = all.filter(function(d){ return d.iso<=t; });
  var notYet = all.length>0 && past.length===0;             // все тренировки месяца ещё впереди
  var coachNo = COACH && !notYet && !pick.iso;              // у тренера сегодня/вчера занятий нет
  var ready = !!pick.iso && !b.error && !notYet && pick.iso<=t && !lockedDate(pick.iso) && all.some(function(d){return d.iso===pick.iso;}), isToday = pick.iso===t;
  var kk=b.kids||[], grs={}, debts=0, came=0;
  kk.forEach(function(k){ grs[k.group]=1; if(isDebtor(k)) debts++; if(pick.iso && k.attendance[pick.iso]) came++; });
  var mini = kk.length ? ('<div class="mini a4">'+
      '<div><b>'+kk.length+'</b><span>'+plural(kk.length,'ребёнок','ребёнка','детей')+'</span></div>'+
      '<div><b>'+Object.keys(grs).length+'</b><span>'+plural(Object.keys(grs).length,'группа','группы','групп')+'</span></div>'+
      (COACH?'':'<div><b'+(debts?' class="bad"':'')+'>'+debts+'</b><span>'+plural(debts,'долг','долга','долгов')+'</span></div>')+
      (came?('<div><b class="good">'+came+'</b><span>уже отмечены</span></div>'):'')+
    '</div>') : '';
  var anim = startFresh ? ' anim' : '';
  startFresh = false;                                   // анимация играет один раз, при открытии
  $('app').innerHTML =
    '<div class="start'+anim+'">'+
      '<div class="hello">'+rhythmArt()+'<img class="logo" src="assets/crew-mark.svg" alt="">'+
        '<div class="who"><div class="hi">'+esc(greet())+'</div><div class="dt">'+esc(humanDate(today()))+'</div></div></div>'+
      '<h1>Тренировка</h1>'+
      '<p class="lead">Подтвердите адрес и дату — отметки запишутся именно в этот день.</p>'+
      '<button id="sync-state" class="sync-state" onclick="inspectSync()" aria-live="polite"></button>'+
      '<div class="step a1"><i>1</i>Адрес</div><div class="pickbig a2">'+list+'</div>'+
      '<div class="step a3"><i>2</i>Дата тренировки · '+esc(S.monthLabel)+'</div><div class="dates" id="dates">'+dates+'</div>'+warn+
      mini+
      '<div class="startfoot">'+
        (ready ? '<div class="confirm">Отмечаем <b>'+esc(humanDate(pick.iso))+'</b>'+(isToday?' <span class="tag">сегодня</span>':'')+'<br>'+esc(branches()[pick.bi])+'</div>'
               : '<div class="confirm">'+(b.error?esc(b.error):coachNo?('Сегодня и вчера в этом филиале занятий нет. Ближайшее — <b>'+esc(humanDate((all.filter(function(d){ return d.iso>t; })[0]||{}).iso||''))+'</b>.'):(notYet?('Тренировки '+esc(S.monthLabel)+' ещё впереди. Ближайшая — <b>'+esc(humanDate(all[0].iso))+'</b>. Отметки ставятся в день занятия.'):'Выберите дату тренировки'))+'</div>')+
        (notYet ? '<button class="btn p" onclick="skipStart()">Открыть список детей</button>'
                : '<button class="btn p" onclick="startGo()"'+(ready?'':' disabled')+'>Начать отметку</button>')+
        '<div class="startlinks">'+(notYet?'':'<button onclick="skipStart()">Пропустить</button>')+'<button onclick="openSettings()">Настройки</button></div>'+
      '</div>'+
    '</div>';
  var d = $('dates'), on = d && d.querySelector('.on');
  if (on) d.scrollLeft = on.offsetLeft - d.clientWidth/2 + on.clientWidth/2;
}
function pickBranch(i){ pick.bi=i; pick.iso=suggestIso(i); render(); }
function pickDay(iso){ pick.iso=iso; render(); }
function startGo(){
  var b=S && S.branches[branches()[pick.bi]];
  if (!pick.iso || !b || b.error || pick.iso>today() || lockedDate(pick.iso) || !(b.dates||[]).some(function(d){return d.iso===pick.iso;})) return;
  resetRoster(); bi = pick.bi; try{ localStorage.setItem('bk72_branch', bi); }catch(e){}
  sel[bname()] = pick.iso;
  session = { branch: bname(), iso: pick.iso, day: today() }; sessionSave();
  screen = 'main'; q=''; render();
}
/** «Пропустить» — просто посмотреть список, добавить ребёнка, принять оплату. */
function skipStart(){
  resetRoster(); bi = pick.bi; try{ localStorage.setItem('bk72_branch', bi); }catch(e){}
  if (pick.iso) sel[bname()] = pick.iso;
  session = { branch: bname(), iso: pick.iso, day: today(), skipped: true }; sessionSave();
  screen = 'main'; q=''; render();
}

// ======== отметка ========
/** Поставить отметку — один тап. Снять — два тапа подряд: так отметку не снять случайно. */
var armed = null, armTimer = null, lastAdd = {}, busyKid = {};   // busyKid: сколько запросов по ребёнку ещё в пути
var ARM_MS = 1800;      // сколько ждём второй тап
var GUARD_MS = 500;     // сразу после постановки отметки лишние тапы игнорируются (дрожащий палец, двойной тап по привычке)
function markKey(id, iso){ return id+'|'+iso; }
function isArmed(id, iso){ return !!armed && armed.key===markKey(id,iso) && Date.now()<armed.until; }
function setArmed(key){
  clearTimeout(armTimer);
  [].slice.call(document.querySelectorAll('.armed')).forEach(function(e){ e.classList.remove('armed'); });
  if (!key){ armed=null; return; }
  armed={ key:key, until:Date.now()+ARM_MS };
  [].slice.call(document.querySelectorAll('[data-k]')).forEach(function(e){ if (e.getAttribute('data-k')===key) e.classList.add('armed'); });
  armTimer=setTimeout(function(){ if (armed && armed.key===key){ setArmed(null); if (branchScreen(screen)) render(); } }, ARM_MS);
  try{ if (navigator.vibrate) navigator.vibrate(15); }catch(e){}
}
var undoMark=null, markStates=Object.create(null);
function clearUndo(){
  var el=$('undo-mark'); if(el) el.remove(); undoMark=null;
}
function offerUndo(k,branch,iso){
  var prior=document.querySelector('.toast'); if(prior) prior.remove();
  clearUndo();
  var action=undoMark={id:k.id,branch:branch,iso:iso,scope:S.scope};
  var e=document.createElement('div');e.id='undo-mark';e.className='toast undo-mark';
  e.setAttribute('role','status');
  e.innerHTML='<span>'+esc(k.name)+' · отметка</span><button onclick="undoLastMark()">Отменить</button>';
  document.body.appendChild(e);
  setTimeout(function(){ if(undoMark===action)clearUndo(); },5000);
}
function undoLastMark(){
  var a=undoMark; clearUndo();
  if(!a || a.scope!==S.scope || a.branch!==bname() || !kid(a.id) || !kid(a.id).attendance[a.iso]) return;
  toggle(a.id,a.iso,true);
}
function applyMark(k,iso,val){
  if(!!k.attendance[iso]===val) return;
  if(val) k.attendance[iso]=true; else delete k.attendance[iso];
  k.visits+=val?1:-1; k.remainder=k.balance-k.visits*k.price;
}
function toggle(id, iso, undo){
  if(!S || !S.scope){toast('Один раз загрузите список с интернетом.');return;}
  var k=kid(id); if(!k || k.pendingNew || !B() || !(B().dates||[]).some(function(d){return d.iso===iso;})) return;
  var key=markKey(id,iso), now=Date.now();
  if (k.attendance[iso]){                                   // снятие отметки
    if (!undo && lastAdd[key] && now-lastAdd[key]<GUARD_MS) return;
    if (COACH && iso<coachMin()){ toast('В режиме тренера можно менять только сегодня и вчера'); return; }
    if (!undo && !isArmed(id,iso)){ setArmed(key); render(); toast('Ещё раз — чтобы снять'); return; }
    setArmed(null);
  } else {
    if (iso>today()){ toast('Тренировка ещё не прошла — отметим в этот день'); return; }
    if (COACH && iso<coachMin()){ toast('В режиме тренера можно отмечать только сегодня и вчера'); return; }
    lastAdd[key]=now;
  }
  var val=!k.attendance[iso], branch=bname(), scope=S.scope;
  var token=JSON.stringify([scope,branch,id,iso]);
  var state=markStates[token] || (markStates[token]={accepted:!val,count:0});
  state.count++;
  applyMark(k,iso,val);
  begin(); busyKid[id]=(busyKid[id]||0)+1;
  var result=send('setAttendance',[branch,id,iso,val]);
  render(); refreshSheet();
  if(val && screen==='main' && !sheetKey) offerUndo(k,branch,iso); else clearUndo();
  var target=Array.prototype.find.call(document.querySelectorAll('[data-k]'),function(e){return e.getAttribute('data-k')===key;});
  if(target && target.classList) target.classList.add('mark-pulse');
  function settle(r,error){
    if(!error) state.accepted=val;
    state.count--; busyKid[id]--; end();
    if(!state.count) delete markStates[token];
    var b=S && S.scope===scope && S.branches[branch];
    var kk=b && b.kids && b.kids.find(function(child){return child.id===id;});
    if(error){
      if(kk && !state.count) applyMark(kk,iso,state.accepted);
      syncProblem='Ошибка отметки · обновить';
      if(S) S.sig=''; lastSig='';
      toast(branch+' · '+k.name+' · '+lbl(iso)+' — не сохранено. '+error.message);
    } else if(kk && !busyKid[id] && r && r.balance!==undefined && r.visits!==undefined){
      kk.visits=r.visits; kk.remainder=r.remainder; kk.balance=r.balance; kk.price=r.price;
    }
    if(S)cacheSave(S);
    if(error || (r && r.balance!==undefined)){render(); refreshSheet();}
    updateSync();
    if(!pending && !sending.length && queueCount() && isOnline()) kick(0);
  }
  return result.then(function(r){settle(r,null);},function(e){settle(null,e);});
}

// ======== нижний лист ========
function sheet(html, key){
  var b=$('bk');
  if (b){ var s=b.querySelector('.sheet'), y=s.scrollTop; s.innerHTML='<div class="handle"></div>'+html; if (key && sheetKey && key===sheetKey) s.scrollTop=y; }
  else { b=document.createElement('div'); b.className='back'; b.id='bk'; b.onclick=function(e){ if(e.target===b) closeSheet(); };
    b.innerHTML='<div class="sheet"><div class="handle"></div>'+html+'</div>'; document.body.appendChild(b);
    var sh=b.querySelector('.sheet'); sh.setAttribute('role','dialog'); sh.setAttribute('aria-modal','true'); swipeSheet(sh); }
  sheetKey=key||'x'; a11y();
}
function closeSheet(){ payStudent=null; detailBranch=null; var b=$('bk'); if(b) b.remove(); sheetKey=null; }
/** Свайп вниз по карточке — закрыть (как в обычных приложениях). */
function swipeSheet(el){
  var y0=null, dy=0, moving=false;
  el.addEventListener('touchstart', function(e){
    if (e.touches.length!==1) return;
    var t=e.target;
    if (t.closest && t.closest('input,textarea,select,.strip,.dates,.tags,.cal')) { y0=null; return; }
    var y=e.touches[0].clientY, r=el.getBoundingClientRect();
    y0 = (el.scrollTop<=0 || y-r.top<70) ? y : null;      // сверху карточки свайп работает всегда
    dy=0; moving=false;
  }, {passive:true});
  el.addEventListener('touchmove', function(e){
    if (y0===null) return;
    dy = e.touches[0].clientY - y0;
    if (dy>0){ moving=true; el.style.transition='none'; el.style.transform='translateY('+Math.min(dy,400)+'px)'; }
  }, {passive:true});
  el.addEventListener('touchend', function(){
    if (y0===null) return;
    el.style.transition='transform .18s ease';
    if (moving && dy>90){ el.style.transform='translateY(100%)'; setTimeout(closeSheet,150); }
    else el.style.transform='';
    y0=null;
  });
}
function refreshSheet(){ if (sheetKey && sheetKey.indexOf('task:')===0){ openTask(sheetKey.slice(5), true); return; } if (sheetKey && sheetKey.indexOf('kid:')===0){ var id=sheetKey.slice(4); if (kid(id)) openKid(id); else closeSheet(); } }

// ======== карточка ребёнка ========
var kidLog={};                       // id -> {t, html}: история оплат ребёнка, чтобы не дёргать таблицу на каждый тап
function kidLogHtml(l){
  return l.length ? l.map(function(r){
    var amount=r.kind==='adjustment'?(r.amount<0?'−':' +')+rub(Math.abs(r.amount)):rub(r.amount);
    return '<div class="line"><div class="dt">'+esc(r.date)+'</div><div class="grow">'+esc(r.type)+(r.reason?' · '+esc(r.reason):'')+'</div><div class="am">'+amount+'</div></div>';
  }).join('') : '<div class="hint">Операций за этот месяц нет.</div>';
}
function openKid(id){
  var k=kid(id); if(!k) return;
  var sourceBranch=bname(), historyKey=JSON.stringify([S.scope,sourceBranch,id]);
  var cached = kidLog[historyKey] && (Date.now()-kidLog[historyKey].t < 180000) ? kidLog[historyKey].html : null;
  var phones=[k.phone1,k.phone2].filter(Boolean).map(function(p){
    var d=p.replace(/\D/g,''); if(d.length===11&&d[0]==='8') d='7'+d.slice(1); if(d.length===10) d='7'+d;
    return '<div class="line"><div class="grow">'+esc(p)+'</div><a class="mini" href="tel:+'+d+'">Позвонить</a><a class="mini wa" href="https://wa.me/'+d+'" target="_blank" rel="noopener">WhatsApp</a></div>';
  }).join('') || '<div class="hint">Телефоны не указаны — добавьте в «Изменить».</div>';
  sheet('<h2>'+esc(k.name)+'</h2><div class="sub">'+esc(k.group)+' · '+esc(bname())+' · '+esc(k.payType)+'</div>'+
    '<div class="stats"><div class="stat"><b>'+k.visits+'</b><span>занятий</span></div>'+
    '<div class="stat"><b style="color:'+(k.remainder<0?'var(--bad)':'var(--good)')+'">'+k.remainder.toLocaleString('ru-RU')+'</b><span>остаток ₽</span></div>'+
    '<div class="stat"><b>'+k.balance.toLocaleString('ru-RU')+'</b><span>внесено ₽</span></div></div>'+
    '<div class="hint" style="margin:-2px 0 10px">'+esc(moneyNote(k))+'</div>'+
    '<div class="sec">Посещения · '+esc(S.monthLabel)+'</div>'+cal(k)+
    '<div class="sec">Родители</div>'+phones+
    '<button class="btn p" onclick="openPay(\''+id+'\')">Внести оплату</button>'+
    '<button class="btn s" onclick="openBalanceAdjust(\''+id+'\')">Корректировать баланс</button>'+
    '<div class="two"><button class="btn s" onclick="openEdit(\''+id+'\')">Изменить</button><button class="btn s" onclick="share(\''+id+'\')">Отчёт родителю</button></div>'+
    '<div class="sec">Место в списке</div>'+
    '<div class="moverow"><button onclick="moveKid(\''+id+'\',-1)">↑ Выше</button><button onclick="moveKid(\''+id+'\',1)">↓ Ниже</button></div>'+
    '<div class="hint">Порядок меняется и в таблице. Работает внутри группы'+(sortMode==='visits'?'; сейчас включена сортировка по посещаемости — переключите на «свой порядок», чтобы увидеть результат':'')+'.</div>'+
    '<div class="sec">Оплаты</div><div id="kp">'+(cached||'<div class="hint">Загрузка…</div>')+'</div>'+
    '<button class="btn q" onclick="closeSheet()">Закрыть</button>', 'kid:'+id);
  if (cached) return;                                   // уже загружали недавно — не дёргаем таблицу снова
  if (!isOnline()){ var ek=$('kp'); if(ek) ek.innerHTML='<div class="hint">История оплат появится, когда будет интернет.</div>'; return; }
  api('getPaymentLog',[20,id]).then(function(l){
    kidLog[historyKey]={t:Date.now(), html:kidLogHtml(Array.isArray(l)?l.filter(function(x){return x.branch===sourceBranch;}):[])};
    var e=$('kp'); if(e && sheetKey==='kid:'+id && bname()===sourceBranch) e.innerHTML=kidLog[historyKey].html;
  }).catch(function(){ var e=$('kp'); if(e && sheetKey==='kid:'+id && bname()===sourceBranch) e.innerHTML='<div class="hint">Не удалось загрузить.</div>'; });
}
function cal(k){
  var b=B(), m=S.month.monthIdx, y=S.month.year, tr={}, t=today();
  b.dates.forEach(function(d){ tr[d.iso]=1; });
  var h='<div class="cal">'+['ПН','ВТ','СР','ЧТ','ПТ','СБ','ВС'].map(function(x){return '<div class="h">'+x+'</div>';}).join('');
  var start=(new Date(y,m,1).getDay()+6)%7, days=new Date(y,m+1,0).getDate(), att=[], miss=[];
  for (var i=0;i<start;i++) h+='<div></div>';
  for (var d=1; d<=days; d++){
    var iso=y+'-'+pad(m+1)+'-'+pad(d), c='d';
    if (tr[iso]){ c+=' tr'; if(k.attendance[iso]){ c+=' att'+(isArmed(k.id,iso)?' armed':''); att.push(lbl(iso)); } else if(iso<t){ c+=' miss'; miss.push(lbl(iso)); } }
    if (iso===t) c+=' today';
    if (tr[iso] && iso>t) c+=' later';
    h+='<div class="'+c+'"'+(tr[iso] && (iso<=t || k.attendance[iso])?' data-k="'+esc(markKey(k.id,iso))+'" onclick="toggle(\''+k.id+'\',\''+iso+'\')"':'')+'>'+d+'</div>';
  }
  return h+'</div><div class="legend"><span><i style="background:var(--accent)"></i>был</span><span><i style="background:var(--bad-soft);border:1px solid var(--bad)"></i>пропустил</span><span><i style="border:1.5px solid var(--border);background:#fff"></i>впереди</span></div>'+
    '<div class="visited">'+(att.length?'Был: <b>'+att.join(', ')+'</b>':'В этом месяце ещё не был')+(miss.length?'<br>Пропустил: '+miss.join(', '):'')+'</div>'+
    '<div class="hint">Нажмите на прошедший день тренировки, чтобы поставить отметку. Чтобы снять — нажмите дважды. Будущие дни отмечать нельзя — только по факту.</div>';
}
function share(id){
  var k=kid(id), b=B(), t=today();
  var att=b.dates.filter(function(d){ return k.attendance[d.iso]; }).map(function(d){ return d.label; });
  var miss=b.dates.filter(function(d){ return !k.attendance[d.iso] && d.iso<t; }).map(function(d){ return d.label; });
  var txt=[k.name+' — CREW, '+bname(), S.monthLabel+': '+att.length+' '+plural(att.length,'занятие','занятия','занятий')+(att.length?' ('+att.join(', ')+')':'')]
    .concat(miss.length?['Пропущено: '+miss.join(', ')]:[]).concat([k.remainder<0?'К оплате: '+rub(-k.remainder):'Остаток на балансе: '+rub(k.remainder)]).join('\n');
  if (navigator.share) navigator.share({text:txt}).catch(function(){});
  else if (navigator.clipboard) navigator.clipboard.writeText(txt).then(function(){ toast('Отчёт скопирован'); });
  else prompt('Скопируйте текст', txt);
}

// ======== оплата ========
var ptype='abon', payStudent=null;
function openPay(id){
  var k=kid(id); if(!k)return; payStudent={id:id,branch:bname(),scope:S.scope}; ptype=k.payType==='РАЗОВОЕ'?'single':'abon';
  sheet('<h2>Оплата</h2><div class="sub">'+esc(k.name)+' · '+esc(bname())+' · сейчас '+(k.remainder<0?'долг '+rub(-k.remainder):'остаток '+rub(k.remainder))+'</div><div style="height:12px"></div>'+
    '<div class="pick" id="pp"><button data-t="abon" onclick="setP(\'abon\')">Абонемент</button><button data-t="single" onclick="setP(\'single\')">Разовое · '+rub(S.config.singlePrice)+'</button></div>'+
    '<div class="field" id="pcw"><label for="pc">Сколько занятий</label><input id="pc" type="number" inputmode="numeric" min="1" value="'+(B().dates.length||8)+'" oninput="psum()"></div>'+
    '<div id="forecast" class="pay-forecast" aria-live="polite"></div>'+
    '<button class="btn g" id="pg" onclick="doPay(\''+id+'\')"></button><button class="btn q" onclick="openKid(\''+id+'\')">Назад</button>', 'pay');
  setP(ptype);
}
function setP(t){ ptype=t; document.querySelectorAll('#pp button').forEach(function(b){ b.classList.toggle('on', b.getAttribute('data-t')===t); }); $('pcw').hidden=t!=='abon'; psum(); }
function psum(){
  var single=ptype==='single', n=single?1:Number($('pc').value);
  var price=single?S.config.singlePrice:S.config.abonPrice;
  var k=payStudent && childAt(payStudent.branch,payStudent.id);
  var valid=k && Number.isSafeInteger(n) && n>0 && Number.isFinite(n*price);
  $('pg').disabled=!valid;
  $('pg').textContent=valid?'Записать · '+rub(n*price)+(single?'':' ('+n+' × '+rub(price)+')'):'Проверьте количество';
  var note=$('forecast'); if(!note)return;
  if(!valid){note.textContent='Введите целое число занятий от 1.';return;}
  var after=k.balance+n*price-k.visits*price;
  var exact=price>0?-k.remainder/price:0;
  note.innerHTML=(k.price!==price && k.visits?'Изменится цена всех посещений месяца. ':'')+
    (after<0?'Останется долг '+rub(-after):after>0?'После оплаты останется '+rub(after):'После оплаты остаток 0 ₽')+
    (!single && k.price===price && Number.isSafeInteger(exact) && exact>0 && exact!==n ?
      '<button type="button" onclick="fillDebt('+exact+')">Подставить сумму долга · '+rub(-k.remainder)+'</button>':'');
}
function fillDebt(n){$('pc').value=String(n);psum();}
var paying={};
function doPay(id){
  var n=ptype==='abon'?Number($('pc').value):1, branch=bname(), key=JSON.stringify([branch,id]);
  if(payStudent && (payStudent.id!==id || payStudent.branch!==branch || payStudent.scope!==S.scope)){
    toast('Откройте оплату заново и проверьте филиал');return;
  }
  if(!Number.isSafeInteger(n)||n<1){toast('Укажите целое число занятий');return;}
  function same(it){return it.action==='addPayment' && it.params[0]===branch && it.params[1]===id;}
  if(paying[key] || queueGet().some(same) || failedGet().some(same)){
    toast('Предыдущая оплата ещё не подтверждена. Проверьте настройки.'); return;
  }
  paying[key]=true; begin(); closeSheet();
  return send('addPayment',[branch,id,ptype,n]).then(function(r){
    if(r && r.queued){toast('Оплата в очереди. Баланс изменится после подтверждения.');return;}
    var k=branch===bname()?kid(id):childAt(branch,id);
    if(k && r && r.balance!==undefined){
      k.balance=r.balance; k.price=r.price; k.remainder=r.remainder; k.visits=r.visits;
      cacheSave(S); render(); refreshSheet();
    }
    delete kidLog[JSON.stringify([S.scope,branch,id])]; loadPayLog(true);
    toast(r && r.duplicate?'Эта оплата уже учтена':'Оплата подтверждена таблицей');
  }).catch(function(e){toast('Оплата не подтверждена. '+e.message);})
    .finally(function(){delete paying[key];end();if(S)S.sig='';lastSig='';if(isOnline())kickReload();});
}
function kickReload(){setTimeout(function(){if(!pending)load(true);},100);}

// ======== добавить / изменить ========
/** Группы тегами над полем — один тап, без выпадающих списков. */
function groupField(pre, cur){
  var g=groups(B()).order, has=g.indexOf(cur)>=0, sel=has?cur:(g.length?g[0]:'__new');
  var tags=g.map(function(x){
    return '<button type="button" class="tag'+(x===sel?' on':'')+'" data-g="'+esc(x)+'" onclick="pickGroup(\''+pre+'\',this)">'+esc(x)+'</button>';
  }).join('')+'<button type="button" class="tag new'+(sel==='__new'?' on':'')+'" data-g="__new" onclick="pickGroup(\''+pre+'\',this)">+ новая</button>';
  return '<div class="tags" id="'+pre+'t">'+tags+'</div><input id="'+pre+'n" placeholder="Название новой группы"'+(sel==='__new'?'':' hidden')+'>';
}
function pickGroup(pre, el){
  var w=$(pre+'t');
  w.querySelectorAll('.tag').forEach(function(b){ b.classList.toggle('on', b===el); });
  var isNew=el.getAttribute('data-g')==='__new', inp=$(pre+'n');
  inp.hidden=!isNew; if(isNew) inp.focus();
}
function groupVal(pre){
  var on=$(pre+'t').querySelector('.tag.on'); if(!on) return '';
  var v=on.getAttribute('data-g');
  return v==='__new' ? $(pre+'n').value.trim() : v;
}
var atype='abon';
function openAdd(){
  atype='abon';
  sheet('<h2>Новый ребёнок</h2><div class="sub">'+esc(bname())+'</div><div style="height:12px"></div>'+
    '<div class="field"><label for="an">Имя и фамилия</label><input id="an" autocomplete="off"></div>'+
    '<div class="field"><label for="ag">Группа</label>'+groupField('ag', groups(B()).order[0])+'</div>'+
    '<div class="field"><label for="a1">Телефон родителя</label><input id="a1" type="tel" inputmode="tel" placeholder="+7 922 111-22-33"></div>'+
    '<div class="field"><label for="a2">Второй телефон</label><input id="a2" type="tel" inputmode="tel" placeholder="необязательно"></div>'+
    '<div class="field"><label>Как платит</label><div class="pick" id="ap"><button class="on" data-t="abon" onclick="setA(\'abon\')">Абонемент</button><button data-t="single" onclick="setA(\'single\')">Разово</button></div></div>'+
    '<button class="btn p" id="ago" onclick="doAdd()">Добавить</button><button class="btn q" onclick="closeSheet()">Отмена</button>', 'add');
}
function setA(t){ atype=t; document.querySelectorAll('#ap button').forEach(function(b){ b.classList.toggle('on', b.getAttribute('data-t')===t); }); }
function doAdd(){
  var name=$('an').value.trim(), g=groupVal('ag'), branch=bname();
  if(!name||!g){ toast('Укажите имя и группу'); return; }
  var p1=phoneOut('a1'), p2=phoneOut('a2'), single=atype==='single';
  var b0=B();
  b0.kids.push({ id:'tmp-'+Date.now(), name:name, group:g, phone1:p1, phone2:p2,
    payType: single?'РАЗОВОЕ':'АБОНЕМЕНТ', balance:0, price: single?S.config.singlePrice:S.config.abonPrice,
    remainder:0, visits:0, attendance:{}, missed:0, lastVisit:'', pendingNew:true });
  cacheSave(S); closeSheet(); render(); toast(name+' — добавлен(а)');
  begin();
  send('addChild',[branch,name,g,p1,p2,atype]).then(function(b){
    if (b && b.queued) return;
    if (b && b.kids){ putBranch(branch,b); cacheSave(S); render(); }
  }).catch(function(e){ toast('Не сохранилось в таблице: '+e.message); }).then(function(){ end(); });
}
function openEdit(id){
  var k=kid(id);
  sheet('<h2>Изменить</h2><div class="sub">'+esc(k.name)+'</div><div style="height:12px"></div>'+
    '<div class="field"><label for="en">Имя и фамилия</label><input id="en" value="'+esc(k.name)+'"></div>'+
    '<div class="field"><label for="eg">Группа</label>'+groupField('eg', k.group)+'</div>'+
    '<div class="field"><label for="e1">Телефон родителя</label><input id="e1" type="tel" value="'+esc(k.phone1)+'"></div>'+
    '<div class="field"><label for="e2">Второй телефон</label><input id="e2" type="tel" value="'+esc(k.phone2)+'"></div>'+
    '<div class="field"><label>Как платит</label><div class="pick" id="et"><button class="'+(k.payType!=='РАЗОВОЕ'?'on':'')+'" data-t="abon" onclick="setE(\'abon\')">Абонемент</button><button class="'+(k.payType==='РАЗОВОЕ'?'on':'')+'" data-t="single" onclick="setE(\'single\')">Разово</button></div></div>'+
    '<div class="two"><div class="field"><label for="ep">Цена занятия, ₽</label><input id="ep" type="number" inputmode="numeric" value="'+k.price+'"></div>'+
    '<div class="field"><label for="eb">Баланс, ₽</label><input id="eb" data-original="'+k.balance+'" type="number"  inputmode="numeric" value="'+k.balance+'"></div></div>'+
    '<div class="hint" style="margin:-4px 0 12px">Остаток = баланс − занятия × цена.</div>'+
    '<button class="btn p" id="ego" onclick="doEdit(\''+id+'\')">Сохранить</button><button class="btn q" onclick="openKid(\''+id+'\')">Назад</button>', 'edit');
  etype = k.payType==='РАЗОВОЕ' ? 'single' : 'abon';
}
var etype='abon';
function setE(t){
  etype=t;
  document.querySelectorAll('#et button').forEach(function(b){ b.classList.toggle('on', b.getAttribute('data-t')===t); });
  $('ep').value = t==='single' ? S.config.singlePrice : S.config.abonPrice;
}
function doEdit(id){
  var f={name:$('en').value.trim(), group:groupVal('eg'), phone1:phoneOut('e1'), phone2:phoneOut('e2'), payType:(etype==='single'?'РАЗОВОЕ':'АБОНЕМЕНТ'), price:$('ep').value, balance:$('eb').value}, branch=bname();
  if(!f.name||!f.group){ toast('Имя и группа обязательны'); return; }
  var k=kid(id);
  if(!k) return;
  f.expectedBalance=Number($('eb').getAttribute('data-original'));
  if(f.expectedBalance!==k.balance){toast('Обновите карточку. Баланс изменился.');return;}
  begin();
  send('updateChild',[branch,id,f]).then(function(b){
    if (b && b.queued){toast('Правка в очереди');closeSheet();return;}
    closeSheet();
    if (b && b.kids){ putBranch(branch,b); cacheSave(S); render(); refreshSheet(); }
  }).catch(function(e){ toast('Не сохранилось в таблице: '+e.message); }).then(function(){ end(); });
}

/** Что скрипт видит в таблице — если данные выглядят странно. */
function openDiag(){
  sheet('<h2>Проверка таблицы</h2><div class="sub">Что скрипт нашёл в листах филиалов</div>'+
    '<div id="dg" style="margin-top:12px" class="hint">Читаю таблицу…</div>'+
    '<button class="btn q" onclick="closeSheet()">Закрыть</button>', 'diag');
  api('diagnose').then(function(d){
    var h='<div class="hint">Месяц: <b>'+esc(d.month)+'</b>'+(d.version?' · скрипт '+esc(d.version):' · <b style="color:var(--bad)">в таблице старый скрипт — обновите Код.gs</b>')+
      (d.tzSheet?'<br>Пояс таблицы: '+esc(d.tzSheet)+' · сегодня по таблице '+esc(lbl(d.today||''))+(d.today && d.today!==today()?' <b style="color:var(--bad)">— не совпадает с телефоном ('+esc(lbl(today()))+'). Проверьте часовой пояс: Файл → Настройки таблицы.</b>':''):'')+
      (d.transition?'<br><b style="color:var(--bad)">Смена месяца не завершена — нажмите «Открыть новый месяц сейчас».</b>':'')+
      '<br>Вкладки: '+esc(d.sheets.join(', '))+'</div>';
    d.branches.forEach(function(b){
      h+='<div class="panel" style="margin-top:10px"><h3>'+esc(b.name)+'</h3>';
      if (b.error) h+='<p style="color:var(--bad)">'+esc(b.error)+'</p>';
      else h+='<p>Дни по расписанию: <b>'+esc(b.days||'—')+'</b><br>Строк с детьми: '+b.rows+
        '<br>Дат в календаре: <b>'+b.dates.length+'</b>'+(b.dates.length?' — '+esc(b.dates.join(', ')):'')+
        '<br>'+(b.issue?'<b style="color:var(--bad)">Не совпадает с расписанием: '+esc(b.issue)+'</b>':(b.issue===''?'<b style="color:var(--good)">Календарь совпадает с расписанием</b>':''))+'</p>'+
        '<p><b>Заголовки строки 2:</b><br>'+esc(b.headers.join(' · '))+'</p>'+
        '<p><b>Куда пишет скрипт:</b><br>'+esc(b.fields.join(' · '))+'</p>';
      h+='</div>';
    });
    var e=$('dg'); if(e){ e.className=''; e.innerHTML=h; }
  }).catch(function(e){ var x=$('dg'); if(x) x.textContent='Не удалось прочитать: '+e.message+' (возможно, в таблице старый скрипт)'; });
}

// ======== настройки ========
var backTo='main';
function openSettings(){ closeSheet(); if (screen!=='settings') backTo=(branchScreen(screen)||screen==='more'||screen==='leads')?screen:'main'; screen='settings'; render(); }
function closeSettings(){ screen = (session || !S || !S.configured) ? (backTo||'main') : 'start'; render(); load(true); }
function coachExit(){
  var exitPending=hasUnresolved()?Math.max(1,queueCount()):0;
  if (exitPending) { alert('Нельзя выйти: '+exitPending+' '+plural(exitPending,'отметка ещё не отправлена','отметки ещё не отправлены','отметок ещё не отправлено')+'. Подключитесь к интернету и дождитесь синхронизации.'); return; }
  if (!confirm('Выйти из режима тренера на этом устройстве? Чтобы вернуться, понадобится ссылка от руководителя.')) return;
  try { ['bk72_role','bk72_apiUrl','bk72_key','bk72_data','bk72_session','bk72_queue','bk72_sending'].forEach(function(k){ localStorage.removeItem(k); }); } catch (e) {}
  location.replace(location.pathname);
}
function renderCoachSettings(){
  var qn=queueCount();
  var h='<div class="top"><div class="row"><button class="ib" onclick="closeSettings()" aria-label="Назад">'+IC.back+'</button><div class="title">Режим тренера</div></div></div><div class="content">';
  var review=failedGet().filter(function(f){return f.action==='setAttendance';});
  if(review.length) h+='<div class="panel"><h3>Сверьте отметки с руководителем</h3>'+
    review.map(function(f){return '<p>'+esc(f.params.slice(0,3).join(' · '))+' · '+(f.params[3]?'был':'снять')+'</p>';}).join('')+
    (review.length===failedGet().length?'<button class="btn q" onclick="clearFailed()">Завершить сверку</button>':'')+'</div>';
  if (needKey) h+='<div class="err">Ссылка больше не действует: руководитель выдал новую. Попросите новую ссылку и откройте её на этом телефоне.</div>';
  h+='<div class="panel"><h3>Что доступно</h3><p>Выбрать филиал и дату занятия и отметить, кто пришёл. Отмечать можно сегодня и вчера.</p>'+
    '<p>Оплаты, балансы, телефоны, заявки и настройки в этом режиме закрыты.</p>'+
    (qn?'<p><b>'+qn+' '+plural(qn,'отметка ждёт','отметки ждут','отметок ждут')+' отправки</b> — уйдут сами, когда появится интернет.</p>':'')+
    '<button class="btn s" onclick="openStart()">Сменить филиал или дату</button>'+
    '<button class="btn q" onclick="toast(\'Обновляю…\');load(true)">Обновить данные</button></div>'+
    '<div class="panel"><h3>Выйти</h3><p>Отключить режим тренера на этом устройстве.</p><button class="btn q" onclick="coachExit()">Выйти из режима тренера</button></div>';
  $('app').innerHTML=h+'</div>';
}
function renderSettings(){
  if (COACH) return renderCoachSettings();
  var conf=S&&S.configured, now=new Date(), m=conf?S.month.monthIdx:now.getMonth(), y=conf?S.month.year:now.getFullYear();
  var h='<div class="top"><div class="row"><button class="ib" onclick="closeSettings()" aria-label="Назад">'+IC.back+'</button><div class="title">Настройки</div></div></div><div class="content">';
  h+='<div class="panel"><h3>1. Сервер <span class="st '+(API?'ok':'no')+'">'+(API?'указан':'не указан')+'</span></h3><p>Адрес из Apps Script (Deploy → Web app), заканчивается на /exec.</p>'+
    '<div class="field"><input id="sa" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="'+esc(API||'')+'"></div>'+
    '<div class="field"><label for="sk">Ключ доступа '+(needKey?'<b style="color:var(--bad)">— нужен!</b>':'')+'</label><input id="sk" placeholder="из таблицы, лист «Настройки»" value="'+esc(KEY||'')+'"><div class="hint">'+(needKey
      ? 'Откройте таблицу → лист «Настройки» → строка «Ключ доступа», скопируйте значение сюда и нажмите «Сохранить». Вводится один раз.'
      : 'Ключ защищает список детей и телефоны: без него по ссылке сервера отдаётся только форма записи. Он в таблице, лист «Настройки», строка «Ключ доступа».')+'</div></div>'+
    '<button class="btn s" onclick="saveApi()">Сохранить</button>'+
    '<button class="btn q" onclick="testApi()">Проверить связь</button>'+
    '<div class="hint" id="apitest"></div></div>';
  h+='<div class="panel"><h3>2. Таблица <span class="st '+(conf?'ok':'no')+'">'+(conf?'на связи':'нет связи')+'</span></h3>'+
    (conf?'<p>Скрипт живёт внутри таблицы <b>'+esc(S.ssName)+'</b>. Текущий месяц: '+esc(S.monthLabel)+'. Цены меняются на листе «Настройки» в самой таблице, расписание — прямо здесь, ниже.</p><a class="btn s" href="'+esc(S.ssUrl)+'" target="_blank" rel="noopener">Открыть таблицу</a>'
          :'<p>Сервер не отвечает или код в таблице не обновлён. Проверьте адрес сервера выше.</p>')+
    '</div>';
  var fl=failedGet();
  if (fl.length){
    var AN={setAttendance:'Отметка',addPayment:'Оплата',updateChild:'Правка ребёнка',addLead:'Новая запись',addChild:'Новый ребёнок',moveChild:'Порядок в списке',deleteLead:'Удаление записи',convertLead:'Зачисление'};
    h+='<div class="panel"><h3>Не ушло в таблицу <span class="st no">'+fl.length+'</span></h3><p>Проверьте каждую запись и журнал оплат перед повторным вводом. Часть операций могла пройти.</p>'+
      fl.slice().reverse().map(function(f){ var d=new Date(f.t||Date.now());
        return '<div class="hint" style="margin-bottom:6px"><b>'+esc(AN[f.action]||f.action)+'</b> · '+pad(d.getDate())+'.'+pad(d.getMonth()+1)+' '+pad(d.getHours())+':'+pad(d.getMinutes())+'<br>'+esc((f.params||[]).filter(function(x){return typeof x!=='object';}).join(' · '))+'<br><span style="color:var(--bad)">'+esc(f.msg)+'</span></div>'; }).join('')+
      '<button class="btn q" onclick="clearFailed()">Очистить список</button></div>';
  }
  if (conf){
    h+='<div class="panel"><h3>Расписание</h3><p>Отмеченные дни недели — это и есть календарь месяца. Лишние дни из таблицы убираются автоматически (дни с отметками остаются).</p>'+
      branches().map(function(n){
        var have=(S.days&&S.days[n])||[], b=S.branches[n]||{};
        var odd=(b.dates||[]).filter(function(d){ return have.indexOf(d.dow)<0; });
        return '<div class="field"><label>'+esc(n)+'</label><div class="tags days" data-b="'+esc(n)+'">'+
          DOW.map(function(d){ return '<button type="button" class="tag'+(have.indexOf(d)>=0?' on':'')+'" onclick="toggleDay(this)">'+d+'</button>'; }).join('')+
          '</div>'+(odd.length?('<div class="hint" style="margin-top:6px">В календаре есть дни вне расписания с отметками: '+esc(odd.map(function(d){return d.dow+' '+d.label;}).join(', '))+'. <a href="#" onclick="dropOdd(\''+esc(n)+'\');return false;" style="color:var(--accent);font-weight:650">Убрать их</a></div>'):'')+'</div>';
      }).join('')+'</div>';
    h+='<div class="panel"><h3>Месяц <span class="st '+(S.autoMonth?'ok':'no')+'">'+(S.autoMonth?'сам 1-го числа':'вручную')+'</span></h3>'+
      '<p>'+(S.autoMonth
        ? 'Новый месяц открывается автоматически в ночь на 1-е: текущий уходит в архивную вкладку и прячется, календарь собирается по расписанию, балансы '+(S.config.carry?'получают остаток прошлого месяца':'обнуляются — остаток сгорает')+'.'
        : 'Автосмена пока не включена. Откройте таблицу → меню «БРЕЙКИДС72» → «Пересчитать посещения и остатки»: скрипт включит её сам, один раз попросив разрешение.')+'</p>'+
      '<button class="btn s" id="snm" onclick="newMonth()">Открыть новый месяц сейчас</button>'+
      '<button class="btn q" onclick="zeroAll()">Обнулить балансы у всех</button></div>';
    h+='<div class="panel"><h3>Форма записи <span class="st ok">для рекламы</span></h3>'+
      '<p>Ссылку можно публиковать где угодно — в описании профиля, в объявлениях, в чатах. Заявка попадёт во вкладку «Записались», в таблицу филиала ребёнок пойдёт только после вашего «Зачислить».</p>'+
      '<div class="field"><input id="formurl" readonly value="'+esc(API||'')+'"></div>'+
      '<div class="two"><button class="btn s" onclick="copyForm()">Скопировать</button><button class="btn s" onclick="shareForm()">Поделиться</button></div>'+
      '<a class="btn q" href="'+esc(API||'#')+'" target="_blank" rel="noopener">Открыть форму</a>'+
      '<div class="hint">Чтобы видеть, откуда пришли: добавьте к ссылке <b>?src=vk</b>, <b>?src=instagram</b>, <b>?src=листовка</b> — источник сохранится в заявке.</div></div>';
    h+='<div class="panel"><h3>История оплат</h3><p>Все оплаты, внесённые через приложение (лист «Платежи»).</p><button class="btn s" onclick="openLog()">Показать</button></div>';
    h+='<div class="panel"><h3>Проверка таблицы</h3><p>Показывает, какие столбцы и даты скрипт нашёл в листах филиалов. Пригодится, если данные в приложении выглядят не так, как в таблице.</p>'+
      '<button class="btn s" onclick="openDiag()">Проверить</button><button class="btn q" onclick="load(true);toast(\'Обновляю…\')">Обновить данные</button></div>';
  }
  $('app').innerHTML=h+'</div>';
}
/** Окно «Тренерский доступ» (вкладка «Ещё»). */
function openCoachAccess(){
  var h='<h2>Тренерский доступ</h2><div class="sub">Для тренера на замену: он откроет ссылку на своём телефоне и сможет только выбрать филиал и дату и отметить детей (сегодня и вчера). Оплаты, балансы, телефоны, заявки и настройки ему не видны — это проверяет сама таблица.</div>';
  if (!S || !S.coachKey) h+='<div class="hint" style="margin-top:12px">Обновите Код.gs в таблице до версии 2.5 — тогда здесь появится ссылка.</div>';
  else h+='<div class="field" style="margin-top:14px"><input id="coachurl" readonly value="'+esc(coachLink())+'" aria-label="Ссылка для тренера"></div>'+
    '<div class="two"><button class="btn p" onclick="copyCoach()">Скопировать</button><button class="btn s" onclick="shareCoach()">Поделиться</button></div>'+
    '<button class="btn q" onclick="resetCoach()">Отозвать доступ — выдать новую ссылку</button>'+
    '<div class="hint">Не открывайте эту ссылку на своём телефоне: он переключится в режим тренера.</div>';
  sheet(h+'<button class="btn q" onclick="closeSheet()">Закрыть</button>','coach');
}
function coachLink(){
  var raw=btoa(JSON.stringify({u:API,k:S.coachKey})).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  return location.origin+location.pathname+'#coach='+raw;
}
function copyCoach(){
  var u=coachLink();
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(u).then(function(){ toast('Ссылка для тренера скопирована'); }).catch(function(){ toast('Скопируйте вручную из поля'); });
  else { var e=$('coachurl'); if(e){ e.select(); try{ document.execCommand('copy'); toast('Ссылка скопирована'); }catch(x){ toast('Скопируйте вручную из поля'); } } }
}
function shareCoach(){
  var u=coachLink();
  if (navigator.share) navigator.share({title:'CREW — тренерский доступ', text:'Ссылка для отметки детей на занятии', url:u}).catch(function(){});
  else copyCoach();
}
function resetCoach(){
  if(!confirm('Выдать новую ссылку тренера? Старая сразу перестанет работать.')) return;
  begin();
  api('resetCoachKey',[],30000).then(function(r){ S.coachKey=r.coachKey; cacheSave(S); openCoachAccess(); toast('Готово — отправьте тренеру новую ссылку'); })
    .catch(function(e){ toast('Ошибка: '+e.message); }).then(function(){ end(); });
}
function clearFailed(){ if(!confirm('Все операции сверены с таблицей? Удалить локальный список для проверки?'))return; try{ localStorage.removeItem('bk72_failed'); }catch(e){} renderSettings(); }
function copyForm(){
  var u=API||'';
  if(!u){ toast('Сначала укажите адрес сервера'); return; }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(u).then(function(){ toast('Ссылка скопирована'); }).catch(function(){ toast('Скопируйте вручную из поля'); });
  else { var e=$('formurl'); if(e){ e.select(); try{ document.execCommand('copy'); toast('Ссылка скопирована'); }catch(x){ toast('Скопируйте вручную из поля'); } } }
}
function shareForm(){
  var u=API||'';
  if(!u){ toast('Сначала укажите адрес сервера'); return; }
  if (navigator.share) navigator.share({title:'Запись на тренировку — CREW', text:'Записаться на пробное занятие', url:u}).catch(function(){});
  else copyForm();
}
function testApi(){
  var e=$('apitest'); if(e) e.textContent='Проверяю…';
  var url=($('sa').value||'').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(url)){
    if(e) e.innerHTML='<b style="color:var(--bad)">Адрес выглядит неправильно.</b> Нужен вид https://script.google.com/macros/s/…/exec — из «Управление развертываниями», поле «URL веб-приложения».';
    return;
  }
  var tctl=window.AbortController?new AbortController():null; if(tctl) setTimeout(function(){ tctl.abort(); },15000);
  fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},signal:tctl?tctl.signal:undefined,body:JSON.stringify({action:'getAppData',params:[true,'',true],key:(($('sk')&&$('sk').value.trim())||KEY||'')})})
    .then(function(r){ return r.text().then(function(t){ return {s:r.status,t:t}; }); })
    .then(function(x){
      if (x.s===404){ e.innerHTML='<b style="color:var(--bad)">404 — развертывания по этому адресу нет.</b> Скорее всего оно архивировано или скопирован адрес тестового запуска (/dev). Возьмите активное развертывание и адрес на /exec.'; return; }
      if (x.s===401||x.s===403){ e.innerHTML='<b style="color:var(--bad)">Нет доступа.</b> В настройках развертывания поставьте «Запуск от имени: Я» и «Доступ: Все».'; return; }
      var d=null; try{ d=JSON.parse(x.t); }catch(err){}
      if (d && d.ok){ e.innerHTML='<b style="color:var(--good)">Связь есть.</b> Таблица «'+esc(d.result.ssName)+'», месяц '+esc(d.result.monthLabel)+'. Нажмите «Сохранить».'; }
      else if (d && d.error){ e.innerHTML='<b style="color:var(--bad)">Скрипт ответил ошибкой:</b> '+esc(d.error); }
      else { e.innerHTML='<b style="color:var(--bad)">Ответ не похож на наш скрипт.</b> Возможно, адрес от другого проекта.'; }
    })
    .catch(function(err){ if(e) e.innerHTML='<b style="color:var(--bad)">Не достучался:</b> '+esc(err.message)+'. Проверьте интернет и адрес.'; });
}
function saveApi(){
  var u=$('sa').value.trim().replace(/\/$/,''), key=$('sk')?$('sk').value.trim():KEY;
  if(!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(u)){toast('Проверьте адрес Apps Script');return;}
  if((u!==API && hasUnresolved()) || pending || flushing){toast('Сначала завершите синхронизацию и сверку');return;}
  toast('Проверяем подключение…');
  return api('getAppData',[true,'',true],30000,true,'',null,{url:u,key:key}).then(function(info){
    if(!info.scope || info.role!=='owner') throw Error('Проверьте доступ владельца');
    if(S && S.scope && info.scope!==S.scope && hasUnresolved()) throw Error('Сначала сверьте записи');
    if(!confirm('Подключить таблицу «'+info.ssName+'», '+info.monthLabel+'?')) return;
    return api('getAppData',[],30000,true,'',null,{url:u,key:key}).then(function(d){
    if(info.scope!==d.scope)throw Error('Таблица изменилась');
    if(!d.scope || d.role==='coach') throw Error('Нужен доступ владельца');
    if((u!==API && hasUnresolved()) || pending || flushing) throw Error('Есть неотправленные изменения');
    var oldUrl=API, oldKey=KEY;
    try{
      localStorage.setItem('bk72_apiUrl',u); localStorage.setItem('bk72_key',key);
      if(u!==API){
        localStorage.removeItem('bk72_data');localStorage.removeItem('bk72_paylog');
        localStorage.removeItem('bk72_session'); session=null; payLog=null; kidLog={};
      }
    }catch(e){
      if(oldUrl)localStorage.setItem('bk72_apiUrl',oldUrl);else localStorage.removeItem('bk72_apiUrl');
      localStorage.setItem('bk72_key',oldKey);throw e;
    }
    API=u; KEY=key; needKey=false; adopt(d);cacheNow(); lastSig='';lastLoad=Date.now();sel={};
    renderSettings();toast('Подключено');flush();
    });
  }).catch(function(e){toast('Подключение не изменено. '+e.message);});
}
var monthBusy=false;
function delay(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
/** Свежие данные с несколькими попытками: связь после долгой операции часто «моргает». */
function getFresh(tries){
  return api('getAppData',[],60000,true).catch(function(e){
    if (tries>1 && netErr(e)) return delay(2500).then(function(){ return getFresh(tries-1); });
    throw e;
  });
}
function newMonth(resume){
  if (monthBusy) return;
  if(hasUnresolved()){alert('Сначала сверьте очередь и незавершённые операции.');return;}
  if (!S || !S.configured) return;
  if(!confirm('На всех устройствах завершена синхронизация и сделана копия таблицы?'))return;
  if (S.transition) resume=true;
  if(!confirm(resume?'Завершить начатую смену месяца? Уже обработанные филиалы повторно не трогаются.':'Создать таблицу на следующий месяц и переключить приложение на неё?')) return;
  var was=S.monthLabel, createErr=null;
  monthBusy=true; begin();
  var btn=$('snm');                                           // кнопки может не быть: запуск и из баннера на главном экране
  if (btn){ btn.disabled=true; btn.textContent='Готовим новый месяц, это до минуты…'; }
  document.querySelectorAll('.banner button').forEach(function(x){ x.disabled=true; });
  toast('Готовим новый месяц, это может занять минуту…');
  var release=function(){
    monthBusy=false; end();
    var x=$('snm'); if(x){ x.disabled=false; x.textContent='Открыть новый месяц сейчас'; }
    document.querySelectorAll('.banner button').forEach(function(y){ y.disabled=false; });
  };
  api('createNextMonthCopy', [], 180000, true)                 // операция долгая — ждём дольше обычного
    .then(function(r){ toast('Готово: '+((r && r.newName)||'новый месяц')); if (r && r.problems && r.problems.length) setTimeout(function(){ toast('Проверьте даты: '+r.problems.join('; ')); }, 3000); })
    .catch(function(e){ createErr=e; })                        // связь могла оборваться, пока скрипт работал — проверим сами
    .then(function(){ return getFresh(4).catch(function(e){ throw createErr||e; }); })
    .then(function(d){
      if ((d.monthLabel===was || d.transition) && createErr) throw createErr;    // месяц так и не сменился
      lastSig=''; adopt(d); sel={}; session=null; q='';
      var bad=branches().filter(function(n){ return calendarProblem(d,n); });
      release();
      openStart();
      if (bad.length) toast('Проверьте даты: календарь не совпал с расписанием ('+bad.join(', ')+')');
    })
    .catch(function(e){ release(); toast('Не получилось: '+e.message); });
}
var dayTimers={};
/** Дни недели можно тыкать подряд: на сервер уходит один запрос с итоговым набором (раньше каждый тап = отдельный запрос, ответы путались). */
function toggleDay(el){
  var box=el.parentNode, branch=box.getAttribute('data-b');
  el.classList.toggle('on');
  var days=[].slice.call(box.querySelectorAll('.tag.on')).map(function(b){ return b.textContent; });
  if(!days.length){ el.classList.add('on'); toast('Хотя бы один день нужен'); return; }
  if (dayTimers[branch]) clearTimeout(dayTimers[branch]); else begin();   // автообновление не мешает, пока человек выбирает
  dayTimers[branch]=setTimeout(function(){
    delete dayTimers[branch];
    var cur=[].slice.call(document.querySelectorAll('.tags.days')).filter(function(x){ return x.getAttribute('data-b')===branch; })[0];
    var ds=cur ? [].slice.call(cur.querySelectorAll('.tag.on')).map(function(b){ return b.textContent; }) : days;
    if (cur) cur.style.opacity='.5';
    api('setBranchDays',[branch,ds],60000).then(function(d){
      adopt(d); lastSig=''; toast(branch+': '+ds.join(', ')); render();
    }).catch(function(e){ toast('Ошибка: '+e.message); render(); }).then(function(){ end(); });
  }, 700);
}
function dropOdd(branch){
  if(!confirm('Удалить дни вне расписания вместе с отметками в них? Эти посещения будут потеряны.')) return;
  var days=(S.days&&S.days[branch])||[]; begin();
  api('setBranchDays',[branch,days,true],60000).then(function(d){ adopt(d); lastSig=''; toast('Календарь приведён к расписанию'); render(); })
    .catch(function(e){ toast('Ошибка: '+e.message); }).then(function(){ end(); });
}
function zeroAll(){
  if(!confirm('Обнулить баланс у всех детей в обоих филиалах? Отметки и данные останутся.')) return;
  begin();
  api('zeroBalances',[],60000).then(function(r){ toast(r&&r.zeroed?('Обнулено: '+r.zeroed):'Балансы уже нулевые'); return api('getAppData'); })
    .then(function(d){ adopt(d); lastSig=''; render(); })
    .catch(function(e){ toast('Ошибка: '+e.message); }).then(function(){ end(); });
}
function openLog(){
  sheet('<h2>История оплат</h2><div class="sub">'+esc(S.monthLabel)+'</div><div id="lg" style="margin-top:10px"><div class="hint">Загрузка…</div></div><button class="btn q" onclick="closeSheet()">Закрыть</button>','log');
  api('getPaymentLog',[200]).then(function(l){ var e=$('lg'); if(!e) return;
    var sum=l.reduce(function(s,r){ return s+r.amount; },0);
    e.innerHTML=l.length?'<div class="hint">Всего: <b style="color:var(--text)">'+rub(sum)+'</b> · '+l.length+' '+plural(l.length,'оплата','оплаты','оплат')+'</div>'+
      l.map(function(r){ return '<div class="line"><div class="dt">'+esc(r.date.slice(0,5))+'</div><div class="grow">'+esc(r.name)+' · '+esc(r.type)+'</div><div class="am">'+rub(r.amount)+'</div></div>'; }).join(''):'<div class="hint">Оплат пока нет.</div>';
  }).catch(function(e){ toast('Ошибка: '+e.message); });
}

if (window.self===window.top && 'serviceWorker' in navigator){
  window.addEventListener('load', function(){ navigator.serviceWorker.register('sw.js',{updateViaCache:'none'}).catch(function(){}); });
  navigator.serviceWorker.addEventListener('message', function(ev){
    if (ev.data && ev.data.type==='update'){ updateReady=true; if (branchScreen(screen)||screen==='more') render(); }   // новая версия скачана — предложим обновиться, не перезагружая посреди работы
  });
}
try{readList('bk72_failed');readList('bk72_queue');sendingRecover();}
catch(e){alert('Не удалось открыть локальные операции. Не очищайте данные. '+e.message);throw e;}
var cached = cacheLoad();
if (cached && API){ S = cached.d; var clock=cached.clock; setServerDay(clock&&clock.day||S.today, clock&&clock.local||localDay(cached.t||Date.now())); normalize(S); applyQueue(S,null,true); cacheSave(S); lastSig = ''; if (bi>=branches().length) bi=0; shownTrainingDay=today(); route(); }   // мгновенный старт из кеша
render();
load(!!cached);                                                // не ждём отправки очереди: экран уже на кеше
document.addEventListener('visibilitychange', function(){ if (document.visibilityState==='visible') recover(); });

