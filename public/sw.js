const CACHE='naguib-selim-shell-v12';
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
 const target=event.notification.data?.url||'/';
 event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(list=>{
  for(const client of list){if('focus'in client){if('navigate'in client)client.navigate(target);return client.focus()}}
  return self.clients.openWindow(target);
 }));
});
