import { writeFile } from "node:fs/promises";
import { searchCrustApiMaps } from "./crustapi-discovery.mjs";
import { classifySearchResult, classifyOsmBusiness, scoreOpportunity } from "../src/opportunity-discovery-rules.js";

const SEARCHES = [
  "طلب ستائر تفصيل ستائر عايز ستاير مصر",
  "محتاج ستاير لشقة جديدة المنصورة الدقهلية",
  "مطلوب ستائر رول بلاك اوت فندقي مكتب عيادة مصر",
  "مين يرشح محل ستائر قريب مني مصر",
  "حد يفصل ستائر في المنصورة طلخا اجا ميت غمر",
  "عايز اجدد تنجيد الصالون وعايز اسعار مصر",
  "مطلوب منجد انتريه وكنب في الدقهلية",
  "مين يعرف منجد شاطر تنجيد كراسي سفرة مصر",
  "طلب قماش ستائر او قماش تنجيد بالمتر مصر",
  "مطلوب توريد ستائر لمشروع فندق او مكتب او عيادة مصر",
  "عايز قماش تنجيد انتريه ركنة صالون مصر",
  "محتاج تفصيل ستاير مودرن لشقة عروسة مصر",
  "حد عنده تجربة مع ورشة تنجيد في الدقهلية",
  "مطلوب فني تركيب ستائر وسكك ستائر مصر",
  "مطلوب مصنع او تاجر جملة اقمشة ستائر مصر",
  "مطلوب مورد قماش تنجيد فنادق ومشروعات مصر",
  "site:facebook.com/groups مطلوب ستاير شقة محتاج حد مصر",
  "site:facebook.com/groups تنجيد انتريه مين يرشح مصر",
  "site:facebook.com/groups مطلوب منجد تنجيد صالون الدقهلية",
  "site:facebook.com/groups حد يفصل ستائر المنصورة",
  "site:facebook.com/groups قماش ستائر جملة تاجر مصر",
  "site:facebook.com/posts مطلوب ستائر مصر",
  "site:facebook.com/posts محتاج قماش تنجيد",
  "site:facebook.com/posts مطلوب منجد انتريه",
  "site:facebook.com/posts حد بيعمل ستاير",
  "site:facebook.com/pages معرض ستائر اقمشة تنجيد مصر",
  "site:instagram.com/p ستائر محتاج تفصيل مصر",
  "site:instagram.com/p تنجيد انتريه مطلوب مصر",
  "site:instagram.com/reel تفصيل ستائر تنجيد مصر",
  "site:x.com ستائر محتاج حد يفصل مصر",
  "site:x.com تنجيد انتريه مطلوب مصر",
  "site:twitter.com ستائر مطلوب تنجيد مصر",
  "site:linkedin.com/posts توريد ستائر مشروع مصر",
  "site:linkedin.com/posts upholstery fabric Egypt supplier",
  "site:google.com/maps محل ستائر اقمشة ستائر الدقهلية",
  "site:google.com/maps تنجيد اثاث منجد الدقهلية",
  "site:google.com/maps مصنع ستائر مورد اقمشة ستائر مصر",
  "site:google.com/maps معرض اقمشة تنجيد ستائر مصر",
  "site:google.com/maps curtain shop upholstery Dakahlia Egypt",
  "site:yellowpages.com.eg ستائر وتنجيد اقمشة ستائر مصر",
  "site:yellowpages.com.eg upholstery fabric curtain supplier Egypt",
  "site:dubizzle.com.eg ستائر مطلوب تفصيل ستائر",
  "site:dubizzle.com.eg تنجيد انتريه منجد خدمات",
  "site:dubizzle.com.eg اقمشة ستائر تنجيد للبيع",
  "site:eg.dalilie.com ستائر تنجيد مفروشات خدمات",
  "site:khyotana.store ستائر تنجيد اقمشة موردين",
  "site:egytex.com upholstery home textiles fabrics Egypt",
  "site:textile-egypt.org upholstery curtain fabric suppliers Egypt",
  "site:textilepages.com/egypt upholstery fabric manufacturers",
  "site:bizmideast.com Egypt curtain upholstery fabric",
  "site:itafa2na.tech ستائر تنجيد ديكور طلب شغل",
  "site:opensooq.com مصر ستائر تنجيد قماش ستائر",
  "site:facebook.com \"محتاج ستاير\"",
  "site:facebook.com \"عايز ستاير\"",
  "site:facebook.com \"مطلوب ستائر\"",
  "site:facebook.com \"حد بيعمل ستاير\"",
  "site:facebook.com \"مين شغال ستاير\"",
  "site:facebook.com \"مطلوب تنجيد\"",
  "site:facebook.com \"عايز اجدد تنجيد\"",
  "site:facebook.com \"محتاج منجد\"",
  "site:facebook.com \"قماش تنجيد\" \"المنصورة\"",
  "site:facebook.com \"قماش ستائر\" \"الدقهلية\"",
  "site:instagram.com \"ستائر\" \"المنصورة\"",
  "site:instagram.com \"تنجيد\" \"الدقهلية\"",
  "site:linkedin.com \"curtain fabric\" Egypt",
  "site:linkedin.com \"upholstery fabric\" Egypt",
  "site:linkedin.com \"home textiles\" Egypt manufacturer",
  "site:google.com/maps \"ستائر\" \"المنصورة\"",
  "site:google.com/maps \"تنجيد\" \"طلخا\"",
  "site:google.com/maps \"ستائر\" \"ميت غمر\"",
  "site:google.com/maps \"ستائر\" \"أجا\"",
  "site:google.com/maps \"ستائر\" \"السنبلاوين\"",
  "site:google.com/maps \"ستائر\" \"دكرنس\"",
  "site:google.com/maps \"ستائر\" \"بلقاس\"",
  "site:google.com/maps \"ستائر\" \"نبروه\"",
  "site:google.com/maps \"ستائر\" \"الزقازيق\"",
  "site:google.com/maps \"ستائر\" \"طنطا\"",
  "site:google.com/maps \"ستائر\" \"المحلة الكبرى\"",
  "site:google.com/maps \"ستائر\" \"دمياط\"",
  "site:google.com/maps \"ستائر\" \"كفر الشيخ\"",
  "site:google.com/maps \"ستائر\" \"بنها\"",
  "site:google.com/maps \"ستائر\" \"القاهرة\"",
  "site:google.com/maps \"ستائر\" \"الجيزة\"",
  "site:google.com/maps \"ستائر\" \"الإسكندرية\"",
  "site:google.com/maps \"تنجيد\" \"المنوفية\"",
  "site:google.com/maps \"تنجيد\" \"البحيرة\"",
  "site:google.com/maps \"تنجيد\" \"بني سويف\"",
  "site:google.com/maps \"تنجيد\" \"الفيوم\"",
  "site:google.com/maps \"تنجيد\" \"المنيا\"",
  "site:google.com/maps \"تنجيد\" \"أسيوط\"",
  "site:google.com/maps \"تنجيد\" \"سوهاج\"",
  "site:google.com/maps \"تنجيد\" \"قنا\"",
  "site:google.com/maps \"تنجيد\" \"الأقصر\"",
  "site:google.com/maps \"تنجيد\" \"أسوان\"",
  "site:souqteb.com/souq/l/post- ستائر مطلوب",
  "site:souqteb.com/souq/l/post- ستاير تنجيد مطلوب",
  "site:souqteb.com/souq?cat=furniture&type=request ستائر تنجيد",
  "موردين اقمشة ستائر وتنجيد مصانع مصر دليل شركات",
  "مصانع أقمشة مفروشات وتنجيد وستائر مصر",
  "تجار جملة قماش ستائر وتنجيد مصر",
  "ورش تنجيد انتريهات وستائر الدقهلية",
  "مكاتب تصميم داخلي وديكور مشاريع سكنية الدقهلية ستائر",
  "مطلوب تشطيب شقة ستائر ومفروشات مصر",
  "ستائر فنادق مستشفيات مدارس توريد وتركيب مصر",
  "مكاتب هندسية تشطيب شقق وديكور مصر",
  "مكاتب مقاولات تشطيب شقق تسليم مفتاح مصر",
  "مكاتب ديكور وتصميم داخلي شقق سكنية مصر",
  "شركات تشطيبات وديكورات داخلية مصر",
  "مهندسين ديكور وتشطيب شقق المنصورة الدقهلية",
  "مكتب هندسي تشطيب شقة المنصورة طلخا",
  "مقاول تشطيب شقق الدقهلية والمنصورة",
  "مكاتب تشطيب شقق القاهرة الجيزة الاسكندرية مصر",
  "مكاتب هندسية تصميم داخلي وتشطيب شقق مصر",
  "شركات fit out وتشطيب داخلي مصر",
  "مكاتب تصميم داخلي interior design Egypt residential",
  "مقاولات تشطيب شقق سكنية توريد ستائر ومفروشات مصر",
  "مكاتب ديكور بتنفذ ستائر وتنجيد شقق مصر",
  "مشروعات تشطيب شقق جديدة محتاجة ستائر وتنجيد مصر",
  "site:facebook.com \"تشطيب شقق\" \"مكتب هندسي\" مصر",
  "site:facebook.com \"مقاولات تشطيب\" شقق مصر",
  "site:facebook.com \"مكتب ديكور\" \"تصميم داخلي\" مصر",
  "site:facebook.com \"تشطيب شقة\" \"ستائر\"",
  "site:facebook.com \"تشطيب شقق\" \"ستائر\" OR \"تنجيد\"",
  "site:instagram.com \"تشطيب شقق\" \"مكتب هندسي\" مصر",
  "site:instagram.com \"مقاولات تشطيب\" شقق مصر",
  "site:instagram.com \"ديكور داخلي\" شقق مصر",
  "site:instagram.com \"interior design\" \"fit out\" Egypt",
  "site:linkedin.com \"interior design\" \"fit out\" Egypt",
  "site:linkedin.com \"engineering office\" apartment finishing Egypt",
  "site:linkedin.com \"construction company\" residential finishing Egypt",
  "site:google.com/maps \"مكتب هندسي\" \"تشطيب شقق\" مصر",
  "site:google.com/maps \"مكتب مقاولات\" \"تشطيب\" مصر",
  "site:google.com/maps \"مكتب ديكور\" \"تصميم داخلي\" مصر",
  "site:google.com/maps \"شركة تشطيبات\" شقق مصر",
  "site:yellowpages.com.eg مكاتب هندسية تشطيب شقق مصر",
  "site:yellowpages.com.eg شركات مقاولات تشطيب وديكور مصر",
  "site:yellowpages.com.eg مكاتب ديكور تصميم داخلي مصر",
  "مكاتب هندسية تشطيب شقق المنصورة طلخا ميت غمر اجا",
  "مكاتب مقاولات تشطيب شقق الدقهلية دمياط الشرقية الغربية",
  "مكاتب ديكور وتصميم داخلي المنصورة الدقهلية",
  "\"ستاير\" \"محتاج\" مصر",
  "\"ستائر\" \"عايز\" مصر",
  "\"ستارة\" \"مطلوب\" مصر",
  "\"تفصيل ستاير\" \"مين\" مصر",
  "\"تركيب ستائر\" \"حد يعرف\" مصر",
  "\"اكسسوارات ستاير\" مصر",
  "\"إكسسوارات ستائر\" جملة مصر",
  "\"أقمشة تنجيد\" \"سعر\" مصر",
  "\"اقمشة ستاير\" \"محتاج\" مصر",
  "\"قماش بلاك اوت\" مصر سعر",
  "\"بلاك اوت\" ستائر مطلوب مصر",
  "\"قماش سيلفا\" مصر",
  "\"سيلفا\" أقمشة ستائر مصر",
  "\"قماش چيرمان\" مصر",
  "\"قماش جيرمان\" ستائر مصر",
  "\"قماش ورلد\" ستائر مصر",
  "\"قماش كتان\" ستائر مصر",
  "\"قماش كتان\" تنجيد مصر",
  "\"قطيفة تنجيد\" مصر",
  "\"قماش قطيفة\" ستائر مصر",
  "\"قماش قطيفه\" تنجيد انتريه مصر",
  "\"ركنة تنجيد\" \"محتاج\" مصر",
  "\"ركنه تنجيد\" \"مين يعرف\" مصر",
  "\"صالون تنجيد\" \"مطلوب\" مصر",
  "\"انتريه تنجيد\" \"عايز\" مصر",
  "\"تنجيد انتريه\" \"بكام\" مصر",
  "\"منجد\" \"ركنة\" \"المنصورة\"",
  "\"منجد\" \"صالون\" \"الدقهلية\"",
  "\"تنجيد كراسي\" \"مطلوب\" مصر",
  "\"قماش تنجيد\" \"ركنة\" مصر",
  "\"قماش ستائر\" \"شقة\" مصر",
  "site:facebook.com \"قماش بلاك اوت\"",
  "site:facebook.com \"اكسسوارات ستاير\"",
  "site:facebook.com \"قماش سيلفا\"",
  "site:facebook.com \"قماش چيرمان\" OR \"قماش جيرمان\"",
  "site:facebook.com \"قماش ورلد\"",
  "site:facebook.com \"قماش كتان\" ستائر",
  "site:facebook.com \"قطيفة تنجيد\"",
  "site:facebook.com \"ركنة تنجيد\"",
  "site:facebook.com \"صالون تنجيد\"",
  "site:facebook.com \"انتريه تنجيد\"",
  "site:facebook.com/groups \"محتاج ستاير\" OR \"محتاج ستائر\"",
  "site:facebook.com/groups \"محتاج تنجيد\" OR \"عايز تنجيد\"",
  "site:instagram.com \"بلاك اوت\" ستائر مصر",
  "site:instagram.com \"سيلفا\" قماش ستائر",
  "site:instagram.com \"چيرمان\" OR \"جيرمان\" أقمشة",
  "site:instagram.com \"ورلد\" قماش ستائر",
  "site:instagram.com \"ركنة تنجيد\" مصر",
  "site:x.com \"محتاج ستاير\" OR \"محتاج ستائر\"",
  "site:x.com \"ركنة تنجيد\" OR \"صالون تنجيد\"",
  "site:linkedin.com \"curtain accessories\" Egypt",
  "site:linkedin.com \"blackout curtain fabric\" Egypt",
  "site:linkedin.com \"upholstery velvet fabric\" Egypt",
  "site:google.com/maps \"اكسسوارات ستائر\" مصر",
  "site:google.com/maps \"أقمشة بلاك اوت\" مصر",
  "site:google.com/maps \"أقمشة سيلفا\" مصر",
  "site:google.com/maps \"أقمشة جيرمان\" مصر",
  "site:google.com/maps \"أقمشة ورلد\" مصر",
  "site:google.com/maps \"أقمشة كتان\" ستائر مصر",
  "site:google.com/maps \"قطيفة تنجيد\" مصر",
  "site:google.com/maps \"تنجيد ركنة\" مصر",
  "site:google.com/maps \"تنجيد صالون\" مصر",
  "site:google.com/maps \"تنجيد انتريه\" مصر",
  "site:egyfinder.net/categories/ar/interior-decorators-designers/el-dakahleya مكاتب ديكور الدقهلية",
  "site:dalil140.com/category/ar/interior-decorators-designers/el-dakahleya مكاتب ديكور الدقهلية",
  "site:yellowpages.com.eg/ar/profile ستائر وتنجيد اقمشة ستائر مصر",
  "site:eg.kompass.com/a/ستائر-وشيش/15950 ستائر شيش مصنع مورد مصر",
  "site:kompass.com Egypt curtain suppliers upholstery fabrics manufacturers",
  "site:egytex.com/ar/directory مفروشات منزلية أقمشة تنجيد مصر",
  "site:egytex.com/ar/directory ستائر أقمشة مفروشات مصنع",
  "site:dalilbook.com/ar/eg/dir/textiles-fabrics-upholstery أقمشة مفروشات تنجيد مصر",
  "site:dalilbook.com ستائر مورد اقمشة ستائر مصر",
  "site:aqarategypt.com/ar/directory/egypt/category/decoration تشطيبات تصميم داخلي مصر",
  "site:egyfinder.net/categories/ar/interior-decorators-designers/el-dakahleya ميت غمر أجا شربين بلقاس",
  "site:dalil140.com/category/ar/construction/el-dakahleya مقاولات تشطيبات الدقهلية",
  "site:yellowpages.com.eg/ar/search شركات تشطيبات وديكور القاهرة الجيزة الاسكندرية",
  "site:yellowpages.com.eg/ar/search مكاتب تصميم داخلي مهندسين ديكور مصر",
  "site:facebook.com \"مكتب هندسي\" \"تشطيب شقق\" المنصورة",
  "site:facebook.com \"شركة تشطيبات\" \"المنصورة\" OR \"طلخا\" OR \"ميت غمر\"",
  "site:facebook.com \"مكتب ديكور\" \"الدقهلية\" OR \"دمياط\"",
  "site:facebook.com \"تسليم مفتاح\" شقق \"الدقهلية\"",
  "site:facebook.com \"تصميم داخلي\" \"المنصورة\" \"تشطيب\"",
  "site:instagram.com \"تشطيب شقق\" \"المنصورة\" OR \"الدقهلية\"",
  "site:linkedin.com/company Egypt interior design fitout contractor residential",
  "site:linkedin.com/company Egypt curtain upholstery manufacturer supplier",
  "site:google.com/maps \"مصنع ستائر\" \"دمياط\"",
  "site:google.com/maps \"ورشة تنجيد\" \"المنصورة\" OR \"طلخا\"",
  "site:google.com/maps \"محل أقمشة ستائر\" \"الدقهلية\"",
  "site:google.com/maps \"مكتب تشطيبات\" \"ميت غمر\" OR \"أجا\" OR \"شربين\"",
  "site:google.com/maps \"مكتب هندسي\" \"الزقازيق\" \"تصميم داخلي\"",
  "site:google.com/maps \"مكتب ديكور\" \"طنطا\" \"تشطيبات\"",
  "site:google.com/maps \"مقاولات تشطيب\" \"القاهرة\" OR \"الجيزة\"",
  "site:google.com/maps \"مصنع أقمشة تنجيد\" مصر",
  "site:google.com/maps \"مصنع أقمشة ستائر\" مصر",
  "site:facebook.com \"قماش ستائر\" \"مطلوب\" \"المنصورة\"",
  "site:facebook.com \"تنجيد ركنة\" \"مطلوب\" مصر",
  "site:facebook.com \"محتاج منجد\" \"الدقهلية\" OR \"دمياط\"",
  "site:facebook.com \"تفصيل ستائر\" \"شقة\" \"محتاج\" مصر",
  "site:x.com \"مطلوب ستائر\" OR \"محتاج ستاير\" Egypt",
  "site:instagram.com \"مطلوب تنجيد\" OR \"محتاج منجد\" Egypt",
  "site:facebook.com/groups/ ستاير عايز حد يفصل ستاير شقة مصر",
  "site:facebook.com/groups/ حد يعرف منجد ركنة انتريه صالون مصر",
  "site:facebook.com/groups/ محتاج قماش ستائر تقيل خفيف اجيب منين مصر",
  "site:facebook.com/groups/ مين يرشح محل قماش ستائر او تنجيد مصر",
  "site:facebook.com/posts/ عايز افصل ستاير شقة حد يرشح مصر",
  "site:facebook.com/posts/ محتاج منجد شاطر انتريه ركنة صالون مصر",
  "site:facebook.com/posts/ بدور على قماش ستائر بلاك اوت مصر",
  "site:facebook.com/posts/ حد يعرف مكان قماش تنجيد انتريهات مصر",
  "site:instagram.com/p/ محتاج ستائر تفصيل ستاير مصر",
  "site:x.com/status/ محتاج ستاير او منجد انتريه مصر",
  "site:facebook.com/groups/ مكتب هندسي تشطيب شقة ديكور داخلي المنصورة الدقهلية",
  "site:facebook.com/groups/ شركة مقاولات تشطيب شقق ستائر تنجيد مصر",
];
const OVERPASS = "https://overpass-api.de/api/interpreter";
const UA = "NaguibSelimOpportunityDiscovery/1.2 (public business discovery)";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchText(url, options = {}, retries = 3, timeoutMs = 15000) {
  let lastError;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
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
    let url = new URL(raw);
    if ((/^(l|lm)\.facebook\.com$/i.test(url.hostname)) && url.pathname === "/l.php") {
      const destination = url.searchParams.get("u") || url.searchParams.get("href");
      if (destination) url = new URL(destination);
    }
    if ((url.hostname === "www.google.com" || url.hostname === "google.com") && url.pathname === "/url") {
      const destination = url.searchParams.get("q") || url.searchParams.get("url");
      if (destination) url = new URL(destination);
    }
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
const EGYPT_LOCATIONS = [
  [/(10th of ramadan|العاشر من رمضان)/i, "العاشر من رمضان، الشرقية، مصر"],
  [/(new cairo|القاهرة الجديدة|التجمع الخامس)/i, "القاهرة الجديدة، القاهرة، مصر"],
  [/(6th of october|6 أكتوبر|السادس من اكتوبر)/i, "6 أكتوبر، الجيزة، مصر"],
  [/(mit ghamr|ميت غمر)/i, "ميت غمر، الدقهلية، مصر"],
  [/(aga|أجا|اجا)/i, "أجا، الدقهلية، مصر"],
  [/(dekernes|دكرنس)/i, "دكرنس، الدقهلية، مصر"],
  [/(sherbin|شربين)/i, "شربين، الدقهلية، مصر"],
  [/(belqas|بلقاس)/i, "بلقاس، الدقهلية، مصر"],
  [/(talkha|طلخا)/i, "طلخا، الدقهلية، مصر"],
  [/(mansoura|المنصورة|المنصوره)/i, "المنصورة، الدقهلية، مصر"],
  [/(damietta|دمياط)/i, "دمياط، مصر"],
  [/(tanta|طنطا)/i, "طنطا، الغربية، مصر"],
  [/(zagazig|الزقازيق)/i, "الزقازيق، الشرقية، مصر"],
  [/(cairo|القاهرة|القاهره)/i, "القاهرة، مصر"],
  [/(giza|الجيزة)/i, "الجيزة، مصر"],
  [/(alexandria|اسكندرية|الإسكندرية|الاسكندريه)/i, "الإسكندرية، مصر"],
  [/(ismailia|الإسماعيلية)/i, "الإسماعيلية، مصر"],
  [/(port said|بورسعيد)/i, "بورسعيد، مصر"],
  [/(kafr el sheikh|كفر الشيخ)/i, "كفر الشيخ، مصر"],
  [/(الدقهليه|الدقهلية)/i, "الدقهلية، مصر"],
  [/(الشرقيه|الشرقية)/i, "الشرقية، مصر"],
  [/(الغربيه|الغربية)/i, "الغربية، مصر"],
  [/(المنوفيه|المنوفية)/i, "المنوفية، مصر"],
  [/(البحيره|البحيرة)/i, "البحيرة، مصر"],
  [/(shibin el kom|شبين الكوم)/i, "شبين الكوم، المنوفية، مصر"]
];
function inferEgyptLocation(...values) {
  const text = values.filter(Boolean).join(" ");
  for (const [pattern, location] of EGYPT_LOCATIONS) if (pattern.test(text)) return location;
  return "مصر - يحتاج تحديد ومراجعة";
}
function extractBingRssResults(xml, query) {
  const results = [];
  const field = (item, name) => {
    const match = item.match(new RegExp("<" + name + ">([\\s\\S]*?)</" + name + ">", "i"));
    return match ? decode(match[1].replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim()) : "";
  };
  for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const item = match[1];
    const url = canonical(field(item, "link"));
    const title = strip(field(item, "title"));
    const snippet = strip(field(item, "description"));
    if (!url || !title) continue;
    const parsed = new URL(url);
    const googleMaps = parsed.hostname.includes("google.") && parsed.pathname.includes("/maps");
    results.push({
      platform: googleMaps ? "Google Maps (indexed)" : parsed.hostname,
      searchProvider: "Bing RSS",
      sourceUrl: url,
      title,
      details: snippet,
      category: classifySearchResult({ title, details: snippet, sourceUrl: url }),
      location: inferEgyptLocation(title, snippet, query),
      publishedAt: "",
      evidence: "نتيجة مفهرسة من Bing RSS؛ يلزم مراجعة المصدر والتاريخ",
      confidence: "review",
      searchQuery: query
    });
  }
  return results;
}
function extractSearchResults(html, query) {
  const results = [];
  const anchorPattern = new RegExp('<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\\s\\S]*?)<\\/a>', "gi");
  const matches = [...html.matchAll(anchorPattern)];
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index];
    let href = decode(match[1] || "");
    try {
      const redirect = new URL(href, "https://duckduckgo.com");
      href = redirect.searchParams.get("uddg") || href;
    } catch {}
    const url = canonical(href);
    const title = strip(match[2] || "");
    const start = match.index || 0;
    const end = matches[index + 1]?.index ?? html.length;
    const fragment = html.slice(start, end);
    const snippetPattern = new RegExp('class="result__snippet"[^>]*>([\\s\\S]*?)<\\/div>', "i");
    const snippet = strip(fragment.match(snippetPattern)?.[1] || "");
    if (!url || !title) continue;
    const parsed = new URL(url);
    const googleMaps = parsed.hostname.includes("google.") && parsed.pathname.includes("/maps");
    results.push({
      platform: googleMaps ? "Google Maps (indexed)" : parsed.hostname,
      searchProvider: "DuckDuckGo HTML",
      sourceUrl: url,
      title,
      details: snippet,
      category: classifySearchResult({ title, details: snippet, sourceUrl: url }),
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
function extractPublishedAt(html = "") {
  const patterns = [
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|og:published_time|datePublished|pubdate|date)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|og:published_time|datePublished|pubdate|date)["']/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
    /["']datePublished["']\\s*:\\s*["']([^"']+)["']/i
  ];
  for (const pattern of patterns) {
    const value = html.match(pattern)?.[1];
    if (!value) continue;
    const timestamp = Date.parse(value);
    if (Number.isFinite(timestamp) && timestamp <= Date.now()) return new Date(timestamp).toISOString();
  }
  return "";
}
async function verifyDirectPostDates(items) {
  const candidates = items.filter(item => {
    try {
      const url = new URL(item.sourceUrl);
      const host = url.hostname.replace(/^www\\./,"").toLowerCase();
      const social = ["facebook.com","instagram.com","x.com","twitter.com","linkedin.com"].some(domain => host === domain || host.endsWith("." + domain));
      const marketplace = host === "souqteb.com" && url.pathname.startsWith("/souq/l/post-");
      return (social || marketplace) && !item.publishedAt;
    } catch { return false; }
  });
  for (const item of candidates) {
    try {
      const html = await fetchText(item.sourceUrl, { headers: { accept: "text/html" } }, 1, 12000);
      const publishedAt = extractPublishedAt(html);
      if (publishedAt) {
        item.publishedAt = publishedAt;
        item.evidence += "; publication timestamp extracted from public page metadata";
      } else {
        item.evidence += "; direct page checked, no reliable publication timestamp exposed";
      }
    } catch (error) {
      item.evidence += "; direct page date check unavailable: " + error.message;
    }
    await sleep(900);
  }
  return candidates.length;
}
async function searchWeb() {
  const all = [];
  const failures = [];
  const batchSize = 4;
  for (let offset = 0; offset < SEARCHES.length; offset += batchSize) {
    const batch = SEARCHES.slice(offset, offset + batchSize);
    const settled = await Promise.all(batch.map(async query => {
      const attempts = await Promise.allSettled([
        fetchText("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query), {
          headers: { accept: "text/html" }
        }, 1, 10000),
        fetchText("https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query), {
          headers: { accept: "application/rss+xml, application/xml, text/xml" }
        }, 1, 10000)
      ]);
      const results = [];
      const failed = [];
      if (attempts[0].status === "fulfilled") results.push(...extractSearchResults(attempts[0].value, query));
      else failed.push({ provider: "DuckDuckGo HTML", query, error: attempts[0].reason?.message || "search failed" });
      if (attempts[1].status === "fulfilled") results.push(...extractBingRssResults(attempts[1].value, query));
      else failed.push({ provider: "Bing RSS", query, error: attempts[1].reason?.message || "search failed" });
      return { results, failures: failed };
    }));
    for (const item of settled) {
      all.push(...item.results);
      failures.push(...item.failures);
    }
    await sleep(700);
  }
  return { results: all, failures };
}
const KOMPASS_DIRECTORIES = [
  "https://eg.kompass.com/a/%D8%B3%D8%AA%D8%A7%D9%8A%D9%94%D8%B1-%D9%88%D8%B4%D9%8A%D8%B4/15950/",
  "https://eg.kompass.com/a/%D9%85%D9%81%D8%B1%D9%88%D8%B4%D8%A7%D8%AA-%D8%AA%D9%86%D8%AC%D9%8A%D8%AF/15820/",
  "https://eg.kompass.com/a/%D8%A7%D9%84%D8%A7%D9%94%D9%82%D9%85%D8%B4%D8%A9-%D9%88%D8%A7%D9%84%D8%B5%D9%88%D9%81-%D9%88%D8%A7%D9%84%D8%B4%D8%B9%D8%B1/12310/"
];
function kompassLocation(locality = "") {
  const value = String(locality || "").replace(/[._]/g, " ").trim();
  return inferEgyptLocation(value) !== "مصر - يحتاج تحديد ومراجعة"
    ? inferEgyptLocation(value)
    : (value ? value + "، مصر" : "مصر - يحتاج تحديد ومراجعة");
}
function extractKompassOrganizations(html) {
  const results = [];
  const fragments = String(html || "").split(/<script/i).slice(1);
  for (const fragment of fragments) {
    const openEnd = fragment.indexOf(">");
    const close = fragment.toLowerCase().indexOf("</script>");
    if (openEnd < 0 || close < 0) continue;
    const attributes = fragment.slice(0, openEnd).toLowerCase();
    if (!attributes.includes("application/ld+json")) continue;
    let data;
    try { data = JSON.parse(fragment.slice(openEnd + 1, close)); } catch { continue; }
    const lists = [data?.mainEntity, ...(Array.isArray(data?.["@graph"]) ? data["@graph"] : [])];
    for (const list of lists) {
      const entries = list?.itemListElement || [];
      for (const entry of entries) {
        const org = entry?.item || entry;
        const title = String(org?.name || "").trim();
        const details = String(org?.description || "").trim();
        const sourceUrl = canonical(org?.url || "");
        const combined = title + " " + details;
        if (!title || !sourceUrl || !/(ستائر|ستاير|تنجيد|مفروشات|قماش تنجيد|curtain|drapery|upholstery)/i.test(combined)) continue;
        if (/(ملابس|فساتين|ملابس جاهزة|clothing|apparel|dress fabric)/i.test(combined)) continue;
        const location = kompassLocation(org?.address?.addressLocality || "");
        const phone = String(org?.telephone || "").trim();
        results.push({
          platform: "Kompass",
          sourceUrl,
          title,
          identity: title,
          details: details + (phone ? "; رقم منشور بالدليل: " + phone : ""),
          category: "b2b",
          location,
          publishedAt: "",
          evidence: "ملف شركة عام على Kompass؛ النشاط والوصف والعنوان مستخرجة من بيانات الصفحة العامة",
          confidence: "review"
        });
      }
    }
  }
  return results;
}
async function searchKompassDirectories() {
  const settled = await Promise.allSettled(KOMPASS_DIRECTORIES.map(url =>
    fetchText(url, { headers: { accept: "text/html" } }, 2, 30000)
  ));
  const results = [];
  const failures = [];
  for (let i = 0; i < settled.length; i++) {
    if (settled[i].status === "fulfilled") results.push(...extractKompassOrganizations(settled[i].value));
    else failures.push({ provider: "Kompass directory", query: KOMPASS_DIRECTORIES[i], error: settled[i].reason?.message || "scrape failed" });
  }
  return { results, failures };
}
async function searchOpenStreetMap() {
  const query = '[out:json][timeout:90];area["ISO3166-1"="EG"]->.egypt;(' +
    'nwr["shop"~"curtain|upholstery"](area.egypt);' +
    'nwr["craft"="upholsterer"](area.egypt);' +
    'nwr["office"~"interior_design|architect|construction_company"](area.egypt);' +
    'nwr["craft"~"builder|contractor"](area.egypt);' +
    'nwr["construction"~"residential|commercial"](area.egypt);' +
    ');out center tags;';
  const raw = await fetchText(OVERPASS, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "data=" + encodeURIComponent(query)
  }, 2, 120000);
  const data = JSON.parse(raw);
  const results = [];
  let reverseGeocodingChecks = 0;
  for (const element of data.elements || []) {
    const tags = element.tags || {};
    const name = tags.name || tags["name:ar"] || tags.brand;
    if (!name) continue;
    let address = [tags["addr:city"], tags["addr:suburb"], tags["addr:street"], tags["addr:state"]]
      .filter(Boolean).join("، ");
    const latitude = element.lat ?? element.center?.lat;
    const longitude = element.lon ?? element.center?.lon;
    if (!tags["addr:city"] && !tags["addr:suburb"] && !tags["addr:state"] && Number.isFinite(latitude) && Number.isFinite(longitude) && reverseGeocodingChecks < 120) {
      reverseGeocodingChecks++;
      try {
        const reverse = JSON.parse(await fetchText(
          "https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=10&lat=" +
          encodeURIComponent(latitude) + "&lon=" + encodeURIComponent(longitude),
          { headers: { accept: "application/json" } }, 2, 15000
        ));
        const a = reverse.address || {};
        address = [a.city || a.town || a.village || a.municipality || a.county, a.state]
          .filter(Boolean).join("، ");
      } catch (error) {
        console.warn("Reverse geocoding failed:", name, error.message);
      }
      await sleep(1100);
    }
    if (!address && Number.isFinite(latitude) && Number.isFinite(longitude)) address = "مصر - يحتاج تحديد ومراجعة";
    const type = tags.shop || tags.craft || tags.office || "business";
    const id = element.type + "/" + element.id;
    results.push({
      platform: "OpenStreetMap",
      sourceUrl: "https://www.openstreetmap.org/" + id,
      title: name,
      details: "نشاط مسجل على خريطة عامة: " + type,
      category: classifyOsmBusiness(type, name),
      location: address || "مصر - الموقع يحتاج تدقيق",
      publishedAt: "",
      evidence: "OSM " + id + "; coordinates " + latitude + ", " + longitude,
      confidence: "review",
      latitude,
      longitude
    });
  }
  results.reverseGeocodingChecks = reverseGeocodingChecks;
  return results;
}
const [web, maps, kompass, crust] = await Promise.all([
  searchWeb(),
  searchOpenStreetMap().catch(error => {
    console.warn("OpenStreetMap failed:", error.message);
    return [];
  }),
  searchKompassDirectories(),
  searchCrustApiMaps()
]);
const unique = new Map();
for (const item of [...web.results, ...maps, ...kompass.results, ...crust.results]) {
  const url = canonical(item.sourceUrl);
  if (!url) continue;
  const normalized = { ...item, sourceUrl: url };
  if (!unique.has(url)) unique.set(url, normalized);
  else unique.set(url, mergeDuplicateCandidate(unique.get(url), normalized));
}
const VERIFIED_SEED_POSTS = [
  {
    platform: "Facebook",
    sourceUrl: "https://www.facebook.com/groups/392107259862128/posts/1196884086051104/",
    title: "كنت محتاج صنايعي ستائر يكون شغال في السادات",
    details: "طلب مستهلك لفني ستائر؛ منشور في مجموعة ملتقى أهالي مدينة السادات",
    category: "b2c_candidate",
    location: "مدينة السادات، المنوفية، مصر",
    publishedAt: "2026-11-29T09:47:00+02:00",
    evidence: "تم فتح المنشور العام والتحقق من النص والتاريخ؛ المدينة مستدل عليها من اسم المجموعة",
    confidence: "verified_public_post"
  },
  {
    platform: "Facebook",
    sourceUrl: "https://www.facebook.com/groups/2090581227909685/posts/4110541625913625/",
    title: "حد يعرف منجد شاطر ينجد انتريه",
    details: "طلب مستهلك لترشيح منجد لتنجيد انتريه؛ منشور في مجموعة حلوان و15 مايو",
    category: "b2c_candidate",
    location: "حلوان / 15 مايو، القاهرة، مصر",
    publishedAt: "2026-11-29T14:50:00+02:00",
    evidence: "تم التحقق من نص المنشور وتاريخه؛ النطاق الجغرافي مستدل عليه من اسم المجموعة",
    confidence: "verified_public_post"
  },
  {
    platform: "Facebook",
    sourceUrl: "https://www.facebook.com/groups/688751681738964/posts/2220249068589210/",
    title: "طلب فني ستائر في دنديط؛ العميل سيوفر الخامات والقماش",
    details: "طلب مستهلك لخدمة تركيب/تنفيذ ستائر؛ المنشور مكرر في مجموعة أخرى ويحتسب فرصة واحدة",
    category: "b2c_candidate",
    location: "دنديط، مركز ميت غمر، الدقهلية، مصر",
    publishedAt: "2026-11-30T07:56:00+02:00",
    evidence: "تم التحقق من نص المنشور وتاريخه؛ المكان مذكور في سياق المجموعة/المنشور",
    confidence: "verified_public_post"
  }
];

