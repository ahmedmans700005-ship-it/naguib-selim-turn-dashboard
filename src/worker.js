import { generateVapidKeys } from "@mmmike/web-push/vapid";
import { sendPushNotification, isPushServiceEndpoint } from "@mmmike/web-push/send";
const DEFAULT_EMPLOYEES = ["عبدالرحمن", "إبراهيم", "أحمد", "عبدالله", "محمد"];
const COOKIE = "ns_session";
const SESSION_SECONDS = 60 * 60 * 24;
async function ensureAdminRecoveryTables(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_recovery_codes (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_admin_recovery_email ON admin_recovery_codes(email,created_at)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_credentials (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL, password_hash TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_recovery_key (id INTEGER PRIMARY KEY CHECK(id=1), code_hash TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
}
async function passwordDigest(password, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",hash:"SHA-256",salt:new TextEncoder().encode(salt),iterations:210000},key,256);
  return base64url(bits);
}
function constantEqual(a,b) {
  if(typeof a!=="string" || typeof b!=="string" || a.length!==b.length) return false;
  let diff=0; for(let i=0;i<a.length;i++) diff |= a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}


const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });

const cookieValue = (request, key) => {
  const raw = request.headers.get("Cookie") || "";
  const found = raw.split(";").map(v => v.trim()).find(v => v.startsWith(key + "="));
  return found ? decodeURIComponent(found.slice(key.length + 1)) : "";
};

const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

async function sign(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
}

async function makeSession(payload, secret) {
  const body = base64url(new TextEncoder().encode(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + SESSION_SECONDS })));
  return body + "." + await sign(body, secret);
}

async function readSession(request, secret) {
  const token = cookieValue(request, COOKIE);
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = await sign(body, secret);
  if (signature.length !== expected.length) return null;
  let mismatch = 0;
  for (let i = 0; i < signature.length; i++) mismatch |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  if (mismatch) return null;
  try {
    const decoded = atob(body.replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(decoded, c => c.charCodeAt(0))));
    return payload.exp > Date.now() / 1000 ? payload : null;
  } catch { return null; }
}

const setCookie = token => `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_SECONDS}`;
const clearCookie = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}

function sameOrigin(request) {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return true;
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}

async function audit(db, actor, action, details = "") {
  await db.prepare("INSERT INTO audit_log(actor, action, details) VALUES(?,?,?)")
    .bind(actor, action, String(details).slice(0, 500)).run();
}

function withinWorkHours() { const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Cairo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date()); const hour=Number(parts.find(p=>p.type==="hour").value); return hour>=9; }

