/* SR Emergency Lighting - offline cache.
   Network first (so a phone with signal always gets the newest app), falling back to the saved copy when
   there is no signal or the network is too slow. Firebase / login traffic is never touched here. */
var CACHE="sr-el-shell-v1";
var PDF_LIB="https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js";
self.addEventListener("install",function(e){
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(function(c){
    return Promise.all([
      c.add(new Request("./index.html",{cache:"reload"})),
      /* the PDF library lives on a CDN: keep a copy so reports can be made with no signal */
      fetch(PDF_LIB,{mode:"cors",credentials:"omit"}).then(function(r){ if(r.ok) return c.put(PDF_LIB,r); }).catch(function(){})
    ]);
  }).catch(function(){}));
});
self.addEventListener("activate",function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.filter(function(k){ return k!==CACHE; }).map(function(k){ return caches.delete(k); }));
  }).then(function(){ return self.clients.claim(); }));
});
function networkFirst(req,key,ms){
  return new Promise(function(resolve){
    var done=false;
    var timer=setTimeout(function(){
      caches.match(key).then(function(hit){ if(hit&&!done){ done=true; resolve(hit); } });
    },ms);
    fetch(req).then(function(res){
      clearTimeout(timer);
      if(res&&res.ok){ var copy=res.clone(); caches.open(CACHE).then(function(c){ c.put(key,copy); }); }
      if(!done){ done=true; resolve(res); }
    }).catch(function(){
      clearTimeout(timer);
      caches.match(key).then(function(hit){ if(!done){ done=true; resolve(hit||Response.error()); } });
    });
  });
}
self.addEventListener("fetch",function(e){
  var req=e.request;
  if(req.method!=="GET") return;
  var url=new URL(req.url);
  if(req.mode==="navigate" && url.origin===self.location.origin){
    e.respondWith(networkFirst(req,"./index.html",4000));
  } else if(req.url===PDF_LIB){
    e.respondWith(caches.match(PDF_LIB).then(function(hit){ return hit||fetch(req); }));
  }
});
