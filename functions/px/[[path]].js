// Cloudflare Pages Function: allow-listed, read-only pass-through to Yahoo's monthly chart API for the 10Y $10K view's live ticker lookup.
//   GET /px/MSFT -> https://query1.finance.yahoo.com/v8/finance/chart/MSFT?range=11y&interval=1mo&events=div|split
// The browser parses it (frontend/lib/compounding.ts); this does no computation. UNOFFICIAL, delayed, personal-research use.
const UA = "Mozilla/5.0 (compatible; CompanyMicroRadar/1.0; research@local.app)";
const TICKER = /^[A-Za-z0-9][A-Za-z0-9.\-=^]{0,11}$/;
const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ params, waitUntil, request }) {
  const parts = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
  if (parts.length !== 1 || !TICKER.test(parts[0])) return json(404, { detail: "Unknown price resource" });
  const t = parts[0].toUpperCase();
  const cache = caches.default;
  const key = new Request(new URL(request.url).origin + "/px/" + t);
  const hit = await cache.match(key);
  if (hit) return hit;
  let up;
  try {
    up = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(t) + "?range=11y&interval=1mo&events=div%7Csplit", {
      headers: { "User-Agent": UA, Accept: "application/json" },
    });
  } catch (e) {
    return json(502, { detail: "Yahoo Finance unreachable" });
  }
  if (up.status === 404) return json(404, { detail: "Yahoo has no such symbol: " + t });
  if (!up.ok || !(up.headers.get("content-type") || "").includes("json")) return json(502, { detail: "Yahoo Finance returned HTTP " + up.status });
  const res = new Response(up.body, { status: 200, headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" } });
  waitUntil(cache.put(key, new Response(res.clone().body, { headers: { "content-type": "application/json", "cache-control": "public, max-age=21600" } })));
  return res;
}
