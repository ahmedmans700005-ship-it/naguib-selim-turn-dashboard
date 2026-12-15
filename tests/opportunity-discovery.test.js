import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {
  canonicalUrl,
  claimDiscoveryRun,
  mergeDuplicateCandidate,
  runOpportunityDiscovery
} from "../src/opportunity-discovery.js";

class DiscoveryFakeD1 {
  constructor() {
    this.claimed = false;
    this.state = {
      id: 1,
      last_started_at: "2000-01-01 00:00:00",
      last_status: "never",
      last_message: "",
      last_finished_at: null
    };
    this.opportunities = [];
    this.events = [];
    this.dedupeKeys = new Set();
    this.employees = [{ id: 1, name: "أحمد", sort_order: 0, active: 1, frozen: 0 }];
  }

  prepare(sql) {
    const db = this;
    let args = [];
    return {
      bind(...values) {
        args = values;
        return this;
      },
      async run() {
        if (sql.startsWith("UPDATE opportunity_discovery_state SET last_started_at=CURRENT_TIMESTAMP")) {
          if (sql.includes("datetime('now','-3 hours')") && db.claimed) return { meta: { changes: 0 } };
          db.claimed = true;
          db.state.last_started_at = new Date().toISOString().slice(0, 19).replace("T", " ");
          db.state.last_status = "running";
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE opportunity_discovery_state SET last_status=")) {
          db.state.last_status = sql.includes("'completed'") ? "completed" : "failed";
          db.state.last_message = String(args[0] || "");
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO opportunities(")) {
          const [platform, sourceUrl, sourceKey, title, details, category, location, publishedAt, evidence, confidence] = args;
          const id = db.opportunities.length + 1;
          db.opportunities.push({
            id,
            platform,
            source_url: sourceUrl,
            source_key: sourceKey,
            title,
            details,
            category,
            location,
            published_at: publishedAt,
            evidence,
            confidence,
            status: "pending",
            assigned_role: null,
            assigned_employee_id: null
          });
          return { meta: { last_row_id: id, changes: 1 } };
        }
        if (sql.startsWith("UPDATE opportunities SET status='assigned'")) {
          const [role, employeeId, id] = args;
          const row = db.opportunities.find(x => x.id === id && x.status === "pending");
          if (row) Object.assign(row, { status: "assigned", assigned_role: role, assigned_employee_id: employeeId });
          return { meta: { changes: row ? 1 : 0 } };
        }
        if (sql.startsWith("INSERT OR IGNORE INTO opportunity_dedupe_registry")) {
          for (const key of args) db.dedupeKeys.add(key);
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO opportunity_events")) {
          db.events.push(args);
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 1 } };
      },
      async all() {
        if (sql.startsWith("SELECT id,name,sort_order FROM employees WHERE active=1 AND frozen=0")) {
          return { results: db.employees };
        }
        if (sql.startsWith("SELECT id FROM opportunities WHERE id IN")) {
          const category = args[args.length - 1];
          const selected = new Set(args.slice(0, -1).map(Number));
          return { results: db.opportunities.filter(x => selected.has(x.id) && x.category === category && x.status === "pending").map(x => ({ id: x.id })) };
        }
        if (sql.startsWith("SELECT id FROM opportunities")) {
          return { results: db.opportunities.filter(x => x.status === "pending").map(x => ({ id: x.id })) };
        }
        return { results: [] };
      },
      async first() {
        if (sql.startsWith("SELECT last_started_at FROM opportunity_discovery_state")) {
          return { last_started_at: db.state.last_started_at };
        }
        if (sql === "SELECT id FROM opportunities WHERE source_key=?") {
          const match = db.opportunities.find(x => x.source_key === args[0]);
          return match ? { id: match.id } : null;
        }
        if (sql === "SELECT opportunity_id AS id FROM opportunity_sources WHERE canonical_url=?") {
          const match = db.opportunities.find(x => x.source_url === args[0]);
          return match ? { id: match.id } : null;
        }
        if (sql.startsWith("SELECT dedupe_key FROM opportunity_dedupe_registry")) {
          const hit = args.find(k => db.dedupeKeys.has(k));
          return hit ? { dedupe_key: hit } : null;
        }
        if (sql.includes("FROM shifts s JOIN employees e")) {
          return { employee_id: 1 };
        }
        if (sql === "SELECT sort_order FROM employees WHERE id=?") {
          return { sort_order: 0 };
        }
        if (sql === "SELECT last_seen FROM target_presence WHERE id=1") {
          return { last_seen: Date.now() };
        }
        if (sql.startsWith("SELECT id,category FROM opportunities WHERE id=?")) {
          return db.opportunities.find(x => x.id === args[0]) || null;
        }
        return null;
      }
    };
  }
}

test("canonicalUrl strips tracking parameters and rejects non-https URLs", () => {
  assert.equal(
    canonicalUrl("https://www.facebook.com/curtainshop/?fbclid=123&utm_source=bing#top"),
    "https://www.facebook.com/curtainshop/"
  );
  assert.equal(canonicalUrl("http://example.com/page"), "");
});

