// Cloudflare Pages Function: thin, allow-listed, read-only pass-through to SEC EDGAR for the
// company radar (the browser parses the XBRL; this does no computation, so it fits the free tier).
//   GET /sec/tickers                 -> https://www.sec.gov/files/company_tickers.json
//   GET /sec/facts/CIK0000320193     -> https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json
// SEC asks automated clients to declare a contact: set SEC_USER_AGENT ("Name email") as a GitHub
// secret; the deploy workflow copies it into this project's encrypted environment variables.
const GENERIC_UA = "MacroWeatherRadar/1.0 (read-only research client; SEC_USER_AGENT not set)";
const TTL = { tickers: 86400, facts: 3600 };

function target(parts) {
  if (parts.length === 1 && parts[0] === "tickers") return ["tickers", "https://www.sec.gov/files/company_tickers.json"];
  if (parts.length === 2 && parts[0] === "facts" && /^CIK\d{10}$/.test(parts[1]))
    return ["facts", `https://data.sec.gov/api/xbrl/companyfacts/${parts[1]}.json`];
  return [null, null];
}

const json = (status, obj) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequestGet({ request, params, env, waitUntil }) {
  const parts = Array.isArray(params.path) ? params.path : [params.path].filter(Boolean);
  const [kind, url] = target(parts);
  if (!kind) return json(404, { detail: "Unknown SEC resource" });
  const cache = caches.default;
  const key = new Request(new URL(request.url).origin + "/sec/" + parts.join("/"));
  const hit = await cache.match(key);
  if (hit) return hit;
  const declared = !!(env.SEC_USER_AGENT && env.SEC_USER_AGENT.trim());
  let up;
  try {
    up = await fetch(url, { headers: { "User-Agent": declared ? env.SEC_USER_AGENT.trim() : GENERIC_UA, Accept: "application/json" } });
  } catch (e) {
    return json(502, { detail: "SEC EDGAR unreachable" });
  }
  const ctype = up.headers.get("content-type") || "";
  if (up.status === 404) return json(404, { detail: "SEC EDGAR has no XBRL company facts for this CIK" });
  if (!up.ok || !ctype.startsWith("application/json"))
    return json(502, { detail: `SEC EDGAR returned HTTP ${up.status}${declared ? "" : " (SEC_USER_AGENT not configured)"}` });
  const res = new Response(up.body, {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": `public, max-age=${Math.min(TTL[kind], 3600)}`,
      "x-sec-user-agent": declared ? "declared" : "generic",
    },
  });
  res.headers.set("x-sec-source", url);
  waitUntil(cache.put(key, new Response(res.clone().body, { headers: { ...Object.fromEntries(res.headers), "cache-control": `public, max-age=${TTL[kind]}` } })));
  return res;
}
