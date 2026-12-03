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
