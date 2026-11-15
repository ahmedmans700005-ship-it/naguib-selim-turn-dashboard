import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext, Script } from "node:vm";
import worker from "../src/worker.js";

const RealDate = globalThis.Date;
let testNow = RealDate.parse("2026-11-14T10:00:00.000Z"); // noon in Cairo
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [testNow])); }
  static now() { return testNow; }
};

function makeDb() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys=ON");
  return {
    raw,
    prepare(sql) {
      let values = [];
      return {
        bind(...args) { values = args; return this; },
        run() {
          const result = raw.prepare(sql).run(...values);
          return { meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } };
        },
        first() { return raw.prepare(sql).get(...values) || null; },
        async all() { return { results: raw.prepare(sql).all(...values) }; }
      };
    },
    batch(statements) {
      raw.exec("BEGIN");
      try {
        const results = statements.map(statement => statement.run());
        raw.exec("COMMIT");
        return results;
      } catch (error) { raw.exec("ROLLBACK"); throw error; }
    }
  };
}

async function setup() {
  const db = makeDb();
  const files = (await readdir(new URL("../migrations/", import.meta.url))).filter(name => name.endsWith(".sql")).sort();
  for (const file of files) db.raw.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  const env = { DB: db, ADMIN_PASSWORD: "local-test-password", SESSION_SECRET: "local-only-test-secret-0123456789abcdef" };
  const origin = "https://local.test";
  async function call(path, { method = "GET", body, cookie } = {}) {
    const headers = { Origin: origin };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (cookie) headers.Cookie = cookie;
    const response = await worker.fetch(new Request(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { response, data: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }
  return { db, env, call };
}

test("public employee ID cannot mint a second session after attendance", async () => {
  const { call } = await setup();
  const state = await call("/api/state");
  const employeeId = state.data.employees[0].id;
  await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const restore = await call("/api/employee/restore", { method: "POST", body: { employeeId } });
  assert.equal(restore.response.status, 401);
  assert.equal(restore.cookie, undefined);
});

test("signed employee session remains valid after reopening the app the same day", async () => {
  const { call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const login = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const reopened = await call("/api/state", { cookie: login.cookie });
  assert.equal(reopened.data.session.role, "employee");
  assert.equal(reopened.data.session.employeeId, employeeId);
});

test("first login joins the bottom of today's roster and later logins follow in turn order", async () => {
  const { db, call } = await setup();
  const before = (await call("/api/state")).data.employees;
  const firstId = before[1].id;
  const secondId = before[0].id;
  const first = await call("/api/employee/request", { method: "POST", body: { employeeId: firstId } });
  const second = await call("/api/employee/request", { method: "POST", body: { employeeId: secondId } });
  const firstOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(firstId).sort_order;
  const secondOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(secondId).sort_order;
  assert.ok(firstOrder > Math.max(...before.map(e => e.sort_order)));
  assert.ok(secondOrder > firstOrder);
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  assert.equal((await call("/api/state", { cookie: admin.cookie })).data.current.employee_id, firstId);
  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
});

test("employee sessions cannot read admin archive or audit data", async () => {
  const { call } = await setup();
  const state = await call("/api/state");
  const employeeId = state.data.employees[0].id;
  const login = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  assert.equal(login.response.status, 200);
  const archive = await call("/api/admin/archive?period=day&date=2026-11-14", { cookie: login.cookie });
  const audit = await call("/api/admin/audit", { cookie: login.cookie });
  assert.equal(archive.response.status, 401);
  assert.equal(audit.response.status, 401);
  assert.equal(login.data.session, undefined);
  const employeeState = await call("/api/state", { cookie: login.cookie });
  assert.equal(employeeState.data.session.role, "employee");
  assert.equal(employeeState.data.employees.length, 1);
  assert.deepEqual(employeeState.data.pending, []);
  assert.equal(employeeState.data.audit, undefined);
});

test("employee state hides another employee's current turn and the attendance total", async () => {
  const { call } = await setup();
  const roster = (await call("/api/state")).data.employees;
  const first = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[0].id } });
  const second = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[1].id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const firstState = await call("/api/state", { cookie: first.cookie });
  const secondState = await call("/api/state", { cookie: second.cookie });
  assert.equal(firstState.data.current?.employee_id, roster[0].id);
  assert.equal(secondState.data.current, null);
  assert.equal(secondState.data.onlineCount, 0);
  assert.equal(secondState.data.employees.length, 1);
});

test("admin can read the daily archive and audit log", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  assert.equal((await call("/api/admin/archive?period=day&date=2026-11-14", { cookie: admin.cookie })).response.status, 200);
  assert.equal((await call("/api/admin/audit", { cookie: admin.cookie })).response.status, 200);
});

