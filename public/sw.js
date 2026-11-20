const CACHE='naguib-selim-shell-v17';
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(['/','/manifest.webmanifest','/app-icon.svg'])).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
 const request=event.request,url=new URL(request.url);
 if(request.method!=='GET'||url.origin!==self.location.origin||url.pathname.startsWith('/api/'))return;
 if(request.mode==='navigate')return;
 event.respondWith(fetch(request).then(response=>{
  if(response.ok){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(request,copy));}
  return response;
 }).catch(()=>caches.match(request)));
});
self.addEventListener('pushsubscriptionchange',event=>{
 event.waitUntil((async()=>{
  try{
   const configResponse=await fetch('/api/push/config',{credentials:'same-origin',cache:'no-store'});
   if(!configResponse.ok)return;
   const config=await configResponse.json();
   const key=String(config.publicKey||'').replace(/-/g,'+').replace(/_/g,'/');
   const applicationServerKey=Uint8Array.from(atob(key+'='.repeat((4-key.length%4)%4)),c=>c.charCodeAt(0));
   const subscription=await self.registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey});
   await fetch('/api/push/subscribe',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({subscription:subscription.toJSON()})});
  }catch(error){console.error('Push subscription renewal failed',error);}
 })());
});
self.addEventListener('push',event=>{
 let payload={title:'تنبيه من بورد نجيب سليم',body:'عندك تحديث جديد في توزيع الأدوار.',data:{url:'/'}};
 try{if(event.data){const parsed=event.data.json();payload={...payload,...parsed}}}catch{}
 event.waitUntil(self.registration.showNotification(payload.title||'تنبيه من بورد نجيب سليم',{
  body:payload.body||'عندك تحديث جديد.',
  icon:payload.icon||'/app-icon.svg',
  badge:payload.badge||'/app-icon.svg',
  tag:payload.tag||'naguib-selim',
  renotify:false,
  data:payload.data||{url:'/'}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const rawTarget=event.notification.data?.url||'/';
 const targetUrl=new URL(rawTarget,self.location.origin);
 const target=targetUrl.origin===self.location.origin?targetUrl.pathname+targetUrl.search+targetUrl.hash:'/';
 event.waitUntil((async()=>{
  const list=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const client=list.find(item=>new URL(item.url).origin===self.location.origin);
  if(client){
   try{if('navigate'in client)await client.navigate(target);await client.focus();return;}catch{}
  }
  await self.clients.openWindow(target);
 })());
});
