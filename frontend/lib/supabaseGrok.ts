// "The Fox" and "The Hedgehog": nightly 9 PM Grok X-intelligence digests stored in Supabase, read-only (BLOCK GROK-SUPABASE-FINAL).
//
// SECURITY / ISOLATION
//   * Only NEXT_PUBLIC_SUPABASE_URL and the publishable NEXT_PUBLIC_SUPABASE_ANON_KEY are used, with GET requests only. A key that looks
//     like a service-role or secret key is refused (never sent, never embedded). No key value is ever logged.
//   * This module imports nothing from the accounting side (FRED / Treasury / BEA / SEC models, gauges, valuation): social summaries can
//     never reach a gauge score or a balance sheet. tests/supabaseGrok.test.ts asserts that. Every card is badged UNOFFICIAL.
//   * Missing env, RLS, no rows, a missing table or a network failure all degrade to an "Awaiting 9 PM Supabase Digest" state; nothing throws.

export const BADGE = "GROK 9 PM X-INTEL · UNOFFICIAL (SUPABASE LIVE)";
export const ROW_LIMIT = 12;
export const CACHE_MS = 2 * 60 * 1000;
export const STALE_HOURS = 36;

// Literal property reads so Next.js and the esbuild snapshot build can inline them.
export const ENV = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
  table: process.env.NEXT_PUBLIC_GROK_DIGEST_TABLE ?? "",
};
export interface Env { url: string; key: string; table: string }