test("mergeDuplicateCandidate preserves specific Egypt location and publishedAt", () => {
  const merged = mergeDuplicateCandidate(
    { title: "معرض ستائر", details: "تفصيل ستائر", location: "مصر", publishedAt: "", category: "b2b", evidence: "ddg" },
    { title: "", details: "أقمشة ستائر فاخرة", location: "المنصورة، الدقهلية، مصر", publishedAt: "2026-12-08T10:00:00Z", category: "b2b", evidence: "bing" }
  );
  assert.equal(merged.location, "المنصورة، الدقهلية، مصر");
  assert.equal(merged.publishedAt, "2026-12-08T10:00:00Z");
  assert.ok(merged.details.includes("تفصيل ستائر") && merged.details.includes("أقمشة ستائر فاخرة"));
});

test("claimDiscoveryRun allows one run per 3-hour window and skips duplicate invocations", async () => {
  const db = new DiscoveryFakeD1();
  assert.equal(await claimDiscoveryRun(db), true);
  assert.equal(await claimDiscoveryRun(db), false);
});

test("runOpportunityDiscovery deduplicates, respects subrequest budget, and skips duplicate cron runs", async () => {
  const db = new DiscoveryFakeD1();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  const recentIso = new Date(Date.now() - 2 * 3600 * 1000).toISOString();

  globalThis.fetch = async url => {
    fetchCount++;
    const target = String(url);
    if (target.includes("api.apify.com/v2/acts/apify~facebook-groups-scraper")) {
      return new Response(JSON.stringify([
        {
          url: "https://www.facebook.com/groups/118654150191817/posts/555666777/",
          time: recentIso,
          text: "عايزة حد يفصل ستائر بلاك اوت وشيفون لشقتي في المنصورة",
          user: { name: "سارة أحمد", url: "https://www.facebook.com/sara.ahmed" },
          topComments: [{ authorName: "محل النور", text: "تواصل 01099887766" }]
        }
      ]), { status: 200 });
    }
    if (target.includes("google.serper.dev/search")) {
      return new Response(JSON.stringify({
        organic: [
          {
            title: "ورشة تفصيل ستائر وتنجيد المنصورة",
            link: "https://www.facebook.com/groups/curtains.mansoura/posts/101010/?utm_source=google",
            snippet: "تفصيل ستائر بلاك اوت وتنجيد المنصورة الدقهلية للتواصل 01012345678",
            date: "1 day ago"
          },
          {
            title: "محتاج حد يفصل ستائر لشقتي في المنصورة",
            link: "https://www.facebook.com/groups/123/posts/999/",
            snippet: "عايز أعرف السعر والمعاينة",
            date: "1 day ago"
          }
        ]
      }), { status: 200 });
    }
    if (target.includes("api.tavily.com/search")) {
      return new Response(JSON.stringify({
        results: [
          {
            title: "مكتب هندسي النور للتصميم الداخلي والتشطيبات",
            url: "https://www.facebook.com/groups/curtains.mansoura/posts/101010/",
            content: "أقمشة ستائر وتشطيبات في المنصورة"
          },
          {
            title: "معرض النور لستائر المنصورة",
            url: "https://www.facebook.com/alnoor.curtains/",
            content: "معرض ومتجر أقمشة ستائر وتنجيد في المنصورة، تواصل معنا لتفصيل الستائر"
          }
        ]
      }), { status: 200 });
    }
    if (target.includes("overpass.private.coffee")) {
      return new Response(JSON.stringify({
        elements: [{ type: "node", id: 777, tags: { name: "ستائر الدلتا الحديثة", shop: "curtain", phone: "01000000000" } }]
      }), { status: 200 });
    }
    if (target.includes("facebook.com/groups/123/posts/999/")) {
      return new Response(`<meta property="article:published_time" content="${recentIso}">`, { status: 200 });
    }
    return new Response("", { status: 404 });
  };

  try {
    const notifications = [];
    const env = { DB: db, OPPORTUNITY_INGEST_TOKEN: "test-secret", APIFY_TOKEN: "a-key", SERPER_API_KEY: "s-key", TAVILY_API_KEY: "t-key" };
    const first = await runOpportunityDiscovery(env, (...args) => notifications.push(args));
    assert.equal(first.deepSearchEnabled, true);
    assert.equal(first.qualified, 5);
    assert.equal(first.created, 5);
    assert.equal(first.assigned, 5);
    assert.ok(fetchCount < 25, `Expected fewer than 25 subrequests, got ${fetchCount}`);
    assert.equal(notifications.length, 5);

    const second = await runOpportunityDiscovery(env, () => {});
    assert.deepEqual(second, { skipped: true, reason: "three-hour interval has not elapsed" });

    const forced = await runOpportunityDiscovery(env, () => {}, { force: true });
    assert.equal(forced.duplicates, 5);
    assert.equal(forced.created, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("dashboard inline script in public/index.html has valid JavaScript syntax", () => {
  const html = fs.readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "Expected inline <script> in public/index.html");
  assert.doesNotThrow(() => new vm.Script(match[1], { filename: "public/index.html" }));
});
