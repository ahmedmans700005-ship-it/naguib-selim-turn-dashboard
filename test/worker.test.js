import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext, Script } from "node:vm";
import worker from "../src/worker.js";
import { handleChatApi } from "../src/chat.js";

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


test("manual start-new-day forces out active employees but preserves attendance and shift archive", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const requestId = (await call("/api/state", { cookie: admin.cookie })).data.pending[0].id;
  await call("/api/admin/approve", { method: "POST", body: { requestId }, cookie: admin.cookie });

  const before = db.raw.prepare("SELECT COUNT(*) AS n FROM employee_day_sessions WHERE employee_id=?").get(employeeId).n;
  assert.equal(before, 1);
  const reset = await call("/api/admin/reset-day", { method: "POST", body: {}, cookie: admin.cookie });
  assert.equal(reset.response.status, 200);
  assert.equal(reset.data.loggedOut, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employee_presence WHERE employee_id=?").get(employeeId).n, 0);
  assert.equal(db.raw.prepare("SELECT status FROM employee_access_state WHERE employee_id=?").get(employeeId).status, "forced_out");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employee_day_sessions WHERE employee_id=?").get(employeeId).n, 1);
  assert.equal(db.raw.prepare("SELECT result FROM shifts WHERE employee_id=? ORDER BY id DESC LIMIT 1").get(employeeId).result, "skipped");
  assert.equal((await call("/api/state", { cookie: employee.cookie })).data.session, null);
  assert.equal((await call("/api/state", { cookie: admin.cookie })).data.session, null, "manual day reset rotates the admin session too");

  const returnRequest = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  assert.equal(returnRequest.response.status, 200);
  assert.equal(returnRequest.data.requiresApproval, true, JSON.stringify(returnRequest.data));
  const adminAgain = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  assert.equal((await call("/api/state", { cookie: adminAgain.cookie })).data.pending.length, 1);
});

test("admin employee reorder arrows submit through exactly one live-roster handler", async () => {
  const html = await readFile(new URL("../public/index.html", import.meta.url), "utf8");
  assert.equal(html.includes("$('employees').onclick="), false, "obsolete second live-arrow handler must stay removed");
  assert.equal(html.includes("if(b.dataset.up||b.dataset.down)return;"), true, "employee admin must leave arrows to the single live-roster handler");
});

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
  assert.equal((await call("/api/state", { cookie: login.cookie })).data.session, null);
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const request = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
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
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const request = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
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
  const repeatedReceive = await call("/api/employee/receive-turn", { method: "POST", cookie: first.cookie });
  assert.equal(repeatedReceive.response.status, 409, "employee cannot receive another turn while their client is unresolved");
  const repeatedAccept = await call("/api/employee/accept-turn", { method: "POST", cookie: first.cookie });
  assert.equal(repeatedAccept.response.status, 409, "employee cannot accept an assignment while their client is unresolved");
  const invalidApproval = await call("/api/employee/request-approval", { method: "POST", cookie: second.cookie });
  assert.equal(invalidApproval.response.status, 409, "employee without an active received client cannot request client approval");
  const repeatedRequest = await call("/api/employee/request", { method: "POST", body: { employeeId: employees[0].id }, cookie: first.cookie });
  assert.equal(repeatedRequest.response.status, 409, "employee cannot rejoin the queue while their client is unresolved");
  const stillNext = await call("/api/state", { cookie: admin.cookie });
  assert.equal(stillNext.data.current.employee_id, employees[1].id, "the next employee keeps the turn while the first has an open client");
  db.raw.prepare("UPDATE shifts SET received_at='2026-11-14T09:00:00.000Z' WHERE COALESCE(assigned_employee_id,employee_id)=? AND resolved_at IS NULL AND received_at IS NOT NULL").run(employees[0].id);
  const finish = await call("/api/employee/finish", { method: "POST", body: { result: "failed" }, cookie: first.cookie });
  assert.equal(finish.response.status, 200);
  assert.equal(db.raw.prepare("SELECT turns FROM employees WHERE id=?").get(employees[0].id).turns, 1);
  const afterDecision = await call("/api/state", { cookie: admin.cookie });
  assert.equal(afterDecision.data.current.employee_id, employees[1].id, "employee returns at the end of the queue only after the decision");
  assert.equal(afterDecision.data.clientDecisionsPending.length, 0);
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
    assert.match(result.data.error, /إعدادات ربط التارجت الخاص غير مكتملة/);
  } finally { globalThis.fetch = originalFetch; }
});

