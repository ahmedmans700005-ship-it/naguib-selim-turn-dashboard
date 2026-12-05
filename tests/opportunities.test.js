import test from "node:test";
import assert from "node:assert/strict";
import { assignQueued, processOpportunityTimeouts, processOpportunityReminders, mergeDuplicateOpportunity, opportunitySourceKey, isOpportunityInScope, validConsumerDate, handleOpportunityApi } from "../src/opportunities.js";

const staff=[
 {id:1,name:"أحمد",sort_order:0,active:1,frozen:0,loggedToday:true},
 {id:2,name:"عبدالله",sort_order:1,active:1,frozen:0,loggedToday:true},
 {id:3,name:"عبدالرحمن",sort_order:2,active:1,frozen:0,loggedToday:true},
 {id:4,name:"إبراهيم",sort_order:3,active:1,frozen:0,loggedToday:true},
 {id:5,name:"محمد",sort_order:4,active:1,frozen:0,loggedToday:true}
];
class FakeD1{
 constructor(){this.employees=staff.map(x=>({...x}));this.opportunities=[];this.events=[];this.currentTurnEmployeeId=4;this.targetLastSeen=Date.now();this.dedupeKeys=new Set();}
 prepare(sql){const db=this;let args=[];return{
  bind(...values){args=values;return this;},
  async run(){
   if(sql.startsWith("UPDATE opportunities SET status='assigned'")){const [role,employeeId,id]=args;const row=db.opportunities.find(x=>x.id===id&&x.status==="pending");if(row)Object.assign(row,{status:"assigned",assigned_role:role,assigned_employee_id:employeeId,assigned_at:"2026-12-01 10:00:00",reminder_sent_at:null});return{meta:{changes:row?1:0}};}
   if(sql.startsWith("UPDATE opportunities SET assigned_role")){const [role,employeeId,id,oldTime]=args;const row=db.opportunities.find(x=>x.id===id&&x.status==="assigned"&&x.assigned_at===oldTime);if(row)Object.assign(row,{assigned_role:role,assigned_employee_id:employeeId,assigned_at:"2026-12-01 10:00:00",reminder_sent_at:null});return{meta:{changes:row?1:0}};}
   if(sql.startsWith("UPDATE opportunities SET status='contacted'")){const [contact_note,contact_attachment_data,contact_attachment_name,contacted_by_role,contacted_by_employee_id,id]=args;const row=db.opportunities.find(x=>x.id===id&&x.status==="assigned");if(row)Object.assign(row,{status:"contacted",contact_note,contact_attachment_data,contact_attachment_name,contacted_by_role,contacted_by_employee_id,assigned_role:null,assigned_employee_id:null,assigned_at:null,reminder_sent_at:null,paused_at:null});return{meta:{changes:row?1:0}};}
   if(sql.startsWith("UPDATE opportunities SET reminder_sent_at=")){const [id]=args;const row=db.opportunities.find(x=>x.id===id&&x.status==="assigned"&&!x.reminder_sent_at);if(row)row.reminder_sent_at="2026-12-01 11:45:00";return{meta:{changes:row?1:0}};}
   if(sql.startsWith("UPDATE opportunities SET details=")){const [details,evidence,id]=args;const row=db.opportunities.find(x=>x.id===id);if(row)Object.assign(row,{details,evidence});return{meta:{changes:row?1:0}};}
   if(sql.startsWith("INSERT OR IGNORE INTO opportunity_dedupe_registry")){for(const key of args)db.dedupeKeys.add(key);return{meta:{changes:1}};}
   if(sql.startsWith("INSERT INTO opportunity_events")){db.events.push({sql,args});return{meta:{changes:1}};}
   return{meta:{changes:0}};
  },
  async all(){
   if(sql.startsWith("SELECT id,name,sort_order FROM employees WHERE active=1 AND frozen=0"))return{results:db.employees.filter(x=>x.active&&!x.frozen).map(({id,name,sort_order})=>({id,name,sort_order}))};
   if(sql.startsWith("SELECT id FROM opportunities")){const category=args[0];return{results:db.opportunities.filter(x=>x.category===category&&x.status==="pending").sort((a,b)=>a.id-b.id).map(x=>({id:x.id}))};}
   if(sql.startsWith("SELECT id,category,assigned_role"))return{results:db.opportunities.filter(x=>x.expired&&x.status==="assigned")};
   if(sql.includes("reminder_sent_at IS NULL"))return{results:db.opportunities.filter(x=>x.reminderDue&&x.status==="assigned"&&!x.reminder_sent_at).map(x=>({id:x.id,assigned_role:x.assigned_role,assigned_employee_id:x.assigned_employee_id}))};
   if(sql.startsWith("SELECT o.*,CASE WHEN o.assigned_role")){
    if(args.length===0)return{results:db.opportunities.map(x=>({...x,assigned_name:""}))};
    const [status,role,, ,employeeId]=args;
    return{results:db.opportunities.filter(x=>x.status===status&&x.assigned_role===role&&(role==="target"?(x.assigned_employee_id==null&&x.category==="b2b"):x.assigned_employee_id===employeeId)).map(x=>({...x,assigned_name:""}))};
   }
   if(sql.startsWith("SELECT opportunity_id,platform,source_url"))return{results:[]};
   return{results:[]};
  },
  async first(){
   if(sql.includes("FROM shifts s JOIN employees e")&&sql.includes("resolved_at IS NULL"))return db.currentTurnEmployeeId==null?null:{employee_id:db.currentTurnEmployeeId};
   if(sql==="SELECT sort_order FROM employees WHERE id=?"){const row=db.employees.find(x=>x.id===args[0]);return row?{sort_order:row.sort_order}:null;}
   if(sql==="SELECT last_seen FROM target_presence WHERE id=1")return{last_seen:db.targetLastSeen};
   if(sql==="SELECT name,active,frozen FROM employees WHERE id=?"){const row=db.employees.find(x=>x.id===args[0]);return row?{name:row.name,active:row.active,frozen:row.frozen}:null;}
   if(sql==="SELECT name FROM employees WHERE id=?"){const row=db.employees.find(x=>x.id===args[0]);return row?{name:row.name}:null;}
   if(sql.startsWith("SELECT id,category,assigned_role"))return db.opportunities.find(x=>x.id===args[0])||null;
   if(sql.startsWith("SELECT source_key FROM opportunities"))return db.opportunities.find(x=>x.id===args[0])||null;
   if(sql.startsWith("SELECT id,details,evidence"))return db.opportunities.find(x=>x.source_key===args[0])||null;
   if(sql.startsWith("SELECT opportunity_id AS id"))return null;
   if(sql.startsWith("SELECT dedupe_key FROM opportunity_dedupe_registry")){const key=args.find(value=>db.dedupeKeys.has(value));return key?{dedupe_key:key}:null;}
   if(sql.startsWith("SELECT id FROM opportunities WHERE source_key"))return db.opportunities.find(x=>x.source_key===args[0])||null;
   return null;
  }
 };}
}
test("B2C and B2B opportunity assignment follows the live turn order and includes Tarek only in B2B",async()=>{
 const db=new FakeD1();
 for(let id=1;id<=6;id++)db.opportunities.push({id,category:"b2c",status:"pending"});
 for(let id=7;id<=13;id++)db.opportunities.push({id,category:"b2b",status:"pending"});
 assert.equal(await assignQueued(db,{role:"admin"}),13);
 assert.deepEqual(db.opportunities.filter(x=>x.category==="b2c").map(x=>x.assigned_employee_id),[4,5,1,2,3,4]);
 assert.deepEqual(db.opportunities.filter(x=>x.category==="b2b").map(x=>x.assigned_role==="target"?"طارق":x.assigned_employee_id),[4,5,"طارق",1,2,3,4]);
 assert.equal(db.opportunities.some(x=>x.assigned_employee_id===5),true);
});
test("employees who did not log in today remain eligible for opportunities",async()=>{
 const db=new FakeD1();db.employees.find(x=>x.id===1).loggedToday=false;db.currentTurnEmployeeId=1;
 for(let id=1;id<=5;id++)db.opportunities.push({id,category:"b2c",status:"pending"});
 assert.equal(await assignQueued(db,{role:"admin"}),5);
 assert.deepEqual(db.opportunities.map(x=>x.assigned_employee_id),[1,2,3,4,5]);
});
test("if Mohamed holds the live turn, he remains eligible in the opportunities rotation",async()=>{
 const db=new FakeD1();db.currentTurnEmployeeId=5;db.opportunities.push({id:1,category:"b2c",status:"pending"});
 assert.equal(await assignQueued(db,{role:"admin"}),1);
 assert.equal(db.opportunities[0].assigned_employee_id,5);
});
test("distribution starts from the first eligible employee even without a live turn holder",async()=>{
 const db=new FakeD1();db.currentTurnEmployeeId=null;db.opportunities.push({id:1,category:"b2c",status:"pending"});
 assert.equal(await assignQueued(db,{role:"admin"}),1);assert.equal(db.opportunities[0].assigned_employee_id,1);
 db.employees.forEach(x=>x.active=0);db.opportunities.push({id:2,category:"b2c",status:"pending"});
 assert.equal(await assignQueued(db,{role:"admin"}),0);
});
test("Tarek remains eligible for commercial opportunities while offline",async()=>{
 const db=new FakeD1();db.currentTurnEmployeeId=4;db.targetLastSeen=0;
 for(let id=1;id<=6;id++)db.opportunities.push({id,category:"b2b",status:"pending"});
 await assignQueued(db,{role:"admin"});
 assert.equal(db.opportunities.some(x=>x.assigned_role==="target"),true);
 assert.equal(db.opportunities.some(x=>x.assigned_employee_id===5),true);
});
test("same identified lead and locality deduplicates across platforms even when titles differ",()=>{
 const facebook=opportunitySourceKey({identity:"ورشة النور",title:"طلب أقمشة ستائر",location:"المنصورة"},"b2b","https://facebook.com/post/1");
 const instagram=opportunitySourceKey({identity:"ورشة النور",title:"مصنع ستائر وتنجيد",location:"المنصورة"},"b2b","https://instagram.com/p/2");
 assert.equal(facebook,instagram);
});
test("without a stable identity, different platform URLs remain separate to avoid false merges",()=>{
 const facebook=opportunitySourceKey({title:"مطلوب ستائر",location:"المنصورة"},"b2c","https://facebook.com/post/1");
 const instagram=opportunitySourceKey({title:"مطلوب ستائر",location:"المنصورة"},"b2c","https://instagram.com/p/2");
 assert.notEqual(facebook,instagram);
});
test("the 105-minute opportunity reminder is sent once to the assigned employee",async()=>{
 const db=new FakeD1();db.opportunities.push({id:19,category:"b2c",status:"assigned",assigned_role:"employee",assigned_employee_id:3,reminderDue:true});
 const sent=[];assert.equal(await processOpportunityReminders(db,async(...args)=>sent.push(args)),1);
 assert.equal(db.opportunities[0].reminder_sent_at,"2026-12-01 11:45:00");
 assert.equal(sent.length,1);assert.equal(sent[0][0],"employee");assert.equal(sent[0][1],3);assert.match(sent[0][2],/15 دقيقة/);
 assert.equal(await processOpportunityReminders(db,async(...args)=>sent.push(args)),0);assert.equal(sent.length,1);
});
test("an opportunity timeout notifies the next employee after reassignment",async()=>{
 const db=new FakeD1();db.opportunities.push({id:18,category:"b2b",status:"assigned",assigned_role:"employee",assigned_employee_id:1,assigned_at:"2026-11-30 13:00:00",reminder_sent_at:"2026-11-30 14:45:00",expired:true});
 const sent=[];assert.equal(await processOpportunityTimeouts(db,async(...args)=>sent.push(args)),1);
 assert.equal(sent.length,1);assert.equal(sent[0][0],"employee");assert.equal(sent[0][1],2);assert.match(sent[0][2],/انتقلت ليك/);assert.equal(db.opportunities[0].reminder_sent_at,null);
});
test("an expired opportunity moves to the next eligible employee",async()=>{
 const db=new FakeD1();db.opportunities.push({id:20,category:"b2b",status:"assigned",assigned_role:"employee",assigned_employee_id:1,assigned_at:"2026-11-30 13:00:00",expired:true});
 assert.equal(await processOpportunityTimeouts(db),1);assert.equal(db.opportunities[0].assigned_employee_id,2);
});
test("an expired opportunity assigned to Tarek moves to the first eligible employee",async()=>{
 const db=new FakeD1();db.opportunities.push({id:21,category:"b2b",status:"assigned",assigned_role:"target",assigned_employee_id:null,assigned_at:"2026-11-30 13:00:00",expired:true});
 assert.equal(await processOpportunityTimeouts(db),1);assert.equal(db.opportunities[0].assigned_role,"employee");assert.equal(db.opportunities[0].assigned_employee_id,1);
});
test("duplicate comments are appended once to one opportunity",async()=>{
 const db=new FakeD1();db.opportunities.push({id:42,source_key:"Facebook|post42",details:"طلب ستائر",evidence:"تعليق يطلب السعر"});
 const item={details:"تعليق يطلب سعر الجملة",evidence:"تعليق إضافي من نفس المنشور"};
 await mergeDuplicateOpportunity(db,"Facebook|post42",item,{role:"admin"});await mergeDuplicateOpportunity(db,"Facebook|post42",item,{role:"admin"});
 assert.match(db.opportunities[0].details,/طلب ستائر[\s\S]*تعليق يطلب سعر الجملة/);
 assert.equal((db.opportunities[0].details.match(/تعليق يطلب سعر الجملة/g)||[]).length,1);
 assert.match(db.opportunities[0].evidence,/تعليق إضافي من نفس المنشور/);
});
test("an active employee can read opportunities",async()=>{
 const db=new FakeD1();const response=await handleOpportunityApi(new Request("https://example.test/api/opportunities"),{DB:db},{role:"employee",employeeId:5},"/api/opportunities");
 assert.equal(response.status,200);
});
test("employee API results are restricted to the exact assigned owner",async()=>{
 const db=new FakeD1();
 db.opportunities.push({id:51,category:"b2c",status:"assigned",assigned_role:"employee",assigned_employee_id:1},{id:52,category:"b2c",status:"assigned",assigned_role:"employee",assigned_employee_id:2});
 const one=await handleOpportunityApi(new Request("https://example.test/api/opportunities"),{DB:db},{role:"employee",employeeId:1},"/api/opportunities");
 const two=await handleOpportunityApi(new Request("https://example.test/api/opportunities"),{DB:db},{role:"employee",employeeId:2},"/api/opportunities");
 assert.deepEqual((await one.json()).rows.map(x=>x.id),[51]);assert.deepEqual((await two.json()).rows.map(x=>x.id),[52]);
});
test("Tarek sees only B2B assignments",async()=>{
 const db=new FakeD1();
 db.opportunities.push({id:61,category:"b2b",status:"assigned",assigned_role:"target",assigned_employee_id:null},{id:62,category:"b2c",status:"assigned",assigned_role:"target",assigned_employee_id:null});
 const response=await handleOpportunityApi(new Request("https://example.test/api/opportunities"),{DB:db},{role:"target",employeeId:null},"/api/opportunities");
 assert.deepEqual((await response.json()).rows.map(x=>x.id),[61]);
});

