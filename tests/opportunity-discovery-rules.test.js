import test from "node:test";
import assert from "node:assert/strict";
import { classifySearchResult, classifyOsmBusiness, isCurtainOrUpholsteryText, scoreOpportunity } from "../src/opportunity-discovery-rules.js";
import { validConsumerDate } from "../src/opportunities.js";

test("a curtain company service page is a B2B review candidate, not a consumer request", () => {
  assert.equal(classifySearchResult({title:"تفصيل ستائر مع Royal Art Group",details:"تعرف على تفصيل ستائر والأسعار في مصر. تواصل معنا الآن.",sourceUrl:"https://royalartgroup.com/ar/custom-curtains/"}),"b2b");
});

test("only explicit buyer intent on a direct public social post becomes a B2C candidate", () => {
  assert.equal(classifySearchResult({title:"محتاج حد يفصل ستائر لشقتي",details:"مين يقدر يرشح حد كويس في المنصورة؟",sourceUrl:"https://www.facebook.com/groups/123/posts/456/"}),"b2c_candidate");
  assert.equal(classifySearchResult({title:"مطلوب ستائر تفصيل لشقة في المنصورة",details:"يا جماعة مين يرشح حد كويس؟",sourceUrl:"https://www.facebook.com/groups/123/posts/789/"}),"b2c_candidate");
  assert.equal(classifySearchResult({title:"محتاج ستائر لشقتي",details:"مين يعرف؟",sourceUrl:"https://example.com/search?q=curtains"}),"review");
});

test("public marketplace buyer requests are B2B review candidates until date and material are verified", () => {
  assert.equal(classifySearchResult({title:"مطلوب: مين شغال في الستاير دي بتاعت الرعاية محتاج 1000",details:"منذ أسبوع",sourceUrl:"https://souqteb.com/souq/l/post-vj6vwn4mco"}),"b2b");
  assert.equal(classifySearchResult({title:"في حد بيعمل ستاير فواصل سرير ب اسعار كويسة؟",details:"منذ أسبوع",sourceUrl:"https://souqteb.com/souq/l/post-a22ybiem1n"}),"b2b");
  const result=scoreOpportunity({title:"محتاج 1000 ستائر رعاية مركزة",sourceUrl:"https://souqteb.com/souq/l/post-vj6vwn4mco",category:"b2b"});
  assert.equal(result.dateVerified,false);
  assert.equal(result.eligibleForDistribution,false);
  assert.ok(result.reasons.some(x=>x.includes("مراجعة قبل اعتباره")));
});