/** A publishable/anon key is fine in a browser; a service-role or secret key must never be. */
export function keyIsUnsafe(key: string): boolean {
  if (/^sb_secret_/i.test(key)) return true;
  const parts = key.split(".");
  if (parts.length === 3) {
    try {
      const json = JSON.parse(typeof atob === "function" ? atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")) : Buffer.from(parts[1], "base64").toString("utf8"));
      if (json && typeof json === "object" && (json as { role?: string }).role === "service_role") return true;
    } catch { /* not a JWT we can read: treated as a plain key */ }
  }
  return false;
}

// ---- types ------------------------------------------------------------------------------------------------------------------
export type Kind = "fox" | "hedgehog";
export interface Layers { l1: string | null; l2: string | null; l3: string | null; l4: string | null }
export const LAYER_LABELS: Record<Kind, [string, string, string, string]> = {
  fox: ["Raw X Data / Observation", "First-Order Mechanism", "Second-Order Ripple Effect", "Confirm / Invalidate"],
  hedgehog: ["Hard Metric / Chart on X", "Double-Entry Balance-Sheet Impact", "Structural Stress / Threshold Context", "Leading Indicator Horizon"],
};
export interface Signal {
  id: string;
  kind: Kind;
  domain: string;
  headline: string;
  handles: string[];
  layers: Layers;
  freeform: string | null; // markdown / bullets when the item did not follow the 4-layer format
  tags: string[];
  receivedAt: string | null;
  automation: string | null;
}
export interface LegacyItem { id: string; title: string; body: string; receivedAt: string | null; tags: string[] }
export type Status = "ok" | "stale" | "awaiting" | "unconfigured" | "blocked" | "error";
export interface Digest {
  status: Status;
  reason: string;
  table: string | null;
  fetchedAt: number | null;
  receivedAt: string | null;
  ageHours: number | null;
  rows: number;
  fox_signals: Signal[];
  hedgehog_signals: Signal[];
  legacy: LegacyItem[];
}
export const emptyDigest = (status: Status, reason: string, table: string | null = null): Digest => ({
  status, reason, table, fetchedAt: null, receivedAt: null, ageHours: null, rows: 0, fox_signals: [], hedgehog_signals: [], legacy: [],
});

// ---- tags: domains and assets ------------------------------------------------------------------------------------------------
export const TAGS = ["FED", "TREASURY", "CREDIT", "SUPPLY CHAIN", "GEOPOLITICS", "AI/CAPEX", "BTC", "ETH", "SOL", "XRP", "STABLECOINS", "MSFT", "XOM", "ASML", "TSM",
  "CRYPTO", "EQUITY", "ENERGY", "MACRO"] as const;
export type Tag = (typeof TAGS)[number];
const TAG_RE: Record<Tag, RegExp> = {
  FED: /\b(fed|fomc|powell|fed funds|federal reserve|rate cut|rate hike|qt|quantitative tightening)\b/i,
  TREASURY: /\b(treasur(?:y|ies)|tga|t-bills?|ust|10y|10-year|yield curve|auction|debt ceiling)\b/i,
  CREDIT: /\b(credit|spreads?|high[- ]yield|hy oas|defaults?|loans?|clo|private credit|junk)\b/i,
  "SUPPLY CHAIN": /\b(supply[- ]chain|shipping|freight|ports?|logistics|inventor(?:y|ies)|container)\b/i,
  GEOPOLITICS: /\b(geopolitic\w*|war|sanctions?|tariffs?|china|taiwan|russia|ukraine|middle east|opec)\b/i,
  "AI/CAPEX": /\b(ai|capex|data[- ]?cent(?:er|re)s?|gpus?|hyperscal\w*|nvidia)\b/i,
  BTC: /\b(btc|bitcoin)\b/i,
  ETH: /\b(eth|ethereum)\b/i,
  SOL: /\b(sol|solana)\b/i,
  XRP: /\b(xrp|ripple labs)\b/i,                     // not bare "ripple": every Fox card has a "Second-Order Ripple Effect" label
  STABLECOINS: /\b(stablecoins?|usdt|usdc|tether|circle)\b/i,
  MSFT: /\b(msft|microsoft)\b/i,
  XOM: /\b(xom|exxon\w*)\b/i,
  ASML: /\b(asml)\b/i,
  TSM: /\b(tsm|tsmc|taiwan semiconductor)\b/i,
  CRYPTO: /\b(crypto\w*|on-?chain|defi|blockchain)\b/i,
  EQUITY: /\b(equit(?:y|ies)|stocks?|earnings|s&p|nasdaq|shares)\b/i,
  ENERGY: /\b(energy|oil|crude|brent|wti|natural gas|lng|refin\w+)\b/i,
  MACRO: /\b(macro|regime|liquidity|inflation|gdp|recession)\b/i,
};
export function tagsOf(...texts: string[]): string[] {
  const blob = texts.join(" \n ");
  const out = new Set<string>();
  for (const t of TAGS) if (TAG_RE[t].test(blob)) out.add(t);
  if (["BTC", "ETH", "SOL", "XRP", "STABLECOINS"].some((t) => out.has(t))) out.add("CRYPTO");
  if (["MSFT", "XOM", "ASML", "TSM"].some((t) => out.has(t))) out.add("EQUITY");
  if (out.has("XOM")) out.add("ENERGY");
  return TAGS.filter((t) => out.has(t));
}

// ---- parsing ----------------------------------------------------------------------------------------------------------------
const HEAD = /^\s*(?:[-*•>]+\s*|#{1,6}\s*|\d+[.)]\s*)?(?:\*\*|__)?\[\s*(Fox|Hedgehog)\s*[·•|:–—-]\s*([^\]]+?)\s*\](?:\*\*|__)?\s*(.*)$/i;
const LABEL_RE = /^(?:the |what would )?(raw x data|observation|hard metric|chart on x|first[- ]order|double[- ]entry|balance[- ]sheet impact|second[- ]order|ripple|structural stress|threshold|confirm|invalidate|leading indicator|leading horizon|horizon)\b[^:：\n]{0,60}?\s*[:：]\s*(.*)$/i;
const layerOf = (label: string): keyof Layers => {
  const l = label.toLowerCase().replace(/^(the|what would) /, "");
  if (/^(raw x data|observation|hard metric|chart on x)/.test(l)) return "l1";
  if (/^(first[- ]order|double[- ]entry|balance[- ]sheet)/.test(l)) return "l2";
  if (/^(second[- ]order|ripple|structural stress|threshold)/.test(l)) return "l3";
  return "l4";
};
const plain = (s: string) => s.replace(/\*\*|__/g, "").replace(/\s+$/g, "");
const stripBullet = (s: string) => s.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, "");

export function extractHandles(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(/(?:^|[^\w@])@([A-Za-z0-9_]{1,15})\b/g)) seen.add("@" + m[1]);
  return [...seen];
}
/** "Headline text (via @a, @b)" -> headline without the citation, plus the handles it cites. */
export function splitHeadline(raw: string): { headline: string; handles: string[] } {
  const text = plain(raw).replace(/^[\s:—–-]+/, "").trim();
  const paren = /\(\s*via\s+([^)]*@\w[^)]*)\)\s*[.:]?\s*$/i.exec(text);   // "(via @a, @b and multiple primary posts)": drop the whole citation
  if (paren) return { headline: text.slice(0, paren.index).replace(/[\s(–—-]+$/, "").trim(), handles: extractHandles(paren[1]) };
  const via = /\(?\s*\bvia\s+((?:@\w+(?:\s*(?:,|&|\/|and)\s*)?)+)\)?\s*[.:]?\s*$/i.exec(text);
  if (via) return { headline: text.slice(0, via.index).replace(/[\s(–—-]+$/, "").trim(), handles: extractHandles(via[1]) };
  return { headline: text, handles: extractHandles(text) };
}

/** The row's own classifier column wins over any title / headline / tag guess. */
export function kindOfAutomation(v: unknown): Kind | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase();
  return t === "hedgehog" || /^the hedgehog\b/.test(t) ? "hedgehog" : t === "fox" || /^the fox\b/.test(t) ? "fox" : null;
}