test("public target health check forces a fresh Apps Script fetch without exposing sales figures", async () => {
  const { call, env } = await setup();
  env.TARGETS_API_URL = "https://targets.test/data";
  env.TARGETS_API_TOKEN = "test-token";
  const row = ["أحمد", ...Array(20).fill(0)];
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  let requestedInit = null;
  globalThis.fetch = async (url, init) => {
    requestedUrl = String(url);
    requestedInit = init;
    return new Response(JSON.stringify({ data: [[], [], [], [], [], [], row] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const result = await call("/api/targets/health");
    assert.equal(result.response.status, 200);
    assert.equal(result.data.ok, true);
    assert.equal(result.data.employeeCount, 1);
    assert.equal(result.data.sourceUpdatedAt, null);
    assert.match(requestedUrl, /_ts=/);
    assert.equal(requestedInit.method, "POST");
    assert.equal(requestedInit.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(requestedInit.body), { token: "test-token" });
    assert.equal("employees" in result.data, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("target bridge reads numbered Apps Script columns when published headers are labels", async () => {
  const { call, env } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const makeRow = (name, values = []) => {
    const cells = [name, ...values];
    while (cells.length < 21) cells.push(0);
    return Object.fromEntries(cells.map((value, index) => ["column_" + (index + 1), value]));
  };
  const headers = ["اسم الموظف", "التارجت الاستهلاكي", "التارجت التجاري", "إجمالي التارجت"];
  const rows = [
    makeRow("بيانات شهر نوفمبر"),
    makeRow("ملاحظات"),
    makeRow("أحمد", [100, 200, 300, 50, 60, 110, 400, 250, 150]),
    makeRow("ملاحظة إدارية")
  ];
  env.TARGETS_API_URL = "https://targets.test/data";
  env.TARGETS_API_TOKEN = "test-token";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ headers, rows }), {
    status: 200, headers: { "content-type": "application/json" }
  });
  try {
    const result = await call("/api/targets?refresh=1", { cookie: admin.cookie });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.deepEqual(result.data.employees.map(row => row.name), ["أحمد"]);
    assert.equal(result.data.employees[0].sales.total, 150);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("target cycle indicators are read from the third sheet row and stay sheet-driven", async () => {
  const { call, env } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const metadata = Array(21).fill("");
  metadata[1] = "25";
  metadata[3] = "10%";
  metadata[5] = "18";
  metadata[7] = "7";
  const employeeRow = Array(21).fill(0);
  employeeRow[0] = "أحمد";
  employeeRow[1] = 100;
  employeeRow[2] = 200;
  employeeRow[3] = 300;
  const grandTotalRow = ["الإجمالي الكلي",2350000,1750000,4100000,2585000,1925000,4510000,1173111,655585,1828696,1411889,1269415,2713434,201698,185935,387633,157757,179796,337552,44.6,40.5];
  const rows = [
    ["عنوان الشيت"],
    ["السطر التعريفي"],
    metadata,
    ["ملاحظات"],
    ["ملاحظات إضافية"],
    ["رؤوس جدول الموظفين"],
    employeeRow,
    grandTotalRow
  ];
  env.TARGETS_API_URL = "https://targets.test/data";
  env.TARGETS_API_TOKEN = "test-token";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: rows }), {
    status: 200, headers: { "content-type": "application/json" }
  });
  try {
    const result = await call("/api/targets?refresh=1", { cookie: admin.cookie });
    assert.equal(result.response.status, 200, JSON.stringify(result.data));
    assert.equal(result.data.periodDays, 25);
    assert.equal(result.data.commitmentIncrease, 10);
    assert.equal(result.data.currentDay, 18);
    assert.equal(result.data.remainingDays, 7);
    assert.deepEqual(result.data.employees.map(row => row.name), ["أحمد"]);
    assert.equal(result.data.totalRow.name, "الإجمالي الكلي");
    assert.deepEqual(result.data.totalRow.target, { consumer: 2350000, commercial: 1750000, total: 4100000 });
    assert.deepEqual(result.data.totalRow.commitment, { consumer: 2585000, commercial: 1925000, total: 4510000 });
    assert.deepEqual(result.data.totalRow.sales, { consumer: 1173111, commercial: 655585, total: 1828696 });
    assert.deepEqual(result.data.totalRow.gap, { consumer: 1411889, commercial: 1269415, total: 2713434 });
    assert.deepEqual(result.data.totalRow.daily, { consumer: 201698, commercial: 185935, total: 387633 });
    assert.deepEqual(result.data.totalRow.pendingInvoices, { consumer: 157757, commercial: 179796, total: 337552 });
    assert.equal(result.data.totalRow.targetPercent, 44.6);
    assert.equal(result.data.totalRow.commitmentPercent, 40.5);
  } finally {
    globalThis.fetch = originalFetch;
  }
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
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
    await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
    const activeLogin = await call("/api/employee/request", { method: "POST", body: { employeeId } });
    const own = await call("/api/targets?refresh=1", { cookie: activeLogin.cookie });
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
  await call("/api/admin/employee", { method: "POST", body: { action: "freeze", id: temporary, frozen: true }, cookie: admin.cookie });
  assert.equal(db.raw.prepare("SELECT frozen FROM employees WHERE id=?").get(temporary).frozen, 1);
  await call("/api/admin/employee", { method: "POST", body: { action: "freeze", id: temporary, frozen: false }, cookie: admin.cookie });
  await call("/api/admin/employee", { method: "POST", body: { action: "toggle", id: temporary }, cookie: admin.cookie });
  assert.equal(db.raw.prepare("SELECT active FROM employees WHERE id=?").get(temporary).active, 0);
  await call("/api/admin/employee", { method: "POST", body: { action: "toggle", id: temporary }, cookie: admin.cookie });
  assert.equal((await call("/api/admin/employee", { method: "POST", body: { action: "delete", id: temporary }, cookie: admin.cookie })).response.status, 200);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employees WHERE id=?").get(temporary).n, 0);
  const employees = db.raw.prepare("SELECT id FROM employees ORDER BY id LIMIT 2").all().map(e => e.id);
  for (const employeeId of employees) await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const ids = employees.reverse();
  assert.equal((await call("/api/admin/reorder", { method: "POST", body: { ids }, cookie: admin.cookie })).response.status, 200);
});

test("admin can edit and reset an individual employee turn counter", async () => {
  const { db, call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const employeeId = db.raw.prepare("SELECT id FROM employees ORDER BY id LIMIT 1").get().id;
  const edited = await call("/api/admin/employee", { method: "POST", body: { action: "turns", id: employeeId, turns: 7 }, cookie: admin.cookie });
  assert.equal(edited.response.status, 200);
  assert.equal(db.raw.prepare("SELECT turns FROM employee_turn_counter_overrides WHERE employee_id=? AND day_key=(SELECT day_key FROM active_day WHERE id=1)").get(employeeId).turns, 7);
  const stateAfterEdit = await call("/api/state", { cookie: admin.cookie });
  assert.equal(stateAfterEdit.data.employees.find(e => e.id === employeeId).turns, 7, "admin dashboard must show the edited counter");
  const reset = await call("/api/admin/reset-turns", { method: "POST", body: { employeeId }, cookie: admin.cookie });
  assert.equal(reset.response.status, 200);
  assert.equal(db.raw.prepare("SELECT turns FROM employee_turn_counter_overrides WHERE employee_id=? AND day_key=(SELECT day_key FROM active_day WHERE id=1)").get(employeeId).turns, 0);
  const stateAfterReset = await call("/api/state", { cookie: admin.cookie });
  assert.equal(stateAfterReset.data.employees.find(e => e.id === employeeId).turns, 0, "admin dashboard must show the reset counter");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='reset_employee_turns'").get().n, 1);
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
    db.raw.prepare("UPDATE employees SET turns=7 WHERE id=?").run(employeeId);
    testNow = RealDate.parse("2026-11-15T22:00:00.000Z"); // midnight in Cairo on Nov 16
    const state = await call("/api/state", { cookie: employee.cookie });
    assert.equal(db.raw.prepare("SELECT day_key FROM active_day WHERE id=1").get().day_key, "2026-11-16");
    assert.equal(state.data.session, null);
    assert.equal(db.raw.prepare("SELECT result FROM shifts WHERE request_id=?").get(requestId).result, "skipped");
    assert.equal(db.raw.prepare("SELECT status FROM turn_requests WHERE id=?").get(requestId).status, "cancelled");
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employee_day_sessions WHERE employee_id=?").get(employeeId).n, 1);
    assert.equal(db.raw.prepare("SELECT turns FROM employees WHERE id=?").get(employeeId).turns, 0);
    const workerSource = await readFile(new URL("../src/worker.js", import.meta.url), "utf8");
    assert.match(workerSource, /باي باي يا بطل 👋/);
    assert.match(workerSource, /اليوم انتهى\.\. نشوفك بكرة تاني!/);
  } finally { testNow = RealDate.parse("2026-11-14T10:00:00.000Z"); }
});

test("current turn is pinned to the first row in both admin lists", async () => {
  const { db, call } = await setup();
  const employees = (await call("/api/state")).data.employees.slice(0, 3);
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  for (const employee of employees) await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const before = (await call("/api/state", { cookie: admin.cookie })).data.current.employee_id;
  db.raw.prepare("UPDATE employees SET sort_order=sort_order+100 WHERE id=?").run(before);
  const state = (await call("/api/state", { cookie: admin.cookie })).data;
  const current = state.current.employee_id;
  assert.equal(state.presence[0].id, current);
  assert.equal(state.employees[0].id, current);
  assert.deepEqual(state.presence.map(x => x.id), state.employees.filter(x => state.presence.some(p => p.id === x.id)).map(x => x.id));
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
});

test("push setup registers a device subscription to the authenticated employee", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const login = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const requestId = (await call("/api/state", { cookie: admin.cookie })).data.pending[0].id;
  await call("/api/admin/approve", { method: "POST", body: { requestId }, cookie: admin.cookie });

  assert.equal((await call("/api/push/config")).response.status, 401);
  const config = await call("/api/push/config", { cookie: login.cookie });
  assert.equal(config.response.status, 200);
  assert.match(config.data.publicKey, /^[A-Za-z0-9_-]+$/);

  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/test-subscription",
    expirationTime: null,
    keys: { p256dh: "test-public-key", auth: "test-auth-secret" }
  };
  const registered = await call("/api/push/subscribe", {
    method: "POST", body: { subscription }, cookie: login.cookie
  });
  assert.equal(registered.response.status, 200);
  assert.equal(registered.data.ok, true);
  const row = db.raw.prepare("SELECT role,employee_id,subscription_json FROM push_subscriptions WHERE endpoint=?")
    .get(subscription.endpoint);
  assert.equal(row.role, "employee");
  assert.equal(row.employee_id, employeeId);
  assert.deepEqual(JSON.parse(row.subscription_json), subscription);

  const invalid = await call("/api/push/subscribe", {
    method: "POST", body: { subscription: { ...subscription, endpoint: "https://example.com/not-a-push-service" } }, cookie: login.cookie
  });
  assert.equal(invalid.response.status, 400);
});

test("service worker shows a background push and opens the board on click", async () => {
  const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  const listeners = {};
  const shown = [];
  const opened = [];
  const self = {
    location: { origin: "https://local.test" },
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



test("rejected employee stays locked out and must receive fresh approval", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const firstLogin = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  assert.equal(firstLogin.data.requiresApproval, true);
  assert.equal((await call("/api/state", { cookie: firstLogin.cookie })).data.session, null);
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const firstRequest = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  const rejected = await call("/api/admin/reject", { method: "POST", body: { requestId: firstRequest.id }, cookie: admin.cookie });
  assert.equal(rejected.response.status, 200);
  assert.equal((await call("/api/state", { cookie: firstLogin.cookie })).data.session, null);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employee_presence WHERE employee_id=?").get(employeeId).n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM employee_day_sessions WHERE employee_id=?").get(employeeId).n, 0);
  const secondLogin = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  assert.equal(secondLogin.data.requiresApproval, true);
  assert.equal((await call("/api/state", { cookie: secondLogin.cookie })).data.session, null);
  const secondRequest = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  const approved = await call("/api/admin/approve", { method: "POST", body: { requestId: secondRequest.id }, cookie: admin.cookie });
  assert.equal(approved.response.status, 200);
  assert.equal((await call("/api/state", { cookie: secondLogin.cookie })).data.session.role, "employee");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE employee_id=? AND resolved_at IS NULL AND received_at IS NULL").get(employeeId).n, 1);
});

test("admin arrows reorder the actual current turn immediately", async () => {
  const { call } = await setup();
  const roster = (await call("/api/state")).data.employees.slice(0, 2);
  const first = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[0].id } });
  const second = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[1].id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  assert.equal((await call("/api/state", { cookie: admin.cookie })).data.current.employee_id, roster[0].id);
  const reordered = await call("/api/admin/reorder", { method: "POST", body: { ids: [roster[1].id, roster[0].id] }, cookie: admin.cookie });
  assert.equal(reordered.response.status, 200);
  assert.equal((await call("/api/state", { cookie: admin.cookie })).data.current.employee_id, roster[1].id);
  assert.equal(first.response.status, 200);
  assert.equal(second.response.status, 200);
});

