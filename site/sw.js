self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('push',e=>{let d={};try{d=e.data?e.data.json():{}}catch(_){d={body:e.data?e.data.text():''}}
e.waitUntil(self.registration.showNotification(d.title||'Світло зараз',{body:d.body||'',tag:d.tag||'svitlo',renotify:true,icon:'/icon-192.png',badge:'/badge-96.png',data:{url:d.url||'/'}}))});
self.addEventListener('notificationclick',e=>{e.notification.close();e.waitUntil((async()=>{const a=await self.clients.matchAll({type:'window',includeUncontrolled:true});for(const c of a)if('focus' in c)return c.focus();return self.clients.openWindow((e.notification.data&&e.notification.data.url)||'/')})())});
