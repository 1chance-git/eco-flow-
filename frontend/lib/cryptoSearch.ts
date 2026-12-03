// Client-side crypto asset & protocol X-Ray (BLOCK CRYPTO-02). Runs entirely in the browser against the public, keyless
// CoinGecko and DeFiLlama endpoints -- no backend. UNOFFICIAL market data, read-only, no forecasts.
// Everything here is pure or takes injected dependencies (fetch, storage, clock) so it is unit-tested without a network.

export const CG = "https://api.coingecko.com/api/v3";
export const LLAMA = "https://api.llama.fi";
export const TTL_MS = 5 * 60 * 1000;                 // sessionStorage cache lifetime
export const MAX_RETRY_WAIT_MS = 3000;               // a 429 Retry-After longer than this is not waited for in the browser
export const PAPRIKA = "https://api.coinpaprika.com/v1";
export const FETCH_TIMEOUT_MS = 7000;                // a hung cellular connection falls back instead of spinning
/** Starter watchlist: also the assets whose build-time snapshots ship with the site (see crypto_watchlist.py). */
export const STARTERS = [
  { id: "bitcoin", symbol: "BTC" }, { id: "ethereum", symbol: "ETH" }, { id: "solana", symbol: "SOL" },
  { id: "aave", symbol: "AAVE" }, { id: "uniswap", symbol: "UNI" }, { id: "chainlink", symbol: "LINK" },
  { id: "hyperliquid", symbol: "HYPE" }, { id: "sui", symbol: "SUI" }, { id: "avalanche-2", symbol: "AVAX" }, { id: "ripple", symbol: "XRP" },
] as const;
export const PAPRIKA_PREFIX = "paprika:";
/** Mirrors the Python exporter's snapshot_file(). Relative, so it resolves next to the page on any static host. */
export const snapshotPath = (id: string) => `data/crypto_xray_${id.replace(/[^A-Za-z0-9]+/g, "_")}.json`;

const finite = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
const pos = (x: unknown): number | null => { const v = finite(x); return v !== null && v > 0 ? v : null; };

// ---- HTTP + cache -------------------------------------------------------------------------------------------------
export interface HttpResponse { ok: boolean; status: number; headers: { get(n: string): string | null }; json(): Promise<unknown> }
export interface Deps {
  fetch: (url: string) => Promise<HttpResponse>;
  store: { getItem(k: string): string | null; setItem(k: string, v: string): void } | null;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}
export class ApiError extends Error {
  constructor(message: string, public status: number | null, public rateLimited: boolean, public retryAfterSec: number | null = null) { super(message); }
}
export interface Fetched<T> { data: T; fetchedAt: number; stale: boolean }

export function browserDeps(): Deps {
  let store: Deps["store"] = null;
  try { store = window.sessionStorage; } catch { store = null; }
  const timed = (u: string) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    return fetch(u, { headers: { accept: "application/json" }, signal: ctl.signal }).finally(() => clearTimeout(t));
  };
  return { fetch: timed, store, now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
}

const KEY = "cryptoxray:v1:";
function readCache<T>(deps: Deps, url: string): { t: number; d: T } | null {
  try { const raw = deps.store?.getItem(KEY + url); return raw ? (JSON.parse(raw) as { t: number; d: T }) : null; } catch { return null; }
}
function writeCache(deps: Deps, url: string, t: number, d: unknown) {
  try { deps.store?.setItem(KEY + url, JSON.stringify({ t, d })); } catch { /* quota / private mode: cache is an optimisation only */ }
}

/** GET JSON with a 5-minute sessionStorage cache. 429: honour a short Retry-After once, else fall back to the last cached copy
 *  (flagged stale) or throw a rate-limited ApiError. 5xx / network: one backoff retry, then the same fallback. 4xx other than 429: no retry. */
export async function cachedJson<T>(url: string, deps: Deps, reduce: (raw: unknown) => T): Promise<Fetched<T>> {
  const cached = readCache<T>(deps, url);
  if (cached && deps.now() - cached.t < TTL_MS) return { data: cached.d, fetchedAt: cached.t, stale: false };
  let err: ApiError | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await deps.fetch(url);
      if (r.ok) {
        const data = reduce(await r.json());
        const t = deps.now();
        writeCache(deps, url, t, data);
        return { data, fetchedAt: t, stale: false };
      }
      if (r.status === 429) {
        const ra = Number(r.headers.get("retry-after"));
        const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1500;
        err = new ApiError("rate limited (HTTP 429)", 429, true, Number.isFinite(ra) && ra > 0 ? ra : null);
        if (attempt === 0 && wait <= MAX_RETRY_WAIT_MS) { await deps.sleep(wait); continue; }
        break;
      }
      err = new ApiError(`HTTP ${r.status}`, r.status, false);
      if (r.status >= 500 && attempt === 0) { await deps.sleep(600); continue; }
      break;
    } catch (e) {
      err = new ApiError(e instanceof Error ? e.message : "network error", null, false);
      if (attempt === 0) { await deps.sleep(600); continue; }
    }
  }
  if (cached) return { data: cached.d, fetchedAt: cached.t, stale: true };
  throw err ?? new ApiError("request failed", null, false);
}