test("daily turn counter uses only completed turns from the active day while archive keeps yesterday", async () => {
  testNow = RealDate.parse("2026-11-15T10:00:00.000Z");
  const { db, call } = await setup();
  await call("/api/state");
  const employee = db.raw.prepare("SELECT id FROM employees ORDER BY id LIMIT 1").get();
  db.raw.prepare("UPDATE employees SET turns=9 WHERE id=?").run(employee.id);
  db.raw.prepare("INSERT INTO shifts(employee_id,started_at,day_key,result,resolved_at) VALUES(?,CURRENT_TIMESTAMP,'2026-11-14','success',CURRENT_TIMESTAMP),(?,CURRENT_TIMESTAMP,'2026-11-14','failed',CURRENT_TIMESTAMP),(?,CURRENT_TIMESTAMP,'2026-11-15','success',CURRENT_TIMESTAMP),(?,CURRENT_TIMESTAMP,'2026-11-15','skipped',CURRENT_TIMESTAMP)").run(employee.id,employee.id,employee.id,employee.id);
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const today = await call("/api/state", { cookie: admin.cookie });
  const todayRow = today.data.employees.find(e => e.id === employee.id);
  assert.equal(todayRow.turns, 1);
  const yesterday = await call("/api/admin/archive?period=day&date=2026-11-14", { cookie: admin.cookie });
  const yesterdayRow = yesterday.data.rows.find(e => e.employee_id === employee.id);
  assert.equal(yesterdayRow.turns, 2);
  assert.equal(yesterdayRow.wins, 1);
  assert.equal(yesterdayRow.losses, 1);
});


test("late employee finish preserves login priority after a later employee completes first", async () => {
  const { db, call } = await setup();
  const roster = (await call("/api/state")).data.employees.slice(0, 2);
  const first = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[0].id } });
  const second = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[1].id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const firstOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[0].id).sort_order;
  const secondOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[1].id).sort_order;
  assert.equal((await call("/api/employee/receive-turn", { method: "POST", cookie: first.cookie })).response.status, 200);
  assert.equal((await call("/api/employee/receive-turn", { method: "POST", cookie: second.cookie })).response.status, 200);
  db.raw.prepare("UPDATE shifts SET received_at='2026-11-14T09:00:00.000Z' WHERE employee_id=? AND resolved_at IS NULL AND received_at IS NOT NULL").run(roster[1].id);
  const secondFinish = await call("/api/employee/finish", { method: "POST", body: { result: "success" }, cookie: second.cookie });
  assert.equal(secondFinish.response.status, 200);
  db.raw.prepare("UPDATE shifts SET received_at='2026-11-14T08:30:00.000Z' WHERE employee_id=? AND resolved_at IS NULL AND received_at IS NOT NULL").run(roster[0].id);
  const firstFinish = await call("/api/employee/finish", { method: "POST", body: { result: "failed" }, cookie: first.cookie });
  assert.equal(firstFinish.response.status, 200);
  const firstFinalOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[0].id).sort_order;
  const secondFinalOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[1].id).sort_order;
  assert.ok(firstFinalOrder < secondFinalOrder, "the earlier turn stays ahead in the next rotation even when its result is entered later");
  assert.equal((await call("/api/state", { cookie: admin.cookie })).data.current.employee_id, roster[0].id);
});

test("admin deal decision does not push the employee behind later logins", async () => {
  const { db, call } = await setup();
  const roster = (await call("/api/state")).data.employees.slice(0, 2);
  const first = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[0].id } });
  const second = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[1].id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const firstOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[0].id).sort_order;
  const secondOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[1].id).sort_order;
  assert.equal((await call("/api/employee/receive-turn", { method: "POST", cookie: first.cookie })).response.status, 200);
  assert.equal((await call("/api/employee/receive-turn", { method: "POST", cookie: second.cookie })).response.status, 200);
  const secondShift = db.raw.prepare("SELECT id FROM shifts WHERE employee_id=? AND received_at IS NOT NULL AND resolved_at IS NULL").get(roster[1].id);
  const firstShift = db.raw.prepare("SELECT id FROM shifts WHERE employee_id=? AND received_at IS NOT NULL AND resolved_at IS NULL").get(roster[0].id);
  assert.equal((await call("/api/admin/resolve-client", { method: "POST", body: { shiftId: secondShift.id, result: "success" }, cookie: admin.cookie })).response.status, 200);
  assert.equal((await call("/api/admin/resolve-client", { method: "POST", body: { shiftId: firstShift.id, result: "failed" }, cookie: admin.cookie })).response.status, 200);
  const firstFinalOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[0].id).sort_order;
  const secondFinalOrder = db.raw.prepare("SELECT sort_order FROM employees WHERE id=?").get(roster[1].id).sort_order;
  assert.ok(firstFinalOrder < secondFinalOrder, "the earlier turn stays ahead in the next rotation even when its result is entered later");
  assert.equal((await call("/api/state", { cookie: admin.cookie })).data.current.employee_id, roster[0].id);
});


test("invoice requests are isolated from turn data and follow approval, issue, archive and audit", async () => {
  const { db, call } = await setup();
  const employeeId=(await call("/api/state")).data.employees[0].id;
  const employeeLogin=await call("/api/employee/request",{method:"POST",body:{employeeId}});
  const adminLogin=await call("/api/admin/login",{method:"POST",body:{password:"local-test-password"}});
  const adminState=await call("/api/state",{cookie:adminLogin.cookie});
  const request=adminState.data.pending.find(x=>x.employee_id===employeeId);
  await call("/api/admin/approve",{method:"POST",body:{requestId:request.id},cookie:adminLogin.cookie});
  const beforeTurns=db.raw.prepare("SELECT COUNT(*) AS n FROM shifts").get().n;
  const payload={customerName:"عميل اختبار",phone:"01012345678",items:"صنف أول × 2\\nصنف ثاني × 1",deliveryType:"branch",deliveryDetails:"فرع المنصورة",paymentMethod:"visa",classification:"commercial",discountPercent:15,price:1250,notes:"اتصال قبل التسليم"};
  const created=await call("/api/invoices/create",{method:"POST",body:payload,cookie:employeeLogin.cookie});
  assert.equal(created.response.status,200);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts").get().n,beforeTurns);
  const employeeRows=await call("/api/invoices",{cookie:employeeLogin.cookie});
  assert.equal(employeeRows.data.rows.length,1);
  assert.equal(employeeRows.data.rows[0].employee_id,employeeId);
   assert.equal(employeeRows.data.rows[0].payment_method,"visa");
  assert.equal(employeeRows.data.rows[0].classification,"commercial");
  assert.equal(employeeRows.data.rows[0].discount_percent,15);
  const adminPending=await call("/api/invoices?view=pending",{cookie:adminLogin.cookie});
  assert.equal(adminPending.data.rows.length,1);
  assert.equal(adminPending.data.rows[0].classification,"commercial");
  assert.equal(adminPending.data.rows[0].discount_percent,15);
  const id=created.data.id;
  await call("/api/admin/invoices/action",{method:"POST",body:{action:"approve_price",id,price:1400},cookie:adminLogin.cookie});
  const afterPrice=await call("/api/invoices",{cookie:employeeLogin.cookie});
  assert.equal(afterPrice.data.rows[0].price,1400);
  assert.equal(afterPrice.data.rows[0].price_changed,1);
  await call("/api/admin/invoices/action",{method:"POST",body:{action:"issue",id},cookie:adminLogin.cookie});
  assert.equal((await call("/api/invoices?view=pending",{cookie:adminLogin.cookie})).data.rows.length,0);
  assert.equal((await call("/api/invoices?view=archive",{cookie:adminLogin.cookie})).data.rows.length,1);
  assert.equal((await call("/api/invoices",{cookie:employeeLogin.cookie})).data.rows[0].status,"issued");
  const edited={...payload,customerName:"عميل بعد التعديل",paymentMethod:"installments",classification:"consumer",discountPercent:0,price:1500};
  await call("/api/admin/invoices/action",{method:"POST",body:{action:"edit",id,...edited},cookie:adminLogin.cookie});
  assert.equal((await call("/api/invoices?view=archive",{cookie:adminLogin.cookie})).data.rows[0].price,1500);
   assert.equal((await call("/api/invoices?view=archive",{cookie:adminLogin.cookie})).data.rows[0].payment_method,"installments");
  assert.equal((await call("/api/invoices?view=archive",{cookie:adminLogin.cookie})).data.rows[0].classification,"consumer");
  assert.equal((await call("/api/invoices?view=archive",{cookie:adminLogin.cookie})).data.rows[0].discount_percent,0);
  const audit=await call("/api/invoices/audit",{cookie:adminLogin.cookie});
  assert.ok(audit.data.rows.some(x=>x.action==="price_approved"));
  assert.ok(audit.data.rows.some(x=>x.action==="issued"));
  assert.ok(audit.data.rows.some(x=>x.action==="edited"));
  const forbidden=await call("/api/invoices/audit",{cookie:employeeLogin.cookie});
  assert.equal(forbidden.response.status,401);
});

