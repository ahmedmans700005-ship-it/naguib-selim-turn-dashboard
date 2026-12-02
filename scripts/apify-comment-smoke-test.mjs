import { readFile, writeFile } from "node:fs/promises";

const token = process.env.APIFY_API_TOKEN;
if (!token) throw new Error("APIFY_API_TOKEN secret is missing; no Apify run was started.");

const report = JSON.parse(await readFile("opportunity-discovery.json", "utf8"));
const now = Date.now();
const threeDays = 3 * 24 * 60 * 60 * 1000;
const targetAreas = /(الدقهلية|دمياط|الغربية|المنصورة|طلخا|ميت غمر|أجا|دكرنس|شربين|بلقاس|دمياط الجديدة|رأس البر|فارسكور|الزرقا|طنطا|المحلة|زفتى|كفر الزيات)/i;
const directPost = item => {
  try {
    const u = new URL(item.sourceUrl);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    const social = ["facebook.com", "instagram.com", "tiktok.com"].some(d => host === d || host.endsWith("." + d));
    const postPath = /\/posts?\/|\/permalink\/|\/p\/|\/reel\/|\/videos?\/|\/@[^/]+\/video\//i.test(u.pathname);
    const ts = Date.parse(item.publishedAt || "");
    return social && postPath && Number.isFinite(ts) && ts <= now && now - ts <= threeDays && targetAreas.test(String(item.location || ""));
  } catch { return false; }
};
const candidate = (report.items || []).find(directPost);
const chosen = candidate || (report.items || []).find(item =>
  item.sourceUrl === "https://www.facebook.com/groups/688751681738964/posts/2220249068589210/" &&
  Number.isFinite(Date.parse(item.publishedAt)) && now - Date.parse(item.publishedAt) <= threeDays
);
if (!chosen) {
  const result = { status: "skipped", reason: "No direct public post with a verified date in the last 3 days was available; no Apify run or charge was made.", commentsRead: 0 };
  await writeFile("apify-comment-smoke-test.json", JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
  process.exit(0);
}

const auth = await fetch("https://api.apify.com/v2/users/me", {
  headers: { Authorization: "Bearer " + token, Accept: "application/json" }
});
if (!auth.ok) throw new Error("Apify token validation failed (HTTP " + auth.status + "); no Actor run was started.");

const maxItems = 8;
const input = {
  postUrls: [chosen.sourceUrl],
  maxCommentsPerPost: maxItems,
  includeReplies: false,
  maxDataAgeHours: 0,
  cacheOnly: false
};
const endpoint = new URL("https://api.apify.com/v2/acts/icoe-man~social-media-comments-scraper/run-sync-get-dataset-items");
endpoint.searchParams.set("maxItems", String(maxItems));
endpoint.searchParams.set("timeout", "180");
const response = await fetch(endpoint, {
  method: "POST",
  headers: {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
    Accept: "application/json"
  },
  body: JSON.stringify(input),
  signal: AbortSignal.timeout(190000)
});
if (!response.ok) throw new Error("Apify comment Actor failed (HTTP " + response.status + "); response body intentionally withheld.");
const rows = await response.json();
if (!Array.isArray(rows)) throw new Error("Apify returned an unexpected dataset format.");

const comments = rows.filter(row => row.type === "comment" || row.type === "reply");
const valid = comments.filter(row =>
  typeof row.text === "string" &&
  row.text.trim() &&
  row.author &&
  (row.author.profileUrl || row.author.username) &&
  row.postUrl
);
const result = {
  status: "completed",
  actor: "icoe-man/social-media-comments-scraper",
  sourcePost: chosen.sourceUrl,
  sourcePlatform: chosen.platform,
  sourceLocation: chosen.location,
  maxBillableCommentItems: maxItems,
  maxCommentLimitPerPost: maxItems,
  rowsReturned: rows.length,
  commentsRead: comments.length,
  commentsWithTextAuthorAndPost: valid.length,
  schemaCheck: {
    text: valid.some(row => typeof row.text === "string"),
    commenterProfile: valid.some(row => Boolean(row.author?.profileUrl || row.author?.username)),
    postUrl: valid.some(row => Boolean(row.postUrl)),
    commentTimestamp: valid.some(row => Boolean(row.createdAt)),
    directCommentUrl: valid.some(row => Boolean(row.url))
  },
  comments: valid.slice(0, maxItems).map(row => ({
    platform: row.platform,
    text: row.text,
    createdAt: row.createdAt || null,
    author: {
      name: row.author?.name || null,
      username: row.author?.username || null,
      profileUrl: row.author?.profileUrl || null
    },
    postUrl: row.postUrl,
    commentUrl: row.url || null,
    type: row.type
  }))
};
await writeFile("apify-comment-smoke-test.json", JSON.stringify(result, null, 2));
console.log(JSON.stringify({
  status: result.status,
  rowsReturned: result.rowsReturned,
  commentsRead: result.commentsRead,
  commentsWithTextAuthorAndPost: result.commentsWithTextAuthorAndPost,
  schemaCheck: result.schemaCheck,
  sourcePlatform: result.sourcePlatform,
  sourceLocation: result.sourceLocation
}));
