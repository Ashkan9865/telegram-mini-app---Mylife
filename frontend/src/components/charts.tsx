import React from "react";

// Light hand-drawn SVG charts (phase13) — no chart library, tiny + fast.
export interface ChartPoint { label: string; value: number | null }

const PRIMARY = "#BF177F";
function finite(points: ChartPoint[]) {
  return points.map((p, i) => ({ ...p, i })).filter((p) => p.value !== null && Number.isFinite(p.value)) as { label: string; value: number; i: number }[];
}

export function Sparkline({ points, height = 44, color = PRIMARY, format }: {
  points: ChartPoint[]; height?: number; color?: string; format?: (v: number) => string;
}) {
  const pts = finite(points);
  if (pts.length === 0) return <p className="text-[11px] text-zinc-400 py-2">داده‌ای برای نمودار نیست.</p>;
  const W = 280, H = height, pad = 6;
  const vals = pts.map((p) => p.value);
  let min = Math.min(...vals, 0), max = Math.max(...vals, 0);
  if (min === max) { min -= 1; max += 1; }
  const x = (i: number) => pad + (points.length <= 1 ? (W - pad * 2) / 2 : (i / (points.length - 1)) * (W - pad * 2));
  const y = (v: number) => H - pad - ((v - min) / (max - min)) * (H - pad * 2);
  const line = pts.map((p) => `${x(p.i)},${y(p.value)}`).join(" ");
  const area = `${x(pts[0]!.i)},${y(Math.max(min, 0))} ${line} ${x(pts[pts.length - 1]!.i)},${y(Math.max(min, 0))}`;
  const last = pts[pts.length - 1]!;
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }} role="img"
        aria-label={`نمودار روند؛ آخرین مقدار ${format ? format(last.value) : last.value}`}>
        {min < 0 && max > 0 && <line x1={pad} x2={W - pad} y1={y(0)} y2={y(0)} stroke="rgba(255,255,255,.18)" strokeDasharray="3 3" />}
        <polygon points={area} fill={color} opacity="0.16" />
        <polyline points={line} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
        {pts.map((p) => <circle key={p.i} cx={x(p.i)} cy={y(p.value)} r="2.6" fill={color}><title>{p.label}: {format ? format(p.value) : p.value}</title></circle>)}
      </svg>
      <figcaption className="flex justify-between text-[10px] text-zinc-400 tabular-nums">
        <span>{points[0]?.label}</span><span dir="ltr">{format ? format(last.value) : last.value}</span><span>{points[points.length - 1]?.label}</span>
      </figcaption>
    </figure>
  );
}

export function BarChart({ points, height = 72, color = PRIMARY, format }: {
  points: ChartPoint[]; height?: number; color?: string; format?: (v: number) => string;
}) {
  const pts = finite(points);
  if (pts.length === 0) return <p className="text-[11px] text-zinc-400 py-2">داده‌ای برای نمودار نیست.</p>;
  const W = 280, H = height, pad = 6;
  const vals = pts.map((p) => p.value);
  let min = Math.min(...vals, 0), max = Math.max(...vals, 0);
  if (min === max) { min -= 1; max += 1; }
  const slot = (W - pad * 2) / Math.max(points.length, 1);
  const y = (v: number) => pad + ((max - v) / (max - min)) * (H - pad * 2);
  const zero = y(0);
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ height }} role="img" aria-label="نمودار میله‌ای">
        <line x1={pad} x2={W - pad} y1={zero} y2={zero} stroke="rgba(255,255,255,.18)" />
        {points.map((p, i) => {
          if (p.value === null || !Number.isFinite(p.value)) return null;
          const top = Math.min(y(p.value), zero), h = Math.max(2, Math.abs(y(p.value) - zero));
          return <rect key={i} x={pad + i * slot + slot * 0.18} y={top} width={slot * 0.64} height={h} rx="3"
            fill={p.value < 0 ? "#F04438" : color} opacity="0.9"><title>{p.label}: {format ? format(p.value) : p.value}</title></rect>;
        })}
      </svg>
      <figcaption className="flex justify-between text-[10px] text-zinc-400">
        <span>{points[0]?.label}</span><span>{points[points.length - 1]?.label}</span>
      </figcaption>
    </figure>
  );
}

export function MiniTrend({ title, points, format, color }: { title: string; points: ChartPoint[]; format?: (v: number) => string; color?: string }) {
  return (
    <div className="glass-row rounded-2xl p-2.5 min-w-0">
      <div className="text-[11px] font-semibold text-zinc-300 mb-1">{title}</div>
      <Sparkline points={points} height={40} format={format} color={color} />
    </div>
  );
}
