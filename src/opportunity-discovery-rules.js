const norm = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[أإآ]/g,"ا").replace(/[ىي]/g,"ي").replace(/[\u064B-\u065F\u0670ـ]/g,"").replace(/\s+/g," ").trim();
const relevant = /(ستائر|ستاير|ستاره|ستارة|تنجيد|انتريه|انتريهات|مفروشات|كرانيش|بلاند|curtain|drapery|upholstery|upholsterer|upholstered|window blind|interior design)/i;
const clothing = /(ملابس|فساتين|فستان|أزياء|ازياء|ملابس جاهزة|menswear|womenswear|clothing|apparel|dress fabric)/i;
const buyerIntent = /(عايز(?:ة)?|عاوز(?:ة)?|محتاج(?:ة)?|محتاج حد|بدور على|بدور عن|مطلوب(?:ة)?(?: لي)?|مين يعرف|حد يعرف|مين يعمل|اريد|أريد|ابحث عن|looking for|need(?:ing)?|anyone know|recommend(?:ation)?)/i;
const sellerIntent = /(مصنع|مصانع|تاجر|تجار|جملة|معرض|محل|شركة|مورد|وكيل|متخصص|نقدم|نوفر|خدمات|تصنيع|مبيعات|اتصل بنا|تواصل معنا|توريد بالجملة|توريد للمشروعات|توريد للشركات|manufacturer|wholesale|supplier|showroom|curtain shop|upholstery shop|we offer|our services)/i;

function isDirectPublicPost(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.replace(/^www\./,"").toLowerCase();
    const path = url.pathname.toLowerCase();
    if (host === "facebook.com" || host.endsWith(".facebook.com")) {
      return /\/posts\/|\/permalink\.php$|\/photo\.php$|\/videos\/|\/reel\/|\/groups\/[^/]+\/posts\//.test(path) ||
        (path === "/" && url.searchParams.has("story_fbid"));
    }
    if (host === "instagram.com" || host.endsWith(".instagram.com")) return /^\/(p|reel|tv)\//.test(path);
    if (host === "x.com" || host === "twitter.com") return /\/status\/\d+/.test(path);
    return false;
  } catch {
    return false;
  }
}

export function classifySearchResult({ title = "", details = "", sourceUrl = "" }) {
  const text = norm(title + " " + details);
  if (!relevant.test(text) || clothing.test(text)) return "review";
  const buyer = buyerIntent.test(text);
  const seller = sellerIntent.test(text);
  if (buyer && !seller && isDirectPublicPost(sourceUrl)) return "b2c_candidate";
  if (seller) return "b2b";
  return "review";
}

export function classifyOsmBusiness(type = "", name = "") {
  const tag = norm(type);
  const label = norm(name);
  if (clothing.test(label)) return "review";
  if (tag === "curtain" || tag === "upholstery" || tag === "upholsterer") return "b2b";
  if (tag === "interior_design" && /(ديكور|تصميم|interior|design)/i.test(label)) return "b2b";
  // Generic furniture/fabric/architect/textile records are not qualified leads.
  return "review";
}

export function isCurtainOrUpholsteryText(value = "") {
  const text = norm(value);
  return relevant.test(text) && !clothing.test(text);
}