test("concurrent approval creates one queued turn, and finish counts it once", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employeeLogin = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const adminLogin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  assert.equal(adminLogin.response.status, 200);
  const adminCookie = adminLogin.cookie;
  const pending = (await call("/api/state", { cookie: adminCookie })).data.pending[0];
  const approvals = await Promise.all([
    call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: adminCookie }),
    call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: adminCookie })
  ]);
  assert.equal(approvals.filter(x => x.response.status === 200).length, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE request_id=?").get(pending.id).n, 1);
  const received = await call("/api/employee/receive-turn", { method: "POST", cookie: employeeLogin.cookie });
  assert.equal(received.response.status, 200);
  db.raw.prepare("UPDATE shifts SET received_at='2026-11-14T09:00:00.000Z' WHERE resolved_at IS NULL AND received_at IS NOT NULL").run();
  const finished = await call("/api/employee/finish", { method: "POST", body: { result: "success" }, cookie: employeeLogin.cookie });
  assert.equal(finished.response.status, 200);
  assert.equal(db.raw.prepare("SELECT turns FROM employees WHERE id=?").get(employeeId).turns, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE result='success'").get().n, 1);
});

test("the next employee gets the turn while the first employee is with a client", async () => {
  const { db, call } = await setup();
  const employees = (await call("/api/state")).data.employees.slice(0, 2);
  const first = await call("/api/employee/request", { method: "POST", body: { employeeId: employees[0].id } });
  const second = await call("/api/employee/request", { method: "POST", body: { employeeId: employees[1].id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const received = await call("/api/employee/receive-turn", { method: "POST", cookie: first.cookie });
  assert.equal(received.response.status, 200);
  const current = await call("/api/state", { cookie: admin.cookie });
  assert.equal(current.data.current.employee_id, employees[1].id);
  assert.equal(current.data.clientDecisionsPending[0].employee_id, employees[0].id);
  db.raw.prepare("UPDATE shifts SET received_at='2026-11-14T09:00:00.000Z' WHERE COALESCE(assigned_employee_id,employee_id)=? AND resolved_at IS NULL AND received_at IS NOT NULL").run(employees[0].id);
  const finish = await call("/api/employee/finish", { method: "POST", body: { result: "failed" }, cookie: first.cookie });
  assert.equal(finish.response.status, 200);
  assert.equal(db.raw.prepare("SELECT turns FROM employees WHERE id=?").get(employees[0].id).turns, 1);
  assert.equal((await call("/api/state", { cookie: admin.cookie })).data.current.employee_id, employees[1].id);
});

test("a pending employee request cannot auto-enter the turn queue before approval", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const before = await call("/api/state", { cookie: admin.cookie });
  assert.equal(before.data.current, null);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE resolved_at IS NULL AND received_at IS NULL").get().n, 0);
  const requestId = before.data.pending[0].id;
  const approved = await call("/api/admin/approve", { method: "POST", body: { requestId }, cookie: admin.cookie });
  assert.equal(approved.response.status, 200);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE resolved_at IS NULL AND received_at IS NULL").get().n, 1);
});

test("reapproving a forced-out employee restores the existing signed session", async () => {
  const { call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const firstRequestId = (await call("/api/state", { cookie: admin.cookie })).data.pending[0].id;
  await call("/api/admin/approve", { method: "POST", body: { requestId: firstRequestId }, cookie: admin.cookie });
  const forced = await call("/api/admin/force-logout", { method: "POST", body: { employeeId }, cookie: admin.cookie });
  assert.equal(forced.response.status, 200);
  const pendingReturn = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  assert.equal(pendingReturn.data.requiresApproval, true);
  const pendingId = (await call("/api/state", { cookie: admin.cookie })).data.pending[0].id;
  const reapproved = await call("/api/admin/approve", { method: "POST", body: { requestId: pendingId }, cookie: admin.cookie });
  assert.equal(reapproved.response.status, 200);
  const restored = await call("/api/state", { cookie: employee.cookie });
  assert.equal(restored.data.session.role, "employee");
});

test("targets fail closed until a private target bridge is configured", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("offline", { status: 503 });
  try {
    const result = await call("/api/targets?refresh=1", { cookie: admin.cookie });
    assert.equal(result.response.status, 502);
    assert.match(result.data.error, /تعذر قراءة شيت التارجت/);
  } finally { globalThis.fetch = originalFetch; }
});

test("employee target access is limited to their row and Tarek remains target-only", async () => {
  const { db, env, call } = await setup();
  const originalFetch = globalThis.fetch;
  const makeRow = name => { const row = Array(21).fill(0); row[0] = name; return row; };
  const targetRows = [[], [], [], Array(8).fill(0), [], [], makeRow("عبدالرحمن"), makeRow("طارق")];
  globalThis.fetch = async () => new Response(JSON.stringify({ data: targetRows }), { headers: { "content-type": "application/json" } });
  try {
    env.TARGETS_API_URL = "https://private.test/targets";
    env.TARGETS_API_TOKEN = "local-test-token";
    await call("/api/state");
    const employeeId = db.raw.prepare("SELECT id FROM employees ORDER BY id LIMIT 1").get().id;
    const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
    const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
    const own = await call("/api/targets?refresh=1", { cookie: employee.cookie });
    assert.equal(own.response.status, 200);
    assert.deepEqual(own.data.employees.map(row => row.name), ["عبدالرحمن"]);
    const all = await call("/api/targets?refresh=1", { cookie: admin.cookie });
    assert.equal(all.response.status, 200);
    assert.ok(all.data.employees.some(row => row.name === "طارق"));
    db.raw.prepare("INSERT INTO employees(name,sort_order) VALUES('طارق',99)").run();
    await call("/api/state", { cookie: admin.cookie }); // Seed routine forces Tarek out of the employee roster.
    const tarekId = db.raw.prepare("SELECT id FROM employees WHERE name='طارق'").get().id;
    const request = await call("/api/employee/request", { method: "POST", body: { employeeId: tarekId } });
    assert.equal(request.response.status, 403);
  } finally { globalThis.fetch = originalFetch; }
});

test("manual assignment requires today's attendance and counts the assigned turn", async () => {
  const { db, call } = await setup();
  const employees = (await call("/api/state")).data.employees;
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const absent = await call("/api/admin/assign", { method: "POST", body: { employeeId: employees[1].id }, cookie: admin.cookie });
  assert.equal(absent.response.status, 409);
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId: employees[1].id } });
  const requestId = (await call("/api/state", { cookie: admin.cookie })).data.pending[0].id;
  await call("/api/admin/approve", { method: "POST", body: { requestId }, cookie: admin.cookie });
  const assigned = await call("/api/admin/assign", { method: "POST", body: { employeeId: employees[0].id }, cookie: admin.cookie });
  assert.equal(assigned.response.status, 409); // No attendance for the requested employee.
  const presentAssign = await call("/api/admin/assign", { method: "POST", body: { employeeId: employees[1].id }, cookie: admin.cookie });
  assert.equal(presentAssign.response.status, 200);
  const counted = await call("/api/admin/resolve", { method: "POST", body: { result: "counted" }, cookie: admin.cookie });
  assert.equal(counted.response.status, 200);
  assert.equal(db.raw.prepare("SELECT turns FROM employees WHERE id=?").get(employees[1].id).turns, 1);
  assert.equal(employee.response.status, 200);
});

