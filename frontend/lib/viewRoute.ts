// Hash routes for the five top-level modes: #/ (Macro), #/crypto, #/company, #/compounding ($10K Arena) and #/intel (X Intel).
export type View = { kind: "macro" } | { kind: "crypto"; asset: string | null } | { kind: "company"; ticker: string | null } | { kind: "compounding"; tickers: string[] | null; years: 5 | 10 } | { kind: "intel" };

const TICKER = /^[A-Z0-9][A-Z0-9.\-]{0,9}$/;

export function parseHash(hash: string): View {
  const m = hash.replace(/^#\/?/, "").split("/");
  if (m[0] === "crypto") return { kind: "crypto", asset: m[1] ? decodeURIComponent(m[1]) : null };
  if (m[0] === "compounding") {
    const t = decodeURIComponent(m[1] ?? "").toUpperCase().split(",").filter((x) => TICKER.test(x));
    return { kind: "compounding", tickers: t.length ? [...new Set(t)].slice(0, 5) : null, years: /^5y?$/i.test(m[2] ?? "") ? 5 : 10 };
  }
  if (m[0] === "intel") return { kind: "intel" };
  if (m[0] !== "company") return { kind: "macro" };
  const t = decodeURIComponent(m[1] ?? "").toUpperCase();
  return { kind: "company", ticker: TICKER.test(t) ? t : null };
}
export const viewHash = (v: View) =>
  v.kind === "macro" ? "#/" : v.kind === "intel" ? "#/intel" : v.kind === "crypto" ? `#/crypto${v.asset ? `/${encodeURIComponent(v.asset)}` : ""}`
    : v.kind === "compounding" ? `#/compounding${v.tickers?.length ? `/${v.tickers.map(encodeURIComponent).join(",")}${v.years === 5 ? "/5Y" : ""}` : ""}` : `#/company${v.ticker ? `/${v.ticker}` : ""}`;
