import test from "node:test";
import assert from "node:assert/strict";
import { classifySearchResult, classifyOsmBusiness, isCurtainOrUpholsteryText } from "../src/opportunity-discovery-rules.js";

test("a curtain company service page is never mistaken for a consumer request", () => {
  assert.equal(classifySearchResult({
    title: "تفصيل ستائر مع Royal Art Group",
    details: "تعرف على تفصيل ستائر والأسعار في مصر. تواصل معنا الآن.",
    sourceUrl: "https://royalartgroup.com/ar/custom-curtains/"
  }), "b2b");
});

test("an explicit buyer request on a direct public social post is a B2C candidate", () => {
  assert.equal(classifySearchResult({
    title: "محتاج حد يفصل ستائر لشقتي",
    details: "مين يقدر يرشح حد كويس في المنصورة؟",
    sourceUrl: "https://www.facebook.com/groups/123/posts/456/"
  }), "b2c_candidate");
  assert.equal(classifySearchResult({
    title: "مطلوب ستائر تفصيل لشقة في المنصورة",
    details: "يا جماعة مين يرشح حد كويس؟",
    sourceUrl: "https://www.facebook.com/groups/123/posts/789/"
  }), "b2c_candidate");
});

test("a buyer phrase on a company website is not a consumer lead", () => {
  assert.equal(classifySearchResult({
    title: "لو انت محتاج ستاير لشقتك اتواصل معانا",
    details: "أرقي موديلات الستائر وأقل الأسعار",
    sourceUrl: "https://example.com/curtains"
  }), "review");
});

test("clothing and dress fabric is never accepted as a curtain or upholstery lead", () => {
  assert.equal(classifySearchResult({
    title: "مصنع أقمشة ملابس وفساتين",
    details: "جملة وتوريد",
    sourceUrl: "https://example.com/textiles"
  }), "review");
});

test("only explicit curtain/upholstery map categories become B2B candidates", () => {
  assert.equal(classifyOsmBusiness("curtain", "Curtain shop"), "b2b");
  assert.equal(classifyOsmBusiness("upholsterer", "ورشة تنجيد"), "b2b");
  assert.equal(classifyOsmBusiness("furniture", "معرض أثاث"), "review");
  assert.equal(classifyOsmBusiness("fabric", "Textile shop"), "review");
  assert.equal(classifyOsmBusiness("architect", "مكتب هندسي"), "review");
});

test("scope recognizes English curtain and upholstery terms but rejects apparel", () => {
  assert.equal(isCurtainOrUpholsteryText("Curtain fabric supplier"), true);
  assert.equal(isCurtainOrUpholsteryText("Upholstery workshop"), true);
  assert.equal(isCurtainOrUpholsteryText("Dress fabric and apparel"), false);
});


import { scoreOpportunity } from "../src/opportunity-discovery-rules.js";

test("score rewards explicit, specific, recent buyer requests", () => {
  const result=scoreOpportunity({
    title:"محتاج حد يفصل ستاير لشقتي في المنصورة",
    details:"ممكن أعرف السعر والمعاينة؟",
    sourceUrl:"https://www.facebook.com/groups/123/posts/456/",
    publishedAt:new Date(Date.now()-86400000).toISOString(),
    location:"المنصورة"
  });
  assert.equal(result.dateVerified,true);
  assert.equal(result.tier,"strong");
  assert.ok(result.score>=80);
});

test("unknown publication date is never treated as verified recent", () => {
  const result=scoreOpportunity({title:"محتاج ستائر",sourceUrl:"https://www.facebook.com/groups/123/posts/456/"});
  assert.equal(result.dateVerified,false);
  assert.ok(result.reasons.some(x=>x.includes("غير متحقق")));
});

test("posts older than seven days are not date verified", () => {
  const result=scoreOpportunity({title:"محتاج ستائر",publishedAt:new Date(Date.now()-8*86400000).toISOString()});
  assert.equal(result.dateVerified,false);
});