test("admin employee controls add, rename, freeze, activate, reorder, and delete", async () => {
  const { db, call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const add = await call("/api/admin/employee", { method: "POST", body: { action: "add", name: "اختبار مؤقت" }, cookie: admin.cookie });
  assert.equal(add.response.status, 200);
  const temporary = db.raw.prepare("SELECT id FROM employees WHERE name=?").get("اختبار مؤقت").id;
  assert.equal((await call("/api/admin/employee", { method: "POST", body: { action: "rename", id: temporary, name: "اسم مؤقت" }, cookie: admin.cookie })).response.status, 200);
  await call("/api/admin/employee", { method: "POST", body: { action: "freeze", id: temporary }, cookie: admin.cookie });
  assert.equal(db.raw.prepare("SELECT frozen FROM employees WHERE id=?").get(temporary).frozen, 1);
  await call("/api/admin/employee", { method: "POST", body: { action: "freeze", id: temporary }, cookie: admin.cookie });
  await call("/api/admin/employee", { method: "POST", body: { action: "toggle", id: temporary }, cookie: admin.cookie });
  assert.equal(db.raw.prepare("SELECT active FROM employees WHERE id=?").get(temporary).active, 0);
  await call("/api/admin/employee", { method: "POST", body: { action: "toggle", id: temporary }, cookie: admin.cookie });
  assert.equal((await call("/api/admin/employee", { method: "POST", body: { action: "delete", id: temporary }, cookie: admin.cookie })).response.status, 200);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employees WHERE id=?").get(temporary).n, 0);
  const employees = db.raw.prepare("SELECT id FROM employees ORDER BY id LIMIT 2").all().map(e => e.id);
  for (const employeeId of employees) await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const ids = employees.reverse();
  assert.equal((await call("/api/admin/reorder", { method: "POST", body: { ids }, cookie: admin.cookie })).response.status, 200);
});

test("admin skip advances without incrementing the skipped employee counter", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const requestId = (await call("/api/state", { cookie: admin.cookie })).data.pending[0].id;
  await call("/api/admin/approve", { method: "POST", body: { requestId }, cookie: admin.cookie });
  const skipped = await call("/api/admin/advance", { method: "POST", body: {}, cookie: admin.cookie });
  assert.equal(skipped.response.status, 200);
  assert.equal(db.raw.prepare("SELECT turns FROM employees WHERE id=?").get(employeeId).turns, 0);
  assert.equal(db.raw.prepare("SELECT result FROM shifts WHERE request_id=?").get(requestId).result, "skipped");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE resolved_at IS NULL AND received_at IS NULL").get().n, 1);
});