interface Block { kind: Kind; domain: string; rest: string; lines: string[] }

/** Split a digest into [Fox · Domain] / [Hedgehog · Domain] blocks. Returns [] when the text has no such headlines (legacy / free-form). */
export function splitBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  let cur: Block | null = null;
  for (const line of text.replace(/\r/g, "").split("\n")) {
    if (/^\s*(?:-{3,}|={3,}|_{3,})\s*$/.test(line)) { cur = null; continue; }   // "---" / "====" rules end a block, so the closing sign-off never lands in the last card
    const m = HEAD.exec(line);
    if (m) {
      cur = { kind: m[1].toLowerCase() as Kind, domain: m[2].trim(), rest: m[3] ?? "", lines: [] };
      blocks.push(cur);
    } else if (cur) cur.lines.push(line);
  }
  return blocks;
}

export function parseBlock(b: Block, meta: { receivedAt: string | null; automation: string | null; idPrefix: string; index: number }): Signal {
  const { headline, handles: viaHandles } = splitHeadline(b.rest);
  const layers: Layers = { l1: null, l2: null, l3: null, l4: null };
  let current: keyof Layers | null = null;
  const pre: string[] = [];
  let sawLabel = false;
  for (const raw of b.lines) {
    const line = plain(stripBullet(raw)).trim();
    if (!line) continue;
    const m = LABEL_RE.exec(line);
    if (m) {
      sawLabel = true;
      current = layerOf(m[1]);
      layers[current] = [layers[current], m[2]].filter(Boolean).join("\n");
    } else if (current) layers[current] = [layers[current], line].filter(Boolean).join("\n");
    else pre.push(line);
  }
  const body = b.lines.join("\n");
  const handles = [...new Set([...viaHandles, ...extractHandles(headline + "\n" + body)])];
  if (!sawLabel && pre.length) { // free-form block under a Fox / Hedgehog headline: keep every word as clean markdown
    return { id: meta.idPrefix + ":" + meta.index, kind: b.kind, domain: b.domain, headline, handles, layers, freeform: body.trim() || null,
      tags: tagsOf(b.domain, headline, body), receivedAt: meta.receivedAt, automation: meta.automation };
  }
  if (pre.length && layers.l1 === null) layers.l1 = pre.join("\n");
  const content = Object.values(layers).filter((x): x is string => !!x).join("\n");   // layer TEXT only: the labels ("Ripple", "Double-Entry") are not content
  return { id: meta.idPrefix + ":" + meta.index, kind: b.kind, domain: b.domain, headline, handles, layers, freeform: null,
    tags: tagsOf(b.domain, headline, content), receivedAt: meta.receivedAt, automation: meta.automation };
}

