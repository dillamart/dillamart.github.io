var C="img-v1";
self.addEventListener("fetch",function(e){
  var r=e.request,u=new URL(r.url);
  if(r.method!=="GET"||u.origin!==location.origin||u.pathname.indexOf("/img/")<0)return;
  e.respondWith(caches.open(C).then(function(c){
    return c.match(r).then(function(hit){
      return hit||fetch(r).then(function(res){
        if(res.ok)c.put(r,res.clone());
        return res;
      });
    });
  }));
});
