const DEFAULT_EMPLOYEES = ["عبدالرحمن", "إبراهيم", "أحمد", "عبدالله", "محمد"];
const COOKIE = "ns_session";
const SESSION_SECONDS = 60 * 60 * 12;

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
  const origin = request.headers.get("Origin");
  if (!origin) return true;
  try { return new URL(origin).host === new URL(request.url).host; } catch { return false; }
}

async function audit(db, actor, action, details = "") {
  await db.prepare("INSERT INTO audit_log(actor, action, details) VALUES(?,?,?)")
    .bind(actor, action, String(details).slice(0, 500)).run();
}

async function ensureSeed(db) {
  const count = await db.prepare("SELECT COUNT(*) AS n FROM employees").first();
  if (count.n === 0) {
    for (let i = 0; i < DEFAULT_EMPLOYEES.length; i++) {
      await db.prepare("INSERT INTO employees(name, sort_order) VALUES(?,?)").bind(DEFAULT_EMPLOYEES[i], i).run();
    }
  }
}

async function state(db, session) {
  const employees = await db.prepare(
    "SELECT id,name,sort_order,turns,active,frozen FROM employees ORDER BY sort_order,id"
  ).all();
  const current = await db.prepare(
    "SELECT s.id,s.employee_id,e.name,s.started_at FROM shifts s JOIN employees e ON e.id=s.employee_id WHERE s.resolved_at IS NULL ORDER BY s.id DESC LIMIT 1"
  ).first();
  const pending = session?.role === "admin"
    ? await db.prepare("SELECT r.id,r.employee_id,e.name,r.created_at FROM turn_requests r JOIN employees e ON e.id=r.employee_id WHERE r.status='pending' ORDER BY r.id").all()
    : null;
  const myRequest = session?.role === "employee"
    ? await db.prepare("SELECT id,status FROM turn_requests WHERE employee_id=? AND status IN ('pending','approved') ORDER BY id DESC LIMIT 1").bind(session.employeeId).first()
    : null;
  const stats = await db.prepare(
    "SELECT employee_id, SUM(CASE WHEN day_key=(SELECT day_key FROM active_day WHERE id=1) AND result='success' THEN 1 ELSE 0 END) AS day_wins, SUM(CASE WHEN day_key=(SELECT day_key FROM active_day WHERE id=1) AND result='failed' THEN 1 ELSE 0 END) AS day_losses, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) AND result='success' THEN 1 ELSE 0 END) AS month_wins, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) AND result='failed' THEN 1 ELSE 0 END) AS month_losses, SUM(CASE WHEN substr(day_key,1,7)=substr((SELECT day_key FROM active_day WHERE id=1),1,7) THEN 1 ELSE 0 END) AS month_turns FROM shifts GROUP BY employee_id"
  ).all();
  return { employees: employees.results, current: current || null, pending: pending?.results || [], myRequest: myRequest || null, stats: stats.results, session: session ? { role: session.role, employeeId: session.employeeId || null } : null };
}

