import { classifyOsmBusiness, classifySearchResult, scoreOpportunity } from "./opportunity-discovery-rules.js";
import { handleOpportunityApi } from "./opportunities.js";

const DEEP_GROUP_QUERIES = [
  'site:facebook.com/groups/*/posts ("محتاج" OR "عايز" OR "عايزة" OR "عاوزة") ("ستائر" OR "ستاير" OR "بلاك اوت") مصر',
  'site:facebook.com/groups/*/permalink ("محتاج" OR "عايز" OR "عايزة") ("تفصيل ستائر" OR "منجد" OR "تنجيد") مصر',
  'site:facebook.com/*/posts ("مين يعرف" OR "حد يعرف" OR "عايزة") ("قماش ستائر" OR "قماش تنجيد" OR "ستاير") مصر',
  'site:facebook.com/groups/*/posts ("شقتي" OR "الانتريه" OR "الركنة" OR "الصالون") ("منجد" OR "تنجيد" OR "ستائر") مصر',
  'site:facebook.com/groups/*/posts ("بكام" OR "اسعار" OR "مقاس") ("ستائر" OR "بلاك اوت" OR "شيفون" OR "تنجيد") مصر',
  'site:facebook.com/groups/*/posts ("عروسة" OR "بجهز" OR "في حد كويس") ("ستائر" OR "ستاير" OR "منجد" OR "تنجيد") مصر',
  'site:facebook.com/groups/*/posts ("قماش ستائر" OR "قماش تنجيد" OR "شانيل" OR "بوكلت" OR "كتان" OR "قطيفة") ("فين" OR "بكام" OR "عايزة") مصر',
  'site:facebook.com/*/posts ("محتاج حد يفصل ستائر" OR "عايز منجد شاطر" OR "حد يعرف مكان قماش") مصر',
  'site:instagram.com/p ("محتاج" OR "عايزة" OR "بكام") ("ستائر" OR "قماش" OR "تنجيد") مصر',
  'site:facebook.com/groups/*/posts ("منجد" OR "تفصيل ستائر" OR "ورشة تنجيد") ("010" OR "011" OR "012" OR "015") مصر',
  '"مكتب هندسي" "ديكور داخلي" "المنصورة" OR "الدقهلية" OR "دمياط" OR "القاهرة"',
  '"معرض ستائر" "بلاك اوت" "شيفون" "كتان" ("010" OR "011" OR "012" OR "015") مصر'
];

const TAVILY_SOCIAL_QUERIES = [
  "منشور فيسبوك عايزة حد يفصل ستائر لشقتي او منجد شاطر في مصر",
  "منشور جروب فيسبوك محتاج قماش ستائر بلاك اوت او تنجيد انتريه في مصر",
  "منشور فيسبوك عايزة اعرف فين وبكام قماش ستائر قطيفة كتان شيفون مصر",
  "منشور جروب فيسبوك حد يعرف منجد انتريهات وركن شاطر في القاهرة المنصورة",
  "منشور جروب تشطيبات وديكور ومكاتب هندسية ستائر في مصر"
];

const TAVILY_WEB_QUERIES = [
  "مكاتب هندسية تصميم داخلي تشطيبات المنصورة الدقهلية مصر",
  "شركات تشطيبات وديكور داخلي في القاهرة الجيزة الإسكندرية",
  "معارض اقمشة ستائر وتنجيد كتان قطيفة في دمياط طنطا الزقازيق",
  "مكاتب استشارات هندسية وتجهيز فنادق ستائر بلاك اوت مصر"
];

const NEWS_QUERIES = [
  "تشطيبات فنادق مكاتب ستائر ديكور مصر",
  "سوق الأثاث والتنجيد والمفروشات دمياط المنصورة مصر",
  "مشروعات سكنية تشطيب ديكور داخلي المنصورة القاهرة مصر"
];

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