// ---- CoinGecko ---------------------------------------------------------------------------------------------------
export interface CoinHit { id: string; name: string; symbol: string; rank: number | null; thumb: string | null }
export interface Coin {
  id: string; symbol: string; name: string; rank: number | null; image: string | null;
  price: number | null; mcap: number | null; fdv: number | null; volume24h: number | null;
  circ: number | null; total: number | null; max: number | null;
  chg24h: number | null; chg7d: number | null; mcapChg24h: number | null;
}
export interface Chart { prices: [number, number][]; mcaps: [number, number][]; volumes: [number, number][] }

const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const rec = (x: unknown): Record<string, unknown> => (x && typeof x === "object" ? (x as Record<string, unknown>) : {});

export const searchCoins = (q: string, deps: Deps) =>
  cachedJson<CoinHit[]>(`${CG}/search?query=${encodeURIComponent(q.trim().toLowerCase())}`, deps, (raw) =>
    arr(rec(raw).coins).slice(0, 8).map((c) => {
      const o = rec(c);
      return { id: String(o.id), name: String(o.name ?? o.id), symbol: String(o.symbol ?? "").toUpperCase(), rank: finite(o.market_cap_rank), thumb: typeof o.thumb === "string" ? o.thumb : null };
    }).filter((c) => c.id && c.id !== "undefined"));

export const fetchCoin = (id: string, deps: Deps) =>
  cachedJson<Coin>(`${CG}/coins/${encodeURIComponent(id)}?localization=false&tickers=false&community_data=false&developer_data=false&sparkline=false`, deps, (raw) => {
    const o = rec(raw), m = rec(o.market_data), usd = (k: string) => finite(rec(m[k]).usd);
    return {
      id: String(o.id), symbol: String(o.symbol ?? "").toUpperCase(), name: String(o.name ?? o.id), rank: finite(o.market_cap_rank),
      image: typeof rec(o.image).small === "string" ? (rec(o.image).small as string) : null,
      price: usd("current_price"), mcap: usd("market_cap"), fdv: usd("fully_diluted_valuation"), volume24h: usd("total_volume"),
      circ: finite(m.circulating_supply), total: finite(m.total_supply), max: finite(m.max_supply),
      chg24h: finite(m.price_change_percentage_24h), chg7d: finite(m.price_change_percentage_7d), mcapChg24h: finite(m.market_cap_change_percentage_24h),
    };
  });

const pairs = (x: unknown): [number, number][] =>
  arr(x).map((p) => [finite(arr(p)[0]), finite(arr(p)[1])] as const).filter((p): p is readonly [number, number] => p[0] !== null && p[1] !== null).map((p) => [p[0], p[1]]);

export const fetchChart = (id: string, deps: Deps) =>
  cachedJson<Chart>(`${CG}/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=30`, deps, (raw) => {
    const o = rec(raw);
    return { prices: pairs(o.prices), mcaps: pairs(o.market_caps), volumes: pairs(o.total_volumes) };
  });

// ---- DeFiLlama ---------------------------------------------------------------------------------------------------
export interface Protocol { name: string; slug: string; symbol: string; gecko: string | null; parent: string | null; tvl: number | null; category: string | null }
export const fetchProtocols = (deps: Deps) =>
  cachedJson<Protocol[]>(`${LLAMA}/protocols`, deps, (raw) =>
    arr(raw).map((p) => {
      const o = rec(p);
      return { name: String(o.name ?? ""), slug: String(o.slug ?? ""), symbol: String(o.symbol ?? "").toUpperCase(), gecko: typeof o.gecko_id === "string" ? o.gecko_id : null,
        parent: typeof o.parentProtocol === "string" ? o.parentProtocol : null, tvl: finite(o.tvl), category: typeof o.category === "string" ? o.category : null };
    }).filter((p) => p.slug));

export interface Fees { slug: string; total30d: number | null; total1y: number | null; total24h: number | null }
export const fetchFees = (slug: string, deps: Deps) =>
  cachedJson<Fees>(`${LLAMA}/summary/fees/${encodeURIComponent(slug)}?dataType=dailyFees`, deps, (raw) => {
    const o = rec(raw);
    return { slug, total30d: finite(o.total30d), total1y: finite(o.total1y), total24h: finite(o.total24h) };
  });

