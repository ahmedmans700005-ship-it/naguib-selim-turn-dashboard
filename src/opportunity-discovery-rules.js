const norm = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[أإآ]/g,"ا").replace(/[ىي]/g,"ي").replace(/[\u064B-\u065F\u0670ـ]/g,"").replace(/\s+/g," ").trim();
const relevant = /(ستائر|ستاير|ستاره|ستارة|تنجيد|انتريه|انتريهات|ركنه|ركنة|صالون|منجد|مفروشات|كرانيش|بلاند|اكسسوارات ستاير|اكسسوارات ستائر|بلاك ?اوت|شيفون|تول|شانيليا|جاكار|بوكلت|اوت دور|جلد مقلوب|جلد سويدي|كوشن|كوشنز|مواسير ستائر|براقع|blackout|sheer curtain|chiffon|tulle|chenille|boucle|suede|cushions|outdoor fabric|سيلفا|چيرمان|جيرمان|ورلد|كتان|قطيفه|قطيفة|اقمشة ستاير|اقمشه ستاير|اقمشة تنجيد|اقمشه تنجيد|قماش ستائر|قماش تنجيد|curtain|drapery|upholstery|upholsterer|upholstered|window blind|curtain accessories|blackout fabric|linen fabric|velvet fabric|مكاتب? هندسي|مكتب هندسي|مقاولات|مقاول تشطيب|تشطيب شقق|تشطيبات|تشطيب داخلي|مكتب ديكور|ديكور داخلي|تصميم داخلي|fit ?out|interior design|engineering office|construction company|apartment finishing|residential finishing)/i;
const clothing = /(ملابس|فساتين|فستان|أزياء|ازياء|ملابس جاهزة|menswear|womenswear|clothing|apparel|dress fabric)/i;
const outOfScope = /(مراتب|مرتبة|مراتب قطن|مراتب طبي|مرتبه|مراتب|مخدات|ملايات|لحاف|بطاطين|سجاد|موكيت|تنجيد سيارات|فرش سيارات|كراسي سيارات|car upholstery|mattress|mattresses|bedding|carpet|rug|automotive upholstery)/i;
const nonEgyptOrSelf = /(نجيب سليم|naguib ?selim|في قطر|بدولة قطر|السعودية|الرياض|جدة|الدمام|الامارات|الإمارات|دبي|ابوظبي|أبوظبي|الكويت|البحرين|سلطنة عمان|الاردن|الأردن|لبنان|المغرب|تونس|الجزائر|العراق|ليبيا|اليمن|qatar|saudi|riyadh|jeddah|dubai|kuwait|bahrain|oman|jordan)/i;
const staleMultiYearPost = /(?:\*\s*[1-9]\d?\s*y\b|منذ\s+(?:عام|سنة|سنتين|\d+\s+(?:سنة|سنوات|اعوام|أعوام)))/i;
const jobAd = /(وظيفة|وظائف|توظيف|فرصة عمل|فرص عمل|مطلوب للتعيين|مطلوب\s+(?:مهندس|مهندسة|مصمم|مصممة|فني|صنايعي|عامل|عمال|محاسب|سكرتير|مندوب)|سيرة ذاتية|الراتب|راتب شهري|دوام كامل|حديث التخرج|خبرة لا تقل|شروط التقديم|التقديم للوظيفة|careers?|hiring|job opening|vacanc(?:y|ies)|apply now|send your cv|resume)/i;
const unrelatedServiceRequest = /(وكالة تسويق|تسويق رقمي|إدارة حملات|ادارة حملات|سوشيال ميديا|ميديا باينج|كتابة المحتوى|جلب العملاء|marketing agency|media buying|digital marketing|lead generation|ad copy|تطوير مواقع|تصميم جرافيك|شركة برمجة)/i;
const furnitureSale = /(?:(?:انتريه|ركنه|ركنة|صالون|كنبة|كنب|sofa|couch).{0,30}(?:للبيع|معروض للبيع|مستعمل)|(?:للبيع|معروض للبيع|مستعمل).{0,30}(?:انتريه|ركنه|ركنة|صالون|كنبة|كنب|sofa|couch))/i;
const buyerIntent = /(عايز(?:ة|ه)?|عاوز(?:ة|ه)?|محتاج(?:ة|ه)?|محتاج حد|بدور على|بدور عن|مطلوب(?:ة)?(?: لي)?|مين يعرف|حد يعرف|مين يعمل|في حد بيعمل|حد بيعمل|في حد كويس|حد كويس|في حد شاطر|حد شاطر|مين شغال|بكام المتر|فين وبكام|انا عروسة|انا عروسه|بجهز بيتي|بجهز شقتي|عندي استفسار|استفسار|لو سمحتم|ممكن سؤال|حد جرب|حد اشتري|حد اشترى|هو في|اريد|أريد|ابحث عن|looking for|need(?:ing)?|anyone know|recommend(?:ation)?)/i;
const sellerIntent = /(مصنع|مصانع|تاجر|تجار|جملة|معرض|محل|شركة|مورد|وكيل|متخصص|نقدم|نوفر|خدمات|تصنيع|مبيعات|اتصل بنا|تواصل معنا|للتواصل|ورشة|فروعنا|خصومات|عروض|اعمالنا|متاح لدينا|توريد بالجملة|توريد للمشروعات|توريد للشركات|مكتب هندسي|مكتب استشاري|استشارات هندسية|مكتب ديكور|مكاتب هندسية|مكاتب ديكور|تشطيبات وديكور|بيع اقمشة|بيع أقمشة|بيع ستائر|بيع ستاير|جروب ستائر|جروب أقمشة|جروب اقمشة|manufacturer|wholesale|supplier|showroom|curtain shop|curtain store|upholstery shop|upholstery store|engineering office|interior design office|we offer|our services)/i;

