import { handleChatApi } from "./chat.js";
import { generateVapidKeys } from "@mmmike/web-push/vapid";
import { sendPushNotification, isPushServiceEndpoint } from "@mmmike/web-push/send";
const DEFAULT_EMPLOYEES = ["عبدالرحمن", "أحمد", "عبدالله", "محمد"];
const TAREK_PIN_SALT = "59c632166f9a990524eaca86a1c21866";
const TAREK_PIN_HASH = "e50f6f6e8e4fb7694a15b282e78e2530f923134069dc689aac661fbf19a73661";
async function tarekPinDigest(pin) {
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(pin+":"+TAREK_PIN_SALT));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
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


async function ensureAppErrorTables(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS app_error_events (id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT NOT NULL UNIQUE, source TEXT NOT NULL, message TEXT NOT NULL, page TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', occurrences INTEGER NOT NULL DEFAULT 1, first_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_app_error_last_seen ON app_error_events(last_seen)").run();
}
async function recordAppError(db, input) {
  await ensureAppErrorTables(db);
  const source=String(input.source||"runtime").replace(/[^a-zA-Z0-9_./:-]/g,"").slice(0,180)||"runtime";
  const message=String(input.message||"Unknown application error").replace(/[\r\n\t]+/g," ").slice(0,500);
  const page=String(input.page||"/").split("?")[0].slice(0,180);
  const details=String(input.details||"").replace(/[\r\n\t]+/g," ").slice(0,240);
  const fingerprint=await sign(source+"|"+message+"|"+page,"app-error-v1");
  await db.prepare("INSERT INTO app_error_events(fingerprint,source,message,page,details) VALUES(?,?,?,?,?) ON CONFLICT(fingerprint) DO UPDATE SET occurrences=MIN(app_error_events.occurrences+1,1000000),last_seen=CURRENT_TIMESTAMP,details=excluded.details").bind(fingerprint,source,message,page,details).run();
  await db.prepare("DELETE FROM app_error_events WHERE id NOT IN (SELECT id FROM app_error_events ORDER BY last_seen DESC LIMIT 500)").run();
}

async function audit(db, actor, action, details = "") {
  await db.prepare("INSERT INTO audit_log(actor, action, details) VALUES(?,?,?)")
    .bind(actor, action, String(details).slice(0, 500)).run();
}

// Employee entry requests remain available overnight; the existing request/approval flow gates access.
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
    db.prepare("UPDATE employees SET turns=0"),
    db.prepare("DELETE FROM employee_presence")
  ]);
  if (Number(results?.[0]?.meta?.changes||0)===1 && env) {
    const subs=await db.prepare("SELECT DISTINCT employee_id FROM push_subscriptions WHERE role='employee' AND employee_id IS NOT NULL").all().catch(()=>({results:[]}));
    await Promise.all((subs.results||[]).map(row=>pushToRecipient(db,env,"employee",row.employee_id,"انتهى يوم العمل","باي باي يا بطل 👋 اليوم انتهى.. نشوفك بكرة تاني!","day-end")));
    await pushToRecipient(db,env,"admin",null,"انتهى يوم العمل","تم إغلاق يوم العمل تلقائيًا بتوقيت القاهرة.","day-end-admin");
  }
}
let employeeProfilesReady = false;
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
  // Ensure core staff exist by normalized Arabic name, not raw spelling.
  // This prevents alef/hamza, ya, tatweel, tashkeel, and spacing variants
  // from creating a second employee while preserving existing account IDs.
  const existingRoster=(await db.prepare("SELECT id,name FROM employees").all()).results||[];
  const ensureCore = async (name, sortOrder) => {
    const key=targetName(name);
    if(!existingRoster.some(row=>targetName(row.name)===key)){
      await db.prepare("INSERT INTO employees(name,sort_order,active,frozen) VALUES(?,?,1,0)")
        .bind(name,sortOrder).run();
      existingRoster.push({name});
    }
  };
  // إبراهيم (with hamza) was explicitly retired; never auto-create this account again.
  await ensureCore("محمد",4);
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
async function recordEmployeeLoginOrder(db, employeeId) {
  await ensureEmployeePresence(db);
  const attendance=await db.prepare("INSERT INTO employee_day_sessions(employee_id,day_key) VALUES(?,?) ON CONFLICT(employee_id,day_key) DO NOTHING").bind(employeeId,cairoDay()).run();
  if(Number(attendance.meta?.changes||0)===1) await db.prepare("UPDATE employees SET sort_order=(SELECT COALESCE(MAX(sort_order),-1)+1 FROM employees) WHERE id=?").bind(employeeId).run();
}
async function markEmployeeDaySession(db, employeeId) {
  await recordEmployeeLoginOrder(db,employeeId);
  await setEmployeeAccessState(db,employeeId,"active");
}

async function touchEmployeePresence(db, employeeId) {
  await ensureEmployeePresence(db);
  await db.prepare("INSERT INTO employee_presence(employee_id,last_seen) VALUES(?,?) ON CONFLICT(employee_id) DO UPDATE SET last_seen=excluded.last_seen").bind(employeeId,Date.now()).run();
}

async function ensureTurnCounterOverrides(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS employee_turn_counter_overrides (employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, day_key TEXT NOT NULL, turns INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(employee_id,day_key))").run();
}

async function touchTargetPresence(db, online=true) {
  await db.prepare("CREATE TABLE IF NOT EXISTS target_presence (id INTEGER PRIMARY KEY CHECK(id=1), last_seen INTEGER NOT NULL DEFAULT 0)").run();
  await db.prepare("INSERT INTO target_presence(id,last_seen) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen").bind(online?Date.now():0).run();
}

async function state(db, session) {
  if(session?.role==="target") {
    await touchTargetPresence(db,true);
    return {employees:[],employeeProfile:{name:"طارق",turns:0,active:true,frozen:false},current:null,myClient:null,myLastClientDecision:null,pending:[],approvalPending:[],clientDecisionsPending:[],notifications:[],stats:[],presence:[],onlineCount:0,session:{role:"target",employeeId:null,name:"طارق"}};
  }
  await ensureEmployeePresence(db);
  if (session?.role === "employee") await touchEmployeePresence(db, session.employeeId);
  await ensureEmployeeProfiles(db);
  await ensureTurnCounterOverrides(db);
  // Rebuild the first eligible turn after a day reset or test-data cleanup.
  await ensureCurrentTurn(db);
  const employeeSql = session?.role === "admin"
    ? "SELECT e.id,e.name,e.sort_order,COALESCE((SELECT o.turns FROM employee_turn_counter_overrides o WHERE o.employee_id=e.id AND o.day_key=(SELECT day_key FROM active_day WHERE id=1)),(SELECT COUNT(*) FROM shifts t WHERE COALESCE(t.assigned_employee_id,t.employee_id)=e.id AND t.day_key=(SELECT day_key FROM active_day WHERE id=1) AND t.result IN ('success','failed'))) AS turns,e.active,e.frozen,(SELECT s.id FROM shifts s WHERE COALESCE(s.assigned_employee_id,s.employee_id)=e.id AND s.received_at IS NOT NULL AND s.resolved_at IS NULL ORDER BY s.received_at DESC,s.id DESC LIMIT 1) AS pending_client_shift_id FROM employees e ORDER BY CASE WHEN e.id=(SELECT COALESCE(c.assigned_employee_id,c.employee_id) FROM shifts c JOIN employees ce ON ce.id=COALESCE(c.assigned_employee_id,c.employee_id) LEFT JOIN employee_access_state cx ON cx.employee_id=ce.id AND cx.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE c.resolved_at IS NULL AND c.received_at IS NULL AND ce.active=1 AND ce.frozen=0 AND (cx.status IS NULL OR cx.status='active') ORDER BY ce.sort_order,ce.id,c.id LIMIT 1) THEN 0 ELSE 1 END,CASE WHEN EXISTS(SELECT 1 FROM employee_day_sessions d WHERE d.employee_id=e.id AND d.day_key=(SELECT day_key FROM active_day WHERE id=1)) THEN 0 ELSE 1 END,e.sort_order,e.id"
    : session?.role === "employee"
      ? "SELECT e.id,e.name,e.sort_order,COALESCE((SELECT o.turns FROM employee_turn_counter_overrides o WHERE o.employee_id=e.id AND o.day_key=(SELECT day_key FROM active_day WHERE id=1)),(SELECT COUNT(*) FROM shifts t WHERE COALESCE(t.assigned_employee_id,t.employee_id)=e.id AND t.day_key=(SELECT day_key FROM active_day WHERE id=1) AND t.result IN ('success','failed'))) AS turns,e.active,e.frozen,NULL AS pending_client_shift_id FROM employees e WHERE e.id=?"
      : "SELECT id,name,sort_order,active,frozen FROM employees WHERE active=1 AND frozen=0 ORDER BY CASE WHEN EXISTS(SELECT 1 FROM employee_day_sessions d WHERE d.employee_id=employees.id AND d.day_key=(SELECT day_key FROM active_day WHERE id=1)) THEN 0 ELSE 1 END,sort_order,id";
  const employees = session?.role === "employee"
    ? await db.prepare(employeeSql).bind(session.employeeId).all()
    : await db.prepare(employeeSql).all();
  const current = await db.prepare(
    "SELECT s.id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id,e.name,s.started_at,s.assignment_status,s.assigned_at FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1"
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
  let targetPresence=null;
  if(session?.role==="admin") { try { targetPresence=await db.prepare("SELECT last_seen FROM target_presence WHERE id=1").first(); } catch {} }
  const targetOnline=!!(targetPresence?.last_seen && Date.now()-Number(targetPresence.last_seen)<30000);
  const presence = session?.role === "admin"
    ? await db.prepare("SELECT e.id,e.name,e.sort_order,COALESCE((SELECT o.turns FROM employee_turn_counter_overrides o WHERE o.employee_id=e.id AND o.day_key=d.day_key),(SELECT COUNT(*) FROM shifts t WHERE COALESCE(t.assigned_employee_id,t.employee_id)=e.id AND t.day_key=d.day_key AND t.result IN ('success','failed'))) AS turns,r.status AS request_status,p.last_seen FROM employee_day_sessions d JOIN employees e ON e.id=d.employee_id LEFT JOIN employee_presence p ON p.employee_id=e.id LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=d.day_key LEFT JOIN turn_requests r ON r.id=(SELECT MAX(q.id) FROM turn_requests q WHERE q.employee_id=e.id) WHERE d.day_key=? AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY CASE WHEN e.id=(SELECT COALESCE(c.assigned_employee_id,c.employee_id) FROM shifts c JOIN employees ce ON ce.id=COALESCE(c.assigned_employee_id,c.employee_id) LEFT JOIN employee_access_state cx ON cx.employee_id=ce.id AND cx.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE c.resolved_at IS NULL AND c.received_at IS NULL AND ce.active=1 AND ce.frozen=0 AND (cx.status IS NULL OR cx.status='active') ORDER BY ce.sort_order,ce.id,c.id LIMIT 1) THEN 0 ELSE 1 END,CASE WHEN EXISTS(SELECT 1 FROM employee_day_sessions d WHERE d.employee_id=e.id AND d.day_key=(SELECT day_key FROM active_day WHERE id=1)) THEN 0 ELSE 1 END,e.sort_order,e.id").bind(dayKey).all()
    : null;
  const stats = session?.role === "admin" ? await db.prepare(
    "SELECT COALESCE(assigned_employee_id,employee_id) AS employee_id, SUM(CASE WHEN day_key=(SELECT day_key FROM active_day WHERE id=1) AND result='success' THEN 1 ELSE 0 END) AS day_wins, SUM(CASE WHEN day_key=(SELECT day_key FROM active_day WHERE id=1) AND result='failed' THEN 1 ELSE 0 END) AS day_losses, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) AND result='success' THEN 1 ELSE 0 END) AS month_wins, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) AND result='failed' THEN 1 ELSE 0 END) AS month_losses, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) THEN 1 ELSE 0 END) AS month_turns FROM shifts GROUP BY COALESCE(assigned_employee_id,employee_id)"
  ).all() : {results:[]};
  const visibleCurrent = session?.role === "employee" && Number(current?.employee_id) !== Number(session.employeeId) ? null : current || null;
  return { employees: session?.role==="admin" ? employees.results.filter(e=>targetName(e.name)!=="طارق") : employees.results, employeeProfile: session?.role === "employee" ? (employees.results.find(e=>e.id===session.employeeId)||null) : null, current: visibleCurrent, myClient: myClient || null, myLastClientDecision: myLastClientDecision || null, pending: pending?.results || [], approvalPending: approvalPending?.results || [], clientDecisionsPending: clientDecisionsPending?.results || [], notifications: notifications?.results || [], myRequest: myRequest || null, myApproval: myApproval || null, stats: stats.results, presence: presence?.results || [], onlineCount: session?.role === "admin" ? Number(onlineCountRow?.n || 0) : 0, targetOnline: session?.role === "admin" ? targetOnline : false, session: session ? { role: session.role, employeeId: session.employeeId || null } : null };
}


let targetsCache = { at: 0, value: null };
function targetNumber(value) {
  const s=String(value??"").replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[٬،]/g,",").replace(/,/g,"").replace(/[^0-9.%-]/g,"");
  const n=Number(s.replace("%",""));
  return Number.isFinite(n)?n:0;
}
function targetNameWords(value) {
  return String(value||"").normalize("NFKC")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0]/g," ")
    .replace(/[\u064B-\u065F\u0670\u0640]/g,"")
    .replace(/[أإآٱ]/g,"ا")
    .replace(/[ىيئ]/g,"ي")
    .replace(/ة/g,"ه")
    .replace(/ؤ/g,"و")
    .replace(/ء/g,"")
    .replace(/[^\p{L}\p{N}\s]/gu," ")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}
