import { isNum } from "@/lib/format";
import type { TSPoint } from "@/lib/types";

/** Tiny area sparkline from persisted points (nulls skipped, never filled). */
export function Sparkline({ points, color, height = 34, zero = false, label }: {
  points: Pick<TSPoint, "date" | "value">[] | undefined;
  color: string;
  height?: number;
  zero?: boolean;
  label: string;
}) {
  const pts = (points ?? []).filter((p) => isNum(p.value)) as { date: string; value: number }[];
  if (pts.length < 2) return <div style={{ height }} className="font-mono text-[10px] text-slate-600">no history</div>;
  const step = Math.max(1, Math.ceil(pts.length / 140));
  const s = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  const W = 160;
  const H = height;
  let lo = Math.min(...s.map((p) => p.value));
  let hi = Math.max(...s.map((p) => p.value));
  if (zero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  const span = hi - lo || 1;
  const x = (i: number) => (i / (s.length - 1)) * (W - 4) + 2;
  const y = (v: number) => H - 3 - ((v - lo) / span) * (H - 6);
  const line = s.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const gid = `sg-${label.replace(/[^a-z0-9]/gi, "")}`;
  const last = s[s.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block w-full" style={{ height }} role="img"
      aria-label={`${label}: ${s[0].date} to ${last.date}`}>
      <defs>
        <linearGradient id={gid} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.35" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      {zero && lo < 0 && hi > 0 && <line x1="0" x2={W} y1={y(0)} y2={y(0)} stroke="rgba(148,163,184,0.25)" strokeDasharray="2 3" />}
      <path d={`${line} L${x(s.length - 1)},${H} L${x(0)},${H} Z`} fill={`url(#${gid})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
      <circle cx={x(s.length - 1)} cy={y(last.value)} r="2.4" fill={color} />
    </svg>
  );
}