test("consumer opportunity dates must be real and within the last three days, never in the future",()=>{
 assert.equal(validConsumerDate(new Date().toISOString()),true);
 assert.equal(validConsumerDate(new Date(Date.now()-3*86400000+1000).toISOString()),true);
 assert.equal(validConsumerDate(new Date(Date.now()-3*86400000-1000).toISOString()),false);
 assert.equal(validConsumerDate(new Date(Date.now()+60*60*1000).toISOString()),false);
 assert.equal(validConsumerDate("not-a-date"),false);
});

test("scope filter accepts curtain and upholstery leads but rejects clothing fabric and Sinai",()=>{
 assert.equal(isOpportunityInScope({title:"مطلوب قماش ستائر",location:"المنصورة"}),true);
 assert.equal(isOpportunityInScope({title:"مطلوب قماش فساتين وملابس",location:"المنصورة"}),false);
 assert.equal(isOpportunityInScope({title:"ورشة تنجيد انتريهات",location:"شمال سيناء"}),false);
 assert.equal(isOpportunityInScope({title:"مكتب هندسي لتصميم الستائر",location:"القاهرة"}),true);
 assert.equal(isOpportunityInScope({title:"Curtain fabric supplier",location:"Cairo"}),true);
 assert.equal(isOpportunityInScope({title:"Dress fabric supplier",location:"Cairo"}),false);
});


