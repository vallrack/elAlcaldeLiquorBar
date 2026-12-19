'use client';

import React, { useEffect, useRef, useState } from 'react';
import { TrendingUp, TrendingDown, Minus } from 'lucide-react';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatCompactAxis(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) {
    const m = v / 1_000_000;
    return `$${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (abs >= 1_000) {
    const k = v / 1_000;
    return `$${Number.isInteger(k) ? k : k.toFixed(0)}k`;
  }
  return `$${Math.round(v)}`;
}

function getNiceMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 1000;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const fraction = rawMax / magnitude;
  if (fraction <= 1) return 1 * magnitude;
  if (fraction <= 2) return 2 * magnitude;
  if (fraction <= 2.5) return 2.5 * magnitude;
  if (fraction <= 5) return 5 * magnitude;
  if (fraction <= 7.5) return 7.5 * magnitude;
  return 10 * magnitude;
}

// ─── BarChart (Horizontal) ───────────────────────────────────────────────────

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
        const pct = Math.max(0, (item.value / max) * 100);
        return (
          <div key={idx} className="flex items-center gap-2 sm:gap-3 group" title={`${item.label}: ${formatValue ? formatValue(item.value) : item.value.toLocaleString('es-CO')}`}>
            <span className="text-[11px] sm:text-xs text-slate-300 w-28 sm:w-44 truncate shrink-0 text-right group-hover:text-amber-300 transition-colors">
              {item.label}
            </span>
            <div className="flex-1 min-w-0 relative h-5 sm:h-6 bg-slate-800/90 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-500 ease-out"
                style={{
                  width: item.value > 0 ? `${Math.max(pct, 2)}%` : '0%',
                  background: item.color ?? 'linear-gradient(90deg, #d97706, #f59e0b)',
                }}
              />
            </div>
            <span className="text-[11px] sm:text-xs font-mono font-bold text-amber-400 w-20 sm:w-28 text-right shrink-0">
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

// ─── Shared Series Point Type ────────────────────────────────────────────────

export interface LinePoint {
  label: string;
  value: number;
  fullLabel?: string;
  count?: number;
}

// ─── MiniLineChart (Fixed Y-axis, zero baseline, hover tooltip, no clipping) ─

interface MiniLineChartProps {
  points: LinePoint[];
  height?: number;
  color?: string;
  formatValue?: (v: number) => string;
}

export function MiniLineChart({
  points,
  height = 220,
  color = '#f59e0b',
  formatValue,
}: MiniLineChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(240, Math.round(el.clientWidth));
      setWidth(next);
    };
    update();
    const obs = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.contentRect.width > 0) {
          setWidth(Math.max(240, Math.round(e.contentRect.width)));
        }
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  if (!points.length) {
    return (
      <div
        className="flex items-center justify-center text-slate-500 text-xs bg-slate-800/40 rounded-xl border border-slate-800"
        style={{ height }}
      >
        Sin datos para mostrar en este rango
      </div>
    );
  }

  const fmtVal = (v: number) => (formatValue ? formatValue(v) : v.toLocaleString('es-CO'));
  const rawMax = Math.max(...points.map((p) => Number(p.value) || 0), 0);
  const niceMax = rawMax === 0 ? 1000 : getNiceMax(rawMax);
  const allZero = rawMax === 0;

  const pad = { top: 18, right: 16, bottom: 38, left: 56 };
  const innerW = Math.max(width - pad.left - pad.right, 10);
  const innerH = Math.max(height - pad.top - pad.bottom, 40);

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const yScale = (v: number) => innerH - (Math.max(0, v) / niceMax) * innerH;
  const xScale = (i: number) =>
    points.length <= 1 ? innerW / 2 : (i / (points.length - 1)) * innerW;

  const lineCoords = points.map((p, i) => ({
    x: pad.left + xScale(i),
    y: pad.top + yScale(Number(p.value) || 0),
  }));

  const polylinePoints = lineCoords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPoints =
    points.length > 1
      ? `${lineCoords[0].x.toFixed(1)},${(pad.top + innerH).toFixed(1)} ` +
        polylinePoints +
        ` ${lineCoords[lineCoords.length - 1].x.toFixed(1)},${(pad.top + innerH).toFixed(1)}`
      : '';

  const maxLabels = width < 420 ? 5 : width < 640 ? 7 : 10;
  const labelStep = Math.max(1, Math.ceil(points.length / maxLabels));
  const gradId = `area-grad-${color.replace('#', '')}`;

  const activePoint = hoverIdx !== null ? points[hoverIdx] : null;
  const activeCoord = hoverIdx !== null ? lineCoords[hoverIdx] : null;

  return (
    <div ref={wrapRef} className="relative w-full select-none" onMouseLeave={() => setHoverIdx(null)}>
      <svg
        width="100%"
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Grid lines & Y-axis labels */}
        {ticks.map((frac) => {
          const val = niceMax * frac;
          const y = pad.top + innerH - frac * innerH;
          return (
            <g key={frac}>
              <line
                x1={pad.left}
                x2={pad.left + innerW}
                y1={y}
                y2={y}
                stroke={frac === 0 ? '#475569' : '#334155'}
                strokeWidth={frac === 0 ? '1' : '0.6'}
                strokeDasharray={frac === 0 ? undefined : '3 3'}
              />
              <text
                x={pad.left - 8}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="#94a3b8"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {allZero && frac > 0 ? '' : formatCompactAxis(val)}
              </text>
            </g>
          );
        })}

        {/* Single-point fallback column so 1 shift/day looks clear instead of a floating dot */}
        {points.length === 1 ? (
          <g>
            <rect
              x={pad.left + innerW / 2 - Math.min(36, innerW * 0.2)}
              y={lineCoords[0].y}
              width={Math.min(72, innerW * 0.4)}
              height={Math.max(2, pad.top + innerH - lineCoords[0].y)}
              rx={6}
              fill={color}
              fillOpacity={0.85}
            />
            <text
              x={pad.left + innerW / 2}
              y={Math.max(12, lineCoords[0].y - 6)}
              textAnchor="middle"
              fontSize="10"
              fontWeight="700"
              fill="#fbbf24"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
            >
              {fmtVal(points[0].value)}
            </text>
          </g>
        ) : (
          <>
            {/* Area fill */}
            <polygon points={areaPoints} fill={`url(#${gradId})`} />

            {/* Crisp unclipped line */}
            <polyline
              points={polylinePoints}
              fill="none"
              stroke={color}
              strokeWidth="2.4"
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </>
        )}

        {/* Active hover crosshair */}
        {activeCoord && (
          <line
            x1={activeCoord.x}
            x2={activeCoord.x}
            y1={pad.top}
            y2={pad.top + innerH}
            stroke={color}
            strokeWidth="1"
            strokeOpacity="0.45"
            strokeDasharray="3 3"
          />
        )}

        {/* Dots + invisible wide hit targets */}
        {points.map((p, i) => {
          const isActive = hoverIdx === i;
          const c = lineCoords[i];
          const showDot = points.length <= 36 || isActive || p.value > 0;
          const hitW =
            points.length <= 1 ? innerW : Math.max(8, innerW / Math.max(1, points.length - 1));
          return (
            <g
              key={i}
              onMouseEnter={() => setHoverIdx(i)}
              onClick={() => setHoverIdx(i === hoverIdx ? null : i)}
              className="cursor-pointer"
            >
              <rect
                x={c.x - hitW / 2}
                y={pad.top}
                width={hitW}
                height={innerH + pad.bottom}
                fill="transparent"
              />
              {showDot && (
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isActive ? 5 : points.length > 24 ? 2.5 : 3.5}
                  fill={isActive ? '#fff' : color}
                  stroke={isActive ? color : '#0f172a'}
                  strokeWidth={isActive ? 2.5 : 1.5}
                />
              )}
            </g>
          );
        })}

        {/* X-axis labels */}
        {points.map((p, i) => {
          const isFirst = i === 0;
          const isLast = i === points.length - 1;
          const show = points.length <= maxLabels || isFirst || isLast || i % labelStep === 0;
          if (!show) return null;
          // Evitar choque con el último label
          if (!isLast && points.length > maxLabels && points.length - 1 - i < Math.ceil(labelStep * 0.55)) {
            return null;
          }
          return (
            <text
              key={i}
              x={lineCoords[i].x}
              y={height - 12}
              textAnchor={isFirst && points.length > 1 ? 'start' : isLast && points.length > 1 ? 'end' : 'middle'}
              fontSize="10"
              fill={hoverIdx === i ? '#f8fafc' : '#94a3b8'}
              fontWeight={hoverIdx === i ? '700' : '400'}
            >
              {p.label}
            </text>
          );
        })}
      </svg>

      {allZero && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-6">
          <span className="px-3 py-1 rounded-full bg-slate-900/90 border border-slate-700 text-[11px] text-slate-400">
            Sin ventas registradas en este rango ($0)
          </span>
        </div>
      )}

      {activePoint && activeCoord && (
        <div
          className="pointer-events-none absolute z-20 -translate-y-full rounded-xl border border-amber-500/40 bg-slate-950/95 px-3 py-1.5 shadow-xl text-xs whitespace-nowrap"
          style={{
            left: Math.min(Math.max(activeCoord.x, 70), Math.max(70, width - 70)),
            top: Math.max(activeCoord.y - 10, 44),
            transform: 'translate(-50%, -100%)',
          }}
        >
          <p className="text-[10px] font-semibold text-slate-400">{activePoint.fullLabel ?? activePoint.label}</p>
          <p className="font-mono font-black text-amber-400">{fmtVal(activePoint.value)}</p>
          {activePoint.count !== undefined && (
            <p className="text-[10px] text-emerald-400">{activePoint.count} venta(s)</p>
          )}
        </div>
      )}
    </div>
  );
}