test("the Cairo date rollover closes open turns but preserves attendance history", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const requestId = (await call("/api/state", { cookie: admin.cookie })).data.pending[0].id;
  await call("/api/admin/approve", { method: "POST", body: { requestId }, cookie: admin.cookie });
  try {
    testNow = RealDate.parse("2026-11-15T22:00:00.000Z"); // midnight in Cairo on Nov 16
    const state = await call("/api/state", { cookie: employee.cookie });
    assert.equal(db.raw.prepare("SELECT day_key FROM active_day WHERE id=1").get().day_key, "2026-11-16");
    assert.equal(state.data.session, null);
    assert.equal(db.raw.prepare("SELECT result FROM shifts WHERE request_id=?").get(requestId).result, "skipped");
    assert.equal(db.raw.prepare("SELECT status FROM turn_requests WHERE id=?").get(requestId).status, "cancelled");
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employee_day_sessions WHERE employee_id=?").get(employeeId).n, 1);
    const workerSource = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");
    assert.match(workerSource, /باي باي يا بطل 👋/);
    assert.match(workerSource, /اليوم انتهى\.\. نشوفك بكرة تاني!/);
  } finally { testNow = RealDate.parse("2026-11-14T10:00:00.000Z"); }
});

test("dashboard script parses and contains the on-screen ghost animation states", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0);
  for (const match of scripts) new Script(match[1]);
  assert.match(html, /id="ghostStage"/);
  assert.match(html, /class="ghost-smoke/);
  assert.match(html, /@keyframes ghostCelebrate/);
  assert.match(html, /يلا وريني هتعمل إيه يا بطل/);
  assert.match(html, /data-go="merchantVisitsPanel"/);
  assert.match(html, /merchantPanel\.className='card hidden'/);
  assert.match(html, /shell\.classList\.toggle\('merchant-mode',merchantMode\)/);
  assert.match(html, /mvLoginPin/);
});

