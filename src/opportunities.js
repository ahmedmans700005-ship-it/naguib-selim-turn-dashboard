const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const clean=(v,n=1000)=>String(v??"").trim().slice(0,n);
const norm=s=>String(s||"").replace(/[أإآ]/g,"ا").replace(/[ىي]/g,"ي").replace(/[\u064B-\u065F\u0670ـ]/g,"").replace(/\s+/g,"").toLowerCase();
let opportunityTablesReady=false;
async function ensureOpportunityTables(db){
 if(opportunityTablesReady)return;
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunities (id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, source_url TEXT NOT NULL, source_key TEXT NOT NULL UNIQUE, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', category TEXT NOT NULL CHECK(category IN ('b2c','b2b')), location TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '', confidence TEXT NOT NULL DEFAULT 'review', status TEXT NOT NULL DEFAULT 'pending', assigned_role TEXT, assigned_employee_id INTEGER, assigned_at TEXT, contacted_at TEXT, contact_note TEXT NOT NULL DEFAULT '', contacted_by_role TEXT, contacted_by_employee_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("CREATE INDEX IF NOT EXISTS idx_opportunities_queue ON opportunities(status,category,created_at,id)").run();
 await db.prepare("CREATE INDEX IF NOT EXISTS idx_opportunities_owner ON opportunities(assigned_role,assigned_employee_id,status)").run();
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_events (id INTEGER PRIMARY KEY AUTOINCREMENT, opportunity_id INTEGER NOT NULL, actor_role TEXT NOT NULL, actor_employee_id INTEGER, actor_name TEXT NOT NULL DEFAULT '', event_type TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', from_role TEXT, from_employee_id INTEGER, to_role TEXT, to_employee_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("CREATE INDEX IF NOT EXISTS idx_opportunity_events_id ON opportunity_events(opportunity_id,id)").run();
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_settings (category TEXT PRIMARY KEY, cursor_index INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("INSERT OR IGNORE INTO opportunity_settings(category,cursor_index) VALUES('b2c',0),('b2b',0)").run();
 opportunityTablesReady=true;
}
async function actorName(db,session){if(session?.role==="target")return "طارق";if(session?.role==="admin")return "الأدمن";if(session?.role==="employee"){const row=await db.prepare("SELECT name FROM employees WHERE id=?").bind(session.employeeId).first();return row?.name||"موظف";}return "النظام";}
async function roster(db,category){
 const rows=(await db.prepare("SELECT id,name,sort_order FROM employees WHERE active=1 AND frozen=0 ORDER BY sort_order,id").all()).results||[];
 // Live turn-board order is authoritative. Tarek is a separate B2B-only target session.
 const list=rows.filter(r=>norm(r.name)!=="طارق").map(r=>({role:"employee",employeeId:Number(r.id),name:r.name}));
 if(category==="b2b")list.push({role:"target",employeeId:null,name:"طارق"});
 return list;
}
export async function mergeDuplicateOpportunity(db,sourceKey,item,session){
 const row=await db.prepare("SELECT id,details,evidence FROM opportunities WHERE source_key=?").bind(sourceKey).first();if(!row)return;
 const append=(existing,incoming,limit)=>{const parts=String(existing||"").split(/\n\n/).map(x=>x.trim()).filter(Boolean),next=clean(incoming,limit);if(next&&!parts.includes(next))parts.push(next);return parts.join("\n\n").slice(0,limit*2);};
 const details=append(row.details,item.details,3000),evidence=append(row.evidence,item.evidence,1500);
 if(details!==String(row.details||"")||evidence!==String(row.evidence||"")){
  await db.prepare("UPDATE opportunities SET details=?,evidence=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(details,evidence,row.id).run();
  await event(db,row.id,session,"enriched","تم ضم تعليق أو دليل إضافي إلى نفس المنشور");
 }
}
async function event(db,opportunityId,session,type,note="",from=null,to=null){
 await db.prepare("INSERT INTO opportunity_events(opportunity_id,actor_role,actor_employee_id,actor_name,event_type,note,from_role,from_employee_id,to_role,to_employee_id) VALUES(?,?,?,?,?,?,?,?,?,?)")
  .bind(opportunityId,session?.role||"system",session?.role==="employee"?session.employeeId:null,await actorName(db,session),type,clean(note,2000),from?.role||null,from?.employeeId??null,to?.role||null,to?.employeeId??null).run();
}
function canonicalOpportunityUrl(sourceUrl){
 const u=new URL(sourceUrl);u.hash="";
 u.hostname=u.hostname.replace(/^www\./i,"").replace(/^m\./i,"");
 for(const key of [...u.searchParams.keys()])if(/utm_|fbclid|ref|__cft__|__tn__|comment_id|reply_comment_id|mibextid|acontext|paipv/i.test(key))u.searchParams.delete(key);
 return u.origin+u.pathname.replace(/\/$/,"")+(u.search?"?"+u.searchParams.toString():"");
}
export function opportunitySourceKey(item,category,canonical){
 const identity=norm(clean(item.identity,250)),location=norm(clean(item.location,200)),title=norm(clean(item.title,300));
 // Explicit identity + same request title deduplicates across platforms without merging unrelated requests.
 return identity&&title?"identity|"+category+"|"+location+"|"+identity+"|"+title:"url|"+canonical;
}
async function currentTurnEmployeeId(db){
 const row=await db.prepare("SELECT COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
 return row?.employee_id==null?null:Number(row.employee_id);
}
export async function assignQueued(db,session){
 let assigned=0;
 // Read the live current turn holder once; never maintain a second opportunity-only rotation.
 const currentId=await currentTurnEmployeeId(db);
 if(currentId==null)return 0;
 for(const category of ["b2c","b2b"]){
  const people=await roster(db,category);if(!people.length)continue;
  const start=people.findIndex(p=>p.role==="employee"&&p.employeeId===currentId);
  if(start<0)continue;
  const queue=(await db.prepare("SELECT id FROM opportunities WHERE category=? AND status='pending' ORDER BY created_at,id").bind(category).all()).results||[];
  let offset=0;
  for(const item of queue){
   const person=people[(start+offset)%people.length];
   const result=await db.prepare("UPDATE opportunities SET status='assigned',assigned_role=?,assigned_employee_id=?,assigned_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(person.role,person.employeeId,item.id).run();
   if(Number(result.meta?.changes||0)!==1)continue;
   await event(db,item.id,session,"assigned","توزيع تلقائي وفق الدور الحالي وترتيب البورد",null,person);
   assigned++;offset++;
  }
 }
 return assigned;
}
async function nextPerson(db,category,currentRole,currentId){
 const people=await roster(db,category);if(!people.length)return null;
 const current=people.findIndex(p=>p.role===currentRole&&Number(p.employeeId||0)===Number(currentId||0));
 return people[(current<0?0:current+1)%people.length];
}
export async function processOpportunityTimeouts(db){
 await ensureOpportunityTables(db);
 const expired=(await db.prepare("SELECT id,category,assigned_role,assigned_employee_id,assigned_at FROM opportunities WHERE status='assigned' AND assigned_at<=datetime('now','-2 hours') ORDER BY assigned_at,id LIMIT 100").all()).results||[];
 let moved=0;
 for(const row of expired){
  const next=await nextPerson(db,row.category,row.assigned_role,row.assigned_employee_id);if(!next)continue;
  const result=await db.prepare("UPDATE opportunities SET assigned_role=?,assigned_employee_id=?,assigned_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='assigned' AND assigned_at=?").bind(next.role,next.employeeId,row.id,row.assigned_at).run();
  if(Number(result.meta?.changes||0)!==1)continue;
  await db.prepare("INSERT INTO opportunity_events(opportunity_id,actor_role,actor_name,event_type,note,from_role,from_employee_id,to_role,to_employee_id) VALUES(?, 'system','النظام','timeout_reassigned','انتهت مهلة الساعتين دون رد',?,?,?,?)").bind(row.id,row.assigned_role,row.assigned_employee_id,next.role,next.employeeId).run();
  moved++;
 }
 return moved;
}
async function rowsFor(db,session,archive=false){
 const target=session?.role==="target",employee=session?.role==="employee";
 const status=archive?"contacted":"assigned";
 let sql="SELECT o.*,CASE WHEN o.assigned_role='target' THEN 'طارق' ELSE e.name END AS assigned_name FROM opportunities o LEFT JOIN employees e ON e.id=o.assigned_employee_id WHERE o.status=?";
 const binds=[status];
 if(!archive){sql+=" AND o.assigned_role=? AND ((?='target' AND o.assigned_employee_id IS NULL AND o.category='b2b') OR (?='employee' AND o.assigned_employee_id=?))";binds.push(session.role,session.role,session.role,employee?session.employeeId:0);}
 else{sql+=" AND (o.contacted_by_role=? AND ((?='target' AND o.contacted_by_employee_id IS NULL AND o.category='b2b') OR (?='employee' AND o.contacted_by_employee_id=?)))";binds.push(session.role,session.role,session.role,employee?session.employeeId:0);}
 sql+=" ORDER BY "+(archive?"o.contacted_at DESC":"o.assigned_at ASC");
 return (await db.prepare(sql).bind(...binds).all()).results||[];
}
export async function handleOpportunityApi(request,env,session,path){
 const db=env.DB;
 const admin=session?.role==="admin",employee=session?.role==="employee",target=session?.role==="target";
 if(!session)return json({error:"سجل الدخول أولًا"},401);
 await ensureOpportunityTables(db);
 if(request.method==="GET"&&path==="/api/opportunities"){
  await processOpportunityTimeouts(db);
  if(admin){
   const rows=(await db.prepare("SELECT o.*,CASE WHEN o.assigned_role='target' THEN 'طارق' ELSE e.name END AS assigned_name FROM opportunities o LEFT JOIN employees e ON e.id=o.assigned_employee_id ORDER BY CASE o.status WHEN 'pending' THEN 0 WHEN 'assigned' THEN 1 ELSE 2 END,o.created_at DESC,o.id DESC").all()).results||[];
   const events=(await db.prepare("SELECT v.*,CASE WHEN v.from_role='target' THEN 'طارق' ELSE f.name END AS from_name,CASE WHEN v.to_role='target' THEN 'طارق' ELSE t.name END AS to_name FROM opportunity_events v LEFT JOIN employees f ON f.id=v.from_employee_id LEFT JOIN employees t ON t.id=v.to_employee_id ORDER BY v.id DESC LIMIT 500").all()).results||[];
   return json({rows,events,counts:{pending:rows.filter(x=>x.status==="pending").length,assigned:rows.filter(x=>x.status==="assigned").length,contacted:rows.filter(x=>x.status==="contacted").length}});
  }
  if(!employee&&!target)return json({error:"غير مصرح"},403);
  const active=await rowsFor(db,session,false),archive=await rowsFor(db,session,true);
  return json({rows:active,archive});
 }
 if(request.method==="POST"&&path==="/api/opportunities/create"){
  if(!admin)return json({error:"الأدمن فقط يضيف الفرص"},403);
  const input=await request.json().catch(()=>({}));
  const platform=clean(input.platform,50)||"Facebook",sourceUrl=clean(input.sourceUrl,1500),title=clean(input.title,300),category=input.category==="b2b"?"b2b":input.category==="b2c"?"b2c":"";
  if(!/^https:\/\//i.test(sourceUrl)||!title||!category)return json({error:"أدخل رابطًا عامًا صحيحًا والعنوان ونوع الفرصة"},400);
  let canonical;try{canonical=canonicalOpportunityUrl(sourceUrl);}catch{return json({error:"رابط المصدر غير صالح"},400);}
  const sourceKey=opportunitySourceKey(input,category,canonical);
  const result=await db.prepare("INSERT OR IGNORE INTO opportunities(platform,source_url,source_key,title,details,category,location,published_at,evidence,confidence) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(platform,sourceUrl,sourceKey,title,clean(input.details,3000),category,clean(input.location,200),clean(input.publishedAt,80),clean(input.evidence,1500),clean(input.confidence,30)||"review").run();
  const row=await db.prepare("SELECT id FROM opportunities WHERE source_key=?").bind(sourceKey).first();
  if(Number(result.meta?.changes||0)===1)await event(db,row.id,session,"created","أضيفت إلى قائمة الأدمن دون توزيع");else await mergeDuplicateOpportunity(db,sourceKey,input,session);
  return json({ok:true,duplicate:Number(result.meta?.changes||0)!==1,id:row?.id});
 }
 if(request.method==="POST"&&path==="/api/opportunities/bulk"){
  if(!admin)return json({error:"الأدمن فقط يستورد الفرص"},403);
  const input=await request.json().catch(()=>({})),items=Array.isArray(input.items)?input.items:[];
  if(!items.length||items.length>100)return json({error:"أرسل من 1 إلى 100 فرصة في الدفعة الواحدة"},400);
  let created=0,duplicates=0,invalid=0;
  for(const item of items){
   const platform=clean(item.platform,50)||"Facebook",sourceUrl=clean(item.sourceUrl,1500),title=clean(item.title,300),category=item.category==="b2b"?"b2b":item.category==="b2c"?"b2c":"";
   if(!/^https:\/\//i.test(sourceUrl)||!title||!category){invalid++;continue;}
   let canonical;try{canonical=canonicalOpportunityUrl(sourceUrl);}catch{invalid++;continue;}
   const sourceKey=opportunitySourceKey(item,category,canonical);
   const result=await db.prepare("INSERT OR IGNORE INTO opportunities(platform,source_url,source_key,title,details,category,location,published_at,evidence,confidence) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(platform,sourceUrl,sourceKey,title,clean(item.details,3000),category,clean(item.location,200),clean(item.publishedAt,80),clean(item.evidence,1500),clean(item.confidence,30)||"review").run();
   if(Number(result.meta?.changes||0)===1){created++;const row=await db.prepare("SELECT id FROM opportunities WHERE source_key=?").bind(sourceKey).first();if(row)await event(db,row.id,session,"created","استيراد دفعي — محفوظة للأدمن دون توزيع");}else{duplicates++;await mergeDuplicateOpportunity(db,sourceKey,item,session);}
  }
  return json({ok:true,created,duplicates,invalid});
 }
 if(request.method==="POST"&&path==="/api/opportunities/distribute"){
  if(!admin)return json({error:"الأدمن فقط يبدأ التوزيع"},403);
  const count=await assignQueued(db,session);return json({ok:true,assigned:count});
 }
 if(request.method==="POST"&&path==="/api/opportunities/respond"){
  if(!employee&&!target)return json({error:"غير مصرح"},403);
  await processOpportunityTimeouts(db);
  const input=await request.json().catch(()=>({})),id=Number(input.id),note=clean(input.note,2000);
  if(!Number.isSafeInteger(id)||!note)return json({error:"اكتب ملاحظة التواصل أولًا"},400);
  const owner=await db.prepare("SELECT id,category,assigned_role,assigned_employee_id,status FROM opportunities WHERE id=?").bind(id).first();
  if(!owner||owner.status!=="assigned"||owner.assigned_role!==session.role||(employee&&Number(owner.assigned_employee_id)!==Number(session.employeeId))||(target&&(owner.category!=="b2b"||owner.assigned_employee_id!==null)))return json({error:"الفرصة لم تعد ضمن فرصك الجديدة"},403);
  const result=await db.prepare("UPDATE opportunities SET status='contacted',contacted_at=CURRENT_TIMESTAMP,contact_note=?,contacted_by_role=?,contacted_by_employee_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='assigned' AND assigned_role=? AND ((?='target' AND assigned_employee_id IS NULL) OR (?='employee' AND assigned_employee_id=?))").bind(note,session.role,employee?session.employeeId:null,id,session.role,session.role,session.role,employee?session.employeeId:0).run();
  if(Number(result.meta?.changes||0)!==1)return json({error:"تم سحب الفرصة أو الرد عليها بالفعل"},409);
  await event(db,id,session,"contacted",note);
  return json({ok:true});
 }
 return json({error:"مسار الفرص غير معروف"},404);
}
