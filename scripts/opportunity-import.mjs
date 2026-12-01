import { readFile } from "node:fs/promises";

const report = JSON.parse(await readFile("opportunity-discovery.json", "utf8"));
const token = process.env.OPPORTUNITY_INGEST_TOKEN || "";
const worker = process.env.OPPORTUNITY_WORKER_URL ||
  "https://naguib-selim-turn-dashboard.ahmed-mans-700005.workers.dev";

if (!token) throw new Error("Missing one-run opportunity import token");

const knownEgyptAreas = /(القاهرة|الجيزة|الإسكندرية|الاسكندرية|الدقهلية|المنصورة|طلخا|دمياط|طنطا|الغربية|الشرقية|الزقازيق|كفر الشيخ|المنوفية|البحيرة|بني سويف|الفيوم|المنيا|أسيوط|سوهاج|قنا|الأقصر|اسوان|أسوان|بورسعيد|الإسماعيلية|السويس|القليوبية|شبين الكوم|العاشر من رمضان|مدينة نصر|القاهرة الجديدة|6th of october|cairo|giza|alexandria|dakahlia|mansoura|talkha|damietta|tanta|gharbia|sharqia|zagazig|kafr el sheikh|menoufia|beheira|beni suef|fayoum|minya|assiut|sohag|qena|luxor|aswan|port said|ismailia|suez|qalyubia|shibin el kom|10th of ramadan)/i;
const excluded = /(سيناء|شرم الشيخ|دهب|نويبع|طابا|العريش|رفح|الشيخ زويد|سانت كاترين|حلايب|شلاتين|ابو رماد|الفرافرة|الداخلة|الخارجة|باريس|بلاط|سيوة|السلوم|north sinai|south sinai|siwa|farafra|dakhla|kharga|halayeb|shalateen|el arish)/i;

const items = (report.items || []).filter(item => {
  if (item.platform !== "OpenStreetMap" || item.category !== "b2b") return false;
  if (!String(item.sourceUrl || "").startsWith("https://www.openstreetmap.org/")) return false;
  if (!String(item.evidence || "").includes("coordinates")) return false;
  const location = String(item.location || "");
  return knownEgyptAreas.test(location) && !excluded.test(location);
}).map(item => ({
  ...item,
  identity: String(item.title || "").trim()
}));

if (!items.length) {
  console.log(JSON.stringify({
    imported: 0,
    assigned: 0,
    reason: "No coordinate-backed curtain/upholstery business had a recognized, non-excluded city/governorate. Nothing was inserted or distributed.",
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
      body: JSON.stringify({ items })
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
    ...result
  }));
}
