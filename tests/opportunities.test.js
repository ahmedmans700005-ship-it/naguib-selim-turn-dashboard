import test from "node:test";
import assert from "node:assert/strict";
import { assignQueued, processOpportunityTimeouts, mergeDuplicateOpportunity, opportunitySourceKey } from "../src/opportunities.js";

const staff = [
  ["أحمد", 1], ["عبدالله", 2], ["عبدالرحمن", 3], ["إبراهيم", 4], ["محمد", 5]
].map(([name, id], sort_order) => ({ id, name, sort_order, active: 1, frozen: 0 }));

class FakeD1 {
  constructor() {
    this.employees = staff.map(x => ({ ...x }));
    this.opportunities = [];
    this.events = [];
    this.settings = { b2c: 0, b2b: 0 };
    this.now = "2026-11-30 16:00:00";
    this.currentTurnEmployeeId = 4;
  }
  prepare(sql) {
    const db = this;
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async run() {
        if (sql.startsWith("UPDATE opportunities SET status='assigned'")) {
          const [role, employeeId, id] = args;
          const row = db.opportunities.find(x => x.id === id && x.status === "pending");
          if (row) Object.assign(row, { status: "assigned", assigned_role: role, assigned_employee_id: employeeId, assigned_at: db.now });
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.startsWith("UPDATE opportunity_settings")) {
          db.settings[args[1]] = args[0];
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE opportunities SET assigned_role")) {
          const [role, employeeId, id, oldTime] = args;
          const row = db.opportunities.find(x => x.id === id && x.status === "assigned" && x.assigned_at === oldTime);
          if (row) Object.assign(row, { assigned_role: role, assigned_employee_id: employeeId, assigned_at: db.now });
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.startsWith("UPDATE opportunities SET details=")) {
          const [details, evidence, id] = args;
          const row = db.opportunities.find(x => x.id === id);
          if (row) Object.assign(row, { details, evidence });
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.startsWith("INSERT INTO opportunity_events")) {
          db.events.push({ sql, args });
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
      async all() {
        if (sql.startsWith("SELECT id,name,sort_order FROM employees")) return { results: db.employees };
        if (sql.startsWith("SELECT id FROM opportunities")) {
          const category = args[0];
          return { results: db.opportunities.filter(x => x.category === category && x.status === "pending").sort((a,b) => a.id-b.id).map(x => ({ id: x.id })) };
        }
        if (sql.startsWith("SELECT id,category,assigned_role")) return { results: db.opportunities.filter(x => x.expired && x.status === "assigned") };
        return { results: [] };
      },
      async first() {
        if (sql.includes("FROM shifts s JOIN employees e") && sql.includes("resolved_at IS NULL")) return db.currentTurnEmployeeId == null ? null : { employee_id: db.currentTurnEmployeeId };
        if (sql.startsWith("SELECT cursor_index")) return { cursor_index: db.settings[args[0]] };
        if (sql.startsWith("SELECT id,details,evidence")) return db.opportunities.find(x => x.source_key === args[0]) || null;
        return null;
      }
    };
  }
}

test("B2C and B2B assignments start with the live turn holder and follow board order", async () => {
  const db = new FakeD1();
  db.currentTurnEmployeeId = 4; // إبراهيم is currently on turn in the live board.
  for (let id = 1; id <= 6; id++) db.opportunities.push({ id, category: "b2c", status: "pending" });
  for (let id = 7; id <= 13; id++) db.opportunities.push({ id, category: "b2b", status: "pending" });
  const count = await assignQueued(db, { role: "admin" });
  assert.equal(count, 13);
  assert.deepEqual(db.opportunities.filter(x => x.category === "b2c").map(x => x.assigned_employee_id), [4,5,1,2,3,4]);
  assert.deepEqual(db.opportunities.filter(x => x.category === "b2b").map(x => x.assigned_role === "target" ? "طارق" : x.assigned_employee_id), [4,5,"طارق",1,2,3,4]);
  assert.equal(db.opportunities.filter(x => x.category === "b2c" && x.assigned_role === "target").length, 0);
  assert.equal(db.opportunities.filter(x => x.category === "b2b" && x.assigned_role === "target").length, 1);
});

test("distribution stops safely when the live board has no current turn holder", async () => {
  const db = new FakeD1();
  db.currentTurnEmployeeId = null;
  db.opportunities.push({ id: 30, category: "b2c", status: "pending" });
  assert.equal(await assignQueued(db, { role: "admin" }), 0);
  assert.equal(db.opportunities[0].status, "pending");
});

test("the same explicitly identified lead and request deduplicates across platforms", () => {
  const facebook = opportunitySourceKey({ identity: "ورشة النور", title: "مطلوب أقمشة ستائر", location: "المنصورة" }, "b2b", "https://facebook.com/post/1");
  const instagram = opportunitySourceKey({ identity: "ورشة النور", title: "مطلوب أقمشة ستائر", location: "المنصورة" }, "b2b", "https://instagram.com/p/2");
  assert.equal(facebook, instagram);
});

test("an expired opportunity moves from Ahmed to the next employee", async () => {
  const db = new FakeD1();
  db.opportunities.push({ id: 20, category: "b2b", status: "assigned", assigned_role: "employee", assigned_employee_id: 1, assigned_at: "2026-11-30 13:00:00", expired: true });
  const moved = await processOpportunityTimeouts(db);
  assert.equal(moved, 1);
  assert.equal(db.opportunities[0].assigned_employee_id, 2);
  assert.equal(db.opportunities[0].assigned_role, "employee");
});

test("duplicate post comments are appended to one opportunity without repeating text", async () => {
  const db = new FakeD1();
  db.opportunities.push({ id: 42, source_key: "Facebook|post42", details: "طلب ستائر", evidence: "تعليق يطلب السعر" });
  const item = { details: "تعليق يطلب سعر الجملة", evidence: "تعليق إضافي من نفس المنشور" };
  await mergeDuplicateOpportunity(db, "Facebook|post42", item, { role: "admin" });
  await mergeDuplicateOpportunity(db, "Facebook|post42", item, { role: "admin" });
  assert.match(db.opportunities[0].details, /طلب ستائر[\s\S]*تعليق يطلب سعر الجملة/);
  assert.equal((db.opportunities[0].details.match(/تعليق يطلب سعر الجملة/g) || []).length, 1);
  assert.match(db.opportunities[0].evidence, /تعليق إضافي من نفس المنشور/);
});