test("internal discovery import reports a not-yet-propagated secret as retryable",async()=>{
 const db=new FakeD1();
 const request=new Request("https://example.test/api/opportunities/internal-import",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({items:[]})});
 const response=await handleOpportunityApi(request,{DB:db},null,"/api/opportunities/internal-import");
 assert.equal(response.status,503);
});

test("internal discovery import rejects requests without the one-run secret",async()=>{
 const db=new FakeD1();
 const request=new Request("https://example.test/api/opportunities/internal-import",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({items:[]})});
 const response=await handleOpportunityApi(request,{DB:db,OPPORTUNITY_INGEST_TOKEN:"one-run-secret"},null,"/api/opportunities/internal-import");
 assert.equal(response.status,401);
});

test("internal discovery import never distributes opportunities before admin approval",async()=>{
 const db=new FakeD1();
 db.opportunities.push({id:700,category:"b2b",status:"pending"});
 const request=new Request("https://example.test/api/opportunities/internal-import",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer one-run-secret"},body:JSON.stringify({items:[]})});
 const response=await handleOpportunityApi(request,{DB:db,OPPORTUNITY_INGEST_TOKEN:"one-run-secret"},null,"/api/opportunities/internal-import");
 const data=await response.json();
 assert.equal(response.status,200);
 assert.equal(data.assigned,0);
 assert.equal(db.opportunities[0].status,"pending");
});

test("internal discovery import accepts only coordinate-backed OpenStreetMap B2B candidates",async()=>{
 const db=new FakeD1();
 const request=new Request("https://example.test/api/opportunities/internal-import",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer one-run-secret"},body:JSON.stringify({items:[{platform:"Facebook",category:"b2b",sourceUrl:"https://facebook.com/groups/1/posts/2",title:"محل ستائر",evidence:"coordinates 30,31"}]})});
 const response=await handleOpportunityApi(request,{DB:db,OPPORTUNITY_INGEST_TOKEN:"one-run-secret"},null,"/api/opportunities/internal-import");
 assert.equal(response.status,200);
 assert.equal((await response.json()).invalid,1);
});


test("opportunity approval requires a contact note but screenshot proof is optional",async()=>{
 for(const payload of [{id:91},{id:91,attachmentData:"data:image/png;base64,aGVsbG8="}]){
  const db=new FakeD1();db.opportunities.push({id:91,category:"b2c",status:"assigned",assigned_role:"employee",assigned_employee_id:1});
  const request=new Request("https://example.test/api/opportunities/respond",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
  const response=await handleOpportunityApi(request,{DB:db},{role:"employee",employeeId:1},"/api/opportunities/respond");
  assert.equal(response.status,400);assert.equal(db.opportunities[0].status,"assigned");
 }
});

test("employee can approve an opportunity with notes and an optional screenshot",async()=>{
 const db=new FakeD1();db.opportunities.push({id:92,category:"b2c",status:"assigned",assigned_role:"employee",assigned_employee_id:1});
 const attachmentData="data:image/png;base64,aGVsbG8=";
 const request=new Request("https://example.test/api/opportunities/respond",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:92,note:"تم التواصل والعميل طلب عينة",attachmentData,attachmentName:"conversation.png"})});
 const response=await handleOpportunityApi(request,{DB:db},{role:"employee",employeeId:1},"/api/opportunities/respond");
 assert.equal(response.status,200);assert.equal(db.opportunities[0].status,"contacted");assert.equal(db.opportunities[0].contact_note,"تم التواصل والعميل طلب عينة");assert.equal(db.opportunities[0].contact_attachment_data,attachmentData);assert.equal(db.opportunities[0].contact_attachment_name,"conversation.png");
});