function isDirectPublicPost(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.replace(/^www\./,"").toLowerCase();
    const path = url.pathname.toLowerCase();
    if (host === "facebook.com" || host.endsWith(".facebook.com")) {
      return /\/posts\/|\/permalink\.php$|\/photo\.php$|\/videos\/|\/reel\/|\/groups\/[^/]+\/(?:posts|permalink)\//.test(path) ||
        (path === "/" && url.searchParams.has("story_fbid"));
    }
    if (host === "instagram.com" || host.endsWith(".instagram.com")) return /^\/(p|reel|tv)\//.test(path);
    if (host === "x.com" || host === "twitter.com") return /\/status\/\d+/.test(path);
    if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return /\/posts\/|\/feed\/update\//.test(path);
    return false;
  } catch { return false; }
}

function isDirectMarketplacePost(rawUrl) {
  try { const url = new URL(rawUrl); return url.hostname.replace(/^www\./,"").toLowerCase() === "souqteb.com" && /^\/souq\/l\/post-/.test(url.pathname); } catch { return false; }
}

function isBusinessProfileOrServicePage(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.replace(/^www\./,"").toLowerCase();
    const path = url.pathname.toLowerCase();
    if (isDirectPublicPost(rawUrl)) return false;
    if ((host === "google.com" || host.endsWith(".google.com")) && !path.startsWith("/maps")) return false;
    if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return /^\/company\//.test(path);
    if (host === "facebook.com" || host.endsWith(".facebook.com")) {
      if (/^\/(events|watch|marketplace|groups)(\/|$)/.test(path)) return false;
      return /^\/(pages|p)\//.test(path) || /^\/profile\.php$/.test(path) || /^\/[a-z0-9._-]+\/?$/.test(path);
    }
    if (host === "instagram.com" || host.endsWith(".instagram.com")) return /^\/[a-z0-9._]+\/?$/.test(path);
    if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return /^\/@[a-z0-9._]+\/?$/.test(path);
    if (host === "x.com" || host === "twitter.com") return /^\/[a-z0-9_]+\/?$/.test(path);
    if (/\/(category|tag|search|page|listing|listings|properties|apartments|blog|blogs|article|articles|news|discover|hashtag|explore)(\/|$)/.test(path)) return false;
    return true;
  } catch { return false; }
}