function cairoDay() {
  return new Intl.DateTimeFormat("en-CA", {timeZone:"Africa/Cairo",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
}
async function ensureActiveDay(db, env) {
  const day=cairoDay();
  const active=await db.prepare("SELECT day_key FROM active_day WHERE id=1").first();
  if (!active) {
    await db.prepare("INSERT OR IGNORE INTO active_day(id,day_key,started_by) VALUES(1,?,'system')").bind(day).run();
    return;
  }
  if (active.day_key === day) return;
  const results=await db.batch([
    db.prepare("UPDATE active_day SET day_key=?,started_at=CURRENT_TIMESTAMP,started_by='system' WHERE id=1 AND day_key<>?").bind(day,day),
    db.prepare("UPDATE shifts SET result='skipped',resolved_at=CURRENT_TIMESTAMP WHERE resolved_at IS NULL"),
    db.prepare("UPDATE turn_requests SET status='cancelled',reviewed_at=CURRENT_TIMESTAMP WHERE status IN ('pending','approved')"),
    db.prepare("DELETE FROM employee_presence")
  ]);
  if (Number(results?.[0]?.meta?.changes||0)===1 && env) {
    const subs=await db.prepare("SELECT DISTINCT employee_id FROM push_subscriptions WHERE role='employee' AND employee_id IS NOT NULL").all().catch(()=>({results:[]}));
    await Promise.all((subs.results||[]).map(row=>pushToRecipient(db,env,"employee",row.employee_id,"انتهى يوم العمل","باي باي يا بطل 👋 اليوم انتهى.. نشوفك بكرة تاني!","day-end")));
    await pushToRecipient(db,env,"admin",null,"انتهى يوم العمل","تم إغلاق يوم العمل تلقائيًا بتوقيت القاهرة.","day-end-admin");
  }
}
let employeeProfilesReady = false;

const MERCHANT_NAMES=["أحمد","طارق","عبدالله","إبراهيم","عبدالرحمن"], MCOOKIE="ns_merchant_session";
const merchantSetCookie=t=>MCOOKIE+"="+encodeURIComponent(t)+"; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age="+SESSION_SECONDS;
const merchantClearCookie=MCOOKIE+"=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0";
const merchantTablesReady=new WeakSet();
async function ensureMerchantTables(db){
 if(merchantTablesReady.has(db))return;
 await db.batch([
  db.prepare("CREATE TABLE IF NOT EXISTS merchant_staff(id INTEGER PRIMARY KEY AUTOINCREMENT,display_name TEXT NOT NULL,normalized_name TEXT NOT NULL UNIQUE,employee_id INTEGER,pin_salt TEXT,pin_hash TEXT,session_version INTEGER NOT NULL DEFAULT 1,active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)))"),
  db.prepare("CREATE TABLE IF NOT EXISTS merchants(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,phone TEXT,area TEXT,address TEXT,notes TEXT,assigned_staff_id INTEGER NOT NULL REFERENCES merchant_staff(id),status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE TABLE IF NOT EXISTS merchant_visits(id INTEGER PRIMARY KEY AUTOINCREMENT,merchant_id INTEGER NOT NULL REFERENCES merchants(id),performed_by_staff_id INTEGER NOT NULL REFERENCES merchant_staff(id),status TEXT NOT NULL CHECK(status IN ('completed','not_done','scheduled','cancelled')),scheduled_for TEXT,visited_at TEXT,result TEXT,notes TEXT,amount REAL CHECK (amount IS NULL OR amount>=0),follow_up_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE TABLE IF NOT EXISTS merchant_transfer_log(id INTEGER PRIMARY KEY AUTOINCREMENT,merchant_id INTEGER NOT NULL REFERENCES merchants(id),from_staff_id INTEGER REFERENCES merchant_staff(id),to_staff_id INTEGER NOT NULL REFERENCES merchant_staff(id),actor TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE TABLE IF NOT EXISTS merchant_login_attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,ip_hash TEXT NOT NULL,attempted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE TABLE IF NOT EXISTS merchant_audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT,actor TEXT NOT NULL,action TEXT NOT NULL,details TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE TABLE IF NOT EXISTS merchant_notifications(id INTEGER PRIMARY KEY AUTOINCREMENT,recipient_role TEXT NOT NULL DEFAULT 'admin',message TEXT NOT NULL,read_at TEXT,created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_merchant_login_attempts ON merchant_login_attempts(ip_hash,attempted_at)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_merchant_notifications_unread ON merchant_notifications(recipient_role,read_at,created_at DESC)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_merchants_staff ON merchants(assigned_staff_id,status)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_merchant_visits_merchant ON merchant_visits(merchant_id,created_at DESC)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_merchant_visits_staff ON merchant_visits(performed_by_staff_id,created_at DESC)"),
  db.prepare("CREATE INDEX IF NOT EXISTS idx_merchant_transfer_merchant ON merchant_transfer_log(merchant_id,created_at DESC)")
 ]);
 const employees=await db.prepare("SELECT id,name FROM employees").all(), ids=new Map((employees.results||[]).map(e=>[targetName(e.name),e.id]));
 for(const name of MERCHANT_NAMES)await db.prepare("INSERT INTO merchant_staff(display_name,normalized_name,employee_id) VALUES(?,?,?) ON CONFLICT(normalized_name) DO UPDATE SET employee_id=COALESCE(excluded.employee_id,merchant_staff.employee_id),active=1").bind(name,targetName(name),ids.get(targetName(name))||null).run();
 merchantTablesReady.add(db);
}
async function readMerchantStaff(request,secret,db){
 const token=cookieValue(request,MCOOKIE),[b,s]=token.split(".");if(!b||!s)return null;
 if(!constantEqual(s,await sign(b,secret)))return null;
 try{const raw=atob(b.replace(/-/g,"+").replace(/_/g,"/")),p=JSON.parse(new TextDecoder().decode(Uint8Array.from(raw,c=>c.charCodeAt(0))));
 if(!p.exp||p.exp<Date.now()/1000)return null;
 const staff=await db.prepare("SELECT id,display_name,employee_id,session_version FROM merchant_staff WHERE id=? AND active=1").bind(p.sid).first();return staff&&Number(staff.session_version)===Number(p.sv)?{id:staff.id,display_name:staff.display_name,employee_id:staff.employee_id}:null;}catch{return null;}
}
async function merchantAudit(db,actor,action,details){await db.prepare("INSERT INTO merchant_audit_log(actor,action,details) VALUES(?,?,?)").bind(actor,action,String(details??"").slice(0,2000)).run();}
async function merchantLoginCookie(id,sessionVersion,secret){const b=base64url(new TextEncoder().encode(JSON.stringify({sid:id,sv:sessionVersion,exp:Math.floor(Date.now()/1000)+SESSION_SECONDS})));return b+"."+await sign(b,secret);}

async function ensureEmployeeProfiles(db) {
  if (employeeProfilesReady) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS employee_profiles (employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE, photo_data TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  employeeProfilesReady = true;
}

async function ensureSeed(db) {
  const count = await db.prepare("SELECT COUNT(*) AS n FROM employees").first();
  if (count.n === 0) {
    for (let i = 0; i < DEFAULT_EMPLOYEES.length; i++) {
      await db.prepare("INSERT INTO employees(name, sort_order) VALUES(?,?)").bind(DEFAULT_EMPLOYEES[i], i).run();
    }
    return;
  }
  // Restore the two core staff entries if they were removed or accidentally disabled.
  // Existing turn counters, IDs, shifts, and request history are preserved on conflict.
  await db.batch([
    db.prepare("INSERT INTO employees(name,sort_order,active,frozen) VALUES('إبراهيم',1,1,0) ON CONFLICT(name) DO UPDATE SET active=1,frozen=0"),
    db.prepare("INSERT INTO employees(name,sort_order,active,frozen) VALUES('محمد',4,1,0) ON CONFLICT(name) DO UPDATE SET active=1,frozen=0")
  ]);
  // Tarek is a target-report-only person and must never enter employee login or turn rotation.
  const roster=await db.prepare("SELECT id,name FROM employees").all();
  const targetOnly=(roster.results||[]).filter(row=>targetName(row.name)==="طارق");
  if(targetOnly.length) await db.batch(targetOnly.map(row=>
    db.prepare("UPDATE employees SET active=0,frozen=1 WHERE id=?").bind(row.id)
  ));
}

async function ensureEmployeePresence(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS employee_presence (employee_id INTEGER PRIMARY KEY, last_seen INTEGER NOT NULL)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS employee_day_sessions (employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, day_key TEXT NOT NULL, login_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(employee_id,day_key))").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS employee_access_state (employee_id INTEGER PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE, day_key TEXT NOT NULL, status TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await db.prepare("INSERT OR IGNORE INTO employee_day_sessions(employee_id,day_key) SELECT employee_id,? FROM employee_presence WHERE last_seen>?").bind(cairoDay(),Date.now()-SESSION_SECONDS*1000).run();
}
async function setEmployeeAccessState(db, employeeId, status) {
  await ensureEmployeePresence(db);
  await db.prepare("INSERT INTO employee_access_state(employee_id,day_key,status,updated_at) VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(employee_id) DO UPDATE SET day_key=excluded.day_key,status=excluded.status,updated_at=CURRENT_TIMESTAMP").bind(employeeId,cairoDay(),status).run();
}
async function markEmployeeDaySession(db, employeeId) {
  await ensureEmployeePresence(db);
  const attendance=await db.prepare("INSERT INTO employee_day_sessions(employee_id,day_key) VALUES(?,?) ON CONFLICT(employee_id,day_key) DO NOTHING").bind(employeeId,cairoDay()).run();
  // A first login today joins the end of the live roster, preserving login order for turn distribution.
  if(Number(attendance.meta?.changes||0)===1) await db.prepare("UPDATE employees SET sort_order=(SELECT COALESCE(MAX(sort_order),-1)+1 FROM employees) WHERE id=?").bind(employeeId).run();
  await setEmployeeAccessState(db,employeeId,"active");
}

async function touchEmployeePresence(db, employeeId) {
  await ensureEmployeePresence(db);
  await db.prepare("INSERT INTO employee_presence(employee_id,last_seen) VALUES(?,?) ON CONFLICT(employee_id) DO UPDATE SET last_seen=excluded.last_seen").bind(employeeId,Date.now()).run();
}

async function state(db, session) {
  await ensureEmployeePresence(db);
  if (session?.role === "employee") await touchEmployeePresence(db, session.employeeId);
  await ensureEmployeeProfiles(db);
  // Rebuild the first eligible turn after a day reset or test-data cleanup.
  await ensureCurrentTurn(db);
  const employeeSql = session?.role === "admin"
    ? "SELECT e.id,e.name,e.sort_order,e.turns,e.active,e.frozen,(SELECT s.id FROM shifts s WHERE COALESCE(s.assigned_employee_id,s.employee_id)=e.id AND s.received_at IS NOT NULL AND s.resolved_at IS NULL ORDER BY s.received_at DESC,s.id DESC LIMIT 1) AS pending_client_shift_id FROM employees e ORDER BY e.sort_order,e.id"
    : session?.role === "employee"
      ? "SELECT id,name,sort_order,turns,active,frozen,NULL AS pending_client_shift_id FROM employees WHERE id=?"
      : "SELECT id,name,sort_order,active,frozen FROM employees WHERE active=1 AND frozen=0 ORDER BY sort_order,id";
  const employees = session?.role === "employee"
    ? await db.prepare(employeeSql).bind(session.employeeId).all()
    : await db.prepare(employeeSql).all();
  const current = await db.prepare(
    "SELECT s.id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id,e.name,s.started_at,s.assignment_status,s.assigned_at FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1"
  ).first();
  const pending = session?.role === "admin"
    ? await db.prepare("SELECT r.id,r.employee_id,e.name,r.created_at FROM turn_requests r JOIN employees e ON e.id=r.employee_id WHERE r.status='pending' ORDER BY r.id").all()
    : null;
  const myRequest = session?.role === "employee"
    ? await db.prepare("SELECT id,employee_id,status FROM turn_requests WHERE employee_id=? AND status IN ('pending','approved') ORDER BY id DESC LIMIT 1").bind(session.employeeId).first()
    : null;
  const myApproval = session?.role === "employee" ? await db.prepare("SELECT id,status,note,created_at FROM interview_requests WHERE employee_id=? ORDER BY id DESC LIMIT 1").bind(session.employeeId).first() : null;
  const myClient = session?.role === "employee" ? await db.prepare("SELECT id,started_at,received_at,request_id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL ORDER BY received_at DESC,id DESC LIMIT 1").bind(session.employeeId).first() : null;
  const myLastClientDecision = session?.role === "employee" ? await db.prepare("SELECT id,result,resolved_at FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NOT NULL AND day_key=(SELECT day_key FROM active_day WHERE id=1) ORDER BY resolved_at DESC,id DESC LIMIT 1").bind(session.employeeId).first() : null;
  const approvalPending = session?.role === "admin" ? await db.prepare("SELECT r.id,r.employee_id,e.name,r.shift_id,r.note,r.created_at FROM interview_requests r JOIN employees e ON e.id=r.employee_id WHERE r.status='pending' ORDER BY r.id").all() : null;
  const clientDecisionsPending = session?.role === "admin" ? await db.prepare("SELECT s.id AS shift_id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id,e.name,s.received_at,s.started_at FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) WHERE s.received_at IS NOT NULL AND s.resolved_at IS NULL ORDER BY s.received_at ASC,s.id ASC").all() : null;
  const notifications = session?.role === "admin"
    ? await db.prepare("SELECT id,message,created_at,read_at FROM notifications WHERE recipient_role='admin' ORDER BY id DESC LIMIT 20").all()
    : session?.role === "employee"
      ? await db.prepare("SELECT id,message,created_at,read_at FROM notifications WHERE recipient_role='employee' AND recipient_employee_id=? ORDER BY id DESC LIMIT 20").bind(session.employeeId).all()
      : null;
  // Daily attendance is independent from device connectivity; closing the app must not remove an employee.
  const dayKey=cairoDay();
  const onlineCountRow=await db.prepare("SELECT COUNT(DISTINCT d.employee_id) AS n FROM employee_day_sessions d JOIN employees e ON e.id=d.employee_id LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=d.day_key WHERE d.day_key=? AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active')").bind(dayKey).first();
  const presence = session?.role === "admin"
    ? await db.prepare("SELECT e.id,e.name,e.sort_order,e.turns,r.status AS request_status,p.last_seen FROM employee_day_sessions d JOIN employees e ON e.id=d.employee_id LEFT JOIN employee_presence p ON p.employee_id=e.id LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=d.day_key LEFT JOIN turn_requests r ON r.id=(SELECT MAX(q.id) FROM turn_requests q WHERE q.employee_id=e.id) WHERE d.day_key=? AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order,e.id").bind(dayKey).all()
    : null;
  const stats = session?.role === "admin" ? await db.prepare(
    "SELECT COALESCE(assigned_employee_id,employee_id) AS employee_id, SUM(CASE WHEN day_key=(SELECT day_key FROM active_day WHERE id=1) AND result='success' THEN 1 ELSE 0 END) AS day_wins, SUM(CASE WHEN day_key=(SELECT day_key FROM active_day WHERE id=1) AND result='failed' THEN 1 ELSE 0 END) AS day_losses, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) AND result='success' THEN 1 ELSE 0 END) AS month_wins, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) AND result='failed' THEN 1 ELSE 0 END) AS month_losses, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) THEN 1 ELSE 0 END) AS month_turns FROM shifts GROUP BY COALESCE(assigned_employee_id,employee_id)"
  ).all() : {results:[]};
  const visibleCurrent = session?.role === "employee" && Number(current?.employee_id) !== Number(session.employeeId) ? null : current || null;
  return { employees: employees.results, employeeProfile: session?.role === "employee" ? (employees.results.find(e=>e.id===session.employeeId)||null) : null, current: visibleCurrent, myClient: myClient || null, myLastClientDecision: myLastClientDecision || null, pending: pending?.results || [], approvalPending: approvalPending?.results || [], clientDecisionsPending: clientDecisionsPending?.results || [], notifications: notifications?.results || [], myRequest: myRequest || null, myApproval: myApproval || null, stats: stats.results, presence: presence?.results || [], onlineCount: session?.role === "admin" ? Number(onlineCountRow?.n || 0) : 0, session: session ? { role: session.role, employeeId: session.employeeId || null } : null };
}


const TARGETS_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRBMW7PuAbngO76gc_GX33CRdqzLtsE-xDd4ry162raT34RNWfm5BBFn7t6cGCmkg/pub?output=csv";
let targetsCache = { at: 0, value: null };
function parseCsvRows(text) {
  const rows=[]; let row=[], cell="", quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){ if(c==='"'&&text[i+1]==='"'){cell+='"';i++;} else if(c==='"') quoted=false; else cell+=c; }
    else if(c==='"') quoted=true;
    else if(c===","){row.push(cell);cell="";}
    else if(c==="\n"){row.push(cell.replace(/\r$/,""));rows.push(row);row=[];cell="";}
    else cell+=c;
  }
  if(cell.length||row.length){row.push(cell.replace(/\r$/,""));rows.push(row);}
  return rows;
}
function targetNumber(value) {
  const s=String(value??"").replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[٬،]/g,",").replace(/,/g,"").replace(/[^0-9.%-]/g,"");
  const n=Number(s.replace("%",""));
  return Number.isFinite(n)?n:0;
}
function targetName(value) {
  return String(value||"").normalize("NFKC")
    .replace(/[\u064B-\u065F\u0670\u0640]/g,"")
    .replace(/[أإآٱ]/g,"ا")
    .replace(/[ىي]/g,"ي")
    .replace(/\s+/g,"")
    .trim()
    .toLowerCase();
}
async function readTargets(env, force = false) {
  if(!force && targetsCache.value && Date.now()-targetsCache.at<60*60*1000) return targetsCache.value;
  let rows;
  if(env.TARGETS_API_URL && env.TARGETS_API_TOKEN) {
    const response=await fetch(env.TARGETS_API_URL,{
      method:"POST",
      headers:{"content-type":"application/json","accept":"application/json"},
      body:JSON.stringify({token:env.TARGETS_API_TOKEN})
    });
    if(!response.ok) throw new Error("تعذر الاتصال بربط Google Sheets الخاص");
    const payload=await response.json();
    if(!Array.isArray(payload.data) || !payload.data.length) throw new Error("ربط Google Sheets لم يرجع بيانات صحيحة");
    rows=payload.data;
  } else {
    // Temporary fallback only: remove the public CSV publishing after the private bridge is verified.
    const response=await fetch(TARGETS_CSV_URL,{headers:{accept:"text/csv"}});
    if(!response.ok) throw new Error("تعذر قراءة شيت التارجت من Google Sheets");
    const csv=await response.text();
    if(!csv || csv.length<30) throw new Error("ملف التارجت المنشور فارغ");
    rows=parseCsvRows(csv);
  }
  const meta=rows[3]||[];
  const employees=[];
  for(const r of rows.slice(6)){
    const name=targetName(r[0]);
    if(!name || /الإجمالي|الاجمالي|total/i.test(name)) continue;
    const pct=v=>targetNumber(v);
    employees.push({
      name,
      target:{consumer:targetNumber(r[1]),commercial:targetNumber(r[2]),total:targetNumber(r[3])},
      commitment:{consumer:targetNumber(r[4]),commercial:targetNumber(r[5]),total:targetNumber(r[6])},
      sales:{consumer:targetNumber(r[7]),commercial:targetNumber(r[8]),total:targetNumber(r[9])},
      gap:{consumer:targetNumber(r[10]),commercial:targetNumber(r[11]),total:targetNumber(r[12])},
      daily:{consumer:targetNumber(r[13]),commercial:targetNumber(r[14]),total:targetNumber(r[15])},
      pendingInvoices:{consumer:targetNumber(r[16]),commercial:targetNumber(r[17]),total:targetNumber(r[18])},
      targetPercent:pct(r[19]),commitmentPercent:pct(r[20])
    });
  }
  const value={periodDays:targetNumber(meta[1]),commitmentIncrease:targetNumber(meta[3]),currentDay:targetNumber(meta[5]),remainingDays:targetNumber(meta[7]),employees};
  if(!employees.length) throw new Error("لم أجد صفوف موظفين في الشيت المنشور؛ راجع ترتيب الأعمدة");
  targetsCache={at:Date.now(),value};
  return value;
}
async function authorizedTargets(db, session, env, force = false) {
  if(!session || !["admin","employee"].includes(session.role)) return json({error:"سجل الدخول أولًا"},401);
  try {
    const data=await readTargets(env, force);
    if(session.role==="admin") return json({...data,employees:data.employees});
    const employee=await db.prepare("SELECT name FROM employees WHERE id=?").bind(session.employeeId).first();
    if(!employee) return json({error:"الموظف غير موجود"},404);
    if(targetName(employee.name)==="طارق") return json({error:"بيانات طارق متاحة للأدمن فقط"},403);
    const own=data.employees.find(x=>targetName(x.name)===targetName(employee.name));
    if(!own) return json({error:"لا توجد بيانات تارجت مطابقة لاسمك في الشيت"},404);
    return json({...data,employees:[own]});
  } catch(error) {
    return json({error:error?.message||"تعذر تحميل بيانات التارجت"},502);
  }
}


async function ensurePushTables(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS push_subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL CHECK(role IN ('admin','employee')), employee_id INTEGER, endpoint TEXT NOT NULL UNIQUE, subscription_json TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_push_subscriptions_recipient ON push_subscriptions(role,employee_id)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS push_config (id INTEGER PRIMARY KEY CHECK(id=1), public_key TEXT NOT NULL, private_key_cipher TEXT NOT NULL, iv TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
}
function fromBase64url(value) {
  const raw=atob(String(value).replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-String(value).length%4)%4));
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
async function pushEncryptionKey(secret) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("naguib-selim-webpush:"+secret));
  return crypto.subtle.importKey("raw",digest,{name:"AES-GCM"},false,["encrypt","decrypt"]);
}
async function getPushConfig(db, secret) {
  await ensurePushTables(db);
  let row=await db.prepare("SELECT public_key,private_key_cipher,iv FROM push_config WHERE id=1").first();
  if(!row) {
    const pair=await generateVapidKeys();
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const key=await pushEncryptionKey(secret);
    const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(pair.privateKey));
    await db.prepare("INSERT OR IGNORE INTO push_config(id,public_key,private_key_cipher,iv) VALUES(1,?,?,?)").bind(pair.publicKey,base64url(cipher),base64url(iv)).run();
    row=await db.prepare("SELECT public_key,private_key_cipher,iv FROM push_config WHERE id=1").first();
  }
  const key=await pushEncryptionKey(secret);
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromBase64url(row.iv)},key,fromBase64url(row.private_key_cipher));
  return {publicKey:row.public_key,privateKey:new TextDecoder().decode(plain),subject:"https://naguib-selim-turn-dashboard.ahmed-mans-700005.workers.dev"};
}
async function pushToRecipient(db, env, role, employeeId, title, message, tag) {
  try {
    await ensurePushTables(db);
    const rows=role==="admin"
      ? await db.prepare("SELECT endpoint,subscription_json FROM push_subscriptions WHERE role='admin'").all()
      : await db.prepare("SELECT endpoint,subscription_json FROM push_subscriptions WHERE role='employee' AND employee_id=?").bind(employeeId).all();
    if(!rows.results?.length) return;
    const vapid=await getPushConfig(db,env.SESSION_SECRET);
    await Promise.all(rows.results.map(async row=>{
      try {
        const subscription=JSON.parse(row.subscription_json);
        const sent=await sendPushNotification(subscription,{title,body:message,icon:"/app-icon.svg",badge:"/app-icon.svg",tag:tag||"naguib-selim",data:{url:"/"}},vapid,{ttl:86400,urgency:"high"});
        if(sent===false) await db.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(row.endpoint).run();
      } catch(error) {
        if(error?.statusCode===404||error?.statusCode===410) await db.prepare("DELETE FROM push_subscriptions WHERE endpoint=?").bind(row.endpoint).run();
      }
    }));
  } catch(error) {
    // Push delivery must never undo a successfully recorded turn or notification.
  }
}

