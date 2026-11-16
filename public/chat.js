(()=>{
 const style=document.createElement('style');style.textContent=`
 .chat-modal{position:fixed;inset:3vh 3vw;z-index:1000;background:#f4f7fc;border:1px solid #d7e3f3;border-radius:18px;box-shadow:0 24px 80px #071f4d66;display:flex;flex-direction:column;overflow:hidden;color:#17345f}
 .chat-modal.hidden{display:none!important}.chat-head{background:linear-gradient(110deg,#06245a,#1769e8);color:#fff;padding:13px 19px;display:flex;align-items:center;justify-content:space-between;gap:12px}.chat-head h2{color:#fff;margin:0;font-size:19px}.chat-close{background:#ffffff20!important;color:white!important;box-shadow:none!important}
 .chat-body{display:grid;grid-template-columns:minmax(290px,34%) 1fr;min-height:0;flex:1}.chat-sidebar{background:#fff;border-left:1px solid #e0e8f4;padding:13px;overflow:auto}.chat-main{display:flex;flex-direction:column;min-width:0;min-height:0;padding:14px}
 .chat-section{padding:12px;background:#f5f8fe;border:1px solid #e2eaf5;border-radius:13px;margin-bottom:12px}.chat-section h3{font-size:14px;margin:0 0 9px;color:#173c70}.chat-section p{font-size:12px;color:#77879d;margin:0 0 9px}
 .chat-contact{display:flex;width:100%;align-items:center;gap:10px;text-align:right;background:#fff!important;color:#17345f!important;border:1px solid #e1e9f4!important;box-shadow:none!important;border-radius:10px!important;padding:10px!important;margin:5px 0;min-height:44px}.chat-contact:hover{background:#edf5ff!important;border-color:#9fc5f3!important}.chat-avatar{display:grid;place-items:center;width:34px;height:34px;border-radius:50%;background:#e6efff;color:#1b60b9;font-weight:700;flex:none}.chat-contact small{display:block;color:#8090a6;font-size:10px;font-weight:400}.chat-room{width:100%;text-align:right;background:#fff!important;color:#183b6b!important;border:1px solid #e2eaf5!important;box-shadow:none!important;margin:5px 0;padding:10px!important;display:block;border-radius:10px!important}.chat-room.active{background:#edf5ff!important;border-color:#80b5f4!important}.chat-room small{display:block;color:#74849b;font-weight:400;margin-top:4px}
 .chat-tools input[type=text]{width:100%;margin:6px 0}.chat-select-all{display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid #e2eaf5;margin-bottom:6px;font-size:12px;font-weight:700}.chat-employee-pick{display:flex;align-items:center;gap:8px;padding:6px 4px;font-size:12px}.chat-employee-pick input,.chat-select-all input{width:16px;height:16px;min-height:16px}.chat-create-group{width:100%;margin-top:9px}
 .chat-messages{flex:1;overflow:auto;background:#fff;border:1px solid #e2eaf5;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:9px}.chat-msg{max-width:82%;padding:10px 12px;border-radius:13px;background:#edf4ff;align-self:flex-start;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}.chat-msg.mine{align-self:flex-end;background:#dff5e9}.chat-msg small{display:block;margin-top:4px;font-size:10px;color:#74849b}.chat-send{display:flex;gap:8px;margin-top:10px}.chat-send input{flex:1;min-width:0}.chat-empty{margin:auto;text-align:center;color:#7b8ba4;padding:20px}.chat-count{display:inline-grid;place-items:center;min-width:20px;height:20px;border-radius:20px;background:#ffcc4d;color:#513900;font-size:11px;margin-right:auto;padding:0 5px}.chat-room-actions{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}.chat-room-actions button{font-size:11px;padding:6px 9px;min-height:32px}.chat-room-title{font-weight:700;font-size:16px;margin:2px 0 12px;color:#183b6b}.chat-admin-tools{border-top:1px solid #e8eef7;padding-top:10px;margin-top:12px}.chat-admin-tools h3{font-size:13px}.chat-block-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;padding:5px 0}.chat-block-row button{padding:5px 8px;min-height:30px;font-size:11px}
 @media(max-width:760px){.chat-modal{inset:0;border-radius:0}.chat-body{grid-template-columns:1fr;grid-template-rows:minmax(230px,42%) 1fr}.chat-sidebar{border-left:0;border-bottom:1px solid #e0e8f4}.chat-main{padding:9px}.chat-head{padding:12px}.chat-messages{padding:9px}.chat-msg{max-width:92%}}
 `;document.head.append(style);
 const side=document.querySelector('.pro-sidebar'),main=document.querySelector('.pro-main');if(!side||!main)return;
 const nav=document.createElement('button');nav.className='pro-nav';nav.innerHTML='<span class="nav-ico">💬</span>غرفة الشات <span class="chat-count hidden" id="chatBadge">0</span>';side.insertBefore(nav,side.querySelector('.pro-sidebar-foot'));
 const modal=document.createElement('section');modal.id='chatModal';modal.className='chat-modal hidden';modal.innerHTML=`
 <div class="chat-head"><div><h2>💬 غرفة الشات</h2><small style="color:#d7e7ff">اختار الشخص اللي عايز تكلمه أو افتح محادثة جماعية</small></div><button class="chat-close" id="chatClose">إغلاق ✕</button></div>
 <div class="chat-body"><aside class="chat-sidebar">
 <div id="chatCreate"></div><div class="chat-section"><h3>محادثاتك</h3><div id="chatRooms"><div class="chat-empty">جاري تحميل المحادثات...</div></div></div><div id="chatAdminTools" class="chat-admin-tools"></div></aside>
 <section class="chat-main"><div id="chatRoomTitle" class="chat-room-title">اختار اسم من القائمة لفتح المحادثة</div><div id="chatMessages" class="chat-messages"><div class="chat-empty">المحادثة هتظهر هنا، والرسائل هتكون بين أطرافها فقط.</div></div><form id="chatSendForm" class="chat-send"><input id="chatMessageInput" maxlength="2000" placeholder="اكتب رسالتك..." autocomplete="off" disabled><button id="chatSendButton" disabled>إرسال</button></form></section></div>`;
 document.body.append(modal);
 let rooms=[],employees=[],activeRoom=null,badgeTimer=null,chatBlocked=false;
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const currentKey=()=>snapshot?.session?.role==='admin'?'admin':'employee:'+snapshot?.session?.employeeId;
 async function loadRooms(){
  if(!snapshot?.session)return;
  const d=await api('/api/chat/rooms');rooms=d.rooms||[];employees=d.employees||[];chatBlocked=!!d.blocked;
  const b=$('chatBadge');b.textContent=d.unread||0;b.classList.toggle('hidden',!(d.unread>0));
  renderRooms();renderCreate();renderAdminTools();
 }
 function roomLabel(r){return r.room_type==='group'?'👥 '+(r.title||'جروب جماعي'):'💬 محادثة مع '+(r.participants||'محادثة خاصة');}
 function renderRooms(){
  $('chatRooms').innerHTML=rooms.length?rooms.map(r=>'<button class="chat-room '+(Number(activeRoom)===Number(r.id)?'active':'')+'" data-room="'+r.id+'"><b>'+esc(roomLabel(r))+'</b><small>'+esc(r.last_message||'لا توجد رسائل بعد')+'</small>'+(r.unread_count>0?'<small>● '+r.unread_count+' رسائل جديدة</small>':'')+'<small>'+esc(r.status==='ended'?'منتهية':'نشطة')+'</small></button>').join(''):'<div class="chat-empty">لسه مفيش محادثات. اختار اسم من القائمة وابدأ الكلام.</div>';
 }
 function renderCreate(){
  const box=$('chatCreate');if(!box)return;
  if(chatBlocked){box.innerHTML='<div class="chat-section chat-empty">تم إيقاف استخدام الشات لحسابك. تواصل مع الأدمن.</div>';return}
  if(snapshot?.session?.role==='admin'){
   box.innerHTML='<div class="chat-section"><h3>محادثة خاصة مع موظف</h3><p>اضغط على اسم الموظف لفتح شات بينك وبينه فقط.</p>'+employees.map(e=>'<button class="chat-contact" data-start-direct="'+e.id+'"><span class="chat-avatar">'+esc((e.name||'?').trim().slice(0,1))+'</span><span><b>'+esc(e.name)+'</b><small>'+(e.blocked?'محظور من الشات':'اضغط لفتح محادثة خاصة')+'</small></span></button>').join('')+'</div><div class="chat-section chat-tools"><h3>إنشاء جروب جماعي</h3><p>الجروب هيضم الأدمن وكل الموظفين اللي تحددهم. تقدر تختار الكل.</p><input id="chatGroupTitle" type="text" maxlength="80" placeholder="اسم الجروب (مثال: إعلانات الفرع)"><label class="chat-select-all"><input id="chatSelectAll" type="checkbox"> تحديد كل الموظفين</label><div id="chatEmployeeChecks">'+employees.map(e=>'<label class="chat-employee-pick"><input type="checkbox" data-chat-employee="'+e.id+'" '+(e.blocked?'disabled':'')+'> '+esc(e.name)+(e.blocked?' (محظور)':'')+'</label>').join('')+'</div><button id="chatCreateGroup" class="chat-create-group">إنشاء الجروب مع المحددين</button></div>';
  }else{
   const colleagues=employees.filter(e=>Number(e.id)!==Number(snapshot.session.employeeId)&&!e.blocked);
   box.innerHTML='<div class="chat-section"><h3>ابدأ محادثة جديدة</h3><p>اضغط على اسم الشخص. المحادثة هتكون بينك وبينه فقط.</p><button class="chat-contact" data-start-admin="1"><span class="chat-avatar">👑</span><span><b>الأدمن</b><small>محادثة خاصة مع الإدارة</small></span></button>'+colleagues.map(e=>'<button class="chat-contact" data-start-direct="'+e.id+'"><span class="chat-avatar">'+esc((e.name||'?').trim().slice(0,1))+'</span><span><b>'+esc(e.name)+'</b><small>محادثة خاصة مع '+esc(e.name)+'</small></span></button>').join('')+'</div>';
  }
 }
 function renderAdminTools(){
  const box=$('chatAdminTools');if(!box)return;
  if(snapshot?.session?.role!=='admin'){box.innerHTML='';return}
  box.innerHTML='<h3>إدارة حظر الشات</h3>'+employees.map(e=>'<div class="chat-block-row"><span>'+esc(e.name)+'</span><button class="'+(e.blocked?'secondary':'danger')+'" data-block="'+e.id+'" data-action="'+(e.blocked?'unblock':'block')+'">'+(e.blocked?'فك الحظر':'حظر')+'</button></div>').join('');
 }
 async function openRoom(id){
  activeRoom=Number(id);renderRooms();$('chatMessages').innerHTML='<div class="chat-empty">جاري تحميل الرسائل...</div>';
  try{
   const d=await api('/api/chat/messages?room='+activeRoom);
   const r=rooms.find(x=>Number(x.id)===activeRoom);
   $('chatRoomTitle').innerHTML='<b>'+esc(d.room.room_type==='group'?'👥 '+(d.room.title||'جروب جماعي'):'💬 محادثة مع '+(r?.participants||'الطرف الآخر'))+'</b> <small> · '+(d.room.status==='ended'?'غرفة منتهية':'محادثة خاصة')+'</small>';
   $('chatMessageInput').disabled=d.room.status!=='active'||chatBlocked;$('chatSendButton').disabled=$('chatMessageInput').disabled;
   $('chatMessages').innerHTML=(d.messages||[]).map(m=>'<div class="chat-msg '+(m.sender_key===currentKey()?'mine':'')+'"><b>'+esc(m.sender_name)+'</b><div>'+esc(m.body)+'</div><small>'+esc(new Date(m.created_at.replace(' ','T')+'Z').toLocaleString('ar-EG'))+'</small></div>').join('')||'<div class="chat-empty">المحادثة دي لسه جديدة. ابعت أول رسالة.</div>';
   $('chatMessages').scrollTop=$('chatMessages').scrollHeight;
   if(snapshot?.session?.role==='admin'){$('chatRoomTitle').innerHTML+='<div class="chat-room-actions">' +(d.room.status==='active'?'<button class="secondary" data-end="'+activeRoom+'">إنهاء المحادثة</button>':'<small>تم إنهاء المحادثة</small>')+'<button class="danger" data-delete="'+activeRoom+'">حذف المحادثة</button></div>'}
   await loadRooms();
  }catch(e){$('chatRoomTitle').textContent='تعذر فتح المحادثة';$('chatMessages').innerHTML='<div class="chat-empty">'+esc(e.message)+'</div>'}
 }
 async function openDirect(id){try{const r=await api('/api/chat/rooms',{target:'employee:'+id});await loadRooms();await openRoom(r.id)}catch(e){notice(e.message)}}
 async function openModal(){if(!snapshot?.session){notice('سجل الدخول أولًا');return}modal.classList.remove('hidden');nav.classList.add('active');await loadRooms();if(!badgeTimer)badgeTimer=setInterval(async()=>{if(!modal.classList.contains('hidden')&&!document.hidden){if(activeRoom)await openRoom(activeRoom);else await loadRooms()}else if(!document.hidden){try{const d=await api('/api/chat/rooms');const b=$('chatBadge');b.textContent=d.unread||0;b.classList.toggle('hidden',!(d.unread>0))}catch{}}},15000)}
 function closeModal(){modal.classList.add('hidden');nav.classList.remove('active');activeRoom=null;$('chatMessageInput').value=''}
 nav.addEventListener('click',openModal);$('chatClose').addEventListener('click',closeModal);
 const pendingChatRoom=Number(new URLSearchParams(location.search).get('chatRoom')||0);
 if(pendingChatRoom>0){
  let attempts=0,busy=false;
  const timer=setInterval(async()=>{
   if(busy)return;
   attempts++;
   if(snapshot?.session){
    busy=true;
    try{
     await openModal();
     await openRoom(pendingChatRoom);
     if(Number(activeRoom)===pendingChatRoom&&!$('chatRoomTitle').textContent.includes('تعذر فتح المحادثة')){
      const url=new URL(location.href);url.searchParams.delete('chatRoom');
      history.replaceState({},'',url.pathname+url.search+url.hash);
      clearInterval(timer);
     }
    }catch(error){console.warn('Chat deep-link retry',error)}
    finally{busy=false}
   }
   if(attempts>=240)clearInterval(timer);
  },1000);
 }

 modal.addEventListener('change',e=>{if(e.target.id==='chatSelectAll'){modal.querySelectorAll('[data-chat-employee]:not(:disabled)').forEach(x=>x.checked=e.target.checked)}else if(e.target.matches('[data-chat-employee]')){const all=[...modal.querySelectorAll('[data-chat-employee]:not(:disabled)')];$('chatSelectAll').checked=all.length>0&&all.every(x=>x.checked)}});
 modal.addEventListener('click',async e=>{
  const room=e.target.closest('[data-room]');if(room){await openRoom(room.dataset.room);return}
  const direct=e.target.closest('[data-start-direct]');if(direct){await openDirect(Number(direct.dataset.startDirect));return}
  const toAdmin=e.target.closest('[data-start-admin]');if(toAdmin){try{const r=await api('/api/chat/rooms',{target:'admin'});await loadRooms();await openRoom(r.id)}catch(err){notice(err.message)}return}
  const group=e.target.closest('#chatCreateGroup');if(group){const ids=[...modal.querySelectorAll('[data-chat-employee]:checked')].map(x=>Number(x.dataset.chatEmployee));if(!ids.length){notice('حدد موظفًا واحدًا على الأقل أو اختار تحديد الكل');return}try{const r=await api('/api/chat/rooms',{type:'group',title:$('chatGroupTitle').value,employeeIds:ids});await loadRooms();await openRoom(r.id);notice('تم إنشاء الجروب وإضافة الأدمن والموظفين المحددين')}catch(err){notice(err.message)}return}
  const block=e.target.closest('[data-block]');if(block){try{await api('/api/chat/admin-action',{action:block.dataset.action,employeeId:Number(block.dataset.block)});await loadRooms();notice(block.dataset.action==='block'?'تم حظر الموظف':'تم فك الحظر')}catch(err){notice(err.message)}return}
  const end=e.target.closest('[data-end]');if(end){if(!confirm('إنهاء المحادثة؟ الطرف الآخر لن يستطيع إرسال رسائل جديدة، ويمكن بدء محادثة جديدة لاحقًا.'))return;try{await api('/api/chat/admin-action',{action:'end',roomId:Number(end.dataset.end)});await loadRooms();await openRoom(activeRoom)}catch(err){notice(err.message)}return}
  const del=e.target.closest('[data-delete]');if(del){if(!confirm('حذف المحادثة وكل رسائلها نهائيًا؟'))return;try{await api('/api/chat/admin-action',{action:'delete',roomId:Number(del.dataset.delete)});activeRoom=null;await loadRooms();$('chatRoomTitle').textContent='اختار محادثة';$('chatMessages').innerHTML='<div class="chat-empty">تم حذف المحادثة.</div>'}catch(err){notice(err.message)}}
 });
 $('chatSendForm').addEventListener('submit',async e=>{e.preventDefault();const input=$('chatMessageInput'),message=input.value.trim();if(!message||!activeRoom)return;const button=$('chatSendButton');button.disabled=true;try{await api('/api/chat/send',{roomId:activeRoom,message});input.value='';await openRoom(activeRoom)}catch(err){notice(err.message)}finally{button.disabled=false;input.focus()}});
 setInterval(async()=>{if(snapshot?.session&&!document.hidden&&!modal.classList.contains('hidden'))return;if(snapshot?.session&&!document.hidden){try{const d=await api('/api/chat/rooms');const b=$('chatBadge');b.textContent=d.unread||0;b.classList.toggle('hidden',!(d.unread>0))}catch{}}},20000);
})();