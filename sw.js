var PAGE="page-v2",IMG="img-v1";
var CORE=["/","/products.json","/manifest.json","/icon-192.png","/icon-512.jpg"];

self.addEventListener("install",function(e){
  self.skipWaiting();
  e.waitUntil(caches.open(PAGE).then(function(c){return c.addAll(CORE)}));
});

self.addEventListener("activate",function(e){
  e.waitUntil(self.clients.claim());
});

self.addEventListener("fetch",function(e){
  var r=e.request,u=new URL(r.url);
  if(r.method!=="GET"||u.origin!==location.origin)return;

  // photos: saved copy first
  if(u.pathname.indexOf("/img/")===0){
    e.respondWith(caches.open(IMG).then(function(c){
      return c.match(r).then(function(hit){
        return hit||fetch(r).then(function(res){
          if(res.ok)c.put(r,res.clone());
          return res;
        });
      });
    }));
    return;
  }

  // main page and product list: internet first, saved copy when offline
  var home=r.mode==="navigate"&&(u.pathname==="/"||u.pathname==="/index.html");
  var key=home?"/":u.pathname;
  if(!home&&(CORE.indexOf(key)<0||u.search))return;

  e.respondWith(caches.open(PAGE).then(function(c){
    return fetch(r).then(function(res){
      if(res.ok&&!res.redirected)c.put(key,res.clone());
      return res;
    }).catch(function(err){
      return c.match(key).then(function(hit){
        if(hit)return hit;
        throw err;
      });
    });
  }));
});