const APIFY_FACEBOOK_GROUPS = [
  "https://www.facebook.com/groups/118654150191817/",
  "https://www.facebook.com/groups/3032787496848082/",
  "https://www.facebook.com/groups/299702684851637/",
  "https://www.facebook.com/groups/550311240065457/",
  "https://www.facebook.com/groups/2367437573516596/",
  "https://www.facebook.com/groups/1200775326756926/",
  "https://www.facebook.com/groups/150661270352855/",
  "https://www.facebook.com/groups/145252635980339/"
];

const MAX_DATE_CHECKS = 16;
const MAX_OSM_PER_RUN = 3;

const clean = value => String(value ?? "").trim();
const first = (...values) => values.map(clean).find(Boolean) || "";
const decode = value => String(value || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const strip = value => decode(String(value || "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const extractEgyptianPhones = text => [...new Set((String(text || "").match(/(?:\+?20[\s-]?)?0?1[0125](?:[\s-]?\d){8}/g) || []).map(p => p.replace(/[^\d+]/g, "")))];

export function canonicalUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return "";
    const host = url.hostname.replace(/^www\./, "").toLowerCase();
    if ((host === "google.com" || host.endsWith(".google.com")) && !url.pathname.startsWith("/maps")) return "";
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
    [/القاهرة|القاهره|مدينة نصر|مصر الجديدة|مصر الجديده|هليوبوليس|التجمع|مدينتي|الشروق|العبور|الرحاب|الزمالك|حلوان|المعادي|cairo/i, "القاهرة، مصر"],
    [/الجيزة|الجيزه|6 اكتوبر|الشيخ زايد|المهندسين|الدقي|فيصل|الهرم|giza/i, "الجيزة، مصر"],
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

function parseRssItems(xml, query) {
  const results = [];
  for (const match of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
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

function parseRelativeDate(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const postedMatch = s.match(/Posted:\s*(\d{4}-\d{2}-\d{2}(?:T[\d:.+-Z]+)?)/i);
  if (postedMatch) {
    const t = Date.parse(postedMatch[1]);
    if (Number.isFinite(t) && t <= Date.now()) return new Date(t).toISOString();
  }
  const iso = Date.parse(s);
  if (Number.isFinite(iso) && iso <= Date.now()) return new Date(iso).toISOString();
  if (/(?:اليوم|الآن|الان|today|just now)/i.test(s)) return new Date().toISOString();
  if (/(?:أمس|امس|yesterday|منذ يوم واحد|قبل يوم واحد|منذ يوم(?!\S)|قبل يوم(?!\S))/i.test(s)) return new Date(Date.now() - 86400000).toISOString();
  if (/(?:منذ يومين|قبل يومين)/i.test(s)) return new Date(Date.now() - 2 * 86400000).toISOString();
  if (/(?:منذ ساعتين|قبل ساعتين)/i.test(s)) return new Date(Date.now() - 2 * 3600000).toISOString();
  if (/(?:منذ ساعة|قبل ساعة|منذ ساعه|قبل ساعه)/i.test(s)) return new Date(Date.now() - 3600000).toISOString();
  if (/(?:منذ دقيقة|قبل دقيقة|منذ دقيقتين|قبل دقيقتين)/i.test(s)) return new Date(Date.now() - 120000).toISOString();
  const rel = s.match(/(\d+)\s*(hour|hours|hr|hrs|h|day|days|d|minute|minutes|m|ساعة|ساعات|ساعه|يوم|أيام|ايام|دقيقة|دقائق)/i);
  if (!rel) return "";
  const n = Number(rel[1]);
  const unit = rel[2].toLowerCase();
  const ms = /^(?:day|days|d|يوم|أيام|ايام)$/.test(unit)
    ? n * 86400000
    : /^(?:hour|hours|hr|hrs|h|ساعة|ساعات|ساعه)$/.test(unit)
      ? n * 3600000
      : n * 60000;
  return new Date(Date.now() - ms).toISOString();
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
    headers: { "user-agent": "Mozilla/5.0 (compatible; NaguibSelimTurnDashboard/2.0)", accept: "text/html,application/rss+xml,application/xml" },
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.text();
}

/**
 * Searches Google SERP via Serper.dev (2,500 free queries, no credit card) when SERPER_API_KEY is bound.
 */
async function searchSerper(env, slot) {
  if (!env?.SERPER_API_KEY) return { enabled: false, results: [], failures: [] };
  const queries = [
    DEEP_GROUP_QUERIES[(slot * 4) % DEEP_GROUP_QUERIES.length],
    DEEP_GROUP_QUERIES[(slot * 4 + 1) % DEEP_GROUP_QUERIES.length],
    DEEP_GROUP_QUERIES[(slot * 4 + 2) % DEEP_GROUP_QUERIES.length],
    DEEP_GROUP_QUERIES[(slot * 4 + 3) % DEEP_GROUP_QUERIES.length]
  ];
  const results = [];
  const failures = [];
  for (const q of queries) {
    try {
      const serperPayload = { q, gl: "eg", hl: "ar", num: 10 };
      if (/\/posts|\/permalink|محتاج|عايز|مطلوب|مين يعرف/i.test(q)) serperPayload.tbs = "qdr:d3";
      const response = await fetch("https://google.serper.dev/search", {
        method: "POST",
        headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(serperPayload),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) {
        failures.push(`serper: HTTP ${response.status}`);
        continue;
      }
      const data = await response.json();
      for (const item of data.organic || []) {
        const sourceUrl = canonicalUrl(item.link);
        if (!sourceUrl || !item.title) continue;
        results.push({
          platform: new URL(sourceUrl).hostname.replace(/^www\./, ""),
          sourceUrl,
          title: clean(item.title),
          details: clean(item.snippet),
          publishedAt: parseRelativeDate(item.date || item.snippet),
          query: q
        });
      }
    } catch (error) {
      failures.push(`serper: ${error?.message || "failed"}`);
    }
  }
  return { enabled: true, results, failures };
}

/**
 * Searches public social groups, pages, and offices via Tavily (1,000 free monthly credits, no credit card).
 */
async function searchTavily(env, slot) {
  if (!env?.TAVILY_API_KEY) return { enabled: false, results: [], failures: [] };
  const requests = [
    {
      query: TAVILY_SOCIAL_QUERIES[(slot * 2) % TAVILY_SOCIAL_QUERIES.length],
      include_domains: ["facebook.com", "instagram.com", "souqteb.com"],
      days: 3
    },
    {
      query: TAVILY_SOCIAL_QUERIES[(slot * 2 + 1) % TAVILY_SOCIAL_QUERIES.length],
      include_domains: ["facebook.com", "instagram.com", "yellowpages.com.eg"],
      days: 3
    },
    {
      query: TAVILY_WEB_QUERIES[slot % TAVILY_WEB_QUERIES.length]
    }
  ];
  const results = [];
  const failures = [];
  for (const req of requests) {
    try {
      const payload = {
        api_key: env.TAVILY_API_KEY,
        query: req.query,
        search_depth: "basic",
        max_results: 8
      };
      if (req.include_domains) payload.include_domains = req.include_domains;
      if (req.days) payload.days = req.days;
      const response = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000)
      });
      if (!response.ok) {
        failures.push(`tavily: HTTP ${response.status}`);
        continue;
      }
      const data = await response.json();
      for (const item of data.results || []) {
        const sourceUrl = canonicalUrl(item.url);
        if (!sourceUrl || !item.title) continue;
        results.push({
          platform: new URL(sourceUrl).hostname.replace(/^www\./, ""),
          sourceUrl,
          title: clean(item.title),
          details: clean(item.content).slice(0, 1200),
          publishedAt: parseRelativeDate(item.published_date || item.content),
          query: req.query
        });
      }
    } catch (error) {
      failures.push(`tavily: ${error?.message || "failed"}`);
    }
  }
  return { enabled: true, results, failures };
}

/**
 * Uses Gemini Google Search grounding (free tier via Google AI Studio GEMINI_API_KEY) to surface public leads.
 */
async function searchGeminiGrounding(env, slot) {
  if (!env?.GEMINI_API_KEY) return { enabled: false, results: [], failures: [] };
  const area = OSM_GOVERNORATES[slot % OSM_GOVERNORATES.length].name;
  const prompt = `ابحث في الويب وصفحات وجروبات فيسبوك وإنستجرام ولينكدإن عن جروبات بيع أقمشة الستائر والتنجيد أو مكاتب هندسية وتشطيبات وديكور أو طلبات شراء ستائر وتنجيد في ${area} ومصر.`;
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          tools: [{ google_search: {} }]
        }),
        signal: AbortSignal.timeout(14000)
      }
    );
    if (!response.ok) return { enabled: true, results: [], failures: [`gemini: HTTP ${response.status}`] };
    const data = await response.json();
    const chunks = data?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const results = [];
    for (const chunk of chunks) {
      const web = chunk.web;
      const sourceUrl = canonicalUrl(web?.uri);
      if (!sourceUrl || !web?.title) continue;
      results.push({
        platform: new URL(sourceUrl).hostname.replace(/^www\./, ""),
        sourceUrl,
        title: clean(web.title),
        details: clean(web.title),
        query: area
      });
    }
    return { enabled: true, results, failures: [] };
  } catch (error) {
    return { enabled: true, results: [], failures: [`gemini: ${error?.message || "failed"}`] };
  }
}