test("invoice requests reject invalid delivery details and soft-delete while auditing", async () => {
  const { call } = await setup();
  const employeeId=(await call("/api/state")).data.employees[0].id;
  const employeeLogin=await call("/api/employee/request",{method:"POST",body:{employeeId}});
  const adminLogin=await call("/api/admin/login",{method:"POST",body:{password:"local-test-password"}});
  const state=(await call("/api/state",{cookie:adminLogin.cookie})).data;
  await call("/api/admin/approve",{method:"POST",body:{requestId:state.pending[0].id},cookie:adminLogin.cookie});
  const invalid=await call("/api/invoices/create",{method:"POST",body:{customerName:"عميل",phone:"01012345678",deliveryType:"",price:100,paymentMethod:"cash"},cookie:employeeLogin.cookie});
  assert.equal(invalid.response.status,400);
  const invalidPayment=await call("/api/invoices/create",{method:"POST",body:{customerName:"عميل",phone:"01012345678",items:"صنف",deliveryType:"branch",deliveryDetails:"فرع المنصورة",paymentMethod:"bitcoin",price:100},cookie:employeeLogin.cookie});
  assert.equal(invalidPayment.response.status,400);
  const minimal=await call("/api/invoices/create",{method:"POST",body:{customerName:"عميل بدون تفاصيل",phone:"01012345678",deliveryType:"branch",paymentMethod:"cash",price:100},cookie:employeeLogin.cookie});
  assert.equal(minimal.response.status,200);
  const minimalRow=(await call("/api/invoices?view=pending",{cookie:adminLogin.cookie})).data.rows.find(x=>x.id===minimal.data.id);
  assert.equal(minimalRow.items,"");
  assert.equal(minimalRow.delivery_details,"");
  assert.equal(minimalRow.discount_percent,0);
  await call("/api/admin/invoices/action",{method:"POST",body:{action:"delete",id:minimal.data.id},cookie:adminLogin.cookie});
  const created=await call("/api/invoices/create",{method:"POST",body:{customerName:"عميل حذف",phone:"01012345678",items:"صنف",deliveryType:"shipping",deliveryDetails:"المنصورة - شارع الجيش - عمارة 10",paymentMethod:"cash",price:100},cookie:employeeLogin.cookie});
  await call("/api/admin/invoices/action",{method:"POST",body:{action:"delete",id:created.data.id},cookie:adminLogin.cookie});
  assert.equal((await call("/api/invoices",{cookie:employeeLogin.cookie})).data.rows.length,0);
  const audit=await call("/api/invoices/audit",{cookie:adminLogin.cookie});
  assert.ok(audit.data.rows.some(x=>x.action==="deleted"));
});


test("issued invoices get unique printable numbers, searchable customer details and live notifications", async () => {
  const { call } = await setup();
  const employeeId=(await call("/api/state")).data.employees[0].id;
  const employeeLogin=await call("/api/employee/request",{method:"POST",body:{employeeId}});
  const adminLogin=await call("/api/admin/login",{method:"POST",body:{password:"local-test-password"}});
  const pending=(await call("/api/state",{cookie:adminLogin.cookie})).data.pending[0];
  await call("/api/admin/approve",{method:"POST",body:{requestId:pending.id},cookie:adminLogin.cookie});
  const created=await call("/api/invoices/create",{method:"POST",body:{customerName:"أحمد   اختبار",phone:"01055551234",items:"ثلاجة × 1\\nغسالة × 2",deliveryType:"branch",paymentMethod:"cash",discountPercent:20,price:500},cookie:employeeLogin.cookie});
  assert.equal(created.response.status,200);
  assert.equal((await call("/api/invoices?view=pending&q=احمد",{cookie:adminLogin.cookie})).data.rows.length,1);
  assert.equal((await call("/api/invoices?q=01055551234",{cookie:employeeLogin.cookie})).data.rows.length,1);
  await call("/api/admin/invoices/action",{method:"POST",body:{action:"approve_price",id:created.data.id,price:500},cookie:adminLogin.cookie});
  const issued=await call("/api/admin/invoices/action",{method:"POST",body:{action:"issue",id:created.data.id},cookie:adminLogin.cookie});
  assert.match(issued.data.invoiceNumber,/^NS-[0-9A-F]{10}$/);
  const archived=(await call("/api/invoices?view=archive",{cookie:adminLogin.cookie})).data.rows[0];
  assert.equal(archived.invoice_number,issued.data.invoiceNumber);
  assert.equal(archived.price*(1-archived.discount_percent/100),400);
  assert.equal((await call("/api/state",{cookie:adminLogin.cookie})).data.notifications.some(n=>n.message.includes("أحمد")),true);
  assert.equal((await call("/api/state",{cookie:employeeLogin.cookie})).data.notifications.some(n=>n.message.includes(issued.data.invoiceNumber)),true);
  const html=await readFile(new URL("../public/index.html",import.meta.url),"utf8");
  assert.match(html,/spellcheck="false"/);
  assert.match(html,/data-invoice-print/);
  assert.match(html,/invoicePrintArea/);
  assert.match(html,/await loadInvoices\(\x27archive\x27\);printInvoice\(id\)/);
  assert.match(html,/data-invoice-print/);
  assert.match(html,/السعر بعد الخصم/);
  assert.match(html,/غير مصرح بها من الفرع/);
});


test("printable invoice includes official Naguib Selim brand logo", async () => {
  const html=await readFile(new URL("../public/index.html",import.meta.url),"utf8");
  assert.match(html,/logo_ns-01_1\.png/);
  assert.match(html,/class="print-logo"/);
  assert.match(html,/alt="Naguib Selim"/);
});


test("chat room creation and messages trigger background push for every recipient", async () => {
  const db = makeDb();
  const files = (await readdir(new URL("../migrations/", import.meta.url))).filter(name => name.endsWith(".sql")).sort();
  for (const file of files) db.raw.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8"));
  db.raw.prepare("INSERT INTO employees(name,sort_order) VALUES(?,?)").run("موظف اختبار", 1);
  const employeeId = Number(db.raw.prepare("SELECT id FROM employees WHERE name=?").get("موظف اختبار").id);
  const env = { DB: db };
  const pushes = [];
  const push = async (...args) => { pushes.push(args); };
  const admin = { role: "admin", employeeId: null };
  const employee = { role: "employee", employeeId };
  const request = (path, body) => new Request("https://local.test" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const created = await handleChatApi(request("/api/chat/rooms", { target: "employee:" + employeeId }), env, admin, push);
  const room = await created.json();
  assert.equal(created.status, 200);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0][0], "employee");
  assert.equal(pushes[0][1], employeeId);
  assert.match(pushes[0][3], /الأدمن/);
  pushes.length = 0;
  const sent = await handleChatApi(request("/api/chat/send", { roomId: room.id, message: "رسالة اختبار من الأدمن" }), env, admin, push);
  assert.equal(sent.status, 200);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0][0], "employee");
  assert.equal(pushes[0][1], employeeId);
  assert.equal(pushes[0][2], "💬 رسالة جديدة من الأدمن");
  assert.equal(pushes[0][3], "رسالة اختبار من الأدمن");
  assert.equal(pushes[0][4], "chat-room-" + room.id);
  assert.equal(pushes[0][5], "/?chatRoom=" + room.id);
  pushes.length = 0;
  const ended = await handleChatApi(request("/api/chat/admin-action", { action: "end", roomId: room.id }), env, admin, push);
  assert.equal(ended.status, 200);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0][2], "تم إنهاء المحادثة");
  assert.equal(pushes[0][5], "/?chatRoom=" + room.id);
  const denied = await handleChatApi(request("/api/chat/send", { roomId: room.id, message: "بعد الإنهاء" }), env, employee, push);
  assert.equal(denied.status, 409);
});