export interface RowText { text: string; title: string | null; receivedAt: string | null; id: string; items?: unknown[]; automationType?: string | null }

export function parseRow(row: RowText): { signals: Signal[]; legacy: LegacyItem | null } {
  const forced = kindOfAutomation(row.automationType);   // automation_type first, then the headline brackets, then the title
  const blocks = splitBlocks(row.text);
  if (blocks.length) return { signals: blocks.map((b, i) => parseBlock(forced ? { ...b, kind: forced } : b, { receivedAt: row.receivedAt, automation: row.title, idPrefix: row.id, index: i })), legacy: null };
  // no bracketed headlines: a Fox / Hedgehog automation with free-form bullets, or a legacy digest
  const kind: Kind | null = forced ?? (/hedgehog/i.test(row.title ?? "") ? "hedgehog" : /\bfox\b/i.test(row.title ?? "") ? "fox" : null);
  const text = row.text.trim();
  if (!text) return { signals: [], legacy: null };
  if (kind) {
    const items: string[] = [];
    for (const line of text.replace(/\r/g, "").split("\n")) {
      if (/^\s*(?:[-*•]\s+|\d+[.)]\s+)/.test(line)) items.push(line);
      else if (items.length && line.trim()) items[items.length - 1] += "\n" + line;
    }
    const bullets = items.length ? items : [text];
    return {
      signals: bullets.map((b, i) => {
        const body = stripBullet(b.split("\n")[0]) + (b.includes("\n") ? "\n" + b.split("\n").slice(1).join("\n") : "");
        const first = plain(body.split("\n")[0]);
        const { headline, handles } = splitHeadline(first.length > 160 ? first.slice(0, 157) + "…" : first);
        return { id: row.id + ":" + i, kind, domain: "X-Intel", headline, handles: [...new Set([...handles, ...extractHandles(body)])], layers: { l1: null, l2: null, l3: null, l4: null },
          freeform: body, tags: tagsOf(body), receivedAt: row.receivedAt, automation: row.title };
      }),
      legacy: null,
    };
  }
  return { signals: [], legacy: { id: row.id, title: row.title ?? "Legacy digest", body: text, receivedAt: row.receivedAt, tags: tagsOf(row.title ?? "", text) } };
}