async function ensureCurrentTurn(db) {
  await ensureEmployeePresence(db);
  const eligible = "NOT EXISTS(SELECT 1 FROM employee_access_state x JOIN active_day a ON a.id=1 WHERE x.employee_id=e.id AND x.day_key=a.day_key AND x.status IN ('forced_out','pending'))";
  let current=await db.prepare("SELECT s.id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND NOT EXISTS(SELECT 1 FROM employee_access_state x JOIN active_day a ON a.id=1 WHERE x.employee_id=e.id AND x.day_key=a.day_key AND x.status IN ('forced_out','pending')) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
  if(current) return current;
  await db.prepare("INSERT INTO shifts(employee_id,started_at,day_key) SELECT e.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),a.day_key FROM employees e JOIN active_day a ON a.id=1 JOIN employee_day_sessions d ON d.employee_id=e.id AND d.day_key=a.day_key WHERE e.active=1 AND e.frozen=0 AND "+eligible+" AND EXISTS(SELECT 1 FROM turn_requests r WHERE r.employee_id=e.id AND r.status='approved') AND NOT EXISTS(SELECT 1 FROM shifts q WHERE COALESCE(q.assigned_employee_id,q.employee_id)=e.id AND q.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC LIMIT 1").run();
  return await db.prepare("SELECT s.id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND NOT EXISTS(SELECT 1 FROM employee_access_state x JOIN active_day a ON a.id=1 WHERE x.employee_id=e.id AND x.day_key=a.day_key AND x.status IN ('forced_out','pending')) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
}
async function pushNextQueuedEmployee(db,env) {
  const current=await ensureCurrentTurn(db);
  if(current) await pushToRecipient(db,env,"employee",current.employee_id,"دورك جه يا بطل","الدور بقى عليك الآن. افتح البورد واستلم العميل.","your-turn");
}
async function handleApi(request, env) {
  // Accept the previously created misspelled secret as a compatibility fallback.
  const adminPassword = env.ADMIN_PASSWORD || env.DMIN_PASSWORD;
  if (!env.DB || !adminPassword || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    return json({ error: "الإعدادات الأساسية غير مكتملة. راجع أسرار Worker وربط قاعدة D1." }, 503);
  }
  if (!sameOrigin(request)) return json({ error: "طلب غير مسموح" }, 403);
  await ensureSeed(env.DB);
  await ensureActiveDay(env.DB,env);
  const url = new URL(request.url);
  const path = url.pathname;
  let session = await readSession(request, env.SESSION_SECRET);
  if (session?.role === "admin") {
    const activeDay = await env.DB.prepare("SELECT day_key,started_at FROM active_day WHERE id=1").first();
    if (!activeDay || session.dayKey !== cairoDay() || session.dayStartedAt !== activeDay.started_at) session = null;
  } else if (session?.role === "employee" && session.dayKey !== cairoDay()) {
    // Employee sessions are valid for one Cairo business day only.
    session = null;
  } else if (session?.role === "employee") {
    await ensureEmployeePresence(env.DB);
    const access=await env.DB.prepare("SELECT e.active,e.frozen,x.status FROM employees e LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=? WHERE e.id=?").bind(cairoDay(),session.employeeId).first();
    if(!access || !access.active || access.frozen || (access.status && access.status!=="active")) session=null;
  }
  const adminOnly = () => session?.role === "admin";
  const employeeOnly = () => session?.role === "employee";

  if (request.method === "GET" && path === "/api/push/config") {
    if(!session) return json({error:"سجل الدخول أولًا"},401);
    const config=await getPushConfig(env.DB,env.SESSION_SECRET);
    return json({publicKey:config.publicKey});
  }
  if (request.method === "POST" && path === "/api/push/subscribe") {
    if(!session) return json({error:"سجل الدخول أولًا"},401);
    const input=await body(request), sub=input.subscription;
    if(!sub || !isPushServiceEndpoint(String(sub.endpoint||"")) || typeof sub.keys?.p256dh!=="string" || typeof sub.keys?.auth!=="string") return json({error:"بيانات اشتراك الإشعارات غير صحيحة"},400);
    await ensurePushTables(env.DB);
    await getPushConfig(env.DB,env.SESSION_SECRET);
    await env.DB.prepare("INSERT INTO push_subscriptions(role,employee_id,endpoint,subscription_json) VALUES(?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET role=excluded.role,employee_id=excluded.employee_id,subscription_json=excluded.subscription_json,updated_at=CURRENT_TIMESTAMP").bind(session.role,session.role==="employee"?session.employeeId:null,sub.endpoint,JSON.stringify(sub)).run();
    return json({ok:true});
  }
  if (request.method === "POST" && path === "/api/push/unsubscribe") {
    if(!session) return json({error:"سجل الدخول أولًا"},401);
    const input=await body(request);
    if(typeof input.endpoint!=="string") return json({error:"عنوان الاشتراك غير صحيح"},400);
    await ensurePushTables(env.DB);
    await env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint=? AND role=? AND (employee_id IS ? OR role='admin')").bind(input.endpoint,session.role,session.role==="employee"?session.employeeId:null).run();
    return json({ok:true});
  }

  if (request.method === "POST" && path === "/api/employee/restore") {
    // A public employee ID is not proof of identity. The persistent signed cookie
    // survives browser/app restarts; never mint a new session from an ID.
    return json({error:"انتهت جلسة الدخول. سجّل الدخول من جديد لحماية حسابك."},401);
  }

  const isMerchantPath=path.startsWith("/api/merchant-visits")||path.startsWith("/api/admin/merchant-visits");
  if(isMerchantPath)await ensureMerchantTables(env.DB);
  if(request.method==="GET"&&path==="/api/merchant-visits/staff-list"){
    const r=await env.DB.prepare("SELECT id,display_name FROM merchant_staff WHERE active=1 ORDER BY id").all();return json({staff:r.results||[]});
  }
  if(request.method==="POST"&&path==="/api/merchant-visits/login"){
    const x=await body(request),name=targetName(x.name),pin=String(x.pin||""),ip=request.headers.get("CF-Connecting-IP")||"unknown";
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip)),ipHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
    await env.DB.prepare("DELETE FROM merchant_login_attempts WHERE attempted_at<datetime('now','-1 day')").run();
    const attempts=await env.DB.prepare("SELECT COUNT(*) AS n FROM merchant_login_attempts WHERE ip_hash=? AND attempted_at>=datetime('now','-15 minutes')").bind(ipHash).first();
    if(Number(attempts?.n||0)>=5)return json({error:"محاولات دخول كثيرة؛ استنى 15 دقيقة وجرب تاني"},429);
    const staff=await env.DB.prepare("SELECT id,pin_salt,pin_hash,session_version FROM merchant_staff WHERE normalized_name=? AND active=1").bind(name).first();
    if(!staff?.pin_hash||!constantEqual(await passwordDigest(pin,staff.pin_salt),staff.pin_hash)){
      await env.DB.prepare("INSERT INTO merchant_login_attempts(ip_hash) VALUES(?)").bind(ipHash).run();
      return json({error:"الاسم أو رمز الدخول غير صحيح، أو لم يضبط الأدمن رمزك بعد"},401);
    }
    await env.DB.prepare("DELETE FROM merchant_login_attempts WHERE ip_hash=?").bind(ipHash).run();
    return json({ok:true},200,{"set-cookie":merchantSetCookie(await merchantLoginCookie(staff.id,staff.session_version,env.SESSION_SECRET))});
  }
  if(request.method==="POST"&&path==="/api/merchant-visits/logout")return json({ok:true},200,{"set-cookie":merchantClearCookie});
  const mstaff=isMerchantPath?await readMerchantStaff(request,env.SESSION_SECRET,env.DB):null,madmin=session?.role==="admin";
  if(request.method==="POST"&&path==="/api/admin/merchant-visits/staff-pin"){
    if(!madmin)return json({error:"يلزم دخول الأدمن"},401);
    const x=await body(request),id=Number(x.staffId),pin=String(x.pin||"");
    if(!Number.isSafeInteger(id)||!/^[0-9]{4,12}$/.test(pin))return json({error:"اختار الموظف واكتب رمزًا من 4 إلى 12 رقمًا"},400);
    const salt=base64url(crypto.getRandomValues(new Uint8Array(16))),hash=await passwordDigest(pin,salt);
    const r=await env.DB.prepare("UPDATE merchant_staff SET pin_salt=?,pin_hash=?,session_version=session_version+1 WHERE id=? AND active=1").bind(salt,hash,id).run();
    if(!r.meta.changes)return json({error:"الموظف غير موجود"},404);await merchantAudit(env.DB,"admin","merchant_staff_pin_updated",id);return json({ok:true});
  }
  if(request.method==="POST"&&path==="/api/admin/merchant-visits/notifications/read"){
    if(!madmin)return json({error:"الإجراء للأدمن فقط"},401);
    await env.DB.prepare("UPDATE merchant_notifications SET read_at=CURRENT_TIMESTAMP WHERE recipient_role='admin' AND read_at IS NULL").run();return json({ok:true});
  }
  if(request.method==="GET"&&path==="/api/merchant-visits/bootstrap"){
    if(!madmin&&!mstaff)return json({error:"سجل دخولك إلى وحدة زيارات التجار"},401);
    const staff=madmin?await env.DB.prepare("SELECT id,display_name,employee_id,CASE WHEN pin_hash IS NULL THEN 0 ELSE 1 END AS pin_ready FROM merchant_staff WHERE active=1 ORDER BY id").all():await env.DB.prepare("SELECT id,display_name,employee_id,CASE WHEN pin_hash IS NULL THEN 0 ELSE 1 END AS pin_ready FROM merchant_staff WHERE active=1 AND id=?").bind(mstaff.id).all();
    const merchantSelect="SELECT m.*,s.display_name AS staff_name,(SELECT COUNT(*) FROM merchant_visits v WHERE v.merchant_id=m.id) AS visit_count,(SELECT MAX(COALESCE(v.visited_at,v.scheduled_for,v.created_at)) FROM merchant_visits v WHERE v.merchant_id=m.id) AS last_visit,(SELECT v.status FROM merchant_visits v WHERE v.merchant_id=m.id ORDER BY COALESCE(v.visited_at,v.scheduled_for,v.created_at) DESC,v.id DESC LIMIT 1) AS last_status FROM merchants m JOIN merchant_staff s ON s.id=m.assigned_staff_id";
    const merchants=madmin?await env.DB.prepare(merchantSelect+" ORDER BY m.status,m.name").all():await env.DB.prepare(merchantSelect+" WHERE m.assigned_staff_id=? AND m.status='active' ORDER BY m.status,m.name").bind(mstaff.id).all();
    const visits=madmin?await env.DB.prepare("SELECT v.*,m.name AS merchant_name,s.display_name AS performed_by FROM merchant_visits v JOIN merchants m ON m.id=v.merchant_id JOIN merchant_staff s ON s.id=v.performed_by_staff_id ORDER BY v.id DESC LIMIT 500").all():await env.DB.prepare("SELECT v.*,m.name AS merchant_name,s.display_name AS performed_by FROM merchant_visits v JOIN merchants m ON m.id=v.merchant_id JOIN merchant_staff s ON s.id=v.performed_by_staff_id WHERE m.assigned_staff_id=? AND m.status='active' ORDER BY v.id DESC LIMIT 300").bind(mstaff.id).all();
    const totals=madmin
      ? await env.DB.prepare("SELECT COUNT(DISTINCT m.id) AS merchants,SUM(CASE WHEN v.status='completed' THEN 1 ELSE 0 END) AS completed,SUM(CASE WHEN v.status='not_done' THEN 1 ELSE 0 END) AS not_done,SUM(CASE WHEN v.status='scheduled' THEN 1 ELSE 0 END) AS scheduled,SUM(CASE WHEN v.status='cancelled' THEN 1 ELSE 0 END) AS cancelled FROM merchants m LEFT JOIN merchant_visits v ON v.merchant_id=m.id WHERE m.status='active'").first()
      : await env.DB.prepare("SELECT COUNT(DISTINCT m.id) AS merchants,SUM(CASE WHEN v.status='completed' THEN 1 ELSE 0 END) AS completed,SUM(CASE WHEN v.status='not_done' THEN 1 ELSE 0 END) AS not_done,SUM(CASE WHEN v.status='scheduled' THEN 1 ELSE 0 END) AS scheduled,SUM(CASE WHEN v.status='cancelled' THEN 1 ELSE 0 END) AS cancelled FROM merchants m LEFT JOIN merchant_visits v ON v.merchant_id=m.id AND v.performed_by_staff_id=? WHERE m.status='active' AND m.assigned_staff_id=?").bind(mstaff.id,mstaff.id).first();
    const moduleNotifications=madmin?await env.DB.prepare("SELECT id,message,read_at,created_at FROM merchant_notifications WHERE recipient_role='admin' ORDER BY id DESC LIMIT 50").all():{results:[]};
    const moduleAudit=madmin?await env.DB.prepare("SELECT actor,action,details,created_at FROM merchant_audit_log ORDER BY id DESC LIMIT 100").all():{results:[]};
    const transfers=madmin?await env.DB.prepare("SELECT t.*,m.name AS merchant_name,f.display_name AS from_name,to_s.display_name AS to_name FROM merchant_transfer_log t JOIN merchants m ON m.id=t.merchant_id LEFT JOIN merchant_staff f ON f.id=t.from_staff_id JOIN merchant_staff to_s ON to_s.id=t.to_staff_id ORDER BY t.id DESC LIMIT 200").all():{results:[]};
    return json({isAdmin:madmin,me:mstaff||null,staff:staff.results||[],merchants:merchants.results||[],visits:visits.results||[],transfers:transfers.results||[],notifications:moduleNotifications.results||[],audit:moduleAudit.results||[],totals:totals||{}});
  }
  if(request.method==="POST"&&path==="/api/merchant-visits/merchant"){
    if(!madmin&&!mstaff)return json({error:"سجل دخولك أولًا"},401);
    const x=await body(request),name=String(x.name||"").trim(),phone=String(x.phone||"").trim(),owner=madmin?Number(x.staffId):mstaff.id;
    if(name.length<2||name.length>160)return json({error:"اكتب اسم التاجر"},400);
    if(!await env.DB.prepare("SELECT id FROM merchant_staff WHERE id=? AND active=1").bind(owner).first())return json({error:"اختار الموظف المسؤول"},400);
    const digits=phone.replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[^0-9]/g,"");
    if(digits.length>=10){const all=await env.DB.prepare("SELECT id,name,phone FROM merchants WHERE status='active'").all();const duplicate=(all.results||[]).find(m=>String(m.phone||"").replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[^0-9]/g,"").slice(-10)===digits.slice(-10));if(duplicate)return json({error:"التاجر موجود بالفعل باسم "+duplicate.name+" (رقم "+duplicate.id+"). راجعه بدل ما نكرر بياناته."},409);}
    const r=await env.DB.prepare("INSERT INTO merchants(name,phone,area,address,notes,assigned_staff_id) VALUES(?,?,?,?,?,?)").bind(name,phone,String(x.area||"").slice(0,120),String(x.address||"").slice(0,300),String(x.notes||"").slice(0,1000),owner).run();if(mstaff){await env.DB.prepare("INSERT INTO merchant_notifications(recipient_role,message) VALUES(?,?)").bind("admin","تمت إضافة تاجر جديد بواسطة "+mstaff.display_name+": "+name).run();await merchantAudit(env.DB,"merchant_staff:"+mstaff.id,"merchant_created",r.meta.last_row_id+":"+name);}else await merchantAudit(env.DB,"admin","merchant_created",r.meta.last_row_id+":"+name);return json({ok:true,id:r.meta.last_row_id});
  }

  if(request.method==="POST"&&path==="/api/admin/merchant-visits/import"){
    if(!madmin)return json({error:"الاستيراد للأدمن فقط"},401);
    const x=await body(request),rows=Array.isArray(x.rows)?x.rows.slice(0,1500):[];
    if(!rows.length)return json({error:"لا توجد صفوف للاستيراد"},400);
    const staffRows=await env.DB.prepare("SELECT id,display_name,normalized_name FROM merchant_staff WHERE active=1").all();
    const staffByName=new Map((staffRows.results||[]).map(s=>[s.normalized_name,s.id]));
    const existing=await env.DB.prepare("SELECT id,phone FROM merchants WHERE status='active'").all();
    const phones=new Set((existing.results||[]).map(m=>String(m.phone||"").replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[^0-9]/g,"").slice(-10)).filter(x=>x.length>=10));
    let imported=0,skipped=0;const errors=[];
    for(let i=0;i<rows.length;i++){
      const row=rows[i],name=String(row.name||"").trim(),phone=String(row.phone||"").trim(),digits=phone.replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[^0-9]/g,"").slice(-10);
      const staffId=Number(row.staffId)||staffByName.get(targetName(row.staff||""))||Number(x.defaultStaffId);
      if(name.length<2||!staffByName.has(targetName((staffRows.results||[]).find(s=>s.id===staffId)?.display_name||""))){skipped++;errors.push({row:i+1,error:"اسم التاجر أو الموظف المسؤول غير صحيح"});continue;}
      if(digits.length>=10&&phones.has(digits)){skipped++;errors.push({row:i+1,error:"رقم الهاتف مكرر"});continue;}
      await env.DB.prepare("INSERT INTO merchants(name,phone,area,address,notes,assigned_staff_id) VALUES(?,?,?,?,?,?)").bind(name,phone,String(row.area||"").slice(0,120),String(row.address||"").slice(0,300),String(row.notes||"").slice(0,1000),staffId).run();
      if(digits.length>=10)phones.add(digits);imported++;
    }
    await merchantAudit(env.DB,"admin","merchant_import",imported+" imported, "+skipped+" skipped");
    return json({ok:true,imported,skipped,errors});
  }
  if(request.method==="POST"&&path==="/api/admin/merchant-visits/archive"){
    if(!madmin)return json({error:"الأرشفة للأدمن فقط"},401);
    const x=await body(request),id=Number(x.merchantId),r=await env.DB.prepare("UPDATE merchants SET status='archived',updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='active'").bind(id).run();
    if(!r.meta.changes)return json({error:"التاجر غير موجود"},404);await merchantAudit(env.DB,"admin","merchant_archived",id);return json({ok:true});
  }
  if(request.method==="POST"&&path==="/api/admin/merchant-visits/transfer-bulk"){
    if(!madmin)return json({error:"النقل الجماعي للأدمن فقط"},401);
    const x=await body(request),ids=Array.isArray(x.merchantIds)?[...new Set(x.merchantIds.map(Number).filter(Number.isSafeInteger))].slice(0,500):[],to=Number(x.staffId);
    if(!ids.length||!await env.DB.prepare("SELECT id FROM merchant_staff WHERE id=? AND active=1").bind(to).first())return json({error:"اختار تجارًا وموظفًا صحيحين"},400);
    const rows=await env.DB.prepare("SELECT id,assigned_staff_id FROM merchants WHERE status='active'").all(),byId=new Map((rows.results||[]).map(m=>[Number(m.id),m.assigned_staff_id]));
    const batch=[];
    for(const id of ids){if(!byId.has(id))continue;const from=byId.get(id);if(Number(from)===to)continue;batch.push(env.DB.prepare("INSERT INTO merchant_transfer_log(merchant_id,from_staff_id,to_staff_id,actor) VALUES(?,?,?,'admin')").bind(id,from,to),env.DB.prepare("UPDATE merchants SET assigned_staff_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(to,id));}
    for(let i=0;i<batch.length;i+=80)await env.DB.batch(batch.slice(i,i+80));await merchantAudit(env.DB,"admin","merchant_bulk_transfer",ids.length+" selected -> "+to);return json({ok:true,transferred:batch.length/2});
  }
  if(request.method==="POST"&&path==="/api/admin/merchant-visits/import-visits"){
    if(!madmin)return json({error:"استيراد سجل الزيارات للأدمن فقط"},401);
    const x=await body(request),rows=Array.isArray(x.rows)?x.rows.slice(0,2000):[];
    if(!rows.length)return json({error:"لا توجد زيارات للاستيراد"},400);
    const staffRows=await env.DB.prepare("SELECT id,display_name,normalized_name FROM merchant_staff WHERE active=1").all();
    const staffByName=new Map((staffRows.results||[]).map(v=>[v.normalized_name,v.id]));
    const merchantRows=await env.DB.prepare("SELECT id,name FROM merchants").all();
    const byId=new Map((merchantRows.results||[]).map(v=>[Number(v.id),v.id]));
    const byName=new Map();for(const m of merchantRows.results||[]){const k=targetName(m.name);if(!byName.has(k))byName.set(k,[]);byName.get(k).push(m.id)}
    let imported=0,skipped=0;const errors=[];
    for(let i=0;i<rows.length;i++){
      const row=rows[i],mid=Number(row.merchantId||row.merchant_id)||0,name=targetName(row.merchantName||row.merchant_name||row.merchant||"");
      const merchantId=byId.get(mid)||(byName.get(name)?.length===1?byName.get(name)[0]:0);
      const staffId=Number(row.staffId||row.staff_id)||staffByName.get(targetName(row.staff||row.performed_by||""))||Number(x.defaultStaffId);
      const rawStatus=String(row.status||"").trim().toLowerCase();
      const status=({"تمت":"completed","لم تتم":"not_done","مجدولة":"scheduled","ملغاة":"cancelled","completed":"completed","not_done":"not_done","scheduled":"scheduled","cancelled":"cancelled"})[rawStatus];
      const when=String(row.visitedAt||row.visited_at||row.date||"").trim(),scheduled=String(row.scheduledFor||row.scheduled_for||"").trim();
      const resultText=String(row.result||"").trim(),amountRaw=row.amount===""||row.amount==null?null:Number(row.amount);
      if(!merchantId||!staffByName.has(targetName((staffRows.results||[]).find(v=>v.id===staffId)?.display_name||""))||!status||((status==="completed"||status==="not_done")&&!when)||(status==="scheduled"&&!scheduled)||(status==="not_done"&&!resultText)||(amountRaw!==null&&(!Number.isFinite(amountRaw)||amountRaw<0))){
        skipped++;errors.push({row:i+1,error:"التاجر أو الموظف أو الحالة أو التاريخ أو القيمة غير صحيح"});continue;
      }
      const duplicate=await env.DB.prepare("SELECT id FROM merchant_visits WHERE merchant_id=? AND performed_by_staff_id=? AND status=? AND COALESCE(visited_at,scheduled_for,'')=? LIMIT 1").bind(merchantId,staffId,status,status==="scheduled"?scheduled:when).first();
      if(duplicate){skipped++;errors.push({row:i+1,error:"الزيارة مسجلة بالفعل"});continue;}
      await env.DB.prepare("INSERT INTO merchant_visits(merchant_id,performed_by_staff_id,status,scheduled_for,visited_at,result,notes,amount,follow_up_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(merchantId,staffId,status,status==="scheduled"?scheduled:null,status==="scheduled"?null:when,resultText.slice(0,300),String(row.notes||"").slice(0,2000),amountRaw,String(row.followUpAt||row.follow_up_at||"").trim()||null).run();imported++;
    }
    await merchantAudit(env.DB,"admin","merchant_visits_import",imported+" imported, "+skipped+" skipped");
    return json({ok:true,imported,skipped,errors});
  }
  if(request.method==="GET"&&path==="/api/merchant-visits/export"){
    if(!madmin)return json({error:"التصدير للأدمن فقط"},403);
    const kind=url.searchParams.get("kind")||"visits";
    if(kind!=="visits")return json({error:"نوع التصدير غير صحيح"},400);
    const rows=madmin
      ? await env.DB.prepare("SELECT v.*,m.name AS merchant_name,s.display_name AS performed_by FROM merchant_visits v JOIN merchants m ON m.id=v.merchant_id JOIN merchant_staff s ON s.id=v.performed_by_staff_id ORDER BY v.id DESC LIMIT 10000").all()
      : await env.DB.prepare("SELECT v.*,m.name AS merchant_name,s.display_name AS performed_by FROM merchant_visits v JOIN merchants m ON m.id=v.merchant_id JOIN merchant_staff s ON s.id=v.performed_by_staff_id WHERE m.assigned_staff_id=? AND m.status='active' ORDER BY v.id DESC LIMIT 10000").bind(mstaff.id).all();
    return json({visits:rows.results||[],limit:10000});
  }
  if(request.method==="GET"&&path==="/api/merchant-visits/report"){
    if(!madmin)return json({error:"التقارير للأدمن فقط"},403);
    const from=url.searchParams.get("from")||"0000-01-01",to=url.searchParams.get("to")||"9999-12-31",staffId=Number(url.searchParams.get("staffId"))||0;
    let sql="SELECT s.id AS staff_id,s.display_name,COUNT(v.id) AS total,SUM(CASE WHEN v.status='completed' THEN 1 ELSE 0 END) AS completed,SUM(CASE WHEN v.status='not_done' THEN 1 ELSE 0 END) AS not_done,SUM(CASE WHEN v.status='scheduled' THEN 1 ELSE 0 END) AS scheduled,SUM(CASE WHEN v.status='cancelled' THEN 1 ELSE 0 END) AS cancelled FROM merchant_staff s LEFT JOIN merchant_visits v ON v.performed_by_staff_id=s.id AND substr(COALESCE(v.visited_at,v.scheduled_for,v.created_at),1,10) BETWEEN ? AND ? LEFT JOIN merchants m ON m.id=v.merchant_id";
    const binds=[from,to];let filter=" WHERE s.active=1";
    if(mstaff){sql+=" AND m.assigned_staff_id=? AND m.status='active'";binds.push(mstaff.id);filter+=" AND s.id=?";binds.push(mstaff.id)}
    else if(staffId){filter+=" AND s.id=?";binds.push(staffId)}
    sql+=filter+" GROUP BY s.id,s.display_name ORDER BY s.display_name";
    const rows=await env.DB.prepare(sql).bind(...binds).all();return json({from,to,rows:rows.results||[]});
  }

  if(request.method==="POST"&&path==="/api/merchant-visits/visit"){
    if(!madmin&&!mstaff)return json({error:"سجل دخولك أولًا"},401);
    const x=await body(request),mid=Number(x.merchantId),status=String(x.status||"");
    if(!["completed","not_done","scheduled","cancelled"].includes(status))return json({error:"حالة الزيارة غير صحيحة"},400);
    const m=await env.DB.prepare("SELECT id,assigned_staff_id FROM merchants WHERE id=? AND status='active'").bind(mid).first();
    if(!m)return json({error:"التاجر غير موجود"},404);if(mstaff&&Number(m.assigned_staff_id)!==Number(mstaff.id))return json({error:"التاجر مش ضمن قائمتك"},403);
    if(status==="not_done"&&!String(x.result||"").trim())return json({error:"اكتب سبب عدم تنفيذ الزيارة"},400);
    const by=mstaff?.id||Number(x.performedBy||m.assigned_staff_id);
    const performer=await env.DB.prepare("SELECT id FROM merchant_staff WHERE id=? AND active=1").bind(by).first();if(!performer)return json({error:"الموظف المنفّذ غير موجود أو غير نشط"},400);
    const amount=x.amount===""||x.amount==null?null:Number(x.amount);if(amount!==null&&(!Number.isFinite(amount)||amount<0))return json({error:"قيمة العملية غير صحيحة"},400);const r=await env.DB.prepare("INSERT INTO merchant_visits(merchant_id,performed_by_staff_id,status,scheduled_for,visited_at,result,notes,amount,follow_up_at) VALUES(?,?,?,?,?,?,?,?,?)").bind(mid,by,status,status==="scheduled"?x.scheduledFor||null:null,status==="completed"||status==="not_done"?x.visitedAt||new Date().toISOString():null,String(x.result||"").slice(0,300),String(x.notes||"").slice(0,2000),amount,x.followUpAt||null).run();await merchantAudit(env.DB,mstaff?"merchant_staff:"+mstaff.id:"admin","merchant_visit_recorded",r.meta.last_row_id+":"+status);return json({ok:true,id:r.meta.last_row_id});
  }
  if(request.method==="POST"&&path==="/api/admin/merchant-visits/transfer"){
    if(!madmin)return json({error:"النقل للأدمن فقط"},401);
    const x=await body(request),mid=Number(x.merchantId),to=Number(x.staffId),m=await env.DB.prepare("SELECT assigned_staff_id FROM merchants WHERE id=? AND status='active'").bind(mid).first(),s=await env.DB.prepare("SELECT id FROM merchant_staff WHERE id=? AND active=1").bind(to).first();
    if(!m||!s)return json({error:"اختار تاجرًا وموظفًا صحيحين"},400);if(Number(m.assigned_staff_id)===to)return json({error:"التاجر بالفعل مع الموظف المختار"},409);
    await env.DB.batch([env.DB.prepare("INSERT INTO merchant_transfer_log(merchant_id,from_staff_id,to_staff_id,actor) VALUES(?,?,?,'admin')").bind(mid,m.assigned_staff_id,to),env.DB.prepare("UPDATE merchants SET assigned_staff_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(to,mid)]);await merchantAudit(env.DB,"admin","merchant_transfer",mid+":"+m.assigned_staff_id+"->"+to);return json({ok:true});
  }

  if (request.method === "GET" && path === "/api/state") return json(await state(env.DB, session));
  if (request.method === "GET" && path === "/api/targets") return await authorizedTargets(env.DB, session, env, url.searchParams.get("refresh")==="1");
  if (request.method === "GET" && path === "/api/employee/profile-photo") {
    if (!employeeOnly()) return json({error:"سجل دخول الموظف أولًا"},401);
    await ensureEmployeeProfiles(env.DB);
    const row=await env.DB.prepare("SELECT photo_data FROM employee_profiles WHERE employee_id=?").bind(session.employeeId).first();
    return json({photoData:row?.photo_data||null});
  }
  if (request.method === "POST" && path === "/api/employee/profile-photo") {
    if (!employeeOnly()) return json({error:"سجل دخول الموظف أولًا"},401);
    await ensureEmployeeProfiles(env.DB);
    const input=await body(request);
    const photo=String(input.photoData||"");
    if (photo && (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(photo) || photo.length>180000)) return json({error:"الصورة غير صالحة أو حجمها كبير. اختار صورة أصغر."},400);
    if (photo) await env.DB.prepare("INSERT INTO employee_profiles(employee_id,photo_data,updated_at) VALUES(?,?,CURRENT_TIMESTAMP) ON CONFLICT(employee_id) DO UPDATE SET photo_data=excluded.photo_data,updated_at=CURRENT_TIMESTAMP").bind(session.employeeId,photo).run();
    else await env.DB.prepare("DELETE FROM employee_profiles WHERE employee_id=?").bind(session.employeeId).run();
    await audit(env.DB,"employee:"+session.employeeId,photo?"update_profile_photo":"remove_profile_photo");
    return json({ok:true});
  }


  if (request.method === "GET" && path === "/api/employee/archive") {
    if (!adminOnly()) return json({error:"الأرشيف متاح للأدمن فقط"},403);
    const period=url.searchParams.get("period")==="month"?"month":"day";
    const value=url.searchParams.get("date")||cairoDay();
    const valid=period==="month"?/^\d{4}-\d{2}$/.test(value):/^\d{4}-\d{2}-\d{2}$/.test(value);
    if(!valid)return json({error:"تاريخ الأرشيف غير صحيح"},400);
    const sql=period==="month"
      ?"SELECT id,started_at,resolved_at,result,notes FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND substr(day_key,1,7)=? ORDER BY id DESC"
      :"SELECT id,started_at,resolved_at,result,notes FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND day_key=? ORDER BY id DESC";
    const rows=await env.DB.prepare(sql).bind(session.employeeId,value).all();
    return json({period,date:value,rows:rows.results});
  }

  if (request.method === "GET" && path === "/api/admin/audit") {
    if(!adminOnly())return json({error:"يلزم دخول الأدمن"},401);
    const rows=await env.DB.prepare("SELECT id,actor,action,details,created_at FROM audit_log ORDER BY id DESC LIMIT 250").all();
    return json({rows:rows.results});
  }

  if (request.method === "GET" && path === "/api/admin/archive") {
    if (!adminOnly()) return json({ error: "يلزم دخول الأدمن" }, 401);
    const period = url.searchParams.get("period") === "month" ? "month" : "day";
    const value = url.searchParams.get("date") || "";
    const valid = period === "month" ? /^\d{4}-\d{2}$/.test(value) : /^\d{4}-\d{2}-\d{2}$/.test(value);
    if (!valid) return json({ error: "تاريخ الأرشيف غير صحيح" }, 400);
    const result = await env.DB.prepare(
      period === "month"
        ? "SELECT e.id AS employee_id,e.name,COUNT(s.id) AS turns,SUM(CASE WHEN s.result='success' THEN 1 ELSE 0 END) AS wins,SUM(CASE WHEN s.result='failed' THEN 1 ELSE 0 END) AS losses FROM employees e LEFT JOIN shifts s ON COALESCE(s.assigned_employee_id,s.employee_id)=e.id AND substr(s.day_key,1,7)=? GROUP BY e.id,e.name ORDER BY e.sort_order,e.id"
        : "SELECT e.id AS employee_id,e.name,COUNT(s.id) AS turns,SUM(CASE WHEN s.result='success' THEN 1 ELSE 0 END) AS wins,SUM(CASE WHEN s.result='failed' THEN 1 ELSE 0 END) AS losses FROM employees e LEFT JOIN shifts s ON COALESCE(s.assigned_employee_id,s.employee_id)=e.id AND s.day_key=? GROUP BY e.id,e.name ORDER BY e.sort_order,e.id"
    ).bind(value).all();
    const details=await env.DB.prepare(period==="month"?"SELECT s.id,e.name,s.started_at,s.resolved_at,s.result,s.notes FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) WHERE substr(s.day_key,1,7)=? ORDER BY s.started_at DESC LIMIT 500":"SELECT s.id,e.name,s.started_at,s.resolved_at,s.result,s.notes FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) WHERE s.day_key=? ORDER BY s.started_at DESC LIMIT 500").bind(value).all();
    return json({period,date:value,rows:result.results,details:details.results});
  }



  if (request.method === "POST" && path === "/api/admin/change-password") {
    const session = await readSession(request, env.SESSION_SECRET);
    if (!session || session.role !== "admin") return json({error:"سجل دخول الأدمن أولًا."},401);
    const activeDay = await env.DB.prepare("SELECT day_key,started_at FROM active_day WHERE id=1").first();
    if (!activeDay || session.dayKey !== cairoDay() || session.dayStartedAt !== activeDay.started_at) return json({error:"انتهت الجلسة. سجل الدخول من جديد."},401);
    await ensureAdminRecoveryTables(env.DB);
    const input=await body(request);
    const current=String(input.currentPassword||"");
    const next=String(input.newPassword||"");
    if(next.length<10 || next.length>200) return json({error:"كلمة المرور الجديدة لازم تكون 10 أحرف على الأقل."},400);
    if(next!==String(input.confirmPassword||"")) return json({error:"تأكيد كلمة المرور غير مطابق."},400);
    const saved=await env.DB.prepare("SELECT salt,password_hash FROM admin_credentials WHERE id=1").first();
    const valid=saved ? constantEqual(await passwordDigest(current,saved.salt),saved.password_hash) : current===adminPassword;
    if(!valid) return json({error:"كلمة المرور الحالية غير صحيحة."},401);
    const salt=base64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash=await passwordDigest(next,salt);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO admin_credentials(id,salt,password_hash,updated_at) VALUES(1,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET salt=excluded.salt,password_hash=excluded.password_hash,updated_at=CURRENT_TIMESTAMP").bind(salt,hash),
      env.DB.prepare("UPDATE active_day SET started_at=CURRENT_TIMESTAMP,started_by='admin_password_change' WHERE id=1")
    ]);
    return json({ok:true,message:"تم تغيير كلمة المرور. سجل الدخول مرة أخرى بالباسورد الجديد."},200,{"set-cookie":clearCookie});
  }

  if (request.method === "POST" && path === "/api/admin/recovery-key/create") {
    const currentSession=await readSession(request,env.SESSION_SECRET);
    if(!currentSession || currentSession.role!=="admin") return json({error:"سجل دخول الأدمن أولًا."},401);
    const activeDay=await env.DB.prepare("SELECT day_key,started_at FROM active_day WHERE id=1").first();
    if(!activeDay || currentSession.dayKey!==cairoDay() || currentSession.dayStartedAt!==activeDay.started_at) return json({error:"انتهت الجلسة. سجل الدخول من جديد."},401);
    await ensureAdminRecoveryTables(env.DB);
    const input=await body(request);
    const current=String(input.currentPassword||"");
    const saved=await env.DB.prepare("SELECT salt,password_hash FROM admin_credentials WHERE id=1").first();
    const valid=saved ? constantEqual(await passwordDigest(current,saved.salt),saved.password_hash) : current===adminPassword;
    if(!valid) return json({error:"كلمة المرور الحالية غير صحيحة."},401);
    const recoveryKey=base64url(crypto.getRandomValues(new Uint8Array(32)));
    const codeHash=await sign(recoveryKey,env.SESSION_SECRET);
    await env.DB.prepare("INSERT INTO admin_recovery_key(id,code_hash,attempts,used_at,created_at) VALUES(1,?,0,NULL,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET code_hash=excluded.code_hash,attempts=0,used_at=NULL,created_at=CURRENT_TIMESTAMP").bind(codeHash).run();
    await audit(env.DB,"admin","recovery_key_created","تم إنشاء/تجديد رمز الاستعادة الاحتياطي");
    return json({ok:true,recoveryKey,message:"احفظ الرمز في مكان آمن؛ لن يظهر مرة أخرى."});
  }

  if (request.method === "POST" && path === "/api/admin/recovery-key/verify") {
    await ensureAdminRecoveryTables(env.DB);
    const input=await body(request);
    const code=String(input.code||"").trim();
    const password=String(input.newPassword||"");
    if(code.length<30 || code.length>100) return json({error:"رمز الاستعادة غير صحيح."},400);
    if(password.length<10 || password.length>200) return json({error:"كلمة المرور الجديدة لازم تكون 10 أحرف على الأقل."},400);
    const row=await env.DB.prepare("SELECT code_hash,attempts,used_at FROM admin_recovery_key WHERE id=1").first();
    if(!row || row.used_at || row.attempts>=5) return json({error:"رمز الاستعادة غير صالح أو تم استخدامه. اطلب من الأدمن إنشاء رمز جديد أثناء تسجيل الدخول."},400);
    const supplied=await sign(code,env.SESSION_SECRET);
    if(!constantEqual(supplied,row.code_hash)){
      await env.DB.prepare("UPDATE admin_recovery_key SET attempts=attempts+1 WHERE id=1 AND used_at IS NULL AND attempts<5").run();
      return json({error:"رمز الاستعادة غير صحيح."},400);
    }
    const consumed=await env.DB.prepare("UPDATE admin_recovery_key SET used_at=CURRENT_TIMESTAMP WHERE id=1 AND used_at IS NULL AND attempts<5").run();
    if(!consumed.meta.changes) return json({error:"رمز الاستعادة تم استخدامه بالفعل."},409);
    const salt=base64url(crypto.getRandomValues(new Uint8Array(16)));
    const hash=await passwordDigest(password,salt);
    await env.DB.batch([
      env.DB.prepare("INSERT INTO admin_credentials(id,salt,password_hash,updated_at) VALUES(1,?,?,CURRENT_TIMESTAMP) ON CONFLICT(id) DO UPDATE SET salt=excluded.salt,password_hash=excluded.password_hash,updated_at=CURRENT_TIMESTAMP").bind(salt,hash),
      env.DB.prepare("UPDATE active_day SET started_at=CURRENT_TIMESTAMP,started_by='admin_recovery_key' WHERE id=1"),
      env.DB.prepare("DELETE FROM login_attempts")
    ]);
    await audit(env.DB,"admin","password_recovered","تم تغيير كلمة المرور باستخدام رمز الاستعادة الاحتياطي");
    return json({ok:true,message:"تم تغيير كلمة المرور. سجل الدخول بالباسورد الجديد."});
  }

  if (request.method === "POST" && path === "/api/admin/login") {
    const input = await body(request);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const ipHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
    await ensureAdminRecoveryTables(env.DB);
    const attempts = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip_hash=? AND attempted_at >= datetime('now','-15 minutes')").bind(ipHash).first();
    if (attempts.n >= 5) return json({ error: "محاولات كتير؛ استنى 15 دقيقة وجرب تاني" }, 429);
    const savedCredential=await env.DB.prepare("SELECT salt,password_hash FROM admin_credentials WHERE id=1").first();
    const passwordOk=typeof input.password==="string" && input.password.length<=200 && (savedCredential ? constantEqual(await passwordDigest(input.password,savedCredential.salt),savedCredential.password_hash) : input.password===adminPassword);
    if (!passwordOk) {
      await env.DB.prepare("INSERT INTO login_attempts(ip_hash) VALUES(?)").bind(ipHash).run();
      return json({ error: "كلمة المرور غير صحيحة" }, 401);
    }
    await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at < datetime('now','-1 day')").run();
    await env.DB.prepare("DELETE FROM login_attempts WHERE ip_hash=?").bind(ipHash).run();
    const activeDay = await env.DB.prepare("SELECT day_key,started_at FROM active_day WHERE id=1").first();
    const token = await makeSession({ role: "admin", dayKey: cairoDay(), dayStartedAt: activeDay.started_at }, env.SESSION_SECRET);
    return json({ ok: true }, 200, { "set-cookie": setCookie(token) });
  }

  if (request.method === "POST" && path === "/api/employee/request") {
    if (!withinWorkHours()) return json({error:"مواعيد العمل من 9 صباحًا حتى 12 منتصف الليل"},403);
    const input = await body(request);
    const employeeId = Number(input.employeeId);
    if (!Number.isSafeInteger(employeeId)) return json({ error: "اختار اسمك من القائمة" }, 400);
    const employee = await env.DB.prepare("SELECT id,active,frozen FROM employees WHERE id=?").bind(employeeId).first();
    if (!employee || !employee.active || employee.frozen) return json({ error: "الموظف غير متاح حاليًا" }, 403);
    await ensureEmployeePresence(env.DB);
    const access=await env.DB.prepare("SELECT status FROM employee_access_state WHERE employee_id=? AND day_key=?").bind(employeeId,cairoDay()).first();
    if(access && access.status==="forced_out"){
      const pending=await env.DB.prepare("SELECT id FROM turn_requests WHERE employee_id=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(employeeId).first();
      if(!pending){
        await env.DB.prepare("INSERT INTO turn_requests(employee_id) VALUES(?)").bind(employeeId).run();
        await pushToRecipient(env.DB,env,"admin",null,"طلب إعادة دخول","موظف أنهى الأدمن دوامه ويطلب العودة للعمل؛ يلزم اعتماد جديد.","employee-request");
      }
      await setEmployeeAccessState(env.DB,employeeId,"pending");
      return json({ok:true,requiresApproval:true});
    }
    if(access && access.status==="pending"){
      return json({ok:true,requiresApproval:true});
    }
    const pendingClient=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL LIMIT 1").bind(employeeId).first();
    if (pendingClient) return json({error:"لازم تسجل نتيجة العميل الحالي قبل طلب دور جديد"},409);
    const existing = await env.DB.prepare("SELECT r.id,r.status FROM turn_requests r WHERE r.employee_id=? AND (r.status='pending' OR (r.status='approved' AND EXISTS(SELECT 1 FROM shifts s WHERE s.request_id=r.id AND s.resolved_at IS NULL))) ORDER BY r.id DESC LIMIT 1").bind(employeeId).first();
    if (existing) { const token=await makeSession({role:"employee",employeeId,dayKey:cairoDay()},env.SESSION_SECRET); await markEmployeeDaySession(env.DB,employeeId); await touchEmployeePresence(env.DB,employeeId); return json({ok:true,pending:existing.status==="pending",alreadyQueued:existing.status==="approved"},200,{"set-cookie":setCookie(token)}); }
    const result = await env.DB.prepare("INSERT INTO turn_requests(employee_id) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM turn_requests r WHERE r.employee_id=? AND (r.status='pending' OR (r.status='approved' AND EXISTS(SELECT 1 FROM shifts s WHERE s.request_id=r.id AND s.resolved_at IS NULL))))").bind(employeeId,employeeId).run();
    const token = await makeSession({ role: "employee", employeeId, dayKey: cairoDay() }, env.SESSION_SECRET);
    await markEmployeeDaySession(env.DB,employeeId);
    await touchEmployeePresence(env.DB,employeeId);
    if (!result.meta.changes) {
      const duplicate = await env.DB.prepare("SELECT id,status FROM turn_requests WHERE employee_id=? AND (status='pending' OR (status='approved' AND EXISTS(SELECT 1 FROM shifts s WHERE s.request_id=turn_requests.id AND s.resolved_at IS NULL))) ORDER BY id DESC LIMIT 1").bind(employeeId).first();
      return json({ok:true,pending:duplicate?.status==="pending",alreadyQueued:duplicate?.status==="approved"},200,{"set-cookie":setCookie(token)});
    }
    await pushToRecipient(env.DB,env,"admin",null,"طلب دخول جديد","موظف طلب تسجيل الدخول إلى بورد توزيع الأدوار","employee-request");
    return json({ ok: true, requestId: result.meta.last_row_id }, 200, { "set-cookie": setCookie(token) });
  }

  if (request.method === "POST" && path === "/api/logout") {
    // Logging out clears only the browser session; attendance and queued turns remain intact.
    return json({ok:true,message:"تم تسجيل الخروج مع الاحتفاظ بالحضور والدور."},200,{"set-cookie":clearCookie});
  }

  if (request.method === "POST" && path.startsWith("/api/admin/")) {
    if (!adminOnly()) return json({ error: "يلزم دخول الأدمن" }, 401);
    const input = await body(request);
    if (path === "/api/admin/force-logout") {
      await ensureEmployeePresence(env.DB);
      const employeeId=Number(input.employeeId);
      let targets=[];
      if(input.all===true){
        const rows=await env.DB.prepare("SELECT DISTINCT e.id,e.name FROM employees e JOIN employee_day_sessions d ON d.employee_id=e.id AND d.day_key=? LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=d.day_key WHERE e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order,e.id").bind(cairoDay()).all();
        targets=rows.results||[];
      }else{
        if(!Number.isSafeInteger(employeeId)||employeeId<=0)return json({error:"اختار موظفًا صحيحًا"},400);
        const row=await env.DB.prepare("SELECT id,name FROM employees WHERE id=? AND active=1 AND frozen=0").bind(employeeId).first();
        if(!row)return json({error:"الموظف غير موجود أو غير نشط"},404);
        targets=[row];
      }
      if(!targets.length)return json({ok:true,affected:0,message:"لا يوجد موظفون مسجلون حاليًا"});
      const operations=[];
      for(const employee of targets){
        operations.push(
          env.DB.prepare("INSERT INTO employee_access_state(employee_id,day_key,status,updated_at) VALUES(?,?,'forced_out',CURRENT_TIMESTAMP) ON CONFLICT(employee_id) DO UPDATE SET day_key=excluded.day_key,status='forced_out',updated_at=CURRENT_TIMESTAMP").bind(employee.id,cairoDay()),
          env.DB.prepare("DELETE FROM employee_presence WHERE employee_id=?").bind(employee.id),
          env.DB.prepare("UPDATE shifts SET result='skipped',resolved_at=CURRENT_TIMESTAMP WHERE COALESCE(assigned_employee_id,employee_id)=? AND resolved_at IS NULL AND received_at IS NULL").bind(employee.id),
          env.DB.prepare("UPDATE turn_requests SET status='cancelled',reviewed_at=CURRENT_TIMESTAMP WHERE employee_id=? AND status IN ('pending','approved')").bind(employee.id)
        );
      }
      await env.DB.batch(operations);
      for(const employee of targets) await audit(env.DB,"admin","force_logout",employee.id+":"+employee.name);
      await pushNextQueuedEmployee(env.DB,env);
      return json({ok:true,affected:targets.length,message:"تم إنهاء الدوام وإزالة الموظفين من الأونلاين والطابور. يلزم طلب دخول وموافقة جديدة."});
    }
    if (path === "/api/admin/approve") {
      const id = Number(input.requestId);
      const req = await env.DB.prepare("SELECT r.id,r.employee_id,e.active,e.frozen FROM turn_requests r JOIN employees e ON e.id=r.employee_id WHERE r.id=? AND r.status='pending'").bind(id).first();
      if (!req || !req.active || req.frozen) return json({ error: "الطلب لم يعد متاحًا" }, 409);
      const access=await env.DB.prepare("SELECT status FROM employee_access_state WHERE employee_id=? AND day_key=?").bind(req.employee_id,cairoDay()).first();
      const approved=await env.DB.prepare("UPDATE turn_requests SET status='approved',reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(id).run();
      if(!approved.meta.changes)return json({error:"الطلب اتراجع بالفعل؛ حدّث الصفحة"},409);
      if(access?.status==="pending"){
        const max=await env.DB.prepare("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM employees").first();
        await env.DB.prepare("UPDATE employees SET sort_order=? WHERE id=?").bind(max.n,req.employee_id).run();
        await markEmployeeDaySession(env.DB,req.employee_id);
        await touchEmployeePresence(env.DB,req.employee_id);
        await ensureCurrentTurn(env.DB);
        await audit(env.DB,"admin","reapprove_after_forced_logout",id+":"+req.employee_id);
        await pushToRecipient(env.DB,env,"employee",req.employee_id,"تمت الموافقة على عودتك","رجعت أونلاين واتضاف اسمك لآخر ترتيب الدور. بالتوفيق يا بطل!","turn-reapproved");
        return json({ok:true,rejoinedQueue:true});
      }
      await env.DB.prepare("INSERT INTO shifts(employee_id,request_id,started_at,day_key) VALUES(?,?,(SELECT created_at FROM turn_requests WHERE id=?),(SELECT day_key FROM active_day WHERE id=1))").bind(req.employee_id,id,id).run();
      await markEmployeeDaySession(env.DB,req.employee_id);
      await touchEmployeePresence(env.DB,req.employee_id);
      await audit(env.DB, "admin", "approve", id);
      await pushToRecipient(env.DB,env,"employee",req.employee_id,"تم قبول طلب دخولك","الأدمن وافق على طلبك. دورك اتضاف للطابور.","turn-approved");
      return json({ ok: true });
    }
    if (path === "/api/admin/reject") {
      const id=Number(input.requestId);
      const requestRow=await env.DB.prepare("SELECT employee_id FROM turn_requests WHERE id=? AND status='pending'").bind(id).first();
      await env.DB.prepare("UPDATE turn_requests SET status='rejected',reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(id).run();
      if(requestRow){
        const access=await env.DB.prepare("SELECT status FROM employee_access_state WHERE employee_id=? AND day_key=?").bind(requestRow.employee_id,cairoDay()).first();
        if(access?.status==="pending") await setEmployeeAccessState(env.DB,requestRow.employee_id,"forced_out");
      }
      return json({ ok: true });
    }
    if (path === "/api/admin/notify-current") {
      const current=await env.DB.prepare("SELECT COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if(!current)return json({error:"مفيش موظف صاحب دور حالي"},409);
      const message=String(input.message||"الأدمن بينبهك إن دورك الحالي عليك").trim().slice(0,300);
      await env.DB.prepare("INSERT INTO notifications(recipient_role,recipient_employee_id,message) VALUES('employee',?,?)").bind(current.employee_id,message).run();
      await audit(env.DB,"admin","notify_employee",current.employee_id+":"+message);
      await pushToRecipient(env.DB,env,"employee",current.employee_id,"تنبيه من الأدمن",message,"admin-alert");
      return json({ok:true});
    }
    if (path === "/api/admin/assign") {
      const employeeId=Number(input.employeeId);
      if(!Number.isSafeInteger(employeeId))return json({error:"اختار موظفًا صحيحًا"},400);
      const employee=await env.DB.prepare("SELECT id,active,frozen FROM employees WHERE id=?").bind(employeeId).first();
      const pendingClient=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL LIMIT 1").bind(employeeId).first();
      const attendance=await env.DB.prepare("SELECT employee_id FROM employee_day_sessions WHERE employee_id=? AND day_key=(SELECT day_key FROM active_day WHERE id=1)").bind(employeeId).first();
      const access=await env.DB.prepare("SELECT status FROM employee_access_state WHERE employee_id=? AND day_key=(SELECT day_key FROM active_day WHERE id=1)").bind(employeeId).first();
      let current=await env.DB.prepare("SELECT s.id,s.employee_id,s.request_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if (!employee || !employee.active || employee.frozen) return json({error:"الموظف غير متاح للتخصيص"},409);
      if (!attendance || (access && access.status !== "active")) return json({error:"الموظف لازم يسجل دخوله وينتظر اعتماد الأدمن قبل تخصيص دور له"},409);
      if (pendingClient) return json({error:"الموظف عنده عميل سابق لازم يسجل نتيجته الأول"},409);
      if (!current) {
        await env.DB.prepare("INSERT INTO shifts(employee_id,started_at,day_key) VALUES(?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),(SELECT day_key FROM active_day WHERE id=1))").bind(employeeId).run();
        current=await env.DB.prepare("SELECT s.id,s.employee_id,s.request_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      }
      const otherQueued=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND resolved_at IS NULL AND received_at IS NULL AND id<>? LIMIT 1").bind(employeeId,current.id).first();
      if (otherQueued) return json({error:"الموظف عنده دور منتظر بالفعل؛ اختار موظفًا آخر أو انتظر دوره"},409);
      const assigned=await env.DB.prepare("UPDATE shifts SET employee_id=?,request_id=CASE WHEN employee_id<>? THEN NULL ELSE request_id END,assigned_employee_id=NULL,assignment_status='none',assigned_at=CURRENT_TIMESTAMP,accepted_at=CURRENT_TIMESTAMP WHERE id=? AND resolved_at IS NULL AND received_at IS NULL").bind(employeeId,employeeId,current.id).run();
      if(!assigned.meta.changes)return json({error:"الدور اتغير أثناء التخصيص؛ حدّث الصفحة وحاول تاني"},409);
      if(current.employee_id!==employeeId && current.request_id) await env.DB.prepare("UPDATE turn_requests SET status='cancelled',reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='approved'").bind(current.request_id).run();
      await env.DB.prepare("INSERT INTO notifications(recipient_role,recipient_employee_id,message) VALUES('employee',?,?)").bind(employeeId,"تم تخصيص الدور الحالي لك. افتح البورد لاستلام العميل").run();
      await audit(env.DB,"admin","assign_turn",employeeId+":"+current.id);
      await pushToRecipient(env.DB,env,"employee",employeeId,"دورك جه يا بطل","تم تخصيص الدور الحالي لك. افتح البورد لاستلام العميل.","assigned-turn");
      return json({ok:true,employeeId,shiftId:current.id});
    }
    if (path === "/api/admin/cancel-assignment") {
      const current=await env.DB.prepare("SELECT s.id,s.assignment_status FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if (!current || current.assignment_status!=="pending") return json({error:"الدور الحالي مش عليه تخصيص معلق"},409);
      await env.DB.prepare("UPDATE shifts SET assigned_employee_id=NULL,assignment_status='none',assigned_at=NULL,accepted_at=NULL WHERE id=?").bind(current.id).run();
      await audit(env.DB,"admin","cancel_assignment",current.id);
      return json({ok:true});
    }
    if (path === "/api/admin/advance") {
      const current=await env.DB.prepare("SELECT s.id,s.request_id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if (!current) return json({error:"مفيش دور مفتوح"},409);
      const advanced=await env.DB.prepare("UPDATE shifts SET result='skipped',resolved_at=CURRENT_TIMESTAMP WHERE id=? AND received_at IS NULL AND resolved_at IS NULL").bind(current.id).run();
      if(!advanced.meta.changes)return json({error:"الدور اتغير بالفعل؛ حدّث الصفحة"},409);
      if(current.request_id) await env.DB.prepare("INSERT INTO shifts(employee_id,request_id,started_at,day_key) SELECT ?,?,CURRENT_TIMESTAMP,day_key FROM active_day WHERE id=1 AND EXISTS(SELECT 1 FROM turn_requests WHERE id=? AND employee_id=? AND status='approved') AND NOT EXISTS(SELECT 1 FROM shifts p WHERE p.employee_id=? AND p.received_at IS NOT NULL AND p.resolved_at IS NULL)").bind(current.employee_id,current.request_id,current.request_id,current.employee_id,current.employee_id).run();
      const max=await env.DB.prepare("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM employees").first();
      await env.DB.prepare("UPDATE employees SET sort_order=? WHERE id=?").bind(max.n,current.employee_id).run();
      await audit(env.DB,"admin","advance_turn",current.id);
       await pushNextQueuedEmployee(env.DB,env);
      return json({ok:true});
    }
    if (path === "/api/admin/review-approval") {
      const id=Number(input.requestId);
      if (!["approved","rejected"].includes(input.decision)) return json({error:"قرار غير صحيح"},400);
      const result=await env.DB.prepare("UPDATE interview_requests SET status=?,reviewed_at=CURRENT_TIMESTAMP,reviewed_by='admin' WHERE id=? AND status='pending'").bind(input.decision,id).run();
      if (!result.meta.changes) return json({error:"الطلب اتراجع قبل كده أو غير موجود"},409);
      await audit(env.DB,"admin","interview_"+input.decision,id);
      return json({ok:true});
    }
    if (path === "/api/admin/reset-day") {
      const day=cairoDay();
      await env.DB.batch([
        env.DB.prepare("UPDATE shifts SET result='skipped',resolved_at=CURRENT_TIMESTAMP WHERE resolved_at IS NULL AND received_at IS NULL"),
        env.DB.prepare("UPDATE turn_requests SET status='cancelled',reviewed_at=CURRENT_TIMESTAMP WHERE status IN ('pending','approved')"),
        env.DB.prepare("UPDATE active_day SET day_key=?,started_at=CURRENT_TIMESTAMP,started_by='admin' WHERE id=1").bind(day)
      ]);
      await ensureCurrentTurn(env.DB);
      await audit(env.DB,"admin","day_started",day);
      return json({ok:true,day});
    }
    if (path === "/api/admin/resolve-client") {
      const shiftId=Number(input.shiftId);
      const result=input.result;
      if (!Number.isSafeInteger(shiftId) || !["success","failed"].includes(result)) return json({error:"بيانات القرار غير صحيحة"},400);
      const client=await env.DB.prepare("SELECT id,COALESCE(assigned_employee_id,employee_id) AS employee_id,request_id FROM shifts WHERE id=? AND received_at IS NOT NULL AND resolved_at IS NULL").bind(shiftId).first();
      if (!client) return json({error:"العميل اتسجلت نتيجته بالفعل أو غير موجود"},409);
      const updated=await env.DB.prepare("UPDATE shifts SET result=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND received_at IS NOT NULL AND resolved_at IS NULL").bind(result,shiftId).run();
      if (!updated.meta.changes) return json({error:"العميل اتسجلت نتيجته بالفعل"},409);
      await env.DB.prepare("UPDATE employees SET turns=turns+1,sort_order=(SELECT COALESCE(MAX(sort_order),0)+1 FROM employees) WHERE id=?").bind(client.employee_id).run();
      if(client.request_id) await env.DB.prepare("INSERT INTO shifts(employee_id,request_id,started_at,day_key) SELECT ?,?,CURRENT_TIMESTAMP,day_key FROM active_day WHERE id=1 AND EXISTS(SELECT 1 FROM turn_requests WHERE id=? AND employee_id=? AND status='approved') AND NOT EXISTS(SELECT 1 FROM shifts p WHERE p.employee_id=? AND p.received_at IS NOT NULL AND p.resolved_at IS NULL)").bind(client.employee_id,client.request_id,client.request_id,client.employee_id,client.employee_id).run();
      await audit(env.DB,"admin","resolve_client",result+":"+shiftId+":"+client.employee_id);
       await pushNextQueuedEmployee(env.DB,env);
             return json({ok:true});
    }
    if (path === "/api/admin/resolve") {
      const result = input.result;
      if (!["success", "failed", "skipped", "counted"].includes(result)) return json({ error: "نتيجة غير صحيحة" }, 400);
      const current = await env.DB.prepare("SELECT s.id,s.request_id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if (!current) return json({ error: "مفيش دور مفتوح" }, 409);
      const finalized=await env.DB.prepare("UPDATE shifts SET result=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND received_at IS NULL AND resolved_at IS NULL").bind(result === "counted" ? "success" : result,current.id).run();
      if(!finalized.meta.changes)return json({error:"الدور اتسجلت نتيجته بالفعل؛ حدّث الصفحة"},409);
      if (result !== "skipped") {
        await env.DB.prepare("UPDATE employees SET turns=turns+1 WHERE id=?").bind(current.employee_id).run();
      }
      if(current.request_id) await env.DB.prepare("INSERT INTO shifts(employee_id,request_id,started_at,day_key) SELECT ?,?,CURRENT_TIMESTAMP,day_key FROM active_day WHERE id=1 AND EXISTS(SELECT 1 FROM turn_requests WHERE id=? AND employee_id=? AND status='approved') AND NOT EXISTS(SELECT 1 FROM shifts p WHERE p.employee_id=? AND p.received_at IS NOT NULL AND p.resolved_at IS NULL)").bind(current.employee_id,current.request_id,current.request_id,current.employee_id,current.employee_id).run();
      const max = await env.DB.prepare("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM employees").first();
      await env.DB.prepare("UPDATE employees SET sort_order=? WHERE id=?").bind(max.n, current.employee_id).run();
      await audit(env.DB, "admin", "resolve", result + ":" + current.id);
       await pushNextQueuedEmployee(env.DB,env);
      return json({ ok: true });
    }
    if (path === "/api/admin/employee") {
      const id = Number(input.id);
      if(input.action!=="add" && Number.isSafeInteger(id) && id>0) {
        const existing=await env.DB.prepare("SELECT name FROM employees WHERE id=?").bind(id).first();
        if(existing && targetName(existing.name)==="طارق") return json({error:"طارق مخصص للتارجت فقط ولا يمكن إضافته لترتيب الأدوار"},403);
      }
      if (input.action === "add") {
        const name = String(input.name || "").trim().slice(0, 60);
        if (!name) return json({ error: "اكتب اسم الموظف" }, 400);
        if(targetName(name)==="طارق") return json({error:"طارق موجود في التارجت فقط ولا يُضاف كموظف أدوار"},403);
        const max = await env.DB.prepare("SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM employees").first();
        try { await env.DB.prepare("INSERT INTO employees(name,sort_order) VALUES(?,?)").bind(name, max.n).run(); }
        catch { return json({ error: "الاسم موجود بالفعل أو غير صالح" }, 409); }
      } else if (input.action === "toggle") {
        if(!Number.isSafeInteger(id)||id<1)return json({error:"رقم الموظف غير صحيح"},400);
        const changed=await env.DB.prepare("UPDATE employees SET active=CASE WHEN COALESCE(active,1)=1 THEN 0 ELSE 1 END WHERE id=?").bind(id).run();
        if(!changed.meta.changes)return json({error:"الموظف غير موجود؛ حدّث الصفحة"},404);
      } else if (input.action === "freeze") {
        if(!Number.isSafeInteger(id)||id<1)return json({error:"رقم الموظف غير صحيح"},400);
        const changed=await env.DB.prepare("UPDATE employees SET frozen=CASE WHEN COALESCE(frozen,0)=1 THEN 0 ELSE 1 END WHERE id=?").bind(id).run();
        if(!changed.meta.changes)return json({error:"الموظف غير موجود؛ حدّث الصفحة"},404);
      } else if (input.action === "turns") {
        const turns = Math.max(0, Math.min(100000, Number(input.turns)));
        if (!Number.isInteger(turns)) return json({ error: "العداد لازم يكون رقم صحيح" }, 400);
        await env.DB.prepare("UPDATE employees SET turns=? WHERE id=?").bind(turns, id).run();
      } else if (input.action === "rename") {
        const name = String(input.name || "").trim().slice(0, 60);
        if (!name) return json({ error: "اكتب الاسم الجديد" }, 400);
        if(targetName(name)==="طارق") return json({error:"طارق مخصص للتارجت فقط ولا يمكن إضافته لترتيب الأدوار"},403);
        try { await env.DB.prepare("UPDATE employees SET name=? WHERE id=?").bind(name, id).run(); }
        catch { return json({ error: "الاسم مستخدم بالفعل" }, 409); }
      } else if (input.action === "delete") {
        const used = await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? LIMIT 1").bind(id).first();
        if (used) return json({ error: "الموظف له سجل سابق؛ عطّله بدل الحذف للحفاظ على الأرشيف" }, 409);
        await env.DB.prepare("DELETE FROM employees WHERE id=?").bind(id).run();
      } else return json({ error: "إجراء غير معروف" }, 400);
      await audit(env.DB, "admin", "employee_" + input.action, id);
      if(input.action==="toggle"||input.action==="freeze"){const status=await env.DB.prepare("SELECT id,name,active,frozen FROM employees WHERE id=?").bind(id).first();return json({ok:true,employee:status,message:status.frozen?"تم تجميد الموظف":!status.active?"تم تعطيل الموظف":"تم تفعيل الموظف وفك القيود عنه"});}
      return json({ ok: true });
    }
    if (path === "/api/admin/clear-test-data") {
      if(input.confirm!=="START-FRESH") return json({error:"تأكيد المسح غير صحيح"},400);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM shifts"),
        env.DB.prepare("DELETE FROM turn_requests"),
        env.DB.prepare("DELETE FROM interview_requests"),
        env.DB.prepare("DELETE FROM notifications"),
        env.DB.prepare("DELETE FROM login_attempts"),
        env.DB.prepare("UPDATE employees SET turns=0"),
        env.DB.prepare("UPDATE active_day SET day_key=?,started_at=CURRENT_TIMESTAMP,started_by='admin' WHERE id=1").bind(cairoDay()),
        env.DB.prepare("DELETE FROM audit_log")
      ]);
      // Keep today's attendance sessions, and immediately seed the first eligible turn.
      await ensureCurrentTurn(env.DB);
      return json({ok:true,message:"تم مسح أرشيف التجارب وتصفير العدادات"});
    }
    if (path === "/api/admin/reset-turns") {
      if (input.employeeId) {
        await env.DB.prepare("UPDATE employees SET turns=0 WHERE id=?").bind(Number(input.employeeId)).run();
        await audit(env.DB, "admin", "reset_employee_turns", input.employeeId);
      } else {
        await env.DB.prepare("UPDATE employees SET turns=0").run();
        await audit(env.DB, "admin", "reset_turns");
      }
      return json({ ok: true });
    }
    if (path === "/api/admin/reorder") {
      if (!Array.isArray(input.ids) || input.ids.length > 200 || input.ids.some(id => !Number.isSafeInteger(Number(id)))) return json({ error: "ترتيب غير صالح" }, 400);
      const existing = await env.DB.prepare("SELECT id FROM employees ORDER BY sort_order,id").all();
      const allIds = existing.results.map(x => Number(x.id));
      const today = cairoDay();
      const logged = await env.DB.prepare("SELECT d.employee_id AS id FROM employee_day_sessions d JOIN employees e ON e.id=d.employee_id LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=d.day_key WHERE d.day_key=? AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order,e.id").bind(today).all();
      const loggedIds = (logged.results||[]).map(x=>Number(x.id));
      const supplied = input.ids.map(Number);
      const expectedLogged = [...loggedIds].sort((a,b)=>a-b);
      const suppliedSorted = [...supplied].sort((a,b)=>a-b);
      if (expectedLogged.length !== suppliedSorted.length || expectedLogged.some((id,i)=>id!==suppliedSorted[i])) return json({ error: "قائمة الموظفين المسجلين اتغيرت؛ حدّث الصفحة وجرب تاني" }, 409);
      let cursor=0;
      const reordered = allIds.map(id=>loggedIds.includes(id)?supplied[cursor++]:id);
      for(let i=0;i<reordered.length;i++) await env.DB.prepare("UPDATE employees SET sort_order=? WHERE id=?").bind(i,reordered[i]).run();
      await audit(env.DB, "admin", "reorder_from_live_board", supplied.join(","));
      return json({ ok: true });
    }
  }

  if (request.method === "POST" && path === "/api/employee/notify-admin") {
    if(!employeeOnly())return json({error:"يلزم تسجيل دخول الموظف"},401);
    const input=await body(request);
    const message=String(input.message||"الموظف يطلب تنبيه الأدمن").trim().slice(0,300);
    await env.DB.prepare("INSERT INTO notifications(recipient_role,recipient_employee_id,message) VALUES('admin',NULL,?)").bind(message).run();
    await audit(env.DB,"employee:"+session.employeeId,"notify_admin",message);
    await pushToRecipient(env.DB,env,"admin",null,"تنبيه من موظف",message,"employee-alert");
    return json({ok:true});
  }
  if (request.method === "POST" && path === "/api/notifications/read") {
    if(!session)return json({error:"يلزم تسجيل الدخول"},401);
    if(session.role==="admin") await env.DB.prepare("UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE recipient_role='admin' AND read_at IS NULL").run();
    else await env.DB.prepare("UPDATE notifications SET read_at=CURRENT_TIMESTAMP WHERE recipient_role='employee' AND recipient_employee_id=? AND read_at IS NULL").bind(session.employeeId).run();
    return json({ok:true});
  }

  if (request.method === "POST" && path === "/api/employee/accept-turn") {
    if (!employeeOnly()) return json({error:"يلزم تسجيل دخول الموظف"},401);
    const current=await env.DB.prepare("SELECT s.id,s.employee_id,s.request_id,s.assigned_employee_id,s.assignment_status FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
    if (!current || current.assignment_status!=="pending" || current.assigned_employee_id!==session.employeeId) return json({error:"مفيش دور مخصص ليك حاليًا"},403);
    const reassigned=current.employee_id!==current.assigned_employee_id;
    const accepted=await env.DB.prepare("UPDATE shifts SET employee_id=assigned_employee_id,request_id=CASE WHEN employee_id<>assigned_employee_id THEN NULL ELSE request_id END,assigned_employee_id=NULL,assignment_status='none',accepted_at=CURRENT_TIMESTAMP WHERE id=? AND assignment_status='pending' AND assigned_employee_id=? AND resolved_at IS NULL AND received_at IS NULL").bind(current.id,session.employeeId).run();
    if(!accepted.meta.changes)return json({error:"التخصيص اتغير أو اتأكد بالفعل؛ حدّث الصفحة"},409);
    if(reassigned && current.request_id) {
      await env.DB.prepare("UPDATE turn_requests SET status='cancelled',reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='approved'").bind(current.request_id).run();
    }
    await audit(env.DB,"employee:"+session.employeeId,"accept_assigned_turn",current.id+(reassigned?":reassigned":""));
    return json({ok:true});
  }
  if (request.method === "POST" && path === "/api/employee/request-approval") {
    if (!employeeOnly()) return json({error:"يلزم تسجيل دخول الموظف"},401);
    const input=await body(request);
    const current=await env.DB.prepare("SELECT id,employee_id FROM shifts WHERE resolved_at IS NULL AND received_at IS NOT NULL AND employee_id=? ORDER BY received_at DESC,id DESC LIMIT 1").bind(session.employeeId).first();
    const pending=await env.DB.prepare("SELECT id FROM interview_requests WHERE employee_id=? AND status='pending'").bind(session.employeeId).first();
    if (pending) return json({ok:true,requestId:pending.id});
    const result=await env.DB.prepare("INSERT INTO interview_requests(employee_id,shift_id,note) VALUES(?,?,?)").bind(session.employeeId,current?.employee_id===session.employeeId?current.id:null,String(input.note||"").slice(0,300)).run();
    await audit(env.DB,"employee:"+session.employeeId,"request_interview_approval",result.meta.last_row_id);
    return json({ok:true,requestId:result.meta.last_row_id});
  }

  if (request.method === "POST" && path === "/api/employee/receive-turn") {
    if (!employeeOnly()) return json({error:"يلزم تسجيل دخول الموظف"},401);
    const eligibility=await env.DB.prepare("SELECT active,frozen FROM employees WHERE id=?").bind(session.employeeId).first();
    if (!eligibility || !eligibility.active || eligibility.frozen) return json({error:"حسابك متوقف أو مجمد حاليًا؛ راجع الأدمن"},403);
    const current=await env.DB.prepare("SELECT s.id,s.employee_id,s.assigned_employee_id,s.assignment_status FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
    if (!current || (current.assigned_employee_id && current.assignment_status==="pending") || (current.assigned_employee_id||current.employee_id)!==session.employeeId) return json({error:"مش دورك الحالي أو لم تؤكد التخصيص بعد"},403);
    const updated=await env.DB.prepare("UPDATE shifts SET received_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND received_at IS NULL AND resolved_at IS NULL").bind(current.id).run();
    if (!updated.meta.changes) return json({error:"تم استلام العميل بالفعل"},409);
    await audit(env.DB,"employee:"+session.employeeId,"receive_client",current.id);
    const employee=await env.DB.prepare("SELECT name FROM employees WHERE id=?").bind(session.employeeId).first();
    await pushToRecipient(env.DB,env,"employee",session.employeeId,"👻😎 عمّك الشبح بيقولك","العميل وصل يا "+(employee?.name||"يا بطل")+"! افتح البورد وشوف المفاجأة 😂","client-"+current.id);
    await pushNextQueuedEmployee(env.DB,env);
    return json({ok:true});
  }

  if (request.method === "POST" && path === "/api/employee/finish") {
    if (!employeeOnly()) return json({ error: "يلزم طلب دور أولًا" }, 401);
    const input = await body(request);
    if (!["success", "failed"].includes(input.result)) return json({ error: "اختار نتيجة الصفقة" }, 400);
    const current = await env.DB.prepare("SELECT id,request_id,COALESCE(assigned_employee_id,employee_id) AS employee_id,received_at FROM shifts WHERE resolved_at IS NULL AND received_at IS NOT NULL AND COALESCE(assigned_employee_id,employee_id)=? ORDER BY received_at DESC,id DESC LIMIT 1").bind(session.employeeId).first();
    if (!current) return json({ error: "مفيش عميل مستلم محتاج قرار منك" }, 403);
    const age = Date.now() - new Date(current.received_at).getTime();
    if (age < 15 * 60 * 1000) return json({ error: "لسه بدري؛ اختيار نتيجة العميل هيظهر بعد 15 دقيقة من الاستلام" }, 409);
    const finalized=await env.DB.prepare("UPDATE shifts SET result=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND received_at IS NOT NULL AND resolved_at IS NULL").bind(input.result,current.id).run();
    if(!finalized.meta.changes)return json({error:"تم تسجيل نتيجة العميل بالفعل؛ حدّث الصفحة"},409);
    await env.DB.prepare("UPDATE employees SET turns=turns+1,sort_order=(SELECT COALESCE(MAX(sort_order),0)+1 FROM employees) WHERE id=?").bind(current.employee_id).run();
    if(current.request_id) await env.DB.prepare("INSERT INTO shifts(employee_id,request_id,started_at,day_key) SELECT ?,?,CURRENT_TIMESTAMP,day_key FROM active_day WHERE id=1 AND EXISTS(SELECT 1 FROM turn_requests WHERE id=? AND employee_id=? AND status='approved') AND NOT EXISTS(SELECT 1 FROM shifts p WHERE p.employee_id=? AND p.received_at IS NOT NULL AND p.resolved_at IS NULL)").bind(current.employee_id,current.request_id,current.request_id,current.employee_id,current.employee_id).run();
    await audit(env.DB,"employee:"+session.employeeId,"finish_turn",input.result+":"+current.id);
     await pushNextQueuedEmployee(env.DB,env);
         return json({ ok: true });
  }

  return json({ error: "المسار غير موجود" }, 404);
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Strict-Transport-Security": "max-age=31536000"
};

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async scheduled(controller, env, ctx) {
    // Run every minute; ensureActiveDay compares the Cairo date and rolls over once.
    await ensureSeed(env.DB);
    await ensureActiveDay(env.DB,env);
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try { return withSecurityHeaders(await handleApi(request, env)); }
      catch { return withSecurityHeaders(json({ error: "حدث خطأ داخلي أثناء تنفيذ الطلب." }, 500)); }
    }
    if (env.ASSETS) return withSecurityHeaders(await env.ASSETS.fetch(request));
    return withSecurityHeaders(new Response("Naguib Selim Turn Dashboard", { status: 200 }));
  }
};