test("Tarek PIN account sees only targets and can create/read invoices without turn access", async () => {
  const { call } = await setup();
  const denied = await call("/api/target/login", { method: "POST", body: { pin: "111111" } });
  assert.equal(denied.response.status, 401);
  const login = await call("/api/target/login", { method: "POST", body: { pin: "920739" } });
  assert.equal(login.response.status, 200);
  const state = await call("/api/state", { cookie: login.cookie });
  assert.equal(state.data.session.role, "target");
  assert.equal(state.data.session.name, "طارق");
  assert.deepEqual(state.data.employees, []);
  assert.equal(state.data.current, null);
  const turnLogin = await call("/api/employee/request", {
    method: "POST", body: { employeeId: 1 }, cookie: login.cookie
  });
  assert.equal(turnLogin.response.status, 403);
  const created = await call("/api/invoices/create", {
    method: "POST",
    cookie: login.cookie,
    body: {
      customerName: "عميل اختبار طارق",
      phone: "01000000000",
      items: "قماش اختبار",
      deliveryType: "branch",
      deliveryDetails: "فرع الاختبار",
      paymentMethod: "cash",
      classification: "consumer",
      discountPercent: 0,
      price: 1500,
      notes: "اختبار حساب طارق"
    }
  });
  assert.equal(created.response.status, 200);
  const invoices = await call("/api/invoices", { cookie: login.cookie });
  assert.equal(invoices.response.status, 200);
  assert.equal(invoices.data.rows.length, 1);
  assert.equal(invoices.data.rows[0].employee_id, 0);
  assert.equal(invoices.data.rows[0].employee_name, "طارق");
});


test("admin freeze and disable states persist across repeated dashboard refreshes", async () => {
  const { call } = await setup();
  const adminLogin = await call("/api/admin/login", {
    method: "POST",
    body: { password: "local-test-password" }
  });
  assert.equal(adminLogin.response.status, 200);

  const initial = await call("/api/state", { cookie: adminLogin.cookie });
  const employee = initial.data.employees.find(row => row.name === "أحمد");
  assert.ok(employee, "core employee should exist");

  const freeze = await call("/api/admin/employee", {
    method: "POST",
    body: { action: "freeze", id: employee.id, frozen: true },
    cookie: adminLogin.cookie
  });
  assert.equal(freeze.response.status, 200);
  assert.equal(freeze.data.employee.frozen, 1);

  for (let i = 0; i < 3; i++) {
    const refreshed = await call("/api/state", { cookie: adminLogin.cookie });
    const row = refreshed.data.employees.find(item => item.id === employee.id);
    assert.equal(row.frozen, 1, "refresh must not undo the admin freeze");
  }

  const unfreeze = await call("/api/admin/employee", {
    method: "POST",
    body: { action: "freeze", id: employee.id, frozen: false },
    cookie: adminLogin.cookie
  });
  assert.equal(unfreeze.response.status, 200);
  assert.equal(unfreeze.data.employee.frozen, 0);

  const disable = await call("/api/admin/employee", {
    method: "POST",
    body: { action: "toggle", id: employee.id },
    cookie: adminLogin.cookie
  });
  assert.equal(disable.response.status, 200);
  for (let i = 0; i < 3; i++) {
    const refreshed = await call("/api/state", { cookie: adminLogin.cookie });
    const row = refreshed.data.employees.find(item => item.id === employee.id);
    assert.equal(row.active, 0, "refresh must not undo the admin disable");
  }

  const enable = await call("/api/admin/employee", {
    method: "POST",
    body: { action: "toggle", id: employee.id },
    cookie: adminLogin.cookie
  });
  assert.equal(enable.response.status, 200);
  const finalState = await call("/api/state", { cookie: adminLogin.cookie });
  const finalEmployee = finalState.data.employees.find(item => item.id === employee.id);
  assert.equal(finalEmployee.active, 1);
  assert.equal(finalEmployee.frozen, 0);
});


test("freeze endpoint requires an explicit desired state and target data fails closed without a private bridge", async () => {
  const { call } = await setup();
  const adminLogin = await call("/api/admin/login", {
    method: "POST",
    body: { password: "local-test-password" }
  });
  assert.equal(adminLogin.response.status, 200);

  const state = await call("/api/state", { cookie: adminLogin.cookie });
  const employee = state.data.employees.find(row => row.name === "أحمد");
  const invalidFreeze = await call("/api/admin/employee", {
    method: "POST",
    body: { action: "freeze", id: employee.id },
    cookie: adminLogin.cookie
  });
  assert.equal(invalidFreeze.response.status, 400);

  const targets = await call("/api/targets", { cookie: adminLogin.cookie });
  assert.equal(targets.response.status, 502);
  assert.match(targets.data.error, /إعدادات ربط التارجت الخاص غير مكتملة/);
});


test("domino rooms are isolated, support live two-player matches, and keep work turns untouched", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employeeLogin = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const adminLogin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: adminLogin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: adminLogin.cookie });
  const turnsBefore = db.raw.prepare("SELECT COUNT(*) AS n FROM shifts").get().n;
  const created = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: adminLogin.cookie });
  assert.equal(created.response.status, 200);
  assert.match(created.data.code, /^[A-Z0-9]{6}$/);
  const joined = await call("/api/domino/rooms/" + created.data.code + "/join", { method: "POST", body: {}, cookie: employeeLogin.cookie });
  assert.equal(joined.response.status, 200);
  assert.equal(joined.data.state.players.length, 2);
  const started = await call("/api/domino/rooms/" + created.data.code, { cookie: adminLogin.cookie });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.state.status, "playing");
  assert.equal(started.data.state.handCounts.admin, 7);
  assert.equal(started.data.state.handCounts[String(employeeId)], 7);
  assert.equal(started.data.state.stock.length, 14);
  const current = started.data.state.players[started.data.state.turn];
  const cookie = current.id === "admin" ? adminLogin.cookie : employeeLogin.cookie;
  const currentView = await call("/api/domino/rooms/" + created.data.code, { cookie });
  const tile = currentView.data.state.hands[current.id].find(t => t.id === started.data.state.requiredOpeningTile);
  const played = await call("/api/domino/rooms/" + created.data.code + "/action", {
    method: "POST", body: { type: "play", tileId: tile.id, side: "right" }, cookie
  });
  assert.equal(played.response.status, 200);
  assert.equal(played.data.state.board.length, 1);
  assert.equal(played.data.state.status, "playing");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts").get().n, turnsBefore);
  const lobby = await call("/api/domino/lobby", { cookie: adminLogin.cookie });
  assert.equal(lobby.response.status, 200);
  assert.equal(lobby.data.playerId, "admin");
  assert.ok(Array.isArray(lobby.data.history));
});




test("three-player domino rooms reject team mode", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const created = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 3, mode: "teams" }, cookie: admin.cookie });
  assert.equal(created.response.status, 400);
});

test("three-player domino deals nine tiles each with no stock", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const roster = (await call("/api/state", { cookie: admin.cookie })).data.employees.slice(0, 2);
  const players = [];
  for (const employee of roster) {
    const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === employee.id);
    await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
    players.push(login.cookie);
  }
  const created = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 3, mode: "individual" }, cookie: admin.cookie });
  assert.equal(created.response.status, 200);
  for (const cookie of players) {
    const joined = await call("/api/domino/rooms/" + created.data.code + "/join", { method: "POST", body: {}, cookie });
    assert.equal(joined.response.status, 200);
  }
  const started = await call("/api/domino/rooms/" + created.data.code, { cookie: admin.cookie });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.state.players.length, 3);
  assert.ok(Object.values(started.data.state.handCounts).every(n => n === 9));
  assert.equal(started.data.state.stock.length, 0);
});

test("four-player domino teams choose partners and sit opposite each other", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const roster = (await call("/api/state", { cookie: admin.cookie })).data.employees.slice(0, 3);
  const players = [];
  for (const employee of roster) {
    const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === employee.id);
    await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
    players.push({ id: String(employee.id), cookie: login.cookie });
  }
  const created = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 4, mode: "teams" }, cookie: admin.cookie });
  for (const player of players) {
    const joined = await call("/api/domino/rooms/" + created.data.code + "/join", { method: "POST", body: {}, cookie: player.cookie });
    assert.equal(joined.response.status, 200);
  }
  await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 0 }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 1 }, cookie: players[0].cookie });
  await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 0 }, cookie: players[1].cookie });
  const started = await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 1 }, cookie: players[2].cookie });
  assert.equal(started.response.status, 200);
  assert.equal(started.data.state.status, "playing");
  const seats = started.data.state.players;
  assert.equal(seats.length, 4);
  assert.equal(seats[0].team, seats[2].team);
  assert.equal(seats[1].team, seats[3].team);
  assert.notEqual(seats[0].team, seats[1].team);
  assert.ok(seats.every((p, i) => p.seat === i));
  assert.ok(Object.values(started.data.state.handCounts).every(n => n === 7));
});


