import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile("opportunity-discovery.json", "utf8"));
const token = process.env.OPPORTUNITY_INGEST_TOKEN || "";
const worker = process.env.OPPORTUNITY_WORKER_URL ||
  "https://naguib-selim-turn-dashboard.ahmed-mans-700005.workers.dev";

if (!token) throw new Error("Missing one-run opportunity import token");

const knownEgyptAreas = /(القاهرة|الجيزة|الإسكندرية|الاسكندرية|الدقهلية|الدقهليه|المنصورة|المنصوره|القاهره|الاسكندريه|الجيزه|الشرقيه|الغربيه|المنوفيه|البحيره|ميت غمر|أجا|اجا|دكرنس|شربين|بلقاس|طلخا|دمياط|طنطا|الغربية|الشرقية|الزقازيق|كفر الشيخ|المنوفية|البحيرة|بني سويف|الفيوم|المنيا|أسيوط|سوهاج|قنا|الأقصر|اسوان|أسوان|بورسعيد|الإسماعيلية|السويس|القليوبية|شبين الكوم|العاشر من رمضان|مدينة نصر|القاهرة الجديدة|cairo|giza|alexandria|dakahlia|mansoura|talkha|damietta|tanta|gharbia|sharqia|zagazig|egypt)/i;
const excluded = /(سيناء|شرم الشيخ|دهب|نويبع|طابا|العريش|رفح|الشيخ زويد|سانت كاترين|حلايب|شلاتين|ابو رماد|الفرافرة|الداخلة|الخارجة|باريس|بلاط|سيوة|السلوم|north sinai|south sinai)/i;
const specificEgyptArea = /(القاهرة|الجيزة|الإسكندرية|الاسكندرية|الدقهلية|الدقهليه|المنصورة|المنصوره|ميت غمر|أجا|اجا|دكرنس|شربين|بلقاس|طلخا|دمياط|طنطا|الغربية|الشرقية|الزقازيق|كفر الشيخ|المنوفية|البحيرة|بني سويف|الفيوم|المنيا|أسيوط|سوهاج|قنا|الأقصر|اسوان|أسوان|بورسعيد|الإسماعيلية|السويس|القليوبية|شبين الكوم|العاشر من رمضان|مدينة نصر|القاهرة الجديدة|cairo|giza|alexandria|dakahlia|mansoura|talkha|damietta|tanta|gharbia|sharqia|zagazig)/i;
const foreignSignals = /(المملكة العربية السعودية|السعودي|السعودية|صفوى|المنطقة الشرقية|الرياض|جدة|الدمام|مكة المكرمة|المدينة المنورة|saudi arabia|riyadh|jeddah|dammam)/i;
const outOfScope = /(مراتب|مرتبة|مخدات|ملايات|لحاف|بطاطين|سجاد|موكيت|تنجيد سيارات|فرش سيارات|car upholstery|mattress|bedding|carpet|rug|automotive upholstery)/i;
const furnitureSale = /(?:(?:انتريه|ركنه|ركنة|صالون|كنبة|كنب|sofa|couch).{0,30}(?:للبيع|معروض للبيع|مستعمل)|(?:للبيع|معروض للبيع|مستعمل).{0,30}(?:انتريه|ركنه|ركنة|صالون|كنبة|كنب|sofa|couch))/i;
const socialPost = url => {
  try {
    const u = new URL(url), h = u.hostname.toLowerCase().replace(/^www[.]/i, ""), p = u.pathname.toLowerCase();
    return ((h === "facebook.com" || h.endsWith(".facebook.com")) && (p.includes("/posts/") || /\/groups\/[^/]+\/permalink\//.test(p) || p.endsWith("/permalink.php") || p.endsWith("/photo.php") || p.includes("/videos/") || p.includes("/reel/"))) ||
      ((h === "instagram.com" || h.endsWith(".instagram.com")) && (p.startsWith("/p/") || p.startsWith("/reel/") || p.startsWith("/tv/"))) ||
      ((h === "x.com" || h === "twitter.com") && p.includes("/status/")) ||
      ((h === "linkedin.com" || h.endsWith(".linkedin.com")) && (p.includes("/posts/") || p.includes("/feed/update/")));
  } catch { return false; }
};
const qualifiedItems = (report.items || []).flatMap(item => {
  const category = item.category === "b2c_candidate" ? "b2c" : item.category;
  if (!["b2b", "b2c"].includes(category)) return [];
  const itemText = [item.title,item.details,item.evidence].join(" ");
  if (outOfScope.test(itemText) || (category === "b2c" && furnitureSale.test(itemText))) return [];
  if (!knownEgyptAreas.test(String(item.location || "")) || excluded.test(String(item.location || ""))) return [];
  if (category === "b2c" && (!item.eligibleForDistribution || !item.dateVerified || !socialPost(item.sourceUrl))) return [];
  if (category === "b2b") {
    let host = "";
    try { host = new URL(item.sourceUrl).hostname.toLowerCase().replace(/^www\./, ""); } catch { return []; }
    const locationEvidence = String(item.title || "") + " " + String(item.details || "") + " " + String(item.sourceUrl || "");
    const osmListing = item.platform === "OpenStreetMap" &&
      /openstreetmap\.org\/(?:node|way)\//i.test(item.sourceUrl) &&
      /coordinates\s+-?\d+\.\d+\s*,\s*-?\d+\.\d+/i.test(String(item.evidence || "")) &&
      specificEgyptArea.test(String(item.location || "")) &&
      /(ستائر|ستاير|تنجيد|مفروشات|ديكور|تصميم|مهندس|architect|interior\s*design|upholstery|curtain)/i.test(String(item.title || "") + " " + String(item.details || ""));
    const sourceConfirmsEgypt = specificEgyptArea.test(locationEvidence) || host.endsWith(".eg") || host.endsWith(".com.eg") || osmListing;
    if (!String(item.evidence || "").trim() || !specificEgyptArea.test(String(item.location || "")) || !sourceConfirmsEgypt || host.endsWith(".sa") || host.endsWith(".com.sa") || foreignSignals.test(host + " " + locationEvidence)) return [];
  }
  return [{ ...item, category }];
}).sort((a,b) => (Number(b.score)||0)-(Number(a.score)||0));
const b2bLimit = Math.max(0, Number(process.env.OPPORTUNITY_IMPORT_B2B_LIMIT ?? 0) || 0);
const b2cLimit = Math.max(0, Number(process.env.OPPORTUNITY_IMPORT_B2C_LIMIT ?? 20) || 0);
const items = [
  ...qualifiedItems.filter(item => item.category === "b2b").slice(0, b2bLimit),
  ...qualifiedItems.filter(item => item.category === "b2c").slice(0, b2cLimit)
];
if (!items.length) {
  console.log(JSON.stringify({
    imported: 0,
    assigned: 0,
    reason: "No qualified Egypt-based curtain/upholstery or finishing prospect passed the source and location checks. Nothing was inserted or distributed.",
    scannedCandidates: (report.items || []).length
  }));
} else {
  if (items.length > 100) throw new Error("Candidate batch exceeds the safe import limit");
  let response, result = {};
  for (let attempt = 1; attempt <= 6; attempt++) {
    response = await fetch(worker + "/api/opportunities/internal-import", {
      method: "POST",
      headers: {
        "authorization": "Bearer " + token,
        "content-type": "application/json",
        "origin": new URL(worker).origin
      },
      body: JSON.stringify({ items, distribute: true })
    });
    result = await response.json().catch(() => ({}));
    if (response.ok && result.ok) break;
    if (response.status === 503 && attempt < 6) {
      console.log("Worker import secret is still propagating; retry " + (attempt + 1) + "/6");
      await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
      continue;
    }
    throw new Error("Opportunity import failed: HTTP " + response.status + " " + JSON.stringify(result));
  }
  console.log(JSON.stringify({
    scannedCandidates: (report.items || []).length,
    qualifiedForImport: items.length,
    b2bSelected: items.filter(item => item.category === "b2b").length,
    b2cSelected: items.filter(item => item.category === "b2c").length,
    ...result
  }));
}