// ---- DeFiLlama chains (L1 TVL & chain fees) ----------------------------------------------------------------------
export interface Chain { name: string; gecko: string | null; symbol: string; tvl: number | null }
export const fetchChains = (deps: Deps) =>
  cachedJson<Chain[]>(`${LLAMA}/v2/chains`, deps, (raw) =>
    arr(raw).map((c) => { const o = rec(c); return { name: String(o.name ?? ""), gecko: typeof o.gecko_id === "string" ? o.gecko_id : null, symbol: String(o.tokenSymbol ?? "").toUpperCase(), tvl: finite(o.tvl) }; }).filter((c) => c.name));
/** The chain whose gas token is this coin (DeFiLlama's own gecko_id link); the largest by TVL when several share it (XRPL vs XRPL EVM). */
export const pickChain = (coinId: string, chains: Chain[]): Chain | null =>
  chains.filter((c) => c.gecko === coinId).sort((a, b) => (b.tvl ?? 0) - (a.tvl ?? 0))[0] ?? null;
export const fetchChainTvl = (name: string, deps: Deps) =>
  cachedJson<{ tvlUsd: number | null; date: string | null }>(`${LLAMA}/v2/historicalChainTvl/${encodeURIComponent(name)}`, deps, (raw) => {
    const pts = arr(raw).map((p) => ({ d: finite(rec(p).date), v: finite(rec(p).tvl) })).filter((p) => p.d !== null && p.v !== null);
    const last = pts[pts.length - 1];
    return last ? { tvlUsd: last.v, date: new Date((last.d as number) * 1000).toISOString().slice(0, 10) } : { tvlUsd: null, date: null };
  });
export const fetchChainFees = (name: string, deps: Deps) =>
  cachedJson<{ total30d: number | null }>(`${LLAMA}/overview/fees/${encodeURIComponent(name)}?dataType=dailyFees`, deps, (raw) => ({ total30d: finite(rec(raw).total30d) }));

// ---- CoinPaprika: secondary keyless market source (used only when CoinGecko is rate limited / unreachable) ---------
export interface PaprikaHit { id: string; name: string; symbol: string; rank: number | null }
export const searchPaprika = (q: string, deps: Deps) =>
  cachedJson<PaprikaHit[]>(`${PAPRIKA}/search/?q=${encodeURIComponent(q.trim().toLowerCase())}&c=currencies&limit=8`, deps, (raw) =>
    arr(rec(raw).currencies).map((c) => { const o = rec(c); return { id: String(o.id), name: String(o.name ?? o.id), symbol: String(o.symbol ?? "").toUpperCase(), rank: finite(o.rank) && (o.rank as number) > 0 ? (o.rank as number) : null, active: o.is_active !== false }; })
      .filter((c) => c.id && c.active).map((c) => ({ id: c.id, name: c.name, symbol: c.symbol, rank: c.rank })));
const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Pick the Paprika currency for a CoinGecko asset: same name, else same symbol, best rank first. */
export const pickPaprika = (hits: PaprikaHit[], hint: { name?: string; symbol?: string }): PaprikaHit | null => {
  const byRank = [...hits].sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  return (hint.name ? byRank.find((h) => norm(h.name) === norm(hint.name!)) : undefined)
    ?? (hint.symbol ? byRank.find((h) => h.symbol === hint.symbol!.toUpperCase()) : undefined) ?? null;
};
export const fetchPaprikaCoin = (pid: string, deps: Deps) =>
  cachedJson<Coin>(`${PAPRIKA}/tickers/${encodeURIComponent(pid)}`, deps, (raw) => {
    const o = rec(raw), q = rec(rec(o.quotes).USD);
    const price = finite(q.price), mcap = finite(q.market_cap);
    const max = pos(o.max_supply), total = pos(o.total_supply);   // Paprika reports 0 for "none"
    return {
      id: PAPRIKA_PREFIX + String(o.id), symbol: String(o.symbol ?? "").toUpperCase(), name: String(o.name ?? o.id), rank: finite(o.rank) && (o.rank as number) > 0 ? (o.rank as number) : null,
      image: `https://static.coinpaprika.com/coin/${encodeURIComponent(String(o.id))}/logo.png`,
      price, mcap, fdv: null, volume24h: finite(q.volume_24h),                // FDV is derived (price x supply) by dilution(), never invented
      circ: price && mcap ? mcap / price : null, total, max, chg24h: finite(q.percent_change_24h), chg7d: finite(q.percent_change_7d), mcapChg24h: finite(q.market_cap_change_24h),
    };
  });