test("domino direct invitations auto-start, survive reopening, and only end on an explicit action", async () => {
  const { call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employeeLogin = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const adminLogin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: adminLogin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: adminLogin.cookie });

  const sent = await call("/api/domino/invite", { method: "POST", body: { toPlayerId: String(employeeId) }, cookie: adminLogin.cookie });
  assert.equal(sent.response.status, 200);
  assert.ok(sent.data.code);
  const inbox = await call("/api/domino/lobby", { cookie: employeeLogin.cookie });
  assert.equal(inbox.data.invites.length, 1);
  assert.equal(inbox.data.invites[0].from_name, "الأدمن");

  const accepted = await call("/api/domino/invites/" + inbox.data.invites[0].id + "/accept", { method: "POST", body: {}, cookie: employeeLogin.cookie });
  assert.equal(accepted.response.status, 200);
  assert.equal(accepted.data.state.status, "playing");
  assert.equal(accepted.data.state.players.length, 2);
  assert.equal(accepted.data.state.handCounts[String(employeeId)], 7);

  const reopened = await call("/api/domino/rooms/" + sent.data.code + "/join", { method: "POST", body: {}, cookie: adminLogin.cookie });
  assert.equal(reopened.response.status, 200, "a participant can reopen an already-running match");
  assert.equal(reopened.data.state.status, "playing");
  const lobby = await call("/api/domino/lobby", { cookie: adminLogin.cookie });
  assert.equal(lobby.data.rooms.find(room => room.code === sent.data.code).mine, true);

  const finishedByOther = await call("/api/domino/rooms/" + sent.data.code + "/finish", { method: "POST", body: {}, cookie: employeeLogin.cookie });
  assert.equal(finishedByOther.response.status, 403, "only the room host may use the host finish control");
  const ended = await call("/api/domino/rooms/" + sent.data.code + "/leave", { method: "POST", body: {}, cookie: employeeLogin.cookie });
  assert.equal(ended.response.status, 200, "an explicit leave ends the match rather than deleting it on page navigation");
  assert.equal(ended.data.ended, true);
  const removedMatch = await call("/api/domino/rooms/" + sent.data.code, { cookie: adminLogin.cookie });
  assert.equal(removedMatch.response.status, 404, "an explicitly ended match is removed from active rooms");

  const reverseInvite = await call("/api/domino/invite", { method: "POST", body: { toPlayerId: "admin" }, cookie: employeeLogin.cookie });
  assert.equal(reverseInvite.response.status, 200, "an employee can invite the admin");
  const adminInbox = await call("/api/domino/lobby", { cookie: adminLogin.cookie });
  const incoming = adminInbox.data.invites.find(item => item.room_code === reverseInvite.data.code);
  assert.ok(incoming);
  const adminAccepted = await call("/api/domino/invites/" + incoming.id + "/accept", { method: "POST", body: {}, cookie: adminLogin.cookie });
  assert.equal(adminAccepted.response.status, 200);
  assert.equal(adminAccepted.data.state.status, "playing");
  const hostFinish = await call("/api/domino/rooms/" + reverseInvite.data.code + "/finish", { method: "POST", body: {}, cookie: employeeLogin.cookie });
  assert.equal(hostFinish.response.status, 200, "the room host can explicitly finish the match");
  assert.equal(hostFinish.data.ended, true);
});


test("domino first round requires the highest opening double", async () => {
  const { call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const started = await call("/api/domino/rooms/" + room.data.code, { cookie: admin.cookie });
  const state = started.data.state, current = state.players[state.turn];
  const cookie = current.id === "admin" ? admin.cookie : employee.cookie;
  const currentView = await call("/api/domino/rooms/" + room.data.code, { cookie });
  const hand = currentView.data.state.hands[current.id];
  assert.ok(state.requiredOpeningTile);
  assert.ok(hand.some(tile => tile.id === state.requiredOpeningTile));
  const wrong = hand.find(tile => tile.id !== state.requiredOpeningTile);
  const rejected = await call("/api/domino/rooms/" + room.data.code + "/action", {
    method: "POST", body: { type: "play", tileId: wrong.id, side: "right" }, cookie
  });
  assert.equal(rejected.response.status, 400);
  const opened = await call("/api/domino/rooms/" + room.data.code + "/action", {
    method: "POST", body: { type: "play", tileId: state.requiredOpeningTile, side: "right" }, cookie
  });
  assert.equal(opened.response.status, 200);
  assert.equal(opened.data.state.board[0].tile.id, state.requiredOpeningTile);
});

test("winner of a domino hand opens the next hand with any tile", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const started = await call("/api/domino/rooms/" + room.data.code, { cookie: admin.cookie });
  const state = started.data.state, current = state.players[state.turn], other = state.players.find(p => p.id !== current.id);
  state.board = [{ left: 1, right: 2, tile: { id: "1-2", a: 1, b: 2 }, by: "fixture" }];
  state.hands[current.id] = [{ id: "2-3", a: 2, b: 3 }];
  state.hands[other.id] = [{ id: "4-4", a: 4, b: 4 }];
  state.stock = [];
  state.passes = 0;
  state.requiredOpeningTile = null;
  state.roundNumber = 1;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const cookie = current.id === "admin" ? admin.cookie : employee.cookie;
  const result = await call("/api/domino/rooms/" + room.data.code + "/action", {
    method: "POST", body: { type: "play", tileId: "2-3", side: "right" }, cookie
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.state.roundNumber, 2);
  assert.equal(result.data.state.players[result.data.state.turn].id, current.id);
  assert.equal(result.data.state.requiredOpeningTile, null);
});

test("employee can invite admin and another employee into one auto-starting domino room", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const roster = (await call("/api/state", { cookie: admin.cookie })).data.employees.slice(0, 2);
  const host = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[0].id } });
  let pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === roster[0].id);
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const guest = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[1].id } });
  pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === roster[1].id);
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const created = await call("/api/domino/rooms", {
    method: "POST", body: { playerCount: 3, mode: "individual", inviteIds: ["admin", roster[1].id] }, cookie: host.cookie
  });
  assert.equal(created.response.status, 200);
  assert.equal(created.data.invitedCount, 2);
  const adminInvite = (await call("/api/domino/lobby", { cookie: admin.cookie })).data.invites[0];
  const employeeInvite = (await call("/api/domino/lobby", { cookie: guest.cookie })).data.invites[0];
  assert.ok(adminInvite);
  assert.ok(employeeInvite);
  const first = await call("/api/domino/invites/" + employeeInvite.id + "/accept", { method: "POST", body: {}, cookie: guest.cookie });
  assert.equal(first.data.state.status, "waiting");
  const last = await call("/api/domino/invites/" + adminInvite.id + "/accept", { method: "POST", body: {}, cookie: admin.cookie });
  assert.equal(last.data.state.status, "playing");
  const view = await call("/api/domino/rooms/" + created.data.code, { cookie: host.cookie });
  assert.equal(view.data.state.players.length, 3);
  assert.ok(view.data.state.players.some(p => p.id === "admin"));
  assert.ok(Object.values(view.data.state.handCounts).every(n => n === 9));
  assert.equal(view.data.state.stock.length, 0);
});

test("three-player invited domino room auto-starts when the last invited player accepts", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const roster = (await call("/api/state", { cookie: admin.cookie })).data.employees.slice(0, 2);
  const players = [];
  for (const employee of roster) {
    const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === employee.id);
    await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
    players.push(login);
  }
  const created = await call("/api/domino/rooms", {
    method: "POST", body: { playerCount: 3, mode: "individual", inviteIds: roster.map(x => x.id) }, cookie: admin.cookie
  });
  assert.equal(created.response.status, 200);
  for (let i = 0; i < players.length; i++) {
    const inbox = await call("/api/domino/lobby", { cookie: players[i].cookie });
    assert.equal(inbox.data.invites.length, 1);
    const accepted = await call("/api/domino/invites/" + inbox.data.invites[0].id + "/accept", {
      method: "POST", body: {}, cookie: players[i].cookie
    });
    assert.equal(accepted.response.status, 200);
    assert.equal(accepted.data.state.status, i === players.length - 1 ? "playing" : "waiting");
  }
  const view = await call("/api/domino/rooms/" + created.data.code, { cookie: players[0].cookie });
  assert.equal(view.data.state.players.length, 3);
  assert.ok(Object.values(view.data.state.handCounts).every(n => n === 9));
  assert.equal(view.data.state.stock.length, 0);
});

