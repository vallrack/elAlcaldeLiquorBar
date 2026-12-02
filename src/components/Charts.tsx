'use client';

import React, { useEffect, useRef, useState } from 'react';
import { TrendingUp, TrendingDown, Minus } from 'lucide-react';

// ─── BarChart ────────────────────────────────────────────────────────────────

export interface BarChartItem {
  label: string;
  value: number;
  color?: string;
}

interface BarChartProps {
  items: BarChartItem[];
  formatValue?: (v: number) => string;
  maxBars?: number;
}

export function BarChart({ items, formatValue, maxBars = 10 }: BarChartProps) {
  const visible = items.slice(0, maxBars);
  const max = Math.max(...visible.map((i) => i.value), 1);

  return (
    <div className="space-y-2.5 w-full">
      {visible.map((item, idx) => {
        const pct = (item.value / max) * 100;
        return (
          <div key={idx} className="flex items-center gap-2 sm:gap-3 group">
            <span className="text-[11px] sm:text-xs text-slate-400 w-20 sm:w-28 truncate shrink-0 text-right">
              {item.label}
            </span>
            <div className="flex-1 min-w-0 relative h-5 sm:h-6 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-700 ease-out"
                style={{
                  width: `${pct}%`,
                  background: item.color ?? 'linear-gradient(90deg, #d97706, #f59e0b)',
                }}
              />
            </div>
            <span className="text-[11px] sm:text-xs font-mono font-bold text-amber-400 w-16 sm:w-24 text-right shrink-0">
              {formatValue ? formatValue(item.value) : item.value.toLocaleString('es-CO')}
            </span>
          </div>
        );
      })}
      {items.length === 0 && (
        <p className="text-xs text-slate-500 text-center py-6">Sin datos</p>
      )}
    </div>
  );
}

// ─── MiniLineChart ───────────────────────────────────────────────────────────

export interface LinePoint {
  label: string;
  value: number;
}

interface MiniLineChartProps {
  points: LinePoint[];
  height?: number;
  color?: string;
  formatValue?: (v: number) => string;
}

export function MiniLineChart({
  points,
  height = 120,
  color = '#f59e0b',
  formatValue,
}: MiniLineChartProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(600);
  const [animated, setAnimated] = useState(false);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const e of entries) setWidth(e.contentRect.width);
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setAnimated(true), 100);
    return () => clearTimeout(t);
  }, [points]);

  if (!points.length) {
    return (
      <div
        className="flex items-center justify-center text-slate-500 text-xs bg-slate-800/50 rounded-xl"
        style={{ height }}
      >
        Sin datos para mostrar
      </div>
    );
  }

  const pad = { top: 10, right: 12, bottom: 30, left: 10 };
  const innerW = Math.max(width - pad.left - pad.right, 1);
  const innerH = height - pad.top - pad.bottom;

  const values = points.map((p) => p.value);
  const minV = Math.min(...values);
  const maxV = Math.max(...values, minV + 1);

  const xScale = (i: number) => (points.length <= 1 ? innerW / 2 : (i / (points.length - 1)) * innerW);
  const yScale = (v: number) => innerH - ((v - minV) / (maxV - minV)) * innerH;

  const polylinePoints = points
    .map((p, i) => `${pad.left + xScale(i)},${pad.top + yScale(p.value)}`)
    .join(' ');

  // Fill area
  const areaPoints =
    `${pad.left + xScale(0)},${pad.top + innerH} ` +
    points.map((p, i) => `${pad.left + xScale(i)},${pad.top + yScale(p.value)}`).join(' ') +
    ` ${pad.left + xScale(points.length - 1)},${pad.top + innerH}`;

  // Total path length estimation for animation
  const pathLen = points.length * (innerW / (points.length || 1));

  // Show only some x-axis labels to avoid crowding
  const labelStep = Math.max(1, Math.ceil(points.length / 7));

  return (
    <svg
      ref={svgRef}
      width="100%"
      height={height}
      style={{ overflow: 'visible' }}
    >
      <defs>
        <linearGradient id={`area-grad-${color.replace('#', '')}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.25" />
          <stop offset="100%" stopColor={color} stopOpacity="0.0" />
        </linearGradient>
      </defs>

      {/* Area fill */}
      <polygon
        points={areaPoints}
        fill={`url(#area-grad-${color.replace('#', '')})`}
      />

      {/* Grid lines */}
      {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
        const y = pad.top + innerH * frac;
        return (
          <line
            key={frac}
            x1={pad.left}
            x2={pad.left + innerW}
            y1={y}
            y2={y}
            stroke="#334155"
            strokeWidth="0.5"
            strokeDasharray="3 3"
          />
        );
      })}

      {/* Line */}
      <polyline
        points={polylinePoints}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
        style={{
          strokeDasharray: pathLen * 3,
          strokeDashoffset: animated ? 0 : pathLen * 3,
          transition: 'stroke-dashoffset 1.2s ease-out',
        }}
      />

      {/* Dots + tooltips */}
      {points.map((p, i) => (
        <g key={i}>
          <circle
            cx={pad.left + xScale(i)}
            cy={pad.top + yScale(p.value)}
            r="3"
            fill={color}
            stroke="#0f172a"
            strokeWidth="1.5"
          />
        </g>
      ))}

      {/* X-axis labels */}
      {points.map((p, i) => {
        if (i % labelStep !== 0 && i !== points.length - 1) return null;
        return (
          <text
            key={i}
            x={pad.left + xScale(i)}
            y={height - 6}
            textAnchor="middle"
            fontSize="9"
            fill="#64748b"
          >
            {p.label}
          </text>
        );
      })}
    </svg>
  );
}