// ---- structured rows (jsonb items) ------------------------------------------------------------------------------------------
const pick = (o: Record<string, unknown>, keys: string[]): string | null => {
  for (const k of keys) { const v = o[k]; if (typeof v === "string" && v.trim()) return v.trim(); }
  return null;
};
/** One jsonb item -> a Signal, or null when it is not an object we recognise. */
export function objectToSignal(o: unknown, meta: { receivedAt: string | null; automation: string | null; idPrefix: string; index: number; kindHint?: Kind | null }): Signal | null {
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  const headline = pick(r, ["headline", "title", "signal", "name"]);
  if (!headline) return null;
  const kindRaw = (pick(r, ["kind", "type", "agent", "persona"]) ?? meta.automation ?? "").toLowerCase();
  const kind: Kind = meta.kindHint ?? (kindRaw.includes("hedgehog") ? "hedgehog" : "fox");
  const layers: Layers = {
    l1: pick(r, ["raw_x_data", "raw", "observation", "hard_metric", "metric", "chart"]),
    l2: pick(r, ["first_order", "first_order_mechanism", "mechanism", "double_entry", "balance_sheet_impact", "entry"]),
    l3: pick(r, ["second_order", "second_order_ripple", "ripple", "structural_stress", "stress", "threshold"]),
    l4: pick(r, ["confirm_invalidate", "confirm", "invalidate", "leading_indicator", "horizon", "leading_horizon"]),
  };
  const domain = pick(r, ["domain", "category", "topic"]) ?? "X-Intel";
  const h = splitHeadline(headline);
  const handleField = pick(r, ["handle", "handles", "via", "source"]);
  const body = Object.values(layers).filter(Boolean).join(" ");
  return { id: meta.idPrefix + ":" + meta.index, kind, domain, headline: h.headline, handles: [...new Set([...h.handles, ...extractHandles(handleField ?? ""), ...extractHandles(body)])],
    layers, freeform: Object.values(layers).some(Boolean) ? null : pick(r, ["body", "summary", "text"]), tags: tagsOf(domain, h.headline, body), receivedAt: meta.receivedAt, automation: meta.automation };
}

// ---- schema discovery ---------------------------------------------------------------------------------------------------------
export interface Schema { table: string; titleCol: string | null; bodyCol: string; tsCol: string; columns: string[]; candidates: string[] }
const TITLE_COLS = ["title", "subject", "automation", "automation_name", "name", "heading", "task"];
const BODY_COLS = ["body", "summary", "content", "items", "text", "message", "markdown", "digest", "output", "result"];
const TS_COLS = ["created_at", "received_at", "inserted_at", "published_at", "timestamp", "ts", "date", "updated_at"];
const TABLE_HINT = /(grok|digest|x[-_]?intel|fox|hedgehog|automation|briefing|summar)/i;
export const PROBE_TABLES = ["grok_digests", "grok_digest", "x_intel", "x_intel_digests", "automation_digests", "grok_automation_digests", "fox_hedgehog", "digests", "automation_outputs"];

const firstOf = (cols: string[], wanted: string[]) => wanted.find((w) => cols.includes(w)) ?? null;
function describe(table: string, cols: string[]): Schema | null {
  const bodyCol = firstOf(cols, BODY_COLS), tsCol = firstOf(cols, TS_COLS);
  if (!bodyCol || !tsCol) return null;
  return { table, titleCol: firstOf(cols, TITLE_COLS), bodyCol, tsCol, columns: cols, candidates: [] };
}
/** PostgREST publishes Swagger 2 ("definitions") or OpenAPI 3 ("components.schemas") at GET /rest/v1/. Pick the table that looks like the digest store. */
export function discoverFromOpenApi(doc: unknown, hint = ""): Schema | null {
  const o = (doc && typeof doc === "object" ? doc : {}) as { definitions?: Record<string, unknown>; components?: { schemas?: Record<string, unknown> } };
  const defs = o.definitions ?? o.components?.schemas ?? {};
  const found: { s: Schema; score: number }[] = [];
  for (const [name, def] of Object.entries(defs)) {
    const props = (def && typeof def === "object" ? (def as { properties?: Record<string, unknown> }).properties : null) ?? {};
    const s = describe(name, Object.keys(props));
    if (!s) continue;
    let score = 1;
    if (hint && name === hint) score += 100;
    if (TABLE_HINT.test(name)) score += 10;
    if (s.titleCol) score += 2;
    if (/^(body|summary|content)$/.test(s.bodyCol)) score += 1;
    found.push({ s, score });
  }
  found.sort((a, b) => b.score - a.score);
  const best = found[0];
  return best ? { ...best.s, candidates: found.map((f) => f.s.table) } : null;
}