test("admin archive includes the approval note, screenshot and employee identity",async()=>{
 const db=new FakeD1();
 db.opportunities.push({id:94,category:"b2b",status:"contacted",assigned_role:"employee",assigned_employee_id:1,contacted_by_role:"employee",contacted_by_employee_id:1,contact_note:"طلب عرض سعر",contact_attachment_data:"data:image/png;base64,aGVsbG8=",contact_attachment_name:"proof.png"});
 const response=await handleOpportunityApi(new Request("https://example.test/api/opportunities"),{DB:db},{role:"admin"},"/api/opportunities");
 const data=await response.json();
 assert.equal(response.status,200);assert.equal(data.rows[0].contact_note,"طلب عرض سعر");assert.equal(data.rows[0].contact_attachment_name,"proof.png");assert.equal(data.rows[0].contacted_by_name,"أحمد");
});


test("employee can approve an assigned opportunity with feedback and no screenshot",async()=>{
 const db=new FakeD1();
 db.opportunities.push({id:901,category:"b2c",status:"assigned",assigned_role:"employee",assigned_employee_id:5,assigned_at:"2026-12-03 12:00:00"});
 const response=await handleOpportunityApi(
  new Request("https://example.test/api/opportunities/respond",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:901,note:"تم التواصل والعميل طلب كتالوج"})}),
  {DB:db},{role:"employee",employeeId:5},"/api/opportunities/respond"
 );
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{ok:true,approved:true});
 assert.equal(db.opportunities[0].status,"contacted");
 assert.equal(db.opportunities[0].contact_note,"تم التواصل والعميل طلب كتالوج");
 assert.equal(db.opportunities[0].contacted_by_role,"employee");
 assert.equal(db.opportunities[0].contacted_by_employee_id,5);
 assert.equal(db.opportunities[0].assigned_role,null);
 assert.equal(db.opportunities[0].assigned_employee_id,null);
 assert.equal(db.events.at(-1).args[4],"approved");
});