export function classifySearchResult({ title = "", details = "", sourceUrl = "" }) {
  const titleNorm = norm(title);
  const text = norm(title + " " + details);
  if (!relevant.test(text) || clothing.test(text) || outOfScope.test(text) || furnitureSale.test(text) || nonEgyptOrSelf.test(text) || jobAd.test(text) || unrelatedServiceRequest.test(text) || staleMultiYearPost.test(title + " " + details)) return "review";
  const directPost = isDirectPublicPost(sourceUrl);
  if (directPost && buyerIntent.test(titleNorm) && !sellerIntent.test(titleNorm)) return "b2c_candidate";
  const buyer = buyerIntent.test(text);
  const seller = sellerIntent.test(text);
  if (buyer && !seller && directPost) return "b2c_candidate";
  if (buyer && isDirectMarketplacePost(sourceUrl)) return "b2b";
  if (seller && (directPost || isBusinessProfileOrServicePage(sourceUrl))) return "b2b";
  return "review";
}

export function classifyOsmBusiness(type = "", name = "") {
  const tag = norm(type);
  const label = norm(name);
  if (clothing.test(label)) return "review";
  if (tag === "curtain" || tag === "upholstery" || tag === "upholsterer" || (tag === "fabric" && relevant.test(label) && !clothing.test(label))) return "b2b";
  if (tag === "interior_design" && /(ديكور|تصميم|interior|design)/i.test(label) && relevant.test(label)) return "b2b";
  if (["architect","construction_company","builder","contractor"].includes(tag) &&
      /(مكتب|شركة|مهندس|مقاول|مقاولات|تشطيب|ديكور|architecture|architect|engineering|construction|contractor|fit.?out|interior)/i.test(label)) return "b2b";
  return "review";
}

export function isCurtainOrUpholsteryText(value = "") {
  const text = norm(value);
  return relevant.test(text) && !clothing.test(text) && !outOfScope.test(text) && !furnitureSale.test(text) && !nonEgyptOrSelf.test(text) && !jobAd.test(text) && !unrelatedServiceRequest.test(text);
}

const explicitNeed = /(طلب|محتاج|عايز|عاوز|مطلوب|بدور على|بدور عن|مين يعرف|حد يعرف|مين يرشح|حد يرشح|حد يفصل|شقتي|فيلا|عندي استفسار|استفسار|ممكن سؤال|حد جرب|حد اشتري|حد اشترى|looking for|need someone|recommend)/i;
const priceIntent = /(سعر|اسعار|تكلفة|بكام|كام|عرض سعر|معاينة|توريد|تنفيذ|price|cost|quote)/i;
const specificNeed = /(شقة|شقتي|فيلا|بيت|غرفة|صالة|انتريه|صالون|كنب|ستائر|ستاير|تنجيد|منجد|تركيب|مشروع|مكتب|فندق|بلاك ?اوت|شيفون|تول|شانيليا|بوكلت|اوت دور|كوشن|كابوتينية|كابوتنيه|قماش|متر|سرير|رعاية|مستشفى|عيادة|apartment|villa|home|room|sofa|project|curtain|upholstery)/i;
const egyptLocation = /(القاهرة|الجيزة|الاسكندرية|الإسكندرية|الدقهلية|المنصورة|طلخا|دمياط|طنطا|الغربية|الشرقية|الزقازيق|كفر الشيخ|المنوفية|البحيرة|بني سويف|الفيوم|المنيا|اسيوط|أسيوط|سوهاج|قنا|الاقصر|الأقصر|اسوان|أسوان|بورسعيد|الاسماعيلية|الإسماعيلية|السويس|القليوبية|cairo|giza|alexandria|dakahlia|mansoura|egypt|(?:^|[\s،,()\-/])مصر(?:ي|ية|يين)?(?=$|[\s،,()\-/]))/i;
const specificEgyptLocation = /(القاهرة|القاهره|الجيزة|الجيزه|الإسكندرية|الاسكندرية|الدقهلية|الدقهليه|المنصورة|المنصوره|طلخا|ميت غمر|أجا|اجا|دكرنس|شربين|بلقاس|دمياط|طنطا|الغربية|الغربيه|الشرقية|الشرقيه|الزقازيق|كفر الشيخ|المنوفية|المنوفيه|البحيرة|البحيره|بني سويف|الفيوم|المنيا|أسيوط|اسيوط|سوهاج|قنا|الأقصر|الاقصر|أسوان|اسوان|بورسعيد|الإسماعيلية|الاسماعيلية|السويس|القليوبية|شبين الكوم|العاشر من رمضان|مدينة نصر|القاهرة الجديدة|cairo|giza|alexandria|dakahlia|mansoura|talkha|damietta|tanta|gharbia|sharqia|zagazig)/i;