// Merge duplicate URLs instead of keeping whichever search engine returned first.
 // Bing snippets often contain a locality omitted by DuckDuckGo; retain that
 // better location and any independently extracted publication timestamp.
function hasSpecificEgyptLocation(value = "") {
  return /(القاهرة|القاهره|الجيزة|الجيزه|الإسكندرية|الاسكندرية|الدقهلية|الدقهليه|المنصورة|المنصوره|طلخا|ميت غمر|أجا|اجا|دكرنس|شربين|بلقاس|دمياط|طنطا|الغربية|الغربيه|الشرقية|الشرقيه|الزقازيق|كفر الشيخ|المنوفية|المنوفيه|البحيرة|البحيره|بني سويف|الفيوم|المنيا|أسيوط|اسيوط|سوهاج|قنا|الأقصر|الاقصر|أسوان|اسوان|بورسعيد|الإسماعيلية|الاسماعيلية|السويس|القليوبية|شبين الكوم|العاشر من رمضان|مدينة نصر|القاهرة الجديدة|cairo|giza|alexandria|dakahlia|mansoura|talkha|damietta|tanta|gharbia|sharqia|zagazig)/i.test(String(value || ""));
}
function mergeDuplicateCandidate(existing, incoming) {
  const location = hasSpecificEgyptLocation(incoming.location) && !hasSpecificEgyptLocation(existing.location)
    ? incoming.location
    : existing.location;
  const details = [...new Set([existing.details, incoming.details].map(value => String(value || "").trim()).filter(Boolean))].join("; ").slice(0, 5000);
  const evidence = [...new Set([existing.evidence, incoming.evidence].map(value => String(value || "").trim()).filter(Boolean))].join("; ").slice(0, 2500);
  const publishedAt = existing.publishedAt || incoming.publishedAt || "";
  const category = existing.category === "b2c_candidate" || incoming.category === "b2c_candidate"
    ? "b2c_candidate"
    : existing.category === "b2b" || incoming.category === "b2b" ? "b2b" : "review";
  return { ...existing, title: existing.title || incoming.title, details, evidence, location, publishedAt, category };
}
const rawItems = [...unique.values(), ...VERIFIED_SEED_POSTS];
const directPostDateChecks = await verifyDirectPostDates(rawItems);
const items = rawItems.map(item => ({...item, ...scoreOpportunity(item), commentsAvailable: false}));
const eligibleItems = items.filter(item => item.eligibleForDistribution);
const directPosts = items.filter(item => /facebook|instagram|x.com|twitter|linkedin/i.test(item.platform) && ["/posts/","/permalink/","/status/","/p/","/reel/","/feed/update/"].some(part => item.sourceUrl.includes(part)));
const report = {
  generatedAt: new Date().toISOString(),
  schedule: "every 3 hours at minute 17 UTC (GitHub Actions schedule)",
  coverage: {
    publicSearchQueries: SEARCHES.length,
    searchResults: web.results.length,
    duckduckgoResults: web.results.filter(item => item.searchProvider === "DuckDuckGo HTML").length,
    bingRssResults: web.results.filter(item => item.searchProvider === "Bing RSS").length,
    googleMapsIndexedResults: web.results.filter(item => item.platform === "Google Maps (indexed)").length,
    socialAndWebResults: web.results.filter(item => item.platform !== "Google Maps (indexed)").length,
    openStreetMapBusinesses: maps.length,
    kompassCompanies: kompass.results.length,
    crustApiMapsEnabled: crust.enabled,
    crustApiBusinessResults: crust.results.length,
    crustApiLocation: crust.location,
    crustApiCredits: crust.credits ?? null,
    crustApiCreditsRemaining: crust.creditsRemaining ?? null,
    reverseGeocodingChecks: maps.reverseGeocodingChecks || 0,
    b2bCandidatesNeedingAdminReview: items.filter(item => item.category === "b2b").length,
    consumerRequestCandidatesNeedingDirectPostAndDateVerification: items.filter(item => item.category === "b2c_candidate").length,
    manualReviewCandidates: items.filter(item => item.category === "review").length,
    uniqueCandidates: items.length,
    dateVerifiedWithinSevenDays: items.filter(item => item.publishedAt && item.dateVerified && Date.now()-Date.parse(item.publishedAt)<=7*86400000).length,
    unknownOrUnverifiedDate: items.filter(item => !item.dateVerified).length,
    strongScoredCandidates: items.filter(item => item.tier === "strong").length,
    distributionEligibleCandidates: eligibleItems.length,
    directPublicPostCandidates: directPosts.length,
    directPostDateChecks,
    souqtebBuyerRequestCandidates: items.filter(item => item.platform === "souqteb.com" && item.category === "b2b").length,
    excludedUnrelatedResults: items.filter(item => item.tier === "excluded").length,
    commentsExtracted: 0,
    failedSearches: web.failures.length + kompass.failures.length + crust.failures.length
  },
  failedSearches: [...web.failures, ...kompass.failures, ...crust.failures],
  limitations: [
    "Only publicly indexed search results and public OpenStreetMap records are collected.",
    "Comment threads are not crawled; comments available only inside platform pages are not extracted.",
    "Social-post results without a verified publication timestamp are not confirmed to be within seven days.",
    "Scores prioritize review and are not a verified probability of sale.",
    "Facebook/Instagram/X/LinkedIn private groups, non-indexed posts, comments, and logged-in content are not guaranteed to be accessible.",
    "Google Maps coverage combines public search indexing, OpenStreetMap, and optional CrustAPI Maps (one request, maximum three results per scheduled run when CRUSTAPI_API_KEY is configured).",
    "Generic furniture/fabric/architect records are held for review and are not treated as curtain/upholstery leads.",
    "Consumer candidates are accepted only from direct public social posts with explicit buyer intent; publication date must still be verified within seven days.",
    "This discovery step writes a verified-candidate artifact; the following workflow step imports qualified leads and distributes new assignments."
  ],
  items
};
await writeFile("opportunity-discovery.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.coverage));
