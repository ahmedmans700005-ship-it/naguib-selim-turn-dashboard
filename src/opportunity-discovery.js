import { classifyOsmBusiness, classifySearchResult, scoreOpportunity } from "./opportunity-discovery-rules.js";
import { handleOpportunityApi } from "./opportunities.js";

const SEARCHES = [
  "site:facebook.com/groups أقمشة ستائر تنجيد بيع مصر",
  "site:facebook.com/groups ستائر مفروشات المنصورة الدقهلية دمياط طنطا",
  "site:facebook.com/groups تشطيبات ديكور مكاتب هندسية ستائر مصر",
  "site:facebook.com/pages OR site:facebook.com بيع أقمشة ستائر تنجيد المنصورة الدقهلية مصر",
  "site:facebook.com/pages OR site:facebook.com مكتب هندسي استشارات هندسية تشطيبات ديكور المنصورة القاهرة",
  "site:facebook.com/posts OR site:facebook.com/groups ستائر تفصيل بلاك اوت محتاج المنصورة الدقهلية",
  "site:facebook.com/posts OR site:facebook.com/groups حد يعرف محل ستائر شيفون تول المنصورة طلخا دمياط",
  "site:facebook.com/posts OR site:facebook.com/groups تنجيد انتريه ركنة صالون قماش كتان قطيفة مصر",
  "site:facebook.com/posts OR site:facebook.com/groups مطلوب منجد شاطر قماش شانيليا بوكلت القاهرة الجيزة",
  "site:facebook.com/posts OR site:facebook.com/groups قماش ستائر اوت دور كوشنز شقة جديدة مصر",
  "site:instagram.com/p OR site:instagram.com ستائر تفصيل بلاك اوت أقمشة تنجيد مصر",
  "site:x.com/status OR site:twitter.com/status ستائر تنجيد انتريه قماش مصر",
  "site:linkedin.com/company OR site:linkedin.com/posts curtain upholstery interior design engineering office Egypt",
  "مكاتب هندسية تصميم داخلي وتشطيب شقق المنصورة الدقهلية دمياط طنطا",
  "مكاتب هندسية تشطيبات فندقية ستائر بلاك اوت اقمشة تنجيد القاهرة الجيزة الإسكندرية",
  "تجار ومصانع وورش تنجيد أقمشة ستائر كتان قطيفة شانيليا مصر",
  "site:yellowpages.com.eg ستائر تنجيد أقمشة مكاتب هندسية ديكور مصر",
  "site:souqteb.com مطلوب ستائر بلاك اوت تنجيد فندقي طبي مصر",
  "site:kompass.com curtains upholstery interior textile engineering Egypt",
  "ستائر رول بلاك اوت شيفون قماش تنجيد أوت دور تشطيب عيادة فندق مكتب مصر"
];

const NEWS_QUERIES = [
  "تشطيبات فنادق مكاتب ستائر ديكور مصر",
  "سوق الأثاث والتنجيد والمفروشات دمياط المنصورة مصر",
  "مشروعات سكنية تشطيب ديكور داخلي المنصورة القاهرة مصر"
];

// Each entry uses a bounded geographic box for one target governorate so Overpass
// completes in a single Worker subrequest with zero Nominatim reverse-geocoding calls.
const OSM_GOVERNORATES = [
  { name: "المنصورة، الدقهلية، مصر", bbox: "30.85,31.20,31.35,31.75" },
  { name: "دمياط، مصر", bbox: "31.25,31.55,31.55,32.00" },
  { name: "طنطا، الغربية، مصر", bbox: "30.65,30.80,31.05,31.25" },
  { name: "الزقازيق، الشرقية، مصر", bbox: "30.40,31.30,30.85,31.85" },
  { name: "القاهرة، مصر", bbox: "29.90,31.15,30.20,31.55" },
  { name: "الجيزة، مصر", bbox: "29.90,30.90,30.15,31.25" },
  { name: "الإسكندرية، مصر", bbox: "31.10,29.80,31.35,30.15" },
  { name: "شبين الكوم، المنوفية، مصر", bbox: "30.40,30.85,30.70,31.20" }
];

