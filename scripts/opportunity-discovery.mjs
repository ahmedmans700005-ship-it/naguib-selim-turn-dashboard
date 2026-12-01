import { writeFile } from "node:fs/promises";

const SEARCHES = [
  "طلب ستائر OR تفصيل ستائر OR عايز ستاير مصر",
  "مطلوب تنجيد انتريه OR تنجيد صالون مصر",
  "مصنع ستائر OR تاجر ستائر OR معرض ستائر مصر",
  "ورشة تنجيد OR منجد OR تنجيد اثاث مصر",
  "مكتب تصميم داخلي OR مهندس ديكور ستائر مصر",
  "site:facebook.com ستائر مطلوب مصر",
  "site:facebook.com تنجيد انتريه مطلوب",
  "site:instagram.com ستائر مصر",
  "site:x.com ستائر مطلوب مصر",
  "site:linkedin.com/company ستائر تنجيد مصر"
];
const OVERPASS = "https://overpass-api.de/api/interpreter";
const UA = "NaguibSelimOpportunityDiscovery/1.0 (public business discovery)";
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fetchText(url, options = {}, retries = 3) {
  let last;
  for (let i=0;i<retries;i++) {
    try {
      const response = await fetch(url,{...options,headers:{"user-agent":UA,...options.headers}});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (error) { last=error; await sleep(1000*(i+1)); }
  }
  throw last;
}
function decode(s="") {
  return s.replace(/&amp;/g,"&").replace(/&quot;/g,'"').replace(/&#x27;|&#39;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">");
}
function strip(s="") { return decode(s.replace(/<[^>]*>/g," ")).replace(/\s+/g," ").trim(); }
function canonical(raw) {
  try {
    const u=new URL(raw); u.hash="";
    for (const k of [...u.searchParams.keys()]) if (/utm_|fbclid|gclid|ref|mibextid/i.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch { return ""; }
}
function classify(text) {
  const s=text.toLowerCase();
  if (/عايز|عاوزه|محتاج|محتاجه|مطلوب لي|بدور على|حد يعرف|ترشيح.*ستاير|طلب.*ستائر|تفصيل.*ستائر/.test(s)) return "b2c_candidate";
  if (/مصنع|تاجر|جملة|معرض|ورشة|منجد|مفروشات|مكتب هندسي|تصميم داخلي|شركة ستائر/.test(s)) return "b2b";
  return "review";
}
function extractDuck(html, query) {
  const out=[];
  const anchors=[...html.matchAll(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\\s\\S]*?)<\\/a>/gi)];
  for (const match of anchors) {
    let href=decode(match[1]||"");
    try { const redirect=new URL(href,"https://duckduckgo.com"); href=redirect.searchParams.get("uddg")||href; } catch {}
    const url=canonical(href);
    const title=strip(match[2]||"");
    const window=html.slice(match.index||0,(match.index||0)+2600);
    const snippet=strip(window.match(/class="result__snippet"[^>]*>([\\s\\S]*?)<\\/div>/i)?.[1]||"");
    if(url&&title&&/^https?:\\/\\//i.test(url))out.push({platform:new URL(url).hostname,sourceUrl:url,title,details:snippet,category:classify(title+" "+snippet),location:"مصر - يحتاج تحديد",publishedAt:"",evidence:"نتيجة مفهرسة بمحرك بحث عام؛ التاريخ والطلب يحتاجان مراجعة الأدمن",confidence:"review",searchQuery:query});
  }
  return out;
}
async function searchWeb() {
  const all=[];
  for (const query of SEARCHES) {
    try {
      const html=await fetchText("https://html.duckduckgo.com/html/?q="+encodeURIComponent(query),{headers:{accept:"text/html"}});
      all.push(...extractDuck(html,query));
    } catch(error) { console.warn("Search failed:",query,error.message); }
    await sleep(1200);
  }
  return all;
}
async function searchMaps() {
  const q=`[out:json][timeout:90];
area["ISO3166-1"="EG"]->.egypt;
(
 nwr["shop"~"curtain|fabric|interior_decoration|furniture|upholstery"](area.egypt);
 nwr["craft"~"upholsterer|interior_decorator"](area.egypt);
 nwr["office"~"architect|interior_design"](area.egypt);
 nwr["industrial"~"textile|furniture"](area.egypt);
);
out center tags;`;
  const raw=await fetchText(OVERPASS,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:"data="+encodeURIComponent(q)});
  const data=JSON.parse(raw),out=[];
  for(const el of data.elements||[]){
    const tags=el.tags||{},name=tags.name||tags["name:ar"]||tags.brand;
    if(!name)continue;
    const address=[tags["addr:city"],tags["addr:suburb"],tags["addr:street"],tags["addr:state"]].filter(Boolean).join("، ");
    const lat=el.lat??el.center?.lat,lon=el.lon??el.center?.lon;
    const type=tags.shop||tags.craft||tags.office||tags.industrial||"business";
    const id=el.type+"/"+el.id;
    out.push({platform:"OpenStreetMap",sourceUrl:`https://www.openstreetmap.org/${id}`,title:name,details:`نشاط مسجل على خريطة عامة: ${type}`,category:"b2b",location:address||"مصر - الموقع يحتاج تدقيق",publishedAt:"",evidence:`OSM ${id}; coordinates ${lat},${lon}`,confidence:"review",latitude:lat,longitude:lon});
  }
  return out;
}
const [web,maps]=await Promise.all([searchWeb(),searchMaps().catch(e=>{console.warn("OSM failed:",e.message);return[];})]);
const unique=new Map();
for(const item of [...web,...maps]){
 const url=canonical(item.sourceUrl);
 if(url&&!unique.has(url))unique.set(url,{...item,sourceUrl:url});
}
const items=[...unique.values()];
const report={generatedAt:new Date().toISOString(),schedule:"every 3 hours",coverage:{publicSearchQueries:SEARCHES.length,searchResults:web.length,openStreetMapBusinesses:maps.length,uniqueCandidates:items.length},limitations:["This discovery run only sees publicly indexed search results and OpenStreetMap records.","Social platforms may block, rate-limit, or omit posts, comments, groups, and logged-in content.","Map listings are commercial leads, not proof that a consumer is requesting curtains.","Candidates are not inserted into the live dashboard; admin review and date verification are required."],items};
await writeFile("opportunity-discovery.json",JSON.stringify(report,null,2));
console.log(JSON.stringify(report.coverage));
