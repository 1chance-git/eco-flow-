// BLOCK CRYPTO-02: slug matching, dilution math, RSI, daily alignment, 429 handling, cache TTL -- all offline (injected fetch/clock/storage).
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ApiError, TTL_MS, buildCsv, buildXray, cachedJson, dilution, feeYieldPct, annualizeFees30d, matchProtocols, rsiWilder, toDaily, velocity,
  type Deps, type HttpResponse, type Protocol,
} from "../lib/cryptoSearch";

const P = (o: Partial<Protocol> & { slug: string }): Protocol => ({ name: o.slug, symbol: "-", gecko: null, parent: null, tvl: 0, category: "Dexs", ...o });
const LIST: Protocol[] = [
  P({ slug: "bitcoin", name: "Bitcoin", category: "Canonical Bridge", gecko: "bitcoin", symbol: "BTC" }),
  P({ slug: "ethereum", name: "Ethereum", category: "Chain", gecko: "ethereum" }),
  P({ slug: "binance-cex", name: "Binance CEX", category: "CEX", symbol: "BNB", tvl: 1e11 }),
  P({ slug: "aave-v3", name: "Aave V3", symbol: "AAVE", parent: "parent#aave", tvl: 14e9, category: "Lending" }),
  P({ slug: "aave-v2", name: "Aave V2", symbol: "AAVE", parent: "parent#aave", gecko: "aave", tvl: 7e7, category: "Lending" }),
  P({ slug: "uniswap-v3", name: "Uniswap V3", symbol: "UNI", parent: "parent#uniswap", tvl: 1e9 }),
  P({ slug: "uniswap-v2", name: "Uniswap V2", symbol: "UNI", parent: "parent#uniswap", tvl: 6e8 }),
  P({ slug: "lido", name: "Lido", symbol: "LDO", gecko: "lido-dao", tvl: 2e10, category: "Liquid Staking" }),
  P({ slug: "solo-protocol", name: "Solo", symbol: "SOLO", tvl: 5 }),
  P({ slug: "other-a", symbol: "DUP" }), P({ slug: "other-b", symbol: "DUP" }),
  P({ slug: "uniq", name: "Uniq", symbol: "UNQ", tvl: 10 }),
  P({ slug: "solana-farm", name: "Solana Farm", symbol: "SOL", tvl: 166 }),
];

test("matching: gecko_id wins and pulls in the whole parent family (TVL summed, fees queried on the parent slug)", () => {
  const m = matchProtocols({ id: "aave", symbol: "AAVE" }, LIST)!;
  assert.equal(m.matchedBy, "gecko_id");
  assert.deepEqual(m.feeSlugs, ["aave"]);
  assert.equal(m.tvlUsd, 14e9 + 7e7);
});
test("matching: parent#<coingecko id> family when no child carries gecko_id", () => {
  const m = matchProtocols({ id: "uniswap", symbol: "UNI" }, LIST)!;
  assert.deepEqual(m.feeSlugs, ["uniswap"]);
  assert.equal(m.tvlUsd, 1.6e9);
});
test("matching: L1 chains, canonical bridges and CEX wallets are base layer, never protocols", () => {
  for (const [id, symbol] of [["bitcoin", "BTC"], ["ethereum", "ETH"], ["binancecoin", "BNB"]]) assert.equal(matchProtocols({ id, symbol }, LIST), null, id);
});
test("matching: symbol fallback needs a unique symbol AND the same name; a bare symbol (SOL -> Solana Farm) never matches", () => {
  assert.equal(matchProtocols({ id: "x", symbol: "UNQ", name: "Uniq" }, LIST)!.matchedBy, "symbol");
  assert.equal(matchProtocols({ id: "x", symbol: "UNQ", name: "Something Else" }, LIST), null);
  assert.equal(matchProtocols({ id: "solana", symbol: "SOL", name: "Solana" }, LIST), null);
  assert.equal(matchProtocols({ id: "x", symbol: "DUP" }, LIST), null);
  assert.equal(matchProtocols({ id: "x", symbol: "Q" }, LIST), null);
  assert.equal(matchProtocols({ id: "lido-dao", symbol: "LDO" }, LIST)!.matchedBy, "gecko_id");
});

