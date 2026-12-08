import { classifySearchResult } from "../src/opportunity-discovery-rules.js";

const LOCATIONS = [
  "Mansoura, Dakahlia, Egypt",
  "Damietta, Egypt",
  "Tanta, Gharbia, Egypt",
  "Zagazig, Sharqia, Egypt",
  "Kafr El Sheikh, Egypt",
  "Shibin El Kom, Menoufia, Egypt",
  "Cairo, Egypt",
  "Giza, Egypt",
  "Alexandria, Egypt",
  "Damanhur, Beheira, Egypt"
];

const clean = value => String(value ?? "").trim();
const first = (...values) => values.map(clean).find(Boolean) || "";

function businessUrl(place, title, address) {
  const direct = first(place.url, place.googleMapsUrl, place.mapsUrl, place.link);
  if (direct.startsWith("https://")) return direct;
  const placeId = first(place.placeId, place.place_id);
  if (placeId) {
    return "https://www.google.com/maps/search/?api=1&query=" +
      encodeURIComponent(title + " " + address) +
      "&query_place_id=" + encodeURIComponent(placeId);
  }
  return "https://www.google.com/maps/search/?api=1&query=" +
    encodeURIComponent(title + " " + address);
}

export async function searchCrustApiMaps() {
  const apiKey = process.env.CRUSTAPI_API_KEY;
  if (!apiKey) {
    return { enabled: false, results: [], failures: [], location: "" };
  }

  // One small Maps request per scheduled run. Locations rotate across Egypt,
  // with Dakahlia first and no Sinai locations in the rotation.
  const slot = Math.floor(Date.now() / (3 * 60 * 60 * 1000));
  const location = LOCATIONS[slot % LOCATIONS.length];
  const query = "curtain shop upholstery shop curtain fabric store upholsterer";
  const params = new URLSearchParams({
    type: "maps",
    q: query,
    location,
    limit: "3"
  });

  try {
    const response = await fetch("https://crustapi.com/v1/search?" + params, {
      headers: { "x-api-key": apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(25000)
    });
    const body = await response.text();
    if (!response.ok) {
      throw new Error("HTTP " + response.status + ": " + body.slice(0, 500));
    }

    const payload = JSON.parse(body);
    const places = Array.isArray(payload.places)
      ? payload.places
      : Array.isArray(payload.results) ? payload.results : [];

    const results = places.slice(0, 3).map(place => {
      const title = first(place.title, place.name, place.businessName, place.displayName?.text);
      const address = first(place.address, place.formattedAddress, place.fullAddress, place.vicinity);
      const categories = Array.isArray(place.types)
        ? place.types.join(", ")
        : first(place.category, place.type, place.primaryType, place.businessType);
      const categorySignals = [
        /curtain|drapery|window blind/i.test(categories) ? "محل ستائر" : "",
        /upholster/i.test(categories) ? "محل تنجيد" : "",
        /interior design|engineering office|architect/i.test(categories) ? "مكتب ديكور" : ""
      ].filter(Boolean).join("; ");
      const phone = first(place.phone, place.phoneNumber, place.formattedPhoneNumber);
      const website = first(place.website, place.websiteUri);
      const rating = place.rating == null ? "" : "التقييم: " + place.rating;
      const details = [
        categories,
        categorySignals,
        address,
        phone ? "هاتف منشور: " + phone : "",
        website ? "موقع: " + website : "",
        rating
      ].filter(Boolean).join("; ");
      const sourceUrl = businessUrl(place, title, address || location);
      return {
        platform: "CrustAPI Google Maps",
        searchProvider: "CrustAPI",
        sourceUrl,
        title,
        identity: first(place.placeId, place.place_id, title + "|" + address),
        details,
        category: classifySearchResult({ title, details, sourceUrl }),
        location: address || location,
        publishedAt: "",
        evidence: "نتيجة نشاط تجاري عامة من Google Maps عبر CrustAPI؛ لا تعني وحدها وجود طلب شراء",
        confidence: "review",
        rating: place.rating ?? null,
        phone: phone || "",
        website: website || "",
        searchQuery: query,
        searchLocation: location
      };
    }).filter(item => item.title && item.sourceUrl);

    return {
      enabled: true,
      results,
      failures: [],
      location,
      credits: payload.credits ?? null,
      creditsRemaining: payload.creditsRemaining ?? null
    };
  } catch (error) {
    return {
      enabled: true,
      results: [],
      failures: [{ provider: "CrustAPI Google Maps", query, location, error: error.message }],
      location
    };
  }
}