test("domino group invitations auto-join the room and start a four-player team match", async () => {
  const { call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const roster = (await call("/api/state", { cookie: admin.cookie })).data.employees.slice(0, 3);
  const players = [];
  for (const employee of roster) {
    const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === employee.id);
    await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
    players.push({ id: String(employee.id), cookie: login.cookie });
  }
  const created = await call("/api/domino/rooms", {
    method: "POST", body: { playerCount: 4, mode: "teams", inviteIds: roster.map(x => x.id) }, cookie: admin.cookie
  });
  assert.equal(created.response.status, 200);
  assert.equal(created.data.invitedCount, 3);
  for (const player of players) {
    const inbox = await call("/api/domino/lobby", { cookie: player.cookie });
    assert.equal(inbox.data.invites.length, 1);
    const accepted = await call("/api/domino/invites/" + inbox.data.invites[0].id + "/accept", {
      method: "POST", body: {}, cookie: player.cookie
    });
    assert.equal(accepted.response.status, 200);
    assert.equal(accepted.data.state.status, "waiting");
  }
  await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 0 }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 1 }, cookie: players[1].cookie });
  await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 1 }, cookie: players[0].cookie });
  const lastTeamPick = await call("/api/domino/rooms/" + created.data.code + "/team", { method: "POST", body: { team: 0 }, cookie: players[2].cookie });
  assert.equal(lastTeamPick.data.state.status, "playing");
  const hostView = await call("/api/domino/rooms/" + created.data.code, { cookie: admin.cookie });
  assert.equal(hostView.data.state.status, "playing");
  assert.equal(hostView.data.state.players.length, 4);
  assert.deepEqual(hostView.data.state.players.map(p => p.team), [0, 1, 0, 1]);
  assert.ok(Object.values(hostView.data.state.handCounts).every(n => n === 7));
  assert.equal(hostView.data.state.stock.length, 0);
});

test("domino waiting rooms are canceled by the host and remaining seats are compacted when a guest leaves", async () => {
  const { call } = await setup();
  const adminLogin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const roster = (await call("/api/state", { cookie: adminLogin.cookie })).data.employees.slice(0, 2);
  const logins = [];
  for (const employee of roster) {
    const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
    const pending = (await call("/api/state", { cookie: adminLogin.cookie })).data.pending.find(x => x.employee_id === employee.id);
    await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: adminLogin.cookie });
    logins.push(login);
  }
  const created = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 4, mode: "individual" }, cookie: adminLogin.cookie });
  await call("/api/domino/rooms/" + created.data.code + "/join", { method: "POST", body: {}, cookie: logins[0].cookie });
  await call("/api/domino/rooms/" + created.data.code + "/join", { method: "POST", body: {}, cookie: logins[1].cookie });
  const guestLeaves = await call("/api/domino/rooms/" + created.data.code + "/leave", { method: "POST", body: {}, cookie: logins[0].cookie });
  assert.equal(guestLeaves.response.status, 200);
  assert.deepEqual(guestLeaves.data.state.players.map(p => p.seat), [0, 1]);
  const hostCancels = await call("/api/domino/rooms/" + created.data.code + "/leave", { method: "POST", body: {}, cookie: adminLogin.cookie });
  assert.equal(hostCancels.response.status, 200);
  assert.equal(hostCancels.data.deleted, true);
  const missing = await call("/api/domino/rooms/" + created.data.code, { cookie: logins[1].cookie });
  assert.equal(missing.response.status, 404);
});


test("domino reset removes rooms and pending invites but preserves points and champion history", async () => {
  const { db, call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/invite", { method: "POST", body: { toPlayerId: String(employeeId) }, cookie: admin.cookie });
  db.raw.prepare("INSERT INTO domino_match_wins(match_id,player_id,employee_name,month_key) VALUES(?,?,?,?)").run("old-match","admin","الأدمن","2026-11");
  const reset = await call("/api/domino/reset", { method: "POST", body: {}, cookie: admin.cookie });
  assert.equal(reset.response.status, 200);
  assert.match(reset.data.message, /النقاط وسجل الأبطال محفوظان/);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM domino_rooms").get().n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM domino_invites WHERE status='pending'").get().n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM domino_match_wins").get().n, 1);
  const employeeReset = await call("/api/domino/reset", { method: "POST", body: {}, cookie: employee.cookie });
  assert.equal(employeeReset.response.status, 403);
});

test("four-player blocked domino hand awards the winner all three opponents' pips", async () => {
  const { db, call } = await setup();
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const roster = (await call("/api/state", { cookie: admin.cookie })).data.employees.slice(0, 3);
  const players = [];
  for (const employee of roster) {
    const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === employee.id);
    await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
    players.push({ id: String(employee.id), cookie: login.cookie });
  }
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 4, mode: "individual" }, cookie: admin.cookie });
  for (const player of players) await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: player.cookie });
  const row = db.raw.prepare("SELECT state_json FROM domino_rooms WHERE code=?").get(room.data.code);
  const state = JSON.parse(row.state_json);
  const current = state.players[state.turn];
  const tile = { id: "2-3", a: 2, b: 3 };
  state.board = [{ left: 1, right: 2, tile: { id: "1-2", a: 1, b: 2 }, by: "fixture" }];
  state.stock = [];
  state.passes = 0;
  state.hands = Object.fromEntries(state.players.map((p, i) => {
    const offset = (i - state.turn + 4) % 4;
    const pip = [0, 5, 4, 6][offset];
    return [p.id, i === state.turn ? [tile, { id: "6-6", a: 6, b: 6 }] : [{ id: pip + "-" + pip, a: pip, b: pip }]];
  }));
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const cookie = current.id === "admin" ? admin.cookie : players.find(p => p.id === current.id).cookie;
  const result = await call("/api/domino/rooms/" + room.data.code + "/action", {
    method: "POST", body: { type: "play", tileId: tile.id, side: "right" }, cookie
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.state.lastHand.blocked, true);
  assert.equal(result.data.state.lastHand.winners.length, 1);
  const winner = result.data.state.lastHand.winners[0];
  assert.equal(result.data.state.matchScores[result.data.state.players.find(p => p.name === winner).id], result.data.state.lastHand.roundPoints);
  assert.equal(result.data.state.lastHand.roundPoints, 34);
});

test("domino automatically deletes a room after a completed 150-point match while keeping awarded points", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employeeLogin = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employeeLogin.cookie });
  const row = db.raw.prepare("SELECT state_json FROM domino_rooms WHERE code=?").get(room.data.code);
  const state = JSON.parse(row.state_json);
  const current = state.players[state.turn];
  const other = state.players.find(p => p.id !== current.id);
  state.hands[current.id] = [{ id: "0-0", a: 0, b: 0 }];
  state.hands[other.id] = [{ id: "1-0", a: 1, b: 0 }];
  state.stock = [];
  state.board = [];
  state.matchScores = { [current.id]: 149 };
  state.requiredOpeningTile = null;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const cookie = current.id === "admin" ? admin.cookie : employeeLogin.cookie;
  const ended = await call("/api/domino/rooms/" + room.data.code + "/action", {
    method: "POST", body: { type: "play", tileId: "0-0", side: "right" }, cookie
  });
  assert.equal(ended.response.status, 200);
  assert.equal(ended.data.ended, true);
  assert.equal(ended.data.state.status, "finished");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM domino_rooms WHERE code=?").get(room.data.code).n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM domino_match_wins WHERE match_id=?").get(room.data.code + "-" + state.createdAt).n, 1);
});


test("domino timeout rejects early requests and automatically plays a legal matching tile", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const row = db.raw.prepare("SELECT state_json FROM domino_rooms WHERE code=?").get(room.data.code);
  const state = JSON.parse(row.state_json), current = state.players[state.turn];
  const callerCookie = current.id === "admin" ? admin.cookie : employee.cookie;
  state.board = [{ left: 1, right: 2, tile: { id: "1-2", a: 1, b: 2 }, by: "fixture" }];
  state.stock = [];
  state.hands[current.id] = [{ id: "5-6", a: 5, b: 6 }, { id: "2-3", a: 2, b: 3 }];
  state.hands[state.players.find(p => p.id !== current.id).id] = [{ id: "3-4", a: 3, b: 4 }];
  state.requiredOpeningTile = null;
  state.turnStartedAt = Date.now();
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const early = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(early.response.status, 409, "timeout cannot play before the 20-second deadline");
  state.turnStartedAt = Date.now() - 41000;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const grace = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(grace.response.status, 409, "timeout must remain blocked during the hidden 40-second grace period");
  state.turnStartedAt = Date.now() - 61000;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const timed = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(timed.response.status, 200);
  assert.equal(timed.data.state.lastMove.type, "auto-play");
  assert.equal(timed.data.state.board.at(-1).tile.id, "2-3", "the engine must choose a tile that actually matches the right edge");
  assert.equal(timed.data.state.hands[current.id].some(tile => tile.id === "2-3"), false);
  assert.equal(timed.data.state.hands[current.id].some(tile => tile.id === "5-6"), true, "an illegal tile must remain in the player's hand");
  assert.notEqual(timed.data.state.players[timed.data.state.turn].id, current.id);
});

