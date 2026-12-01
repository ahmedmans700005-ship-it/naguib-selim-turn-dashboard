import { writeFile } from "node:fs/promises";

const SEARCHES = [
  "طلب ستائر تفصيل ستائر عايز ستاير مصر",
  "مطلوب تنجيد انتريه تنجيد صالون مصر",
  "مصنع ستائر تاجر ستائر معرض ستائر مصر",
  "ورشة تنجيد منجد تنجيد اثاث مصر",
  "مكتب تصميم داخلي مهندس ديكور ستائر مصر",
  "site:facebook.com ستائر مطلوب مصر",
  "site:facebook.com تنجيد انتريه مطلوب",
  "site:instagram.com ستائر مصر",
  "site:x.com ستائر مطلوب مصر",
  "site:linkedin.com ستائر تنجيد مصر",
  "site:google.com/maps محل ستائر الدقهلية",
  "site:google.com/maps تنجيد اثاث المنصورة",
  "site:google.com/maps مصنع ستائر الدقهلية",
  "site:google.com/maps محل ستائر القاهرة الجيزة",
  "site:google.com/maps تنجيد اثاث الاسكندرية",
  "site:google.com/maps ستائر طنطا الزقازيق",
  "site:google.com/maps ستائر دمياط بورسعيد الاسماعيلية",
  "site:google.com/maps تنجيد اثاث المنوفية كفر الشيخ",
  "site:google.com/maps ستائر بني سويف الفيوم المنيا",
  "site:google.com/maps ستائر اسيوط سوهاج قنا الاقصر اسوان",
  "Google Maps محل ستائر المنصورة الدقهلية",
  "خرائط جوجل تنجيد انتريه الدقهلية",
  "Google Maps curtain shop Cairo Egypt",
  "Google Maps upholstery shop Alexandria Egypt",
  "خرائط جوجل مصانع ستائر مصر"
];
const OVERPASS = "https://overpass-api.de/api/interpreter";
const UA = "NaguibSelimOpportunityDiscovery/1.1 (public business discovery)";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchText(url, options = {}, retries = 3) {
  let lastError;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const response = await fetch(url, {
        ...options,
        headers: { "user-agent": UA, ...options.headers }
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return await response.text();
    } catch (error) {
      lastError = error;
      await sleep(1000 * (attempt + 1));
    }
  }
  throw lastError;
}
function decode(value = "") {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}
function strip(value = "") {
  return decode(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}
function canonical(raw) {
  try {
    const url = new URL(raw);
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/utm_|fbclid|gclid|ref|mibextid/i.test(key)) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    return "";
  }
}
function classify(value) {
  const text = value.toLowerCase();
  if (/عايز|عاوزه|محتاج|محتاجه|مطلوب لي|بدور على|حد يعرف|ترشيح.*ستاير|طلب.*ستائر|تفصيل.*ستائر/.test(text)) return "b2c_candidate";
  if (/مصنع|تاجر|جملة|معرض|ورشة|منجد|مفروشات|مكتب هندسي|تصميم داخلي|شركة ستائر|محل ستائر/.test(text)) return "b2b";
  return "review";
}
function extractSearchResults(html, query) {
  const results = [];
  const anchorPattern = new RegExp('<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\\s\\S]*?)<\\/a>', "gi");
  for (const match of html.matchAll(anchorPattern)) {
    let href = decode(match[1] || "");
    try {
      const redirect = new URL(href, "https://duckduckgo.com");
      href = redirect.searchParams.get("uddg") || href;
    } catch {}
    const url = canonical(href);
    const title = strip(match[2] || "");
    const start = match.index || 0;
    const fragment = html.slice(start, start + 3000);
    const snippetPattern = new RegExp('class="result__snippet"[^>]*>([\\s\\S]*?)<\\/div>', "i");
    const snippet = strip(fragment.match(snippetPattern)?.[1] || "");
    if (!url || !title || !/^https?:\/\//i.test(url)) continue;
    const parsed = new URL(url);
    const googleMaps = parsed.hostname.includes("google.") && parsed.pathname.includes("/maps");
    results.push({
      platform: googleMaps ? "Google Maps (indexed)" : parsed.hostname,
      sourceUrl: url,
      title,
      details: snippet,
      category: googleMaps ? "b2b" : classify(title + " " + snippet),
      location: "مصر - يحتاج تحديد ومراجعة",
      publishedAt: "",
      evidence: googleMaps
        ? "نتيجة دليل/خرائط مفهرسة؛ يلزم مراجعة العنوان والنشاط"
        : "نتيجة مفهرسة بمحرك بحث عام؛ يلزم مراجعة المصدر والتاريخ",
      confidence: "review",
      searchQuery: query
    });
  }
  return results;
}
async function searchWeb() {
  const all = [];
  const failures = [];
  for (const query of SEARCHES) {
    try {
      const html = await fetchText("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query), {
        headers: { accept: "text/html" }
      });
      all.push(...extractSearchResults(html, query));
    } catch (error) {
      failures.push({ query, error: error.message });
      console.warn("Search failed:", query, error.message);
    }
    await sleep(1200);
  }
  return { results: all, failures };
}
async function searchOpenStreetMap() {
  const query = '[out:json][timeout:90];area["ISO3166-1"="EG"]->.egypt;(' +
    'nwr["shop"~"curtain|fabric|interior_decoration|furniture|upholstery"](area.egypt);' +
    'nwr["craft"~"upholsterer|interior_decorator"](area.egypt);' +
    'nwr["office"~"architect|interior_design"](area.egypt);' +
    'nwr["industrial"~"textile|furniture"](area.egypt);' +
    ');out center tags;';
  const raw = await fetchText(OVERPASS, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "data=" + encodeURIComponent(query)
  });
  const data = JSON.parse(raw);
  const results = [];
  for (const element of data.elements || []) {
    const tags = element.tags || {};
    const name = tags.name || tags["name:ar"] || tags.brand;
    if (!name) continue;
    const address = [tags["addr:city"], tags["addr:suburb"], tags["addr:street"], tags["addr:state"]]
      .filter(Boolean).join("، ");
    const latitude = element.lat ?? element.center?.lat;
    const longitude = element.lon ?? element.center?.lon;
    const type = tags.shop || tags.craft || tags.office || tags.industrial || "business";
    const id = element.type + "/" + element.id;
    results.push({
      platform: "OpenStreetMap",
      sourceUrl: "https://www.openstreetmap.org/" + id,
      title: name,
      details: "نشاط مسجل على خريطة عامة: " + type,
      category: "b2b",
      location: address || "مصر - الموقع يحتاج تدقيق",
      publishedAt: "",
      evidence: "OSM " + id + "; coordinates " + latitude + "," + longitude,
      confidence: "review",
      latitude,
      longitude
    });
  }
  return results;
}
const [web, maps] = await Promise.all([
  searchWeb(),
  searchOpenStreetMap().catch(error => {
    console.warn("OpenStreetMap failed:", error.message);
    return [];
  })
]);
const unique = new Map();
for (const item of [...web.results, ...maps]) {
  const url = canonical(item.sourceUrl);
  if (url && !unique.has(url)) unique.set(url, { ...item, sourceUrl: url });
}
const items = [...unique.values()];
const report = {
  generatedAt: new Date().toISOString(),
  schedule: "every 3 hours (GitHub Actions UTC schedule)",
  coverage: {
    publicSearchQueries: SEARCHES.length,
    searchResults: web.results.length,
    googleMapsIndexedResults: web.results.filter(item => item.platform === "Google Maps (indexed)").length,
    socialAndWebResults: web.results.filter(item => item.platform !== "Google Maps (indexed)").length,
    openStreetMapBusinesses: maps.length,
    b2bCandidates: items.filter(item => item.category === "b2b").length,
    consumerRequestCandidatesNeedingDateVerification: items.filter(item => item.category === "b2c_candidate").length,
    manualReviewCandidates: items.filter(item => item.category === "review").length,
    uniqueCandidates: items.length,
    failedSearches: web.failures.length
  },
  failedSearches: web.failures,
  limitations: [
    "Only publicly indexed search results and public OpenStreetMap records are collected.",
    "Facebook/Instagram/X/LinkedIn private groups, non-indexed posts, comments, and logged-in content are not guaranteed to be accessible.",
    "Google Maps results are limited to listings indexed by the public search engine; this is not the paid Google Places API.",
    "Map listings are commercial B2B candidates, not evidence that a consumer is requesting curtains.",
    "Consumer candidates have no verified publication date in this stage and must not be accepted as B2C until an admin verifies the post date is within seven days.",
    "No candidate is inserted into the live dashboard or assigned to employees; output is for admin review only."
  ],
  items
};
await writeFile("opportunity-discovery.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.coverage));
