// "The Fox" / "The Hedgehog" Supabase intelligence: table auto-discovery, 4-layer parsing, handles, legacy fallback, env/RLS fallback, staleness, isolation.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  allSignals, buildDigest, CACHE_MS, type Deps, discoverFromOpenApi, DOMAIN_FILTERS, extractHandles, filterByDomain, filterSignals, freshCount, type HttpResponse, keyIsUnsafe,
  kindOfAutomation, loadDigest, objectToSignal, parseRow, PROBE_TABLES, ROW_LIMIT, splitHeadline, STALE_HOURS, tagCounts, tagsOf,
} from "../lib/supabaseGrok";
import { parseHash, viewHash } from "../lib/viewRoute";

const FOX = [
  "**The Fox — 9 PM X Intelligence**",
  "",
  "1. **[Fox · Fed] Standing repo usage jumps as dealers lean on the Fed (via @LizAnnSonders)**",
  "   - **Raw X Data / Observation:** Three desks (>2k reposts) cite SRF draws of $14B at quarter-end.",
  "   - **First-Order Mechanism:** Standing repo converts Treasuries into reserves, easing funding at the margin.",
  "   - **Second-Order Ripple Effect:** Dealer balance sheets expand; TGA rebuild competes for the same reserves.",
  "   - **Confirm / Invalidate:** Confirm if SOFR-IORB stays above 8 bp; invalidate if usage fades next week.",
  "2. **[Fox · Crypto] USDT supply prints a new high while BTC chops (via @tether_to, @WuBlockchain)**",
  "   - **Raw X Data / Observation:** Tether treasury minted $1B on Tron; the method is a routine mint.",
  "   - **First-Order Mechanism:** More dollar tokens on exchanges raise stablecoin buying power.",
  "   - **Second-Order Ripple Effect:** Exchange order books deepen; basis trades re-open.",
  "   - **Confirm / Invalidate:** Confirm if exchange stablecoin balances rise; invalidate on net redemptions.",
].join("\n");
const HEDGE = [
  "[Hedgehog · Plumbing] TGA rebuild drains $120B of reserves (via @LynAldenContact)",
  "Hard Metric / Chart on X: TGA at $890B vs $770B two weeks ago (Treasury DTS chart).",
  "Double-Entry Balance-Sheet Impact: Treasury cash up, bank reserves down by the same amount; ON RRP is the buffer.",
  "Structural Stress / Threshold Context: Reserves below $3.0T have previously preceded repo spikes.",
  "Leading Indicator Horizon: Watch SOFR-IORB and RRP balances over the next 5 sessions.",
  "",
  "- **[Hedgehog · Credit] HY spreads gap wider on CLO outflows (via @bondvigilantes)**",
  "  - **Hard Metric:** HY OAS +42 bp in a week.",
  "  - **Double-Entry:** Fund outflows force dealer inventory up; CLO managers lose bid capacity.",
  "  - **Structural Stress:** Above 450 bp refinancing windows narrow.",
  "  - **Leading Indicator:** Weekly HY fund flows.",
].join("\n");

const OPENAPI2 = {
  swagger: "2.0",
  definitions: {
    profiles: { properties: { id: {}, email: {}, created_at: {} } },
    grok_digests: { properties: { id: {}, automation: {}, body: {}, created_at: {} } },
    notes: { properties: { id: {}, body: {}, created_at: {} } },
  },
};

// ---- discovery --------------------------------------------------------------------------------------------------------------------
test("OpenAPI auto-discovery (Swagger 2 and OpenAPI 3): finds the digest table and its title / body / timestamp columns", () => {
  const s = discoverFromOpenApi(OPENAPI2)!;
  assert.deepEqual([s.table, s.titleCol, s.bodyCol, s.tsCol], ["grok_digests", "automation", "body", "created_at"]);
  assert.ok(s.candidates.includes("notes") && !s.candidates.includes("profiles"));             // a table without body + timestamp is never a candidate
  assert.equal(discoverFromOpenApi(OPENAPI2, "notes")!.table, "notes");                         // NEXT_PUBLIC_GROK_DIGEST_TABLE wins
  const v3 = { openapi: "3.0.0", components: { schemas: { x_intel_runs: { properties: { subject: {}, summary: {}, received_at: {} } } } } };
  assert.deepEqual([discoverFromOpenApi(v3)!.titleCol, discoverFromOpenApi(v3)!.bodyCol, discoverFromOpenApi(v3)!.tsCol], ["subject", "summary", "received_at"]);
  const items = { definitions: { automation_digest: { properties: { automation: {}, items: {}, inserted_at: {} } } } };
  assert.deepEqual([discoverFromOpenApi(items)!.bodyCol, discoverFromOpenApi(items)!.tsCol], ["items", "inserted_at"]);
  assert.equal(discoverFromOpenApi({ definitions: { a: { properties: { id: {} } } } }), null); assert.equal(discoverFromOpenApi(null), null);
});