// ---- IO -----------------------------------------------------------------------------------------------------------------------
export interface HttpResponse { ok: boolean; status: number; json(): Promise<unknown> }
export interface Deps {
  fetch: (url: string, init: { headers: Record<string, string> }) => Promise<HttpResponse>;
  store: { getItem(k: string): string | null; setItem(k: string, v: string): void } | null;
  now: () => number;
  env: Env;
}
export function browserDeps(): Deps {
  let store: Deps["store"] = null;
  try { store = window.sessionStorage; } catch { store = null; }
  return { fetch: (u, i) => fetch(u, { method: "GET", headers: i.headers }), store, now: () => Date.now(), env: ENV };
}
const headersFor = (key: string) => ({ apikey: key, Authorization: "Bearer " + key, Accept: "application/json" });
const rest = (url: string) => url.replace(/\/+$/, "") + "/rest/v1/";
const asRows = (j: unknown): Record<string, unknown>[] | null => (Array.isArray(j) ? (j.filter((x) => x && typeof x === "object") as Record<string, unknown>[]) : null);

type Resolved = { schema: Schema } | { status: Status; reason: string };

async function resolveSchema(d: Deps): Promise<Resolved> {
  const { url, key, table } = d.env;
  // 1. the OpenAPI document (table + columns)
  try {
    const r = await d.fetch(rest(url), { headers: headersFor(key) });
    if (r.ok) {
      const s = discoverFromOpenApi(await r.json(), table);
      if (s) return { schema: s };
      if (table) return { schema: { table, titleCol: "title", bodyCol: "body", tsCol: "created_at", columns: [], candidates: [table] } };
    } else if (r.status === 401 || r.status === 403) {
      // newer Supabase projects keep the schema document private from the anon role: fall through to probing
    }
  } catch { /* unreachable: probing below reports it */ }
  // 2. an explicit table name with the common column names, else probe likely names
  const probes = table ? [table] : PROBE_TABLES;
  let blocked = false, reachable = false;
  for (const t of probes) {
    try {
      const r = await d.fetch(rest(url) + encodeURIComponent(t) + "?select=*&limit=1", { headers: headersFor(key) });
      reachable = true;
      if (r.status === 401 || r.status === 403) { blocked = true; continue; }
      if (!r.ok) continue;
      const rows = asRows(await r.json());
      const cols = rows && rows[0] ? Object.keys(rows[0]) : [];
      const s = cols.length ? describe(t, cols) : { table: t, titleCol: "title", bodyCol: "body", tsCol: "created_at", columns: [], candidates: [t] };
      if (s) return { schema: s };
    } catch { /* try the next name */ }
  }
  if (blocked) return { status: "blocked", reason: "Supabase refused anonymous reads (row-level security or a missing grant)." };
  return reachable ? { status: "awaiting", reason: "No digest table was found (set NEXT_PUBLIC_GROK_DIGEST_TABLE)." } : { status: "error", reason: "Supabase could not be reached." };
}

const textOf = (v: unknown): { text: string; items?: unknown[] } => {
  if (typeof v === "string") {
    const t = v.trim();
    if ((t.startsWith("[") || t.startsWith("{")) && t.length > 1) { try { return textOf(JSON.parse(t)); } catch { /* plain text */ } }
    return { text: v };
  }
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === "string")) return { text: (v as string[]).join("\n") };
    return { text: "", items: v };
  }
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    for (const k of ["items", "signals", "entries"]) if (Array.isArray(o[k])) return textOf(o[k]);
    for (const k of BODY_COLS) if (typeof o[k] === "string") return { text: o[k] as string };
  }
  return { text: "" };
};