test("dilution: BTC-like (max supply) and derived FDV", () => {
  const d = dilution({ price: 100, mcap: 1000 * 100 * 0.95, fdv: null, circ: 19.95e6, total: 21e6, max: 21e6 });
  assert.equal(d.basis, "max");
  assert.ok(Math.abs(d.circulatingPct! - 95) < 1e-9);
  assert.equal(d.fdvSource, "derived");
  assert.equal(d.fdv, 100 * 21e6);
});
test("dilution: reported FDV, overhang value and percent", () => {
  const d = dilution({ price: 2, mcap: 600, fdv: 1000, circ: 300, total: 500, max: null });
  assert.equal(d.basis, "total");
  assert.equal(d.mcapToFdv, 0.6);
  assert.equal(d.overhangUsd, 400);
  assert.equal(d.overhangPct, 40);
  assert.equal(d.circulatingPct, 60);
});
test("dilution: missing or inconsistent supply is Awaiting Data (null), never guessed", () => {
  const none = dilution({ price: 1, mcap: 10, fdv: null, circ: null, total: null, max: null });
  assert.equal(none.mcapToFdv, null); assert.equal(none.circulatingPct, null); assert.equal(none.basis, null);
  assert.equal(dilution({ price: 1, mcap: 10, fdv: 10, circ: 200, total: 100, max: null }).mcapToFdv, null);
  assert.equal(dilution({ price: 1, mcap: 0, fdv: 0, circ: 5, total: 10, max: null }).mcapToFdv, null);
});

test("velocity, annualized fees and fee yield", () => {
  assert.equal(velocity(50, 1000), 0.05);
  assert.equal(velocity(50, 0), null); assert.equal(velocity(null, 10), null); assert.equal(velocity(-1, 10), null);
  assert.ok(Math.abs(annualizeFees30d(30)! - 365.2425) < 1e-9);
  assert.equal(annualizeFees30d(null), null);
  assert.equal(feeYieldPct(50, 1000), 5);
  assert.equal(feeYieldPct(50, 0), null); assert.equal(feeYieldPct(null, 1000), null);
});

const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
test("RSI-14 reproduces the textbook Wilder example (70.53)", () => {
  const closes = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.6140, 46.2820, 46.2820];
  const r = rsiWilder(closes.map((price, i) => ({ date: day(i), price })));
  assert.equal(r.slice(0, 14).every((x) => x === null), true);
  assert.ok(Math.abs(r[14]! - 70.53) < 0.05, String(r[14]));
});
test("RSI: gaps restart the calculation, flat series is undefined, bounds 0..100", () => {
  const up = Array.from({ length: 20 }, (_, i) => ({ date: day(i), price: 100 + i }));
  assert.equal(rsiWilder(up)[19], 100);
  assert.equal(rsiWilder(Array.from({ length: 20 }, (_, i) => ({ date: day(i), price: 5 })))[19], null);
  const gap = [...up.slice(0, 10), ...up.slice(12)];
  assert.equal(rsiWilder(gap).at(-1), null);                       // 8 consecutive changes after the gap < 14
  for (const v of rsiWilder(up.map((p, i) => ({ ...p, price: 100 + Math.sin(i) * 5 })))) assert.ok(v === null || (v >= 0 && v <= 100));
});

test("toDaily keeps one 00:00-UTC reading per day, aligns on timestamp and skips partial days", () => {
  const t0 = Date.UTC(2026, 0, 1, 0, 0), H = 3600_000;
  const ts = [t0 + 5 * H, t0 + 24 * H + 2 * 60_000, t0 + 25 * H, t0 + 48 * H, t0 + 50 * H];   // Jan1 05:00 (no midnight), Jan2 00:02, Jan2 01:00, Jan3 00:00, Jan3 02:00
  const chart = { prices: ts.map((t, i) => [t, 10 + i] as [number, number]), mcaps: ts.map((t) => [t, 1000] as [number, number]), volumes: ts.map((t) => [t, 100] as [number, number]) };
  const d = toDaily(chart);
  assert.deepEqual(d.map((x) => x.date), ["2026-01-02", "2026-01-03"]);
  assert.equal(d[0].velocity, 0.1);
  assert.match(buildCsv({ points: d, rsi: [null, 55.5] }), /^date_utc,price_usd.*\n2026-01-02,11\.00000000,1000,100,0\.100000,\n2026-01-03,13\.00000000,1000,100,0\.100000,55\.50\n$/);
});