test("service worker shows a background push and opens the board on click", async () => {
  const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  const listeners = {};
  const shown = [];
  const opened = [];
  const self = {
    addEventListener(name, handler) { listeners[name] = handler; },
    registration: { showNotification: async (title, options) => shown.push({ title, options }) },
    clients: { matchAll: async () => [], openWindow: async url => opened.push(url) }
  };
  runInNewContext(source, { self, URL });
  let pending;
  listeners.push({ data: { json: () => ({ title: "دورك جه", body: "افتح البورد", data: { url: "/" } }) }, waitUntil: value => { pending = value; } });
  await pending;
  assert.equal(shown[0].title, "دورك جه");
  let opening;
  listeners.notificationclick({ notification: { data: { url: "/" }, close() {} }, waitUntil: value => { opening = value; } });
  await opening;
  assert.deepEqual(opened, ["/"]);
});



test("merchant visits has an isolated five-person roster and separate PIN sessions", async () => {
  const { db, call } = await setup();
  await call("/api/state");
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const listed = await call("/api/merchant-visits/staff-list");
  const names = listed.data.staff.map(x => x.display_name);
  assert.deepEqual(names, ["أحمد", "طارق", "عبدالله", "إبراهيم", "عبدالرحمن"]);
  assert.equal(names.includes("محمد"), false);
  const ahmed = listed.data.staff.find(x => x.display_name === "أحمد");
  const tarek = listed.data.staff.find(x => x.display_name === "طارق");
  const originalAhmedId = db.raw.prepare("SELECT id FROM employees WHERE name='أحمد'").get().id;
  assert.equal(db.raw.prepare("SELECT employee_id FROM merchant_staff WHERE normalized_name='احمد'").get().employee_id, originalAhmedId);
  const before = db.raw.prepare("SELECT id,name,active,frozen,turns,sort_order FROM employees ORDER BY id").all();
  for (const staff of [ahmed, tarek]) {
    const pin = await call("/api/admin/merchant-visits/staff-pin", {
      method: "POST", body: { staffId: staff.id, pin: "246810" }, cookie: admin.cookie
    });
    assert.equal(pin.response.status, 200);
  }
  const first = await call("/api/merchant-visits/merchant", {
    method: "POST", body: { name: "تاجر أحمد", phone: "01012345678", staffId: ahmed.id }, cookie: admin.cookie
  });
  const second = await call("/api/merchant-visits/merchant", {
    method: "POST", body: { name: "تاجر طارق", phone: "01187654321", staffId: tarek.id }, cookie: admin.cookie
  });
  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
  const login = await call("/api/merchant-visits/login", {
    method: "POST", body: { name: "احمد", pin: "246810" }
  });
  assert.equal(login.response.status, 200);
  const own = await call("/api/merchant-visits/bootstrap", { cookie: login.cookie });
  assert.deepEqual(own.data.merchants.map(x => x.name), ["تاجر أحمد"]);
  assert.equal(own.data.staff.length, 1);
  assert.equal(own.data.staff[0].display_name, "أحمد");
  const employeeAdded = await call("/api/merchant-visits/merchant", {
    method: "POST", body: { name: "تاجر أضافه أحمد", phone: "01234567890" }, cookie: login.cookie
  });
  assert.equal(employeeAdded.response.status, 200);
  const refreshedOwn = await call("/api/merchant-visits/bootstrap", { cookie: login.cookie });
  assert.equal(refreshedOwn.data.merchants.length, 2);
  assert.equal((await call("/api/merchant-visits/report?from=2026-11-01&to=2026-11-30", { cookie: login.cookie })).response.status, 403);
  assert.equal((await call("/api/merchant-visits/export?kind=visits", { cookie: login.cookie })).response.status, 403);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM merchant_notifications WHERE recipient_role='admin' AND message LIKE '%تاجر جديد%'").get().n, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM notifications WHERE recipient_role='admin'").get().n, 0);
  assert.ok(db.raw.prepare("SELECT COUNT(*) AS n FROM merchant_audit_log").get().n > 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'merchant_%'").get().n, 0);
  assert.equal((await call("/api/admin/merchant-visits/import", { method: "POST", body: { rows: [] }, cookie: login.cookie })).response.status, 401);
  assert.equal((await call("/api/state", { cookie: login.cookie })).data.session, null);
  assert.deepEqual(db.raw.prepare("SELECT id,name,active,frozen,turns,sort_order FROM employees ORDER BY id").all(), before);
});

