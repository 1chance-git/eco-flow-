// Build-time peer metrics for the Competitive Landscape strip: node peer_metrics.cjs <factsDir> <quotes.json> <fxSeries.json|-> <out.json>
// Reads the trimmed SEC company-facts files the Python build cached (one <TICKER>.json each), runs the SAME model as the Company page, writes data/peer_metrics.json.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { CompanyFactsPayload } from "../lib/company";
import { fxTableFrom } from "../lib/fx";
import { peerMetricsFor, type PeerMetrics } from "../lib/peerMetrics";

const [factsDir, quotesPath, fxPath, outPath] = process.argv.slice(2);
const quotes = (() => { try { return JSON.parse(readFileSync(quotesPath, "utf8")) as { closes?: Record<string, { date: string; price: number }>; market_caps?: Record<string, number> }; } catch { return {}; } })();
const fx = fxPath && fxPath !== "-" ? (() => { try { return fxTableFrom(JSON.parse(readFileSync(fxPath, "utf8"))); } catch { return null; } })() : null;
const metrics: Record<string, PeerMetrics> = {};
let ok = 0;
for (const f of readdirSync(factsDir).filter((x) => x.endsWith(".json")).sort()) {
  const t = f.replace(/\.json$/, "");
  try {
    const payload = JSON.parse(readFileSync(join(factsDir, f), "utf8")) as CompanyFactsPayload;
    metrics[t] = peerMetricsFor(payload, t, quotes.closes?.[t] ?? null, fx, quotes.market_caps?.[t] ?? null);
    if (metrics[t].status === "ok") ok++;
  } catch (e) {
    metrics[t] = { status: "awaiting", reason: `unreadable facts file (${e instanceof Error ? e.message : String(e)})`, revenue_ttm_usd: null, operating_margin_pct: null, fcf_ttm_usd: null, fcf_yield_ev_pct: null, oe_yield_ev_pct: null, roic_pct: null };
  }
}
writeFileSync(outPath, JSON.stringify({ generated_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), count: Object.keys(metrics).length, ok, metrics }));
console.log(`peer metrics: ${ok} of ${Object.keys(metrics).length} companies modelled`);