const iso = (v: unknown): string | null => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** Turn fetched rows into the Fox / Hedgehog / legacy buckets, newest row first, with staleness against `now`. */
export function buildDigest(rows: Record<string, unknown>[], schema: Schema, now: number, table: string | null = schema.table): Digest {
  const fox: Signal[] = [], hedge: Signal[] = [], legacy: LegacyItem[] = [];
  let newest: string | null = null;
  rows.forEach((r, i) => {
    const receivedAt = iso(r[schema.tsCol]);
    if (receivedAt && (!newest || receivedAt > newest)) newest = receivedAt;
    const title = schema.titleCol && typeof r[schema.titleCol] === "string" ? (r[schema.titleCol] as string) : null;
    const id = String(r["id"] ?? receivedAt ?? i);
    const automationType = typeof r["automation_type"] === "string" ? (r["automation_type"] as string) : null;
    const { text, items } = textOf(r[schema.bodyCol]);
    if (items) {
      items.forEach((it, j) => {
        const s = objectToSignal(it, { receivedAt, automation: title, idPrefix: id, index: j, kindHint: kindOfAutomation(automationType) });
        if (s) (s.kind === "fox" ? fox : hedge).push(s);
      });
      return;
    }
    const p = parseRow({ text, title, receivedAt, id, automationType });
    for (const s of p.signals) (s.kind === "fox" ? fox : hedge).push(s);
    if (p.legacy) legacy.push(p.legacy);
  });
  const age = newest ? (now - Date.parse(newest)) / 3_600_000 : null;
  const any = fox.length + hedge.length + legacy.length > 0;
  const status: Status = !rows.length || !any ? "awaiting" : age !== null && age > STALE_HOURS ? "stale" : "ok";
  const reason = status === "awaiting" ? "No digest rows yet." : status === "stale" ? "Last digest is " + Math.round(age as number) + " h old (over " + STALE_HOURS + " h)." : "";
  return { status, reason, table, fetchedAt: now, receivedAt: newest, ageHours: age, rows: rows.length, fox_signals: fox, hedgehog_signals: hedge, legacy };
}

const cacheKey = (e: Env) => "grokdigest:v2:" + e.url + ":" + e.table;
/** Latest 12 rows, cached in sessionStorage for 2 minutes (`force` bypasses it for the Refresh button). Never throws. */
export async function loadDigest(d: Deps = browserDeps(), force = false): Promise<Digest> {
  const { url, key } = d.env;
  if (!url || !key) return emptyDigest("unconfigured", "Supabase is not configured in this build (NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY).");
  if (keyIsUnsafe(key)) return emptyDigest("unconfigured", "The configured Supabase key is a secret key; only the publishable anon key is accepted in the browser.");
  if (!force) {
    try {
      const raw = d.store?.getItem(cacheKey(d.env));
      if (raw) { const c = JSON.parse(raw) as { t: number; v: Digest }; if (d.now() - c.t < CACHE_MS) return buildCached(c.v, d.now()); }
    } catch { /* cache is optional */ }
  }
  try {
    const res = await resolveSchema(d);
    if (!("schema" in res)) return emptyDigest(res.status, res.reason);
    const s = res.schema;
    const r = await d.fetch(rest(url) + encodeURIComponent(s.table) + "?select=*&order=" + encodeURIComponent(s.tsCol) + ".desc&limit=" + ROW_LIMIT, { headers: headersFor(key) });
    if (r.status === 401 || r.status === 403) return emptyDigest("blocked", "Supabase refused anonymous reads (row-level security or a missing grant).", s.table);
    if (r.status === 404) return emptyDigest("awaiting", "The digest table " + s.table + " does not exist yet.", s.table);
    if (!r.ok) return emptyDigest("error", "Supabase answered HTTP " + r.status + ".", s.table);
    const rows = asRows(await r.json());
    if (!rows) return emptyDigest("error", "Supabase returned an unexpected payload.", s.table);
    const dg = buildDigest(rows, s, d.now());
    try { d.store?.setItem(cacheKey(d.env), JSON.stringify({ t: d.now(), v: dg })); } catch { /* quota: fine */ }
    return dg;
  } catch (e) {
    return emptyDigest("error", e instanceof Error && e.name !== "TypeError" ? e.message : "Supabase could not be reached.");
  }
}
/** A cached digest is re-aged against the current clock so staleness never freezes. */
function buildCached(v: Digest, now: number): Digest {
  if (!v.receivedAt || !v.rows) return v;
  const age = (now - Date.parse(v.receivedAt)) / 3_600_000;
  const stale = age > STALE_HOURS && v.status !== "awaiting";
  return { ...v, ageHours: age, status: v.status === "awaiting" ? v.status : stale ? "stale" : "ok", reason: stale ? "Last digest is " + Math.round(age) + " h old (over " + STALE_HOURS + " h)." : "" };
}

