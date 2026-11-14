import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/worker.js";

const RealDate = globalThis.Date;
const fixedNow = RealDate.parse("2026-11-14T10:00:00.000Z"); // noon in Cairo
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [fixedNow])); }
  static now() { return fixedNow; }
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
        all() { return { results: raw.prepare(sql).all(...values) }; }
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

test("unauthenticated employee restore cannot mint a session from a public ID", async () => {
  const { call } = await setup();
  const state = await call("/api/state");
  const employeeId = state.data.employees[0].id;
  const restore = await call("/api/employee/restore", { method: "POST", body: { employeeId } });
  assert.equal(restore.response.status, 401);
  assert.equal(restore.cookie, undefined);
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
  const result = await call("/api/targets", { cookie: admin.cookie });
  assert.equal(result.response.status, 502);
  assert.match(result.data.error, /ربط خاص وآمن/);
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