test("public social business pages and direct group posts qualify while bare group homepages stay review-only", () => {
  assert.equal(classifySearchResult({title:"The Fixer Design",details:"شركة تشطيبات وتصميم داخلي ومشروعات سكنية",sourceUrl:"https://www.linkedin.com/company/thefixerdesign/"}),"b2b");
  assert.equal(classifySearchResult({title:"AZOUZ For Building & Decoration",details:"شركة تشطيبات وديكور داخلي",sourceUrl:"https://www.facebook.com/AZOUZForBuildingDecoration/"}),"b2b");
  assert.equal(classifySearchResult({title:"جروب بيع أقمشة ستائر وتنجيد المنصورة",details:"توريد أقمشة ستائر بلاك أوت وتنجيد",sourceUrl:"https://www.facebook.com/groups/curtains.mansoura/"}),"review");
  assert.equal(classifySearchResult({title:"تجار مصر (اقمشه الستائر والمفروشات)",details:"تجار أقمشة ستائر ومفروشات",sourceUrl:"https://www.facebook.com/groups/1200775326756926"}),"review");
  assert.equal(classifySearchResult({title:"منجد انتريهات وصالونات في المنصورة",details:"تنجيد وتفصيل ستائر للتواصل 01012345678",sourceUrl:"https://www.facebook.com/groups/1200775326756926/posts/99887766/"}),"b2b");
  const groupMerchantPost=scoreOpportunity({title:"منجد انتريهات وصالونات في المنصورة",details:"ورشة تنجيد وتفصيل ستائر في المنصورة 01012345678",sourceUrl:"https://www.facebook.com/groups/1200775326756926/posts/99887766/",publishedAt:new Date(Date.now()-86400000).toISOString(),location:"المنصورة، الدقهلية، مصر",category:"b2b"});
  assert.equal(groupMerchantPost.eligibleForDistribution,true);
  const undatedGroupPost=scoreOpportunity({title:"عايزه اعرف قماش ستاير",details:"ورشة ستائر في القاهرة",sourceUrl:"https://www.facebook.com/groups/1200775326756926/posts/99887766/",location:"القاهرة، مصر",category:"b2b"});
  assert.equal(undatedGroupPost.eligibleForDistribution,false);
  assert.equal(classifySearchResult({title:"القماش جروب - Facebook",details:"بيع أقمشة ستائر وتنجيد في مصر",sourceUrl:"https://www.facebook.com/p/fabric-group-100075803390686"}),"b2b");
  const nationwidePage=scoreOpportunity({title:"القماش جروب - Facebook",details:"بيع أقمشة ستائر وتنجيد في مصر",sourceUrl:"https://www.facebook.com/p/fabric-group-100075803390686",location:"مصر",category:"b2b"});
  assert.equal(nationwidePage.eligibleForDistribution,true);
  assert.equal(classifySearchResult({title:"محتاج ستائر لشقتي",details:"مطلوب حد يفصل ستاير",sourceUrl:"https://www.facebook.com/groups/123/posts/456/"}),"b2c_candidate");
  assert.equal(classifySearchResult({title:"Hazem Shahin",details:"فى حد كويس تفصيل ستائر فى مصر الجديده او مدينة نصر",sourceUrl:"https://www.facebook.com/groups/123/posts/789/"}),"b2c_candidate");
  assert.equal(classifySearchResult({title:"صمتي لغتي: عايزه اعرف لو ف قماش ستاير قطيفه وبلاك اوت فين وبكام المتر",details:"متوفر في محل النور للتواصل 01012345678",sourceUrl:"https://www.facebook.com/groups/123/posts/999/"}),"b2c_candidate");
  assert.equal(classifySearchResult({title:"ExcitingEagle209: السلام عليكم عندي استفسار هو في قماش كابوتينية بالمتر ولا لازم المنجد يعملة",details:"قماش تنجيد مستورد",sourceUrl:"https://www.facebook.com/groups/550311240065457/permalink/1469735984789640/"}),"b2c_candidate");
  const capitoneScore=scoreOpportunity({title:"ExcitingEagle209: عندي استفسار هو في قماش كابوتينية بالمتر ولا لازم المنجد يعملة",details:"قماش تنجيد مستورد",sourceUrl:"https://www.facebook.com/groups/550311240065457/permalink/1469735984789640/",publishedAt:new Date(Date.now()-3600000).toISOString(),location:"مصر",category:"b2c_candidate"});
  assert.equal(capitoneScore.eligibleForDistribution,true);
  assert.equal(classifySearchResult({title:"منجدين المنصوره",details:"منجدين ومفروشات المنصورة",sourceUrl:"https://www.google.com/goto?url=CAES123&gsessionid=abc"}),"review");
  assert.equal(classifySearchResult({title:"اسعار القماش - محلات شطا",details:"تجار أقمشة ستائر وتنجيد في مصر",sourceUrl:"https://shatta.com/ar/blogs/prices"}),"review");
  assert.equal(classifySearchResult({title:"احسن محل ستائر في قطر",details:"محل ستائر في قطر",sourceUrl:"https://www.tiktok.com/discover/curtains-qatar"}),"review");
  assert.equal(classifySearchResult({title:"نجيب سليم دمياط اكبر معرض قماش",details:"معرض قماش ستائر وتنجيد في مصر",sourceUrl:"https://www.tiktok.com/@el_me3margy/video/123"}),"review");
  assert.equal(classifySearchResult({title:"ستائر والتنجيد الحديث",details:"تنجيد وستائر في القاهرة * 5y",sourceUrl:"https://www.facebook.com/100063864437758/posts/780375078689542"}),"review");
  assert.equal(classifySearchResult({title:"مكتب هندسي يعلن عن توظيف مهندس ديكور",details:"مطلوب مهندس تصميم داخلي وتشطيبات راتب مجزي ابعت السي في",sourceUrl:"https://www.facebook.com/office/posts/123456"}),"review");
  assert.equal(classifySearchResult({title:"مطلوب وكالة تسويق رقمي لإدارة حملات مكتب تشطيبات وديكور",details:"Marketing Agency Lead Generation Media Buying in Egypt",sourceUrl:"https://www.facebook.com/groups/mediabuyingegypt0/posts/1143818948640116"}),"review");
});
test("a buyer phrase on a company website is not a consumer lead", () => {
  assert.equal(classifySearchResult({title:"لو انت محتاج ستاير لشقتك اتواصل معانا",details:"أرقي موديلات الستائر وأقل الأسعار",sourceUrl:"https://example.com/curtains"}),"review");
});