// ---- HTTP / cache / 429 ------------------------------------------------------------------------------------------
const res = (status: number, body: unknown = {}, headers: Record<string, string> = {}): HttpResponse => ({
  ok: status >= 200 && status < 300, status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, json: async () => body });
function mkDeps(handler: (url: string, n: number) => HttpResponse | Error, t = { now: 1_000_000 }) {
  const mem = new Map<string, string>(); const calls: string[] = []; const sleeps: number[] = [];
  const deps: Deps = {
    fetch: async (u) => { calls.push(u); const r = handler(u, calls.length); if (r instanceof Error) throw r; return r; },
    store: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
    now: () => t.now, sleep: async (ms) => void sleeps.push(ms),
  };
  return { deps, calls, sleeps, mem, t };
}
const id = (x: unknown) => x as { v: number };

test("cache: second call within 5 minutes is served from sessionStorage; after the TTL it refetches", async () => {
  const k = mkDeps(() => res(200, { v: 1 }));
  assert.equal((await cachedJson("u", k.deps, id)).data.v, 1);
  assert.equal((await cachedJson("u", k.deps, id)).data.v, 1);
  assert.equal(k.calls.length, 1);
  k.t.now += TTL_MS + 1;
  await cachedJson("u", k.deps, id);
  assert.equal(k.calls.length, 2);
});
test("429 with a short Retry-After waits once, then succeeds", async () => {
  const k = mkDeps((_, n) => (n === 1 ? res(429, {}, { "retry-after": "2" }) : res(200, { v: 7 })));
  const r = await cachedJson("u", k.deps, id);
  assert.equal(r.data.v, 7); assert.equal(r.stale, false); assert.deepEqual(k.sleeps, [2000]);
});
test("429 with no cache throws a rate-limited ApiError and does not hammer the API", async () => {
  const k = mkDeps(() => res(429, {}, { "retry-after": "60" }));
  await assert.rejects(cachedJson("u", k.deps, id), (e) => e instanceof ApiError && e.rateLimited && e.retryAfterSec === 60);
  assert.equal(k.calls.length, 1); assert.deepEqual(k.sleeps, []);
});
test("429 falls back to the expired cached copy, flagged stale", async () => {
  const k = mkDeps((_, n) => (n === 1 ? res(200, { v: 3 }) : res(429, {}, { "retry-after": "60" })));
  await cachedJson("u", k.deps, id);
  k.t.now += TTL_MS + 1;
  const r = await cachedJson("u", k.deps, id);
  assert.equal(r.data.v, 3); assert.equal(r.stale, true);
});
test("5xx and network errors retry once with backoff; 404 does not retry", async () => {
  const a = mkDeps((_, n) => (n === 1 ? res(503) : res(200, { v: 2 })));
  assert.equal((await cachedJson("u", a.deps, id)).data.v, 2); assert.equal(a.calls.length, 2);
  const b = mkDeps(() => new Error("offline"));
  await assert.rejects(cachedJson("u", b.deps, id)); assert.equal(b.calls.length, 2);
  const c = mkDeps(() => res(404));
  await assert.rejects(cachedJson("u", c.deps, id), (e) => e instanceof ApiError && e.status === 404); assert.equal(c.calls.length, 1);
});