// ─── DonutChart ──────────────────────────────────────────────────────────────

export interface DonutSegment {
  label: string;
  value: number;
  color: string;
}

interface DonutChartProps {
  segments: DonutSegment[];
  size?: number;
  formatValue?: (v: number) => string;
}

export function DonutChart({ segments, size = 140, formatValue }: DonutChartProps) {
  const total = segments.reduce((s, seg) => s + seg.value, 0);
  if (total === 0) {
    return (
      <div className="flex items-center justify-center text-slate-500 text-xs py-8">
        Sin datos
      </div>
    );
  }

  // Build conic-gradient stops
  let cumulative = 0;
  const stops: string[] = [];
  segments.forEach((seg) => {
    const pct = (seg.value / total) * 100;
    stops.push(`${seg.color} ${cumulative}% ${cumulative + pct}%`);
    cumulative += pct;
  });
  const gradient = `conic-gradient(${stops.join(', ')})`;

  return (
    <div className="flex flex-col sm:flex-row items-center gap-6">
      {/* Donut */}
      <div
        className="shrink-0 rounded-full relative"
        style={{
          width: size,
          height: size,
          background: gradient,
        }}
      >
        {/* Hole */}
        <div
          className="absolute inset-0 m-auto rounded-full bg-slate-900 flex items-center justify-center"
          style={{ width: size * 0.58, height: size * 0.58 }}
        >
          <div className="text-center">
            <p className="text-[10px] text-slate-500 leading-tight">Total</p>
            <p className="text-xs font-black text-amber-400 leading-tight">
              {formatValue ? formatValue(total) : total.toLocaleString('es-CO')}
            </p>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex-1 space-y-2 min-w-0 w-full">
        {segments.map((seg, i) => {
          const pct = ((seg.value / total) * 100).toFixed(1);
          return (
            <div key={i} className="flex items-center gap-2 min-w-0">
              <div
                className="w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ background: seg.color }}
              />
              <span className="text-xs text-slate-400 flex-1 truncate">{seg.label}</span>
              <span className="text-xs font-mono font-bold text-amber-400 shrink-0">
                {formatValue ? formatValue(seg.value) : seg.value.toLocaleString('es-CO')}
              </span>
              <span className="text-[10px] text-slate-500 w-10 text-right shrink-0">{pct}%</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── StatCard ────────────────────────────────────────────────────────────────

interface StatCardProps {
  icon: React.ReactNode;
  label: string;
  value: string | number;
  trend?: number; // positive = up, negative = down, 0 = neutral
  trendLabel?: string;
  accent?: string; // tailwind color class for the icon bg
}

export function StatCard({ icon, label, value, trend, trendLabel, accent = 'bg-amber-500/10' }: StatCardProps) {
  return (
    <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col gap-3 hover:border-slate-700 transition-colors">
      <div className="flex items-start justify-between gap-2">
        <div className={`w-9 h-9 rounded-xl ${accent} flex items-center justify-center shrink-0`}>
          {icon}
        </div>
        {trend !== undefined && (
          <div
            className={`flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full ${
              trend > 0
                ? 'text-emerald-400 bg-emerald-500/10'
                : trend < 0
                ? 'text-rose-400 bg-rose-500/10'
                : 'text-slate-400 bg-slate-800'
            }`}
          >
            {trend > 0 ? (
              <TrendingUp className="w-3 h-3" />
            ) : trend < 0 ? (
              <TrendingDown className="w-3 h-3" />
            ) : (
              <Minus className="w-3 h-3" />
            )}
            {trendLabel ?? `${Math.abs(trend)}%`}
          </div>
        )}
      </div>
      <div>
        <p className="text-xs text-slate-400 font-medium leading-tight">{label}</p>
        <p className="text-xl font-black text-amber-400 leading-tight mt-0.5 truncate">{value}</p>
      </div>
    </div>
  );
}