// ---- filtering ----------------------------------------------------------------------------------------------------------------
export type KindFilter = "all" | Kind;
/** Domain pills on #/intel. A signal matches by tag or by its own domain / headline wording (the Hedgehog files everything under "Plumbing"). */
export const DOMAIN_FILTERS = [
  { id: "all", label: "All", tags: [] as string[], re: null as RegExp | null },
  { id: "macro", label: "Macro & Fed", tags: ["FED", "TREASURY", "MACRO", "GEOPOLITICS", "ENERGY"], re: /\b(macro|fed|nfp|payrolls?|labor|inflation|cpi|pce|treasury|yields?)\b/i },
  { id: "credit", label: "Credit & Liquidity", tags: ["CREDIT", "TREASURY"], re: /\b(credit|liquidity|plumbing|repo|rrp|sofr|reserves?|tga|funding|cds)\b/i },
  { id: "supply", label: "Supply Chain & AI", tags: ["SUPPLY CHAIN", "AI/CAPEX"], re: /\b(supply|freight|maritime|ai|compute|data[- ]?center|storage|semis?|memory|hdd)\b/i },
  { id: "crypto", label: "Crypto & On-Chain", tags: ["CRYPTO", "STABLECOINS", "BTC", "ETH", "SOL", "XRP"], re: /\b(crypto|on-?chain|stablecoins?|defi|btc|eth)\b/i },
  { id: "equities", label: "Equities", tags: ["EQUITY", "MSFT", "XOM", "ASML", "TSM"], re: /\b(equit(?:y|ies)|stocks?|earnings|s&p)\b/i },
] as const;
export type DomainId = (typeof DOMAIN_FILTERS)[number]["id"];
export function filterByDomain(signals: Signal[], id: DomainId): Signal[] {
  const f = DOMAIN_FILTERS.find((x) => x.id === id);
  if (!f || f.id === "all") return signals;
  const tags: readonly string[] = f.tags;
  return signals.filter((s) => s.tags.some((t) => tags.includes(t)) || (f.re !== null && f.re.test(s.domain + " " + s.headline)));
}
/** Signals from digests received in the last 24 h: the live count on the X Intel tab. */
export function freshCount(d: Digest, now: number, hours = 24): number {
  return allSignals(d).filter((s) => s.receivedAt !== null && now - Date.parse(s.receivedAt) < hours * 3_600_000).length;
}
export function filterSignals(signals: Signal[], kind: KindFilter, tags: readonly string[]): Signal[] {
  return signals.filter((s) => (kind === "all" || s.kind === kind) && (!tags.length || s.tags.some((t) => tags.includes(t))));
}
export const allSignals = (d: Digest): Signal[] => [...d.fox_signals, ...d.hedgehog_signals].sort((a, b) => (b.receivedAt ?? "").localeCompare(a.receivedAt ?? ""));
export function tagCounts(signals: Signal[]): [string, number][] {
  const m = new Map<string, number>();
  for (const s of signals) for (const t of s.tags) m.set(t, (m.get(t) ?? 0) + 1);
  return TAGS.filter((t) => m.has(t)).map((t) => [t, m.get(t)!]);
}
