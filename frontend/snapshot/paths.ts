// Emits every API path and CSV export the snapshot UI will request, computed from the UI's own
// code (PANELS, windows, snapshot keys) so the exported file names can never drift from it.
import { CRYPTO_CSV, CRYPTO_GAUGE_PATH, CRYPTO_OVERVIEW_PATH, CRYPTO_SPARK_PATH } from "../components/crypto/CryptoRadar";
import { PULSE_PATH } from "../components/PulseStrip";
import { PANELS } from "../components/TimeSeriesExplorer";
import { CPI_M2_PATH } from "../lib/compoundingApi";
import { CREDIT_PATH, DGS10_PATH, FX_PATH } from "../lib/companyApi";
import { TABLE_CSV, TABLE_PATH } from "../lib/macroTable";
import { snapshotCsvFile, snapshotDataFile } from "../lib/snapshot";

const windows = ["1y", "5y", "10y", "max"];
const data = [
  "/macro/overview",
  "/macro/reconciliation",
  "/macro/flows",
  "/macro/gauges",
  "/macro/balance-sheets?as_of=quarter_end",
  "/macro/balance-sheets?as_of=latest",
  PULSE_PATH,
  TABLE_PATH,
  DGS10_PATH,
  CREDIT_PATH,
  CPI_M2_PATH,
  FX_PATH,
  CRYPTO_OVERVIEW_PATH,
  CRYPTO_GAUGE_PATH,
  CRYPTO_SPARK_PATH,
];
const csv: Record<string, string>[] = [
  { dataset: "balance_sheets", as_of: "quarter_end" },
  { dataset: "balance_sheets", as_of: "latest" },
  { dataset: "gauges" },
  { dataset: "flows" },
  TABLE_CSV,
  CRYPTO_CSV,
];
for (const p of PANELS) {
  const ids = p.series.map((s) => s.id).join(",");
  for (const w of windows) {
    data.push(`/macro/timeseries?series=${encodeURIComponent(ids)}&window=${w}`);
    csv.push({ dataset: "timeseries", series: ids, window: w });
  }
}
console.log(
  JSON.stringify({
    data: data.map((path) => ({ path, file: snapshotDataFile(path) })),
    csv: csv.map((params) => ({ params, file: snapshotCsvFile(params) })),
  }),
);