test("approving an expired assignment wins over timeout reassignment and archives it to the same employee",async()=>{
 const db=new FakeD1();
 db.opportunities.push({id:901,category:"b2b",status:"assigned",assigned_role:"employee",assigned_employee_id:1,assigned_at:"2026-11-30 13:00:00",expired:true});
 const request=new Request("https://example.test/api/opportunities/respond",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:901,note:"تم التواصل مع العميل"})});
 const response=await handleOpportunityApi(request,{DB:db},{role:"employee",employeeId:1},"/api/opportunities/respond");
 assert.equal(response.status,200);
 assert.equal(db.opportunities[0].status,"contacted");
 assert.equal(db.opportunities[0].contacted_by_role,"employee");
 assert.equal(db.opportunities[0].contacted_by_employee_id,1);
 assert.equal(db.opportunities[0].assigned_role,null);
 assert.equal(db.opportunities[0].assigned_employee_id,null);
});

test("a permanently retired source URL is never imported again",async()=>{
 const db=new FakeD1();
 db.dedupeKeys.add("url|https://facebook.com/groups/1/posts/777");
 const request=new Request("https://example.test/api/opportunities/create",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({platform:"Facebook",sourceUrl:"https://www.facebook.com/groups/1/posts/777?fbclid=old",title:"ورشة ستائر",details:"نشاط ستائر",category:"b2b",location:"المنصورة",evidence:"صفحة عامة موثقة"})});
 const response=await handleOpportunityApi(request,{DB:db},{role:"admin"},"/api/opportunities/create");
 const data=await response.json();
 assert.equal(response.status,200);assert.equal(data.duplicate,true);assert.equal(data.retired,true);assert.equal(db.opportunities.length,0);
});

test("a permanently retired business identity is not re-imported from another platform URL",async()=>{
 const db=new FakeD1();
 db.dedupeKeys.add("identity|b2b|المنصورة|ورشةالنور");
 const request=new Request("https://example.test/api/opportunities/create",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({platform:"Instagram",sourceUrl:"https://www.instagram.com/p/newpost/",identity:"ورشة النور",title:"مصنع ستائر وتنجيد",details:"نشاط ورشة ستائر",category:"b2b",location:"المنصورة",evidence:"صفحة عامة موثقة"})});
 const response=await handleOpportunityApi(request,{DB:db},{role:"admin"},"/api/opportunities/create");
 const data=await response.json();
 assert.equal(response.status,200);assert.equal(data.duplicate,true);assert.equal(data.retired,true);assert.equal(db.opportunities.length,0);
});