const CRUST_LOCATIONS = [
  "Mansoura, Dakahlia, Egypt",
  "Damietta, Egypt",
  "Tanta, Gharbia, Egypt",
  "Zagazig, Sharqia, Egypt",
  "Kafr El Sheikh, Egypt",
  "Shibin El Kom, Menoufia, Egypt",
  "Cairo, Egypt",
  "Giza, Egypt",
  "Alexandria, Egypt",
  "Damanhur, Beheira, Egypt"
];

const MAX_DATE_CHECKS = 15;
const QUERIES_PER_RUN = 5;
const MAX_OSM_PER_RUN = 12;

const clean = value => String(value ?? "").trim();
const first = (...values) => values.map(clean).find(Boolean) || "";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const decode = value => String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const strip = value => decode(String(value || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

export function canonicalUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return "";
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/utm_|fbclid|gclid|ref|mibextid/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return "";
  }
}

export function hasSpecificEgyptLocation(value = "") {
  return /(القاهرة|القاهره|الجيزة|الجيزه|الإسكندرية|الاسكندرية|الدقهلية|الدقهليه|المنصورة|المنصوره|طلخا|ميت غمر|أجا|اجا|دكرنس|شربين|بلقاس|دمياط|طنطا|الغربية|الغربيه|الشرقية|الشرقيه|الزقازيق|كفر الشيخ|المنوفية|المنوفيه|البحيرة|البحيره|بني سويف|الفيوم|المنيا|أسيوط|اسيوط|سوهاج|قنا|الأقصر|الاقصر|أسوان|اسوان|بورسعيد|الإسماعيلية|الاسماعيلية|السويس|القليوبية|شبين الكوم|العاشر من رمضان|مدينة نصر|القاهرة الجديدة|cairo|giza|alexandria|dakahlia|mansoura|talkha|damietta|tanta|gharbia|sharqia|zagazig)/i.test(String(value || ""));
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
    [/شبين الكوم|المنوفية|menoufia/i, "المنوفية، مصر"],
    [/القاهرة|القاهره|مدينة نصر|التجمع|مدينتي|حلوان|المعادي|cairo/i, "القاهرة، مصر"],
    [/الجيزة|6 اكتوبر|الشيخ زايد|فيصل|giza/i, "الجيزة، مصر"],
    [/الإسكندرية|الاسكندرية|لوران|سموحة|alexandria/i, "الإسكندرية، مصر"],
    [/مصر|egypt/i, "مصر"]
  ];
  return areas.find(([pattern]) => pattern.test(value))?.[1] || "";
}

export function mergeDuplicateCandidate(existing, incoming) {
  const location = hasSpecificEgyptLocation(incoming.location) && !hasSpecificEgyptLocation(existing.location)
    ? incoming.location
    : existing.location;
  const details = [...new Set([existing.details, incoming.details].map(clean).filter(Boolean))].join("; ").slice(0, 5000);
  const evidence = [...new Set([existing.evidence, incoming.evidence].map(clean).filter(Boolean))].join("; ").slice(0, 2500);
  const publishedAt = existing.publishedAt || incoming.publishedAt || "";
  const category = existing.category === "b2c_candidate" || incoming.category === "b2c_candidate"
    ? "b2c_candidate"
    : existing.category === "b2b" || incoming.category === "b2b" ? "b2b" : "review";
  return { ...existing, title: existing.title || incoming.title, details, evidence, location, publishedAt, category };
}