export const fetchPaprikaChart = (pid: string, deps: Deps, today: Date = new Date(deps.now())) => {
  const start = new Date(today.getTime() - 35 * 86400000).toISOString().slice(0, 10);
  return cachedJson<Chart>(`${PAPRIKA}/tickers/${encodeURIComponent(pid)}/historical?start=${start}&interval=1d&limit=40`, deps, (raw) => {
    const rows = arr(raw).map((r) => { const o = rec(r); return { t: Date.parse(String(o.timestamp)), p: finite(o.price), m: finite(o.market_cap), v: finite(o.volume_24h) }; })
      .filter((r) => Number.isFinite(r.t) && r.p !== null && r.m !== null && r.v !== null);
    return { prices: rows.map((r) => [r.t, r.p as number]), mcaps: rows.map((r) => [r.t, r.m as number]), volumes: rows.map((r) => [r.t, r.v as number]) };
  });
};

// ---- build-time snapshot (CACHED SNAPSHOT) ------------------------------------------------------------------------
export interface Snapshot {
  id: string; generated_at: string; coin: Coin; chart: Chart;
  chain: { name: string; tvlUsd: number | null; tvlDate: string | null; fees30dUsd: number | null } | null;
  protocol: { names: string[]; matchedBy: ProtocolMatch["matchedBy"]; tvlUsd: number | null; fees30dUsd: number | null } | null;
}
/** Same-origin static file written by the build. Never throws: no snapshot (404, live Next dev server, offline) -> null. */
export async function loadSnapshot(id: string, deps: Deps): Promise<Snapshot | null> {
  try {
    const r = await deps.fetch(snapshotPath(id));
    if (!r.ok) return null;
    const o = rec(await r.json());
    if (o.schema !== 1 || !o.coin || typeof o.generated_at !== "string") return null;
    const ch = rec(o.chart), pr = (x: unknown) => pairs(x);
    return { id, generated_at: o.generated_at, coin: o.coin as Coin, chart: { prices: pr(ch.prices), mcaps: pr(ch.mcaps), volumes: pr(ch.volumes) },
      chain: o.chain ? (o.chain as Snapshot["chain"]) : null, protocol: o.protocol ? (o.protocol as Snapshot["protocol"]) : null };
  } catch { return null; }
}

// ---- hints: remember name/symbol of an asset the user picked, so a fallback source can be matched ----------------
export const rememberHint = (deps: Deps, id: string, hint: { name: string; symbol: string }) => { try { deps.store?.setItem(`cryptoxray:hint:${id}`, JSON.stringify(hint)); } catch { /* optional */ } };
export const readHint = (deps: Deps, id: string): { name?: string; symbol?: string } => { try { const r = deps.store?.getItem(`cryptoxray:hint:${id}`); return r ? JSON.parse(r) : {}; } catch { return {}; } };

// ---- slug matching: CoinGecko coin -> DeFiLlama protocol(s) -------------------------------------------------------
export interface ProtocolMatch {
  feeSlugs: string[];                  // slugs to query for fees (a parent protocol covers its children)
  names: string[];
  tvlUsd: number | null;               // sum over the matched protocol family
  matchedBy: "gecko_id" | "slug" | "symbol";
}
/** Categories that are not protocols: exchange wallets, chains and canonical bridges of an L1 (so BTC / ETH / SOL stay "base layer"). */
const NOT_PROTOCOL = new Set(["CEX", "Chain", "Canonical Bridge"]);
/** Match order: (1) DeFiLlama's own gecko_id == CoinGecko id, (2) a DeFiLlama parent protocol "parent#<id>" (its whole family), (3) slug == id,
 *  (4) a UNIQUE exact symbol whose protocol NAME equals the coin name and is not linked to a different CoinGecko coin (a bare symbol is
 *  never enough: "SOL" is not Solana Farm). Returns null for base-layer / non-protocol assets. */