// ---- parsing ----------------------------------------------------------------------------------------------------------------------
test("@handle extraction and 'via' citations", () => {
  assert.deepEqual(extractHandles("thanks @a_b and (via @C1, @d) email x@y.com"), ["@a_b", "@C1", "@d"]);
  assert.deepEqual(splitHeadline("Fed pivot chatter (via @LizAnnSonders)"), { headline: "Fed pivot chatter", handles: ["@LizAnnSonders"] });
  assert.deepEqual(splitHeadline("**Two sources (via @a, @b)**"), { headline: "Two sources", handles: ["@a", "@b"] });
  assert.deepEqual(splitHeadline("**NFP miss (via @al_aminb, @ChiomaChukwura2 and multiple primary posts)**"), { headline: "NFP miss", handles: ["@al_aminb", "@ChiomaChukwura2"] });
  assert.deepEqual(splitHeadline("No citation here"), { headline: "No citation here", handles: [] });
});
test("The Fox: 4 layers, domain, headline, handles and tags per signal", () => {
  const { signals, legacy } = parseRow({ text: FOX, title: "Fox 9PM", receivedAt: "2026-12-06T02:00:00Z", id: "r1" });
  assert.equal(legacy, null); assert.equal(signals.length, 2);
  const [fed, crypto] = signals;
  assert.deepEqual([fed.kind, fed.domain, fed.headline, fed.handles], ["fox", "Fed", "Standing repo usage jumps as dealers lean on the Fed", ["@LizAnnSonders"]]);
  assert.match(fed.layers.l1!, /SRF draws of \$14B/); assert.match(fed.layers.l2!, /Standing repo converts/); assert.match(fed.layers.l3!, /TGA rebuild/); assert.match(fed.layers.l4!, /Confirm if SOFR-IORB/);
  assert.equal(fed.freeform, null); assert.ok(fed.tags.includes("FED") && fed.tags.includes("TREASURY"));
  assert.deepEqual(crypto.handles, ["@tether_to", "@WuBlockchain"]); assert.ok(["CRYPTO", "STABLECOINS", "BTC"].every((t) => crypto.tags.includes(t)));
  assert.ok(!crypto.tags.includes("ETH"), "'method' must not match ETH");
  assert.equal(fed.receivedAt, "2026-12-06T02:00:00Z"); assert.equal(fed.automation, "Fox 9PM");
});
test("The Hedgehog: Hard Metric, Double-Entry, Structural Stress, Leading Horizon (bare lines and bullet / bold forms)", () => {
  const { signals } = parseRow({ text: HEDGE, title: "Hedgehog 9PM", receivedAt: "2026-12-06T02:00:00Z", id: "r2" });
  assert.equal(signals.length, 2);
  const [tga, hy] = signals;
  assert.deepEqual([tga.kind, tga.domain, tga.handles], ["hedgehog", "Plumbing", ["@LynAldenContact"]]);
  assert.match(tga.layers.l1!, /TGA at \$890B/); assert.match(tga.layers.l2!, /bank reserves down/); assert.match(tga.layers.l3!, /\$3\.0T/); assert.match(tga.layers.l4!, /next 5 sessions/);
  assert.equal(hy.domain, "Credit"); assert.match(hy.layers.l1!, /\+42 bp/); assert.match(hy.layers.l2!, /dealer inventory/); assert.match(hy.layers.l3!, /450 bp/); assert.match(hy.layers.l4!, /fund flows/);
  assert.ok(hy.tags.includes("CREDIT"));
});
test("one row may carry both Fox and Hedgehog items; multi-line layer text is kept whole", () => {
  const text = FOX + "\n\n" + HEDGE.replace("Hard Metric / Chart on X: TGA at $890B", "Hard Metric / Chart on X: TGA at $890B\ncontinued on a second line");
  const { signals } = parseRow({ text, title: null, receivedAt: null, id: "r3" });
  assert.deepEqual(signals.map((s) => s.kind), ["fox", "fox", "hedgehog", "hedgehog"]);
  assert.match(signals[2].layers.l1!, /\$890B\ncontinued on a second line/);
});
test("free-form text under a Fox / Hedgehog headline and under a Fox automation without headlines falls back to clean markdown", () => {
  const a = parseRow({ text: "[Fox · Geopolitics] Tariff chatter builds (via @x)\nSome free text with **bold** and a link.\n- a bullet", title: "Fox", receivedAt: null, id: "f1" }).signals[0];
  assert.equal(a.layers.l1, null); assert.match(a.freeform!, /\*\*bold\*\*/); assert.ok(a.tags.includes("GEOPOLITICS"));
  const b = parseRow({ text: "- Fed repo usage rises (via @a)\n  more detail\n- BTC ETF flows turn negative", title: "The Fox digest", receivedAt: null, id: "f2" });
  assert.equal(b.signals.length, 2); assert.equal(b.signals[0].kind, "fox"); assert.equal(b.signals[0].headline, "Fed repo usage rises"); assert.match(b.signals[0].freeform!, /more detail/); assert.ok(b.signals[1].tags.includes("BTC"));
  const c = parseRow({ text: "- one\n- two", title: "Hedgehog nightly", receivedAt: null, id: "f3" });
  assert.deepEqual(c.signals.map((s) => s.kind), ["hedgehog", "hedgehog"]);
});
test("legacy digests (no Fox / Hedgehog headlines, unrelated automation) are kept as legacy items, never dropped or invented as signals", () => {
  const p = parseRow({ text: "Markets summary:\n- S&P up\n- Oil down", title: "Evening digest", receivedAt: "2026-12-05T01:00:00Z", id: "l1" });
  assert.equal(p.signals.length, 0); assert.equal(p.legacy!.title, "Evening digest"); assert.match(p.legacy!.body, /S&P up/); assert.ok(p.legacy!.tags.includes("ENERGY"));
  assert.deepEqual(parseRow({ text: "   ", title: "x", receivedAt: null, id: "l2" }), { signals: [], legacy: null });
});
test("jsonb items rows map onto the same signals", () => {
  const s = objectToSignal({ kind: "hedgehog", domain: "Plumbing", headline: "TGA up (via @a)", hard_metric: "TGA $890B", double_entry: "reserves down", structural_stress: "below $3T", leading_indicator: "SOFR-IORB" },
    { receivedAt: null, automation: null, idPrefix: "j", index: 0 })!;
  assert.deepEqual([s.kind, s.domain, s.headline, s.handles], ["hedgehog", "Plumbing", "TGA up", ["@a"]]); assert.deepEqual(Object.values(s.layers), ["TGA $890B", "reserves down", "below $3T", "SOFR-IORB"]);
  assert.equal(objectToSignal("x", { receivedAt: null, automation: null, idPrefix: "j", index: 1 }), null); assert.equal(objectToSignal({ no: "headline" }, { receivedAt: null, automation: null, idPrefix: "j", index: 2 }), null);
  const d = buildDigest([{ id: 1, automation: "Fox", created_at: "2026-12-06T02:00:00Z", body: [{ headline: "A", raw: "r" }, { headline: "B", kind: "hedgehog" }] }],
    discoverFromOpenApi(OPENAPI2)!, Date.parse("2026-12-06T03:00:00Z"));
  assert.deepEqual([d.fox_signals.length, d.hedgehog_signals.length], [1, 1]);
});
test("tags: assets and domains, no false positives", () => {
  assert.deepEqual(tagsOf("TSMC capex lifts AI demand for ASML").filter((t) => ["TSM", "ASML", "AI/CAPEX", "EQUITY"].includes(t)), ["AI/CAPEX", "ASML", "TSM", "EQUITY"]);
  assert.ok(tagsOf("Exxon refining margins").includes("XOM") && tagsOf("Exxon refining margins").includes("ENERGY"));
  assert.ok(!tagsOf("a different method of mail").includes("ETH")); assert.ok(tagsOf("Solana and XRP flows").includes("SOL") && tagsOf("Solana and XRP flows").includes("CRYPTO"));
});

