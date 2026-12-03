// Holographic "floor stage" under the macro radar: the contiguous-US outline laid flat on a tilted
// plane and projected with a pinhole perspective, entirely in the radar's own SVG world coordinates
// (so it pans/zooms with the network and needs no CSS 3D, which SVG children do not support reliably).
// Decorative only -- no data is drawn on it.
import { US_BORDERS, US_H, US_OUTLINE, US_W } from "./usOutline";

type Pt = [number, number];
const parse = (s: string): Pt[][] => s.split("|").map((r) => r.split(" ").map((p) => p.split(",").map(Number) as Pt));
const OUTLINE = parse(US_OUTLINE);
const BORDERS = parse(US_BORDERS);

export interface FloorGeometry {
  outline: string; // top surface
  depth: string[]; // extrusion layers, nearest to the surface first
  borders: string; // interior state borders
  grid: string; // planar grid (clipped to the outline by the caller)
  horizon: { x1: number; x2: number; y: number };
}

export interface FloorOptions {
  /** plane width as a share of the canvas width */
  span?: number;
  /** tilt of the plane away from the viewer, degrees (0 = facing, 90 = edge-on) */
  tilt?: number;
  /** vertical position of the plane centre as a share of canvas height */
  centerY?: number;
  /** extrusion layers and spacing (px) */
  layers?: number;
  layerGap?: number;
}

/** Perspective-project the flat map onto a plane tilted by `tilt` degrees, fitted to a w x h canvas. */
export function floorGeometry(w: number, h: number, o: FloorOptions = {}): FloorGeometry {
  const span = o.span ?? 0.96;
  const tilt = ((o.tilt ?? 56) * Math.PI) / 180;
  const cy = h * (o.centerY ?? 0.54);
  const cx = w / 2;
  const W = w * span; // plane width in world units
  const D = W * (US_H / US_W); // plane depth
  const f = Math.max(w, h) * 1.45; // focal length: larger = flatter perspective
  const proj = (u: number, v: number): Pt => {
    // u, v in [-0.5, 0.5]: v < 0 is the far (north) edge
    const X = u * W;
    const Y = v * D * Math.cos(tilt);
    const z = v * D * Math.sin(tilt); // positive = nearer the viewer
    const s = f / (f - z);
    return [cx + X * s, cy + Y * s];
  };
  const fromMap = ([x, y]: Pt) => proj(x / US_W - 0.5, y / US_H - 0.5);
  const path = (rings: Pt[][], close: boolean, dy = 0) =>
    rings
      .map((r) => r.map((p, i) => {
        const [x, y] = fromMap(p);
        return `${i ? "L" : "M"}${x.toFixed(1)} ${(y + dy).toFixed(1)}`;
      }).join("") + (close ? "Z" : ""))
      .join("");
  const layers = o.layers ?? 4;
  const gap = o.layerGap ?? 5;
  const grid: string[] = [];
  for (let i = 0; i <= 20; i++) {
    const t = -0.5 + i / 20;
    const [ax, ay] = proj(t, -0.5);
    const [bx, by] = proj(t, 0.5);
    grid.push(`M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`);
  }
  for (let j = 0; j <= 12; j++) {
    const t = -0.5 + j / 12;
    const [ax, ay] = proj(-0.5, t);
    const [bx, by] = proj(0.5, t);
    grid.push(`M${ax.toFixed(1)} ${ay.toFixed(1)}L${bx.toFixed(1)} ${by.toFixed(1)}`);
  }
  const [hx1, hy] = proj(-0.5, -0.5);
  const [hx2] = proj(0.5, -0.5);
  return {
    outline: path(OUTLINE, true),
    depth: Array.from({ length: layers }, (_, k) => path(OUTLINE, true, (k + 1) * gap)),
    borders: path(BORDERS, false),
    grid: grid.join(""),
    horizon: { x1: hx1, x2: hx2, y: hy },
  };
}