export function matchProtocols(coin: { id: string; symbol: string; name?: string }, list: Protocol[]): ProtocolMatch | null {
  const real = list.filter((p) => !NOT_PROTOCOL.has(p.category ?? ""));
  let hit = real.filter((p) => p.gecko === coin.id);
  let matchedBy: ProtocolMatch["matchedBy"] = "gecko_id";
  if (!hit.length) { hit = real.filter((p) => p.parent === `parent#${coin.id}`); matchedBy = "slug"; }
  if (!hit.length) { hit = real.filter((p) => p.slug === coin.id); matchedBy = "slug"; }
  if (!hit.length) {
    const sym = coin.symbol.toUpperCase();
    const same = real.filter((p) => p.symbol === sym && sym.length >= 2);
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (same.length === 1 && coin.name && norm(same[0].name) === norm(coin.name) && (same[0].gecko === null || same[0].gecko === coin.id)) { hit = same; matchedBy = "symbol"; }
  }
  if (!hit.length) return null;
  const parents = new Set(hit.map((p) => p.parent).filter((x): x is string => !!x));
  const feeSlugs = new Set<string>();
  let tvl = 0, any = false;
  const counted = new Set<string>();
  const add = (p: Protocol) => { if (!counted.has(p.slug)) { counted.add(p.slug); if (p.tvl !== null) { tvl += p.tvl; any = true; } } };
  for (const p of hit) {
    if (p.parent) feeSlugs.add(p.parent.replace(/^parent#/, "")); else feeSlugs.add(p.slug);
    add(p);
  }
  for (const par of parents) real.filter((p) => p.parent === par).forEach(add);   // the whole family under a matched parent
  return { feeSlugs: [...feeSlugs].slice(0, 4), names: [...new Set(hit.map((p) => p.name))].slice(0, 4), tvlUsd: any ? tvl : null, matchedBy };
}

// ---- fundamentals math -------------------------------------------------------------------------------------------
export interface Dilution {
  basis: "max" | "total" | null;        // which supply figure FDV is measured against
  circulatingPct: number | null;        // circulating / (max or total) x 100
  mcapToFdv: number | null;             // market cap / FDV, 0..1
  fdv: number | null; fdvSource: "reported" | "derived" | null;
  overhangUsd: number | null;           // FDV - market cap: value of supply not yet circulating
  overhangPct: number | null;           // (1 - mcap/FDV) x 100
}
export function dilution(c: Pick<Coin, "price" | "mcap" | "fdv" | "circ" | "total" | "max">): Dilution {
  const maxS = pos(c.max), totS = pos(c.total), circ = pos(c.circ);
  const basis: Dilution["basis"] = maxS ? "max" : totS ? "total" : null;
  const supply = maxS ?? totS;
  const none: Dilution = { basis, circulatingPct: null, mcapToFdv: null, fdv: null, fdvSource: null, overhangUsd: null, overhangPct: null };
  if (!supply || !circ || circ > supply * 1.001) return none;       // inconsistent or missing supply data is not guessed at
  const reported = pos(c.fdv), price = pos(c.price), mcap = pos(c.mcap);
  const fdv = reported ?? (price ? price * supply : null);
  const circulatingPct = Math.min(100, (circ / supply) * 100);
  if (!fdv || !mcap || mcap > fdv * 1.001) return { ...none, circulatingPct, fdv, fdvSource: fdv ? (reported ? "reported" : "derived") : null };
  const ratio = Math.min(1, mcap / fdv);
  return { basis, circulatingPct, mcapToFdv: ratio, fdv, fdvSource: reported ? "reported" : "derived", overhangUsd: Math.max(0, fdv - mcap), overhangPct: (1 - ratio) * 100 };
}

/** 24h volume / market cap (daily turnover). */
export const velocity = (volume: number | null, mcap: number | null): number | null => {
  const v = finite(volume), m = pos(mcap);
  return v === null || m === null || v < 0 ? null : v / m;
};
/** Trailing-30-day fees scaled to a year (x 365.2425/30, the same convention as the Crypto module). */
export const annualizeFees30d = (total30d: number | null): number | null => (finite(total30d) === null ? null : total30d! * 365.2425 / 30);
export const feeYieldPct = (annualFees: number | null, tvl: number | null): number | null => {
  const f = finite(annualFees), t = pos(tvl);
  return f === null || t === null ? null : (f / t) * 100;
};

export interface Daily { date: string; price: number; marketCap: number; volume: number; velocity: number | null }
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Hourly CoinGecko data -> one point per UTC day: the 00:00-UTC reading (the prior day's close). A day with no 00:00 reading is skipped. */
export function toDaily(chart: Chart): Daily[] {
  const mc = new Map(chart.mcaps.map(([t, v]) => [t, v])), vol = new Map(chart.volumes.map(([t, v]) => [t, v]));
  const out = new Map<string, Daily>();
  for (const [t, price] of chart.prices) {
    const d = new Date(t);
    if (d.getUTCHours() !== 0 || d.getUTCMinutes() > 29) continue;
    const key = dayOf(t);
    if (out.has(key)) continue;
    const m = mc.get(t), v = vol.get(t);
    if (m === undefined || v === undefined) continue;
    out.set(key, { date: key, price, marketCap: m, volume: v, velocity: velocity(v, m) });
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Wilder RSI over consecutive daily closes (restarts across a gap). One value per input; null until `period` changes exist. */
export function rsiWilder(points: { date: string; price: number }[], period = 14): (number | null)[] {
  const out: (number | null)[] = [];
  let prev: { t: number; v: number } | null = null;
  let gains: number[] = [], losses: number[] = [];
  let ag: number | null = null, al: number | null = null;
  for (const p of points) {
    const t = Date.parse(p.date + "T00:00:00Z");
    if (!prev || Math.round((t - prev.t) / 86400000) !== 1) { gains = []; losses = []; ag = null; al = null; prev = { t, v: p.price }; out.push(null); continue; }
    const ch = p.price - prev.v, g = Math.max(ch, 0), l = Math.max(-ch, 0);
    if (ag === null || al === null) {
      gains.push(g); losses.push(l);
      if (gains.length === period) { ag = gains.reduce((a, b) => a + b, 0) / period; al = losses.reduce((a, b) => a + b, 0) / period; }
    } else { ag = (ag * (period - 1) + g) / period; al = (al * (period - 1) + l) / period; }
    let val: number | null;
    if (ag === null || al === null) val = null;
    else if (al === 0) val = ag > 0 ? 100 : null;                // flat series: undefined, not 0 or 50
    else val = 100 - 100 / (1 + ag / al);
    out.push(val !== null && Number.isFinite(val) ? val : null);
    prev = { t, v: p.price };
  }
  return out;
}

// ---- X-Ray assembly ----------------------------------------------------------------------------------------------
export type Origin = "live" | "snapshot" | "paprika";
export type Part<T> = { state: "ok"; data: T; stale: boolean } | { state: "awaiting"; reason: string; rateLimited: boolean };
export interface ChainView { name: string; tvlUsd: number | null; tvlDate: string | null; fees30dUsd: number | null; annualFeesUsd: number | null; feeToMcapPct: number | null }
export interface ProtocolView {
  state: "chain" | "protocol" | "base_layer";
  chain: ChainView | null;                                       // L1: the chain whose gas token this coin is (preferred view)
  names: string[]; matchedBy: ProtocolMatch["matchedBy"] | null; tvlUsd: number | null;
  fees30dUsd: number | null; annualFeesUsd: number | null; feeYieldPct: number | null;
  feesState: "ok" | "awaiting"; feesReason: string | null;
}
export interface Xray {
  coin: Coin; coinStale: boolean; fetchedAt: number;
  dilution: Dilution; velocity: number | null;
  daily: Part<{ points: Daily[]; rsi: (number | null)[]; rsi14: number | null; rsiDate: string | null }>;
  protocol: Part<ProtocolView>;
  origins: { coin: Origin; daily: Origin; llama: Origin };
  snapshotAt: string | null;                                      // generated_at of the build-time snapshot, when one was used
}
const failReason = (e: unknown) => (e instanceof ApiError ? (e.rateLimited ? "rate limited (HTTP 429)" : e.message) : "unavailable");
const isRL = (e: unknown) => e instanceof ApiError && e.rateLimited;
/** CoinGecko is "unavailable" (worth a fallback) on 429, timeout, CORS/network failure or 5xx -- but not on a clean 404 (no such asset). */
export const isUnavailable = (e: unknown) => !(e instanceof ApiError) || e.status === null || e.status === 429 || e.status >= 500;

const NO_LLAMA: ProtocolView = { state: "base_layer", chain: null, names: [], matchedBy: null, tvlUsd: null, fees30dUsd: null, annualFeesUsd: null, feeYieldPct: null, feesState: "awaiting", feesReason: null };

export function chainView(c: { name: string; tvlUsd: number | null; tvlDate: string | null; fees30dUsd: number | null }, mcap: number | null): ChainView {
  const annual = annualizeFees30d(c.fees30dUsd), m = pos(mcap);
  return { ...c, annualFeesUsd: annual, feeToMcapPct: annual !== null && m !== null ? (annual / m) * 100 : null };
}
function protocolView(p: { names: string[]; matchedBy: ProtocolMatch["matchedBy"]; tvlUsd: number | null; fees30dUsd: number | null }, reason: string | null): ProtocolView {
  const annual = annualizeFees30d(p.fees30dUsd);
  return { ...NO_LLAMA, state: "protocol", names: p.names, matchedBy: p.matchedBy, tvlUsd: p.tvlUsd, fees30dUsd: p.fees30dUsd, annualFeesUsd: annual,
    feeYieldPct: feeYieldPct(annual, p.tvlUsd), feesState: p.fees30dUsd === null ? "awaiting" : "ok", feesReason: p.fees30dUsd === null ? (reason ?? "no fee data published for this protocol") : null };
}
/** A registry entry with neither TVL nor fees (e.g. "Ethereum Foundation") is not a protocol view. */
const meaningful = (p: { tvlUsd: number | null; fees30dUsd: number | null }) => (p.tvlUsd ?? 0) > 0 || (p.fees30dUsd ?? 0) > 0;
export function snapshotLlama(snap: Snapshot): ProtocolView {
  if (snap.chain) return { ...NO_LLAMA, state: "chain", chain: chainView(snap.chain, snap.coin.mcap) };
  if (snap.protocol && meaningful(snap.protocol)) return protocolView(snap.protocol, null);
  return NO_LLAMA;
}

function dailyPart(chart: Chart, stale: boolean): Xray["daily"] {
  const points = toDaily(chart);
  const rsi = rsiWilder(points);
  const last = [...rsi.keys()].reverse().find((i) => rsi[i] !== null);
  return { state: "ok", stale, data: { points, rsi, rsi14: last === undefined ? null : rsi[last], rsiDate: last === undefined ? null : points[last].date } };
}

/** DeFiLlama side for a live CoinGecko coin: the L1 chain first (small /v2/chains list); the 10 MB protocol list is only fetched for non-chain assets. */
async function liveLlama(coin: Coin, deps: Deps): Promise<Part<ProtocolView>> {
  const chains = await fetchChains(deps).then((r) => r, () => null);
  const chain = chains ? pickChain(coin.id, chains.data) : null;
  if (chain) {
    const [t, f] = await Promise.allSettled([fetchChainTvl(chain.name, deps), fetchChainFees(chain.name, deps)]);
    if (t.status === "rejected" && f.status === "rejected") return { state: "awaiting", reason: failReason(t.reason), rateLimited: isRL(t.reason) };
    const view = chainView({ name: chain.name, tvlUsd: t.status === "fulfilled" ? t.value.data.tvlUsd : chain.tvl, tvlDate: t.status === "fulfilled" ? t.value.data.date : null,
      fees30dUsd: f.status === "fulfilled" ? f.value.data.total30d : null }, coin.mcap);
    return { state: "ok", stale: (t.status === "fulfilled" && t.value.stale) || (f.status === "fulfilled" && f.value.stale), data: { ...NO_LLAMA, state: "chain", chain: view } };
  }
  const protoR = await fetchProtocols(deps).then((r) => r, (e) => e as unknown);
  if (!("data" in (protoR as object))) return { state: "awaiting", reason: failReason(protoR), rateLimited: isRL(protoR) };
  const pr = protoR as Fetched<Protocol[]>;
  const m = matchProtocols(coin, pr.data);
  if (!m) return { state: "ok", stale: pr.stale, data: NO_LLAMA };
  const fees = await Promise.allSettled(m.feeSlugs.map((sl) => fetchFees(sl, deps)));
  const ok = fees.flatMap((f) => (f.status === "fulfilled" && f.value.data.total30d !== null ? [f.value] : []));
  const f30 = ok.length ? ok.reduce((a, f) => a + (f.data.total30d as number), 0) : null;
  const firstErr = fees.find((f) => f.status === "rejected") as PromiseRejectedResult | undefined;
  const base = { names: m.names, matchedBy: m.matchedBy, tvlUsd: m.tvlUsd, fees30dUsd: f30 };
  if (!meaningful(base) && !firstErr) return { state: "ok", stale: pr.stale, data: NO_LLAMA };
  return { state: "ok", stale: pr.stale || ok.some((f) => f.stale), data: protocolView(base, firstErr ? failReason(firstErr.reason) : null) };
}

function assemble(coin: Coin, fetchedAt: number, coinStale: boolean, daily: Xray["daily"], protocol: Xray["protocol"], origins: Xray["origins"], snapshotAt: string | null): Xray {
  return { coin, coinStale, fetchedAt, dilution: dilution(coin), velocity: velocity(coin.volume24h, coin.mcap), daily, protocol, origins, snapshotAt };
}
function fromSnapshot(snap: Snapshot, deps: Deps): Xray {
  const hasChart = snap.chart.prices.length > 0;
  return assemble(snap.coin, Date.parse(snap.generated_at) || deps.now(), false,
    hasChart ? dailyPart(snap.chart, false) : { state: "awaiting", reason: "no chart in the build-time snapshot", rateLimited: false },
    { state: "ok", stale: false, data: snapshotLlama(snap) }, { coin: "snapshot", daily: "snapshot", llama: "snapshot" }, snap.generated_at);
}

/** Secondary keyless market source. Chain TVL is matched by gas-token symbol only for well-ranked coins (no CoinGecko id is available here). */
async function fromPaprika(pid: string, deps: Deps): Promise<Xray> {
  const [coinR, chartR] = await Promise.allSettled([fetchPaprikaCoin(pid, deps), fetchPaprikaChart(pid, deps)]);
  if (coinR.status === "rejected") throw coinR.reason;
  const coin = coinR.value.data;
  const daily: Xray["daily"] = chartR.status === "fulfilled" && chartR.value.data.prices.length ? dailyPart(chartR.value.data, chartR.value.stale)
    : { state: "awaiting", reason: chartR.status === "rejected" ? failReason(chartR.reason) : "no daily history", rateLimited: chartR.status === "rejected" && isRL(chartR.reason) };
  let protocol: Xray["protocol"] = { state: "awaiting", reason: "no CoinGecko id on the fallback source, so DeFiLlama cannot be matched", rateLimited: false };
  if (coin.rank !== null && coin.rank <= 200) {
    const chains = await fetchChains(deps).then((r) => r, () => null);
    const c = chains?.data.filter((x) => x.symbol === coin.symbol).sort((a, b) => (b.tvl ?? 0) - (a.tvl ?? 0))[0];
    if (c) protocol = await liveLlama({ ...coin, id: c.gecko ?? coin.id }, deps);
  }
  return assemble(coin, coinR.value.fetchedAt, coinR.value.stale, daily, protocol, { coin: "paprika", daily: "paprika", llama: "live" }, null);
}

/** Resolve a CoinGecko asset on CoinPaprika (by remembered/derived name + symbol) and build the X-Ray from it. */
async function paprikaFallback(id: string, deps: Deps): Promise<Xray> {
  const hint = readHint(deps, id);
  const q = hint.name ?? id.replace(/-\d+$/, "").replace(/-/g, " ");
  const hits = await searchPaprika(q, deps);
  const pick = pickPaprika(hits.data, { name: hint.name ?? q, symbol: hint.symbol });
  if (!pick) throw new ApiError("asset not found on the fallback source", 404, false);
  return fromPaprika(pick.id, deps);
}

export async function buildXray(id: string, deps: Deps): Promise<Xray> {
  if (id.startsWith(PAPRIKA_PREFIX)) return fromPaprika(id.slice(PAPRIKA_PREFIX.length), deps);
  const [coinR, chartR] = await Promise.allSettled([fetchCoin(id, deps), fetchChart(id, deps)]);
  let snapP: Promise<Snapshot | null> | null = null;
  const snap = () => (snapP ??= loadSnapshot(id, deps));

  if (coinR.status === "rejected") {
    if (!isUnavailable(coinR.reason)) throw coinR.reason;           // a clean 404 means "no such asset": no fallback
    const s = await snap();                                         // 429 / timeout / CORS: the build-time snapshot, immediately
    if (s) return fromSnapshot(s, deps);
    try { return await paprikaFallback(id, deps); } catch { throw coinR.reason; }
  }
  const coin = coinR.value.data;
  rememberHint(deps, id, { name: coin.name, symbol: coin.symbol });

  let daily: Xray["daily"], dailyOrigin: Origin = "live", snapshotAt: string | null = null;
  if (chartR.status === "fulfilled") daily = dailyPart(chartR.value.data, chartR.value.stale);
  else {
    const s = isUnavailable(chartR.reason) ? await snap() : null;
    if (s && s.chart.prices.length) { daily = dailyPart(s.chart, false); dailyOrigin = "snapshot"; snapshotAt = s.generated_at; }
    else daily = { state: "awaiting", reason: failReason(chartR.reason), rateLimited: isRL(chartR.reason) };
  }

  let protocol = await liveLlama(coin, deps), llamaOrigin: Origin = "live";
  if (protocol.state === "awaiting") {
    const s = await snap();
    if (s) { protocol = { state: "ok", stale: false, data: snapshotLlama(s) }; llamaOrigin = "snapshot"; snapshotAt = snapshotAt ?? s.generated_at; }
  }
  return assemble(coin, coinR.value.fetchedAt, coinR.value.stale, daily, protocol, { coin: "live", daily: dailyOrigin, llama: llamaOrigin }, snapshotAt);
}

/** Autocomplete: CoinGecko first; on 429 / network failure the same query goes to CoinPaprika (ids are prefixed so they route to it). */
export async function searchAssets(q: string, deps: Deps): Promise<{ hits: CoinHit[]; source: "coingecko" | "coinpaprika" }> {
  try {
    return { hits: (await searchCoins(q, deps)).data, source: "coingecko" };
  } catch (e) {
    if (!isUnavailable(e)) throw e;
    const r = await searchPaprika(q, deps);
    return { hits: r.data.map((h) => ({ id: PAPRIKA_PREFIX + h.id, name: h.name, symbol: h.symbol, rank: h.rank, thumb: `https://static.coinpaprika.com/coin/${encodeURIComponent(h.id)}/logo.png` })), source: "coinpaprika" };
  }
}

// ---- CSV ---------------------------------------------------------------------------------------------------------
export const CSV_HEADER = "date_utc,price_usd,market_cap_usd,volume_24h_usd,velocity_volume_to_mcap,rsi14";
export function buildCsv(daily: { points: Daily[]; rsi: (number | null)[] }): string {
  const n = (x: number | null | undefined, d: number) => (typeof x === "number" && Number.isFinite(x) ? x.toFixed(d) : "");
  const rows = daily.points.map((p, i) => [p.date, n(p.price, 8), n(p.marketCap, 0), n(p.volume, 0), n(p.velocity, 6), n(daily.rsi[i], 2)].join(","));
  return [CSV_HEADER, ...rows].join("\n") + "\n";
}