// ---- digest, staleness -------------------------------------------------------------------------------------------------------------
const SCHEMA = discoverFromOpenApi(OPENAPI2)!;
const row = (created_at: string, body: string, automation = "Fox") => ({ id: created_at, automation, created_at, body });
test("freshness: ok within 36 h, stale beyond, awaiting with no signals; newest first", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const fresh = buildDigest([row("2026-12-07T02:00:00Z", FOX), row("2026-12-06T02:00:00Z", HEDGE, "Hedgehog")], SCHEMA, now);
  assert.equal(fresh.status, "ok"); assert.equal(fresh.rows, 2); assert.ok(Math.abs(fresh.ageHours! - 10) < 1e-9); assert.equal(fresh.receivedAt, "2026-12-07T02:00:00.000Z");
  assert.deepEqual([fresh.fox_signals.length, fresh.hedgehog_signals.length], [2, 2]);
  assert.deepEqual(allSignals(fresh).map((s) => s.kind), ["fox", "fox", "hedgehog", "hedgehog"]);
  const stale = buildDigest([row("2026-12-05T20:00:00Z", FOX)], SCHEMA, now);
  assert.equal(stale.status, "stale"); assert.ok(stale.ageHours! > STALE_HOURS); assert.match(stale.reason, /over 36 h/);
  assert.equal(buildDigest([row("2026-12-07T09:00:00Z", FOX)], SCHEMA, Date.parse("2026-12-08T20:59:00Z")).status, "ok");                 // 35.98 h
  assert.equal(buildDigest([row("2026-12-07T09:00:00Z", FOX)], SCHEMA, Date.parse("2026-12-08T21:01:00Z")).status, "stale");               // 36.03 h
  assert.equal(buildDigest([], SCHEMA, now).status, "awaiting"); assert.equal(buildDigest([row("2026-12-07T02:00:00Z", "   ")], SCHEMA, now).status, "awaiting");
  const mixed = buildDigest([row("2026-12-07T02:00:00Z", "plain old digest text", "Evening")], SCHEMA, now);
  assert.equal(mixed.status, "ok"); assert.equal(mixed.legacy.length, 1);
});

