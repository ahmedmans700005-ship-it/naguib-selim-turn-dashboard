const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const clean=(v,n=1000)=>String(v??"").trim().slice(0,n);
const norm=s=>String(s||"").replace(/[أإآ]/g,"ا").replace(/[ىي]/g,"ي").replace(/[\u064B-\u065F\u0670ـ]/g,"").replace(/\s+/g,"").toLowerCase();
let opportunityTablesReady=false;
async function ensureOpportunityTables(db){
 if(opportunityTablesReady)return;
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunities (id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, source_url TEXT NOT NULL, source_key TEXT NOT NULL UNIQUE, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', category TEXT NOT NULL CHECK(category IN ('b2c','b2b')), location TEXT NOT NULL DEFAULT '', published_at TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '', confidence TEXT NOT NULL DEFAULT 'review', reminder_sent_at TEXT, paused_at TEXT, status TEXT NOT NULL DEFAULT 'pending', assigned_role TEXT, assigned_employee_id INTEGER, assigned_at TEXT, contacted_at TEXT, contact_note TEXT NOT NULL DEFAULT '', contact_attachment_data TEXT NOT NULL DEFAULT '', contact_attachment_name TEXT NOT NULL DEFAULT '', contacted_by_role TEXT, contacted_by_employee_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("CREATE INDEX IF NOT EXISTS idx_opportunities_queue ON opportunities(status,category,created_at,id)").run();
 await db.prepare("CREATE INDEX IF NOT EXISTS idx_opportunities_owner ON opportunities(assigned_role,assigned_employee_id,status)").run();
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_events (id INTEGER PRIMARY KEY AUTOINCREMENT, opportunity_id INTEGER NOT NULL, actor_role TEXT NOT NULL, actor_employee_id INTEGER, actor_name TEXT NOT NULL DEFAULT '', event_type TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', from_role TEXT, from_employee_id INTEGER, to_role TEXT, to_employee_id INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("CREATE INDEX IF NOT EXISTS idx_opportunity_events_id ON opportunity_events(opportunity_id,id)").run();
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_sources (id INTEGER PRIMARY KEY AUTOINCREMENT, opportunity_id INTEGER NOT NULL, platform TEXT NOT NULL, source_url TEXT NOT NULL, canonical_url TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("CREATE INDEX IF NOT EXISTS idx_opportunity_sources_lead ON opportunity_sources(opportunity_id,id)").run();
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_dedupe_registry (dedupe_key TEXT PRIMARY KEY, first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("INSERT OR IGNORE INTO opportunity_dedupe_registry(dedupe_key) SELECT source_key FROM opportunities").run();
 await db.prepare("INSERT OR IGNORE INTO opportunity_sources(opportunity_id,platform,source_url,canonical_url) SELECT id,platform,source_url,source_url FROM opportunities").run();
 await db.prepare("INSERT OR IGNORE INTO opportunity_dedupe_registry(dedupe_key) SELECT 'url|'||canonical_url FROM opportunity_sources").run();
 await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_settings (category TEXT PRIMARY KEY, cursor_index INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
 await db.prepare("INSERT OR IGNORE INTO opportunity_settings(category,cursor_index) VALUES('b2c',0),('b2b',0)").run();
 for(const column of ["reminder_sent_at","paused_at","contact_attachment_data","contact_attachment_name"]){try{await db.prepare("ALTER TABLE opportunities ADD COLUMN "+column+" TEXT").run();}catch(error){if(!String(error?.message||error).toLowerCase().includes("duplicate column"))throw error;}}
 opportunityTablesReady=true;
}
function cairoWorkWindowOpen(){
 const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",hour:"2-digit",hourCycle:"h23"}).formatToParts(new Date());
 const hour=Number(parts.find(part=>part.type==="hour")?.value||0);
 return hour>=10&&hour<24;
}
async function syncOpportunityWorkClock(db){
 await ensureOpportunityTables(db);
 if(cairoWorkWindowOpen()){
  await db.prepare("UPDATE opportunities SET assigned_at=datetime(assigned_at,'+'||CAST((julianday('now')-julianday(paused_at))*86400 AS INTEGER)||' seconds'),paused_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE status='assigned' AND paused_at IS NOT NULL").run();
 }else{
  await db.prepare("UPDATE opportunities SET paused_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE status='assigned' AND paused_at IS NULL").run();
 }
}
async function actorName(db,session){if(session?.role==="target")return "طارق";if(session?.role==="admin")return "الأدمن";if(session?.role==="employee"){const row=await db.prepare("SELECT name FROM employees WHERE id=?").bind(session.employeeId).first();return row?.name||"موظف";}return "النظام";}
async function employeeCanUseOpportunities(db,employeeId){const row=await db.prepare("SELECT name,active,frozen FROM employees WHERE id=?").bind(employeeId).first();return !!row&&Number(row.active)===1&&Number(row.frozen)===0&&norm(row.name)!=="طارق";}
async function roster(db,category){
 // Assignment does not depend on login or today's attendance session.
 const rows=(await db.prepare("SELECT id,name,sort_order FROM employees WHERE active=1 AND frozen=0 ORDER BY sort_order,id").all()).results||[];
 const list=rows.filter(r=>norm(r.name)!=="طارق").map(r=>({role:"employee",employeeId:Number(r.id),name:r.name,sortOrder:Number(r.sort_order)}));
 // Tarek receives B2B opportunities even while offline.
 if(category==="b2b")list.push({role:"target",employeeId:null,name:"طارق",sortOrder:Number.MAX_SAFE_INTEGER});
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
 if(identity&&location)return "identity|"+category+"|"+location+"|"+identity;
 if(identity&&title)return "identity|"+category+"|"+identity+"|"+title;
 return "url|"+canonical;
}
export function validConsumerDate(value){const time=Date.parse(String(value||""));return Number.isFinite(time)&&time<=Date.now()&&time>=Date.now()-3*86400000;}
export function isOpportunityInScope(item){
 const rawContent=[item.title,item.details,item.evidence].join(" ");
 if(/مراتب|مرتبة|مخدات|ملايات|لحاف|بطاطين|سجاد|موكيت|تنجيد سيارات|فرش سيارات|mattress|bedding|carpet|rug|automotive upholstery|انتريه للبيع|صالون للبيع|ركنة للبيع|ركنه للبيع|كنبة للبيع|كنب للبيع|sofa for sale|نجيب سليم|naguib ?selim|في قطر|بدولة قطر|السعودية|الرياض|جدة|الدمام|الإمارات|الامارات|دبي|الكويت|البحرين|سلطنة عمان|وظيفة|وظائف|توظيف|فرصة عمل|فرص عمل|مطلوب للتعيين|مطلوب\s+(?:مهندس|مهندسة|مصمم|مصممة|فني|صنايعي|عامل|عمال|محاسب|مندوب)|سيرة ذاتية|راتب شهري|hiring|vacancy|send your cv|وكالة تسويق|تسويق رقمي|إدارة حملات|ادارة حملات|ميديا باينج|marketing agency|media buying|digital marketing|lead generation/i.test(rawContent))return false;
 const content=norm(rawContent);
 const specialist=/(ستائر|ستاير|ستاره|ستارة|تنجيد|انتريه|انتريهات|مفروشات|كرانيش|بلاند|بلاك ?اوت|شيفون|تول|شانيليا|بوكلت|اوت دور|جلد سويدي|جلد مقلوب|كوشن|كوشنز|براقع|مكتبهنـدسي|مكتبمهندس|مقاولات|مقاول|تشطيب|تشطيبات|مكتبديكور|ديكورداخلي|تصميمداخلي|مهندس|curtain|drapery|upholstery|upholsterer|chenille|boucle|suede|cushions|outdoorfabric|interiordesign|interiordecorator|engineeringoffice|construction_company|constructioncompany|contractor|architect|fit.?out|finishing)/.test(content);
 const clothing=/(ملابس|فساتين|فستان|ازياء|ملابسجاهزة|clothing|apparel|dress\s*fabric|womenswear|menswear)/.test(content);
 if(!specialist||clothing)return false;
 const place=norm(item.location||"");
 if(/سيناء|شرمالشيخ|دهب|نويبع|طابا|العريش|رفح|الشيخزويد|سانتكاترين|حلايب|شلاتين|ابورماد|الفرافرة|الداخلة|الخارجة|باريس|بلاط|سيوة|السلوم/.test(place))return false;
 return true;
}
async function currentTurnEmployeeId(db){
 const row=await db.prepare("SELECT COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
 return row?.employee_id==null?null:Number(row.employee_id);
}
async function startAtLiveTurn(db,people,currentId){
 if(!people.length)return -1;
 const exact=people.findIndex(p=>p.role==="employee"&&p.employeeId===currentId);if(exact>=0)return exact;
 const anchor=currentId==null?null:await db.prepare("SELECT sort_order FROM employees WHERE id=?").bind(currentId).first();
 if(anchor){const next=people.findIndex(p=>p.role==="employee"&&p.sortOrder>Number(anchor.sort_order));if(next>=0)return next;}
 return 0;
}
export async function assignQueued(db,session,notify){
 await syncOpportunityWorkClock(db);
 let assigned=0;const currentId=await currentTurnEmployeeId(db);
 for(const category of ["b2c","b2b"]){
  const people=await roster(db,category);if(!people.length)continue;
  const start=await startAtLiveTurn(db,people,currentId);if(start<0)continue;
  const ordered=[...people.slice(start),...people.slice(0,start)];
  const queue=(await db.prepare("SELECT id FROM opportunities WHERE category=? AND status='pending' ORDER BY created_at,id").bind(category).all()).results||[];
  let offset=0;
  for(const item of queue){const person=ordered[offset%ordered.length];const result=await db.prepare("UPDATE opportunities SET status='assigned',assigned_role=?,assigned_employee_id=?,assigned_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(person.role,person.employeeId,item.id).run();if(Number(result.meta?.changes||0)!==1)continue;await event(db,item.id,session,"assigned","توزيع مستقل على الموظفين النشطين حتى لو لم يسجلوا دخولًا؛ وطارق للفرص التجارية فقط",null,person);
  try{await notify?.(person.role,person.employeeId,"فرصة جديدة اتخصصت ليك","اتضافت لك فرصة جديدة. افتح تبويب الفرص وراجع التفاصيل قبل انتهاء مهلة الساعتين.","opportunity-"+item.id,"/");}catch{}
  assigned++;offset++;}
 }
 await syncOpportunityWorkClock(db);
 return assigned;
}
async function assignSpecificQueued(db,session,ids,notify){
 await syncOpportunityWorkClock(db);
 const selected=[...new Set((ids||[]).map(Number).filter(Number.isSafeInteger))];
 if(!selected.length)return 0;
 const currentId=await currentTurnEmployeeId(db);let assigned=0;
 for(const category of ["b2c","b2b"]){
  const people=await roster(db,category);if(!people.length)continue;
  const start=await startAtLiveTurn(db,people,currentId);if(start<0)continue;
  const ordered=[...people.slice(start),...people.slice(0,start)];
  const marks=selected.map(()=>"?").join(",");
  const queue=(await db.prepare("SELECT id FROM opportunities WHERE id IN ("+marks+") AND category=? AND status='pending' ORDER BY created_at,id").bind(...selected,category).all()).results||[];
  let offset=0;
  for(const item of queue){
   const person=ordered[offset%ordered.length];
   const result=await db.prepare("UPDATE opportunities SET status='assigned',assigned_role=?,assigned_employee_id=?,assigned_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(person.role,person.employeeId,item.id).run();
   if(Number(result.meta?.changes||0)!==1)continue;
   await event(db,item.id,session,"assigned","توزيع الفرص الجديدة بعد تشغيل البحث؛ وطارق للفرص التجارية فقط",null,person);
   try{await notify?.(person.role,person.employeeId,"فرصة جديدة اتخصصت ليك","اتضافت لك فرصة جديدة من البحث العام. افتح تبويب الفرص وراجع التفاصيل.","opportunity-"+item.id,"/");}catch{}
   assigned++;offset++;
  }
 }
 await syncOpportunityWorkClock(db);
 return assigned;
}
async function nextPerson(db,category,currentRole,currentId){
 const people=await roster(db,category);if(!people.length)return null;
 let current=people.findIndex(p=>p.role===currentRole&&Number(p.employeeId||0)===Number(currentId||0));
 if(current<0&&currentRole==="employee"&&currentId!=null){const anchor=await db.prepare("SELECT sort_order FROM employees WHERE id=?").bind(currentId).first();if(anchor){const next=people.findIndex(p=>p.role==="employee"&&p.sortOrder>Number(anchor.sort_order));current=next>=0?next-1:people.length-1;}}
 const next=people[(current+1+people.length)%people.length];
 if(next.role===currentRole&&Number(next.employeeId||0)===Number(currentId||0))return null;
 return next;
}
export async function processOpportunityTimeouts(db,notify){
 await syncOpportunityWorkClock(db);
 const expired=(await db.prepare("SELECT id,category,assigned_role,assigned_employee_id,assigned_at FROM opportunities WHERE status='assigned' AND paused_at IS NULL AND assigned_at<=datetime('now','-2 hours') ORDER BY assigned_at,id LIMIT 100").all()).results||[];
 let moved=0;
 for(const row of expired){
  const next=await nextPerson(db,row.category,row.assigned_role,row.assigned_employee_id);if(!next)continue;
  const result=await db.prepare("UPDATE opportunities SET assigned_role=?,assigned_employee_id=?,assigned_at=CURRENT_TIMESTAMP,reminder_sent_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='assigned' AND assigned_at=?").bind(next.role,next.employeeId,row.id,row.assigned_at).run();
  if(Number(result.meta?.changes||0)!==1)continue;
  await db.prepare("INSERT INTO opportunity_events(opportunity_id,actor_role,actor_name,event_type,note,from_role,from_employee_id,to_role,to_employee_id) VALUES(?, 'system','النظام','timeout_reassigned','انتهت مهلة الساعتين دون رد',?,?,?,?)").bind(row.id,row.assigned_role,row.assigned_employee_id,next.role,next.employeeId).run();
  try{await notify?.(next.role,next.employeeId,"الفرصة انتقلت ليك","زميلك ما ردش خلال ساعتين؛ الفرصة بقت مخصصة ليك. راجعها الآن.","opportunity-"+row.id,"/");}catch{}
  moved++;
 }
 return moved;
}
async function withSources(db,rows){
 if(!rows.length)return rows;
 const grouped=new Map();
 // D1/SQLite has a finite bound-variable limit. Fetch source links in small batches
 // so the admin opportunities list keeps working as the archive grows.
 for(let offset=0;offset<rows.length;offset+=80){
  const batch=rows.slice(offset,offset+80),ids=batch.map(x=>Number(x.id)),marks=ids.map(()=>"?").join(",");
  const links=(await db.prepare("SELECT opportunity_id,platform,source_url FROM opportunity_sources WHERE opportunity_id IN ("+marks+") ORDER BY id").bind(...ids).all()).results||[];
  for(const link of links){const id=Number(link.opportunity_id);if(!grouped.has(id))grouped.set(id,[]);grouped.get(id).push({platform:link.platform,source_url:link.source_url});}
 }
 return rows.map(row=>({...row,sources:grouped.get(Number(row.id))||[{platform:row.platform,source_url:row.source_url}]}));
}
async function repairApprovedOpportunityStates(db){
 // Recover legacy approvals using either their durable approval event or the
 // contact metadata written by the approval transaction in older releases.
 // Only rows carrying an approval marker are made terminal; untouched assigned
 // opportunities remain in rotation.
 await db.prepare(`UPDATE opportunities
 SET status='contacted',
     contacted_at=COALESCE(contacted_at,(SELECT v.created_at FROM opportunity_events v WHERE v.opportunity_id=opportunities.id AND v.event_type='approved' ORDER BY v.id DESC LIMIT 1),updated_at,created_at),
     contact_note=CASE WHEN contact_note='' THEN COALESCE((SELECT v.note FROM opportunity_events v WHERE v.opportunity_id=opportunities.id AND v.event_type='approved' ORDER BY v.id DESC LIMIT 1),'') ELSE contact_note END,
     contacted_by_role=COALESCE(contacted_by_role,(SELECT v.actor_role FROM opportunity_events v WHERE v.opportunity_id=opportunities.id AND v.event_type='approved' ORDER BY v.id DESC LIMIT 1)),
     contacted_by_employee_id=COALESCE(contacted_by_employee_id,(SELECT v.actor_employee_id FROM opportunity_events v WHERE v.opportunity_id=opportunities.id AND v.event_type='approved' ORDER BY v.id DESC LIMIT 1)),
     assigned_role=NULL,assigned_employee_id=NULL,assigned_at=NULL,reminder_sent_at=NULL,paused_at=NULL,updated_at=CURRENT_TIMESTAMP
 WHERE status<>'contacted'
   AND (
     EXISTS(SELECT 1 FROM opportunity_events v WHERE v.opportunity_id=opportunities.id AND v.event_type='approved')
     OR contacted_at IS NOT NULL
     OR contact_note<>''
     OR contact_attachment_data<>''
     OR contacted_by_role IS NOT NULL
     OR contacted_by_employee_id IS NOT NULL
   )`).run();
}
async function rowsFor(db,session,archive=false){
 const employee=session?.role==="employee",status=archive?"contacted":"assigned";
 let sql="SELECT o.*,CASE WHEN o.assigned_role='target' THEN 'طارق' ELSE e.name END AS assigned_name,CASE WHEN o.contacted_by_role='target' THEN 'طارق' ELSE ce.name END AS contacted_by_name FROM opportunities o LEFT JOIN employees e ON e.id=o.assigned_employee_id LEFT JOIN employees ce ON ce.id=o.contacted_by_employee_id WHERE o.status=?";
 const binds=[status];
 if(!archive){sql+=" AND o.assigned_role=? AND ((?='target' AND o.assigned_employee_id IS NULL AND o.category='b2b') OR (?='employee' AND o.assigned_employee_id=?))";binds.push(session.role,session.role,session.role,employee?session.employeeId:0);}
 else{sql+=" AND (o.contacted_by_role=? AND ((?='target' AND o.contacted_by_employee_id IS NULL AND o.category='b2b') OR (?='employee' AND o.contacted_by_employee_id=?)))";binds.push(session.role,session.role,session.role,employee?session.employeeId:0);}
 sql+=" ORDER BY "+(archive?"o.contacted_at DESC":"o.assigned_at ASC");
 return withSources(db,(await db.prepare(sql).bind(...binds).all()).results||[]);
}
export async function purgeExpiredOpportunities(db){
 await ensureOpportunityTables(db);
 // Remove every opportunity after three days from creation, with all dependent history and source links.
 const expired=(await db.prepare("SELECT id FROM opportunities WHERE created_at<=datetime('now','-3 days') ORDER BY id LIMIT 500").all()).results||[];
 if(!expired.length)return 0;
 for(let offset=0;offset<expired.length;offset+=80){
  const ids=expired.slice(offset,offset+80).map(row=>Number(row.id));
  const marks=ids.map(()=>"?").join(",");
  await db.batch([
   db.prepare("DELETE FROM opportunity_events WHERE opportunity_id IN ("+marks+")").bind(...ids),
   db.prepare("DELETE FROM opportunity_sources WHERE opportunity_id IN ("+marks+")").bind(...ids),
   db.prepare("DELETE FROM opportunities WHERE id IN ("+marks+")").bind(...ids)
  ]);
 }
 return expired.length;
}
export async function processOpportunityReminders(db,notify){
 await syncOpportunityWorkClock(db);
 const due=(await db.prepare("SELECT id,assigned_role,assigned_employee_id FROM opportunities WHERE status='assigned' AND paused_at IS NULL AND reminder_sent_at IS NULL AND assigned_at<=datetime('now','-105 minutes') ORDER BY assigned_at,id LIMIT 100").all()).results||[];
 let sent=0;
 for(const row of due){
  const marked=await db.prepare("UPDATE opportunities SET reminder_sent_at=CURRENT_TIMESTAMP WHERE id=? AND status='assigned' AND reminder_sent_at IS NULL").bind(row.id).run();
  if(Number(marked.meta?.changes||0)!==1)continue;
  try{await notify?.(row.assigned_role,row.assigned_employee_id,"فاضل 15 دقيقة على انتهاء مهلة الفرصة","لسه ما سجلتش استجابة للفرصة. فاضل 15 دقيقة قبل انتقالها تلقائيًا لزميلك.","opportunity-reminder-"+row.id,"/");}catch{}
  sent++;
 }
 return sent;
}
export async function handleOpportunityApi(request,env,session,path,notify){
 const db=env.DB;
 const admin=session?.role==="admin",employee=session?.role==="employee",target=session?.role==="target";
 if(request.method==="POST"&&path==="/api/opportunities/internal-import"){
  const supplied=request.headers.get("authorization")||"";
  if(!env.OPPORTUNITY_INGEST_TOKEN)return json({error:"تهيئة الاستيراد لم تكتمل بعد"},503);
  if(supplied!=="Bearer "+env.OPPORTUNITY_INGEST_TOKEN)return json({error:"غير مصرح"},401);
  await ensureOpportunityTables(db);
  const input=await request.json().catch(()=>({})),items=Array.isArray(input.items)?input.items:[];
  if(items.length>100)return json({error:"الحد الأقصى 100 فرصة في الدفعة"},400);
  const internalAdmin={role:"admin"};
  const egypt=/(القاهرة|الجيزة|الإسكندرية|الاسكندرية|الدقهلية|الدقهليه|المنصورة|المنصوره|السادات|مدينة السادات|القاهره|الاسكندريه|الجيزه|الشرقيه|الغربيه|المنوفيه|البحيره|ميت غمر|أجا|اجا|دكرنس|شربين|بلقاس|طلخا|دمياط|طنطا|الغربية|الشرقية|الزقازيق|كفر الشيخ|المنوفية|البحيرة|بني سويف|الفيوم|المنيا|أسيوط|سوهاج|قنا|الأقصر|اسوان|أسوان|بورسعيد|الإسماعيلية|السويس|القليوبية|شبين الكوم|العاشر من رمضان|مدينة نصر|القاهرة الجديدة|cairo|giza|alexandria|dakahlia|mansoura|talkha|damietta|tanta|gharbia|sharqia|zagazig|egypt)/i;
  const excluded=/(سيناء|شرم الشيخ|دهب|نويبع|طابا|العريش|رفح|الشيخ زويد|سانت كاترين|حلايب|شلاتين|ابو رماد|الفرافرة|الداخلة|الخارجة|باريس|بلاط|سيوة|السلوم|north sinai|south sinai)/i;
  const socialPost=url=>{try{const u=new URL(url),h=u.hostname.toLowerCase().replace(/^www[.]/i,""),p=u.pathname.toLowerCase();return ((h==="facebook.com"||h.endsWith(".facebook.com"))&&(p.includes("/posts/")||p.includes("/permalink/")||p.endsWith("/permalink.php")||p.endsWith("/photo.php")||p.includes("/videos/")||p.includes("/reel/")))||((h==="instagram.com"||h.endsWith(".instagram.com"))&&(p.startsWith("/p/")||p.startsWith("/reel/")||p.startsWith("/tv/")))||((h==="x.com"||h.endsWith(".x.com")||h==="twitter.com")&&p.includes("/status/"))||((h==="linkedin.com"||h.endsWith(".linkedin.com"))&&(p.includes("/posts/")||p.includes("/feed/update/")));}catch{return false;}};
  let created=0,duplicates=0,invalid=0;const createdIds=[];
  for(const item of items){
   const source=String(item?.sourceUrl||""),category=item?.category;
   let valid=false;try{valid=new URL(source).protocol==="https:";}catch{}
   const location=String(item?.location||"");
   if(!valid||!["b2b","b2c"].includes(category)||!String(item?.evidence||"").trim()||!egypt.test(location)||excluded.test(location)||(category==="b2c"&&(!socialPost(source)||!validConsumerDate(item?.publishedAt)))){invalid++;continue;}
   const result=await saveOpportunity(db,item,internalAdmin);
   if(result.invalid)invalid++;else if(result.duplicate)duplicates++;else{created++;createdIds.push(result.id);}
  }
  const assigned=input.distribute===true?await assignSpecificQueued(db,internalAdmin,createdIds,notify):0;
  return json({ok:true,created,duplicates,invalid,assigned,pending:created-assigned});
 }
 if(!session)return json({error:"سجل الدخول أولًا"},401);
 await ensureOpportunityTables(db);
 if(employee&&!await employeeCanUseOpportunities(db,session.employeeId))return json({error:"تبويب الفرص غير متاح لهذا الحساب"},403);
 if(request.method==="GET"&&path==="/api/opportunities"){
  await repairApprovedOpportunityStates(db);
  await processOpportunityTimeouts(db,notify);
  if(admin){
   const rows=await withSources(db,(await db.prepare("SELECT o.*,CASE WHEN o.assigned_role='target' THEN 'طارق' ELSE e.name END AS assigned_name FROM opportunities o LEFT JOIN employees e ON e.id=o.assigned_employee_id WHERE o.status<>'invalid' ORDER BY CASE o.status WHEN 'pending' THEN 0 WHEN 'assigned' THEN 1 ELSE 2 END,o.created_at DESC,o.id DESC").all()).results||[]);
   const events=(await db.prepare("SELECT v.*,CASE WHEN v.from_role='target' THEN 'طارق' ELSE f.name END AS from_name,CASE WHEN v.to_role='target' THEN 'طارق' ELSE t.name END AS to_name FROM opportunity_events v LEFT JOIN employees f ON f.id=v.from_employee_id LEFT JOIN employees t ON t.id=v.to_employee_id ORDER BY v.id DESC LIMIT 500").all()).results||[];
   for(const row of rows){if(row.contacted_by_role==='target')row.contacted_by_name='طارق';else if(row.contacted_by_employee_id){const owner=await db.prepare("SELECT name FROM employees WHERE id=?").bind(row.contacted_by_employee_id).first();row.contacted_by_name=owner?.name||'';}}
   const approvedRows=rows.filter(x=>x.status==="contacted");
   let discoveryState=null;
   try{discoveryState=await db.prepare("SELECT last_started_at,last_status,last_message,last_finished_at FROM opportunity_discovery_state WHERE id=1").first();}catch{}
   return json({rows,approvedRows,events,discoveryState,counts:{pending:rows.filter(x=>x.status==="pending").length,assigned:rows.filter(x=>x.status==="assigned").length,contacted:approvedRows.length}});
  }
  if(!employee&&!target)return json({error:"غير مصرح"},403);
  const active=await rowsFor(db,session,false),archive=await rowsFor(db,session,true);
  return json({rows:active,archive});
 }
async function findExistingOpportunity(db,sourceKey,canonical){
 const byUrl=await db.prepare("SELECT opportunity_id AS id FROM opportunity_sources WHERE canonical_url=?").bind(canonical).first();if(byUrl)return byUrl;
 const byKey=await db.prepare("SELECT id FROM opportunities WHERE source_key=?").bind(sourceKey).first();if(byKey)return byKey;
 const retired=await db.prepare("SELECT dedupe_key FROM opportunity_dedupe_registry WHERE dedupe_key IN (?,?) LIMIT 1").bind(sourceKey,"url|"+canonical).first();
 return retired?{retired:true}:null;
}
async function registerOpportunityDedupeKeys(db,sourceKey,canonical){
 await db.prepare("INSERT OR IGNORE INTO opportunity_dedupe_registry(dedupe_key) VALUES(?),(?)").bind(sourceKey,"url|"+canonical).run();
}
async function saveOpportunity(db,item,session){
 const platform=clean(item.platform,50)||"Facebook",sourceUrl=clean(item.sourceUrl,1500),title=clean(item.title,300),category=item.category==="b2b"?"b2b":item.category==="b2c"?"b2c":"";
 if(!/^https:\/\//i.test(sourceUrl)||!title||!category)return {invalid:true};
 if(!isOpportunityInScope(item))return {invalid:true,reason:"الفرصة خارج نطاق ستائر وتنجيد الأثاث أو موقعها مستبعد"};
 if(category==="b2c"&&!validConsumerDate(item.publishedAt))return {invalid:true,reason:"يجب أن يكون تاريخ طلب المستهلك مؤكدًا وخلال آخر 3 أيام"};
 let canonical;try{canonical=canonicalOpportunityUrl(sourceUrl);}catch{return {invalid:true};}
 const sourceKey=opportunitySourceKey(item,category,canonical),existing=await findExistingOpportunity(db,sourceKey,canonical);
 if(existing){
  if(existing.retired){await registerOpportunityDedupeKeys(db,sourceKey,canonical);return {duplicate:true,retired:true};}
  const row=await db.prepare("SELECT source_key FROM opportunities WHERE id=?").bind(existing.id).first();if(row)await mergeDuplicateOpportunity(db,row.source_key,item,session);
  await db.prepare("INSERT OR IGNORE INTO opportunity_sources(opportunity_id,platform,source_url,canonical_url) VALUES(?,?,?,?)").bind(existing.id,platform,sourceUrl,canonical).run();
  await registerOpportunityDedupeKeys(db,sourceKey,canonical);
  return {duplicate:true,id:Number(existing.id)};
 }
 const result=await db.prepare("INSERT OR IGNORE INTO opportunities(platform,source_url,source_key,title,details,category,location,published_at,evidence,confidence) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(platform,sourceUrl,sourceKey,title,clean(item.details,3000),category,clean(item.location,200),clean(item.publishedAt,80),clean(item.evidence,1500),clean(item.confidence,30)||"review").run();
 const row=await db.prepare("SELECT id FROM opportunities WHERE source_key=?").bind(sourceKey).first();if(!row)return {invalid:true};
 await db.prepare("INSERT OR IGNORE INTO opportunity_sources(opportunity_id,platform,source_url,canonical_url) VALUES(?,?,?,?)").bind(row.id,platform,sourceUrl,canonical).run();
 await registerOpportunityDedupeKeys(db,sourceKey,canonical);
 if(Number(result.meta?.changes||0)===1)await event(db,row.id,session,"created","أضيفت إلى قائمة الأدمن دون توزيع");else await mergeDuplicateOpportunity(db,sourceKey,item,session);
 return {duplicate:Number(result.meta?.changes||0)!==1,id:Number(row.id)};
}
 if(request.method==="POST"&&path==="/api/opportunities/quarantine-foreign"){
  if(!admin)return json({error:"الأدمن فقط يستبعد المصادر غير المصرية"},403);
  const bad=(await db.prepare("SELECT DISTINCT o.id FROM opportunities o LEFT JOIN opportunity_sources s ON s.opportunity_id=o.id WHERE o.status IN ('pending','assigned') AND (lower(o.source_url) LIKE '%://%.sa/%' OR lower(o.source_url) LIKE '%://%.com.sa/%' OR lower(s.source_url) LIKE '%://%.sa/%' OR lower(s.source_url) LIKE '%://%.com.sa/%' OR lower(o.source_url) LIKE '%://muqawil.org/%' OR lower(s.source_url) LIKE '%://muqawil.org/%')").all()).results||[];
  let quarantined=0;
  for(const row of bad){
   const result=await db.prepare("UPDATE opportunities SET status='invalid',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('pending','assigned')").bind(row.id).run();
   if(Number(result.meta?.changes||0)!==1)continue;
   await event(db,row.id,session,"excluded","استبعاد إداري: مصدر أجنبي أو غير مثبت أنه مصري؛ تم إخفاء الفرصة من قوائم الموظفين مع الاحتفاظ بسجلها.");
   quarantined++;
  }
  return json({ok:true,quarantined});
 }
 if(request.method==="POST"&&path==="/api/opportunities/create"){
  if(!admin)return json({error:"الأدمن فقط يضيف الفرص"},403);
  const input=await request.json().catch(()=>({})),result=await saveOpportunity(db,input,session);
  if(result.invalid)return json({error:result.reason||"أدخل رابطًا عامًا صحيحًا والعنوان والنوع، وتأكد من تاريخ طلب المستهلك خلال آخر 3 أيام"},400);
  return json({ok:true,...result});
 }
 if(request.method==="POST"&&path==="/api/opportunities/bulk"){
  if(!admin)return json({error:"الأدمن فقط يستورد الفرص"},403);
  const input=await request.json().catch(()=>({})),items=Array.isArray(input.items)?input.items:[];
  if(!items.length||items.length>100)return json({error:"أرسل من 1 إلى 100 فرصة في الدفعة الواحدة"},400);
  let created=0,duplicates=0,invalid=0;
  for(const item of items){const result=await saveOpportunity(db,item,session);if(result.invalid)invalid++;else if(result.duplicate)duplicates++;else created++;}
  return json({ok:true,created,duplicates,invalid});
 }
 if(request.method==="POST"&&path==="/api/opportunities/admin-delete"){
  if(!admin)return json({error:"الأدمن فقط يحذف الفرص نهائيًا"},403);
  const input=await request.json().catch(()=>({})),id=Number(input.id);
  if(!Number.isSafeInteger(id)||id<=0)return json({error:"رقم الفرصة غير صحيح"},400);
  const row=await db.prepare("SELECT id FROM opportunities WHERE id=?").bind(id).first();
  if(!row)return json({error:"الفرصة غير موجودة"},404);
  await db.prepare("DELETE FROM opportunity_events WHERE opportunity_id=?").bind(id).run();
  await db.prepare("DELETE FROM opportunity_sources WHERE opportunity_id=?").bind(id).run();
  await db.prepare("DELETE FROM opportunities WHERE id=?").bind(id).run();
  return json({ok:true,deleted:true,message:"تم حذف الفرصة نهائيًا من قاعدة بيانات الفرص دون نقلها للأرشيف."});
 }
 if(request.method==="POST"&&path==="/api/opportunities/admin-reassign"){
  if(!admin)return json({error:"الأدمن فقط ينقل الفرص"},403);
  const input=await request.json().catch(()=>({})),id=Number(input.id),owner=input.owner;
  if(!Number.isSafeInteger(id)||id<=0)return json({error:"رقم الفرصة غير صحيح"},400);
  const row=await db.prepare("SELECT id,category,status,assigned_role,assigned_employee_id FROM opportunities WHERE id=?").bind(id).first();
  if(!row)return json({error:"الفرصة غير موجودة"},404);
  if(!["assigned","pending"].includes(row.status))return json({error:"يمكن نقل الفرص المعلقة أو المسندة فقط؛ الفرص المعتمدة تظل في الأرشيف."},409);
  let person=null;
  if(owner==="target"){if(row.category!=="b2b")return json({error:"طارق يستقبل الفرص التجارية فقط."},400);person={role:"target",employeeId:null,name:"طارق"};}
  else{const employeeId=Number(owner);if(!Number.isSafeInteger(employeeId)||employeeId<=0)return json({error:"اختر موظفًا صحيحًا."},400);const eligible=await db.prepare("SELECT id,name,active,frozen FROM employees WHERE id=?").bind(employeeId).first();if(!eligible||Number(eligible.active)!==1||Number(eligible.frozen)!==0||norm(eligible.name)==="طارق")return json({error:"الموظف غير متاح لاستلام الفرصة."},400);person={role:"employee",employeeId:Number(eligible.id),name:eligible.name};}
  if(row.assigned_role===person.role&&Number(row.assigned_employee_id||0)===Number(person.employeeId||0)&&row.status==="assigned")return json({error:"الفرصة بالفعل مع الموظف المختار."},409);
  const previous={role:row.assigned_role,employeeId:row.assigned_employee_id};
  const changed=await db.prepare("UPDATE opportunities SET status='assigned',assigned_role=?,assigned_employee_id=?,assigned_at=CURRENT_TIMESTAMP,reminder_sent_at=NULL,paused_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status IN ('assigned','pending')").bind(person.role,person.employeeId,id).run();
  if(Number(changed.meta?.changes||0)!==1)return json({error:"تعذر نقل الفرصة؛ حدّث القائمة وحاول مرة أخرى."},409);
  await event(db,id,session,"admin_reassigned","نقل يدوي بواسطة الأدمن إلى "+person.name,previous,person);
  try{await notify?.(person.role,person.employeeId,"فرصة اتنقلت ليك","الأدمن خصص لك فرصة جديدة. افتح تبويب الفرص وراجع التفاصيل.","opportunity-"+id,"/");}catch{}
  return json({ok:true,reassigned:true,assigned_name:person.name});
 }
 if(request.method==="POST"&&path==="/api/opportunities/distribute"){
  if(!admin)return json({error:"الأدمن فقط يبدأ التوزيع"},403);
  const count=await assignQueued(db,session,notify);return json({ok:true,assigned:count});
 }
 if(request.method==="POST"&&path==="/api/opportunities/respond"){
  if(!employee&&!target)return json({error:"غير مصرح"},403);
  const input=await request.json().catch(()=>({})),id=Number(input.id),note=clean(input.note,2000);
  const attachment=String(input.attachmentData||"");
  const attachmentName=clean(input.attachmentName||"screenshot.jpg",180);
  if(!Number.isSafeInteger(id)||!note)return json({error:"اكتب ملاحظات التواصل قبل اعتماد الفرصة"},400);
  if(attachment&&(!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(attachment)||attachment.length>1200000))return json({error:"تعذر رفع الصورة: اختار صورة JPG أو PNG أو WEBP أصغر من 900 كيلوبايت بعد الضغط"},400);
  const owner=await db.prepare("SELECT id,category,assigned_role,assigned_employee_id,status FROM opportunities WHERE id=?").bind(id).first();
  if(!owner||owner.status!=="assigned"||owner.assigned_role!==session.role||(employee&&Number(owner.assigned_employee_id)!==Number(session.employeeId))||(target&&(owner.category!=="b2b"||owner.assigned_employee_id!==null)))return json({error:"الفرصة لم تعد ضمن فرصك الجديدة"},403);
  const result=await db.prepare("UPDATE opportunities SET status='contacted',contacted_at=CURRENT_TIMESTAMP,contact_note=?,contact_attachment_data=?,contact_attachment_name=?,contacted_by_role=?,contacted_by_employee_id=?,assigned_role=NULL,assigned_employee_id=NULL,assigned_at=NULL,reminder_sent_at=NULL,paused_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='assigned' AND assigned_role=? AND ((?='target' AND assigned_employee_id IS NULL) OR (?='employee' AND assigned_employee_id=?))").bind(note,attachment,attachment?attachmentName:"",session.role,employee?session.employeeId:null,id,session.role,session.role,session.role,employee?session.employeeId:0).run();
  if(Number(result.meta?.changes||0)!==1)return json({error:"تم سحب الفرصة أو اعتمادها بالفعل"},409);
  await event(db,id,session,"approved",note||"تم اعتماد الفرصة بإرفاق إثبات المحادثة");
  return json({ok:true,approved:true});
 }
 return json({error:"مسار الفرص غير معروف"},404);
}