test("admin cannot record a visit for an inactive or unknown performer", async () => {
  const { db, call } = await setup();
  await call("/api/state");
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const staff = (await call("/api/merchant-visits/staff-list")).data.staff;
  const merchant = await call("/api/merchant-visits/merchant", {
    method: "POST", body: { name: "تاجر اختبار المنفذ", staffId: staff[0].id }, cookie: admin.cookie
  });
  await db.raw.prepare("UPDATE merchant_staff SET active=0 WHERE id=?").run(staff[1].id);
  const inactive = await call("/api/merchant-visits/visit", {
    method: "POST", body: { merchantId: merchant.data.id, status: "completed", performedBy: staff[1].id }, cookie: admin.cookie
  });
  assert.equal(inactive.response.status, 400);
  const unknown = await call("/api/merchant-visits/visit", {
    method: "POST", body: { merchantId: merchant.data.id, status: "completed", performedBy: 999999 }, cookie: admin.cookie
  });
  assert.equal(unknown.response.status, 400);
});

test("merchant transfer preserves historical visit performer and restricts staff views", async () => {
  const { call, db } = await setup();
  await call("/api/state");
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const staff = (await call("/api/merchant-visits/staff-list")).data.staff;
  const ahmed = staff.find(x => x.display_name === "أحمد");
  const tarek = staff.find(x => x.display_name === "طارق");
  for (const person of [ahmed, tarek]) {
    await call("/api/admin/merchant-visits/staff-pin", {
      method: "POST", body: { staffId: person.id, pin: "135790" }, cookie: admin.cookie
    });
  }
  const created = await call("/api/merchant-visits/merchant", {
    method: "POST", body: { name: "تاجر النقل", staffId: ahmed.id }, cookie: admin.cookie
  });
  const ahmedLogin = await call("/api/merchant-visits/login", {
    method: "POST", body: { name: "أحمد", pin: "135790" }
  });
  const visit = await call("/api/merchant-visits/visit", {
    method: "POST", body: { merchantId: created.data.id, status: "completed", result: "تمت الزيارة", visitedAt: "2026-11-14T12:00:00.000Z" }, cookie: ahmedLogin.cookie
  });
  assert.equal(visit.response.status, 200);
  const transfer = await call("/api/admin/merchant-visits/transfer", {
    method: "POST", body: { merchantId: created.data.id, staffId: tarek.id }, cookie: admin.cookie
  });
  assert.equal(transfer.response.status, 200);
  const tarekLogin = await call("/api/merchant-visits/login", {
    method: "POST", body: { name: "طارق", pin: "135790" }
  });
  const tarekView = await call("/api/merchant-visits/bootstrap", { cookie: tarekLogin.cookie });
  assert.equal(tarekView.data.merchants.length, 1);
  assert.equal(tarekView.data.visits.length, 1);
  assert.equal(tarekView.data.visits[0].performed_by, "أحمد");
  const ahmedView = await call("/api/merchant-visits/bootstrap", { cookie: ahmedLogin.cookie });
  assert.equal(ahmedView.data.merchants.length, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM merchant_transfer_log WHERE merchant_id=?").get(created.data.id).n, 1);
  const adminView = await call("/api/merchant-visits/bootstrap", { cookie: admin.cookie });
  assert.equal(adminView.data.visits[0].performed_by, "أحمد");
});

test("merchant PIN login is rate limited after repeated failures", async () => {
  const { call } = await setup();
  await call("/api/state");
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const staff = (await call("/api/merchant-visits/staff-list")).data.staff[0];
  await call("/api/admin/merchant-visits/staff-pin", {
    method: "POST", body: { staffId: staff.id, pin: "987654" }, cookie: admin.cookie
  });
  let last;
  for (let i = 0; i < 5; i++) last = await call("/api/merchant-visits/login", { method: "POST", body: { name: staff.display_name, pin: "000000" } });
  assert.equal(last.response.status, 401);
  const locked = await call("/api/merchant-visits/login", { method: "POST", body: { name: staff.display_name, pin: "987654" } });
  assert.equal(locked.response.status, 429);
});


test("admin merchant and visit CSV imports reject duplicates and feed period reports", async () => {
  const { call } = await setup();
  await call("/api/state");
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const staff = (await call("/api/merchant-visits/staff-list")).data.staff.find(x => x.display_name === "أحمد");
  const merchants = await call("/api/admin/merchant-visits/import", {
    method: "POST",
    body: { rows: [
      { name: "تاجر الاستيراد", phone: "01099887766", staff: "أحمد" },
      { name: "تاجر مكرر", phone: "01099887766", staff: "أحمد" }
    ] },
    cookie: admin.cookie
  });
  assert.equal(merchants.response.status, 200);
  assert.equal(merchants.data.imported, 1);
  assert.equal(merchants.data.skipped, 1);
  const merchant = (await call("/api/merchant-visits/bootstrap", { cookie: admin.cookie })).data.merchants[0];
  const visits = await call("/api/admin/merchant-visits/import-visits", {
    method: "POST",
    body: { rows: [{
      merchant_id: merchant.id,
      staff: "أحمد",
      status: "completed",
      visited_at: "2026-11-14T11:00:00.000Z",
      result: "تمت الزيارة",
      amount: "250"
    }] },
    cookie: admin.cookie
  });
  assert.equal(visits.response.status, 200);
  assert.equal(visits.data.imported, 1);
  const report = await call("/api/merchant-visits/report?from=2026-11-01&to=2026-11-30", { cookie: admin.cookie });
  const row = report.data.rows.find(x => x.staff_id === staff.id);
  assert.equal(row.completed, 1);
});


test("archiving a merchant hides it from staff without deleting its visit history", async () => {
  const { call } = await setup();
  await call("/api/state");
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const staff = (await call("/api/merchant-visits/staff-list")).data.staff.find(x => x.display_name === "أحمد");
  await call("/api/admin/merchant-visits/staff-pin", {
    method: "POST", body: { staffId: staff.id, pin: "654321" }, cookie: admin.cookie
  });
  const merchant = await call("/api/merchant-visits/merchant", {
    method: "POST", body: { name: "تاجر مؤرشف", staffId: staff.id }, cookie: admin.cookie
  });
  const login = await call("/api/merchant-visits/login", {
    method: "POST", body: { name: "أحمد", pin: "654321" }
  });
  await call("/api/merchant-visits/visit", {
    method: "POST", body: { merchantId: merchant.data.id, status: "completed", visitedAt: "2026-11-14T12:00:00.000Z" }, cookie: login.cookie
  });
  const archived = await call("/api/admin/merchant-visits/archive", {
    method: "POST", body: { merchantId: merchant.data.id }, cookie: admin.cookie
  });
  assert.equal(archived.response.status, 200);
  assert.equal((await call("/api/merchant-visits/bootstrap", { cookie: login.cookie })).data.merchants.length, 0);
  const adminView = await call("/api/merchant-visits/bootstrap", { cookie: admin.cookie });
  assert.equal(adminView.data.merchants[0].status, "archived");
  assert.equal(adminView.data.visits.length, 1);
});


test("resetting a merchant staff PIN invalidates the previous module session", async () => {
  const { call } = await setup();
  await call("/api/state");
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const staff = (await call("/api/merchant-visits/staff-list")).data.staff[0];
  await call("/api/admin/merchant-visits/staff-pin", {
    method: "POST", body: { staffId: staff.id, pin: "111222" }, cookie: admin.cookie
  });
  const login = await call("/api/merchant-visits/login", {
    method: "POST", body: { name: staff.display_name, pin: "111222" }
  });
  assert.equal((await call("/api/merchant-visits/bootstrap", { cookie: login.cookie })).response.status, 200);
  await call("/api/admin/merchant-visits/staff-pin", {
    method: "POST", body: { staffId: staff.id, pin: "333444" }, cookie: admin.cookie
  });
  assert.equal((await call("/api/merchant-visits/bootstrap", { cookie: login.cookie })).response.status, 401);
});
