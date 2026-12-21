const release='nuvora-mobile-1.3.2-drafts';
const shell=['/mobile/','/mobile/app.js','/mobile/style.css','/mobile/manifest.webmanifest','/mobile/icon.png','/select-menu.css'];
self.addEventListener('install',event=>event.waitUntil(caches.open(release).then(cache=>cache.addAll(shell))));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(
  keys.filter(key=>key.startsWith('nuvora-mobile-')&&key!==release).map(key=>caches.delete(key)),
))));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin||!shell.includes(url.pathname))return;
  event.respondWith(fetch(event.request).catch(async()=>await caches.match(url.pathname)??Response.error()));
});
