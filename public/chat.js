(()=>{
 const style=document.createElement('style');style.textContent=`
 .chat-modal{position:fixed;inset:4vh 4vw;z-index:1000;background:#f5f8fe;border:1px solid #d7e3f3;border-radius:20px;box-shadow:0 24px 80px #071f4d66;display:flex;flex-direction:column;overflow:hidden;color:#17345f}
 .chat-modal.hidden{display:none!important}.chat-head{background:linear-gradient(110deg,#06245a,#1769e8);color:#fff;padding:14px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px}.chat-head h2{color:#fff;margin:0}.chat-close{background:#ffffff20!important;color:white!important;box-shadow:none!important}
 .chat-body{display:grid;grid-template-columns:minmax(260px,34%) 1fr;min-height:0;flex:1}.chat-sidebar{background:#fff;border-left:1px solid #e0e8f4;padding:14px;overflow:auto}.chat-main{display:flex;flex-direction:column;min-width:0;min-height:0;padding:14px}.chat-tools{padding:10px;background:#f4f8ff;border:1px solid #e2ebf8;border-radius:12px;margin-bottom:12px}.chat-tools input,.chat-tools select{width:100%;margin:5px 0}.chat-room{width:100%;text-align:right;background:#fff!important;color:#183b6b!important;border:1px solid #e2eaf5!important;box-shadow:none!important;margin:5px 0;padding:11px!important;display:block}.chat-room.active{background:#edf5ff!important;border-color:#80b5f4!important}.chat-room small{display:block;color:#74849b;font-weight:400;margin-top:4px}.chat-messages{flex:1;overflow:auto;background:#fff;border:1px solid #e2eaf5;border-radius:14px;padding:14px;display:flex;flex-direction:column;gap:9px}.chat-msg{max-width:82%;padding:10px 12px;border-radius:13px;background:#edf4ff;align-self:flex-start;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}.chat-msg.mine{align-self:flex-end;background:#dff5e9}.chat-msg small{display:block;margin-top:4px;font-size:10px}.chat-send{display:flex;gap:8px;margin-top:10px}.chat-send input{flex:1;min-width:0}.chat-empty{margin:auto;text-align:center;color:#7b8ba4;padding:20px}.chat-admin-tools{max-height:150px;overflow:auto;margin-top:12px;border-top:1px solid #e8eef7;padding-top:8px}.chat-admin-tools label{display:flex;align-items:center;gap:8px;font-size:12px;padding:5px}.chat-admin-tools input{min-height:auto}.chat-count{display:inline-grid;place-items:center;min-width:20px;height:20px;border-radius:20px;background:#ffcc4d;color:#513900;font-size:11px;margin-right:auto;padding:0 5px}.chat-room-actions{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}.chat-room-actions button{font-size:11px;padding:6px 9px;min-height:32px}
 @media(max-width:760px){.chat-modal{inset:0;border-radius:0}.chat-body{grid-template-columns:1fr;grid-template-rows:minmax(180px,38%) 1fr}.chat-sidebar{border-left:0;border-bottom:1px solid #e0e8f4}.chat-main{padding:9px}.chat-head{padding:12px}.chat-messages{padding:9px}.chat-msg{max-width:92%}}
 `;document.head.append(style);
 const side=document.querySelector('.pro-sidebar'),main=document.querySelector('.pro-main');if(!side||!main)return;
 const nav=document.createElement('button');nav.className='pro-nav';nav.dataset.chatOpen='1';nav.innerHTML='<span class="nav-ico">💬</span>غرفة الشات <span class="chat-count hidden" id="chatBadge">0</span>';side.insertBefore(nav,side.querySelector('.pro-sidebar-foot'));
 const modal=document.createElement('section');modal.id='chatModal';modal.className='chat-modal hidden';modal.innerHTML=`
 <div class="chat-head"><div><h2>💬 غرفة الشات</h2><small style="color:#d7e7ff">محادثات الموظفين والإدارة</small></div><button class="chat-close" id="chatClose">إغلاق ✕</button></div>
 <div class="chat-body"><aside class="chat-sidebar">
 <div id="chatCreate" class="chat-tools"></div><div id="chatRooms"><div class="chat-empty">جاري تحميل المحادثات...</div></div>
 <div id="chatAdminTools" class="chat-admin-tools"></div></aside>
 <section class="chat-main"><div id="chatRoomTitle" class="muted">اختار محادثة لبدء الدردشة</div><div id="chatMessages" class="chat-messages"><div class="chat-empty">الرسائل هتظهر هنا</div></div><form id="chatSendForm" class="chat-send"><input id="chatMessageInput" maxlength="2000" placeholder="اكتب رسالتك..." autocomplete="off" disabled><button id="chatSendButton" disabled>إرسال</button></form></section></div>`;
 document.body.append(modal);
 let rooms=[],employees=[],activeRoom=null,loading=false,badgeTimer=null;
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const currentKey=()=>snapshot?.session?.role==='admin'?'admin':'employee:'+snapshot?.session?.employeeId;
 async function loadRooms(){
  if(!snapshot?.session)return;
  const data=await api('/api/chat/rooms');rooms=data.rooms||[];employees=data.employees||[];
  const badge=$('chatBadge');if(badge){badge.textContent=data.unread||0;badge.classList.toggle('hidden',!(data.unread>0))}
  renderRooms();renderCreate();renderAdminTools();
 }
 function renderRooms(){
  $('chatRooms').innerHTML=rooms.length?rooms.map(r=>'<button class="chat-room '+(Number(activeRoom)===Number(r.id)?'active':'')+'" data-room="'+r.id+'"><b>'+esc(r.room_type==='group'?(r.title||'غرفة جماعية'):(r.participants||'محادثة خاصة'))+'</b><small>'+esc(r.last_message||'لا توجد رسائل بعد')+'</small>'+(r.unread_count>0?'<small>● '+r.unread_count+' رسائل جديدة</small>':'')+'<small>'+esc(r.status==='ended'?'منتهية':'نشطة')+'</small></button>').join(''):'<div class="chat-empty">لا توجد محادثات بعد.</div>';
 }
 function renderCreate(){
  const box=$('chatCreate');if(!box)return;
  if(snapshot?.session?.role==='admin'){
   box.innerHTML='<b>إنشاء غرفة جماعية</b><input id="chatGroupTitle" maxlength="80" placeholder="اسم الغرفة"><div style="max-height:120px;overflow:auto">'+employees.map(e=>'<label><input type="checkbox" data-chat-employee="'+e.id+'"> '+esc(e.name)+'</label>').join('')+'</div><button id="chatCreateGroup" style="width:100%;margin-top:8px">إنشاء الجروب</button>';
  }else{
   box.innerHTML='<b>بدء محادثة جديدة</b><select id="chatTarget"><option value="admin">الأدمن</option>'+employees.filter(e=>Number(e.id)!==Number(snapshot.session.employeeId)).map(e=>'<option value="employee:'+e.id+'">'+esc(e.name)+'</option>').join('')+'</select><button id="chatCreateDirect" style="width:100%">فتح المحادثة</button>';
  }
 }
 function renderAdminTools(){
  const box=$('chatAdminTools');if(!box)return;
  if(snapshot?.session?.role!=='admin'){box.innerHTML='';return}
  box.innerHTML='<b>إدارة صلاحيات الشات</b>'+employees.map(e=>'<div style="display:flex;justify-content:space-between;gap:6px;align-items:center;padding:5px 0"><span>'+esc(e.name)+'</span><button class="'+(e.blocked?'secondary':'danger')+'" data-block="'+e.id+'" data-action="'+(e.blocked?'unblock':'block')+'">'+(e.blocked?'فك الحظر':'حظر')+'</button></div>').join('');
 }
 async function openRoom(id){
  activeRoom=Number(id);renderRooms();$('chatMessages').innerHTML='<div class="chat-empty">جاري تحميل الرسائل...</div>';
  try{
   const data=await api('/api/chat/messages?room='+activeRoom);
   $('chatRoomTitle').innerHTML='<b>'+esc(data.room.title||rooms.find(r=>Number(r.id)===activeRoom)?.participants||'محادثة')+'</b> · '+(data.room.status==='ended'?'غرفة منتهية':'محادثة نشطة');
   $('chatMessageInput').disabled=data.room.status!=='active'||!!(snapshot?.session?.role==='employee'&&snapshot.session.chatBlocked);
   $('chatSendButton').disabled=$('chatMessageInput').disabled;
   $('chatMessages').innerHTML=(data.messages||[]).map(m=>'<div class="chat-msg '+(m.sender_key===currentKey()?'mine':'')+'"><b>'+esc(m.sender_name)+'</b><div>'+esc(m.body)+'</div><small>'+esc(new Date(m.created_at.replace(' ','T')+'Z').toLocaleString('ar-EG'))+'</small></div>').join('')||'<div class="chat-empty">ابدأ أول رسالة في المحادثة.</div>';
   $('chatMessages').scrollTop=$('chatMessages').scrollHeight;
   if(snapshot?.session?.role==='admin'){
    const room=rooms.find(r=>Number(r.id)===activeRoom);
    $('chatRoomTitle').innerHTML+='<div class="chat-room-actions">'+(room?.room_type==='group'&&room.status==='active'?'<button class="secondary" data-end="'+activeRoom+'">إنهاء الجروب</button>':'')+'<button class="danger" data-delete="'+activeRoom+'">حذف المحادثة</button></div>';
   }
   await loadRooms();
  }catch(e){$('chatMessages').innerHTML='<div class="chat-empty">'+esc(e.message)+'</div>'}
 }
 async function openModal(){
  if(!snapshot?.session){notice('سجل الدخول أولًا');return}
  modal.classList.remove('hidden');nav.classList.add('active');
  await loadRooms();
  if(!badgeTimer)badgeTimer=setInterval(async()=>{if(!modal.classList.contains('hidden')&&!document.hidden){if(activeRoom)await openRoom(activeRoom);else await loadRooms()}else if(!document.hidden){try{const d=await api('/api/chat/rooms');const b=$('chatBadge');b.textContent=d.unread||0;b.classList.toggle('hidden',!(d.unread>0))}catch{}}},12000);
 }
 function closeModal(){modal.classList.add('hidden');nav.classList.remove('active');activeRoom=null;$('chatMessageInput').value='';}
 nav.addEventListener('click',openModal);$('chatClose').addEventListener('click',closeModal);
 modal.addEventListener('click',async e=>{
  const room=e.target.closest('[data-room]');if(room){await openRoom(room.dataset.room);return}
  const create=e.target.closest('#chatCreateDirect');if(create){try{const r=await api('/api/chat/rooms',{target:$('chatTarget').value});await loadRooms();await openRoom(r.id)}catch(err){notice(err.message)}return}
  const group=e.target.closest('#chatCreateGroup');if(group){const ids=[...modal.querySelectorAll('[data-chat-employee]:checked')].map(x=>Number(x.dataset.chatEmployee));try{const r=await api('/api/chat/rooms',{type:'group',title:$('chatGroupTitle').value,employeeIds:ids});await loadRooms();await openRoom(r.id);notice('تم إنشاء الغرفة الجماعية')}catch(err){notice(err.message)}return}
  const block=e.target.closest('[data-block]');if(block){try{await api('/api/chat/admin-action',{action:block.dataset.action,employeeId:Number(block.dataset.block)});await loadRooms();notice(block.dataset.action==='block'?'تم حظر الموظف':'تم فك الحظر')}catch(err){notice(err.message)}return}
  const end=e.target.closest('[data-end]');if(end){if(!confirm('إنهاء الغرفة الجماعية؟ لن يتمكن الأعضاء من إرسال رسائل جديدة.'))return;try{await api('/api/chat/admin-action',{action:'end',roomId:Number(end.dataset.end)});await loadRooms();await openRoom(activeRoom)}catch(err){notice(err.message)}return}
  const del=e.target.closest('[data-delete]');if(del){if(!confirm('حذف المحادثة وكل رسائلها نهائيًا؟'))return;try{await api('/api/chat/admin-action',{action:'delete',roomId:Number(del.dataset.delete)});activeRoom=null;await loadRooms();$('chatMessages').innerHTML='<div class="chat-empty">تم حذف المحادثة.</div>'}catch(err){notice(err.message)}}
 });
 $('chatSendForm').addEventListener('submit',async e=>{e.preventDefault();const input=$('chatMessageInput'),message=input.value.trim();if(!message||!activeRoom)return;const button=$('chatSendButton');button.disabled=true;try{await api('/api/chat/send',{roomId:activeRoom,message});input.value='';await openRoom(activeRoom)}catch(err){notice(err.message)}finally{button.disabled=false;input.focus()}});
 const originalRefresh=window.refresh;
 setInterval(async()=>{if(snapshot?.session&&!document.hidden&&!modal.classList.contains('hidden'))return; if(snapshot?.session&&!document.hidden){try{const d=await api('/api/chat/rooms');const b=$('chatBadge');b.textContent=d.unread||0;b.classList.toggle('hidden',!(d.unread>0))}catch{}}},20000);
})();