// ---- end to end with canned payloads -----------------------------------------------------------------------------
function payloads(url: string): HttpResponse | Error {
  if (url.includes("/coins/aave/market_chart")) {
    const t0 = Date.UTC(2026, 0, 1); const mk = (f: (i: number) => number) => Array.from({ length: 24 * 20 }, (_, i) => [t0 + i * 3600_000, f(i)]);
    return res(200, { prices: mk((i) => 100 + Math.floor(i / 24) * (i % 3 ? 1 : -1)), market_caps: mk(() => 1e9), total_volumes: mk(() => 1e8) });
  }
  if (url.includes("/coins/aave")) return res(200, { id: "aave", symbol: "aave", name: "Aave", market_cap_rank: 51, image: { small: "x" },
    market_data: { current_price: { usd: 100 }, market_cap: { usd: 1e9 }, fully_diluted_valuation: { usd: 1.25e9 }, total_volume: { usd: 1e8 }, circulating_supply: 8e6, total_supply: 10e6, max_supply: 10e6, price_change_percentage_24h: -1, price_change_percentage_7d: 2, market_cap_change_percentage_24h: -1 } });
  if (url.endsWith("/protocols")) return res(200, LIST.map((p) => ({ name: p.name, slug: p.slug, symbol: p.symbol, gecko_id: p.gecko, parentProtocol: p.parent, tvl: p.tvl, category: p.category })));
  if (url.includes("/summary/fees/aave")) return res(200, { total30d: 3_000_000, total1y: 40_000_000, total24h: 100_000 });
  return res(404);
}
test("buildXray: dilution, velocity, protocol fees/TVL/yield and RSI come out consistent", async () => {
  const { deps } = mkDeps((u) => payloads(u));
  const x = await buildXray("aave", deps);
  assert.equal(x.dilution.mcapToFdv, 0.8); assert.equal(x.velocity, 0.1);
  assert.equal(x.protocol.state, "ok");
  if (x.protocol.state !== "ok") return;
  const p = x.protocol.data;
  assert.equal(p.state, "protocol"); assert.equal(p.feesState, "ok");
  assert.ok(Math.abs(p.annualFeesUsd! - 3_000_000 * 365.2425 / 30) < 1e-6);
  assert.ok(Math.abs(p.feeYieldPct! - (p.annualFeesUsd! / (14e9 + 7e7)) * 100) < 1e-9);
  assert.equal(x.daily.state, "ok");
  if (x.daily.state === "ok") { assert.ok(x.daily.data.rsi14 !== null && x.daily.data.rsi14 >= 0 && x.daily.data.rsi14 <= 100); assert.equal(x.daily.data.points.length, 20); }
});
test("buildXray: chart 429 degrades only that part; coin snapshot still renders", async () => {
  const { deps } = mkDeps((u) => (u.includes("market_chart") ? res(429, {}, { "retry-after": "60" }) : payloads(u)));
  const x = await buildXray("aave", deps);
  assert.equal(x.daily.state, "awaiting");
  if (x.daily.state === "awaiting") assert.equal(x.daily.rateLimited, true);
  assert.equal(x.protocol.state, "ok");
});
test("buildXray: a base-layer asset gets the non-protocol state, and fee 404 for a matched protocol is Awaiting Data", async () => {
  const base = mkDeps((u) => (u.includes("/coins/bitcoin") ? res(200, { id: "bitcoin", symbol: "btc", name: "Bitcoin", market_data: { market_cap: { usd: 1e12 }, total_volume: { usd: 3e10 }, circulating_supply: 20e6, max_supply: 21e6, current_price: { usd: 5e4 } } }) : payloads(u)));
  const b = await buildXray("bitcoin", base.deps);
  assert.ok(b.protocol.state === "ok" && b.protocol.data.state === "base_layer");
  const nofee = mkDeps((u) => (u.includes("/summary/fees/") ? res(404) : payloads(u)));
  const n = await buildXray("aave", nofee.deps);
  assert.ok(n.protocol.state === "ok" && n.protocol.data.state === "protocol" && n.protocol.data.feesState === "awaiting" && n.protocol.data.tvlUsd !== null);
});

// ---- BLOCK CRYPTO-03: L1 chain metrics, build-time snapshot fallback, CoinPaprika fallback -------------------------
import { chainView, isUnavailable, pickChain, pickPaprika, searchAssets, snapshotPath, STARTERS } from "../lib/cryptoSearch";

