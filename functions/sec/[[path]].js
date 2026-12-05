// Cloudflare Pages Function: thin, allow-listed, read-only pass-through to SEC EDGAR for the
// company radar (the browser parses the XBRL; this does no computation, so it fits the free tier).
//   GET /sec/tickers                 -> https://www.sec.gov/files/company_tickers.json
//   GET /sec/facts/CIK0000320193     -> https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json
//   GET /sec/submissions/CIK0000320193 -> https://data.sec.gov/submissions/CIK0000320193.json          (Form 4 filing list)
//   GET /sec/form4/320193/000032019326000001/form4.xml -> https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/form4.xml
// SEC asks automated clients to declare a contact: set SEC_USER_AGENT ("Name email") as a GitHub
// secret; the deploy workflow copies it into this project's encrypted environment variables.
// SEC fair access: a descriptive User-Agent is always sent; set SEC_USER_AGENT ("Name email") to declare a real contact.
const GENERIC_UA = "CompanyMicroRadar/1.0 (research@local.app)";
const TTL = { tickers: 86400, facts: 3600, submissions: 3600, form4: 86400 };

function target(parts) {
  if (parts.length === 1 && parts[0] === "tickers") return ["tickers", "https://www.sec.gov/files/company_tickers.json"];
  if (parts.length === 2 && parts[0] === "facts" && /^CIK\d{10}$/.test(parts[1]))
    return ["facts", `https://data.sec.gov/api/xbrl/companyfacts/${parts[1]}.json`];
  if (parts.length === 2 && parts[0] === "submissions" && /^CIK\d{10}$/.test(parts[1]))
    return ["submissions", `https://data.sec.gov/submissions/${parts[1]}.json`];
  // an ownership-document XML only: numeric CIK, 18-digit accession folder, a plain *.xml file name
  if (parts.length === 4 && parts[0] === "form4" && /^\d{1,10}$/.test(parts[1]) && /^\d{18}$/.test(parts[2]) && /^[A-Za-z0-9._-]+\.xml$/.test(parts[3]))
    return ["form4", `https://www.sec.gov/Archives/edgar/data/${parts[1]}/${parts[2]}/${parts[3]}`];
  return [null, null];
}

const json = (status, obj) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const xml0 = (kind) => (kind === "form4" ? "application/xml, text/xml, */*" : "application/json");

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
    up = await fetch(url, { headers: { "User-Agent": declared ? env.SEC_USER_AGENT.trim() : GENERIC_UA, Accept: xml0(kind) } });
  } catch (e) {
    return json(502, { detail: "SEC EDGAR unreachable" });
  }
  const ctype = up.headers.get("content-type") || "";
  const xml = kind === "form4";
  if (up.status === 404) return json(404, { detail: xml ? "SEC EDGAR has no such filing document" : "SEC EDGAR has no XBRL company facts for this CIK" });
  if (!up.ok || !(xml ? /xml/.test(ctype) : ctype.startsWith("application/json")))
    return json(502, { detail: `SEC EDGAR returned HTTP ${up.status}${declared ? "" : " (SEC_USER_AGENT not configured)"}` });
  const res = new Response(up.body, {
    status: 200,
    headers: {
      "content-type": xml ? "application/xml" : "application/json",
      "cache-control": `public, max-age=${Math.min(TTL[kind], 3600)}`,
      "x-sec-user-agent": declared ? "declared" : "generic",
    },
  });
  res.headers.set("x-sec-source", url);
  waitUntil(cache.put(key, new Response(res.clone().body, { headers: { ...Object.fromEntries(res.headers), "cache-control": `public, max-age=${TTL[kind]}` } })));
  return res;
}
