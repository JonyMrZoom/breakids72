// CREW: a complete versioned shell, loaded locally without per-file network requests.
// Data and the pending attendance journal are stored by app.js, never by the worker.
var CACHE = 'crew-v32';
var SHELL = [
  './', './index.html', './styles.css', './appearance.css?v=31', './assets/tide.svg', './app.js?v=32', './manifest.json',
  './assets/design-tokens.css', './assets/crew-wordmark-blue.svg', './assets/crew-mark.svg', './assets/crew-wordmark.svg', './assets/crew-wordmark-light.svg', './assets/empty-state.svg',
  './icon-192.png', './icon-512.png', './icon-512-maskable.png', './apple-touch-icon.png'
];
self.addEventListener('install', function(e){
  // If any download fails, keep the old active worker and its complete shell.
  e.waitUntil(caches.open(CACHE).then(function(c){
    return c.addAll(SHELL.map(function(url){return new Request(new URL(url,self.location.href),{cache:'reload'});}));
  }).then(function(){return self.skipWaiting();}));
});
self.addEventListener('activate', function(e){
  e.waitUntil(caches.keys().then(function(keys){
    var old=keys.filter(function(k){return /^crew-v[0-9]+$/.test(k)&&k!==CACHE;});
    return self.clients.claim().then(function(){
      return Promise.all(old.map(function(k){return caches.delete(k);}));
    }).then(function(){
      if(old.length) return self.clients.matchAll({type:'window'}).then(function(cs){cs.forEach(function(c){c.postMessage({type:'update'});});});
    });
  }));
});
self.addEventListener('fetch', function(e){
  if(e.request.method!=='GET')return;
  var url=new URL(e.request.url);
  if(url.origin!==self.location.origin)return;
  // Only serve this version's files. Never overwrite an installed shell piecemeal.
  e.respondWith(caches.open(CACHE).then(function(c){
    return c.match(e.request,{ignoreSearch:true}).then(function(hit){
      if(hit)return hit;
      if(e.request.mode==='navigate')return c.match('./index.html').then(function(doc){return doc||fetchWithTimeout(e.request,15000);});
      return fetchWithTimeout(e.request,15000);
    });
  }));
});
function fetchWithTimeout(req,ms){
  if(!self.AbortController)return fetch(req);
  var ctl=new AbortController(),t=setTimeout(function(){ctl.abort();},ms);
  return fetch(req,{signal:ctl.signal}).then(function(r){clearTimeout(t);return r;},function(err){clearTimeout(t);throw err;});
}