const t0 = Date.UTC(2026, 10, 1);
const hourly = (f: (i: number) => number, n = 24 * 20) => Array.from({ length: n }, (_, i) => [t0 + i * 3600_000, f(i)]);
const SOL_COIN = { id: "solana", symbol: "sol", name: "Solana", market_cap_rank: 7, market_data: { current_price: { usd: 66 }, market_cap: { usd: 40e9 }, fully_diluted_valuation: { usd: 42e9 }, total_volume: { usd: 8e9 }, circulating_supply: 600e6, total_supply: 640e6, price_change_percentage_24h: -2, price_change_percentage_7d: -5 } };
const SNAP = { schema: 1, id: "solana", generated_at: "2026-12-03T13:20:00Z", coin: { id: "solana", symbol: "SOL", name: "Solana", rank: 7, image: null, price: 66, mcap: 40e9, fdv: 42e9, volume24h: 8e9, circ: 600e6, total: 640e6, max: null, chg24h: -2, chg7d: -5, mcapChg24h: -2 },
  chart: { prices: hourly((i) => 100 + Math.floor(i / 24) + (i % 5 === 0 ? -1 : 1)), mcaps: hourly(() => 40e9), volumes: hourly(() => 8e9) },
  chain: { name: "Solana", tvlUsd: 4.4e9, tvlDate: "2026-12-03", fees30dUsd: 246_425_809.22 }, protocol: null };
const PAP_SEARCH = { currencies: [{ id: "aave-new", name: "Aave", symbol: "AAVE", rank: 51, is_active: true }, { id: "aave-dead", name: "Aave", symbol: "AAVE", rank: 0, is_active: false }, { id: "aavegotchi", name: "Aavegotchi", symbol: "GHST", rank: 400, is_active: true }] };
const PAP_TICKER = { id: "foo-foocoin", name: "FooCoin", symbol: "FOO", rank: 123, total_supply: 1_000_000, max_supply: 0, quotes: { USD: { price: 2, volume_24h: 500_000, market_cap: 1_200_000, percent_change_24h: 3, percent_change_7d: -1, market_cap_change_24h: 3 } } };
const PAP_HIST = Array.from({ length: 25 }, (_, i) => ({ timestamp: new Date(t0 + i * 86400_000).toISOString().replace(".000Z", "Z"), price: 2 + (i % 3) * 0.1, volume_24h: 500_000, market_cap: 1_200_000 }));

function world(over: (u: string) => HttpResponse | Error | null): (u: string) => HttpResponse | Error {
  return (u) => {
    const o = over(u); if (o) return o;
    if (u.includes("/coins/solana/market_chart")) return res(200, { prices: SNAP.chart.prices, market_caps: SNAP.chart.mcaps, total_volumes: SNAP.chart.volumes });
    if (u.includes("/coins/solana")) return res(200, SOL_COIN);
    if (u.endsWith("/v2/chains")) return res(200, [{ name: "Solana", gecko_id: "solana", tokenSymbol: "SOL", tvl: 4.4e9 }, { name: "Ethereum", gecko_id: "ethereum", tokenSymbol: "ETH", tvl: 3e10 }]);
    if (u.includes("/v2/historicalChainTvl/Solana")) return res(200, [{ date: 1796083200, tvl: 4.9e9 }, { date: 1796169600, tvl: 4.4e9 }]);
    if (u.includes("/overview/fees/Solana")) return res(200, { total30d: 246_425_809.22 });
    if (u.includes("data/crypto_xray_solana.json")) return res(200, SNAP);
    return payloads(u);
  };
}

test("L1 chain view: Chain TVL, annualized network fees and fee-to-market-cap ratio (live)", async () => {
  const k = mkDeps(world(() => null));
  const x = await buildXray("solana", k.deps);
  assert.equal(x.origins.coin, "live");
  assert.ok(x.protocol.state === "ok" && x.protocol.data.state === "chain");
  if (x.protocol.state !== "ok" || !x.protocol.data.chain) return;
  const c = x.protocol.data.chain;
  assert.equal(c.name, "Solana"); assert.equal(c.tvlUsd, 4.4e9); assert.equal(c.tvlDate, "2026-12-02");
  assert.ok(Math.abs(c.annualFeesUsd! - 246_425_809.22 * 365.2425 / 30) < 1e-3);
  assert.ok(Math.abs(c.feeToMcapPct! - (c.annualFeesUsd! / 40e9) * 100) < 1e-9);
  assert.equal(k.calls.some((u) => u.endsWith("/protocols")), false);           // L1s never pull the 10 MB protocol list
});
test("chain helpers: pickChain by gecko id (largest TVL wins) and chainView with missing inputs", () => {
  const chains = [{ name: "XRPL EVM", gecko: "ripple", symbol: "XRP", tvl: 2e4 }, { name: "XRPL", gecko: "ripple", symbol: "XRP", tvl: 3e7 }];
  assert.equal(pickChain("ripple", chains)!.name, "XRPL"); assert.equal(pickChain("nope", chains), null);
  const v = chainView({ name: "X", tvlUsd: 1, tvlDate: null, fees30dUsd: null }, 100);
  assert.equal(v.annualFeesUsd, null); assert.equal(v.feeToMcapPct, null);
  assert.equal(chainView({ name: "X", tvlUsd: 1, tvlDate: null, fees30dUsd: 10 }, 0).feeToMcapPct, null);
});