test("domino timeout honors the mandatory opening tile and never invents an illegal move", async () => {
  const { db, call } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const row = db.raw.prepare("SELECT state_json FROM domino_rooms WHERE code=?").get(room.data.code);
  const state = JSON.parse(row.state_json), current = state.players[state.turn];
  const callerCookie = current.id === "admin" ? admin.cookie : employee.cookie;
  state.board = [];
  state.stock = [];
  state.requiredOpeningTile = "6-6";
  state.hands[current.id] = [{ id: "1-1", a: 1, b: 1 }, { id: "6-6", a: 6, b: 6 }];
  state.hands[state.players.find(p => p.id !== current.id).id] = [{ id: "6-5", a: 6, b: 5 }];
  state.turnStartedAt = Date.now() - 61000;
  db.raw.prepare("UPDATE domino_rooms SET state_json=? WHERE code=?").run(JSON.stringify(state), room.data.code);
  const timed = await call("/api/domino/rooms/" + room.data.code + "/timeout", { method: "POST", body: {}, cookie: callerCookie });
  assert.equal(timed.response.status, 200);
  assert.equal(timed.data.state.board[0].tile.id, "6-6");
  assert.equal(timed.data.state.hands[current.id].some(tile => tile.id === "1-1"), true);
});


test("domino voice signaling relays offers and answers only between room members", async () => {
  const { call, db } = await setup();
  const employeeId = (await call("/api/state")).data.employees[0].id;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending.find(x => x.employee_id === employeeId);
  await call("/api/admin/approve", { method: "POST", body: { requestId: pending.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  assert.equal(room.response.status, 200);
  const joined = await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  assert.equal(joined.response.status, 200);

  const offer = await call("/api/domino/rooms/" + room.data.code + "/voice", {
    method: "POST", body: { toPlayerId: String(employeeId), type: "offer", payload: { sdp: "test-offer" } }, cookie: admin.cookie
  });
  assert.equal(offer.response.status, 200);
  const inbox = await call("/api/domino/rooms/" + room.data.code + "/voice?after=0", { cookie: employee.cookie });
  assert.equal(inbox.response.status, 200);
  assert.equal(inbox.data.signals.length, 1);
  assert.equal(inbox.data.signals[0].fromPlayerId, "admin");
  assert.equal(inbox.data.signals[0].type, "offer");
  assert.deepEqual(inbox.data.signals[0].payload, { sdp: "test-offer" });

  const answer = await call("/api/domino/rooms/" + room.data.code + "/voice", {
    method: "POST", body: { toPlayerId: "admin", type: "answer", payload: { sdp: "test-answer" } }, cookie: employee.cookie
  });
  assert.equal(answer.response.status, 200);
  const adminInbox = await call("/api/domino/rooms/" + room.data.code + "/voice?after=0", { cookie: admin.cookie });
  assert.equal(adminInbox.data.signals.length, 1);
  assert.equal(adminInbox.data.signals[0].type, "answer");
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM domino_voice_signals WHERE room_code=?").get(room.data.code).n, 2);
});

test("domino voice signaling rejects outsiders, invalid types, oversized payloads, and missing sessions", async () => {
  const { call } = await setup();
  const roster = (await call("/api/state")).data.employees;
  const employee = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[0].id } });
  const outsider = await call("/api/employee/request", { method: "POST", body: { employeeId: roster[1].id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
  for (const request of pending) await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });
  const room = await call("/api/domino/rooms", { method: "POST", body: { playerCount: 2, mode: "individual" }, cookie: admin.cookie });
  await call("/api/domino/rooms/" + room.data.code + "/join", { method: "POST", body: {}, cookie: employee.cookie });
  const path = "/api/domino/rooms/" + room.data.code + "/voice";

  assert.equal((await call(path)).response.status, 401);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: "admin", type: "offer" }, cookie: outsider.cookie })).response.status, 403);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: String(roster[0].id), type: "bogus" }, cookie: admin.cookie })).response.status, 400);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: String(roster[0].id), type: "offer", payload: { data: "x".repeat(13000) } }, cookie: admin.cookie })).response.status, 413);
  assert.equal((await call(path, { method: "POST", body: { toPlayerId: "not-in-room", type: "offer", payload: {} }, cookie: admin.cookie })).response.status, 403);
});


test("employees can request entry after midnight and must receive fresh admin approval", async () => {
  const previousNow = testNow;
  testNow = RealDate.parse("2026-11-14T22:30:00.000Z"); // 00:30 in Cairo
  try {
    const { call, db } = await setup();
    const employeeId = (await call("/api/state")).data.employees[0].id;
    const request = await call("/api/employee/request", { method: "POST", body: { employeeId } });
    assert.equal(request.response.status, 200);
    assert.equal(request.data.requiresApproval, true);
    const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
    const pending = (await call("/api/state", { cookie: admin.cookie })).data.pending;
    assert.equal(pending.length, 1);
    assert.equal(pending[0].employee_id, employeeId);
    assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM shifts WHERE resolved_at IS NULL AND received_at IS NULL").get().n, 0);
    const approved = await call("/api/admin/approve", { method: "POST", body: { requestId: pending[0].id }, cookie: admin.cookie });
    assert.equal(approved.response.status, 200);
    const employeeState = await call("/api/state", { cookie: request.cookie });
    assert.equal(employeeState.data.session.role, "employee");
    assert.equal(employeeState.data.session.employeeId, employeeId);
  } finally {
    testNow = previousNow;
  }
});


test("employee target lookup collapses duplicate Arabic sheet names before matching", async () => {
  const { call, env } = await setup();
  const initial = (await call("/api/state")).data;
  const employee = initial.employees[0];
  const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const request = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });

  const originalFetch = globalThis.fetch;
  const emptyRow = [employee.name, ...Array(20).fill(0)];
  const populatedRow = [employee.name + " ", 9, 8, 17, ...Array(17).fill(0)];
  const grandTotalRow = ["الإجمالي الكلي", 100, 200, 300, ...Array(17).fill(0)];
  env.TARGETS_API_URL = "https://targets.test/data";
  env.TARGETS_API_TOKEN = "test-token";
  globalThis.fetch = async () => new Response(JSON.stringify({
    data: [[], [], [], [], [], [], emptyRow, populatedRow, grandTotalRow]
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const targets = await call("/api/targets?refresh=1", { cookie: login.cookie });
    assert.equal(targets.response.status, 200, JSON.stringify(targets.data));
    assert.equal(targets.data.employees.length, 1);
    assert.equal(targets.data.employees[0].target.total, 17);
    assert.equal(Object.hasOwn(targets.data, "totalRow"), false, "grand total must remain admin-only");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("employee target lookup never matches a different full name by shared first-name text", async () => {
  const { call, env } = await setup();
  const initial = (await call("/api/state")).data;
  const employee = initial.employees[0];
  const login = await call("/api/employee/request", { method: "POST", body: { employeeId: employee.id } });
  const admin = await call("/api/admin/login", { method: "POST", body: { password: "local-test-password" } });
  const request = (await call("/api/state", { cookie: admin.cookie })).data.pending[0];
  await call("/api/admin/approve", { method: "POST", body: { requestId: request.id }, cookie: admin.cookie });

  const originalFetch = globalThis.fetch;
  const targetRow = [employee.name + " منصور", ...Array(20).fill(0)];
  env.TARGETS_API_URL = "https://targets.test/data";
  env.TARGETS_API_TOKEN = "test-token";
  globalThis.fetch = async () => new Response(JSON.stringify({
    data: [[], [], [], [], [], [], targetRow, ["موظف تجريبي آخر", ...Array(20).fill(0)]]
  }), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const targets = await call("/api/targets?refresh=1", { cookie: login.cookie });
    assert.equal(targets.response.status, 404, JSON.stringify(targets.data));
    assert.equal(targets.data.reason, "no_candidate");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
