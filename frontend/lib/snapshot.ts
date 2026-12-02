// Static-snapshot mode (published artifact): the page reads pre-exported JSON/CSV files that sit
// beside it instead of calling the live API. Enabled only by the snapshot build
// (NEXT_PUBLIC_RADAR_SNAPSHOT=1); the Next.js app is unaffected.
export const SNAPSHOT = process.env.NEXT_PUBLIC_RADAR_SNAPSHOT === "1";

/** API path (without /api/v1) -> relative JSON file. Mirrored exactly by the Python exporter. */
export const snapshotDataFile = (path: string) => `data/${path.replace(/^\//, "").replace(/[^A-Za-z0-9]+/g, "_")}.json`;

/** CSV export params -> relative CSV file. Mirrored exactly by the Python exporter. */
export const snapshotCsvFile = (params: Record<string, string>) =>
  `exports/${Object.entries(params)
    .map(([k, v]) => `${k}-${v}`)
    .join("__")
    .replace(/[^A-Za-z0-9_-]+/g, "_")}.csv`;