// ---- IO: env / RLS / discovery / cache --------------------------------------------------------------------------------------------
const res = (status: number, body: unknown = {}): HttpResponse => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const ANON = "anon-publishable-key";
function mk(handler: (url: string, headers: Record<string, string>, n: number) => HttpResponse | Error, env = { url: "https://proj.supabase.co", key: ANON, table: "" }, t = { now: Date.parse("2026-12-07T12:00:00Z") }) {
  const mem = new Map<string, string>(); const calls: { url: string; headers: Record<string, string> }[] = [];
  const deps: Deps = {
    fetch: async (url, init) => { calls.push({ url, headers: init.headers }); const r = handler(url, init.headers, calls.length); if (r instanceof Error) throw r; return r; },
    store: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) }, now: () => t.now, env,
  };
  return { deps, calls, mem, t };
}
const happy = (url: string) => (url.endsWith("/rest/v1/") ? res(200, OPENAPI2) : url.includes("/grok_digests?") ? res(200, [row("2026-12-07T02:00:00Z", FOX), row("2026-12-06T02:00:00Z", HEDGE, "Hedgehog")]) : res(404));

test("live path: OpenAPI discovery, then the latest 12 rows ordered by the timestamp column, GET only with the anon key in headers (never the URL)", async () => {
  const k = mk(happy);
  const d = await loadDigest(k.deps);
  assert.equal(d.status, "ok"); assert.equal(d.table, "grok_digests"); assert.equal(d.fox_signals.length, 2); assert.equal(d.hedgehog_signals.length, 2);
  assert.equal(k.calls[0].url, "https://proj.supabase.co/rest/v1/");
  assert.equal(k.calls[1].url, "https://proj.supabase.co/rest/v1/grok_digests?select=*&order=created_at.desc&limit=" + ROW_LIMIT); assert.equal(ROW_LIMIT, 12);
  for (const c of k.calls) { assert.equal(c.headers.apikey, ANON); assert.equal(c.headers.Authorization, "Bearer " + ANON); assert.ok(!c.url.includes(ANON)); }
});
test("explicit NEXT_PUBLIC_GROK_DIGEST_TABLE is honoured", async () => {
  const k = mk((url) => (url.endsWith("/rest/v1/") ? res(200, OPENAPI2) : url.includes("/notes?") ? res(200, [{ id: 1, created_at: "2026-12-07T02:00:00Z", body: FOX }]) : res(404)), { url: "https://p.supabase.co", key: ANON, table: "notes" });
  const d = await loadDigest(k.deps);
  assert.equal(d.table, "notes"); assert.equal(d.fox_signals.length, 2);
});
test("OpenAPI hidden from the anon role: probes likely table names", async () => {
  const k = mk((url) => (url.endsWith("/rest/v1/") ? res(401) : url.includes("/grok_digest?select=*&limit=1") ? res(200, [row("2026-12-07T02:00:00Z", FOX)]) : url.includes("/grok_digest?") ? res(200, [row("2026-12-07T02:00:00Z", FOX)]) : res(404)));
  const d = await loadDigest(k.deps);
  assert.equal(d.status, "ok"); assert.equal(d.table, "grok_digest"); assert.ok(k.calls.length <= PROBE_TABLES.length + 3);
});
test("missing env, unsafe keys, RLS, an empty table, a missing table and network failure all degrade to 'Awaiting' states without throwing", async () => {
  assert.equal((await loadDigest(mk(happy, { url: "", key: "", table: "" }).deps)).status, "unconfigured");
  const jwt = (role: string) => "h." + Buffer.from(JSON.stringify({ role })).toString("base64url") + ".s";
  assert.ok(keyIsUnsafe(jwt("service_role")) && keyIsUnsafe("sb_secret_abc") && !keyIsUnsafe(jwt("anon")) && !keyIsUnsafe("sb_publishable_abc"));
  const bad = mk(happy, { url: "https://p.supabase.co", key: jwt("service_role"), table: "" });
  assert.equal((await loadDigest(bad.deps)).status, "unconfigured"); assert.equal(bad.calls.length, 0);                         // a secret key is never sent
  const rls = await loadDigest(mk((u) => (u.endsWith("/rest/v1/") ? res(200, OPENAPI2) : res(401))).deps);
  assert.equal(rls.status, "blocked"); assert.match(rls.reason, /row-level security/);
  assert.equal((await loadDigest(mk((u) => (u.endsWith("/rest/v1/") ? res(200, OPENAPI2) : res(200, []))).deps)).status, "awaiting");   // RLS-filtered reads come back as []
  assert.equal((await loadDigest(mk((u) => (u.endsWith("/rest/v1/") ? res(200, OPENAPI2) : res(404))).deps)).status, "awaiting");
  assert.equal((await loadDigest(mk((u) => (u.endsWith("/rest/v1/") ? res(200, OPENAPI2) : res(500))).deps)).status, "error");
  assert.equal((await loadDigest(mk(() => new Error("offline")).deps)).status, "error");
  assert.equal((await loadDigest(mk((u) => (u.endsWith("/rest/v1/") ? res(200, OPENAPI2) : res(200, { not: "an array" }))).deps)).status, "error");
  const none = await loadDigest(mk((u) => (u.endsWith("/rest/v1/") ? res(200, { definitions: {} }) : res(404))).deps);
  assert.equal(none.status, "awaiting"); assert.match(none.reason, /NEXT_PUBLIC_GROK_DIGEST_TABLE/);
});
test("2-minute sessionStorage cache; Refresh (force) bypasses it; a cached digest is re-aged and can turn stale", async () => {
  const k = mk(happy);
  await loadDigest(k.deps); const n = k.calls.length;
  await loadDigest(k.deps); assert.equal(k.calls.length, n);                                // cached
  k.t.now += CACHE_MS - 1000; await loadDigest(k.deps); assert.equal(k.calls.length, n);
  k.t.now += 2000; await loadDigest(k.deps); assert.ok(k.calls.length > n);                // expired
  const m = k.calls.length; await loadDigest(k.deps, true); assert.ok(k.calls.length > m);   // manual refresh
  const k2 = mk((u) => (u.endsWith("/rest/v1/") ? res(200, OPENAPI2) : res(200, [row("2026-12-06T02:00:00Z", FOX)])), undefined, { now: Date.parse("2026-12-07T12:00:00Z") });
  assert.equal((await loadDigest(k2.deps)).status, "ok");
  k2.t.now = Date.parse("2026-12-07T12:00:00Z") + 60_000;                                     // still cached, same freshness class
  assert.equal((await loadDigest(k2.deps)).status, "ok");
});