test("CoinGecko 429 -> build-time snapshot immediately (no waiting), tagged, with chain metrics", async () => {
  const k = mkDeps(world((u) => (u.includes("api.coingecko.com") ? res(429, {}, { "retry-after": "60" }) : null)));
  const x = await buildXray("solana", k.deps);
  assert.equal(x.origins.coin, "snapshot"); assert.equal(x.origins.daily, "snapshot"); assert.equal(x.snapshotAt, "2026-12-03T13:20:00Z");
  assert.equal(x.coin.symbol, "SOL"); assert.ok(x.dilution.mcapToFdv !== null);
  assert.ok(x.protocol.state === "ok" && x.protocol.data.state === "chain" && x.protocol.data.chain!.tvlUsd === 4.4e9);
  assert.ok(x.daily.state === "ok" && x.daily.data.rsi14 !== null);
  assert.deepEqual(k.sleeps, []);                                                 // a long Retry-After is never waited for
});
test("network error / timeout / CORS (fetch throws) on CoinGecko also falls back to the snapshot", async () => {
  const k = mkDeps(world((u) => (u.includes("api.coingecko.com") ? new Error("Failed to fetch") : null)));
  const x = await buildXray("solana", k.deps);
  assert.equal(x.origins.coin, "snapshot");
  assert.ok(isUnavailable(new ApiError("x", null, false)) && isUnavailable(new ApiError("x", 429, true)) && isUnavailable(new ApiError("x", 503, false)) && !isUnavailable(new ApiError("x", 404, false)));
});
test("a clean 404 (no such asset) is not masked by a snapshot or fallback", async () => {
  const k = mkDeps(world((u) => (u.includes("api.coingecko.com") ? res(404) : null)));
  await assert.rejects(buildXray("solana", k.deps), (e) => e instanceof ApiError && e.status === 404);
});
test("live coin ok but chart 429 -> chart comes from the snapshot, market data stays live", async () => {
  const k = mkDeps(world((u) => (u.includes("market_chart") ? res(429, {}, { "retry-after": "60" }) : null)));
  const x = await buildXray("solana", k.deps);
  assert.equal(x.origins.coin, "live"); assert.equal(x.origins.daily, "snapshot"); assert.equal(x.daily.state, "ok");
});
test("DeFiLlama failure on a live coin falls back to the snapshot's chain data", async () => {
  const k = mkDeps(world((u) => (u.includes("api.llama.fi") ? new Error("offline") : null)));
  const x = await buildXray("solana", k.deps);
  assert.equal(x.origins.llama, "snapshot");
  assert.ok(x.protocol.state === "ok" && x.protocol.data.state === "chain");
});