function extractResults(html, query, provider) {
  const results = [];
  if (provider === "bing" || provider === "gnews") {
    for (const match of String(html).matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
      const item = match[1];
      const field = name => item.match(new RegExp("<" + name + ">([\\s\\S]*?)</" + name + ">", "i"))?.[1] || "";
      const sourceUrl = canonicalUrl(decode(field("link")));
      const title = strip(field("title"));
      const details = strip(field("description"));
      const pubRaw = strip(field("pubDate"));
      const pubTime = pubRaw ? Date.parse(pubRaw) : NaN;
      const publishedAt = Number.isFinite(pubTime) && pubTime <= Date.now() ? new Date(pubTime).toISOString() : "";
      if (sourceUrl && title) {
        results.push({ sourceUrl, title, details, publishedAt, platform: new URL(sourceUrl).hostname.replace(/^www\./, ""), query });
      }
    }
    return results;
  }

  const matches = [...String(html).matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  for (let i = 0; i < matches.length; i++) {
    let href = decode(matches[i][1] || "");
    try {
      const redirect = new URL(href, "https://duckduckgo.com");
      href = redirect.searchParams.get("uddg") || href;
    } catch {}
    const sourceUrl = canonicalUrl(href);
    const title = strip(matches[i][2]);
    const fragment = String(html).slice(matches[i].index || 0, matches[i + 1]?.index ?? String(html).length);
    const details = strip(fragment.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || "");
    if (sourceUrl && title) {
      results.push({ sourceUrl, title, details, platform: new URL(sourceUrl).hostname.replace(/^www\./, ""), query });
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
    const raw = String(html).match(pattern)?.[1];
    const time = raw ? Date.parse(raw) : NaN;
    if (Number.isFinite(time) && time <= Date.now()) return new Date(time).toISOString();
  }
  return "";
}

async function getText(url, timeout = 9000) {
  const response = await fetch(url, {
    headers: { "user-agent": "NaguibSelimOpportunityDiscovery/2.0", accept: "text/html,application/rss+xml,application/xml" },
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.text();
}

async function searchOsmGovernorate(slot) {
  const area = OSM_GOVERNORATES[slot % OSM_GOVERNORATES.length];
  const query = `[out:json][timeout:12];(nwr["shop"~"curtain|upholstery|fabric"](${area.bbox});nwr["craft"="upholsterer"](${area.bbox});nwr["office"~"interior_design|architect|construction_company"](${area.bbox}););out center ${MAX_OSM_PER_RUN * 2};`;
  try {
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "data=" + encodeURIComponent(query),
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) return [];
    const payload = await response.json();
    const out = [];
    for (const el of payload.elements || []) {
      const tags = el.tags || {};
      const title = first(tags["name:ar"], tags.name, tags.brand);
      if (!title) continue;
      const type = tags.shop || tags.craft || tags.office || "business";
      const category = classifyOsmBusiness(type, title);
      if (category !== "b2b") continue;
      const phone = first(tags.phone, tags["contact:phone"]);
      const website = first(tags.website, tags["contact:website"]);
      const street = [tags["addr:city"], tags["addr:suburb"], tags["addr:street"]].filter(Boolean).join("، ");
      const location = street ? `${street}، ${area.name}` : area.name;
      const id = `${el.type}/${el.id}`;
      out.push({
        platform: "OpenStreetMap",
        sourceUrl: "https://www.openstreetmap.org/" + id,
        identity: "osm|" + id,
        title,
        details: [
          `نشاط مسجل على الخريطة: ${type}`,
          phone ? `هاتف: ${phone}` : "",
          website ? `موقع: ${website}` : ""
        ].filter(Boolean).join("؛ "),
        category: "b2b",
        location,
        evidence: `خريطة OpenStreetMap (${id}) في ${area.name}`,
        query: area.name
      });
      if (out.length >= MAX_OSM_PER_RUN) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function searchCrustApi(env, slot) {
  if (!env?.CRUSTAPI_API_KEY) return [];
  const location = CRUST_LOCATIONS[slot % CRUST_LOCATIONS.length];
  const params = new URLSearchParams({
    type: "maps",
    q: "curtain shop upholstery shop curtain fabric store upholsterer",
    location,
    limit: "3"
  });
  try {
    const response = await fetch("https://crustapi.com/v1/search?" + params, {
      headers: { "x-api-key": env.CRUSTAPI_API_KEY, accept: "application/json" },
      signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) return [];
    const payload = await response.json();
    const places = Array.isArray(payload.places) ? payload.places : Array.isArray(payload.results) ? payload.results : [];
    return places.slice(0, 3).map(place => {
      const title = first(place.title, place.name, place.businessName, place.displayName?.text);
      const address = first(place.address, place.formattedAddress, place.fullAddress, place.vicinity);
      const categories = Array.isArray(place.types) ? place.types.join(", ") : first(place.category, place.type, place.primaryType);
      const direct = first(place.url, place.googleMapsUrl, place.mapsUrl, place.link);
      const placeId = first(place.placeId, place.place_id);
      const sourceUrl = direct.startsWith("https://")
        ? direct
        : "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(title + " " + (address || location)) + (placeId ? "&query_place_id=" + encodeURIComponent(placeId) : "");
      return {
        platform: "CrustAPI Google Maps",
        sourceUrl,
        title,
        identity: first(placeId, title + "|" + address),
        details: [categories, address].filter(Boolean).join("; "),
        location: address || location,
        query: location
      };
    }).filter(item => item.title && item.sourceUrl);
  } catch {
    return [];
  }
}

export async function claimDiscoveryRun(db, force = false) {
  await db.prepare("CREATE TABLE IF NOT EXISTS opportunity_discovery_state (id INTEGER PRIMARY KEY CHECK(id=1), last_started_at TEXT, last_status TEXT, last_message TEXT, last_finished_at TEXT)").run();
  await db.prepare("INSERT OR IGNORE INTO opportunity_discovery_state(id,last_started_at,last_status) VALUES(1,'2000-01-01 00:00:00','never')").run();
  const where = force
    ? "WHERE id=1"
    : "WHERE id=1 AND (last_started_at IS NULL OR last_started_at<=datetime('now','-3 hours'))";
  const claim = await db.prepare("UPDATE opportunity_discovery_state SET last_started_at=CURRENT_TIMESTAMP,last_status='running',last_message='' " + where).run();
  return Number(claim.meta?.changes || 0) === 1;
}

/**
 * Runs scheduled opportunity discovery inside Cloudflare Workers once every 3 hours,
 * combining DuckDuckGo, Bing RSS, Google News RSS, OpenStreetMap Overpass, and optional CrustAPI,
 * then deduplicates, scores, imports, and distributes leads to staff.
 */
export async function runOpportunityDiscovery(env, notify, options = {}) {
  const db = env.DB;
  const force = Boolean(options?.force);
  if (!env.OPPORTUNITY_INGEST_TOKEN) return { skipped: true, reason: "OPPORTUNITY_INGEST_TOKEN not configured" };
  if (!await claimDiscoveryRun(db, force)) return { skipped: true, reason: "three-hour interval has not elapsed" };

  try {
    const state = await db.prepare("SELECT last_started_at FROM opportunity_discovery_state WHERE id=1").first();
    const slot = Math.floor(Date.parse((state?.last_started_at || "") + "Z") / 10800000) || 0;
    const queries = Array.from({ length: QUERIES_PER_RUN }, (_, i) => SEARCHES[(slot + i) % SEARCHES.length]);
    const found = [];
    const failures = [];

    for (const query of queries) {
      const endpoints = [
        ["ddg", "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query)],
        ["bing", "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query)]
      ];
      const settled = await Promise.allSettled(endpoints.map(([, url]) => getText(url)));
      for (let i = 0; i < settled.length; i++) {
        if (settled[i].status === "fulfilled") found.push(...extractResults(settled[i].value, query, endpoints[i][0]));
        else failures.push(endpoints[i][0] + ": " + (settled[i].reason?.message || "search failed"));
      }
      await sleep(200);
    }

    const newsQuery = NEWS_QUERIES[slot % NEWS_QUERIES.length];
    const [newsSettled, osmResults, crustResults] = await Promise.all([
      getText("https://news.google.com/rss/search?q=" + encodeURIComponent(newsQuery) + "&hl=ar&gl=EG&ceid=EG:ar")
        .then(xml => extractResults(xml, newsQuery, "gnews"))
        .catch(() => []),
      searchOsmGovernorate(slot),
      searchCrustApi(env, slot)
    ]);

    const merged = new Map();
    for (const item of [...found, ...newsSettled, ...osmResults, ...crustResults]) {
      const url = canonicalUrl(item.sourceUrl);
      if (!url) continue;
      const candidate = {
        ...item,
        sourceUrl: url,
        location: item.location || locationOf(item.title + " " + item.details + " " + item.query),
        category: item.category || classifySearchResult(item)
      };
      merged.set(url, merged.has(url) ? mergeDuplicateCandidate(merged.get(url), candidate) : candidate);
    }

    const items = [];
    let dateChecks = 0;
    for (const item of merged.values()) {
      if (!["b2b", "b2c_candidate"].includes(item.category)) continue;
      if (!item.location || /سيناء|شرم الشيخ|دهب|نويبع|طابا|العريش|رفح/i.test(item.location)) continue;

      let publishedAt = item.publishedAt || "";
      let evidence = item.evidence || "صفحة نشاط تجاري/مكتب مرتبطة بمجال الستائر أو التنجيد؛ مرشح تجاري يحتاج مراجعة";
      if (item.category === "b2c_candidate") {
        if (!publishedAt && dateChecks < MAX_DATE_CHECKS) {
          dateChecks++;
          try {
            publishedAt = extractDate(await getText(item.sourceUrl, 6000));
            evidence = publishedAt ? "منشور عام وتاريخ النشر مستخرج من بيانات الصفحة" : "منشور عام لكن تاريخ النشر غير متاح؛ لم يُوزع";
          } catch {
            evidence = "تعذر فتح المنشور للتحقق من التاريخ؛ لم يُوزع";
          }
        } else if (!publishedAt) {
          evidence = "تجاوز حد فحص التاريخ لهذه الدورة؛ لم يُوزع";
        }
      }

      const targetCategory = item.category === "b2c_candidate" ? "b2c" : "b2b";
      const scored = scoreOpportunity({ ...item, publishedAt, category: targetCategory });
      const eligible = targetCategory === "b2b" ? scored.eligibleForDistribution : (scored.eligibleForDistribution && scored.dateVerified);
      if (targetCategory === "b2c" && !eligible) continue;

      items.push({
        platform: item.platform,
        sourceUrl: item.sourceUrl,
        identity: item.identity || "",
        title: item.title,
        details: item.details,
        category: targetCategory,
        location: item.location,
        publishedAt,
        evidence,
        confidence: "review",
        eligibleForDistribution: eligible,
        dateVerified: scored.dateVerified,
        score: scored.score
      });
      if (items.length >= 40) break;
    }

    const totalScanned = found.length + newsSettled.length + osmResults.length + crustResults.length;
    if (!items.length) {
      await db.prepare("UPDATE opportunity_discovery_state SET last_status='completed',last_message=?,last_finished_at=CURRENT_TIMESTAMP WHERE id=1")
        .bind("No qualified candidates; scanned " + totalScanned + "; failures " + failures.length).run();
      return { scanned: totalScanned, qualified: 0, created: 0, assigned: 0, failures: failures.length };
    }

    const request = new Request("https://internal.local/api/opportunities/internal-import", {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.OPPORTUNITY_INGEST_TOKEN,
        "content-type": "application/json",
        origin: "https://internal.local"
      },
      body: JSON.stringify({ items, distribute: true })
    });
    const response = await handleOpportunityApi(request, env, null, "/api/opportunities/internal-import", notify);
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error("Import failed: " + JSON.stringify(result));

    await db.prepare("UPDATE opportunity_discovery_state SET last_status='completed',last_message=?,last_finished_at=CURRENT_TIMESTAMP WHERE id=1")
      .bind(JSON.stringify({ scanned: totalScanned, qualified: items.length, ...result, failures: failures.length })).run();
    return { scanned: totalScanned, qualified: items.length, ...result, failures: failures.length };
  } catch (error) {
    await db.prepare("UPDATE opportunity_discovery_state SET last_status='failed',last_message=?,last_started_at=datetime('now','-2 hours 55 minutes'),last_finished_at=CURRENT_TIMESTAMP WHERE id=1")
      .bind(String(error?.message || error).slice(0, 1000)).run();
    throw error;
  }
}