test("clothing and dress fabric is never accepted as a curtain or upholstery lead", () => {
  assert.equal(classifySearchResult({title:"مصنع أقمشة ملابس وفساتين",details:"جملة وتوريد",sourceUrl:"https://example.com/textiles"}),"review");
});

test("curtain, upholstery, and relevant engineering map categories become B2B candidates", () => {
  assert.equal(classifyOsmBusiness("curtain","Curtain shop"),"b2b");
  assert.equal(classifyOsmBusiness("upholsterer","ورشة تنجيد"),"b2b");
  assert.equal(classifyOsmBusiness("furniture","معرض أثاث"),"review");
  assert.equal(classifyOsmBusiness("fabric","Textile shop"),"review");
  assert.equal(classifyOsmBusiness("architect","مكتب هندسي"),"b2b");
  assert.equal(classifyOsmBusiness("construction_company","شركة تشطيبات"),"b2b");
  assert.equal(classifyOsmBusiness("contractor","مقاولات عامة"),"b2b");
});

test("scope recognizes curtain and upholstery terms but rejects apparel", () => {
  assert.equal(isCurtainOrUpholsteryText("Curtain fabric supplier"),true);
  assert.equal(isCurtainOrUpholsteryText("Upholstery workshop"),true);
  assert.equal(isCurtainOrUpholsteryText("Dress fabric and apparel"),false);
});

test("a recent explicit buyer post can qualify only when its publication date is verified", () => {
  const result=scoreOpportunity({title:"محتاج حد يفصل ستاير لشقتي في المنصورة",details:"ممكن أعرف السعر والمعاينة؟",sourceUrl:"https://www.facebook.com/groups/123/posts/456/",publishedAt:new Date(Date.now()-86400000).toISOString(),location:"المنصورة",category:"b2c_candidate"});
  assert.equal(result.dateVerified,true);
  assert.equal(result.tier,"strong");
  assert.equal(result.eligibleForDistribution,true);
});


test("the mobile-friendly Facebook group permalink is still recognized as a direct public post", () => {
  const url = "https://m.facebook.com/groups/123/permalink/456/";
  assert.equal(classifySearchResult({title:"محتاج حد يفصل ستائر لشقتي",details:"مين يعرف حد كويس؟",sourceUrl:url}),"b2c_candidate");
  const result = scoreOpportunity({title:"محتاج حد يفصل ستائر لشقتي في المنصورة",details:"ممكن أعرف السعر؟",sourceUrl:url,publishedAt:new Date(Date.now()-86400000).toISOString(),location:"المنصورة",category:"b2c_candidate"});
  assert.equal(result.dateVerified,true);
  assert.equal(result.eligibleForDistribution,true);
});