// ─── ColumnChart (Vertical bars with Y-axis & hover tooltip) ────────────────

interface ColumnChartProps {
  points: LinePoint[];
  height?: number;
  color?: string;
  formatValue?: (v: number) => string;
}

export function ColumnChart({
  points,
  height = 220,
  color = '#f59e0b',
  formatValue,
}: ColumnChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => setWidth(Math.max(240, Math.round(el.clientWidth)));
    update();
    const obs = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.contentRect.width > 0) setWidth(Math.max(240, Math.round(e.contentRect.width)));
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  if (!points.length) {
    return (
      <div
        className="flex items-center justify-center text-slate-500 text-xs bg-slate-800/40 rounded-xl border border-slate-800"
        style={{ height }}
      >
        Sin datos para mostrar en este rango
      </div>
    );
  }

  const fmtVal = (v: number) => (formatValue ? formatValue(v) : v.toLocaleString('es-CO'));
  const rawMax = Math.max(...points.map((p) => Number(p.value) || 0), 0);
  const niceMax = rawMax === 0 ? 1000 : getNiceMax(rawMax);
  const allZero = rawMax === 0;

  const pad = { top: 22, right: 14, bottom: 40, left: 56 };
  const innerW = Math.max(width - pad.left - pad.right, 10);
  const innerH = Math.max(height - pad.top - pad.bottom, 40);

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const slotW = innerW / points.length;
  const barW = Math.min(48, Math.max(4, slotW * 0.66));
  const maxLabels = width < 420 ? 5 : width < 640 ? 7 : 12;
  const labelStep = Math.max(1, Math.ceil(points.length / maxLabels));
  const showTopValues = points.length <= 12 && width >= 420;

  const activePoint = hoverIdx !== null ? points[hoverIdx] : null;
  const activeCenterX = hoverIdx !== null ? pad.left + slotW * hoverIdx + slotW / 2 : 0;
  const activeBarH =
    activePoint && niceMax > 0 ? (Math.max(0, activePoint.value) / niceMax) * innerH : 0;
  const activeY = pad.top + innerH - activeBarH;

  return (
    <div ref={wrapRef} className="relative w-full select-none" onMouseLeave={() => setHoverIdx(null)}>
      <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} className="block">
        <defs>
          <linearGradient id={`col-grad-${color.replace('#', '')}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="1" />
            <stop offset="100%" stopColor={color} stopOpacity="0.45" />
          </linearGradient>
        </defs>

        {ticks.map((frac) => {
          const val = niceMax * frac;
          const y = pad.top + innerH - frac * innerH;
          return (
            <g key={frac}>
              <line
                x1={pad.left}
                x2={pad.left + innerW}
                y1={y}
                y2={y}
                stroke={frac === 0 ? '#475569' : '#334155'}
                strokeWidth={frac === 0 ? '1' : '0.6'}
                strokeDasharray={frac === 0 ? undefined : '3 3'}
              />
              <text
                x={pad.left - 8}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="#94a3b8"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {allZero && frac > 0 ? '' : formatCompactAxis(val)}
              </text>
            </g>
          );
        })}

        {points.map((p, i) => {
          const val = Math.max(0, Number(p.value) || 0);
          const barH = val > 0 ? Math.max(3, (val / niceMax) * innerH) : 0;
          const cx = pad.left + slotW * i + slotW / 2;
          const x = cx - barW / 2;
          const y = pad.top + innerH - barH;
          const isActive = hoverIdx === i;

          const isFirst = i === 0;
          const isLast = i === points.length - 1;
          const showLabel = points.length <= maxLabels || isFirst || isLast || i % labelStep === 0;
          const avoidLastCollision =
            !isLast &&
            points.length > maxLabels &&
            points.length - 1 - i < Math.ceil(labelStep * 0.55);

          return (
            <g
              key={i}
              onMouseEnter={() => setHoverIdx(i)}
              onClick={() => setHoverIdx(i === hoverIdx ? null : i)}
              className="cursor-pointer"
            >
              <rect
                x={pad.left + slotW * i}
                y={pad.top}
                width={slotW}
                height={innerH + pad.bottom}
                fill={isActive ? 'rgba(245, 158, 11, 0.08)' : 'transparent'}
              />
              {barH > 0 && (
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={Math.min(5, barW / 2)}
                  fill={`url(#col-grad-${color.replace('#', '')})`}
                  opacity={hoverIdx === null || isActive ? 1 : 0.45}
                />
              )}
              {showTopValues && val > 0 && (
                <text
                  x={cx}
                  y={Math.max(12, y - 5)}
                  textAnchor="middle"
                  fontSize="9"
                  fill={isActive ? '#fef3c7' : '#cbd5e1'}
                  fontWeight="700"
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  {formatCompactAxis(val)}
                </text>
              )}
              {showLabel && !avoidLastCollision && (
                <text
                  x={cx}
                  y={height - 12}
                  textAnchor="middle"
                  fontSize="10"
                  fill={isActive ? '#f8fafc' : '#94a3b8'}
                  fontWeight={isActive ? '700' : '400'}
                >
                  {p.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {allZero && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-6">
          <span className="px-3 py-1 rounded-full bg-slate-900/90 border border-slate-700 text-[11px] text-slate-400">
            Sin ventas registradas en este rango ($0)
          </span>
        </div>
      )}

      {activePoint && (
        <div
          className="pointer-events-none absolute z-20 rounded-xl border border-amber-500/40 bg-slate-950/95 px-3 py-1.5 shadow-xl text-xs whitespace-nowrap"
          style={{
            left: Math.min(Math.max(activeCenterX, 70), Math.max(70, width - 70)),
            top: Math.max(activeY - 8, 44),
            transform: 'translate(-50%, -100%)',
          }}
        >
          <p className="text-[10px] font-semibold text-slate-400">
            {activePoint.fullLabel ?? activePoint.label}
          </p>
          <p className="font-mono font-black text-amber-400">{fmtVal(activePoint.value)}</p>
          {activePoint.count !== undefined && (
            <p className="text-[10px] text-emerald-400">{activePoint.count} venta(s)</p>
          )}
        </div>
      )}
    </div>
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
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const positiveSegments = segments.filter((s) => Number(s.value) > 0).sort((a, b) => b.value - a.value);
  const total = positiveSegments.reduce((s, seg) => s + seg.value, 0);

  if (total === 0) {
    return (
      <div className="flex items-center justify-center text-slate-500 text-xs py-8">
        Sin datos
      </div>
    );
  }

  let cumulative = 0;
  const stops: string[] = [];
  positiveSegments.forEach((seg) => {
    const pct = (seg.value / total) * 100;
    stops.push(`${seg.color} ${cumulative}% ${cumulative + pct}%`);
    cumulative += pct;
  });
  const gradient = `conic-gradient(${stops.join(', ')})`;
  const active = activeIdx !== null ? positiveSegments[activeIdx] : null;
  const fmtVal = (v: number) => (formatValue ? formatValue(v) : v.toLocaleString('es-CO'));

  return (
    <div className="flex flex-col sm:flex-row items-center gap-5" onMouseLeave={() => setActiveIdx(null)}>
      <div
        className="shrink-0 rounded-full relative transition-all"
        style={{
          width: size,
          height: size,
          background: gradient,
        }}
      >
        <div
          className="absolute inset-0 m-auto rounded-full bg-slate-900 flex items-center justify-center px-1"
          style={{ width: size * 0.62, height: size * 0.62 }}
        >
          <div className="text-center max-w-full">
            <p className="text-[9px] text-slate-400 leading-tight truncate">
              {active ? active.label : 'Total'}
            </p>
            <p className="text-[11px] font-black font-mono text-amber-400 leading-tight">
              {fmtVal(active ? active.value : total)}
            </p>
            {active && (
              <p className="text-[9px] text-slate-400 leading-tight">
                {((active.value / total) * 100).toFixed(1)}%
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 space-y-1.5 min-w-0 w-full">
        {positiveSegments.map((seg, i) => {
          const pct = ((seg.value / total) * 100).toFixed(1);
          const isActive = activeIdx === i;
          return (
            <div
              key={i}
              onMouseEnter={() => setActiveIdx(i)}
              onClick={() => setActiveIdx(isActive ? null : i)}
              className={`flex items-center gap-2 min-w-0 px-2 py-1 rounded-lg cursor-pointer transition-colors ${
                isActive ? 'bg-slate-800' : 'hover:bg-slate-800/50'
              }`}
            >
              <div
                className="w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ background: seg.color }}
              />
              <span className="text-xs text-slate-300 flex-1 truncate">{seg.label}</span>
              <span className="text-xs font-mono font-bold text-amber-400 shrink-0">
                {fmtVal(seg.value)}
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
  trend?: number;
  trendLabel?: string;
  accent?: string;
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