export function scoreOpportunity({title="",details="",sourceUrl="",publishedAt="",location="",category=""}={}) {
  const text = norm(title+" "+details);
  const relevantLead = relevant.test(text) && !clothing.test(text) && !outOfScope.test(text) && !furnitureSale.test(text) && !nonEgyptOrSelf.test(text) && !jobAd.test(text) && !unrelatedServiceRequest.test(text) && !staleMultiYearPost.test(title + " " + details);
  const directPost = isDirectPublicPost(sourceUrl);
  const directMarketplacePost = isDirectMarketplacePost(sourceUrl);
  const directRequest = directPost || directMarketplacePost;
  const reasons=[];
  let score=0;
  if (!relevantLead) {
    return {score:0,reasons:["المحتوى لا يثبت أنه عن أقمشة الستائر أو التنجيد"],tier:"excluded",dateVerified:false,eligibleForDistribution:false};
  }
  if ((explicitNeed.test(text) || /(في حد بيعمل|حد بيعمل|مين شغال|محتاج 1000)/i.test(text)) && directRequest) {score+=30; reasons.push("طلب شراء/خدمة صريح في منشور مباشر");}
  if (priceIntent.test(text)) {score+=15; reasons.push("إشارة لسعر أو تكلفة أو تنفيذ");}
  if (specificNeed.test(text)) {score+=15; reasons.push("احتياج أو مشروع محدد");}
  score+=15; reasons.push("تخصص ستائر أو تنجيد واضح");
  if (egyptLocation.test(location+" "+text)) {score+=10; reasons.push("موقع داخل مصر ظاهر");}
  const age=Date.parse(publishedAt);
  const requiresRecentPostDate = directPost || directMarketplacePost;
  const dateVerified = !requiresRecentPostDate || (Number.isFinite(age) && age<=Date.now() && age>=Date.now()-3*86400000);
  if (requiresRecentPostDate && dateVerified) { const days=(Date.now()-age)/86400000; score+=days<=2?10:5; reasons.push("تاريخ المنشور موثق داخل آخر 3 أيام"); }
  else if (requiresRecentPostDate) reasons.push("تاريخ المنشور غير متحقق أو أقدم من 3 أيام؛ لا يسمح بالتوزيع");
  if (category==="b2b" && specificEgyptLocation.test(location) && sellerIntent.test(text)) { score+=25; reasons.push("نشاط تجاري معلن في موقع مصري محدد"); }
  else if (category==="b2b" && egyptLocation.test(location+" "+text) && sellerIntent.test(text)) { score+=25; reasons.push("نشاط تجاري أو مجموعة متخصصة داخل مصر"); }
  else if (!requiresRecentPostDate) reasons.push("مصدر نشاط تجاري عام؛ لا ينطبق عليه شرط حداثة المنشور");
  if (directPost) {score+=5; reasons.push("رابط منشور اجتماعي مباشر");}
  if (directMarketplacePost) {score+=5; reasons.push("طلب منشور مباشر على سوق تجاري عام");}
  if (/(طبية|رعاية|فواصل سرير|medical|pvc)/i.test(text)) reasons.push("توافق نوع القماش الطبي يحتاج مراجعة قبل اعتباره فرصة لأقمشة الستائر المعتادة");
  score=Math.min(100,score);
  const eligibleForDistribution = dateVerified && score>=65 && (directPost || directMarketplacePost || category==="b2b");
  const tier = !dateVerified ? "unverified" : score>=65?"strong":score>=60?"promising":score>=40?"review":"weak";
  return {score,reasons,tier,dateVerified,eligibleForDistribution};
}