async function searchOsmGovernorate(slot) {
  const area = OSM_GOVERNORATES[slot % OSM_GOVERNORATES.length];
  const query = `[out:json][timeout:12];(nwr["shop"~"curtain|upholstery|fabric"](${area.bbox});nwr["craft"="upholsterer"](${area.bbox});nwr["office"~"interior_design|architect|construction_company"](${area.bbox}););out center ${MAX_OSM_PER_RUN * 2};`;
  const endpoints = [
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter"
  ];
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "NaguibSelimTurnDashboard/2.0" },
        body: "data=" + encodeURIComponent(query),
        signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) continue;
      const payload = await response.json();
      const out = [];
      for (const el of payload.elements || []) {
        const tags = el.tags || {};
        const title = first(tags["name:ar"], tags.name, tags.brand);
        if (!title) continue;
        const type = tags.shop || tags.craft || tags.office || "business";
        if (classifyOsmBusiness(type, title) !== "b2b") continue;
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
    } catch {}
  }
  return [];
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

/**
 * Fetches recent chronological posts from public Egyptian Facebook groups via Apify
 * (`apify/facebook-groups-scraper`, $5/mo free tier) when APIFY_TOKEN is configured.
 */
async function searchApifyFacebookGroups(env, slot) {
  if (!env?.APIFY_TOKEN) return { enabled: false, results: [], failures: [] };
  const customGroups = String(env.APIFY_GROUP_URLS || "")
    .split(/[\s,]+/)
    .map(u => canonicalUrl(u))
    .filter(Boolean);
  const groups = customGroups.length ? customGroups : APIFY_FACEBOOK_GROUPS;
  const startUrls = [
    { url: groups[slot % groups.length] },
    { url: groups[(slot + 1) % groups.length] }
  ].filter((x, i, arr) => arr.findIndex(y => y.url === x.url) === i);
  try {
    const response = await fetch(
      `https://api.apify.com/v2/acts/apify~facebook-groups-scraper/run-sync-get-dataset-items?token=${encodeURIComponent(env.APIFY_TOKEN)}&timeout=25&memory=1024`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startUrls,
          resultsLimit: 12,
          viewOption: "CHRONOLOGICAL"
        }),
        signal: AbortSignal.timeout(27000)
      }
    );
    if (!response.ok) return { enabled: true, results: [], failures: [`apify: HTTP ${response.status}`] };
    const posts = await response.json();
    if (!Array.isArray(posts)) return { enabled: true, results: [], failures: [] };
    const results = [];
    for (const post of posts) {
      const sourceUrl = canonicalUrl(first(post.url, post.postUrl, post.link));
      const bodyText = clean(first(post.text, post.message, post.postText));
      if (!sourceUrl || !bodyText) continue;
      const author = clean(first(post.user?.name, post.authorName, post.pageName));
      const authorUrl = canonicalUrl(first(post.user?.url, post.authorUrl));
      const publishedAt = parseRelativeDate(first(post.time, post.timestamp, post.date, post.createdAt));
      const comments = Array.isArray(post.topComments || post.comments)
        ? (post.topComments || post.comments)
            .slice(0, 5)
            .map(c => [clean(c.author?.name || c.authorName), clean(c.text || c.commentText)].filter(Boolean).join(": "))
            .filter(Boolean)
            .join(" | ")
        : "";
      const title = author ? `${author}: "${bodyText.slice(0, 140)}"` : bodyText.slice(0, 140);
      const details = [
        bodyText,
        authorUrl ? `حساب الناشر: ${authorUrl}` : "",
        comments ? `التعليقات: ${comments}` : ""
      ].filter(Boolean).join(" — ");
      results.push({
        platform: "facebook.com",
        sourceUrl,
        title,
        details: details.slice(0, 2500),
        location: locationOf(bodyText + " " + clean(post.groupTitle)) || "مصر",
        publishedAt,
        evidence: "منشور مباشر حديث من جروب فيسبوك عبر Apify",
        query: first(post.facebookUrl, post.inputUrl, startUrls[0]?.url)
      });
    }
    return { enabled: true, results, failures: [] };
  } catch (error) {
    return { enabled: true, results: [], failures: [`apify: ${error?.message || "failed"}`] };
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
 * using Serper, Tavily, Gemini Search Grounding, OpenStreetMap Overpass mirrors,
 * Google News RSS, and optional CrustAPI Maps, then deduplicates and distributes leads.
 */
export async function runOpportunityDiscovery(env, notify, options = {}) {
  const db = env.DB;
  const force = Boolean(options?.force);
  if (!env.OPPORTUNITY_INGEST_TOKEN) return { skipped: true, reason: "OPPORTUNITY_INGEST_TOKEN not configured" };
  if (!await claimDiscoveryRun(db, force)) return { skipped: true, reason: "three-hour interval has not elapsed" };

  try {
    const state = await db.prepare("SELECT last_started_at FROM opportunity_discovery_state WHERE id=1").first();
    const slot = Math.floor(Date.parse((state?.last_started_at || "") + "Z") / 60000) || 0;
    const newsQuery = NEWS_QUERIES[slot % NEWS_QUERIES.length];

    const [apify, serper, tavily, gemini, newsResults, osmResults, crustResults] = await Promise.all([
      searchApifyFacebookGroups(env, slot),
      searchSerper(env, slot),
      searchTavily(env, slot),
      searchGeminiGrounding(env, slot),
      getText("https://news.google.com/rss/search?q=" + encodeURIComponent(newsQuery) + "&hl=ar&gl=EG&ceid=EG:ar")
        .then(xml => parseRssItems(xml, newsQuery))
        .catch(() => []),
      searchOsmGovernorate(slot),
      searchCrustApi(env, slot)
    ]);

    const failures = [...apify.failures, ...serper.failures, ...tavily.failures, ...gemini.failures];
    const hasDeepSearchKey = apify.enabled || serper.enabled || tavily.enabled || gemini.enabled;
    const rawCombined = [
      ...apify.results,
      ...serper.results,
      ...tavily.results,
      ...gemini.results,
      ...newsResults,
      ...osmResults,
      ...crustResults
    ];

    const merged = new Map();
    for (const item of rawCombined) {
      const url = canonicalUrl(item.sourceUrl);
      if (!url) continue;
      const candidate = {
        ...item,
        sourceUrl: url,
        location: item.location || locationOf(item.title + " " + item.details),
        category: item.category || classifySearchResult(item)
      };
      merged.set(url, merged.has(url) ? mergeDuplicateCandidate(merged.get(url), candidate) : candidate);
    }

    const items = [];
    let dateChecks = 0;
    let b2bCount = 0;
    const orderedCandidates = [...merged.values()].sort((a, b) =>
      (a.category === "b2c_candidate" ? 0 : 1) - (b.category === "b2c_candidate" ? 0 : 1)
    );
    for (const item of orderedCandidates) {
      if (!["b2b", "b2c_candidate"].includes(item.category)) continue;
      if (item.category === "b2b" && b2bCount >= 4) continue;
      if (!item.location || /سيناء|شرم الشيخ|دهب|نويبع|طابا|العريش|رفح/i.test(item.location)) continue;

      let publishedAt = item.publishedAt || "";
      let evidence = item.evidence || "صفحة أو مجموعة عامة مرتبطة بمجال الستائر أو التنجيد أو المكاتب الهندسية";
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
      if (!scored.dateVerified) continue;
      const eligible = targetCategory === "b2b" ? scored.eligibleForDistribution : (scored.eligibleForDistribution && scored.dateVerified);
      if (targetCategory === "b2c" && !eligible) continue;
      if (targetCategory === "b2b") b2bCount++;

      const phones = extractEgyptianPhones(item.title + " " + item.details);
      const phoneNote = phones.length && !/هاتف/i.test(item.details || "") ? `📞 هاتف مكتشف: ${phones.join(" / ")}` : "";
      const enrichedDetails = [phoneNote, item.details].filter(Boolean).join(" — ");

      items.push({
        platform: item.platform,
        sourceUrl: item.sourceUrl,
        identity: item.identity || "",
        title: item.title,
        details: enrichedDetails,
        category: targetCategory,
        location: item.location,
        publishedAt,
        evidence: phones.length ? `${evidence} | هاتف: ${phones.join(", ")}` : evidence,
        confidence: "review",
        eligibleForDistribution: eligible,
        dateVerified: scored.dateVerified,
        score: scored.score
      });
      if (items.length >= 40) break;
    }

    const totalScanned = rawCombined.length;
    const providerHint = hasDeepSearchKey
      ? ""
      : " | تنبيه: أضف مفتاح TAVILY_API_KEY أو SERPER_API_KEY أو GEMINI_API_KEY المجاني لتفعيل البحث العميق في جروبات السوشيال ميديا";

    if (!items.length) {
      await db.prepare("UPDATE opportunity_discovery_state SET last_status='completed',last_message=?,last_finished_at=CURRENT_TIMESTAMP WHERE id=1")
        .bind("No qualified candidates; scanned " + totalScanned + "; failures " + failures.length + providerHint).run();
      return { scanned: totalScanned, qualified: 0, created: 0, assigned: 0, failures: failures.length, deepSearchEnabled: hasDeepSearchKey };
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
      .bind(JSON.stringify({ scanned: totalScanned, qualified: items.length, ...result, failures: failures.length, deepSearchEnabled: hasDeepSearchKey }) + providerHint).run();
    return { scanned: totalScanned, qualified: items.length, ...result, failures: failures.length, deepSearchEnabled: hasDeepSearchKey };
  } catch (error) {
    await db.prepare("UPDATE opportunity_discovery_state SET last_status='failed',last_message=?,last_started_at=datetime('now','-2 hours 55 minutes'),last_finished_at=CURRENT_TIMESTAMP WHERE id=1")
      .bind(String(error?.message || error).slice(0, 1000)).run();
    throw error;
  }
}