test("direct public posts must be dated within three days, while static business listings are not post-dated", () => {
  const fourDaysOld = scoreOpportunity({title:"محتاج ستائر لشقتي",sourceUrl:"https://www.facebook.com/groups/123/posts/456/",publishedAt:new Date(Date.now()-4*86400000).toISOString(),category:"b2c_candidate"});
  assert.equal(fourDaysOld.dateVerified,false);
  assert.equal(fourDaysOld.eligibleForDistribution,false);
  const currentBusiness = scoreOpportunity({title:"محل ستائر في المنصورة",sourceUrl:"https://www.openstreetmap.org/node/123",location:"المنصورة، الدقهلية، مصر",category:"b2b"});
  assert.equal(currentBusiness.dateVerified,true);
  assert.equal(currentBusiness.eligibleForDistribution,true);
  assert.ok(currentBusiness.reasons.some(reason=>reason.includes("موقع مصري محدد")));
});

test("unknown or old publication dates are never eligible for distribution", () => {
  const unknown=scoreOpportunity({title:"محتاج ستائر لشقتي",sourceUrl:"https://www.facebook.com/groups/123/posts/456/"});
  assert.equal(unknown.dateVerified,false);
  assert.equal(unknown.eligibleForDistribution,false);
  assert.equal(unknown.tier,"unverified");
  const old=scoreOpportunity({title:"محتاج ستائر لشقتي",publishedAt:new Date(Date.now()-4*86400000).toISOString(),sourceUrl:"https://www.facebook.com/groups/123/posts/456/"});
  assert.equal(old.dateVerified,false);
  assert.equal(old.eligibleForDistribution,false);
});

test("unrelated property or furniture listings cannot gain opportunity score", () => {
  const result=scoreOpportunity({title:"شقق للبيع في المنصورة الجديدة",details:"كمبوندات وشقق سكنية للبيع",publishedAt:new Date().toISOString()});
  assert.equal(result.score,0);
  assert.equal(result.tier,"excluded");
});

test("mattresses and bedding are always outside the Naguib opportunity scope", () => {
  assert.equal(classifySearchResult({title:"محتاج منجد للمراتب القطن",details:"حد يعرف منجد؟",sourceUrl:"https://www.facebook.com/groups/123/posts/456/"}),"review");
  assert.equal(classifySearchResult({title:"مطلوب تنجيد مرتبة طبية",details:"عايز حد يعدل المقاس",sourceUrl:"https://www.facebook.com/groups/123/posts/789/"}),"review");
  assert.equal(isCurtainOrUpholsteryText("محتاج منجد للمراتب القطن"),false);
  const result=scoreOpportunity({title:"محتاج منجد للمراتب القطن",sourceUrl:"https://www.facebook.com/groups/123/posts/456/",publishedAt:new Date().toISOString(),category:"b2c_candidate"});
  assert.equal(result.eligibleForDistribution,false);
});

test("furniture-for-sale ads are not customer upholstery requests", () => {
  assert.equal(classifySearchResult({title:"انتريه للبيع بحالة ممتازة",details:"متنجد جديد",sourceUrl:"https://www.facebook.com/groups/123/posts/456/"}),"review");
  assert.equal(isCurtainOrUpholsteryText("انتريه للبيع متنجد جديد"),false);
});


test("consumer opportunity import accepts only verified dates within the last three days", () => {
  assert.equal(validConsumerDate(new Date(Date.now() - 2 * 86400000).toISOString()), true);
  assert.equal(validConsumerDate(new Date(Date.now() - 3 * 86400000 + 1000).toISOString()), true);
  assert.equal(validConsumerDate(new Date(Date.now() - 3 * 86400000 - 1000).toISOString()), false);
  assert.equal(validConsumerDate(new Date(Date.now() + 60 * 1000).toISOString()), false);
  assert.equal(validConsumerDate(""), false);
});