async function handleApi(request, env) {
  // Accept the previously created misspelled secret as a compatibility fallback.
  const adminPassword = env.ADMIN_PASSWORD || env.DMIN_PASSWORD;
  if (!env.DB || !adminPassword || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    return json({ error: "الإعدادات الأساسية غير مكتملة. راجع أسرار Worker وربط قاعدة D1." }, 503);
  }
  if (!sameOrigin(request)) return json({ error: "طلب غير مسموح" }, 403);
  await ensureSeed(env.DB);
  const url = new URL(request.url);
  const path = url.pathname;
  const session = await readSession(request, env.SESSION_SECRET);
  const adminOnly = () => session?.role === "admin";
  const employeeOnly = () => session?.role === "employee";
  if (request.method === "GET" && path === "/api/state") return json(await state(env.DB, session));

  if (request.method === "GET" && path === "/api/admin/archive") {
    if (!adminOnly()) return json({ error: "يلزم دخول الأدمن" }, 401);
    const period = url.searchParams.get("period") === "month" ? "month" : "day";
    const value = url.searchParams.get("date") || "";
    const valid = period === "month" ? /^\d{4}-\d{2}$/.test(value) : /^\d{4}-\d{2}-\d{2}$/.test(value);
    if (!valid) return json({ error: "تاريخ الأرشيف غير صحيح" }, 400);
    const start = period === "month" ? value + "-01" : value;
    const modifier = period === "month" ? "+1 month" : "+1 day";
    const result = await env.DB.prepare(
      "SELECT e.id AS employee_id,e.name,COUNT(s.id) AS turns,SUM(CASE WHEN s.result='success' THEN 1 ELSE 0 END) AS wins,SUM(CASE WHEN s.result='failed' THEN 1 ELSE 0 END) AS losses FROM employees e LEFT JOIN shifts s ON s.employee_id=e.id AND s.started_at >= ? AND s.started_at < date(?, ?) GROUP BY e.id,e.name ORDER BY e.sort_order,e.id"
    ).bind(start,start,modifier).all();
    return json({ period, date: value, rows: result.results });
  }

  if (request.method === "POST" && path === "/api/admin/login") {
    const input = await body(request);
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(ip));
    const ipHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
    const attempts = await env.DB.prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE ip_hash=? AND attempted_at >= datetime('now','-15 minutes')").bind(ipHash).first();
    if (attempts.n >= 5) return json({ error: "محاولات كتير؛ استنى 15 دقيقة وجرب تاني" }, 429);
    if (typeof input.password !== "string" || input.password.length > 200 || input.password !== adminPassword) {
      await env.DB.prepare("INSERT INTO login_attempts(ip_hash) VALUES(?)").bind(ipHash).run();
      return json({ error: "كلمة المرور غير صحيحة" }, 401);
    }
    await env.DB.prepare("DELETE FROM login_attempts WHERE attempted_at < datetime('now','-1 day')").run();
    await env.DB.prepare("DELETE FROM login_attempts WHERE ip_hash=?").bind(ipHash).run();
    const token = await makeSession({ role: "admin" }, env.SESSION_SECRET);
    return json({ ok: true }, 200, { "set-cookie": setCookie(token) });
  }

  if (request.method === "POST" && path === "/api/employee/request") {
    const input = await body(request);
    const employeeId = Number(input.employeeId);
    if (!Number.isSafeInteger(employeeId)) return json({ error: "اختار اسمك من القائمة" }, 400);
    const employee = await env.DB.prepare("SELECT id,active,frozen FROM employees WHERE id=?").bind(employeeId).first();
    if (!employee || !employee.active || employee.frozen) return json({ error: "الموظف غير متاح حاليًا" }, 403);
    const existing = await env.DB.prepare("SELECT id FROM turn_requests WHERE employee_id=? AND status='pending'").bind(employeeId).first();
    if (existing) return json({ ok: true, pending: true });
    const result = await env.DB.prepare("INSERT INTO turn_requests(employee_id) VALUES(?)").bind(employeeId).run();
    const token = await makeSession({ role: "employee", employeeId }, env.SESSION_SECRET);
    return json({ ok: true, requestId: result.meta.last_row_id }, 200, { "set-cookie": setCookie(token) });
  }

  if (request.method === "POST" && path === "/api/logout") return json({ ok: true }, 200, { "set-cookie": clearCookie });

  if (request.method === "POST" && path.startsWith("/api/admin/")) {
    if (!adminOnly()) return json({ error: "يلزم دخول الأدمن" }, 401);
    const input = await body(request);
    if (path === "/api/admin/approve") {
      const id = Number(input.requestId);
      const req = await env.DB.prepare("SELECT r.id,r.employee_id,e.active,e.frozen FROM turn_requests r JOIN employees e ON e.id=r.employee_id WHERE r.id=? AND r.status='pending'").bind(id).first();
      if (!req || !req.active || req.frozen) return json({ error: "الطلب لم يعد متاحًا" }, 409);
      const open = await env.DB.prepare("SELECT id FROM shifts WHERE resolved_at IS NULL LIMIT 1").first();
      if (open) return json({ error: "فيه دور شغال بالفعل؛ اقفل الدور الحالي الأول" }, 409);
      await env.DB.prepare("UPDATE turn_requests SET status='approved',reviewed_at=CURRENT_TIMESTAMP WHERE id=?").bind(id).run();
      await env.DB.prepare("INSERT INTO shifts(employee_id,request_id) VALUES(?,?)").bind(req.employee_id, id).run();
      await audit(env.DB, "admin", "approve", id);
      return json({ ok: true });
    }
    if (path === "/api/admin/reject") {
      await env.DB.prepare("UPDATE turn_requests SET status='rejected',reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").bind(Number(input.requestId)).run();
      return json({ ok: true });
    }
    if (path === "/api/admin/resolve") {
      const result = input.result;
      if (!["success", "failed", "skipped", "counted"].includes(result)) return json({ error: "نتيجة غير صحيحة" }, 400);
      const current = await env.DB.prepare("SELECT id,employee_id FROM shifts WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 1").first();
      if (!current) return json({ error: "مفيش دور مفتوح" }, 409);
      await env.DB.prepare("UPDATE shifts SET result=?,resolved_at=CURRENT_TIMESTAMP WHERE id=?").bind(result === "counted" ? null : result, current.id).run();
      if (result !== "skipped") {
        await env.DB.prepare("UPDATE employees SET turns=turns+1 WHERE id=?").bind(current.employee_id).run();
      }
      const max = await env.DB.prepare("SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM employees").first();
      await env.DB.prepare("UPDATE employees SET sort_order=? WHERE id=?").bind(max.n, current.employee_id).run();
      await audit(env.DB, "admin", "resolve", result + ":" + current.id);
      return json({ ok: true });
    }
    if (path === "/api/admin/employee") {
      const id = Number(input.id);
      if (input.action === "add") {
        const name = String(input.name || "").trim().slice(0, 60);
        if (!name) return json({ error: "اكتب اسم الموظف" }, 400);
        const max = await env.DB.prepare("SELECT COALESCE(MAX(sort_order),-1)+1 AS n FROM employees").first();
        try { await env.DB.prepare("INSERT INTO employees(name,sort_order) VALUES(?,?)").bind(name, max.n).run(); }
        catch { return json({ error: "الاسم موجود بالفعل أو غير صالح" }, 409); }
      } else if (input.action === "toggle") {
        await env.DB.prepare("UPDATE employees SET active=1-active WHERE id=?").bind(id).run();
      } else if (input.action === "freeze") {
        await env.DB.prepare("UPDATE employees SET frozen=1-frozen WHERE id=?").bind(id).run();
      } else if (input.action === "turns") {
        const turns = Math.max(0, Math.min(100000, Number(input.turns)));
        if (!Number.isInteger(turns)) return json({ error: "العداد لازم يكون رقم صحيح" }, 400);
        await env.DB.prepare("UPDATE employees SET turns=? WHERE id=?").bind(turns, id).run();
      } else if (input.action === "rename") {
        const name = String(input.name || "").trim().slice(0, 60);
        if (!name) return json({ error: "اكتب الاسم الجديد" }, 400);
        try { await env.DB.prepare("UPDATE employees SET name=? WHERE id=?").bind(name, id).run(); }
        catch { return json({ error: "الاسم مستخدم بالفعل" }, 409); }
      } else if (input.action === "delete") {
        const used = await env.DB.prepare("SELECT id FROM shifts WHERE employee_id=? LIMIT 1").bind(id).first();
        if (used) return json({ error: "الموظف له سجل سابق؛ عطّله بدل الحذف للحفاظ على الأرشيف" }, 409);
        await env.DB.prepare("DELETE FROM employees WHERE id=?").bind(id).run();
      } else return json({ error: "إجراء غير معروف" }, 400);
      await audit(env.DB, "admin", "employee_" + input.action, id);
      return json({ ok: true });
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
      const expected = existing.results.map(x => x.id).sort((a,b)=>a-b);
      const supplied = input.ids.map(Number).sort((a,b)=>a-b);
      if (expected.length !== supplied.length || expected.some((id,i)=>id!==supplied[i])) return json({ error: "قائمة الموظفين اتغيرت؛ حدّث الصفحة وجرب تاني" }, 409);
      for (let i=0;i<input.ids.length;i++) await env.DB.prepare("UPDATE employees SET sort_order=? WHERE id=?").bind(i,Number(input.ids[i])).run();
      await audit(env.DB, "admin", "reorder", input.ids.join(","));
      return json({ ok: true });
    }
  }

  if (request.method === "POST" && path === "/api/employee/finish") {
    if (!employeeOnly()) return json({ error: "يلزم طلب دور أولًا" }, 401);
    const input = await body(request);
    if (!["success", "failed"].includes(input.result)) return json({ error: "اختار نتيجة الصفقة" }, 400);
    const current = await env.DB.prepare("SELECT id,employee_id,started_at FROM shifts WHERE resolved_at IS NULL ORDER BY id DESC LIMIT 1").first();
    if (!current || current.employee_id !== session.employeeId) return json({ error: "مش دورك الحالي" }, 403);
    const age = Date.now() - new Date(current.started_at).getTime();
    if (age < 15 * 60 * 1000) return json({ error: "لسه بدري؛ سؤال Mans بيظهر بعد 15 دقيقة" }, 409);
    await env.DB.prepare("UPDATE shifts SET result=?,resolved_at=CURRENT_TIMESTAMP WHERE id=?").bind(input.result, current.id).run();
    await env.DB.prepare("UPDATE employees SET turns=turns+1,sort_order=(SELECT COALESCE(MAX(sort_order),0)+1 FROM employees) WHERE id=?").bind(current.employee_id).run();
    return json({ ok: true });
  }

  return json({ error: "المسار غير موجود" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) return handleApi(request, env);
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Naguib Selim Turn Dashboard", { status: 200 });
  }
};