test("CoinPaprika: parsing (max_supply 0 = none, derived circulating supply, no invented FDV)", async () => {
  const k = mkDeps((u) => (u.includes("/historical") ? res(200, PAP_HIST) : u.includes("/tickers/") ? res(200, PAP_TICKER) : res(404)));
  const x = await buildXray("paprika:foo-foocoin", k.deps);
  assert.equal(x.origins.coin, "paprika"); assert.equal(x.coin.max, null); assert.equal(x.coin.total, 1_000_000);
  assert.equal(x.coin.circ, 600_000);                                  // mcap / price
  assert.equal(x.coin.fdv, null); assert.equal(x.dilution.fdvSource, "derived"); assert.equal(x.dilution.fdv, 2_000_000);
  assert.ok(Math.abs(x.dilution.mcapToFdv! - 0.6) < 1e-9);
  assert.equal(x.daily.state, "ok");
  assert.equal(x.protocol.state, "awaiting");                          // no CoinGecko id: DeFiLlama cannot be matched, not guessed
});
const paprikaWorld = (search: unknown) => (u: string): HttpResponse | Error => {
  if (u.includes("api.coingecko.com")) return res(429, {}, { "retry-after": "60" });
  if (u.includes("api.coinpaprika.com/v1/search/")) return res(200, search);
  if (u.includes("/historical")) return res(200, PAP_HIST);
  if (u.includes("api.coinpaprika.com/v1/tickers/")) return res(200, PAP_TICKER);
  return res(404);
};
test("no snapshot + CoinGecko 429 -> CoinPaprika resolves the asset by its remembered name and builds the X-Ray", async () => {
  const k = mkDeps(paprikaWorld({ currencies: [{ id: "foo-dead", name: "FooCoin", symbol: "FOO", rank: 0, is_active: false }, { id: "foo-foocoin", name: "FooCoin", symbol: "FOO", rank: 123, is_active: true }] }));
  k.deps.store!.setItem("cryptoxray:hint:fooid", JSON.stringify({ name: "FooCoin", symbol: "FOO" }));
  const x = await buildXray("fooid", k.deps);
  assert.equal(x.origins.coin, "paprika"); assert.equal(x.coin.symbol, "FOO");
  assert.ok(k.calls.some((u) => u.includes("/tickers/foo-foocoin")));
});
test("no snapshot, CoinGecko 429 and no Paprika match -> the original rate-limit error surfaces", async () => {
  const k = mkDeps(paprikaWorld({ currencies: [{ id: "aave-new", name: "Aave", symbol: "AAVE", rank: 51, is_active: true }] }));
  await assert.rejects(buildXray("fooid", k.deps), (e) => e instanceof ApiError && e.rateLimited);
});
test("search falls back to CoinPaprika on CoinGecko 429; ids are prefixed, inactive coins dropped", async () => {
  const k = mkDeps((u) => (u.includes("api.coingecko.com") ? res(429, {}, { "retry-after": "60" }) : u.includes("/search/") ? res(200, PAP_SEARCH) : res(404)));
  const r = await searchAssets("aave", k.deps);
  assert.equal(r.source, "coinpaprika");
  assert.deepEqual(r.hits.map((h) => h.id), ["paprika:aave-new", "paprika:aavegotchi"]);
  assert.equal(r.hits[0].rank, 51);
  const ok = mkDeps((u) => (u.includes("api.coingecko.com/api/v3/search") ? res(200, { coins: [{ id: "aave", name: "Aave", symbol: "aave", market_cap_rank: 51, thumb: "t" }] }) : res(404)));
  assert.equal((await searchAssets("aave", ok.deps)).source, "coingecko");
  const bad = mkDeps(() => res(404));
  await assert.rejects(searchAssets("zzz", bad.deps), (e) => e instanceof ApiError && e.status === 404);   // a clean 4xx is not a fallback trigger
});
test("pickPaprika prefers the name match then the symbol, best rank first; snapshotPath and the 10-asset starter list", () => {
  const hits = [{ id: "a", name: "Aave Fork", symbol: "AAVE", rank: 900 }, { id: "b", name: "Aave", symbol: "AAVE", rank: 51 }, { id: "c", name: "Aave Classic", symbol: "AAVE", rank: 80 }];
  assert.equal(pickPaprika(hits, { name: "Aave", symbol: "AAVE" })!.id, "b");
  assert.equal(pickPaprika(hits, { symbol: "aave" })!.id, "b");
  assert.equal(pickPaprika(hits, { name: "Nothing" }), null);
  assert.equal(snapshotPath("avalanche-2"), "data/crypto_xray_avalanche_2.json");
  assert.deepEqual(STARTERS.map((s) => s.symbol), ["BTC", "ETH", "SOL", "AAVE", "UNI", "LINK", "HYPE", "SUI", "AVAX", "XRP"]);
});