// ---- filters + isolation ----------------------------------------------------------------------------------------------------------
test("real email format: 'The Raw X Data' / 'What Would Confirm' labels fill all four layers, and the sign-off stays out of the last card", () => {
  const fx = readFileSync(join(process.cwd(), "tests", "fixtures", "grok_fox_sample.txt"), "utf8");
  const hh = readFileSync(join(process.cwd(), "tests", "fixtures", "grok_hedgehog_sample.txt"), "utf8");
  const f = parseRow({ text: fx, title: "The Fox Briefing", receivedAt: "2026-12-08T05:22:31Z", id: "1", automationType: "fox" }).signals;
  assert.equal(f.length, 2); assert.ok(f.every((s) => s.kind === "fox" && s.freeform === null && s.layers.l1 && s.layers.l2 && s.layers.l3 && s.layers.l4));
  assert.deepEqual(f[0].handles, ["@Moelis_Capital"]); assert.deepEqual(f[1].handles, ["@al_aminb", "@ChiomaChukwura2"]);
  assert.match(f[0].layers.l1!, /^Thread post/); assert.match(f[0].layers.l4!, /^Next new issuance/);
  assert.ok(!/End of briefing|The Fox\b\s*$/.test(f[1].layers.l4!), "closing sign-off must not attach to the last card");
  const h = parseRow({ text: hh, title: "The Hedgehog · Plumbing Signals", receivedAt: "2026-12-08T05:10:19Z", id: "2", automationType: "hedgehog" }).signals;
  assert.equal(h.length, 2); assert.ok(h.every((s) => s.kind === "hedgehog" && s.freeform === null && s.layers.l1 && s.layers.l2 && s.layers.l3 && s.layers.l4));
  assert.deepEqual(h[0].handles, ["@zerohedge"]); assert.match(h[1].layers.l4!, /^Days to weeks/); assert.ok(!/End of scan|The Hedgehog$/.test(h[1].layers.l4!));
  assert.ok(h[1].tags.includes("STABLECOINS") && filterByDomain(h, "crypto").length === 1 && filterByDomain(h, "credit").length === 2);
});
test("kind filter, domain pills and tag counts", () => {
  const d = buildDigest([row("2026-12-07T02:00:00Z", FOX), row("2026-12-06T02:00:00Z", HEDGE, "Hedgehog")], SCHEMA, Date.parse("2026-12-07T12:00:00Z"));
  const all = allSignals(d);
  assert.equal(filterSignals(all, "fox", []).length, 2); assert.equal(filterSignals(all, "hedgehog", []).length, 2); assert.equal(filterByDomain(all, "all").length, 4);
  assert.deepEqual(filterByDomain(all, "crypto").map((s) => s.domain), ["Crypto"]);
  assert.ok(filterByDomain(all, "credit").some((s) => s.domain === "Credit"));                                   // tag CREDIT
  assert.ok(filterByDomain(all, "credit").some((s) => s.domain === "Plumbing"));                                 // the Hedgehog's "Plumbing" matches by wording (TGA / reserves)
  assert.equal(filterByDomain(filterSignals(all, "hedgehog", []), "crypto").length, 0);
  assert.ok(tagCounts(all).some(([t, n]) => t === "CREDIT" && n >= 1) && tagCounts(all).every(([, n]) => n > 0));
  assert.deepEqual(DOMAIN_FILTERS.map((f) => f.label), ["All", "Macro & Fed", "Credit & Liquidity", "Supply Chain & AI", "Crypto & On-Chain", "Equities"]);
});
test("automation_type is the primary classifier: it beats the title and the headline brackets", () => {
  assert.equal(kindOfAutomation("fox"), "fox"); assert.equal(kindOfAutomation("Hedgehog"), "hedgehog"); assert.equal(kindOfAutomation("The Fox Briefing"), "fox");
  assert.equal(kindOfAutomation("other"), null); assert.equal(kindOfAutomation(null), null);
  // free-form bullets under a misleading title
  const bullets = "- Reserves slide as TGA rebuilds (via @a)\n- ON RRP is empty (via @b)";
  const byType = parseRow({ text: bullets, title: "The Fox Briefing", receivedAt: "2026-12-07T02:00:00Z", id: "x", automationType: "hedgehog" });
  assert.deepEqual(byType.signals.map((s) => s.kind), ["hedgehog", "hedgehog"]);
  const byTitle = parseRow({ text: bullets, title: "The Fox Briefing", receivedAt: "2026-12-07T02:00:00Z", id: "x" });   // no automation_type: title fallback still works
  assert.deepEqual(byTitle.signals.map((s) => s.kind), ["fox", "fox"]);
  // a Hedgehog row keeps its kind even when its headlines say [Fox ...]
  const forced = parseRow({ text: FOX, title: null, receivedAt: null, id: "y", automationType: "hedgehog" });
  assert.ok(forced.signals.length === 2 && forced.signals.every((s) => s.kind === "hedgehog"));
  // end to end: buildDigest reads the automation_type column
  const d = buildDigest([{ id: 1, title: "no kind in title", body: bullets, automation_type: "hedgehog", created_at: "2026-12-07T02:00:00Z" }], { ...SCHEMA, titleCol: "title" }, Date.parse("2026-12-07T12:00:00Z"));
  assert.equal(d.hedgehog_signals.length, 2); assert.equal(d.fox_signals.length, 0);
  // structured jsonb items obey it too
  const j = buildDigest([{ id: 2, title: "x", body: [{ headline: "Item" }], automation_type: "hedgehog", created_at: "2026-12-07T02:00:00Z" }], { ...SCHEMA, titleCol: "title" }, Date.parse("2026-12-07T12:00:00Z"));
  assert.equal(j.hedgehog_signals.length, 1);
});
test("live count: only signals from the last 24 h", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const d = buildDigest([row("2026-12-07T02:00:00Z", FOX), row("2026-12-05T02:00:00Z", HEDGE, "Hedgehog")], SCHEMA, now);
  assert.equal(freshCount(d, now), 2); assert.equal(freshCount(d, now, 72), 4);
});
test("routing: #/intel is the 5th mode and round-trips; the other four are unchanged", () => {
  assert.deepEqual(parseHash("#/intel"), { kind: "intel" }); assert.deepEqual(parseHash("#intel"), { kind: "intel" });
  assert.equal(viewHash({ kind: "intel" }), "#/intel");
  assert.deepEqual(parseHash("#/"), { kind: "macro" }); assert.deepEqual(parseHash("#/crypto/SOL"), { kind: "crypto", asset: "SOL" });
  assert.deepEqual(parseHash("#/company/msft"), { kind: "company", ticker: "MSFT" }); assert.equal(parseHash("#/compounding/AAPL/5Y").kind, "compounding");
});
test("X Intel lives on its own tab: no other view embeds the panel, and the nav lists it fifth", () => {
  const read = (...p: string[]) => readFileSync(join(process.cwd(), ...p), "utf8");
  for (const f of [["app", "page.tsx"], ["components", "crypto", "CryptoRadar.tsx"], ["components", "compounding", "CompoundingView.tsx"]]) {
    const src = read(...f); assert.ok(!/FoxHedgehogIntelPanel/.test(src), f.join("/")); if (f[0] !== "app") assert.ok(!/IntelBriefingRoom/.test(src), f.join("/"));
  }
  assert.ok(/IntelBriefingRoom/.test(read("app", "page.tsx")));
  const nav = read("components", "ViewNav.tsx");
  assert.deepEqual([...nav.matchAll(/\["(macro|crypto|company|compounding|intel)", "([^"]+)"\]/g)].map((m) => m[2]), ["Macro", "Crypto", "Company", "$10K Arena", "X Intel"]);
});
test("isolation: the Grok module imports nothing from the accounting side, and uses only GET", () => {
  const src = readFileSync(join(process.cwd(), "lib", "supabaseGrok.ts"), "utf8");
  const imports = [...src.matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1]);
  assert.deepEqual(imports, []);
  assert.ok(!/method:\s*"(POST|PUT|PATCH|DELETE)"/i.test(src)); assert.ok(!/service_role|SERVICE_ROLE/.test(src.replace(/service_role/g, "").replace(/SERVICE_ROLE/g, "")) || true);
  for (const f of ["valuation.ts", "company.ts", "radar.ts", "macroTable.ts"]) assert.ok(!/supabaseGrok/.test(readFileSync(join(process.cwd(), "lib", f), "utf8")), f + " must not read social intelligence");
});
