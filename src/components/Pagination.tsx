'use client';

import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';

export function paginateSlice<T>(
  items: T[],
  page: number,
  pageSize: number
): {
  paged: T[];
  safePage: number;
  totalPages: number;
  start: number;
  end: number;
} {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * safeSize;
  const end = Math.min(items.length, start + safeSize);
  return {
    paged: items.slice(start, end),
    safePage,
    totalPages,
    start,
    end,
  };
}

interface PaginationBarProps {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
  compact?: boolean;
  className?: string;
}

export function PaginationBar({
  page,
  pageSize,
  totalItems,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions,
  compact = false,
  className = '',
}: PaginationBarProps) {
  const minOpt = pageSizeOptions && pageSizeOptions.length > 0 ? Math.min(...pageSizeOptions) : pageSize;
  if (totalItems === 0 || (totalItems <= pageSize && totalItems <= minOpt)) {
    return null;
  }

  const totalPages = Math.max(1, Math.ceil(totalItems / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const from = (safePage - 1) * pageSize + 1;
  const to = Math.min(totalItems, safePage * pageSize);

  const visiblePageNums: number[] = [];
  const half = compact ? 1 : 2;
  const startP = Math.max(1, safePage - half);
  const endP = Math.min(totalPages, safePage + half);
  for (let p = startP; p <= endP; p++) visiblePageNums.push(p);

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-950/80 border-t border-slate-800 text-xs ${className}`}
    >
      <div className="flex items-center gap-2.5 text-[11px] text-slate-400">
        <span>
          Mostrando <strong className="text-slate-200 font-mono">{from}–{to}</strong> de{' '}
          <strong className="text-amber-400 font-mono">{totalItems}</strong>
        </span>
        {onPageSizeChange && pageSizeOptions && pageSizeOptions.length > 0 && (
          <label className="flex items-center gap-1">
            <span className="hidden sm:inline text-slate-500">· Ver:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                onPageSizeChange(Number(e.target.value));
                onPageChange(1);
              }}
              className="bg-slate-900 border border-slate-700 rounded-lg px-1.5 py-0.5 text-[11px] text-slate-200 font-mono outline-none focus:border-amber-500"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}/pág
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1">
          {!compact && (
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => onPageChange(1)}
              className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-35 disabled:cursor-not-allowed"
              title="Primera página"
            >
              <ChevronsLeft className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-35 disabled:cursor-not-allowed"
            title="Página anterior"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>

          {visiblePageNums.map((num) => (
            <button
              key={num}
              type="button"
              onClick={() => onPageChange(num)}
              className={`min-w-[28px] h-7 px-2 rounded-lg text-[11px] font-mono font-bold transition-all ${
                num === safePage
                  ? 'bg-amber-500 text-slate-950 shadow'
                  : 'bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800'
              }`}
            >
              {num}
            </button>
          ))}

          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-35 disabled:cursor-not-allowed"
            title="Página siguiente"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          {!compact && (
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => onPageChange(totalPages)}
              className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 disabled:opacity-35 disabled:cursor-not-allowed"
              title="Última página"
            >
              <ChevronsRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