function targetName(value) { return targetNameWords(value).join(""); }
// Explicit dashboard-name -> canonical Google Sheet row-name mapping.
// Normalization only absorbs Arabic spelling variants (hamza/alef, taa marbuta,
// spacing and invisible characters); it never matches partial or surname text.
const TARGET_SHEET_NAME_BY_DASHBOARD_NAME = new Map([
  ["احمد","احمد"],
  ["عبدالله","عبدالله"],
  ["ابراهيم","ابراهيم"],
  ["محمد","محمد"],
  ["عبدالرحمن","عبدالرحمن"],
  ["طارق","طارق"]
].map(([dashboardName,sheetName])=>[targetName(dashboardName),targetName(sheetName)]));
function findTargetEmployee(rows, employeeName) {
  const sheetName=TARGET_SHEET_NAME_BY_DASHBOARD_NAME.get(targetName(employeeName));
  if(!sheetName) return null;
  const matches=(rows||[]).filter(row=>row&&row.name&&targetName(row.name)===sheetName);
  if(!matches.length) return null;
  // If the sheet contains duplicate spellings of the same employee, use the
  // row with the most populated numeric fields; never fall back to another name.
  return matches.sort((a,b)=>{
    const score=row=>Object.values(row).filter(v=>v!==null&&v!==undefined&&v!=="").length;
    return score(b)-score(a);
  })[0];
}
function targetRowCells(row) {
  if (Array.isArray(row)) return row;
  if (row && typeof row === "object") return Object.keys(row).sort((a,b)=>{
    const ai=Number(String(a).replace(/^column_?/i,""))||1;
    const bi=Number(String(b).replace(/^column_?/i,""))||1;
    return ai-bi;
  }).map(key=>row[key]);
  return [];
}
function targetMetaLabel(value) {
  return String(value??"").normalize("NFKC")
    .replace(/[أإآٱ]/g,"ا").replace(/[ىيئ]/g,"ي").replace(/ة/g,"ه")
    .replace(/[^\\p{L}\\p{N}]/gu,"").toLowerCase();
}
function targetCycleMeta(rows, fallbackRow) {
  const labels={
    periodDays:s=>s.includes("ايامالدوره"),
    commitmentIncrease:s=>s.includes("نسبهالزياده")&&s.includes("كوميتمنت"),
    currentDay:s=>s.includes("اليومالحالي"),
    remainingDays:s=>s.includes("الايامالمتبقيه")
  };
  const candidates=(rows||[]).map(row=>{
    const cells=(row||[]).map(targetMetaLabel), positions={};
    for(const [key,match] of Object.entries(labels)) positions[key]=cells.findIndex(match);
    return {row,positions,score:Object.values(positions).filter(index=>index>=0).length};
  }).sort((a,b)=>b.score-a.score);
  const best=candidates[0];
  if(best&&best.score>=3) return {
    periodDays:targetNumber(best.row[best.positions.periodDays+1]),
    commitmentIncrease:targetNumber(best.row[best.positions.commitmentIncrease+1]),
    currentDay:targetNumber(best.row[best.positions.currentDay+1]),
    remainingDays:targetNumber(best.row[best.positions.remainingDays+1])
  };
  const meta=fallbackRow||[];
  return {periodDays:targetNumber(meta[1]),commitmentIncrease:targetNumber(meta[3]),currentDay:targetNumber(meta[5]),remainingDays:targetNumber(meta[7])};
}
async function readTargets(env, force = false) {
  if(!force && targetsCache.value && Date.now()-targetsCache.at<60*1000) return targetsCache.value;
  if(!env.TARGETS_API_URL || !env.TARGETS_API_TOKEN) {
    throw new Error("إعدادات ربط التارجت الخاص غير مكتملة؛ تم إيقاف القراءة العامة لحماية البيانات.");
  }
  const endpoint=new URL(env.TARGETS_API_URL);
  // Apps Script bridge is deployed with doPost(e) and expects {token: ...}.
  // Keep cache-busting in the URL, but never expose the secret in query parameters.
  endpoint.searchParams.set("_ts",String(Date.now()));
  const response=await fetch(endpoint.toString(),{
    method:"POST",
    headers:{"accept":"application/json","content-type":"application/json"},
    body:JSON.stringify({token:env.TARGETS_API_TOKEN}),
    redirect:"follow"
  });
  if(!response.ok) throw new Error("تعذر الاتصال بربط Google Sheets الخاص");
  const payload=await response.json();
  if(payload?.success===false || payload?.error) throw new Error(payload.error||"Google Sheets رفض مفتاح الوصول");
  let rows, newSheetFormat=false;
  if(Array.isArray(payload?.rows)){
    const headers=Array.isArray(payload.headers)?payload.headers:[];
    rows=payload.rows.map(row=>{
      if(Array.isArray(row)) return row;
      if(row && typeof row==="object" && headers.length && headers.every(header=>Object.prototype.hasOwnProperty.call(row,header))) {
        return headers.map(header=>row[header]??"");
      }
      // Some Apps Script deployments publish human-readable headers but keep
      // row objects keyed as column_1, column_2, ... . Fall back to the
      // numbered column keys instead of silently converting every cell to "".
      return targetRowCells(row);
    });
    newSheetFormat=true;
  }
  else if(Array.isArray(payload?.data)) rows=payload.data.map(targetRowCells);
  else throw new Error("ربط Google Sheets لم يرجع صفوفًا مفهومة");
  if(!rows.length) throw new Error("ربط Google Sheets لم يرجع بيانات صحيحة");
  // Prefer locating the four cycle indicators by their visible sheet labels; retain the known row/column fallback for older sheet layouts.
  const cycleMeta=targetCycleMeta(rows,(newSheetFormat?rows[0]:rows[2])||[]), employees=[];
  for(const r of rows){
    const name=String(r[0]||"").trim(), normalizedName=targetName(name);
    if(!normalizedName || !TARGET_SHEET_NAME_BY_DASHBOARD_NAME.has(normalizedName)) continue;
    employees.push({
      name,
      target:{consumer:targetNumber(r[1]),commercial:targetNumber(r[2]),total:targetNumber(r[3])},
      commitment:{consumer:targetNumber(r[4]),commercial:targetNumber(r[5]),total:targetNumber(r[6])},
      sales:{consumer:targetNumber(r[7]),commercial:targetNumber(r[8]),total:targetNumber(r[9])},
      gap:{consumer:targetNumber(r[10]),commercial:targetNumber(r[11]),total:targetNumber(r[12])},
      daily:{consumer:targetNumber(r[13]),commercial:targetNumber(r[14]),total:targetNumber(r[15])},
      pendingInvoices:{consumer:targetNumber(r[16]),commercial:targetNumber(r[17]),total:targetNumber(r[18])},
      targetPercent:targetNumber(r[19]),commitmentPercent:targetNumber(r[20])
    });
  }
  const uniqueEmployees=new Map();
  for(const employee of employees){
    const key=targetName(employee.name);
    const completeness=[employee.target,employee.daily,employee.pendingInvoices,employee.sales]
      .flatMap(group=>Object.values(group)).filter(value=>Number(value)!==0).length;
    const previous=uniqueEmployees.get(key);
    if(!previous || completeness>previous.completeness) uniqueEmployees.set(key,{employee,completeness});
  }
  const deduplicatedEmployees=[...uniqueEmployees.values()].map(item=>item.employee);
  const value={...cycleMeta,sourceUpdatedAt:payload.updatedAt??payload.updated_at??payload.lastUpdated??null,employees:deduplicatedEmployees};
  targetsCache={at:Date.now(),value};
  return value;
}
function targetDiagnose(rows, employeeName) {
  const wanted=targetName(employeeName);
  const list=(rows||[]).filter(r=>r&&r.name);
  const exact=list.filter(r=>targetName(r.name)===wanted).length;
  const similar=list.filter(r=>{const n=targetName(r.name);return n&&wanted&&(n.includes(wanted)||wanted.includes(n));}).length;
  const found=findTargetEmployee(list,employeeName);
  const hasNumbers=found?[found.target,found.commitment,found.sales,found.gap,found.daily,found.pendingInvoices]
    .some(g=>Object.values(g).some(v=>Number(v)!==0)):false;
  let reason="ok";
  if(!found) reason=exact>1||similar>1?"ambiguous":"no_candidate";
  else if(!hasNumbers) reason="matched_but_all_zero";
  return {reason,exact,similar,matched:!!found,hasNumbers};
}
function targetHidden(value){return /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u00A0\u0640]/.test(String(value||""));}
async function targetsDebug(db, session, env) {
  if(session?.role!=="admin") return json({error:"للأدمن فقط"},403);
  try {
    const data=await readTargets(env,true);
    const emps=await db.prepare("SELECT id,name FROM employees ORDER BY id").all();
    return json({
      sheetRows:data.employees.length,
      sheetNames:data.employees.map(r=>({raw:r.name,rawLength:String(r.name).length,normalized:targetName(r.name),hiddenChars:targetHidden(r.name)})),
      employees:(emps.results||[]).map(e=>({id:e.id,name:e.name,normalized:targetName(e.name),hiddenChars:targetHidden(e.name),...targetDiagnose(data.employees,e.name)}))
    });
  } catch(error) {
    return json({error:error?.message||"تعذر التشخيص"},502);
  }
}
async function authorizedTargets(db, session, env, force = false) {
  if(!session || !["admin","employee","target"].includes(session.role)) return json({error:"سجل الدخول أولًا"},401);
  try {
    const data=await readTargets(env, force);
    if(session.role==="admin") return json({...data,employees:data.employees});
    if(session.role==="target"){
      const own=findTargetEmployee(data.employees,"طارق");
      if(!own) return json({error:"لا توجد بيانات تارجت مطابقة لاسم طارق في الشيت"},404);
      return json({...data,employees:[own]});
    }
    const employee=await db.prepare("SELECT name FROM employees WHERE id=?").bind(session.employeeId).first();
    if(!employee) return json({error:"الموظف غير موجود"},404);
    if(targetName(employee.name)==="طارق") return json({error:"بيانات طارق متاحة للأدمن فقط"},403);
    const own=findTargetEmployee(data.employees,employee.name);
    if(!own){const d=targetDiagnose(data.employees,employee.name);return json({error:"لا توجد مطابقة واحدة لاسم الموظف في الشيت؛ راجع الاسم أو أزل التكرار",reason:d.reason,exact:d.exact,similar:d.similar,sheetRows:data.employees.length},404);}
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
async function pushToRecipient(db, env, role, employeeId, title, message, tag, targetUrl="/") {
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
        const sent=await sendPushNotification(subscription,{title,body:message,icon:"/app-icon.svg",badge:"/app-icon.svg",tag:tag||"naguib-selim",data:{url:targetUrl||"/"}},vapid,{ttl:86400,urgency:"high"});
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
  let current=await db.prepare("SELECT s.id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND NOT EXISTS(SELECT 1 FROM employee_access_state x JOIN active_day a ON a.id=1 WHERE x.employee_id=e.id AND x.day_key=a.day_key AND x.status IN ('forced_out','pending')) AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
  if(current) return current;
  await db.prepare("INSERT INTO shifts(employee_id,started_at,day_key) SELECT e.id,strftime('%Y-%m-%dT%H:%M:%fZ','now'),a.day_key FROM employees e JOIN active_day a ON a.id=1 JOIN employee_day_sessions d ON d.employee_id=e.id AND d.day_key=a.day_key WHERE e.active=1 AND e.frozen=0 AND "+eligible+" AND EXISTS(SELECT 1 FROM turn_requests r WHERE r.employee_id=e.id AND r.status='approved') AND NOT EXISTS(SELECT 1 FROM shifts q WHERE COALESCE(q.assigned_employee_id,q.employee_id)=e.id AND q.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC LIMIT 1").run();
  return await db.prepare("SELECT s.id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND NOT EXISTS(SELECT 1 FROM employee_access_state x JOIN active_day a ON a.id=1 WHERE x.employee_id=e.id AND x.day_key=a.day_key AND x.status IN ('forced_out','pending')) AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
}
async function pushNextQueuedEmployee(db,env) {
  const current=await ensureCurrentTurn(db);
  if(current) await pushToRecipient(db,env,"employee",current.employee_id,"دورك جه يا بطل","الدور بقى عليك الآن. افتح البورد واستلم العميل.","your-turn");
}

const invoiceTablesReady = new WeakSet();
async function ensureInvoiceTables(db) {
  if (invoiceTablesReady.has(db)) return;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS invoice_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id INTEGER NOT NULL, employee_name TEXT NOT NULL, customer_name TEXT NOT NULL, phone TEXT NOT NULL, items TEXT NOT NULL, delivery_type TEXT NOT NULL CHECK(delivery_type IN ('branch','shipping')), delivery_details TEXT NOT NULL, payment_method TEXT NOT NULL DEFAULT 'cash' CHECK(payment_method IN ('cash','visa','instapay_wallet','installments')), classification TEXT, discount_percent REAL NOT NULL DEFAULT 0 CHECK(discount_percent>=0 AND discount_percent<=100), invoice_number TEXT, price REAL NOT NULL CHECK(price>=0), notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','price_approved','issued','deleted')), price_changed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, price_approved_at TEXT, issued_at TEXT, deleted_at TEXT)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_invoice_employee ON invoice_requests(employee_id,created_at DESC)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_invoice_status ON invoice_requests(status,created_at DESC)"),
    db.prepare("CREATE TABLE IF NOT EXISTS invoice_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)")
  ]);
  for (const sql of [
    "ALTER TABLE invoice_requests ADD COLUMN payment_method TEXT NOT NULL DEFAULT 'cash' CHECK(payment_method IN ('cash','visa','instapay_wallet','installments'))",
    "ALTER TABLE invoice_requests ADD COLUMN classification TEXT",
    "ALTER TABLE invoice_requests ADD COLUMN discount_percent REAL NOT NULL DEFAULT 0 CHECK(discount_percent>=0 AND discount_percent<=100)",
    "ALTER TABLE invoice_requests ADD COLUMN invoice_number TEXT"
  ]) { try { await db.prepare(sql).run(); } catch (error) { if (!String(error?.message||error).toLowerCase().includes("duplicate column")) throw error; } }
  await db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_number_unique ON invoice_requests(invoice_number) WHERE invoice_number IS NOT NULL").run();
  await db.prepare("UPDATE invoice_requests SET invoice_number='NS-'||upper(substr(hex(randomblob(5)),1,10)) WHERE status='issued' AND invoice_number IS NULL").run();
  invoiceTablesReady.add(db);
}
async function makeInvoiceNumber(db) {
  for(let attempt=0;attempt<8;attempt++){
    const bytes=crypto.getRandomValues(new Uint8Array(5));
    const number="NS-"+Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("").toUpperCase();
    if(!await db.prepare("SELECT id FROM invoice_requests WHERE invoice_number=?").bind(number).first()) return number;
  }
  throw new Error("تعذر إنشاء رقم فاتورة فريد. حاول مرة أخرى.");
}
async function invoiceAudit(db, invoiceId, actor, action, details = "") {
  await db.prepare("INSERT INTO invoice_audit(invoice_id,actor,action,details) VALUES(?,?,?,?)")
    .bind(invoiceId, actor, action, String(details).slice(0, 2000)).run();
}
async function invoiceEmployeeNotice(db, env, employeeId, title, message, tag) {
  await db.prepare("INSERT INTO notifications(recipient_role,recipient_employee_id,message) VALUES('employee',?,?)")
    .bind(employeeId, message).run();
  await pushToRecipient(db, env, "employee", employeeId, title, message, tag).catch(() => {});
}
function invoiceText(value, max) {
  return String(value ?? "").trim().slice(0, max);
}
function invoiceInputValid(input) {
  const customerName=invoiceText(input.customerName,120).replace(/[\u0640]/g,"").replace(/\s+/g," "), phone=invoiceText(input.phone,40);
  const items=invoiceText(input.items,4000), deliveryType=input.deliveryType, paymentMethod=input.paymentMethod;
  const classification=input.classification||"", discountPercent=input.discountPercent===""||input.discountPercent==null?0:Number(input.discountPercent);
  const deliveryDetails=invoiceText(input.deliveryDetails,1000), notes=invoiceText(input.notes,2000);
  const price=Number(input.price);
  if(!customerName || !phone) return {error:"اكتب اسم العميل ورقم التليفون."};
  if(!/^[0-9٠-٩+()\-\s]{7,40}$/.test(phone)) return {error:"رقم التليفون غير صحيح."};
  if(!["branch","shipping"].includes(deliveryType)) return {error:"اختار طريقة التسليم."};
  if(classification && !["consumer","commercial"].includes(classification)) return {error:"التصنيف غير صحيح."};
  if(!Number.isFinite(discountPercent)||discountPercent<0||discountPercent>100) return {error:"الخصم يجب أن يكون من 0 إلى 100%."};
   if(!["cash","visa","instapay_wallet","installments"].includes(paymentMethod)) return {error:"اختار طريقة الدفع."};
  if(!Number.isFinite(price) || price<0 || price>100000000) return {error:"اكتب سعرًا صحيحًا بالجنيه المصري."};
  return {customerName,phone,items,deliveryType,deliveryDetails,paymentMethod,classification:classification||null,discountPercent,price,notes};
}


async function ensureDominoTables(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS domino_rooms (code TEXT PRIMARY KEY, host_id TEXT NOT NULL, state_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'waiting', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_domino_rooms_status ON domino_rooms(status,updated_at)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS domino_invites (id INTEGER PRIMARY KEY AUTOINCREMENT, room_code TEXT NOT NULL, from_player_id TEXT NOT NULL, from_name TEXT NOT NULL, to_player_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, responded_at TEXT)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_domino_invites_recipient ON domino_invites(to_player_id,status,created_at)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS domino_voice_signals (id INTEGER PRIMARY KEY AUTOINCREMENT, room_code TEXT NOT NULL, from_player_id TEXT NOT NULL, to_player_id TEXT NOT NULL, signal_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_domino_voice_inbox ON domino_voice_signals(room_code,to_player_id,id)").run();
  await db.prepare("CREATE TABLE IF NOT EXISTS domino_match_wins (id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL, player_id TEXT NOT NULL, employee_name TEXT NOT NULL, month_key TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(match_id,player_id))").run();
}
function dominoCode(){const chars="ABCDEFGHJKLMNPQRSTUVWXYZ23456789";let out="";for(let i=0;i<6;i++)out+=chars[Math.floor(Math.random()*chars.length)];return out;}
function dominoPips(hand){return hand.reduce((sum,t)=>sum+t.a+t.b,0);}
function dominoView(game,actorId){return {...game,hands:{[actorId]:game.hands?.[actorId]||[]},handCounts:Object.fromEntries(game.players.map(p=>[p.id,(game.hands?.[p.id]||[]).length]))};}
function dominoShuffle(items){for(let i=items.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[items[i],items[j]]=[items[j],items[i]];}return items;}
function dominoNewHand(game,starterId=null){
 const tiles=[];for(let a=0;a<=6;a++)for(let b=a;b<=6;b++)tiles.push({id:a+"-"+b,a,b});
 dominoShuffle(tiles);game.hands={};const tilesPerPlayer=game.playerCount===3?9:7;game.players.forEach(p=>game.hands[p.id]=tiles.splice(0,tilesPerPlayer));game.stock=game.playerCount===3?[]:tiles;game.board=[];game.passes=0;
 game.roundNumber=(game.roundNumber||0)+1;
 let starter=starterId===null?-1:game.players.findIndex(p=>p.id===starterId),opening=null;
 if(starter<0){
  let best=-1;
  game.players.forEach((p,i)=>{for(const t of game.hands[p.id]||[]){const high=t.a===t.b?100+t.a:t.a+t.b;if(high>best){best=high;starter=i;opening=t;}}});
 }else if(game.roundNumber===1){
  for(const t of game.hands[game.players[starter].id]||[]){if(!opening|| (t.a===t.b?100+t.a:t.a+t.b)>(opening.a===opening.b?100+opening.a:opening.a+opening.b))opening=t;}
 }
 game.turn=Math.max(0,starter);game.requiredOpeningTile=starterId===null?opening?.id||null:null;game.status="playing";game.lastMove=null;game.turnStartedAt=Date.now();
}
function dominoArrangeTeamSeats(game){
 const occupied=new Set();
 for(const team of [0,1]){
  const allowed=team===0?[0,2]:[1,3];
  for(const player of game.players.filter(p=>p.team===team)){
   const seat=allowed.includes(player.seat)&&!occupied.has(player.seat)?player.seat:allowed.find(n=>!occupied.has(n));
   if(seat===undefined)throw new Error("لا يوجد مقعد متاح للفريق.");
   player.seat=seat;occupied.add(seat);
  }
 }
 for(const player of game.players.filter(p=>p.team===null||p.team===undefined)){
  if(!occupied.has(player.seat)){occupied.add(player.seat);continue;}
  const seat=[0,1,2,3].find(n=>!occupied.has(n));
  if(seat===undefined)throw new Error("لا يوجد مقعد متاح.");
  player.seat=seat;occupied.add(seat);
 }
}
function dominoStartReady(game){
 if(game.players.length!==game.playerCount)return false;
 game.players.sort((a,b)=>a.seat-b.seat);
 if(game.mode==="teams"){
  if(game.playerCount!==4||[0,1].some(team=>game.players.filter(p=>p.team===team).length!==2))return false;
 }
 game.matchScores={};dominoNewHand(game);dominoPrepareTurn(game);return true;
}
function dominoCanPlay(game,playerId){
 const hand=game.hands?.[playerId]||[];
 if(!game.board?.length)return hand.length>0;
 const left=game.board[0].left,right=game.board[game.board.length-1].right;
 return hand.some(t=>t.a===left||t.b===left||t.a===right||t.b===right);
}
function dominoLegalMoves(game,playerId){
 const hand=game.hands?.[playerId]||[];
 if(!game.board?.length){
  const tile=hand.find(t=>!game.requiredOpeningTile||t.id===game.requiredOpeningTile);
  return tile?[{tile,side:"right"}]:[];
 }
 const left=game.board[0].left,right=game.board[game.board.length-1].right,moves=[];
 for(const tile of hand){
  if(tile.a===right||tile.b===right)moves.push({tile,side:"right"});
  else if(tile.a===left||tile.b===left)moves.push({tile,side:"left"});
 }
 return moves.sort((a,b)=>(b.tile.a+b.tile.b)-(a.tile.a+a.tile.b)||(Number(b.tile.a===b.tile.b)-Number(a.tile.a===a.tile.b)));
}
function dominoPrepareTurn(game){
 const initialTurn=game.turn;let guard=0;
 while(game.status==="playing"&&guard++<500){
  const player=game.players[game.turn];
  if(!player)break;
  if(dominoCanPlay(game,player.id))break;
  if(game.stock?.length){
   const hand=game.hands[player.id]||[];
   hand.push(game.stock.pop());
   game.hands[player.id]=hand;
   continue;
  }
  game.passes=(game.passes||0)+1;
  if(game.passes>=game.players.length){
   game.passes=0;
   dominoCompleteHand(game,null);
   continue;
  }
  game.turn=(game.turn+1)%game.players.length;
 }
 if(game.status==="playing"&&(game.turn!==initialTurn||!game.turnStartedAt))game.turnStartedAt=Date.now();
}
function dominoNext(game){game.turn=(game.turn+1)%game.players.length;game.turnStartedAt=Date.now();}
function dominoCompleteHand(game,outPlayerId=null){
 const totals=game.players.map(p=>({p,points:dominoPips(game.hands[p.id]||[])}));
 let winners=[],roundPoints=0,winningTeam=null;
 if(game.mode==="teams"){
  if(outPlayerId!==null){
   const finisher=game.players.find(p=>p.id===outPlayerId);
   if(finisher)winningTeam=finisher.team;
  }else{
   const teamTotals=[0,1].map(team=>totals.filter(x=>x.p.team===team).reduce((n,x)=>n+x.points,0));
   const low=Math.min(...teamTotals);
   if(teamTotals.filter(n=>n===low).length===1)winningTeam=teamTotals[0]===low?0:1;
  }
  if(winningTeam!==null){
   winners=game.players.filter(p=>p.team===winningTeam);
   roundPoints=totals.filter(x=>x.p.team!==winningTeam).reduce((n,x)=>n+x.points,0);
   game.matchScores[winningTeam]=(game.matchScores[winningTeam]||0)+roundPoints;
  }
 }else{
  let winningPlayer=null;
  if(outPlayerId!==null)winningPlayer=game.players.find(p=>p.id===outPlayerId)||null;
  else{
   const low=Math.min(...totals.map(x=>x.points));
   const lowest=totals.filter(x=>x.points===low);
   if(lowest.length===1)winningPlayer=lowest[0].p;
  }
  if(winningPlayer){
   winners=[winningPlayer];
   roundPoints=totals.filter(x=>x.p.id!==winningPlayer.id).reduce((n,x)=>n+x.points,0);
   game.matchScores[winningPlayer.id]=(game.matchScores[winningPlayer.id]||0)+roundPoints;
  }
 }
 const matchWinner=game.mode==="teams"?[0,1].find(t=>(game.matchScores[t]||0)>=150):game.players.find(p=>(game.matchScores[p.id]||0)>=150)?.id;
 game.lastHand={winners:winners.map(p=>p.name),roundPoints,blocked:outPlayerId===null,remaining:totals.map(x=>({name:x.p.name,points:x.points})),matchScores:{...game.matchScores}};
 if(matchWinner!==undefined){
  game.status="finished";game.winner=game.mode==="teams"?game.players.filter(p=>p.team===matchWinner).map(p=>p.name):game.players.find(p=>p.id===matchWinner)?.name;
 }else dominoNewHand(game,winners.length?winners[0].id:null);
}
async function handleDominoApi(request,env,session,path){
 if(!session||!["admin","employee"].includes(session.role))return json({error:"سجل الدخول للوحة أولًا."},401);
 await ensureDominoTables(env.DB);
 const actorId=session.role==="employee"?String(session.employeeId):"admin";
 let actorName=session.role==="employee"?(await env.DB.prepare("SELECT name FROM employees WHERE id=?").bind(session.employeeId).first())?.name:"الأدمن";
 if(!actorName)return json({error:"حساب الموظف غير موجود."},404);

 if(path.startsWith("/api/domino/rooms/")&&path.endsWith("/ice")){
  const code=path.slice("/api/domino/rooms/".length,-"/ice".length);
  if(code.length!==6)return json({error:"كود الغرفة غير صحيح."},400);
  if(request.method!=="GET")return json({error:"طريقة الطلب غير مدعومة."},405);
  const room=await env.DB.prepare("SELECT state_json,status FROM domino_rooms WHERE code=?").bind(code).first();
  if(!room)return json({error:"الغرفة غير موجودة أو انتهت."},404);
  const game=JSON.parse(room.state_json);
  if(!game.players.some(p=>String(p.id)===actorId))return json({error:"الصوت متاح للاعبي الغرفة فقط."},403);
  if(!["waiting","playing"].includes(room.status))return json({error:"الغرفة غير نشطة."},409);
  if(!env.TURNIX_API_TOKEN){
   return json({error:"خدمة TURN المجانية غير مهيأة بعد. يلزم إضافة TURNIX_API_TOKEN كـ Secret."},503);
  }
  try{
   const headers={"Authorization":"Bearer "+env.TURNIX_API_TOKEN,"Content-Type":"application/json"};
   // Cloudflare supplies this trusted client-IP header to Workers; Turnix uses it for nearest-region routing.
   const clientIp=request.headers.get("CF-Connecting-IP");
   if(clientIp&&clientIp.length<64&&!clientIp.includes(","))headers["X-TURN-CLIENT-IP"]=clientIp;
   const response=await fetch("https://turnix.io/api/v1/credentials/ice",{
    method:"POST",headers,signal:AbortSignal.timeout(10000),
    body:JSON.stringify({ttl:3600,room:code,initiator_client:actorId.replace(/[^A-Za-z0-9_-]/g,"_").slice(0,64)})
   });
   if(response.status===429)return json({error:"تم استهلاك الحصة المجانية لخدمة TURN لهذا الشهر."},503,{"cache-control":"no-store"});
   if(!response.ok)return json({error:response.status===401?"مفتاح Turnix غير صالح. راجع Secret TURNIX_API_TOKEN.":"تعذر إصدار بيانات اتصال TURN مؤقتة."},502);
   const data=await response.json();
   if(!Array.isArray(data.iceServers)||!data.iceServers.some(server=>(Array.isArray(server.urls)?server.urls:[server.urls]).some(url=>String(url).startsWith("turn:")||String(url).startsWith("turns:")))){
    return json({error:"استجابة خدمة TURN غير مكتملة."},502);
   }
   return json({iceServers:data.iceServers,expiresAt:data.expiresAt||null},200,{"cache-control":"no-store"});
  }catch{return json({error:"تعذر الاتصال بخدمة TURN."},502)}
 }
 if(path.startsWith("/api/domino/rooms/")&&path.endsWith("/voice")){
  const code=path.slice("/api/domino/rooms/".length,-"/voice".length);
  if(code.length!==6)return json({error:"كود الغرفة غير صحيح."},400);
  const room=await env.DB.prepare("SELECT state_json,status FROM domino_rooms WHERE code=?").bind(code).first();
  if(!room)return json({error:"الغرفة غير موجودة أو انتهت."},404);
  const game=JSON.parse(room.state_json);
  if(!game.players.some(p=>String(p.id)===actorId))return json({error:"الصوت متاح للاعبي الغرفة فقط."},403);
  if(!["waiting","playing"].includes(room.status))return json({error:"الغرفة غير نشطة."},409);
  if(request.method==="GET"){
   const after=Math.max(0,Math.floor(Number(new URL(request.url).searchParams.get("after")||0)));
   const rows=await env.DB.prepare("SELECT id,from_player_id,signal_type,payload_json FROM domino_voice_signals WHERE room_code=? AND to_player_id=? AND id>? AND created_at>=datetime('now','-2 minutes') ORDER BY id ASC LIMIT 80").bind(code,actorId,after).all();
   return json({signals:(rows.results||[]).map(x=>({id:x.id,fromPlayerId:x.from_player_id,type:x.signal_type,payload:JSON.parse(x.payload_json)}))});
  }
  if(request.method==="POST"){
   const input=await body(request),toPlayerId=String(input.toPlayerId||""),type=String(input.type||"");
   if(!game.players.some(p=>String(p.id)===toPlayerId)||toPlayerId===actorId)return json({error:"مستلم إشارة الصوت غير موجود في الغرفة."},403);
   if(!["offer","answer","candidate","bye"].includes(type))return json({error:"نوع إشارة الصوت غير صحيح."},400);
   const serialized=JSON.stringify(input.payload??{});
   if(serialized.length>12000)return json({error:"إشارة الصوت أكبر من المسموح."},413);
   await env.DB.prepare("INSERT INTO domino_voice_signals(room_code,from_player_id,to_player_id,signal_type,payload_json) VALUES(?,?,?,?,?)").bind(code,actorId,toPlayerId,type,serialized).run();
   await env.DB.prepare("DELETE FROM domino_voice_signals WHERE created_at<datetime('now','-2 minutes')").run();
   return json({ok:true});
  }
  return json({error:"طريقة طلب الصوت غير مدعومة."},405);
 }
 if(request.method==="POST"&&path==="/api/domino/reset"){
  if(session.role!=="admin")return json({error:"تصفير اللعبة متاح للأدمن فقط."},403);
  await env.DB.batch([
   env.DB.prepare("DELETE FROM domino_rooms"),
   env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE status='pending'")
  ]);
  return json({ok:true,message:"تم تصفير الغرف والدعوات المعلقة فقط. النقاط وسجل الأبطال محفوظان."});
 }
 if(request.method==="GET"&&path==="/api/domino/lobby"){
  const staff=await env.DB.prepare("SELECT id,name FROM employees WHERE active=1 AND frozen=0 ORDER BY name").all();
  const roomRows=await env.DB.prepare("SELECT code,status,state_json,updated_at FROM domino_rooms WHERE status IN ('waiting','playing') ORDER BY updated_at DESC LIMIT 30").all();
  const rooms=(roomRows.results||[]).map(r=>{const s=JSON.parse(r.state_json);return {code:r.code,status:r.status,updated_at:r.updated_at,mine:s.players.some(p=>p.id===actorId)};});
  const invites=await env.DB.prepare("SELECT i.id,i.room_code,i.from_player_id,i.from_name,i.created_at FROM domino_invites i WHERE i.to_player_id=? AND i.status='pending' ORDER BY i.id DESC LIMIT 20").bind(actorId).all();
  const month=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit"}).format(new Date());
  const wins=await env.DB.prepare("SELECT player_id,employee_name,COUNT(*) AS points FROM domino_match_wins WHERE month_key=? GROUP BY player_id,employee_name ORDER BY points DESC,employee_name").bind(month).all();
  const allWins=await env.DB.prepare("SELECT month_key,player_id,employee_name,COUNT(*) AS points FROM domino_match_wins GROUP BY month_key,player_id,employee_name ORDER BY month_key DESC,points DESC,employee_name").all();
  const history=[];for(const row of (allWins.results||[])){let entry=history.find(x=>x.month===row.month_key);if(!entry){entry={month:row.month_key,winners:[],top:row.points};history.push(entry);}if(row.points===entry.top)entry.winners.push({name:row.employee_name,points:row.points});}
  return json({staff:staff.results||[],rooms,invites:invites.results||[],leaderboard:wins.results||[],history,month,playerId:actorId,isAdmin:session.role==="admin"});
 }
 if(request.method==="POST"&&path==="/api/domino/invite"){
  const input=await body(request),toPlayerId=String(input.toPlayerId||"");
  if(!toPlayerId||toPlayerId===actorId)return json({error:"اختار لاعبًا آخر لإرسال الدعوة."},400);
  let recipientRole="employee",recipientEmployeeId=Number(toPlayerId),recipientName="";
  if(toPlayerId==="admin"){recipientRole="admin";recipientEmployeeId=null;recipientName="الأدمن";}
  else{
   if(!Number.isSafeInteger(recipientEmployeeId)||recipientEmployeeId<=0)return json({error:"الموظف المختار غير صحيح."},400);
   const recipient=await env.DB.prepare("SELECT id,name FROM employees WHERE id=? AND active=1 AND frozen=0").bind(recipientEmployeeId).first();
   if(!recipient)return json({error:"الموظف غير متاح حاليًا."},404);
   recipientName=recipient.name;
  }
  const code=dominoCode(),state={code,hostId:actorId,hostName:actorName,playerCount:2,mode:"individual",invitedIds:recipientRole==="employee"?[recipientEmployeeId]:[],players:[{id:actorId,name:actorName,seat:0,team:0}],status:"waiting",matchScores:{},createdAt:Date.now(),directInvite:true};
  await env.DB.prepare("INSERT INTO domino_rooms(code,host_id,state_json,version,status) VALUES(?,?,?,1,'waiting')").bind(code,actorId,JSON.stringify(state)).run();
  const invite=await env.DB.prepare("INSERT INTO domino_invites(room_code,from_player_id,from_name,to_player_id) VALUES(?,?,?,?)").bind(code,actorId,actorName,toPlayerId).run();
  const inviteId=Number(invite.meta?.last_row_id||0);
  await pushToRecipient(env.DB,env,recipientRole,recipientEmployeeId,"تحدي دومينو جديد 🎲",actorName+" بيتحداك في الدومينو. اضغط هنا للدخول للمباراة مباشرة.","domino-invite","/?dominoInvite="+inviteId);
  return json({ok:true,inviteId,code,recipientName});
 }
 const inviteMatch=path.match(/^\/api\/domino\/invites\/(\d+)\/(accept|reject)$/);
 if(inviteMatch&&request.method==="POST"){
  const inviteId=Number(inviteMatch[1]),decision=inviteMatch[2];
  const invite=await env.DB.prepare("SELECT * FROM domino_invites WHERE id=? AND to_player_id=?").bind(inviteId,actorId).first();
  if(!invite)return json({error:"الدعوة غير موجودة لهذا الحساب."},404);
  if(decision==="reject"){
   if(invite.status!=="pending")return json({error:"الدعوة انتهت بالفعل."},409);
   let rejectTarget="/";
   const invitedRoom=await env.DB.prepare("SELECT state_json,version,status FROM domino_rooms WHERE code=?").bind(invite.room_code).first();
   if(invitedRoom&&invitedRoom.status==="waiting"){
    const invitedGame=JSON.parse(invitedRoom.state_json);
    if(invitedGame.directInvite){await env.DB.prepare("DELETE FROM domino_rooms WHERE code=? AND status='waiting'").bind(invite.room_code).run();}
    else{
     rejectTarget="/?dominoRoom="+invite.room_code;
     invitedGame.invitedIds=(invitedGame.invitedIds||[]).filter(id=>String(id)!==String(actorId));
     await env.DB.prepare("UPDATE domino_rooms SET state_json=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE code=? AND version=? AND status='waiting'").bind(JSON.stringify(invitedGame),invite.room_code,invitedRoom.version).run();
    }
   }
   await env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(inviteId).run();
   await pushToRecipient(env.DB,env,invite.from_player_id==="admin"?"admin":"employee",invite.from_player_id==="admin"?null:Number(invite.from_player_id),"تم رفض دعوة الدومينو","الدعوة التي أرسلتها لم يتم قبولها.","domino-invite-rejected",rejectTarget);
   return json({ok:true,rejected:true});
  }
  const room=await env.DB.prepare("SELECT state_json,version,status FROM domino_rooms WHERE code=?").bind(invite.room_code).first();
  if(!room)return json({error:"الغرفة انتهت أو تم حذفها."},404);
  let game=JSON.parse(room.state_json);
  if(invite.status==="accepted"&&game.players.some(p=>p.id===actorId))return json({ok:true,code:invite.room_code,state:dominoView(game,actorId),version:room.version});
  if(invite.status!=="pending")return json({error:"الدعوة انتهت بالفعل."},409);
  if(room.status!=="waiting"||game.status!=="waiting")return json({error:"المباراة بدأت بالفعل."},409);
  if(game.players.some(p=>p.id===actorId))return json({ok:true,code:invite.room_code,state:dominoView(game,actorId),version:room.version});
  if(game.players.length>=game.playerCount)return json({error:"الغرفة اكتملت بالفعل."},409);
  if(Array.isArray(game.invitedIds)&&game.invitedIds.length&&!game.invitedIds.some(id=>String(id)===actorId||(actorId!=="admin"&&Number(id)===Number(actorId))))return json({error:"هذه الدعوة ليست مخصصة لحسابك."},403);
  const seat=[0,1,2,3].find(n=>!game.players.some(p=>p.seat===n));
  const team=game.mode==="teams"?null:seat;
  game.players.push({id:actorId,name:actorName,seat,team});
  const started=dominoStartReady(game);
  const nextStatus=started?"playing":"waiting";
  const changed=await env.DB.prepare("UPDATE domino_rooms SET state_json=?,status=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE code=? AND version=? AND status='waiting'").bind(JSON.stringify(game),nextStatus,invite.room_code,room.version).run();
  if(!changed.meta?.changes)return json({error:"الغرفة اتغيرت من جهاز آخر؛ حدّث وجرب تاني."},409);
  await env.DB.prepare("UPDATE domino_invites SET status='accepted',responded_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(inviteId).run();
  if(started){
   await env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE room_code=? AND status='pending'").bind(invite.room_code).run();
   for(const player of game.players)await pushToRecipient(env.DB,env,player.id==="admin"?"admin":"employee",player.id==="admin"?null:Number(player.id),"بدأت مباراة الدومينو 🎲","اكتمل عدد اللاعبين وبدأت المباراة. اضغط للدخول مباشرة.","domino-room-started","/?dominoRoom="+invite.room_code);
  }else{
   await pushToRecipient(env.DB,env,game.hostId==="admin"?"admin":"employee",game.hostId==="admin"?null:Number(game.hostId),"انضم لاعب لغرفة الدومينو",""+actorName+" قبل الدعوة. ننتظر بقية اللاعبين.","domino-room-joined","/?dominoRoom="+invite.room_code);
  }
  return json({ok:true,code:invite.room_code,state:dominoView(game,actorId),version:room.version+1});
 }
 if(request.method==="POST"&&path==="/api/domino/rooms"){
  const input=await body(request),count=Number(input.playerCount),mode=input.mode==="teams"?"teams":"individual";
  if(![2,3,4].includes(count))return json({error:"اختار لاعبين أو ثلاثة أو أربعة لاعبين."},400);
  if(count!==4&&mode==="teams")return json({error:"نظام الفرق يحتاج أربعة لاعبين."},400);
  let inviteIds=Array.isArray(input.inviteIds)?[...new Set(input.inviteIds.map(id=>String(id)).filter(id=>id!==actorId&&(id==="admin"||/^\d+$/.test(id)&&Number(id)>0)))].slice(0,count-1):[];
  const employeeInviteIds=inviteIds.filter(id=>id!=="admin").map(Number);
  if(employeeInviteIds.length){
   const marks=employeeInviteIds.map(()=>"?").join(",");
   const selected=await env.DB.prepare("SELECT id,name FROM employees WHERE active=1 AND frozen=0 AND id IN ("+marks+")").bind(...employeeInviteIds).all();
   const valid=new Set((selected.results||[]).map(p=>String(p.id)));
   inviteIds=inviteIds.filter(id=>id==="admin"||valid.has(id));
  }
  const code=dominoCode();
  const state={code,hostId:actorId,hostName:actorName,playerCount:count,mode,invitedIds:inviteIds,players:[{id:actorId,name:actorName,seat:0,team:mode==="teams"?null:0}],status:"waiting",matchScores:{},createdAt:Date.now()};
  await env.DB.prepare("INSERT INTO domino_rooms(code,host_id,state_json,version,status) VALUES(?,?,?,1,'waiting')").bind(code,actorId,JSON.stringify(state)).run();
  const inviteIdsCreated=[];
  for(const invitedId of inviteIds){
   const recipientRole=invitedId==="admin"?"admin":"employee";
   const recipientEmployeeId=invitedId==="admin"?null:Number(invitedId);
   const employee=invitedId==="admin"?null:await env.DB.prepare("SELECT name FROM employees WHERE id=?").bind(recipientEmployeeId).first();
   const created=await env.DB.prepare("INSERT INTO domino_invites(room_code,from_player_id,from_name,to_player_id) VALUES(?,?,?,?)").bind(code,actorId,actorName,invitedId).run();
   const inviteId=Number(created.meta?.last_row_id||0);inviteIdsCreated.push(inviteId);
   await pushToRecipient(env.DB,env,recipientRole,recipientEmployeeId,"دعوة غرفة دومينو 🎲",actorName+" اختارك للانضمام إلى غرفة دومينو. اضغط للدخول مباشرة.","domino-room-invite","/?dominoInvite="+inviteId);
  }
  return json({ok:true,code,state,invitedCount:inviteIdsCreated.length});
 }
 const match=path.match(/^\/api\/domino\/rooms\/([A-Z0-9]{6})(?:\/(join|start|action|timeout|leave|team|finish))?$/);
 if(match){
  const code=match[1],op=match[2]||"get";
  const row=await env.DB.prepare("SELECT state_json,version,status FROM domino_rooms WHERE code=?").bind(code).first();
  if(!row)return json({error:"الغرفة غير موجودة أو انتهت."},404);
  const game=JSON.parse(row.state_json);
  if(op==="get")return json({state:dominoView(game,actorId),version:row.version});
  if(request.method!=="POST")return json({error:"طريقة الطلب غير مدعومة."},405);
  if(op==="join"){
   if(game.players.some(p=>p.id===actorId))return json({state:dominoView(game,actorId),version:row.version});
   if(game.status!=="waiting")return json({error:"المباراة بدأت بالفعل."},409);
   if(game.players.length>=game.playerCount)return json({error:"الغرفة مكتملة."},409);
   if(game.invitedIds.length&&!game.invitedIds.some(id=>String(id)===actorId||(actorId!=="admin"&&Number(id)===Number(actorId)))){const pendingInvites=game.invitedIds.filter(id=>!game.players.some(p=>String(p.id)===String(id))).length;if(game.players.length>=game.playerCount-pendingInvites)return json({error:"المقاعد المفتوحة اكتملت؛ مستني المدعوين."},403);}
   const usedSeats=game.players.map(p=>p.seat),seat=[0,1,2,3].find(n=>!usedSeats.includes(n)),team=game.mode==="teams"?null:seat;
   game.players.push({id:actorId,name:actorName,seat,team});
   const started=dominoStartReady(game);
   const nextStatus=started?"playing":"waiting";
   const upd=await env.DB.prepare("UPDATE domino_rooms SET state_json=?,status=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE code=? AND version=? AND status='waiting'").bind(JSON.stringify(game),nextStatus,code,row.version).run();
   if(!upd.meta?.changes)return json({error:"الغرفة اتغيرت، حدّث وجرب تاني."},409);
   if(started){await env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE room_code=? AND status='pending'").bind(code).run();for(const player of game.players)await pushToRecipient(env.DB,env,player.id==="admin"?"admin":"employee",player.id==="admin"?null:Number(player.id),"بدأت مباراة الدومينو 🎲","اكتمل عدد اللاعبين وبدأت المباراة. اضغط للدخول مباشرة.","domino-room-started","/?dominoRoom="+code);}
   return json({state:dominoView(game,actorId),version:row.version+1});
  }
  if(op==="leave"){
   if(!game.players.some(p=>p.id===actorId))return json({error:"أنت مش لاعب في الغرفة."},403);
   if(game.status==="playing"){
    game.status="abandoned";game.endedBy=actorName;game.endedAt=Date.now();
    await env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE room_code=? AND status='pending'").bind(code).run();
    await env.DB.prepare("DELETE FROM domino_rooms WHERE code=?").bind(code).run();
    return json({ok:true,ended:true});
   }
   if(game.hostId===actorId){
    await env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE room_code=? AND status='pending'").bind(code).run();
    await env.DB.prepare("DELETE FROM domino_rooms WHERE code=?").bind(code).run();
    return json({ok:true,deleted:true});
   }
   game.players=game.players.filter(p=>p.id!==actorId);
   if(game.mode==="teams"){
    const used=[];
    for(const p of game.players){const seats=p.team===0?[0,2]:p.team===1?[1,3]:[0,1,2,3];let seat=seats.includes(p.seat)&&!used.includes(p.seat)?p.seat:seats.find(n=>!used.includes(n));if(seat===undefined)seat=[0,1,2,3].find(n=>!used.includes(n));p.seat=seat;used.push(seat);}
   }else game.players.forEach((p,i)=>{p.seat=i;p.team=i;});
   if(!game.players.length){await env.DB.prepare("DELETE FROM domino_rooms WHERE code=?").bind(code).run();return json({ok:true,deleted:true});}
   const changed=await env.DB.prepare("UPDATE domino_rooms SET state_json=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE code=? AND version=? AND status='waiting'").bind(JSON.stringify(game),code,row.version).run();
   if(!changed.meta?.changes)return json({error:"الغرفة اتغيرت، حدّث وجرب تاني."},409);
   return json({state:dominoView(game,actorId),version:row.version+1});
  }
  if(op==="finish"){
   if(game.status!=="playing")return json({error:"لا توجد مباراة جارية لإنهائها."},409);
   if(game.hostId!==actorId)return json({error:"منشئ الغرفة فقط يمكنه إنهاء المباراة."},403);
   await env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE room_code=? AND status='pending'").bind(code).run();
   await env.DB.prepare("DELETE FROM domino_rooms WHERE code=?").bind(code).run();
   return json({ok:true,ended:true});
  }
  if(op==="team"){
   if(game.status!=="waiting")return json({error:"اختيار الفريق متاح قبل بداية المباراة فقط."},409);
   const player=game.players.find(p=>p.id===actorId);if(!player||game.mode!=="teams")return json({error:"اختيار الفريق غير متاح."},403);
   const input=await body(request),team=Number(input.team);if(![0,1].includes(team))return json({error:"اختار فريق صحيح."},400);
   if(game.players.filter(p=>p.team===team&&p.id!==actorId).length>=2)return json({error:"الفريق اكتمل بالفعل."},409);
   player.team=team;dominoArrangeTeamSeats(game);
   if(game.players.length===game.playerCount&&[0,1].every(t=>game.players.filter(p=>p.team===t).length===2))dominoStartReady(game);
  }
  if(op==="start"){
   if(game.hostId!==actorId)return json({error:"منشئ الغرفة فقط يبدأ المباراة."},403);
   if(game.status!=="waiting")return json({error:"المباراة بدأت بالفعل."},409);
   if(game.players.length!==game.playerCount)return json({error:"مستني اكتمال عدد اللاعبين."},409);
   if(game.mode==="teams"&&(game.playerCount!==4||[0,1].some(t=>game.players.filter(p=>p.team===t).length!==2)))return json({error:"لازم كل فريق يختار لاعبين قبل البداية."},400);
   dominoStartReady(game);
  }
  if(op==="action"||op==="timeout"){
   const timedOut=op==="timeout";
   if(game.status!=="playing")return json({error:"المباراة ليست جارية."},409);
   let player,actingPlayerId=actorId,input;
   if(timedOut){
    if(!game.players.some(p=>p.id===actorId))return json({error:"أنت مش لاعب في الغرفة."},403);
    if(!game.turnStartedAt)game.turnStartedAt=Date.now();
    if(Date.now()-Number(game.turnStartedAt)<60000)return json({error:"لسه وقت الدور ما انتهيش."},409);
    player=game.players[game.turn];if(!player)return json({error:"الدور الحالي غير معروف."},409);
    actingPlayerId=player.id;actorName=player.name;
    const choice=dominoLegalMoves(game,actingPlayerId)[0];
    if(!choice){dominoPrepareTurn(game);game.lastMove={name:actorName,type:"auto-pass",at:Date.now()};}
    else input={type:"auto-play",tileId:choice.tile.id,side:choice.side};
   }else{
    player=game.players.find(p=>p.id===actorId);
    if(!player||player.seat!==game.turn)return json({error:"مش دورك حاليًا."},403);
    input=await body(request);
   }
   if(input){
    const hand=game.hands[actingPlayerId]||[];
    if(input.type==="draw"){
     if(game.board.length===0||hand.some(t=>t.a===game.board[0].left||t.b===game.board[0].left||t.a===game.board[game.board.length-1].right||t.b===game.board[game.board.length-1].right))return json({error:"عندك حجر ينفع تلعبه؛ العب قبل السحب."},400);
     if(!game.stock.length)return json({error:"مفيش أحجار للسحب."},400);
     hand.push(game.stock.pop());game.hands[actingPlayerId]=hand;
    }else if(input.type==="pass"){
     if(game.stock.length)return json({error:"اسحب حجر الأول؛ لسه فيه أحجار في السحب."},400);
     if(hand.some(t=>game.board.length===0||t.a===game.board[0].left||t.b===game.board[0].left||t.a===game.board[game.board.length-1].right||t.b===game.board[game.board.length-1].right))return json({error:"عندك حجر ينفع تلعبه؛ مينفعش تعدّي."},400);
     game.passes++;if(game.passes>=game.players.length){dominoCompleteHand(game);game.passes=0;}else dominoNext(game);
    }else if(input.type==="play"||input.type==="auto-play"){
     const tile=hand.find(t=>t.id===input.tileId);if(!tile)return json({error:"الحجر ده مش معاك."},400);
     const side=input.side==="left"?"left":"right";
     if(game.board.length===0&&game.requiredOpeningTile&&tile.id!==game.requiredOpeningTile)return json({error:"لازم تبدأ الجولة بحجر الافتتاح الأعلى."},400);
     if(game.board.length===0){game.board.push({left:tile.a,right:tile.b,tile:{...tile},by:actingPlayerId});game.requiredOpeningTile=null;}
     else if(side==="left"){
      const edge=game.board[0].left;if(tile.b===edge)game.board.unshift({left:tile.a,right:tile.b,tile:{...tile},by:actingPlayerId});else if(tile.a===edge)game.board.unshift({left:tile.b,right:tile.a,tile:{a:tile.b,b:tile.a,id:tile.id},by:actingPlayerId});else return json({error:"الحجر مش راكب على الطرف الشمال."},400);
     }else{
      const edge=game.board[game.board.length-1].right;if(tile.a===edge)game.board.push({left:tile.a,right:tile.b,tile:{...tile},by:actingPlayerId});else if(tile.b===edge)game.board.push({left:tile.b,right:tile.a,tile:{a:tile.b,b:tile.a,id:tile.id},by:actingPlayerId});else return json({error:"الحجر مش راكب على الطرف اليمين."},400);
     }
     game.hands[actingPlayerId]=hand.filter(t=>t.id!==tile.id);game.passes=0;
     if(!game.hands[actingPlayerId].length)dominoCompleteHand(game,actingPlayerId);else dominoNext(game);
    }else return json({error:"الحركة غير معروفة."},400);
   }
   if(game.status==="playing")dominoPrepareTurn(game);
   if(input)game.lastMove={name:actorName,type:input.type,at:Date.now()};
  }
  const status=game.status;
  const upd=await env.DB.prepare("UPDATE domino_rooms SET state_json=?,status=?,version=version+1,updated_at=CURRENT_TIMESTAMP WHERE code=? AND version=?").bind(JSON.stringify(game),status,code,row.version).run();
  if(!upd.meta?.changes)return json({error:"سبقك لاعب بحركة؛ حدّث اللعبة."},409);
  if(op==="team"&&game.status==="playing"){for(const player of game.players)await pushToRecipient(env.DB,env,player.id==="admin"?"admin":"employee",player.id==="admin"?null:Number(player.id),"بدأت مباراة الدومينو 🎲","اكتمل اختيار الفريقين وبدأت المباراة. اضغط للدخول مباشرة.","domino-room-started","/?dominoRoom="+code);}
  if(game.status==="finished"&&!game.awarded){
    game.awarded=true;
    const winners=game.mode==="teams"?game.players.filter(p=>game.winner.includes(p.name)):game.players.filter(p=>p.name===game.winner);
    const month=new Intl.DateTimeFormat("en-CA",{timeZone:"Africa/Cairo",year:"numeric",month:"2-digit"}).format(new Date());
    const matchId=code+"-"+game.createdAt;
    for(const winner of winners)await env.DB.prepare("INSERT OR IGNORE INTO domino_match_wins(match_id,player_id,employee_name,month_key) VALUES(?,?,?,?)").bind(matchId,String(winner.id),winner.name,month).run();
    await env.DB.prepare("UPDATE domino_invites SET status='rejected',responded_at=CURRENT_TIMESTAMP WHERE room_code=? AND status='pending'").bind(code).run();
    await env.DB.prepare("DELETE FROM domino_rooms WHERE code=?").bind(code).run();
    return json({state:dominoView(game,actorId),ended:true});
  }
  return json({state:dominoView(game,actorId)});
 }
 return json({error:"طلب دومينو غير معروف."},404);
}

async function handleApi(request, env) {
  const earlyUrl = new URL(request.url);
  if (request.method === "GET" && earlyUrl.pathname === "/api/targets/health") {
    try {
      const data = await readTargets(env, true);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(data.employees)));
      const fingerprint = Array.from(new Uint8Array(digest).slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
      return json({ ok: true, fetchedAt: new Date().toISOString(), sourceUpdatedAt: data.sourceUpdatedAt, employeeCount: data.employees.length, fingerprint });
    } catch (error) {
      return json({ ok: false, error: error?.message || "تعذر فحص مصدر التارجت" }, 502);
    }
  }
  const adminPassword = env.ADMIN_PASSWORD;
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
  } else if ((session?.role === "employee" || session?.role === "target") && session.dayKey !== cairoDay()) {
    // Employee sessions are valid for one Cairo business day only.
    session = null;
  } else if (session?.role === "employee") {
    await ensureEmployeePresence(env.DB);
    const access=await env.DB.prepare("SELECT e.active,e.frozen,x.status FROM employees e LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=? WHERE e.id=?").bind(cairoDay(),session.employeeId).first();
    if(!access || !access.active || access.frozen || (access.status && access.status!=="active")) session=null;
  }
  const adminOnly = () => session?.role === "admin";

  const employeeOnly = () => session?.role === "employee";
  if (path.startsWith("/api/cartels/")) {
    if (!adminOnly()) return json({error:"إدارة الكارتلات متاحة للأدمن فقط."},403);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS cartel_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, material TEXT NOT NULL DEFAULT '', material_color TEXT NOT NULL DEFAULT '', price REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS cartel_units (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES cartel_items(id) ON DELETE CASCADE, unit_no INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','assigned','missing')), employee_id INTEGER REFERENCES employees(id), employee_name TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(item_id,unit_no))").run();
    try { await env.DB.prepare("ALTER TABLE cartel_units ADD COLUMN unit_kind TEXT NOT NULL DEFAULT 'غير محدد'").run(); } catch (_) {}
    try { await env.DB.prepare("ALTER TABLE cartel_units ADD COLUMN source_key TEXT").run(); } catch (_) {}
    await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_cartel_units_source_key ON cartel_units(source_key) WHERE source_key IS NOT NULL").run();
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS cartel_import_batches (batch_key TEXT PRIMARY KEY, source_file TEXT NOT NULL, source_rows INTEGER NOT NULL, leather_units INTEGER NOT NULL, carton_units INTEGER NOT NULL, imported_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)").run();

    if (request.method === "POST" && path === "/api/cartels/import-original") {
      const batchKey="inventory-2026-11-16-v1";
      const done=await env.DB.prepare("SELECT batch_key,source_rows,leather_units,carton_units,imported_at FROM cartel_import_batches WHERE batch_key=?").bind(batchKey).first();
      if(done) return json({ok:true,alreadyImported:true,summary:done});
      if(!env.ASSETS) return json({error:"مصدر ملف الجرد غير متاح."},503);
      const asset=await env.ASSETS.fetch(new Request(new URL("/data/cartel-inventory.csv",request.url)));
      if(!asset.ok) return json({error:"تعذر تحميل ملف الجرد الأصلي."},502);
      const raw=await asset.text();
      const lines=raw.replace(/^\uFEFF/,"").trim().split(/\r?\n/);
      if(lines.length!==345 || lines[0]!=="name,leather_count,carton_count") return json({error:"ملف الجرد لا يطابق النسخة المعتمدة."},422);
      const records=lines.slice(1).map(line=>{const p=line.split(",");return {name:p[0].trim(),leather:Math.max(0,Math.floor(Number(p[1])||0)),carton:Math.max(0,Math.floor(Number(p[2])||0))};});
      const leatherTotal=records.reduce((n,r)=>n+r.leather,0),cartonTotal=records.reduce((n,r)=>n+r.carton,0);
      if(records.length!==344||leatherTotal!==303||cartonTotal!==319) return json({error:"مراجعة أعداد ملف الجرد فشلت؛ لم يتم الاستيراد."},422);
      let inserted=0;
      for(const [rowIndex,r] of records.entries()){
        let item=await env.DB.prepare("SELECT id FROM cartel_items WHERE name=?").bind(r.name).first();
        if(!item){const q=await env.DB.prepare("INSERT INTO cartel_items(name) VALUES(?)").bind(r.name).run();item={id:q.meta.last_row_id};}
        const mx=await env.DB.prepare("SELECT COALESCE(MAX(unit_no),0) AS n FROM cartel_units WHERE item_id=?").bind(item.id).first();
        let unitNo=Number(mx?.n||0);
        const statements=[];
        for(const [kind,count] of [["جلد",r.leather],["كرتون",r.carton]]) for(let i=1;i<=count;i++){
          unitNo++;
          const sourceKey=batchKey+"|"+rowIndex+"|"+r.name+"|"+kind+"|"+i;
          statements.push(env.DB.prepare("INSERT OR IGNORE INTO cartel_units(item_id,unit_no,unit_kind,source_key) VALUES(?,?,?,?)").bind(item.id,unitNo,kind,sourceKey));
        }
        for(let i=0;i<statements.length;i+=80){const result=await env.DB.batch(statements.slice(i,i+80));inserted+=result.filter(x=>Number(x.meta?.changes||0)>0).length;}
      }
      await env.DB.prepare("INSERT INTO cartel_import_batches(batch_key,source_file,source_rows,leather_units,carton_units) VALUES(?,?,?,?,?)").bind(batchKey,"جرد-الكارتلات-16-11.xlsx",427,leatherTotal,cartonTotal).run();
      await audit(env.DB,"admin","cartel_inventory_imported","427 صف · 344 صنف · 303 جلد · 319 كرتون");
      return json({ok:true,items:records.length,sourceRows:427,leather:leatherTotal,carton:cartonTotal,total:leatherTotal+cartonTotal,inserted});
    }

    if (request.method === "GET" && path === "/api/cartels/list") {
      const [items,units,employees]=await Promise.all([
        env.DB.prepare("SELECT * FROM cartel_items ORDER BY name").all(),
        env.DB.prepare("SELECT u.*,e.name AS linked_employee FROM cartel_units u LEFT JOIN employees e ON e.id=u.employee_id ORDER BY u.item_id,u.unit_no").all(),
        env.DB.prepare("SELECT id,name FROM employees WHERE active=1 AND frozen=0 ORDER BY name").all()
      ]);
      return json({items:items.results||[],units:units.results||[],employees:employees.results||[]});
    }
    if (request.method === "POST" && path === "/api/cartels/item") {
      const x=await body(request), name=String(x.name||"").trim();
      if(!name || name.length>180) return json({error:"اكتب اسم الكارتلة."},400);
      const legacy=Math.max(0,Math.min(5000,Math.floor(Number(x.count)||0)));
      const leather=Math.max(0,Math.min(5000,Math.floor(Number(x.leatherCount)||0)));
      const carton=Math.max(0,Math.min(5000,Math.floor(Number(x.cartonCount)||0)));
      const counts=(x.leatherCount!==undefined||x.cartonCount!==undefined)?[{kind:"جلد",count:leather},{kind:"كرتون",count:carton}]:[{kind:"غير محدد",count:legacy}];
      if(counts.reduce((n,v)=>n+v.count,0)>5000) return json({error:"إجمالي العدد لا يزيد عن 5000 قطعة."},400);
      const price=Math.max(0,Math.min(100000000,Number(x.price)||0));
      try {
        const ins=await env.DB.prepare("INSERT INTO cartel_items(name,material,material_color,price) VALUES(?,?,?,?)").bind(name,String(x.material||"").slice(0,100),String(x.color||"").slice(0,80),price).run();
        const id=ins.meta.last_row_id;let unitNo=0;
        const inserts=[];
        for(const group of counts) for(let i=0;i<group.count;i++){unitNo++;inserts.push(env.DB.prepare("INSERT INTO cartel_units(item_id,unit_no,unit_kind) VALUES(?,?,?)").bind(id,unitNo,group.kind));}
        if(inserts.length) await env.DB.batch(inserts);
        await audit(env.DB,"admin","cartel_item_created",name+" · "+unitNo);
        return json({ok:true,id});
      } catch(e){return json({error:"الصنف موجود بالفعل أو تعذر حفظه."},409);}
    }
    if (request.method === "POST" && path === "/api/cartels/update") {
      const x=await body(request), id=Number(x.id);
      if(!Number.isInteger(id)||id<1) return json({error:"الصنف غير صحيح."},400);
      await env.DB.prepare("UPDATE cartel_items SET material=?,material_color=?,price=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(String(x.material||"").slice(0,100),String(x.color||"").slice(0,80),Math.max(0,Number(x.price)||0),id).run();
      return json({ok:true});
    }
    if (request.method === "POST" && path === "/api/cartels/unit") {
      const x=await body(request), itemId=Number(x.itemId), unitId=Number(x.unitId);
      if(x.action==="resize"){
        const target=Math.max(0,Math.min(5000,Math.floor(Number(x.count)||0)));
        const current=await env.DB.prepare("SELECT COUNT(*) AS n,COALESCE(MAX(unit_no),0) AS mx FROM cartel_units WHERE item_id=?").bind(itemId).first();
        const diff=target-Number(current?.n||0);
        if(diff>0){const start=Number(current.mx||0),kind=["جلد","كرتون"].includes(x.unitKind)?x.unitKind:"غير محدد";await env.DB.batch(Array.from({length:diff},(_,i)=>env.DB.prepare("INSERT INTO cartel_units(item_id,unit_no,unit_kind) VALUES(?,?,?)").bind(itemId,start+i+1,kind)));}
        else if(diff<0) return json({error:"تقليل العدد يحتاج تسوية كل قطعة زائدة: عيّنها لموظف أو سجّلها مفقودة أولًا، ثم احذفها من سجل القطع."},409);
        return json({ok:true});
      }
      const unit=await env.DB.prepare("SELECT id FROM cartel_units WHERE id=? AND item_id=?").bind(unitId,itemId).first();
      if(!unit) return json({error:"القطعة غير موجودة."},404);
      if(x.action==="assign"){
        const empId=Number(x.employeeId)||null, manual=String(x.employeeName||"").trim();
        if(!empId&&!manual) return json({error:"اختار موظف أو اكتب اسمه."},400);
        const emp=empId?await env.DB.prepare("SELECT name FROM employees WHERE id=? AND active=1").bind(empId).first():null;
        await env.DB.prepare("UPDATE cartel_units SET status='assigned',employee_id=?,employee_name=? WHERE id=?").bind(emp?empId:null,emp?.name||manual,unitId).run();
      } else if(x.action==="missing") await env.DB.prepare("UPDATE cartel_units SET status='missing',employee_id=NULL,employee_name='',note=? WHERE id=?").bind(String(x.note||"").slice(0,180),unitId).run();
      else if(x.action==="return") await env.DB.prepare("UPDATE cartel_units SET status='available',employee_id=NULL,employee_name='',note='' WHERE id=?").bind(unitId).run();
      else if(x.action==="delete"){
        const row=await env.DB.prepare("SELECT status FROM cartel_units WHERE id=?").bind(unitId).first();
        if(row?.status==="assigned") return json({error:"رجّع القطعة من الموظف للمخزن قبل حذفها."},409);
        await env.DB.prepare("DELETE FROM cartel_units WHERE id=?").bind(unitId).run();
      } else return json({error:"إجراء غير معروف."},400);
      await audit(env.DB,"admin","cartel_unit_"+x.action,"item="+itemId+" unit="+unitId);
      return json({ok:true});
    }
    if (request.method === "POST" && path === "/api/cartels/delete-item") {
      const x=await body(request), id=Number(x.id);
      const used=await env.DB.prepare("SELECT COUNT(*) AS n FROM cartel_units WHERE item_id=? AND status='assigned'").bind(id).first();
      if(Number(used?.n||0)) return json({error:"لا يمكن حذف صنف به قطع مع موظفين."},409);
      await env.DB.prepare("DELETE FROM cartel_items WHERE id=?").bind(id).run();
      return json({ok:true});
    }
    return json({error:"طلب الكارتلات غير معروف."},404);
  }

  if (path.startsWith("/api/domino/")) return await handleDominoApi(request,env,session,path);
  if (path.startsWith("/api/chat/")) return await handleChatApi(request,env,session,(role,employeeId,title,message,tag,targetUrl)=>pushToRecipient(env.DB,env,role,employeeId,title,message,tag,targetUrl));

  if (request.method === "POST" && path === "/api/monitor/errors") {
    const input=await body(request);
    await recordAppError(env.DB,input);
    return json({ok:true},202);
  }
  if (request.method === "GET" && path === "/api/admin/errors") {
    if(!adminOnly()) return json({error:"غير مصرح"},403);
    await ensureAppErrorTables(env.DB);
    const rows=await env.DB.prepare("SELECT id,source,message,page,details,occurrences,first_seen,last_seen FROM app_error_events ORDER BY last_seen DESC LIMIT 100").all();
    return json({errors:rows.results||[]});
  }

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
  if (request.method === "GET" && path === "/api/state") return json(await state(env.DB, session));
  if (request.method === "GET" && path === "/api/targets/debug") return await targetsDebug(env.DB, session, env);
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



  if (request.method === "GET" && path === "/api/invoices") {
    if (!session) return json({error:"سجل الدخول أولًا"},401);
    await ensureInvoiceTables(env.DB);
    if (adminOnly()) {
      const view=url.searchParams.get("view")==="archive" || url.searchParams.get("view")==="reports" ? "archive" : "pending";
      const q=String(url.searchParams.get("q")||"").trim().slice(0,120).replace(/[أإآ]/g,"ا").replace(/[ىي]/g,"ي").replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))), like="%"+q+"%";
      const rows=await env.DB.prepare(view==="archive"
        ? "SELECT * FROM invoice_requests WHERE status='issued' AND (?='' OR REPLACE(REPLACE(REPLACE(customer_name,'أ','ا'),'إ','ا'),'آ','ا') LIKE ? OR phone LIKE ?) ORDER BY issued_at DESC,id DESC"
        : "SELECT * FROM invoice_requests WHERE status IN ('pending','price_approved') AND (?='' OR REPLACE(REPLACE(REPLACE(customer_name,'أ','ا'),'إ','ا'),'آ','ا') LIKE ? OR phone LIKE ?) ORDER BY created_at ASC,id ASC").bind(q,like,like).all();
      const summary=await env.DB.prepare("SELECT COUNT(*) AS count,COALESCE(SUM(price*(1-discount_percent/100)),0) AS total FROM invoice_requests WHERE status='issued'").first();
      const byEmployee=await env.DB.prepare("SELECT employee_name,COUNT(*) AS count,COALESCE(SUM(price*(1-discount_percent/100)),0) AS total FROM invoice_requests WHERE status='issued' GROUP BY employee_id,employee_name ORDER BY employee_name COLLATE NOCASE").all();
      return json({rows:rows.results||[],view,summary,byEmployee:byEmployee.results||[]});
    }
    if (!employeeOnly() && session?.role!=="target") return json({error:"غير مسموح"},403);
    const q=String(url.searchParams.get("q")||"").trim().slice(0,120).replace(/[أإآ]/g,"ا").replace(/[ىي]/g,"ي").replace(/[٠-٩]/g,d=>String("٠١٢٣٤٥٦٧٨٩".indexOf(d))), like="%"+q+"%";
    const rows=await env.DB.prepare("SELECT * FROM invoice_requests WHERE employee_id=? AND status<>'deleted' AND (?='' OR REPLACE(REPLACE(REPLACE(customer_name,'أ','ا'),'إ','ا'),'آ','ا') LIKE ? OR phone LIKE ?) ORDER BY id DESC")
      .bind(session.role==="target"?0:session.employeeId,q,like,like).all();
    return json({rows:rows.results||[],view:"employee"});
  }
  if (request.method === "GET" && path === "/api/invoices/audit") {
    if (!adminOnly()) return json({error:"يلزم دخول الأدمن"},401);
    await ensureInvoiceTables(env.DB);
    const rows=await env.DB.prepare("SELECT * FROM invoice_audit ORDER BY id DESC LIMIT 500").all();
    return json({rows:rows.results||[]});
  }
  if (request.method === "POST" && path === "/api/invoices/create") {
    if (!employeeOnly() && session?.role!=="target") return json({error:"سجل الدخول أولًا"},401);
    await ensureInvoiceTables(env.DB);
    const input=await body(request), data=invoiceInputValid(input);
    if(data.error) return json({error:data.error},400);
    const targetMode=session.role==="target";
    const employee=targetMode?{name:"طارق"}:await env.DB.prepare("SELECT name FROM employees WHERE id=? AND active=1 AND frozen=0").bind(session.employeeId).first();
    if(!employee) return json({error:"حساب الموظف غير متاح"},403);
    const employeeId=targetMode?0:session.employeeId;
    const result=await env.DB.prepare("INSERT INTO invoice_requests(employee_id,employee_name,customer_name,phone,items,delivery_type,delivery_details,payment_method,classification,discount_percent,price,notes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(employeeId,employee.name,data.customerName,data.phone,data.items,data.deliveryType,data.deliveryDetails,data.paymentMethod,data.classification,data.discountPercent,data.price,data.notes).run();
    const id=Number(result.meta.last_row_id);
    await invoiceAudit(env.DB,id,targetMode?"target:tarek":"employee:"+session.employeeId,"created",JSON.stringify(data));
    await env.DB.prepare("INSERT INTO notifications(recipient_role,recipient_employee_id,message) VALUES('admin',NULL,?)").bind("طلب فاتورة جديد من "+employee.name+" للعميل "+data.customerName).run();
    await pushToRecipient(env.DB,env,"admin",null,"طلب إصدار فاتورة جديد","طلب جديد من "+employee.name+" للعميل "+data.customerName,"invoice-request").catch(()=>{});
    return json({ok:true,id,message:"تم إرسال طلب إصدار الفاتورة للأدمن."});
  }
  if (request.method === "POST" && path === "/api/admin/invoices/action") {
    if (!adminOnly()) return json({error:"يلزم دخول الأدمن"},401);
    await ensureInvoiceTables(env.DB);
    const input=await body(request), id=Number(input.id), action=String(input.action||"");
    if(!Number.isSafeInteger(id)||id<=0) return json({error:"رقم الطلب غير صحيح"},400);
    const current=await env.DB.prepare("SELECT * FROM invoice_requests WHERE id=? AND status<>'deleted'").bind(id).first();
    if(!current) return json({error:"الطلب غير موجود"},404);
    if(action==="approve_price"){
      if(!["pending","price_approved"].includes(current.status)) return json({error:"لا يمكن اعتماد سعر فاتورة مؤرشفة"},409);
      const price=Number(input.price);
      if(!Number.isFinite(price)||price<0||price>100000000) return json({error:"السعر غير صحيح"},400);
      const changed=Math.abs(price-Number(current.price))>0.00001;
      await env.DB.prepare("UPDATE invoice_requests SET price=?,status='price_approved',price_changed=?,price_approved_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .bind(price,changed?1:current.price_changed,id).run();
      await invoiceAudit(env.DB,id,"admin","price_approved",JSON.stringify({oldPrice:current.price,newPrice:price,changed}));
      await invoiceEmployeeNotice(env.DB,env,current.employee_id,"تم اعتماد سعر الفاتورة",changed
        ?"الأدمن عدّل السعر واعتمده. السعر الجديد: "+price.toLocaleString("en-US")+" جنيه."
        :"تم اعتماد السعر كما هو: "+price.toLocaleString("en-US")+" جنيه.","invoice-price-approved");
      return json({ok:true,message:changed?"تم تعديل السعر واعتماده وإبلاغ الموظف.":"تم اعتماد السعر وإبلاغ الموظف."});
    }
    if(action==="issue"){
      if(current.status!=="price_approved") return json({error:"اعتمد السعر أولًا قبل إصدار الفاتورة."},409);
      const invoiceNumber=current.invoice_number||await makeInvoiceNumber(env.DB);
      await env.DB.prepare("UPDATE invoice_requests SET status='issued',invoice_number=?,issued_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='price_approved'").bind(invoiceNumber,id).run();
      const netPrice=Number(current.price)*(1-Number(current.discount_percent||0)/100);
      await invoiceAudit(env.DB,id,"admin","issued",JSON.stringify({invoiceNumber,customer:current.customer_name,price:current.price,netPrice}));
      await invoiceEmployeeNotice(env.DB,env,current.employee_id,"تم إصدار الفاتورة","تم إصدار الفاتورة رقم "+invoiceNumber+" للعميل "+current.customer_name+" بقيمة بعد الخصم "+netPrice.toLocaleString("en-US")+" جنيه مصري.","invoice-issued");
      return json({ok:true,invoiceNumber,message:"تم إصدار الفاتورة ونقلها للتقارير والأرشيف."});
    }
    if(action==="edit"){
      const data=invoiceInputValid(input);
      if(data.error) return json({error:data.error},400);
      const changed=Math.abs(data.price-Number(current.price))>0.00001;
      const nextStatus=current.status==="issued"?"issued":(changed?"pending":current.status);
      await env.DB.prepare("UPDATE invoice_requests SET customer_name=?,phone=?,items=?,delivery_type=?,delivery_details=?,payment_method=?,classification=?,discount_percent=?,price=?,notes=?,status=?,price_changed=CASE WHEN ? THEN 1 ELSE price_changed END,price_approved_at=CASE WHEN ? THEN NULL ELSE price_approved_at END,updated_at=CURRENT_TIMESTAMP WHERE id=?")
        .bind(data.customerName,data.phone,data.items,data.deliveryType,data.deliveryDetails,data.paymentMethod,data.classification,data.discountPercent,data.price,data.notes,nextStatus,changed?1:0,changed?1:0,id).run();
      await invoiceAudit(env.DB,id,"admin","edited",JSON.stringify({before:current,after:data,priceChanged:changed}));
      if(changed && current.status!=="issued") await invoiceEmployeeNotice(env.DB,env,current.employee_id,"تم تعديل سعر طلب الفاتورة","الأدمن عدّل السعر إلى "+data.price.toLocaleString("en-US")+" جنيه. الطلب عاد للمراجعة قبل الإصدار.","invoice-price-edited");
      return json({ok:true,message:"تم حفظ تعديلات الفاتورة."});
    }
    if(action==="delete"){
      await env.DB.prepare("UPDATE invoice_requests SET status='deleted',deleted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=?").bind(id).run();
      await invoiceAudit(env.DB,id,"admin","deleted",JSON.stringify(current));
      await invoiceEmployeeNotice(env.DB,env,current.employee_id,"تم إلغاء طلب الفاتورة","الأدمن حذف طلب الفاتورة الخاص بالعميل "+current.customer_name+".","invoice-deleted");
      return json({ok:true,message:"تم حذف الفاتورة مع الاحتفاظ بسجل العملية في الأرشيف الرقابي."});
    }
    return json({error:"الإجراء غير معروف"},400);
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
        ? "SELECT e.id AS employee_id,e.name,SUM(CASE WHEN s.result IN ('success','failed') THEN 1 ELSE 0 END) AS turns,SUM(CASE WHEN s.result='success' THEN 1 ELSE 0 END) AS wins,SUM(CASE WHEN s.result='failed' THEN 1 ELSE 0 END) AS losses FROM employees e LEFT JOIN shifts s ON COALESCE(s.assigned_employee_id,s.employee_id)=e.id AND substr(s.day_key,1,7)=? GROUP BY e.id,e.name ORDER BY e.sort_order,e.id"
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
    const savedCredential=await env.DB.prepare("SELECT salt,password_hash FROM admin_credentials WHERE id=1").first();
    const passwordOk=typeof input.password==="string" && input.password.length<=200 && (savedCredential ? constantEqual(await passwordDigest(input.password,savedCredential.salt),savedCredential.password_hash) : input.password===adminPassword);
    if (!passwordOk) {
      return json({ error: "كلمة المرور غير صحيحة" }, 401);
    }
    await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at < datetime('now','-1 day')").run();
    await env.DB.prepare("DELETE FROM login_attempts WHERE ip_hash=?").bind(ipHash).run();
    const activeDay = await env.DB.prepare("SELECT day_key,started_at FROM active_day WHERE id=1").first();
    const token = await makeSession({ role: "admin", dayKey: cairoDay(), dayStartedAt: activeDay.started_at }, env.SESSION_SECRET);
    return json({ ok: true }, 200, { "set-cookie": setCookie(token) });
  }

  if (request.method === "POST" && path === "/api/target/login") {
    let stage="validate";
    try {
      const input=await body(request),pin=String(input.pin||"");
      if(!/^\d{6}$/.test(pin)) return json({error:"أدخل رقم PIN المكوّن من 6 أرقام."},400);

      stage="rate_limit";
      const ip=request.headers.get("CF-Connecting-IP")||"unknown";
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(ip));
      const ipHash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      const attempts=await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip_hash=? AND attempted_at>=datetime('now','-15 minutes')").bind(ipHash).first();
      if(Number(attempts?.n||0)>=5) return json({error:"محاولات PIN كثيرة؛ استنى 15 دقيقة وجرب تاني."},429);

      stage="verify_pin";
      if(!constantEqual(await tarekPinDigest(pin),TAREK_PIN_HASH)){
        await env.DB.prepare("INSERT INTO login_attempts(ip_hash) VALUES(?)").bind(ipHash).run();
        return json({error:"PIN غير صحيح."},401);
      }
      stage="clear_attempts";
      await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at<datetime('now','-1 day')").run();
      await env.DB.prepare("DELETE FROM login_attempts WHERE ip_hash=?").bind(ipHash).run();
      stage="presence";
      await touchTargetPresence(env.DB,true);
      stage="session";
      const token=await makeSession({role:"target",name:"طارق",dayKey:cairoDay()},env.SESSION_SECRET);
      return json({ok:true,name:"طارق"},200,{"set-cookie":setCookie(token)});
    } catch(error) {
      console.error("TAREK_LOGIN_FAILED",stage,error);
      return json({error:"تعذر تسجيل الدخول (TAREK_"+stage+")."},500);
    }
  }

  if (request.method === "POST" && path === "/api/employee/request") {
    if(session?.role==="target") return json({error:"حساب طارق مخصص للتارجت والفواتير فقط ولا يمكنه دخول نظام الأدوار."},403);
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
      await recordEmployeeLoginOrder(env.DB,employeeId);
      await setEmployeeAccessState(env.DB,employeeId,"pending");
      const token=await makeSession({role:"employee",employeeId,dayKey:cairoDay()},env.SESSION_SECRET);
      return json({ok:true,requiresApproval:true},200,{"set-cookie":setCookie(token)});
    }
    if(access && access.status==="pending"){
      // Repair stale pending access states that have no matching admin-visible request.
      const pendingRequest=await env.DB.prepare("SELECT id FROM turn_requests WHERE employee_id=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(employeeId).first();
      if(!pendingRequest){
        await env.DB.prepare("INSERT INTO turn_requests(employee_id) VALUES(?)").bind(employeeId).run();
        await pushToRecipient(env.DB,env,"admin",null,"طلب دخول جديد","موظف لديه حالة انتظار موافقة دون طلب ظاهر؛ تم إنشاء الطلب تلقائيًا.","employee-request");
      }
      const token=await makeSession({role:"employee",employeeId,dayKey:cairoDay()},env.SESSION_SECRET);
      return json({ok:true,requiresApproval:true},200,{"set-cookie":setCookie(token)});
    }
    const pendingClient=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL LIMIT 1").bind(employeeId).first();
    if (pendingClient) return json({error:"لازم تسجل نتيجة العميل الحالي قبل طلب دور جديد"},409);
    const existing = await env.DB.prepare("SELECT r.id,r.status FROM turn_requests r WHERE r.employee_id=? AND (r.status='pending' OR (r.status='approved' AND EXISTS(SELECT 1 FROM shifts s WHERE s.request_id=r.id AND s.resolved_at IS NULL))) ORDER BY r.id DESC LIMIT 1").bind(employeeId).first();
    if (existing) {
      const token=await makeSession({role:"employee",employeeId,dayKey:cairoDay()},env.SESSION_SECRET);
      if(existing.status==="pending"){
        if(access?.status!=="pending"){await recordEmployeeLoginOrder(env.DB,employeeId);await setEmployeeAccessState(env.DB,employeeId,"pending");}
        return json({ok:true,requiresApproval:true},200,{"set-cookie":setCookie(token)});
      }
      await markEmployeeDaySession(env.DB,employeeId);
      await touchEmployeePresence(env.DB,employeeId);
      return json({ok:true,pending:false,alreadyQueued:true},200,{"set-cookie":setCookie(token)});
    }
    const result = await env.DB.prepare("INSERT INTO turn_requests(employee_id) SELECT ? WHERE NOT EXISTS (SELECT 1 FROM turn_requests r WHERE r.employee_id=? AND (r.status='pending' OR (r.status='approved' AND EXISTS(SELECT 1 FROM shifts s WHERE s.request_id=r.id AND s.resolved_at IS NULL))))").bind(employeeId,employeeId).run();
    const token = await makeSession({ role: "employee", employeeId, dayKey: cairoDay() }, env.SESSION_SECRET);
    if (!result.meta.changes) {
      const duplicate = await env.DB.prepare("SELECT id,status FROM turn_requests WHERE employee_id=? AND (status='pending' OR (status='approved' AND EXISTS(SELECT 1 FROM shifts s WHERE s.request_id=turn_requests.id AND s.resolved_at IS NULL))) ORDER BY id DESC LIMIT 1").bind(employeeId).first();
      if(duplicate?.status==="pending"){
        await recordEmployeeLoginOrder(env.DB,employeeId);
        await setEmployeeAccessState(env.DB,employeeId,"pending");
        return json({ok:true,requiresApproval:true},200,{"set-cookie":setCookie(token)});
      }
      await markEmployeeDaySession(env.DB,employeeId);
      await touchEmployeePresence(env.DB,employeeId);
      return json({ok:true,alreadyQueued:true},200,{"set-cookie":setCookie(token)});
    }
    // Record login order, but do not activate the employee until admin approval.
    await recordEmployeeLoginOrder(env.DB,employeeId);
    await setEmployeeAccessState(env.DB,employeeId,"pending");
    await pushToRecipient(env.DB,env,"admin",null,"طلب دخول جديد","موظف طلب تسجيل الدخول إلى بورد توزيع الأدوار","employee-request");
    return json({ok:true,requiresApproval:true,requestId:result.meta.last_row_id},200,{"set-cookie":setCookie(token)});
  }

  if (request.method === "POST" && path === "/api/logout") {
    // Logging out clears only the browser session; attendance and queued turns remain intact.
    if(session?.role==="target") await touchTargetPresence(env.DB,false);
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
        // Rejection revokes any session issued with the request and removes today's attendance.
        await setEmployeeAccessState(env.DB,requestRow.employee_id,"forced_out");
        await env.DB.batch([
          env.DB.prepare("DELETE FROM employee_presence WHERE employee_id=?").bind(requestRow.employee_id),
          env.DB.prepare("DELETE FROM employee_day_sessions WHERE employee_id=? AND day_key=?").bind(requestRow.employee_id,cairoDay()),
          env.DB.prepare("UPDATE shifts SET result='skipped',resolved_at=CURRENT_TIMESTAMP WHERE request_id=? AND received_at IS NULL AND resolved_at IS NULL").bind(id)
        ]);
      }
      return json({ ok: true });
    }
    if (path === "/api/admin/notify-current") {
      const current=await env.DB.prepare("SELECT COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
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
      let current=await env.DB.prepare("SELECT s.id,s.employee_id,s.request_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if (!employee || !employee.active || employee.frozen) return json({error:"الموظف غير متاح للتخصيص"},409);
      if (!attendance || (access && access.status !== "active")) return json({error:"الموظف لازم يسجل دخوله وينتظر اعتماد الأدمن قبل تخصيص دور له"},409);
      if (pendingClient) return json({error:"الموظف عنده عميل سابق لازم يسجل نتيجته الأول"},409);
      if (!current) {
        await env.DB.prepare("INSERT INTO shifts(employee_id,started_at,day_key) VALUES(?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),(SELECT day_key FROM active_day WHERE id=1))").bind(employeeId).run();
        current=await env.DB.prepare("SELECT s.id,s.employee_id,s.request_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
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
      const current=await env.DB.prepare("SELECT s.id,s.assignment_status FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if (!current || current.assignment_status!=="pending") return json({error:"الدور الحالي مش عليه تخصيص معلق"},409);
      await env.DB.prepare("UPDATE shifts SET assigned_employee_id=NULL,assignment_status='none',assigned_at=NULL,accepted_at=NULL WHERE id=?").bind(current.id).run();
      await audit(env.DB,"admin","cancel_assignment",current.id);
      return json({ok:true});
    }
    if (path === "/api/admin/advance") {
      const current=await env.DB.prepare("SELECT s.id,s.request_id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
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
      // A manual day reset can happen without the Cairo date changing. Explicitly
      // invalidate every employee session that has logged in during this day,
      // just like the dedicated force-logout action, while preserving attendance
      // history in employee_day_sessions and the shifts archive.
      await ensureEmployeePresence(env.DB);
      const loggedIn=await env.DB.prepare(
        "SELECT DISTINCT e.id,e.name FROM employees e JOIN employee_day_sessions d ON d.employee_id=e.id AND d.day_key=? LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=d.day_key WHERE e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') ORDER BY e.sort_order,e.id"
      ).bind(day).all();
      const operations=[
        env.DB.prepare("UPDATE shifts SET result='skipped',resolved_at=CURRENT_TIMESTAMP WHERE resolved_at IS NULL AND received_at IS NULL"),
        env.DB.prepare("UPDATE turn_requests SET status='cancelled',reviewed_at=CURRENT_TIMESTAMP WHERE status IN ('pending','approved')"),
        env.DB.prepare("UPDATE active_day SET day_key=?,started_at=CURRENT_TIMESTAMP,started_by='admin' WHERE id=1").bind(day),
        env.DB.prepare("UPDATE employees SET turns=0"),
        env.DB.prepare("DELETE FROM employee_presence")
      ];
      for(const employee of (loggedIn.results||[])){
        operations.push(
          env.DB.prepare("INSERT INTO employee_access_state(employee_id,day_key,status,updated_at) VALUES(?,?,'forced_out',CURRENT_TIMESTAMP) ON CONFLICT(employee_id) DO UPDATE SET day_key=excluded.day_key,status='forced_out',updated_at=CURRENT_TIMESTAMP").bind(employee.id,day)
        );
      }
      await env.DB.batch(operations);
      await ensureCurrentTurn(env.DB);
      await audit(env.DB,"admin","day_started",day);
      await audit(env.DB,"admin","day_reset_forced_logout",(loggedIn.results||[]).length);
      return json({ok:true,day,loggedOut:(loggedIn.results||[]).length});
    }
    if (path === "/api/admin/resolve-client") {
      const shiftId=Number(input.shiftId);
      const result=input.result;
      if (!Number.isSafeInteger(shiftId) || !["success","failed"].includes(result)) return json({error:"بيانات القرار غير صحيحة"},400);
      const client=await env.DB.prepare("SELECT id,COALESCE(assigned_employee_id,employee_id) AS employee_id,request_id FROM shifts WHERE id=? AND received_at IS NOT NULL AND resolved_at IS NULL").bind(shiftId).first();
      if (!client) return json({error:"العميل اتسجلت نتيجته بالفعل أو غير موجود"},409);
      const updated=await env.DB.prepare("UPDATE shifts SET result=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND received_at IS NOT NULL AND resolved_at IS NULL").bind(result,shiftId).run();
      if (!updated.meta.changes) return json({error:"العميل اتسجلت نتيجته بالفعل"},409);
      await env.DB.prepare("UPDATE employee_turn_counter_overrides SET turns=turns+1,updated_at=CURRENT_TIMESTAMP WHERE employee_id=? AND day_key=(SELECT day_key FROM active_day WHERE id=1)").bind(client.employee_id).run();
      await env.DB.prepare("UPDATE employees SET turns=turns+1 WHERE id=?").bind(client.employee_id).run();
      if(client.request_id) await env.DB.prepare("INSERT INTO shifts(employee_id,request_id,started_at,day_key) SELECT ?,?,CURRENT_TIMESTAMP,day_key FROM active_day WHERE id=1 AND EXISTS(SELECT 1 FROM turn_requests WHERE id=? AND employee_id=? AND status='approved') AND NOT EXISTS(SELECT 1 FROM shifts p WHERE p.employee_id=? AND p.received_at IS NOT NULL AND p.resolved_at IS NULL)").bind(client.employee_id,client.request_id,client.request_id,client.employee_id,client.employee_id).run();
      await audit(env.DB,"admin","resolve_client",result+":"+shiftId+":"+client.employee_id);
       await pushNextQueuedEmployee(env.DB,env);
             return json({ok:true});
    }
    if (path === "/api/admin/resolve") {
      const result = input.result;
      if (!["success", "failed", "skipped", "counted"].includes(result)) return json({ error: "نتيجة غير صحيحة" }, 400);
      const current = await env.DB.prepare("SELECT s.id,s.request_id,COALESCE(s.assigned_employee_id,s.employee_id) AS employee_id FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
      if (!current) return json({ error: "مفيش دور مفتوح" }, 409);
      const finalized=await env.DB.prepare("UPDATE shifts SET result=?,resolved_at=CURRENT_TIMESTAMP WHERE id=? AND received_at IS NULL AND resolved_at IS NULL").bind(result === "counted" ? "success" : result,current.id).run();
      if(!finalized.meta.changes)return json({error:"الدور اتسجلت نتيجته بالفعل؛ حدّث الصفحة"},409);
      if (result !== "skipped") {
        await env.DB.prepare("UPDATE employee_turn_counter_overrides SET turns=turns+1,updated_at=CURRENT_TIMESTAMP WHERE employee_id=? AND day_key=(SELECT day_key FROM active_day WHERE id=1)").bind(current.employee_id).run();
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
        const roster=(await env.DB.prepare("SELECT id,name FROM employees").all()).results||[];
        const duplicate=roster.find(row=>targetName(row.name)===targetName(name));
        if(duplicate) return json({error:"الاسم موجود بالفعل حتى لو اختلفت الهمزة أو طريقة الكتابة.",duplicateEmployeeId:duplicate.id},409);
        const max = await env.DB.prepare("SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM employees").first();
        try { await env.DB.prepare("INSERT INTO employees(name,sort_order) VALUES(?,?)").bind(name, max.n).run(); }
        catch { return json({ error: "الاسم موجود بالفعل أو غير صالح" }, 409); }
      } else if (input.action === "toggle") {
        if(!Number.isSafeInteger(id)||id<1)return json({error:"رقم الموظف غير صحيح"},400);
        const changed=await env.DB.prepare("UPDATE employees SET active=CASE WHEN COALESCE(active,1)=1 THEN 0 ELSE 1 END WHERE id=?").bind(id).run();
        if(!changed.meta.changes)return json({error:"الموظف غير موجود؛ حدّث الصفحة"},404);
      } else if (input.action === "freeze") {
        if(!Number.isSafeInteger(id)||id<1)return json({error:"رقم الموظف غير صحيح"},400);
        if(typeof input.frozen!=="boolean")return json({error:"حالة التجميد غير صحيحة"},400);
        const changed=await env.DB.prepare("UPDATE employees SET frozen=? WHERE id=?").bind(input.frozen?1:0,id).run();
        if(!changed.meta.changes)return json({error:"الموظف غير موجود؛ حدّث الصفحة"},404);
      } else if (input.action === "turns") {
        const turns = Math.max(0, Math.min(100000, Number(input.turns)));
        if (!Number.isInteger(turns)) return json({ error: "العداد لازم يكون رقم صحيح" }, 400);
        await ensureTurnCounterOverrides(env.DB);
        const day=cairoDay();
        const employee=await env.DB.prepare("SELECT id FROM employees WHERE id=?").bind(id).first();
        if(!employee)return json({error:"الموظف غير موجود؛ حدّث الصفحة"},404);
        await env.DB.prepare("INSERT INTO employee_turn_counter_overrides(employee_id,day_key,turns) VALUES(?,?,?) ON CONFLICT(employee_id,day_key) DO UPDATE SET turns=excluded.turns,updated_at=CURRENT_TIMESTAMP").bind(id,day,turns).run();
        await env.DB.prepare("UPDATE employees SET turns=? WHERE id=?").bind(turns,id).run();
      } else if (input.action === "rename") {
        const name = String(input.name || "").trim().slice(0, 60);
        if (!name) return json({ error: "اكتب الاسم الجديد" }, 400);
        if(targetName(name)==="طارق") return json({error:"طارق مخصص للتارجت فقط ولا يمكن إضافته لترتيب الأدوار"},403);
        const duplicate=await env.DB.prepare("SELECT id FROM employees WHERE id<>?").bind(id).all();
        const duplicateIds=(duplicate.results||[]).map(row=>row.id);
        if(duplicateIds.length){
          const roster=(await env.DB.prepare("SELECT id,name FROM employees WHERE id<>?").bind(id).all()).results||[];
          if(roster.some(row=>targetName(row.name)===targetName(name))) return json({error:"الاسم مستخدم بالفعل حتى لو اختلفت الهمزة أو طريقة الكتابة."},409);
        }
        try { await env.DB.prepare("UPDATE employees SET name=? WHERE id=?").bind(name, id).run(); }
        catch { return json({ error: "الاسم مستخدم بالفعل" }, 409); }
      } else if (input.action === "delete") {
        if(!Number.isSafeInteger(id)||id<1)return json({error:"رقم الموظف غير صحيح"},400);
        const employee=await env.DB.prepare("SELECT id,name FROM employees WHERE id=?").bind(id).first();
        if(!employee)return json({error:"الموظف غير موجود؛ حدّث الصفحة"},404);
        const busy=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL LIMIT 1").bind(id).first();
        if(busy)return json({error:"لا يمكن إزالة الموظف أثناء وجود عميل معه. سجّل نتيجة العميل أولًا."},409);
        const used=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? LIMIT 1").bind(id).first();
        if(!used){
          await env.DB.prepare("DELETE FROM employees WHERE id=?").bind(id).run();
        }else{
          await env.DB.batch([
            env.DB.prepare("UPDATE employees SET active=0,frozen=1 WHERE id=?").bind(id),
            env.DB.prepare("INSERT INTO employee_access_state(employee_id,day_key,status,updated_at) VALUES(?,?,'forced_out',CURRENT_TIMESTAMP) ON CONFLICT(employee_id) DO UPDATE SET day_key=excluded.day_key,status='forced_out',updated_at=CURRENT_TIMESTAMP").bind(id,cairoDay()),
            env.DB.prepare("DELETE FROM employee_presence WHERE employee_id=?").bind(id),
            env.DB.prepare("UPDATE shifts SET result='skipped',resolved_at=CURRENT_TIMESTAMP WHERE COALESCE(assigned_employee_id,employee_id)=? AND resolved_at IS NULL AND received_at IS NULL").bind(id),
            env.DB.prepare("UPDATE turn_requests SET status='cancelled',reviewed_at=CURRENT_TIMESTAMP WHERE employee_id=? AND status IN ('pending','approved')").bind(id)
          ]);
        }
      } else return json({ error: "إجراء غير معروف" }, 400);
      await audit(env.DB, "admin", "employee_" + input.action, id);
      if(input.action==="delete")await pushNextQueuedEmployee(env.DB,env);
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
      if (input.employeeId !== undefined && input.employeeId !== null && input.employeeId !== "") {
        const employeeId=Number(input.employeeId);
        if(!Number.isSafeInteger(employeeId)||employeeId<1)return json({error:"رقم الموظف غير صحيح"},400);
        const employee=await env.DB.prepare("SELECT id FROM employees WHERE id=?").bind(employeeId).first();
        if(!employee)return json({error:"الموظف غير موجود؛ حدّث الصفحة"},404);
        await ensureTurnCounterOverrides(env.DB);
        await env.DB.prepare("INSERT INTO employee_turn_counter_overrides(employee_id,day_key,turns) VALUES(?,?,0) ON CONFLICT(employee_id,day_key) DO UPDATE SET turns=0,updated_at=CURRENT_TIMESTAMP").bind(employeeId,cairoDay()).run();
        await env.DB.prepare("UPDATE employees SET turns=0 WHERE id=?").bind(employeeId).run();
        await audit(env.DB, "admin", "reset_employee_turns", employeeId);
      } else {
        await ensureTurnCounterOverrides(env.DB);
        await env.DB.prepare("INSERT INTO employee_turn_counter_overrides(employee_id,day_key,turns) SELECT id,?,0 FROM employees WHERE 1 ON CONFLICT(employee_id,day_key) DO UPDATE SET turns=0,updated_at=CURRENT_TIMESTAMP").bind(cairoDay()).run();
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
    const openClient=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL LIMIT 1").bind(session.employeeId).first();
    if(openClient)return json({error:"أنت مع عميل حاليًا؛ لا يمكن قبول دور جديد قبل تسجيل نتيجة الصفقة."},409);
    if (!employeeOnly()) return json({error:"يلزم تسجيل دخول الموظف"},401);
    const current=await env.DB.prepare("SELECT s.id,s.employee_id,s.request_id,s.assigned_employee_id,s.assignment_status FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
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
    const openClient=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL LIMIT 1").bind(session.employeeId).first();
    if(!openClient)return json({error:"لا يوجد عميل مستلم يحتاج اعتمادًا حاليًا"},409);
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
    const openClient=await env.DB.prepare("SELECT id FROM shifts WHERE COALESCE(assigned_employee_id,employee_id)=? AND received_at IS NOT NULL AND resolved_at IS NULL LIMIT 1").bind(session.employeeId).first();
    if(openClient) return json({error:"أنت مع عميل حاليًا؛ لازم تسجل نتيجة الصفقة أولًا قبل دخول الدور مرة تانية."},409);
    const current=await env.DB.prepare("SELECT s.id,s.employee_id,s.assigned_employee_id,s.assignment_status FROM shifts s JOIN employees e ON e.id=COALESCE(s.assigned_employee_id,s.employee_id) LEFT JOIN employee_access_state x ON x.employee_id=e.id AND x.day_key=(SELECT day_key FROM active_day WHERE id=1) WHERE s.resolved_at IS NULL AND s.received_at IS NULL AND e.active=1 AND e.frozen=0 AND (x.status IS NULL OR x.status='active') AND NOT EXISTS(SELECT 1 FROM shifts busy WHERE COALESCE(busy.assigned_employee_id,busy.employee_id)=e.id AND busy.received_at IS NOT NULL AND busy.resolved_at IS NULL) ORDER BY e.sort_order ASC,e.id ASC,s.id ASC LIMIT 1").first();
    if (!current || (current.assigned_employee_id && current.assignment_status==="pending") || (current.assigned_employee_id||current.employee_id)!==session.employeeId) return json({error:"مش دورك الحالي أو لم تؤكد التخصيص بعد"},403);
    const updated=await env.DB.prepare("UPDATE shifts SET received_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND received_at IS NULL AND resolved_at IS NULL").bind(current.id).run();
    if (!updated.meta.changes) return json({error:"تم استلام العميل بالفعل"},409);
    // Reserve the employee's next place when the turn is taken, not when the deal result is entered.
    await env.DB.prepare("UPDATE employees SET sort_order=(SELECT COALESCE(MAX(sort_order),0)+1 FROM employees) WHERE id=?").bind(session.employeeId).run();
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
    await env.DB.prepare("UPDATE employee_turn_counter_overrides SET turns=turns+1,updated_at=CURRENT_TIMESTAMP WHERE employee_id=? AND day_key=(SELECT day_key FROM active_day WHERE id=1)").bind(current.employee_id).run();
      await env.DB.prepare("UPDATE employees SET turns=turns+1 WHERE id=?").bind(current.employee_id).run();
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
  "Permissions-Policy": "camera=(), microphone=(self), geolocation=()",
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
      catch (error) {
        try { await recordAppError(env.DB,{source:url.pathname,message:error?.message||"Worker request failed",page:url.pathname,details:"server-side exception"}); } catch {}
        return withSecurityHeaders(json({ error: "حدث خطأ داخلي أثناء تنفيذ الطلب." }, 500));
      }
    }
    if (env.ASSETS) return withSecurityHeaders(await env.ASSETS.fetch(request));
    return withSecurityHeaders(new Response("Naguib Selim Turn Dashboard", { status: 200 }));
  }
};
