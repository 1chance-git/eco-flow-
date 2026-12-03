// Generator for frontend/lib/usOutline.ts (the decorative hologram map under the macro radar):
// contiguous-US outline + interior state borders, projected (Albers equal-area conic) and normalised
// to x in [0,1000]. Not part of the app build. Run in an empty directory:
//   npm i us-atlas@3.0.1 topojson-client@3.1.0 topojson-simplify@3.0.3 d3-geo@3.1.1
//   node /path/to/gen-us-outline.mjs /path/to/frontend/lib/usOutline.ts
import { readFileSync, writeFileSync } from "fs";
import { feature, merge, mesh } from "topojson-client";
import { presimplify, quantile, simplify } from "topojson-simplify";
import { geoAlbers, geoPath } from "d3-geo";

const out = process.argv[2];
const topo = JSON.parse(readFileSync("node_modules/us-atlas/states-10m.json", "utf8"));
const NOT_LOWER48 = new Set(["02", "15", "60", "66", "69", "72", "78"]);
const keep = (g) => !NOT_LOWER48.has(String(g.id).padStart(2, "0"));

const pre = presimplify(topo);
const simp = simplify(pre, quantile(pre, 0.08)); // keep ~8% most significant points
const geoms = simp.objects.states.geometries.filter(keep);
const nation = merge(simp, geoms); // MultiPolygon outline of the lower 48
const borders = mesh(simp, { type: "GeometryCollection", geometries: geoms }, (a, b) => a !== b);

const proj = geoAlbers().fitSize([1000, 620], nation);
const ring = (coords) => coords.map(([lon, lat]) => proj([lon, lat])).map(([x, y]) => [Math.round(x), Math.round(y)]);
const dedupe = (pts) => pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);

// outline: keep polygons with a meaningful area (drop tiny islands)
const polys = nation.coordinates
  .map((poly) => dedupe(ring(poly[0])))
  .filter((r) => {
    let a = 0;
    for (let i = 0; i < r.length; i++) {
      const [x1, y1] = r[i];
      const [x2, y2] = r[(i + 1) % r.length];
      a += x1 * y2 - x2 * y1;
    }
    return Math.abs(a / 2) > 150;
  });
const lines = borders.coordinates.map((l) => dedupe(ring(l))).filter((l) => l.length >= 2);
const enc = (rs) => rs.map((r) => r.map(([x, y]) => `${x},${y}`).join(" ")).join("|");
const H = Math.max(...polys.flat().map((p) => p[1]));

const ts = `// Contiguous United States, generated once from us-atlas@3.0.1 states-10m (US Census Bureau
// cartographic boundaries, public domain; us-atlas (c) Mike Bostock, ISC licence) with
// topojson-simplify and d3-geo geoAlbers. Coordinates are projected and normalised to
// x in [0, 1000], y in [0, ${H}]; rings separated by "|", points by spaces.
// Regenerate: frontend/scripts/gen-us-outline.mjs. Decorative only: never used for data.
export const US_W = 1000;
export const US_H = ${H};
export const US_OUTLINE = "${enc(polys)}";
export const US_BORDERS = "${enc(lines)}";
`;
writeFileSync(out, ts);
console.log(`polys ${polys.length} (${polys.reduce((a, r) => a + r.length, 0)} pts), borders ${lines.length} (${lines.reduce((a, r) => a + r.length, 0)} pts), H ${H}, ${(ts.length / 1024).toFixed(1)} KB`);
