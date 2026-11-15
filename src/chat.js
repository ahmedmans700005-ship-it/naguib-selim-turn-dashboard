const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const day=()=>new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
async function ensure(db){
 await db.batch([
  db.prepare("CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT,recipient_role TEXT NOT NULL CHECK(recipient_role IN ('admin','employee')),recipient_employee_id INTEGER,message TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,read_at TEXT)"),
  db.prepare("CREATE TABLE IF NOT EXISTS chat_rooms(id INTEGER PRIMARY KEY AUTOINCREMENT,room_type TEXT NOT NULL CHECK(room_type IN ('direct','group')),title TEXT,status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','ended')),created_by_role TEXT NOT NULL,created_by_employee_id INTEGER,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,ended_at TEXT)"),
  db.prepare("CREATE TABLE IF NOT EXISTS chat_members(room_id INTEGER NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,member_key TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN ('admin','employee')),employee_id INTEGER,last_read_message_id INTEGER NOT NULL DEFAULT 0,joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(room_id,member_key))"),
  db.prepare("CREATE TABLE IF NOT EXISTS chat_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,room_id INTEGER NOT NULL REFERENCES chat_rooms(id) ON DELETE CASCADE,sender_key TEXT NOT NULL,sender_name TEXT NOT NULL,body TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE TABLE IF NOT EXISTS chat_blocks(employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,blocked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_chat_messages_room ON chat_messages(room_id,id)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_chat_members_key ON chat_members(member_key,room_id)")
 ]);
 await db.prepare("DELETE FROM chat_members WHERE member_key='admin' AND room_id IN (SELECT room_id FROM chat_rooms WHERE room_type='direct' AND (SELECT COUNT(*) FROM chat_members WHERE room_id=chat_rooms.id)>2 AND (SELECT COUNT(*) FROM chat_members WHERE room_id=chat_rooms.id AND role='employee')=2)").run();
}
const key=s=>s.role==="admin"?"admin":"employee:"+s.employeeId;
const actorName=async(db,s)=>s.role==="admin"?"الأدمن":(await db.prepare("SELECT name FROM employees WHERE id=?").bind(s.employeeId).first())?.name||"موظف";
async function blocked(db,s){return s.role==="employee" && !!(await db.prepare("SELECT 1 FROM chat_blocks WHERE employee_id=?").bind(s.employeeId).first());}
async function member(db,roomId,s){return db.prepare("SELECT 1 FROM chat_members WHERE room_id=? AND member_key=?").bind(roomId,key(s)).first();}
async function notice(db,role,employeeId,message){try{await db.prepare("INSERT INTO notifications(recipient_role,recipient_employee_id,message) VALUES(?,?,?)").bind(role,employeeId,message.slice(0,240)).run();}catch{}}
export async function handleChatApi(request,env,session,pushNotice=async()=>{}){
 const db=env.DB,url=new URL(request.url),path=url.pathname;
 if(!session)return json({error:"سجل الدخول أولًا"},401);
 await ensure(db);
 const isAdmin=session.role==="admin",isEmployee=session.role==="employee";
 if(request.method==="GET"&&path==="/api/chat/rooms"){
  const me=key(session);
  const rows=await db.prepare(`SELECT r.id,r.room_type,r.title,r.status,r.created_at,
   (SELECT m.body FROM chat_messages m WHERE m.room_id=r.id ORDER BY m.id DESC LIMIT 1) AS last_message,
   (SELECT m.created_at FROM chat_messages m WHERE m.room_id=r.id ORDER BY m.id DESC LIMIT 1) AS last_at,
   (SELECT COUNT(*) FROM chat_messages m WHERE m.room_id=r.id AND m.id>cm.last_read_message_id AND m.sender_key<>?) AS unread_count,
   (SELECT GROUP_CONCAT(CASE WHEN x.role='admin' THEN 'الأدمن' ELSE e.name END,'، ') FROM chat_members x LEFT JOIN employees e ON e.id=x.employee_id WHERE x.room_id=r.id AND x.member_key<>?) AS participants
   FROM chat_rooms r JOIN chat_members cm ON cm.room_id=r.id AND cm.member_key=?
   WHERE (?=1 OR r.status='active') ORDER BY COALESCE(last_at,r.created_at) DESC LIMIT 100`).bind(me,me,me,isAdmin?1:0).all();
  const unread=(rows.results||[]).reduce((n,r)=>n+Number(r.unread_count||0),0);
  const employees=await db.prepare("SELECT id,name,EXISTS(SELECT 1 FROM chat_blocks b WHERE b.employee_id=employees.id) AS blocked FROM employees WHERE active=1 AND frozen=0 ORDER BY name").all();
  return json({rooms:rows.results||[],unread,blocked:await blocked(db,session),employees:employees.results||[]});
 }
 if(request.method==="GET"&&path==="/api/chat/messages"){
  const id=Number(url.searchParams.get("room"));
  if(!Number.isSafeInteger(id)||id<=0)return json({error:"الغرفة غير صحيحة"},400);
  if(!await member(db,id,session))return json({error:"هذه المحادثة ليست ضمن محادثاتك"},403);
  const room=await db.prepare("SELECT id,room_type,title,status FROM chat_rooms WHERE id=?").bind(id).first();
  if(!room)return json({error:"الغرفة غير موجودة"},404);
  const rows=await db.prepare("SELECT id,sender_key,sender_name,body,created_at FROM chat_messages WHERE room_id=? ORDER BY id DESC LIMIT 100").bind(id).all();
  await db.prepare("UPDATE chat_members SET last_read_message_id=MAX(last_read_message_id,?) WHERE room_id=? AND member_key=?").bind(rows.results?.[0]?.id||0,id,key(session)).run();
  return json({room,messages:(rows.results||[]).reverse()});
 }
 if(request.method==="POST"&&path==="/api/chat/rooms"){
  const input=await request.json().catch(()=>({}));
  if(await blocked(db,session))return json({error:"حسابك محظور من استخدام الشات. تواصل مع الأدمن."},403);
  let members=[{role:session.role,employee_id:isEmployee?session.employeeId:null,member_key:key(session)}],type="direct",title=null;
  if(input.type==="group"){
   if(!isAdmin)return json({error:"إنشاء الجروبات متاح للأدمن فقط"},403);
   type="group";title=String(input.title||"غرفة جماعية").trim().slice(0,80)||"غرفة جماعية";
   const ids=[...new Set((Array.isArray(input.employeeIds)?input.employeeIds:[]).map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))].slice(0,50);
   if(!ids.length)return json({error:"اختار موظفًا واحدًا على الأقل"},400);
   const placeholders=ids.map(()=>"?").join(",");
   const found=await db.prepare(`SELECT id,name FROM employees WHERE active=1 AND frozen=0 AND id IN (${placeholders})`).bind(...ids).all();
   if(found.results.length!==ids.length)return json({error:"بعض الموظفين غير متاحين"},400);
   const blockedIds=await db.prepare("SELECT employee_id FROM chat_blocks WHERE employee_id IN ("+placeholders+")").bind(...ids).all();
   if(blockedIds.results.length)return json({error:"ارفع الحظر عن الموظفين المختارين أولًا"},400);
   for(const e of found.results)members.push({role:"employee",employee_id:e.id,member_key:"employee:"+e.id});
  }else{
   const target=String(input.target||"");
   if(target==="admin"){
    if(!isEmployee)return json({error:"اختيار غير صحيح"},400);
    members.push({role:"admin",employee_id:null,member_key:"admin"});
   }else if(target.startsWith("employee:")){
    const id=Number(target.slice(9));
    if(!Number.isSafeInteger(id)||id<=0||(isEmployee&&id===session.employeeId))return json({error:"اختار موظفًا آخر"},400);
    const e=await db.prepare("SELECT id FROM employees WHERE id=? AND active=1 AND frozen=0").bind(id).first();
    if(!e)return json({error:"الموظف غير متاح"},404);
    if(await db.prepare("SELECT 1 FROM chat_blocks WHERE employee_id=?").bind(id).first())return json({error:"لا يمكن بدء محادثة مع هذا الموظف حاليًا"},403);
    members.push({role:"employee",employee_id:id,member_key:"employee:"+id});
   }else return json({error:"اختار جهة المحادثة"},400);
  }
  if(type==="direct"){
   const existing=await db.prepare("SELECT r.id FROM chat_rooms r WHERE r.room_type='direct' AND r.status='active' AND (SELECT COUNT(*) FROM chat_members c WHERE c.room_id=r.id)=2 AND EXISTS(SELECT 1 FROM chat_members a WHERE a.room_id=r.id AND a.member_key=?) AND EXISTS(SELECT 1 FROM chat_members b WHERE b.room_id=r.id AND b.member_key=?) LIMIT 1").bind(members[0].member_key,members[1].member_key).first();
   if(existing)return json({ok:true,id:existing.id,existing:true});
  }
  const created=await db.prepare("INSERT INTO chat_rooms(room_type,title,created_by_role,created_by_employee_id) VALUES(?,?,?,?)").bind(type,title,session.role,isEmployee?session.employeeId:null).run();
  const id=Number(created.meta.last_row_id);
  await db.batch(members.map(m=>db.prepare("INSERT INTO chat_members(room_id,member_key,role,employee_id) VALUES(?,?,?,?)").bind(id,m.member_key,m.role,m.employee_id)));
  const actor=await actorName(db,session);
  for(const m of members)if(m.member_key!==key(session)){const message=type==="group"?"تمت إضافتك إلى غرفة جماعية: "+title:"رسالة محادثة جديدة من "+actor;await notice(db,m.role,m.employee_id,message);await pushNotice(m.role,m.employee_id,"رسالة جديدة في الشات",message,"chat-room-"+id,"/?chatRoom="+id).catch(()=>{});}
  return json({ok:true,id});
 }
 if(request.method==="POST"&&path==="/api/chat/send"){
  const input=await request.json().catch(()=>({})),id=Number(input.roomId),message=String(input.message||"").trim();
  if(!Number.isSafeInteger(id)||id<=0||!message||message.length>2000)return json({error:"اكتب رسالة لا تتجاوز 2000 حرف"},400);
  if(await blocked(db,session))return json({error:"حسابك محظور من استخدام الشات"},403);
  const room=await db.prepare("SELECT status FROM chat_rooms WHERE id=?").bind(id).first();
  if(!room)return json({error:"الغرفة غير موجودة"},404);
  if(room.status!=="active")return json({error:"الغرفة مغلقة"},409);
  if(!await member(db,id,session))return json({error:"هذه المحادثة ليست ضمن محادثاتك"},403);
  const sender=key(session),name=await actorName(db,session);
  const result=await db.prepare("INSERT INTO chat_messages(room_id,sender_key,sender_name,body) VALUES(?,?,?,?)").bind(id,sender,name,message).run();
  await db.prepare("UPDATE chat_members SET last_read_message_id=? WHERE room_id=? AND member_key=?").bind(Number(result.meta.last_row_id),id,sender).run();
  const recipients=await db.prepare("SELECT role,employee_id FROM chat_members WHERE room_id=? AND member_key<>?").bind(id,sender).all();
  for(const r of recipients.results||[]){const preview=message.length>140?message.slice(0,137)+"...":message;await notice(db,r.role,r.employee_id,"رسالة جديدة من "+name);await pushNotice(r.role,r.employee_id,"💬 رسالة جديدة من "+name,preview,"chat-room-"+id,"/?chatRoom="+id).catch(()=>{});}
  return json({ok:true,id:Number(result.meta.last_row_id)});
 }
 if(request.method==="POST"&&path==="/api/chat/admin-action"){
  if(!isAdmin)return json({error:"الإجراء متاح للأدمن فقط"},403);
  const input=await request.json().catch(()=>({})),action=String(input.action||"");
  if(action==="block"||action==="unblock"){
   const id=Number(input.employeeId);if(!Number.isSafeInteger(id)||id<=0)return json({error:"الموظف غير صحيح"},400);
   if(action==="block")await db.prepare("INSERT OR IGNORE INTO chat_blocks(employee_id) VALUES(?)").bind(id).run();
   else await db.prepare("DELETE FROM chat_blocks WHERE employee_id=?").bind(id).run();
   const message=action==="block"?"تم إيقاف استخدام الشات بواسطة الأدمن.":"تم السماح لك باستخدام الشات مرة أخرى.";await notice(db,"employee",id,message);await pushNotice("employee",id,"تحديث من إدارة الشات",message,"chat-account-status").catch(()=>{});
   return json({ok:true});
  }
  const id=Number(input.roomId);if(!Number.isSafeInteger(id)||id<=0)return json({error:"الغرفة غير صحيحة"},400);
  if(action==="end"){const room=await db.prepare("SELECT room_type,title,status FROM chat_rooms WHERE id=?").bind(id).first();if(!room)return json({error:"المحادثة غير موجودة"},404);if(room.status==="ended")return json({ok:true,alreadyEnded:true});await db.prepare("UPDATE chat_rooms SET status='ended',ended_at=CURRENT_TIMESTAMP WHERE id=?").bind(id).run();const recipients=await db.prepare("SELECT role,employee_id FROM chat_members WHERE room_id=? AND member_key<>'admin'").bind(id).all();const label=room.room_type==="group"?(room.title||"الجروب"):"المحادثة الخاصة";for(const r of recipients.results||[]){const message="أنهى الأدمن "+label+".";await notice(db,r.role,r.employee_id,message);await pushNotice(r.role,r.employee_id,"تم إنهاء المحادثة",message,"chat-room-ended-"+id,"/?chatRoom="+id).catch(()=>{});}return json({ok:true});}
  if(action==="delete"){await db.prepare("DELETE FROM chat_messages WHERE room_id=?").bind(id).run();await db.prepare("DELETE FROM chat_members WHERE room_id=?").bind(id).run();await db.prepare("DELETE FROM chat_rooms WHERE id=?").bind(id).run();return json({ok:true});}
  return json({error:"إجراء غير معروف"},400);
 }
 return json({error:"مسار الشات غير موجود"},404);
}
