import { classifySearchResult, scoreOpportunity } from "./opportunity-discovery-rules.js";
import { handleOpportunityApi } from "./opportunities.js";

const SEARCHES = [
  "site:facebook.com/posts OR site:facebook.com/groups ستائر مطلوب محتاج المنصورة الدقهلية",
  "site:facebook.com/posts OR site:facebook.com/groups تنجيد انتريه محتاج منجد مصر",
  "site:instagram.com/p ستائر تفصيل محتاج مصر",
  "site:linkedin.com/company OR site:linkedin.com/posts curtain upholstery interior design Egypt",
  "site:facebook.com/pages محل ستائر قماش تنجيد المنصورة الدقهلية",
  "مكاتب تصميم داخلي وتشطيب شقق المنصورة الدقهلية ستائر",
  "تجار ومصانع أقمشة ستائر وتنجيد مصر",
  "site:yellowpages.com.eg ستائر تنجيد أقمشة مصر"
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const decode = value => String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const strip = value => decode(String(value || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

function canonical(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return "";
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) if (/utm_|fbclid|gclid|ref|mibextid/i.test(key)) url.searchParams.delete(key);
    return url.toString();
  } catch { return ""; }
}

function locationOf(text) {
  const value = String(text || "");
  const areas = [
    [/المنصورة|المنصوره|mansoura/i, "المنصورة، الدقهلية، مصر"],
    [/طلخا|talkha/i, "طلخا، الدقهلية، مصر"],
    [/ميت غمر/i, "ميت غمر، الدقهلية، مصر"],
    [/الدقهلية|dakahlia/i, "الدقهلية، مصر"],
    [/دمياط|damietta/i, "دمياط، مصر"],
    [/طنطا|الغربية|tanta|gharbia/i, "الغربية، مصر"],
    [/الزقازيق|الشرقية|zagazig|sharqia/i, "الشرقية، مصر"],
    [/القاهرة|القاهره|cairo/i, "القاهرة، مصر"],
    [/الجيزة|giza/i, "الجيزة، مصر"],
    [/الإسكندرية|الاسكندرية|alexandria/i, "الإسكندرية، مصر"],
    [/مصر|egypt/i, "مصر"]
  ];
  return areas.find(([pattern]) => pattern.test(value))?.[1] || "";
}

function extractResults(html, query, provider) {
  const results = [];
  if (provider === "bing") {
    for (const match of String(html).matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
      const item = match[1];
      const field = name => item.match(new RegExp("<" + name + ">([\\s\\S]*?)</" + name + ">", "i"))?.[1] || "";
      const sourceUrl = canonical(decode(field("link")));
      const title = strip(field("title"));
      const details = strip(field("description"));
      if (sourceUrl && title) results.push({ sourceUrl, title, details, platform: new URL(sourceUrl).hostname.replace(/^www\./, ""), query });
    }
  } else {
    const matches = [...String(html).matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
    for (let i = 0; i < matches.length; i++) {
      let href = decode(matches[i][1] || "");
      try { const redirect = new URL(href, "https://duckduckgo.com"); href = redirect.searchParams.get("uddg") || href; } catch {}
      const sourceUrl = canonical(href), title = strip(matches[i][2]);
      const fragment = String(html).slice(matches[i].index || 0, matches[i + 1]?.index ?? String(html).length);
      const details = strip(fragment.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "");
      if (sourceUrl && title) results.push({ sourceUrl, title, details, platform: new URL(sourceUrl).hostname.replace(/^www\./, ""), query });
    }
  }
  return results;
}

function extractDate(html) {
  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|og:published_time|datePublished|pubdate|date)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|og:published_time|datePublished|pubdate|date)["']/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
    /["']datePublished["']\s*:\s*["']([^"']+)["']/i
  ];
  for (const pattern of patterns) {
    const raw = html.match(pattern)?.[1];
    const time = raw ? Date.parse(raw) : NaN;
    if (Number.isFinite(time) && time <= Date.now()) return new Date(time).toISOString();
  }
  return "";
}

async function get(url, timeout = 10000) {
  const response = await fetch(url, { headers: { "user-agent": "NaguibSelimOpportunityDiscovery/2.0", accept: "text/html,application/rss+xml,application/xml" }, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.text();
}

async function claimRun(db) {
  await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_discovery_state (id INTEGER PRIMARY KEY CHECK(id=1), last_started_at TEXT, last_status TEXT, last_message TEXT, last_finished_at TEXT)").run();
  await db.prepare("INSERT OR IGNORE INTO opportunity_discovery_state(id,last_started_at,last_status) VALUES(1,'2000-01-01 00:00:00','never')").run();
  const claim = await db.prepare("UPDATE opportunity_discovery_state SET last_started_at=CURRENT_TIMESTAMP,last_status='running',last_message='' WHERE id=1 AND (last_started_at IS NULL OR last_started_at<=datetime('now','-3 hours'))").run();
  return Number(claim.meta?.changes || 0) === 1;
}

export async function runOpportunityDiscovery(env, notify) {
  const db = env.DB;
  if (!await claimRun(db)) return { skipped: true, reason: "three-hour interval has not elapsed" };
  try {
    const state = await db.prepare("SELECT last_started_at FROM opportunity_discovery_state WHERE id=1").first();
    const slot = Math.floor(Date.parse(state.last_started_at + "Z") / 10800000) || 0;
    const queries = SEARCHES.slice(slot % SEARCHES.length, slot % SEARCHES.length + 4).concat(
      SEARCHES.slice(0, Math.max(0, slot % SEARCHES.length + 4 - SEARCHES.length))
    );
    const found = [];
    const failures = [];
    for (const query of queries) {
      const endpoints = [
        ["ddg", "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query)],
        ["bing", "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query)]
      ];
      const settled = await Promise.allSettled(endpoints.map(([, url]) => get(url)));
      for (let i = 0; i < settled.length; i++) {
        if (settled[i].status === "fulfilled") found.push(...extractResults(settled[i].value, query, endpoints[i][0]));
        else failures.push(endpoints[i][0] + ": " + (settled[i].reason?.message || "search failed"));
      }
      await sleep(400);
    }
    const unique = new Map();
    for (const item of found) {
      const url = canonical(item.sourceUrl);
      if (!url || unique.has(url)) continue;
      const category = classifySearchResult(item);
      if (!["b2b", "b2c_candidate"].includes(category)) continue;
      const location = locationOf(item.title + " " + item.details + " " + item.query);
      if (!location || /سيناء|شرم الشيخ|دهب|نويبع|طابا|العريش|رفح/i.test(location)) continue;
      let publishedAt = "";
      let evidence = "نتيجة بحث عامة؛ يلزم مراجعة المصدر";
      if (category === "b2c_candidate") {
        try {
          const page = await get(url, 7000);
          publishedAt = extractDate(page);
          evidence = publishedAt ? "منشور عام وتاريخ النشر مستخرج من بيانات الصفحة" : "منشور عام لكن تاريخ النشر غير متاح؛ لم يُوزع";
        } catch { evidence = "تعذر فتح المنشور للتحقق من التاريخ؛ لم يُوزع"; }
      } else {
        evidence = "صفحة نشاط تجاري/مكتب مرتبطة بمجال الستائر أو التنجيد؛ مرشح تجاري يحتاج مراجعة";
      }
      const scored = scoreOpportunity({ ...item, sourceUrl: url, location, publishedAt, category: category === "b2c_candidate" ? "b2c" : "b2b" });
      const eligible = category === "b2b" ? scored.eligibleForDistribution : (scored.eligibleForDistribution && scored.dateVerified);
      unique.set(url, {
        platform: item.platform,
        sourceUrl: url,
        title: item.title,
        details: item.details,
        category: category === "b2c_candidate" ? "b2c" : "b2b",
        location,
        publishedAt,
        evidence,
        confidence: "review",
        eligibleForDistribution: eligible,
        dateVerified: scored.dateVerified,
        score: scored.score
      });
      if (unique.size >= 40) break;
    }
    const items = [...unique.values()].filter(item => item.category === "b2b" || item.eligibleForDistribution);
    if (!items.length) {
      await db.prepare("UPDATE opportunity_discovery_state SET last_status='completed',last_message=?,last_finished_at=CURRENT_TIMESTAMP WHERE id=1").bind("No qualified candidates; scanned " + found.length + "; failures " + failures.length).run();
      return { scanned: found.length, qualified: 0, imported: 0, assigned: 0, failures: failures.length };
    }
    const request = new Request("https://internal.local/api/opportunities/internal-import", {
      method: "POST",
      headers: { authorization: "Bearer " + (env.OPPORTUNITY_INGEST_TOKEN || ""), "content-type": "application/json", origin: "https://internal.local" },
      body: JSON.stringify({ items, distribute: true })
    });
    const response = await handleOpportunityApi(request, env, null, "/api/opportunities/internal-import", notify);
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error("Import failed: " + JSON.stringify(result));
    await db.prepare("UPDATE opportunity_discovery_state SET last_status='completed',last_message=?,last_finished_at=CURRENT_TIMESTAMP WHERE id=1").bind(JSON.stringify({ scanned: found.length, qualified: items.length, ...result, failures: failures.length })).run();
    return { scanned: found.length, qualified: items.length, ...result, failures: failures.length };
  } catch (error) {
    await db.prepare("UPDATE opportunity_discovery_state SET last_status='failed',last_message=?,last_started_at=datetime('now','-2 hours 55 minutes'),last_finished_at=CURRENT_TIMESTAMP WHERE id=1").bind(String(error?.message || error).slice(0, 1000)).run();
    throw error;
  }
}
