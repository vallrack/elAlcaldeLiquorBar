'use client';

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import { BarChart, ColumnChart, MiniLineChart, DonutChart, StatCard, LinePoint } from '@/components/Charts';
import {
  BarChart3,
  ShoppingBag,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Wallet,
  AlertTriangle,
  ShieldAlert,
  Layers,
  Calendar,
  Receipt,
  Ban,
  Trash2,
  CreditCard,
  RefreshCw,
  AlertCircle,
  FileX2,
  Printer,
  Coins,
  Lock,
  History,
  Loader2,
  Users,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  Search,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { printFullCashSessionClose } from '@/lib/printer';
import { PrinterSettingsModal } from '@/components/PrinterSettingsModal';
import { loadPrinterSettings } from '@/lib/printerSettings';
import { expandSalePayments, formatPaymentSummary, PaymentSplitItem } from '@/lib/paymentBreakdown';
import {
  exportSalesAndExpensesExcel,
  exportCashSessionShiftExcel,
} from '@/lib/excelExport';
import {
  getActiveShiftWindow,
  getCashAutoCloseSettings,
  getSessionScheduledCloseInfo,
} from '@/lib/cashAutoClose';
import { PaginationBar, paginateSlice } from '@/components/Pagination';
import {
  buildWaiterLeaderboard,
  WaiterLeaderboardRow,
  WaiterSaleInput,
} from '@/lib/waiterSales';
import {
  hasPermission,
  loadRolePermissionsMap,
  useRolePermissions,
} from '@/lib/permissions';

// ─── Types ──────────────────────────────────────────────────────────────────

interface Profile {
  id: string;
  full_name: string;
  role: string;
}

interface SalesSummary {
  total_sales: number;
  total_revenue: number;
  total_cost: number;
  gross_profit: number;
  total_expenses: number;
  net_cash: number;
  cancelled_count?: number;
  cancelled_total?: number;
  deleted_count?: number;
}

interface TopProduct {
  product_name: string;
  total_qty: number;
  total_revenue: number;
}

interface LowStockItem {
  id: string;
  name: string;
  stock: number;
  min_stock_alert: number;
}

interface AuditDetails {
  invoice?: number | string;
  table?: string;
  subtotal?: number;
  total?: number;
  status_before_delete?: string;
  role?: string;
  actor_name?: string;
  method?: string;
  expected?: number;
  actual?: number;
  diff?: number;
  auto_closed?: boolean;
  auto_close_time?: string;
}

interface AuditEntry {
  id: string;
  user_id?: string | null;
  action: string;
  target_entity: string;
  target_id?: string | null;
  created_at: string;
  reason?: string | null;
  details?: AuditDetails | null;
  profiles?: { full_name: string } | null;
}

interface DailySale {
  date: string; // YYYY-MM-DD
  revenue: number;
  count: number;
}

interface PaymentMethodGroup {
  payment_method: string;
  total: number;
}

interface SaleRow {
  id: string;
  invoice_number: number;
  table_or_reference: string;
  payment_method: string | null;
  payment_breakdown?: PaymentSplitItem[] | null;
  subtotal?: number;
  discount?: number;
  tip_amount?: number;
  total: number;
  status: string;
  cash_session_id?: string | null;
  completed_at: string | null;
  paid_at?: string | null;
  created_at: string;
}

interface PeriodExpenseRow {
  created_at: string;
  category: string;
  description: string;
  amount: number;
  from_cash_drawer: boolean;
  session_id?: string | null;
  profiles?: { full_name: string } | null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const fmt = (n: number) => `$${(n ?? 0).toLocaleString('es-CO')}`;

function toBogotaDateStr(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(d);
}

function getDateRange(preset: string): { from: string; to: string } {
  const now = new Date();
  const toStr = toBogotaDateStr(now);

  if (preset === 'hoy') {
    return { from: toStr, to: toStr };
  }
  if (preset === 'semana') {
    const d = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
    return { from: toBogotaDateStr(d), to: toStr };
  }
  if (preset === 'mes') {
    const [y, m] = toStr.split('-');
    return { from: `${y}-${m}-01`, to: toStr };
  }
  if (preset === 'mes_anterior') {
    const [y, m] = toStr.split('-').map(Number);
    const prevMonth = m === 1 ? 12 : m - 1;
    const prevYear = m === 1 ? y - 1 : y;
    const lastDay = new Date(prevYear, prevMonth, 0).getDate();
    return {
      from: `${prevYear}-${String(prevMonth).padStart(2, '0')}-01`,
      to: `${prevYear}-${String(prevMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  if (preset === 'trimestre') {
    const d = new Date(now.getTime() - 89 * 24 * 60 * 60 * 1000);
    return { from: toBogotaDateStr(d), to: toStr };
  }
  if (preset === 'meses') {
    const [y, m] = toStr.split('-').map(Number);
    const startDt = new Date(Date.UTC(y, m - 6, 1, 12, 0, 0));
    return { from: startDt.toISOString().slice(0, 10), to: toStr };
  }
  if (preset === 'anio') {
    const [y] = toStr.split('-');
    return { from: `${y}-01-01`, to: toStr };
  }
  if (preset === 'anios') {
    return { from: '2020-01-01', to: toStr };
  }
  return { from: toStr, to: toStr };
}

type PeriodGroupMode = 'day' | 'week' | 'month';
type ChartGranularity = 'turno' | 'day' | 'week' | 'month' | 'months' | 'year' | 'years';

function getBogotaParts(d: Date): { y: number; m: number; d: number; h: number; ymd: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const y = get('year');
  const m = get('month');
  const day = get('day');
  const h = get('hour') % 24;
  return {
    y,
    m,
    d: day,
    h,
    ymd: `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

function addDaysToYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

function formatShortDayBogota(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toLocaleDateString('es-CO', {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  });
}

const MONTH_SHORT_ES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function getBogotaWeekRange(ymd: string): { monday: string; sunday: string; label: string } {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return { monday: ymd, sunday: ymd, label: ymd };
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dow = (dt.getUTCDay() + 6) % 7; // 0=Lunes ... 6=Domingo
  const mon = new Date(dt.getTime() - dow * 86_400_000);
  const sun = new Date(mon.getTime() + 6 * 86_400_000);
  const monStr = mon.toISOString().slice(0, 10);
  const sunStr = sun.toISOString().slice(0, 10);
  const fmtShort = (dateObj: Date) =>
    dateObj.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', timeZone: 'UTC' });
  const label = `Sem ${fmtShort(mon)} – ${fmtShort(sun)} ${sun.getUTCFullYear()}`;
  return { monday: monStr, sunday: sunStr, label };
}

function getBogotaMonthInfo(ymd: string): { monthKey: string; label: string } {
  const [y, m] = ymd.split('-').map(Number);
  if (!y || !m) return { monthKey: ymd.slice(0, 7), label: ymd.slice(0, 7) };
  const dt = new Date(Date.UTC(y, m - 1, 15, 12, 0, 0));
  const raw = dt.toLocaleDateString('es-CO', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return {
    monthKey: `${y}-${String(m).padStart(2, '0')}`,
    label: raw.charAt(0).toUpperCase() + raw.slice(1),
  };
}

function generateDateArray(from: string, to: string): string[] {
  const dates: string[] = [];
  const cur = new Date(from + 'T12:00:00Z');
  const end = new Date(to + 'T12:00:00Z');
  while (cur <= end) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return dates;
}

function formatAuditDetails(log: AuditEntry): string {
  const d = log.details;
  if (!d) return '—';
  const parts: string[] = [];
  if (d.invoice) parts.push(`#${d.invoice}`);
  if (d.table) parts.push(d.table);
  if (d.total !== undefined) parts.push(fmt(Number(d.total)));
  else if (d.subtotal !== undefined) parts.push(fmt(Number(d.subtotal)));
  if (d.status_before_delete) parts.push(`(${d.status_before_delete})`);
  if (d.auto_close_time) parts.push(`Corte ${d.auto_close_time}`);
  if (d.method) parts.push(d.method);
  return parts.length > 0 ? parts.join(' · ') : '—';
}

const PAYMENT_LABELS: Record<string, string> = {
  efectivo: 'Efectivo',
  nequi: 'Nequi',
  daviplata: 'Daviplata',
  bancolombia: 'Bancolombia',
  tarjeta: 'Datáfono',
  fiado: 'Fiado',
  mixto: 'Mixto',
};

const PAYMENT_COLORS: Record<string, string> = {
  efectivo: '#10b981',
  nequi: '#38bdf8',
  daviplata: '#a78bfa',
  bancolombia: '#f59e0b',
  tarjeta: '#fb7185',
  fiado: '#ec4899',
  mixto: '#06b6d4',
};

const ACTION_LABELS: Record<string, string> = {
  CANCEL_PENDING_ORDER: 'Comanda Anulada',
  VOID_SALE: 'Factura Anulada',
  DELETE_ORDER: 'Pedido Eliminado',
  COMPLETE_SALE: 'Venta Cobrada',
  CLOSE_CASH_SESSION: 'Cierre de Caja',
  AUTO_CLOSE_CASH_SESSION: 'Cierre Automático Caja',
  ADJUST_INVENTORY: 'Ajuste Inventario',
};

interface CashSessionReport {
  id: string;
  opened_at: string;
  closed_at?: string | null;
  initial_cash: number;
  expected_cash?: number | null;
  actual_cash?: number | null;
  difference?: number | null;
  status: string;
  notes?: string | null;
  auto_closed?: boolean | null;
  profiles?: { full_name: string } | null;
}

// ─── Skeleton ─────────────────────────────────────────────────────────────────

function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse bg-slate-800 rounded-xl ${className}`} />;
}

// ─── Main Page ────────────────────────────────────────────────────────────────

type Preset =
  | 'turno'
  | 'hoy'
  | 'semana'
  | 'mes'
  | 'mes_anterior'
  | 'meses'
  | 'anio'
  | 'anios'
  | 'custom';
type ReportTab = 'resumen' | 'tomadores' | 'cierres' | 'facturas' | 'anulados' | 'auditoria';

interface ExactShiftWindow {
  startIso: string;
  endIso: string;
  label: string;
}

export default function ReportesPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Date range
  const [preset, setPreset] = useState<Preset>('turno');
  const [dateFrom, setDateFrom] = useState(() => getDateRange('hoy').from);
  const [dateTo, setDateTo] = useState(() => getDateRange('hoy').to);
  const [activeShiftWindow, setActiveShiftWindow] = useState<ExactShiftWindow | null>(null);
  const [activeTab, setActiveTab] = useState<ReportTab>('resumen');

  // Data
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [topProducts, setTopProducts] = useState<TopProduct[]>([]);
  const [topMetric, setTopMetric] = useState<'revenue' | 'qty'>('revenue');
  const [lowStock, setLowStock] = useState<LowStockItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [dailySales, setDailySales] = useState<DailySale[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodGroup[]>([]);
  const [periodSales, setPeriodSales] = useState<SaleRow[]>([]);
  const [periodExpenses, setPeriodExpenses] = useState<PeriodExpenseRow[]>([]);
  const [cancelledSales, setCancelledSales] = useState<SaleRow[]>([]);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [fiadosTotal, setFiadosTotal] = useState<number | null>(null);
  const [openCashSessions, setOpenCashSessions] = useState<CashSessionReport[]>([]);
  const [closedCashSessions, setClosedCashSessions] = useState<CashSessionReport[]>([]);
  const [loadingCierres, setLoadingCierres] = useState(false);
  const [printingCierreId, setPrintingCierreId] = useState<string | null>(null);
  const [exportingShiftId, setExportingShiftId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cashierFilter, setCashierFilter] = useState<string>('all');
  const [cashiersList, setCashiersList] = useState<{ id: string; full_name: string }[]>([]);

  // Loading states
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [loadingCharts, setLoadingCharts] = useState(true);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [loadingStock, setLoadingStock] = useState(true);
  const [loadingAudit, setLoadingAudit] = useState(true);
  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [waiterLeaderboard, setWaiterLeaderboard] = useState<WaiterLeaderboardRow[]>([]);
  const [loadingWaiters, setLoadingWaiters] = useState(true);
  const [expandedWaiterId, setExpandedWaiterId] = useState<string | null>(null);
  const [waiterGroupMode, setWaiterGroupMode] = useState<PeriodGroupMode>('day');
  const [waiterDateFilter, setWaiterDateFilter] = useState<string>('ALL');
  const [waiterSearch, setWaiterSearch] = useState('');
  const [waitersPage, setWaitersPage] = useState(1);
  const [waiterPeriodPages, setWaiterPeriodPages] = useState<Record<string, number>>({});
  const [waiterOrderPages, setWaiterOrderPages] = useState<Record<string, number>>({});
  const [openWaiterDates, setOpenWaiterDates] = useState<Record<string, boolean>>({});
  const [chartGranularity, setChartGranularity] = useState<ChartGranularity>('turno');
  const [chartStyle, setChartStyle] = useState<'bar' | 'line'>('bar');
  const [turnoChartView, setTurnoChartView] = useState<'hourly' | 'sessions'>('hourly');
  const [chartSeries, setChartSeries] = useState<LinePoint[]>([]);
  const [chartSubtitle, setChartSubtitle] = useState<string>('');
  const [loadingChartSeries, setLoadingChartSeries] = useState<boolean>(true);
  const [cierresScope, setCierresScope] = useState<'all' | 'period'>('all');
  const chartReqIdRef = useRef(0);
  const [cierresPage, setCierresPage] = useState(1);
  const [facturasPage, setFacturasPage] = useState(1);
  const [facturasPageSize, setFacturasPageSize] = useState(15);
  const [cancelledPage, setCancelledPage] = useState(1);
  const [deletedPage, setDeletedPage] = useState(1);
  const [auditPage, setAuditPage] = useState(1);
  const [printerModalOpen, setPrinterModalOpen] = useState(false);
  const [printerWidthLabel, setPrinterWidthLabel] = useState('58mm');

  useEffect(() => {
    setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    const sync = () => setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    window.addEventListener('alb-printer-settings-changed', sync);
    return () => window.removeEventListener('alb-printer-settings-changed', sync);
  }, []);

  const isAdmin = profile?.role === 'super_admin' || profile?.role === 'admin';
  const { can } = useRolePermissions(profile?.role);
  const canFinancial = can('reportes_financieros');
  const canVoidSale = can('anular_facturas');
  const canDeleteSale = can('eliminar_facturas');
  const canViewWaiters = can('ver_ventas_meseros');
  const canConfigPrinter = can('configurar_impresora');

  // ─── Auth ────────────────────────────────────────────────────────────────

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        router.replace('/login');
        return;
      }
      const { data } = await supabase
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', user.id)
        .single();
      const { map: permMap } = await loadRolePermissionsMap();
      if (!data || !hasPermission(permMap, data.role, 'reportes')) {
        router.replace('/pedidos');
        return;
      }
      setProfile(data);
      if (data.role === 'cajero') {
        setActiveTab(hasPermission(permMap, data.role, 'ver_ventas_meseros') ? 'tomadores' : 'cierres');
      }
      setAuthLoading(false);

      if (['super_admin', 'admin'].includes(data.role)) {
        const { data: profs } = await supabase
          .from('profiles')
          .select('id, full_name')
          .order('full_name');
        if (profs) setCashiersList(profs);
      }
    })();
  }, [router]);

  // ─── Loaders con Fallback Directo y Paginación Completa ───────────────────

  const fetchSalesRowsPaged = useCallback(
    async (startIso: string, bufferIso: string, includeBreakdown = true) => {
      const PAGE_SIZE = 1000;
      const MAX_PAGES = 20;
      const selectCols = includeBreakdown
        ? 'id, invoice_number, table_or_reference, payment_method, payment_breakdown, subtotal, discount, tip_amount, total, status, cash_session_id, completed_at, paid_at, created_at, cashier_id'
        : 'id, invoice_number, table_or_reference, payment_method, subtotal, tip_amount, total, status, cash_session_id, completed_at, paid_at, created_at, cashier_id';

      const collected: (SaleRow & { cashier_id?: string })[] = [];
      let lastError: { message: string } | null = null;

      for (let page = 0; page < MAX_PAGES; page++) {
        const fromIdx = page * PAGE_SIZE;
        const toIdx = fromIdx + PAGE_SIZE - 1;
        const res = await supabase
          .from('sales')
          .select(selectCols)
          .or(`completed_at.gte.${startIso},created_at.gte.${bufferIso}`)
          .order('created_at', { ascending: false })
          .range(fromIdx, toIdx);

        if (res.error) {
          lastError = res.error;
          break;
        }
        const chunk = (res.data ?? []) as unknown as (SaleRow & { cashier_id?: string })[];
        collected.push(...chunk);
        if (chunk.length < PAGE_SIZE) break;
      }

      return { data: collected, error: lastError };
    },
    []
  );

  const loadSalesAndSummary = useCallback(
    async (from: string, to: string, win?: ExactShiftWindow | null) => {
      setLoadingSummary(true);
      setLoadingCharts(true);
      setLoadError(null);

      try {
        // 1) Traer ventas paginadas (sin tope de 1000 filas de PostgREST)
        const startIso = win ? win.startIso : `${from}T00:00:00-05:00`;
        const bufferDate = new Date(from + 'T00:00:00-05:00');
        bufferDate.setDate(bufferDate.getDate() - 3);
        const bufferIso = bufferDate.toISOString();

        let salesRes = await fetchSalesRowsPaged(startIso, bufferIso, true);
        if (salesRes.error) {
          salesRes = await fetchSalesRowsPaged(startIso, bufferIso, false);
        }
        const rawSales = salesRes.data;
        const salesErr = salesRes.error;

        if (salesErr) {
          setLoadError(`Error consultando ventas: ${salesErr.message}`);
        }

        const isPrivileged = profile?.role === 'super_admin' || profile?.role === 'admin';
        const winStartMs = win ? new Date(win.startIso).getTime() : null;
        const winEndMs = win ? new Date(win.endIso).getTime() : null;

        const allSales = ((rawSales ?? []) as (SaleRow & { cashier_id?: string })[]).filter((row) => {
          const ts = row.completed_at ?? row.paid_at ?? row.created_at;
          if (!ts) return false;
          let inRange = false;
          if (winStartMs !== null && winEndMs !== null) {
            const ms = new Date(ts).getTime();
            inRange = ms >= winStartMs && ms <= winEndMs;
          } else {
            const dStr = toBogotaDateStr(new Date(ts));
            inRange = dStr >= from && dStr <= to;
          }
          if (!inRange) return false;
          if (!isPrivileged && profile?.id && row.cashier_id && row.cashier_id !== profile.id) {
            return false;
          }
          return true;
        });

        const completedRows = allSales
          .filter((r) => ['completada', 'paid', 'completed'].includes(String(r.status)))
          .sort(
            (a, b) =>
              new Date(b.completed_at ?? b.paid_at ?? b.created_at).getTime() -
              new Date(a.completed_at ?? a.paid_at ?? a.created_at).getTime()
          );

        const cancelledRows = allSales
          .filter((r) => ['anulada', 'cancelled'].includes(String(r.status)))
          .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

        setPeriodSales([...completedRows, ...cancelledRows].sort(
          (a, b) =>
            new Date(b.completed_at ?? b.paid_at ?? b.created_at).getTime() -
            new Date(a.completed_at ?? a.paid_at ?? a.created_at).getTime()
        ));
        setCancelledSales(cancelledRows);

        // Agrupar ventas por día (zona horaria Bogotá)
        const dateArr = generateDateArray(from, to);
        const byDate: Record<string, { revenue: number; count: number }> = {};
        for (const d of dateArr) byDate[d] = { revenue: 0, count: 0 };
        for (const row of completedRows) {
          const ts = row.completed_at ?? row.paid_at ?? row.created_at;
          const day = toBogotaDateStr(new Date(ts));
          if (byDate[day]) {
            byDate[day].revenue += Number(row.total ?? row.subtotal ?? 0);
            byDate[day].count += 1;
          }
        }
        setDailySales(
          dateArr.map((d) => ({ date: d, revenue: byDate[d].revenue, count: byDate[d].count }))
        );

        // Métodos de pago (desglosando pagos mixtos)
        const pmGroup: Record<string, number> = {};
        for (const row of completedRows) {
          for (const sp of expandSalePayments(row)) {
            pmGroup[sp.method] = (pmGroup[sp.method] ?? 0) + sp.amount;
          }
        }
        setPaymentMethods(
          Object.entries(pmGroup).map(([payment_method, total]) => ({ payment_method, total }))
        );

        // Total fiados activos
        try {
          const { data: fiadoRows } = await supabase
            .from('fiados')
            .select('total_debt')
            .eq('active', true);
          if (fiadoRows) {
            setFiadosTotal(fiadoRows.reduce((s, f) => s + Number(f.total_debt ?? 0), 0));
          }
        } catch {
          setFiadosTotal(null);
        }

        // 2) Cargar gastos del período para Excel y respaldo
        const expRes = await supabase
          .from('expenses')
          .select('created_at, category, description, amount, from_cash_drawer, session_id, profiles(full_name)')
          .gte('created_at', win ? win.startIso : `${from}T00:00:00-05:00`)
          .lte('created_at', win ? win.endIso : `${to}T23:59:59-05:00`)
          .order('created_at', { ascending: false });
        const expRows = (expRes.data ?? []) as unknown as PeriodExpenseRow[];
        setPeriodExpenses(expRows);

        // 3) Si es ventana exacta de turno (cruza medianoche), calcular directo para no cortar a las 12 AM;
        //    en rangos calendario intentar RPC get_sales_summary primero
        const { data: rpcSummary, error: rpcErr } = win
          ? { data: null, error: null }
          : await supabase.rpc('get_sales_summary', {
            p_date_from: from,
            p_date_to: to,
          });

        const totalRevenueExact = completedRows.reduce(
          (s, r) => s + Number(r.total ?? r.subtotal ?? 0),
          0
        );
        const totalExpensesExact = expRows.reduce((s, e) => s + Number(e.amount ?? 0), 0);
        const cancelledTotalExact = cancelledRows.reduce(
          (s, r) => s + Number(r.total ?? r.subtotal ?? 0),
          0
        );

        if (!rpcErr && rpcSummary) {
          const rpcCost = Number(rpcSummary.total_cost ?? 0);
          setSummary({
            ...rpcSummary,
            total_sales: completedRows.length,
            total_revenue: totalRevenueExact,
            gross_profit: totalRevenueExact - rpcCost,
            total_expenses: totalExpensesExact,
            net_cash: totalRevenueExact - totalExpensesExact,
            cancelled_count: cancelledRows.length,
            cancelled_total: cancelledTotalExact,
          });
        } else {
          // Fallback directo sin RPC
          let totalCost = 0;
          const completedIds = completedRows.map((r) => r.id);
          if (completedIds.length > 0) {
            const { data: itemsCost } = await supabase
              .from('sale_items')
              .select('quantity, unit_cost')
              .in('sale_id', completedIds.slice(0, 300));
            if (itemsCost) {
              totalCost = itemsCost.reduce(
                (s, it) => s + Number(it.quantity ?? 0) * Number(it.unit_cost ?? 0),
                0
              );
            }
          }

          setSummary({
            total_sales: completedRows.length,
            total_revenue: totalRevenueExact,
            total_cost: totalCost,
            gross_profit: totalRevenueExact - totalCost,
            total_expenses: totalExpensesExact,
            net_cash: totalRevenueExact - totalExpensesExact,
            cancelled_count: cancelledRows.length,
            cancelled_total: cancelledTotalExact,
          });
        }
      } catch (e: unknown) {
        setLoadError(e instanceof Error ? e.message : 'Error cargando reportes');
      } finally {
        setLoadingSummary(false);
        setLoadingCharts(false);
      }
    },
    [profile?.id, profile?.role, fetchSalesRowsPaged]
  );

  const loadTopProducts = useCallback(
    async (from: string, to: string, win?: ExactShiftWindow | null) => {
      setLoadingProducts(true);
      try {
        if (!win) {
          const { data, error } = await supabase.rpc('get_top_products', {
            p_date_from: from,
            p_date_to: to,
            p_limit: 10,
          });

          if (!error && data) {
            setTopProducts(data);
            setLoadingProducts(false);
            return;
          }
        }

        const winStartMs = win ? new Date(win.startIso).getTime() : null;
        const winEndMs = win ? new Date(win.endIso).getTime() : null;

        // Cálculo directo (soporta ventanas nocturnas que cruzan medianoche)
        const { data: salesRows } = await supabase
          .from('sales')
          .select('id, completed_at, paid_at, created_at, status')
          .gte('created_at', win ? win.startIso : `${from}T00:00:00-05:00`)
          .limit(1000);

        const validIds = (salesRows ?? [])
          .filter((s) => {
            if (!['completada', 'paid', 'completed'].includes(String(s.status))) return false;
            const ts = s.completed_at ?? s.paid_at ?? s.created_at;
            if (winStartMs !== null && winEndMs !== null) {
              const ms = new Date(ts).getTime();
              return ms >= winStartMs && ms <= winEndMs;
            }
            const d = toBogotaDateStr(new Date(ts));
            return d >= from && d <= to;
          })
          .map((s) => s.id);

        if (validIds.length === 0) {
          setTopProducts([]);
          setLoadingProducts(false);
          return;
        }

        const { data: saleItems } = await supabase
          .from('sale_items')
          .select('product_id, quantity, subtotal')
          .in('sale_id', validIds.slice(0, 300));

        const { data: prods } = await supabase.from('products').select('id, name');
        const prodMap = new Map<string, string>((prods ?? []).map((p) => [p.id, p.name]));

        const agg = new Map<string, TopProduct>();
        for (const it of saleItems ?? []) {
          const name = prodMap.get(it.product_id) ?? 'Producto';
          const cur = agg.get(name) ?? { product_name: name, total_qty: 0, total_revenue: 0 };
          cur.total_qty += Number(it.quantity ?? 0);
          cur.total_revenue += Number(it.subtotal ?? 0);
          agg.set(name, cur);
        }

        setTopProducts(
          Array.from(agg.values())
            .sort((a, b) => b.total_qty - a.total_qty)
            .slice(0, 10)
        );
      } finally {
        setLoadingProducts(false);
      }
    }, []);

  const loadLowStock = useCallback(async () => {
    setLoadingStock(true);
    const { data } = await supabase
      .from('products')
      .select('id, name, stock, min_stock_alert')
      .eq('active', true)
      .eq('is_combo', false)
      .order('stock');
    if (data) setLowStock(data.filter((p) => p.stock <= p.min_stock_alert));
    setLoadingStock(false);
  }, []);

  const loadAudit = useCallback(async () => {
    setLoadingAudit(true);
    try {
      const { data, error } = await supabase
        .from('audit_logs')
        .select('*, profiles(full_name)')
        .order('created_at', { ascending: false })
        .limit(150);

      if (!error && data) {
        setAuditLogs(data as AuditEntry[]);
        return;
      }

      // Fallback si falta FK entre audit_logs y profiles
      const { data: plain } = await supabase
        .from('audit_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(150);

      const { data: profs } = await supabase.from('profiles').select('id, full_name');
      const profMap = new Map<string, string>(
        (profs ?? []).map((p) => [p.id, p.full_name])
      );

      setAuditLogs(
        ((plain ?? []) as AuditEntry[]).map((entry) => ({
          ...entry,
          profiles:
            entry.user_id && profMap.has(entry.user_id)
              ? { full_name: profMap.get(entry.user_id)! }
              : entry.details?.actor_name
                ? { full_name: String(entry.details.actor_name) }
                : null,
        }))
      );
    } finally {
      setLoadingAudit(false);
    }
  }, []);

  const loadCashSessions = useCallback(
    async (from: string, to: string, scope: 'all' | 'period' = cierresScope) => {
      setLoadingCierres(true);
      try {
        // Todos los roles con acceso a Reportes (super_admin, admin y cajero)
        // pueden ver todos los cierres de caja de todos los días en modo solo lectura.
        const { data: openData, error: openErr } = await supabase
          .from('cash_sessions')
          .select('*, profiles(full_name)')
          .in('status', ['abierta', 'open'])
          .order('opened_at', { ascending: false });

        if (openErr) {
          const [{ data: openPlain }, { data: profs }] = await Promise.all([
            supabase
              .from('cash_sessions')
              .select('*')
              .in('status', ['abierta', 'open'])
              .order('opened_at', { ascending: false }),
            supabase.from('profiles').select('id, full_name'),
          ]);
          const profMap = new Map<string, string>(
            (profs ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name])
          );
          const hydratedOpen = (
            (openPlain ?? []) as (CashSessionReport & {
              cashier_id?: string | null;
              user_id?: string | null;
            })[]
          ).map((row) => {
            const cid = row.cashier_id ?? row.user_id ?? null;
            return {
              ...row,
              profiles: cid && profMap.has(cid) ? { full_name: profMap.get(cid)! } : null,
            };
          });
          setOpenCashSessions(hydratedOpen);
        } else {
          setOpenCashSessions((openData ?? []) as CashSessionReport[]);
        }

        // 2. Historial de cierres (todos los días por defecto, o filtrado por período)
        let closedQuery = supabase
          .from('cash_sessions')
          .select('*, profiles(full_name)')
          .in('status', ['cerrada', 'closed'])
          .order('closed_at', { ascending: false })
          .limit(500);

        if (scope === 'period') {
          closedQuery = closedQuery
            .gte('closed_at', `${from}T00:00:00-05:00`)
            .lte('closed_at', `${to}T23:59:59-05:00`);
        }

        const { data: closedData, error: closedErr } = await closedQuery;

        if (closedErr) {
          let closedPlainQuery = supabase
            .from('cash_sessions')
            .select('*')
            .in('status', ['cerrada', 'closed'])
            .order('closed_at', { ascending: false })
            .limit(500);

          if (scope === 'period') {
            closedPlainQuery = closedPlainQuery
              .gte('closed_at', `${from}T00:00:00-05:00`)
              .lte('closed_at', `${to}T23:59:59-05:00`);
          }

          const [{ data: closedPlain }, { data: profs }] = await Promise.all([
            closedPlainQuery,
            supabase.from('profiles').select('id, full_name'),
          ]);
          const profMap = new Map<string, string>(
            (profs ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name])
          );
          const hydrated = (
            (closedPlain ?? []) as (CashSessionReport & {
              cashier_id?: string | null;
              user_id?: string | null;
            })[]
          ).map((row) => {
            const cid = row.cashier_id ?? row.user_id ?? null;
            return {
              ...row,
              profiles: cid && profMap.has(cid) ? { full_name: profMap.get(cid)! } : null,
            };
          });
          setClosedCashSessions(hydrated);
        } else {
          setClosedCashSessions((closedData ?? []) as CashSessionReport[]);
        }
      } catch (e) {
        console.error('Error cargando sesiones de caja:', e);
      } finally {
        setLoadingCierres(false);
      }
    },
    [cierresScope]
  );

  async function handlePrintCashSession(sess: CashSessionReport) {
    setPrintingCierreId(sess.id);
    try {
      await printFullCashSessionClose(sess, supabase);
    } catch (err) {
      console.error('Error imprimiendo cierre de caja:', err);
    } finally {
      setPrintingCierreId(null);
    }
  }

  async function handleExportShiftExcel(sess: CashSessionReport) {
    setExportingShiftId(sess.id);
    try {
      await exportCashSessionShiftExcel(supabase, {
        ...sess,
        cashier_name: sess.profiles?.full_name ?? 'Caja',
      });
    } catch (err) {
      console.error('Error exportando Excel del turno:', err);
      alert('No se pudo exportar el Excel de este turno.');
    } finally {
      setExportingShiftId(null);
    }
  }

  const loadWaiterSalesBreakdown = useCallback(
    async (from: string, to: string, win?: ExactShiftWindow | null) => {
      setLoadingWaiters(true);
      try {
        const bufferDate = new Date(from + 'T00:00:00-05:00');
        bufferDate.setDate(bufferDate.getDate() - 3);
        const bufferIso = bufferDate.toISOString();

        const [{ data: profs }, primaryRes] = await Promise.all([
          supabase.from('profiles').select('id, full_name, role'),
          supabase
            .from('sales')
            .select(`
            id,
            invoice_number,
            table_or_reference,
            subtotal,
            discount,
            tip_amount,
            total,
            status,
            created_at,
            completed_at,
            paid_at,
            waiter_id,
            created_by,
            merged_into_sale_id,
            sale_items (
              id,
              quantity,
              unit_price,
              subtotal,
              waiter_id,
              products ( name )
            )
          `)
            .or(`completed_at.gte.${from}T00:00:00-05:00,created_at.gte.${bufferIso}`)
            .limit(5000),
        ]);

        let rawSales = primaryRes.data;
        if (primaryRes.error) {
          const fallbackRes = await supabase
            .from('sales')
            .select(`
            id,
            invoice_number,
            table_or_reference,
            subtotal,
            discount,
            tip_amount,
            total,
            status,
            created_at,
            completed_at,
            paid_at,
            waiter_id,
            created_by,
            sale_items (
              id,
              quantity,
              unit_price,
              subtotal,
              products ( name )
            )
          `)
            .or(`completed_at.gte.${from}T00:00:00-05:00,created_at.gte.${bufferIso}`)
            .limit(5000);
          rawSales = fallbackRes.data as typeof primaryRes.data;

          if (fallbackRes.error) {
            const basicRes = await supabase
              .from('sales')
              .select(`
              id,
              invoice_number,
              table_or_reference,
              subtotal,
              tip_amount,
              total,
              status,
              created_at,
              completed_at,
              paid_at,
              sale_items (
                id,
                quantity,
                unit_price,
                subtotal,
                products ( name )
              )
            `)
              .or(`completed_at.gte.${from}T00:00:00-05:00,created_at.gte.${bufferIso}`)
              .limit(5000);
            rawSales = basicRes.data as typeof primaryRes.data;
          }
        }

        const winStartMs = win ? new Date(win.startIso).getTime() : null;
        const winEndMs = win ? new Date(win.endIso).getTime() : null;

        const filtered = ((rawSales ?? []) as unknown as WaiterSaleInput[]).filter((row) => {
          if (!['pendiente', 'completada', 'paid', 'completed'].includes(String(row.status))) {
            return false;
          }
          const ts = row.completed_at ?? row.paid_at ?? row.created_at;
          if (!ts) return false;
          if (winStartMs !== null && winEndMs !== null) {
            const ms = new Date(ts).getTime();
            return ms >= winStartMs && ms <= winEndMs;
          }
          const dStr = toBogotaDateStr(new Date(ts));
          return dStr >= from && dStr <= to;
        });

        const profMap = new Map<string, { full_name: string; role: string }>(
          (profs ?? []).map((p: { id: string; full_name: string; role: string }) => [
            p.id,
            { full_name: p.full_name, role: p.role },
          ])
        );

        setWaiterLeaderboard(buildWaiterLeaderboard(filtered, profMap));
      } catch {
        setWaiterLeaderboard([]);
      } finally {
        setLoadingWaiters(false);
      }
    }, []);

  const resolveCurrentShiftRange = useCallback(async (): Promise<{
    from: string;
    to: string;
    win: ExactShiftWindow;
  }> => {
    const [cfg, { data: openSess }] = await Promise.all([
      getCashAutoCloseSettings(),
      supabase
        .from('cash_sessions')
        .select('id, opened_at')
        .in('status', ['abierta', 'open'])
        .order('opened_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const cfgWin = getActiveShiftWindow(cfg);
    if (openSess?.opened_at) {
      const now = new Date();
      const schedInfo = getSessionScheduledCloseInfo(openSess.opened_at, cfg.auto_close_time);
      const endMs = Math.max(now.getTime(), new Date(schedInfo.closeIso).getTime());
      const startDate = toBogotaDateStr(new Date(openSess.opened_at));
      const endDate = toBogotaDateStr(new Date(endMs));
      const openTimeStr = new Date(openSess.opened_at).toLocaleString('es-CO', {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });
      return {
        from: startDate,
        to: endDate,
        win: {
          startIso: openSess.opened_at,
          endIso: new Date(endMs).toISOString(),
          label: `Turno abierto desde ${openTimeStr} (cierra ${schedInfo.closeLabel})`,
        },
      };
    }

    return {
      from: cfgWin.startDateBogota,
      to: cfgWin.endDateBogota,
      win: {
        startIso: cfgWin.startIso,
        endIso: cfgWin.endIso,
        label: `Jornada ${cfgWin.startTime} → ${cfgWin.endTime}${cfgWin.crossesMidnight ? ' (día sig.)' : ''}`,
      },
    };
  }, []);

  const loadChartSeries = useCallback(
    async (
      gran: ChartGranularity,
      from: string,
      to: string,
      win?: ExactShiftWindow | null,
      turnoView: 'hourly' | 'sessions' = turnoChartView
    ) => {
      const reqId = ++chartReqIdRef.current;
      setLoadingChartSeries(true);
      try {
        const isPrivileged = profile?.role === 'super_admin' || profile?.role === 'admin';
        const now = new Date();
        const todayYmd = toBogotaDateStr(now);
        const allowRow = (row: { status?: string; cashier_id?: string | null }) => {
          if (!['completada', 'paid', 'completed'].includes(String(row.status))) return false;
          if (!isPrivileged && profile?.id && row.cashier_id && row.cashier_id !== profile.id) {
            return false;
          }
          return true;
        };

        const sumAmount = (row: SaleRow) => Number(row.total ?? row.subtotal ?? 0);

        if (gran === 'turno') {
          const singleShiftHourly = Boolean(win) && turnoView === 'hourly';

          if (singleShiftHourly && win) {
            const bufferIso = new Date(new Date(win.startIso).getTime() - 24 * 3600_000).toISOString();
            let res = await fetchSalesRowsPaged(win.startIso, bufferIso, false);
            if (res.error) res = await fetchSalesRowsPaged(win.startIso, bufferIso, true);
            if (reqId !== chartReqIdRef.current) return;

            const startMs = new Date(win.startIso).getTime();
            const rawEndMs = Math.max(now.getTime(), new Date(win.endIso).getTime());
            // Limitar máximo a 36 horas para mantener legible la línea/barras si un turno lleva mucho abierto
            const endMs = Math.min(rawEndMs, startMs + 36 * 3600_000);

            const startHourMs = Math.floor(startMs / 3600_000) * 3600_000;
            const endHourMs = Math.floor(endMs / 3600_000) * 3600_000;
            const buckets = new Map<number, { label: string; fullLabel: string; value: number; count: number }>();
            for (let t = startHourMs; t <= endHourMs; t += 3600_000) {
              const p = getBogotaParts(new Date(t));
              const hh = `${String(p.h).padStart(2, '0')}:00`;
              const dayShort = formatShortDayBogota(p.ymd);
              buckets.set(t, {
                label: hh,
                fullLabel: `${dayShort} · ${hh}–${String((p.h + 1) % 24).padStart(2, '0')}:00`,
                value: 0,
                count: 0,
              });
            }

            for (const row of res.data) {
              if (!allowRow(row)) continue;
              const ts = row.completed_at ?? row.paid_at ?? row.created_at;
              if (!ts) continue;
              const ms = new Date(ts).getTime();
              if (ms < startMs || ms > rawEndMs) continue;
              const hMs = Math.floor(ms / 3600_000) * 3600_000;
              const cur = buckets.get(hMs);
              if (cur) {
                cur.value += sumAmount(row);
                cur.count += 1;
              }
            }

            const pts: LinePoint[] = Array.from(buckets.entries())
              .sort(([a], [b]) => a - b)
              .map(([, v]) => ({
                label: v.label,
                fullLabel: v.fullLabel,
                value: v.value,
                count: v.count,
              }));
            setChartSeries(pts);
            setChartSubtitle(`Hora a hora · ${win.label}`);
            return;
          }

          // Comparativa de turnos (cash_sessions)
          const sessQuery = supabase
            .from('cash_sessions')
            .select('id, opened_at, closed_at, status')
            .order('opened_at', { ascending: false })
            .limit(win ? 15 : 60);
          const { data: sessionsData } = await sessQuery;
          if (reqId !== chartReqIdRef.current) return;

          const allSessions = (sessionsData ?? []) as {
            id: string;
            opened_at: string;
            closed_at: string | null;
            status: string;
          }[];
          const fromMs = new Date(`${from}T00:00:00-05:00`).getTime();
          const toMs = new Date(`${to}T23:59:59-05:00`).getTime();

          let targetSessions = win
            ? allSessions.slice(0, 12)
            : allSessions.filter((s) => {
                const oMs = new Date(s.opened_at).getTime();
                return oMs >= fromMs - 24 * 3600_000 && oMs <= toMs + 6 * 3600_000;
              });
          if (targetSessions.length === 0) targetSessions = allSessions.slice(0, 12);
          targetSessions = [...targetSessions].sort(
            (a, b) => new Date(a.opened_at).getTime() - new Date(b.opened_at).getTime()
          );

          const oldestOpenIso =
            targetSessions.length > 0
              ? targetSessions[0].opened_at
              : `${addDaysToYmd(todayYmd, -14)}T00:00:00-05:00`;
          const bufIso = new Date(new Date(oldestOpenIso).getTime() - 24 * 3600_000).toISOString();
          let salesRes = await fetchSalesRowsPaged(oldestOpenIso, bufIso, false);
          if (salesRes.error) salesRes = await fetchSalesRowsPaged(oldestOpenIso, bufIso, true);
          if (reqId !== chartReqIdRef.current) return;

          const bySess = new Map<string, { value: number; count: number }>();
          for (const s of targetSessions) bySess.set(s.id, { value: 0, count: 0 });

          for (const row of salesRes.data) {
            if (!allowRow(row)) continue;
            if (row.cash_session_id && bySess.has(row.cash_session_id)) {
              const b = bySess.get(row.cash_session_id)!;
              b.value += sumAmount(row);
              b.count += 1;
            }
          }

          const pts: LinePoint[] = targetSessions.map((s) => {
            const p = getBogotaParts(new Date(s.opened_at));
            const dayShort = formatShortDayBogota(p.ymd);
            const openHm = `${String(p.h).padStart(2, '0')}h`;
            const closedLabel = s.closed_at
              ? new Date(s.closed_at).toLocaleString('es-CO', {
                  day: '2-digit',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                  timeZone: 'America/Bogota',
                })
              : 'En curso';
            const openLabel = new Date(s.opened_at).toLocaleString('es-CO', {
              day: '2-digit',
              month: 'short',
              hour: '2-digit',
              minute: '2-digit',
              timeZone: 'America/Bogota',
            });
            const stats = bySess.get(s.id) ?? { value: 0, count: 0 };
            return {
              label: `${dayShort} ${openHm}`,
              fullLabel: `Turno ${openLabel} → ${closedLabel}`,
              value: stats.value,
              count: stats.count,
            };
          });

          setChartSeries(pts);
          setChartSubtitle(
            win
              ? `Comparativa de los últimos ${pts.length} turno(s) de caja`
              : `${pts.length} turno(s) del período seleccionado`
          );
          return;
        }

        if (gran === 'day') {
          const daysDiff = generateDateArray(from, to).length;
          const qFrom = daysDiff <= 2 ? addDaysToYmd(todayYmd, -13) : from;
          const qTo = daysDiff <= 2 ? todayYmd : to;
          const startIso = `${qFrom}T00:00:00-05:00`;
          const bufIso = `${addDaysToYmd(qFrom, -3)}T00:00:00-05:00`;
          let salesRes = await fetchSalesRowsPaged(startIso, bufIso, false);
          if (salesRes.error) salesRes = await fetchSalesRowsPaged(startIso, bufIso, true);
          if (reqId !== chartReqIdRef.current) return;

          const allDates = generateDateArray(qFrom, qTo);
          const map = new Map<string, { value: number; count: number }>();
          for (const d of allDates) map.set(d, { value: 0, count: 0 });
          for (const row of salesRes.data) {
            if (!allowRow(row)) continue;
            const ts = row.completed_at ?? row.paid_at ?? row.created_at;
            if (!ts) continue;
            const dStr = toBogotaDateStr(new Date(ts));
            const cur = map.get(dStr);
            if (cur) {
              cur.value += sumAmount(row);
              cur.count += 1;
            }
          }

          setChartSeries(
            allDates.map((d) => {
              const v = map.get(d) ?? { value: 0, count: 0 };
              return {
                label: formatShortDayBogota(d),
                fullLabel: d,
                value: v.value,
                count: v.count,
              };
            })
          );
          setChartSubtitle(daysDiff <= 2 ? `Últimos 14 días (${qFrom} → ${qTo})` : `${qFrom} → ${qTo}`);
          return;
        }

        if (gran === 'week') {
          const daysDiff = generateDateArray(from, to).length;
          const qFrom = daysDiff < 14 ? addDaysToYmd(todayYmd, -83) : from; // 12 semanas
          const qTo = daysDiff < 14 ? todayYmd : to;
          const startIso = `${qFrom}T00:00:00-05:00`;
          const bufIso = `${addDaysToYmd(qFrom, -7)}T00:00:00-05:00`;
          let salesRes = await fetchSalesRowsPaged(startIso, bufIso, false);
          if (salesRes.error) salesRes = await fetchSalesRowsPaged(startIso, bufIso, true);
          if (reqId !== chartReqIdRef.current) return;

          const map = new Map<string, { label: string; fullLabel: string; value: number; count: number }>();
          for (const d of generateDateArray(qFrom, qTo)) {
            const w = getBogotaWeekRange(d);
            if (!map.has(w.monday)) {
              map.set(w.monday, {
                label: formatShortDayBogota(w.monday),
                fullLabel: w.label,
                value: 0,
                count: 0,
              });
            }
          }

          for (const row of salesRes.data) {
            if (!allowRow(row)) continue;
            const ts = row.completed_at ?? row.paid_at ?? row.created_at;
            if (!ts) continue;
            const dStr = toBogotaDateStr(new Date(ts));
            if (dStr < qFrom || dStr > qTo) continue;
            const w = getBogotaWeekRange(dStr);
            const cur = map.get(w.monday);
            if (cur) {
              cur.value += sumAmount(row);
              cur.count += 1;
            }
          }

          setChartSeries(
            Array.from(map.entries())
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([, v]) => v)
          );
          setChartSubtitle(daysDiff < 14 ? `Últimas 12 semanas (${qFrom} → ${qTo})` : `Por semanas (${qFrom} → ${qTo})`);
          return;
        }

        if (gran === 'month') {
          const [y, m] = to.split('-').map(Number);
          const monthStart = `${y}-${String(m).padStart(2, '0')}-01`;
          const lastDay = new Date(y, m, 0).getDate();
          const monthEnd = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
          const startIso = `${monthStart}T00:00:00-05:00`;
          const bufIso = `${addDaysToYmd(monthStart, -3)}T00:00:00-05:00`;
          let salesRes = await fetchSalesRowsPaged(startIso, bufIso, false);
          if (salesRes.error) salesRes = await fetchSalesRowsPaged(startIso, bufIso, true);
          if (reqId !== chartReqIdRef.current) return;

          const allDays = generateDateArray(monthStart, monthEnd);
          const map = new Map<string, { value: number; count: number }>();
          for (const d of allDays) map.set(d, { value: 0, count: 0 });
          for (const row of salesRes.data) {
            if (!allowRow(row)) continue;
            const ts = row.completed_at ?? row.paid_at ?? row.created_at;
            if (!ts) continue;
            const dStr = toBogotaDateStr(new Date(ts));
            const cur = map.get(dStr);
            if (cur) {
              cur.value += sumAmount(row);
              cur.count += 1;
            }
          }

          const monthInfo = getBogotaMonthInfo(monthStart);
          setChartSeries(
            allDays.map((d) => {
              const v = map.get(d) ?? { value: 0, count: 0 };
              return {
                label: d.slice(8),
                fullLabel: formatSpanishDate(d),
                value: v.value,
                count: v.count,
              };
            })
          );
          setChartSubtitle(`Día a día · ${monthInfo.label}`);
          return;
        }

        if (gran === 'months') {
          const sameMonth = from.slice(0, 7) === to.slice(0, 7);
          let qFrom: string;
          let qTo: string;
          if (sameMonth || Boolean(win)) {
            const [ty, tm] = todayYmd.split('-').map(Number);
            const startDt = new Date(Date.UTC(ty, tm - 12, 1, 12, 0, 0));
            qFrom = startDt.toISOString().slice(0, 10);
            qTo = todayYmd;
          } else {
            qFrom = `${from.slice(0, 7)}-01`;
            qTo = to;
          }

          const startIso = `${qFrom}T00:00:00-05:00`;
          const bufIso = `${addDaysToYmd(qFrom, -3)}T00:00:00-05:00`;
          let salesRes = await fetchSalesRowsPaged(startIso, bufIso, false);
          if (salesRes.error) salesRes = await fetchSalesRowsPaged(startIso, bufIso, true);
          if (reqId !== chartReqIdRef.current) return;

          const map = new Map<string, { label: string; fullLabel: string; value: number; count: number }>();
          let [cy, cm] = qFrom.slice(0, 7).split('-').map(Number);
          const [ey, em] = qTo.slice(0, 7).split('-').map(Number);
          while (cy < ey || (cy === ey && cm <= em)) {
            const key = `${cy}-${String(cm).padStart(2, '0')}`;
            map.set(key, {
              label: `${MONTH_SHORT_ES[cm - 1]} ${String(cy).slice(2)}`,
              fullLabel: getBogotaMonthInfo(`${key}-15`).label,
              value: 0,
              count: 0,
            });
            cm += 1;
            if (cm > 12) {
              cm = 1;
              cy += 1;
            }
          }

          for (const row of salesRes.data) {
            if (!allowRow(row)) continue;
            const ts = row.completed_at ?? row.paid_at ?? row.created_at;
            if (!ts) continue;
            const dStr = toBogotaDateStr(new Date(ts));
            if (dStr < qFrom || dStr > qTo) continue;
            const cur = map.get(dStr.slice(0, 7));
            if (cur) {
              cur.value += sumAmount(row);
              cur.count += 1;
            }
          }

          setChartSeries(
            Array.from(map.entries())
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([, v]) => v)
          );
          setChartSubtitle(
            sameMonth || Boolean(win) ? 'Comparativa últimos 12 meses' : `Comparativa mensual (${qFrom.slice(0, 7)} → ${qTo.slice(0, 7)})`
          );
          return;
        }

        if (gran === 'year') {
          const targetYear = Number(to.slice(0, 4)) || Number(todayYmd.slice(0, 4));
          const qFrom = `${targetYear}-01-01`;
          const qTo = `${targetYear}-12-31`;
          const startIso = `${qFrom}T00:00:00-05:00`;
          const bufIso = `${addDaysToYmd(qFrom, -3)}T00:00:00-05:00`;
          let salesRes = await fetchSalesRowsPaged(startIso, bufIso, false);
          if (salesRes.error) salesRes = await fetchSalesRowsPaged(startIso, bufIso, true);
          if (reqId !== chartReqIdRef.current) return;

          const buckets = MONTH_SHORT_ES.map((mLabel, idx) => {
            const key = `${targetYear}-${String(idx + 1).padStart(2, '0')}`;
            return {
              key,
              label: mLabel,
              fullLabel: getBogotaMonthInfo(`${key}-15`).label,
              value: 0,
              count: 0,
            };
          });

          for (const row of salesRes.data) {
            if (!allowRow(row)) continue;
            const ts = row.completed_at ?? row.paid_at ?? row.created_at;
            if (!ts) continue;
            const dStr = toBogotaDateStr(new Date(ts));
            if (dStr < qFrom || dStr > qTo) continue;
            const mIdx = Number(dStr.slice(5, 7)) - 1;
            if (mIdx >= 0 && mIdx < 12) {
              buckets[mIdx].value += sumAmount(row);
              buckets[mIdx].count += 1;
            }
          }

          setChartSeries(buckets.map((b) => ({ label: b.label, fullLabel: b.fullLabel, value: b.value, count: b.count })));
          setChartSubtitle(`Año ${targetYear} (Ene – Dic)`);
          return;
        }

        // gran === 'years'
        const allStartIso = '2020-01-01T00:00:00-05:00';
        let salesRes = await fetchSalesRowsPaged(allStartIso, allStartIso, false);
        if (salesRes.error) salesRes = await fetchSalesRowsPaged(allStartIso, allStartIso, true);
        if (reqId !== chartReqIdRef.current) return;

        const yearMap = new Map<number, { value: number; count: number }>();
        const curYear = Number(todayYmd.slice(0, 4));
        let minYear = curYear;

        for (const row of salesRes.data) {
          if (!allowRow(row)) continue;
          const ts = row.completed_at ?? row.paid_at ?? row.created_at;
          if (!ts) continue;
          const yNum = Number(toBogotaDateStr(new Date(ts)).slice(0, 4));
          if (!Number.isFinite(yNum) || yNum < 2000) continue;
          if (yNum < minYear) minYear = yNum;
          const cur = yearMap.get(yNum) ?? { value: 0, count: 0 };
          cur.value += sumAmount(row);
          cur.count += 1;
          yearMap.set(yNum, cur);
        }

        const pts: LinePoint[] = [];
        for (let yNum = minYear; yNum <= curYear; yNum++) {
          const stats = yearMap.get(yNum) ?? { value: 0, count: 0 };
          pts.push({
            label: String(yNum),
            fullLabel: `Año ${yNum}`,
            value: stats.value,
            count: stats.count,
          });
        }
        setChartSeries(pts);
        setChartSubtitle(
          pts.length <= 1
            ? `Histórico por años (${yearMap.size} año con ventas registradas)`
            : `Comparativa histórica ${minYear} – ${curYear}`
        );
      } catch (e) {
        console.error('Error cargando serie de gráfico:', e);
        if (reqId === chartReqIdRef.current) {
          setChartSeries([]);
          setChartSubtitle('Error cargando datos del gráfico');
        }
      } finally {
        if (reqId === chartReqIdRef.current) {
          setLoadingChartSeries(false);
        }
      }
    },
    [profile?.id, profile?.role, fetchSalesRowsPaged, turnoChartView]
  );

  const loadAll = useCallback(
    (from: string, to: string, win?: ExactShiftWindow | null) => {
      void loadSalesAndSummary(from, to, win);
      void loadTopProducts(from, to, win);
      void loadLowStock();
      void loadAudit();
      void loadCashSessions(from, to, cierresScope);
      void loadWaiterSalesBreakdown(from, to, win);
    },
    [
      loadSalesAndSummary,
      loadTopProducts,
      loadLowStock,
      loadAudit,
      loadCashSessions,
      loadWaiterSalesBreakdown,
      cierresScope,
    ]
  );

  useEffect(() => {
    if (!authLoading && profile) {
      void (async () => {
        const { from, to, win } = await resolveCurrentShiftRange();
        setDateFrom(from);
        setDateTo(to);
        setActiveShiftWindow(win);
        loadAll(from, to, win);
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, profile]);

  useEffect(() => {
    if (!authLoading && profile) {
      void loadChartSeries(
        chartGranularity,
        dateFrom,
        dateTo,
        preset === 'turno' ? activeShiftWindow : null,
        turnoChartView
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, profile, chartGranularity, dateFrom, dateTo, preset, activeShiftWindow, turnoChartView]);

  useEffect(() => {
    if (!authLoading && profile) {
      void loadCashSessions(dateFrom, dateTo, cierresScope);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cierresScope]);

  // ─── Derived: Anulados y Eliminados ───────────────────────────────────────

  const deletedOrdersAudit = useMemo(
    () =>
      auditLogs.filter((log) => {
        if (log.action !== 'DELETE_ORDER') return false;
        if (preset === 'turno' && activeShiftWindow) {
          const ms = new Date(log.created_at).getTime();
          return (
            ms >= new Date(activeShiftWindow.startIso).getTime() &&
            ms <= new Date(activeShiftWindow.endIso).getTime()
          );
        }
        const dStr = toBogotaDateStr(new Date(log.created_at));
        return dStr >= dateFrom && dStr <= dateTo;
      }),
    [auditLogs, dateFrom, dateTo, preset, activeShiftWindow]
  );

  const cancelAuditBySaleId = useMemo(() => {
    const map = new Map<string, AuditEntry>();
    for (const log of auditLogs) {
      if (
        (log.action === 'CANCEL_PENDING_ORDER' || log.action === 'VOID_SALE') &&
        log.target_id &&
        !map.has(log.target_id)
      ) {
        map.set(log.target_id, log);
      }
    }
    return map;
  }, [auditLogs]);

  const getPeriodKeyAndLabel = useCallback(
    (ymd: string, mode: PeriodGroupMode): { key: string; label: string } => {
      if (mode === 'week') {
        const w = getBogotaWeekRange(ymd);
        return { key: w.monday, label: w.label };
      }
      if (mode === 'month') {
        const m = getBogotaMonthInfo(ymd);
        return { key: m.monthKey, label: m.label };
      }
      return { key: ymd, label: formatSpanishDate(ymd) };
    },
    []
  );

  const availableWaiterPeriods = useMemo(() => {
    const map = new Map<string, { label: string; total: number }>();
    for (const w of waiterLeaderboard) {
      for (const c of w.contributions) {
        const dStr = toBogotaDateStr(new Date(c.completedAt ?? c.createdAt));
        const { key, label } = getPeriodKeyAndLabel(dStr, waiterGroupMode);
        const cur = map.get(key) ?? { label, total: 0 };
        cur.total += c.status === 'completed' ? c.totalWithTip : 0;
        map.set(key, cur);
      }
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([key, v]) => ({ key, label: v.label, total: v.total }));
  }, [waiterLeaderboard, waiterGroupMode, getPeriodKeyAndLabel]);

  const displayedWaiterLeaderboard = useMemo(() => {
    const q = waiterSearch.trim().toLowerCase();
    const baseList =
      waiterDateFilter === 'ALL'
        ? waiterLeaderboard
        : waiterLeaderboard
          .map((w) => {
            const periodContribs = w.contributions.filter((c) => {
              const dStr = toBogotaDateStr(new Date(c.completedAt ?? c.createdAt));
              return getPeriodKeyAndLabel(dStr, waiterGroupMode).key === waiterDateFilter;
            });
            if (periodContribs.length === 0) return null;
            let completedTotal = 0;
            let completedNet = 0;
            let completedTips = 0;
            let completedCount = 0;
            let pendingTotal = 0;
            let pendingCount = 0;
            let itemsSoldCount = 0;
            const tablesSet = new Set<string>();
            for (const c of periodContribs) {
              tablesSet.add(c.tableRef);
              if (c.status === 'completed') {
                completedTotal += c.totalWithTip;
                completedNet += c.netSalesAmount;
                completedTips += c.tipShare;
                completedCount += 1;
                itemsSoldCount += c.items.reduce((acc, it) => acc + Number(it.quantity ?? 0), 0);
              } else if (c.status === 'pending') {
                pendingTotal += c.totalWithTip;
                pendingCount += 1;
              }
            }
            return {
              ...w,
              completedTotal,
              completedNet,
              completedTips,
              completedCount,
              pendingTotal,
              pendingCount,
              itemsSoldCount,
              tablesServed: Array.from(tablesSet),
              contributions: periodContribs,
            };
          })
          .filter((w): w is WaiterLeaderboardRow => Boolean(w));

    const filteredByQuery = q
      ? baseList.filter(
        (w) =>
          w.waiterName.toLowerCase().includes(q) ||
          w.role.toLowerCase().includes(q) ||
          w.tablesServed.some((t) => t.toLowerCase().includes(q))
      )
      : baseList;

    return [...filteredByQuery].sort(
      (a, b) => b.completedTotal - a.completedTotal || b.pendingTotal - a.pendingTotal
    );
  }, [waiterLeaderboard, waiterDateFilter, waiterGroupMode, waiterSearch, getPeriodKeyAndLabel]);

  function formatSpanishDate(ymd: string): string {
    const [y, m, d] = ymd.split('-').map(Number);
    if (!y || !m || !d) return ymd;
    return new Date(y, m - 1, d).toLocaleDateString('es-CO', {
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }

  // ─── Preset handler ───────────────────────────────────────────────────────

  function resetReportFiltersAndPages() {
    setWaiterDateFilter('ALL');
    setWaitersPage(1);
    setWaiterPeriodPages({});
    setWaiterOrderPages({});
    setCierresPage(1);
    setFacturasPage(1);
    setCancelledPage(1);
    setDeletedPage(1);
    setAuditPage(1);
  }

  async function applyPreset(p: Preset) {
    setPreset(p);
    if (p === 'turno') {
      setChartGranularity('turno');
      setTurnoChartView('hourly');
      const { from, to, win } = await resolveCurrentShiftRange();
      setDateFrom(from);
      setDateTo(to);
      setActiveShiftWindow(win);
      resetReportFiltersAndPages();
      loadAll(from, to, win);
      return;
    }
    setActiveShiftWindow(null);
    if (p !== 'custom') {
      if (p === 'hoy' || p === 'semana') setChartGranularity('day');
      else if (p === 'mes' || p === 'mes_anterior') setChartGranularity('month');
      else if (p === 'meses') setChartGranularity('months');
      else if (p === 'anio') setChartGranularity('year');
      else if (p === 'anios') setChartGranularity('years');
      const { from, to } = getDateRange(p);
      setDateFrom(from);
      setDateTo(to);
      resetReportFiltersAndPages();
      loadAll(from, to, null);
    }
  }

  function handleFilter() {
    setActiveShiftWindow(null);
    resetReportFiltersAndPages();
    loadAll(dateFrom, dateTo, null);
    void loadChartSeries(chartGranularity, dateFrom, dateTo, null, turnoChartView);
  }

  async function handleVoidSale(sale: SaleRow) {
    if (!canVoidSale) return;
    const reason = prompt(`Motivo para anular Factura #${sale.invoice_number} (${fmt(sale.total)}):`);
    if (!reason || !reason.trim()) return;
    setVoidingId(sale.id);
    const { error } = await supabase.rpc('void_sale', {
      p_sale_id: sale.id,
      p_reason: reason.trim(),
    });
    setVoidingId(null);
    if (error) {
      alert(error.message);
      return;
    }
    loadAll(dateFrom, dateTo, preset === 'turno' ? activeShiftWindow : null);
  }

  async function handleDeleteSale(sale: SaleRow) {
    if (!canDeleteSale) return;
    if (
      !confirm(
        `¿ELIMINAR DEFINITIVAMENTE la Factura #${sale.invoice_number} de ${sale.table_or_reference} (${fmt(
          sale.total
        )})?\n\nEsta acción borrará el registro por completo de la base de datos y quedará registrada en Eliminados.`
      )
    )
      return;
    setVoidingId(sale.id);
    const { error } = await supabase.rpc('delete_order', {
      p_sale_id: sale.id,
      p_reason: 'Eliminada desde Reportes por ' + (profile?.full_name || 'admin'),
    });
    if (error) {
      await supabase.from('audit_logs').insert({
        user_id: profile?.id ?? null,
        action: 'DELETE_ORDER',
        entity: 'sales',
        target_entity: 'sales',
        target_id: sale.id,
        details: {
          invoice: sale.invoice_number,
          table: sale.table_or_reference,
          total: sale.total ?? sale.subtotal ?? 0,
          status_before_delete: sale.status,
          role: profile?.role,
          actor_name: profile?.full_name,
        },
        reason: 'Eliminada desde Reportes por ' + (profile?.full_name || 'admin'),
      });
      await supabase.from('sale_items').delete().eq('sale_id', sale.id);
      const { error: delErr } = await supabase.from('sales').delete().eq('id', sale.id);
      setVoidingId(null);
      if (delErr) {
        alert(error.message);
        return;
      }
    } else {
      setVoidingId(null);
    }
    loadAll(dateFrom, dateTo, preset === 'turno' ? activeShiftWindow : null);
  }

  // ─── Render: loading ──────────────────────────────────────────────────────

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // ─── Chart data ───────────────────────────────────────────────────────────

  const chartTotal = chartSeries.reduce((s, p) => s + Number(p.value || 0), 0);
  const chartCountTotal = chartSeries.reduce((s, p) => s + Number(p.count || 0), 0);
  const chartPeak = chartSeries.reduce<LinePoint | null>(
    (best, p) => (!best || p.value > best.value ? p : best),
    null
  );

  const donutSegments = paymentMethods.map((pm) => ({
    label: PAYMENT_LABELS[pm.payment_method] ?? pm.payment_method,
    value: pm.total,
    color: PAYMENT_COLORS[pm.payment_method] ?? '#94a3b8',
  }));

  const barItems = topProducts.map((p) => ({
    label: p.product_name,
    value: topMetric === 'revenue' ? p.total_revenue : p.total_qty,
  }));

  const PRESET_BUTTONS: { key: Preset; label: string }[] = [
    { key: 'turno', label: 'Turno Actual' },
    { key: 'hoy', label: 'Hoy' },
    { key: 'semana', label: 'Esta semana' },
    { key: 'mes', label: 'Este mes' },
    { key: 'mes_anterior', label: 'Mes anterior' },
    { key: 'meses', label: 'Últimos 6 meses' },
    { key: 'anio', label: 'Este año' },
    { key: 'anios', label: 'Todos los años' },
    { key: 'custom', label: 'Personalizado' },
  ];

  const cancelledPlusDeletedCount = cancelledSales.length + deletedOrdersAudit.length;

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-4 md:p-6 space-y-5 max-w-7xl w-full mx-auto">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-extrabold text-amber-400 flex items-center gap-2">
              <BarChart3 className="w-6 h-6 text-amber-500" />
              Reportes, Ventas y Anulaciones
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Total de ventas, facturas, pedidos anulados y eliminados
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportingExcel}
              onClick={async () => {
                setExportingExcel(true);
                try {
                  // Cargar inventario actual, categorías y movimientos del período seleccionado
                  const [prodRes, catRes, movRes] = await Promise.all([
                    supabase.from('products').select('*, categories(name)').order('name'),
                    supabase.from('categories').select('id, name'),
                    supabase
                      .from('stock_movements')
                      .select('*, products(name), profiles(full_name)')
                      .gte('created_at', preset === 'turno' && activeShiftWindow ? activeShiftWindow.startIso : `${dateFrom}T00:00:00-05:00`)
                      .lte('created_at', preset === 'turno' && activeShiftWindow ? activeShiftWindow.endIso : `${dateTo}T23:59:59-05:00`)
                      .order('created_at', { ascending: false })
                      .limit(5000),
                  ]);

                  const catMap = new Map<string, string>(
                    ((catRes.data ?? []) as { id: string; name: string }[]).map((c) => [c.id, c.name])
                  );

                  let rawProds = prodRes.data as
                    | {
                      id?: string;
                      barcode?: string | null;
                      name: string;
                      presentation?: string | null;
                      category_id?: string | null;
                      categories?: { name: string } | null;
                      cost_price: number;
                      sale_price: number;
                      stock: number;
                      min_stock_alert: number;
                      is_combo: boolean;
                      active: boolean;
                    }[]
                    | null;
                  if (prodRes.error) {
                    const plainProds = await supabase.from('products').select('*').order('name');
                    rawProds = plainProds.data as typeof rawProds;
                  }

                  let rawMovs = movRes.data as
                    | {
                      created_at: string;
                      product_id?: string | null;
                      type: string;
                      quantity: number;
                      stock_before: number;
                      stock_after: number;
                      reason: string;
                      products?: { name: string } | null;
                      profiles?: { full_name: string } | null;
                    }[]
                    | null;
                  if (movRes.error) {
                    const [plainMovs, pList, profList] = await Promise.all([
                      supabase
                        .from('stock_movements')
                        .select('*')
                        .gte('created_at', preset === 'turno' && activeShiftWindow ? activeShiftWindow.startIso : `${dateFrom}T00:00:00-05:00`)
                        .lte('created_at', preset === 'turno' && activeShiftWindow ? activeShiftWindow.endIso : `${dateTo}T23:59:59-05:00`)
                        .order('created_at', { ascending: false })
                        .limit(5000),
                      supabase.from('products').select('id, name'),
                      supabase.from('profiles').select('id, full_name'),
                    ]);
                    const pMap = new Map((pList.data ?? []).map((p: { id: string; name: string }) => [p.id, p.name]));
                    const uMap = new Map((profList.data ?? []).map((u: { id: string; full_name: string }) => [u.id, u.full_name]));
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    rawMovs = ((plainMovs.data ?? []) as any[]).map((m) => ({
                      created_at: m.created_at,
                      product_id: m.product_id,
                      type: m.type,
                      quantity: m.quantity,
                      stock_before: m.stock_before,
                      stock_after: m.stock_after,
                      reason: m.reason,
                      products: m.product_id && pMap.has(m.product_id) ? { name: pMap.get(m.product_id)! } : null,
                      profiles:
                        (m.user_id || m.created_by) && uMap.has(m.user_id || m.created_by)
                          ? { full_name: uMap.get(m.user_id || m.created_by)! }
                          : null,
                    }));
                  }

                  await exportSalesAndExpensesExcel({
                    dateFrom,
                    dateTo,
                    summary: {
                      total_sales: summary?.total_sales ?? 0,
                      total_revenue: summary?.total_revenue ?? 0,
                      total_cost: summary?.total_cost ?? 0,
                      gross_profit: summary?.gross_profit ?? 0,
                      total_expenses: summary?.total_expenses ?? 0,
                      net_cash: summary?.net_cash ?? 0,
                    },
                    sales: periodSales.map((s) => ({
                      invoice_number: s.invoice_number,
                      date_str: new Date(s.completed_at ?? s.paid_at ?? s.created_at).toLocaleString('es-CO'),
                      table_or_reference: s.table_or_reference,
                      payment_method: s.payment_method ?? 'efectivo',
                      payment_breakdown: s.payment_breakdown ?? null,
                      subtotal: Number(s.subtotal ?? s.total ?? 0),
                      discount: Number(s.discount ?? 0),
                      tip_amount: Number(s.tip_amount ?? 0),
                      total: Number(s.total ?? s.subtotal ?? 0),
                      status: ['completada', 'paid', 'completed'].includes(String(s.status)) ? 'Cobrada' : 'Anulada',
                      cash_session_id: s.cash_session_id ?? null,
                    })),
                    expenses: periodExpenses.map((e) => ({
                      created_at: e.created_at,
                      category: e.category,
                      description: e.description,
                      amount: Number(e.amount ?? 0),
                      from_cash_drawer: e.from_cash_drawer,
                      user_name: e.profiles?.full_name ?? 'Caja',
                      session_id: e.session_id ?? null,
                    })),
                    dailySales: dailySales.map((d) => ({ date: d.date, revenue: d.revenue })),
                    paymentMethods: donutSegments,
                    topProducts: barItems,
                    topProductsFull: topProducts,
                    waiters: displayedWaiterLeaderboard,
                    cashSessions: [...openCashSessions, ...closedCashSessions].map((cs) => ({
                      id: cs.id,
                      opened_at: cs.opened_at,
                      closed_at: cs.closed_at,
                      cashier_name: cs.profiles?.full_name ?? 'Caja',
                      initial_cash: Number(cs.initial_cash ?? 0),
                      expected_cash: Number(cs.expected_cash ?? 0),
                      actual_cash: Number(cs.actual_cash ?? 0),
                      difference: Number(cs.difference ?? 0),
                      auto_closed: cs.auto_closed,
                      notes: cs.notes,
                    })),
                    inventoryPeriodLabel: `${dateFrom} a ${dateTo}`,
                    inventoryProducts: (rawProds ?? []).map((p) => ({
                      id: p.id,
                      barcode: p.barcode ?? null,
                      name: p.name,
                      presentation: p.presentation ?? null,
                      category_name:
                        p.categories?.name ??
                        (p.category_id ? catMap.get(p.category_id) : undefined) ??
                        'General',
                      cost_price: Number(p.cost_price ?? 0),
                      sale_price: Number(p.sale_price ?? 0),
                      stock: Number(p.stock ?? 0),
                      min_stock_alert: Number(p.min_stock_alert ?? 0),
                      is_combo: Boolean(p.is_combo),
                      active: Boolean(p.active),
                    })),
                    inventoryMovements: (rawMovs ?? []).map((m) => ({
                      created_at: m.created_at,
                      product_id: m.product_id ?? undefined,
                      product_name: m.products?.name ?? 'Producto',
                      type: m.type,
                      quantity: Number(m.quantity ?? 0),
                      stock_before: Number(m.stock_before ?? 0),
                      stock_after: Number(m.stock_after ?? 0),
                      reason: m.reason,
                      user_name: m.profiles?.full_name ?? 'Sistema',
                    })),
                  });
                } catch (err) {
                  console.error('Error exportando Excel de Reportes:', err);
                  alert('No se pudo exportar el Excel de Reportes.');
                } finally {
                  setExportingExcel(false);
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-xs font-bold text-emerald-300 disabled:opacity-50"
              title="Exportar ventas, gastos, tomadores y gráficos estadísticos en Excel (.xlsx)"
            >
              {exportingExcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
              <span>{exportingExcel ? 'Exportando…' : 'Exportar Excel'}</span>
            </button>
            {canConfigPrinter && (
              <button
                type="button"
                onClick={() => setPrinterModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200"
                title="Configurar impresora térmica"
              >
                <Printer className="w-3.5 h-3.5 text-cyan-400" />
                Impresora ({printerWidthLabel})
              </button>
            )}
            <button
              onClick={() => {
                if (preset === 'turno') {
                  void applyPreset('turno');
                } else {
                  loadAll(dateFrom, dateTo, null);
                  void loadChartSeries(chartGranularity, dateFrom, dateTo, null, turnoChartView);
                }
              }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200"
            >
              <RefreshCw className="w-3.5 h-3.5 text-amber-400" />
              Actualizar
            </button>
          </div>
        </div>

        {loadError && (
          <div className="bg-rose-950/40 border border-rose-700/60 text-rose-300 rounded-xl px-4 py-3 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        )}

        {/* Date filter */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap gap-3 items-end">
          <div className="flex flex-wrap gap-2">
            {PRESET_BUTTONS.map((btn) => (
              <button
                key={btn.key}
                onClick={() => applyPreset(btn.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${preset === btn.key
                  ? 'bg-amber-500 text-slate-950'
                  : 'bg-slate-800 text-slate-400 hover:text-slate-100 hover:bg-slate-700'
                  }`}
              >
                {btn.label}
              </button>
            ))}
          </div>
          {preset === 'custom' && (
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="bg-slate-800 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-amber-500"
                />
              </div>
              <span className="text-slate-500 text-xs">→</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="bg-slate-800 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-amber-500"
              />
              <button
                onClick={handleFilter}
                className="px-4 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg text-xs font-black"
              >
                Filtrar
              </button>
            </div>
          )}
          <p className="text-[11px] text-slate-500 ml-auto font-mono">
            {preset === 'turno' && activeShiftWindow ? activeShiftWindow.label : `${dateFrom} → ${dateTo}`}
          </p>
        </div>

        {/* KPI Cards */}
        {loadingSummary ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <StatCard
              icon={<ShoppingBag className="w-4 h-4 text-amber-400" />}
              label="Total ventas (cant.)"
              value={(summary?.total_sales ?? 0).toLocaleString('es-CO')}
              accent="bg-amber-500/10"
            />
            <StatCard
              icon={<DollarSign className="w-4 h-4 text-emerald-400" />}
              label="Total venta ($)"
              value={fmt(summary?.total_revenue ?? 0)}
              accent="bg-emerald-500/10"
            />
            {canFinancial && (
              <>
                <StatCard
                  icon={<Layers className="w-4 h-4 text-sky-400" />}
                  label="Costo de ventas"
                  value={fmt(summary?.total_cost ?? 0)}
                  accent="bg-sky-500/10"
                />
                <StatCard
                  icon={<TrendingUp className="w-4 h-4 text-purple-400" />}
                  label="Utilidad bruta"
                  value={fmt(summary?.gross_profit ?? 0)}
                  accent="bg-purple-500/10"
                />
              </>
            )}
            <StatCard
              icon={<TrendingDown className="w-4 h-4 text-rose-400" />}
              label="Gastos / Egresos"
              value={fmt(summary?.total_expenses ?? 0)}
              accent="bg-rose-500/10"
            />
            <StatCard
              icon={<Wallet className="w-4 h-4 text-amber-400" />}
              label="Efectivo neto"
              value={fmt(summary?.net_cash ?? 0)}
              accent="bg-amber-500/10"
            />
            {!canFinancial && (
              <>
                <StatCard
                  icon={<Ban className="w-4 h-4 text-rose-400" />}
                  label="Pedidos anulados"
                  value={cancelledSales.length.toLocaleString('es-CO')}
                  accent="bg-rose-500/10"
                />
                <StatCard
                  icon={<Trash2 className="w-4 h-4 text-red-400" />}
                  label="Pedidos eliminados"
                  value={deletedOrdersAudit.length.toLocaleString('es-CO')}
                  accent="bg-red-500/10"
                />
              </>
            )}
          </div>
        )}

        {/* Navigation Tabs within Reportes */}
        <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-xl p-1.5 overflow-x-auto scrollbar-none">
          <button
            onClick={() => setActiveTab('resumen')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${activeTab === 'resumen'
              ? 'bg-amber-500 text-slate-950'
              : 'text-slate-400 hover:text-slate-100'
              }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            Resumen y Gráficas
          </button>
          {canViewWaiters && (
            <button
              onClick={() => setActiveTab('tomadores')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${activeTab === 'tomadores'
                ? 'bg-cyan-500 text-slate-950'
                : 'text-cyan-300 hover:bg-cyan-950/40'
                }`}
            >
              <Users className="w-3.5 h-3.5" />
              Tomadores de Pedidos ({waiterLeaderboard.length})
            </button>
          )}
          <button
            onClick={() => setActiveTab('cierres')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${activeTab === 'cierres'
              ? 'bg-amber-500 text-slate-950'
              : 'text-slate-400 hover:text-slate-100'
              }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            Cierres y Turnos ({closedCashSessions.length})
          </button>
          <button
            onClick={() => setActiveTab('facturas')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${activeTab === 'facturas'
              ? 'bg-amber-500 text-slate-950'
              : 'text-slate-400 hover:text-slate-100'
              }`}
          >
            <Receipt className="w-3.5 h-3.5" />
            Facturas ({periodSales.length})
          </button>
          <button
            onClick={() => setActiveTab('anulados')}
            className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${activeTab === 'anulados'
              ? 'bg-rose-500 text-white'
              : 'text-rose-300 hover:bg-rose-950/40'
              }`}
          >
            <FileX2 className="w-3.5 h-3.5" />
            Anulados y Eliminados ({cancelledPlusDeletedCount})
          </button>
          {canFinancial && (
            <button
              onClick={() => setActiveTab('auditoria')}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${activeTab === 'auditoria'
                ? 'bg-purple-500 text-white'
                : 'text-slate-400 hover:text-slate-100'
                }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              Auditoría ({auditLogs.length})
            </button>
          )}
        </div>

        {/* ── TAB: TOMADORES DE PEDIDOS (Admin y Cajero) ── */}
        {activeTab === 'tomadores' && canViewWaiters && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <StatCard
                icon={<Users className="w-4 h-4 text-cyan-400" />}
                label="Tomadores activos"
                value={String(displayedWaiterLeaderboard.length)}
                accent="bg-cyan-500/10"
              />
              <StatCard
                icon={<DollarSign className="w-4 h-4 text-emerald-400" />}
                label="Total vendido (cobrado)"
                value={fmt(displayedWaiterLeaderboard.reduce((s, w) => s + w.completedTotal, 0))}
                accent="bg-emerald-500/10"
              />
              <StatCard
                icon={<Clock className="w-4 h-4 text-amber-400" />}
                label="Pendiente en mesas"
                value={fmt(displayedWaiterLeaderboard.reduce((s, w) => s + w.pendingTotal, 0))}
                accent="bg-amber-500/10"
              />
              <StatCard
                icon={<Coins className="w-4 h-4 text-sky-400" />}
                label="Propinas cobradas"
                value={fmt(displayedWaiterLeaderboard.reduce((s, w) => s + w.completedTips, 0))}
                accent="bg-sky-500/10"
              />
            </div>

            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-cyan-400" />
                  <div>
                    <h2 className="font-bold text-sm text-slate-200">
                      Ventas por Tomador de Pedidos (
                      {waiterDateFilter === 'ALL'
                        ? `${dateFrom} → ${dateTo}`
                        : availableWaiterPeriods.find((p) => p.key === waiterDateFilter)?.label ??
                        waiterDateFilter}
                      )
                    </h2>
                    <p className="text-[11px] text-slate-400">
                      Agrupa y despliega por días, semanas o meses; filtra por período específico sin saturar la vista.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Buscador rápido */}
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input
                      type="text"
                      value={waiterSearch}
                      onChange={(e) => {
                        setWaiterSearch(e.target.value);
                        setWaitersPage(1);
                      }}
                      placeholder="Buscar tomador o mesa…"
                      className="bg-slate-950 border border-slate-700 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500 w-44"
                    />
                  </div>

                  {/* Selector de agrupación: Días / Semanas / Meses */}
                  <div className="flex bg-slate-950 p-0.5 rounded-xl border border-slate-800">
                    {(
                      [
                        { key: 'day', label: 'Días' },
                        { key: 'week', label: 'Semanas' },
                        { key: 'month', label: 'Meses' },
                      ] as { key: PeriodGroupMode; label: string }[]
                    ).map((m) => (
                      <button
                        key={m.key}
                        type="button"
                        onClick={() => {
                          setWaiterGroupMode(m.key);
                          setWaiterDateFilter('ALL');
                          setWaitersPage(1);
                          setWaiterPeriodPages({});
                          setWaiterOrderPages({});
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${waiterGroupMode === m.key
                          ? 'bg-cyan-500 text-slate-950 shadow'
                          : 'text-slate-400 hover:text-slate-200'
                          }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {/* Filtro de período acorde al modo */}
                  {availableWaiterPeriods.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      <select
                        value={waiterDateFilter}
                        onChange={(e) => {
                          setWaiterDateFilter(e.target.value);
                          setWaitersPage(1);
                          setWaiterPeriodPages({});
                          setWaiterOrderPages({});
                        }}
                        className="bg-slate-950 border border-cyan-500/40 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-100 outline-none focus:border-cyan-400 max-w-[230px]"
                      >
                        <option value="ALL">
                          {waiterGroupMode === 'day'
                            ? `Todos los días (${availableWaiterPeriods.length})`
                            : waiterGroupMode === 'week'
                              ? `Todas las semanas (${availableWaiterPeriods.length})`
                              : `Todos los meses (${availableWaiterPeriods.length})`}
                        </option>
                        {availableWaiterPeriods.map((p) => (
                          <option key={p.key} value={p.key}>
                            {p.label} · {fmt(p.total)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              </div>

              {loadingWaiters ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Skeleton key={i} className="h-12" />
                  ))}
                </div>
              ) : displayedWaiterLeaderboard.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500">
                  No hay pedidos registrados en este período / filtro.
                </div>
              ) : (
                <>
                  <div className="divide-y divide-slate-800">
                    {(() => {
                      const { paged: pagedWaiters, safePage: wSafePage } = paginateSlice(
                        displayedWaiterLeaderboard,
                        waitersPage,
                        10
                      );
                      return pagedWaiters.map((w, idx) => {
                        const rankNum = (wSafePage - 1) * 10 + idx + 1;
                        const expanded = expandedWaiterId === w.waiterId;
                        // Agrupar las órdenes de este tomador por Día, Semana o Mes según waiterGroupMode
                        const byPeriodMap = new Map<
                          string,
                          { label: string; items: typeof w.contributions }
                        >();
                        for (const c of w.contributions) {
                          const dStr = toBogotaDateStr(new Date(c.completedAt ?? c.createdAt));
                          const { key, label } = getPeriodKeyAndLabel(dStr, waiterGroupMode);
                          if (!byPeriodMap.has(key)) {
                            byPeriodMap.set(key, { label, items: [] });
                          }
                          byPeriodMap.get(key)!.items.push(c);
                        }
                        const periodGroups = Array.from(byPeriodMap.entries())
                          .sort(([a], [b]) => b.localeCompare(a))
                          .map(([pKey, grp]) => ({
                            key: pKey,
                            label: grp.label,
                            items: grp.items.sort(
                              (a, b) =>
                                new Date(b.completedAt ?? b.createdAt).getTime() -
                                new Date(a.completedAt ?? a.createdAt).getTime()
                            ),
                            completedSum: grp.items
                              .filter((x) => x.status === 'completed')
                              .reduce((acc, x) => acc + x.totalWithTip, 0),
                            tipsSum: grp.items
                              .filter((x) => x.status === 'completed')
                              .reduce((acc, x) => acc + x.tipShare, 0),
                          }));

                        const curPeriodPage = waiterPeriodPages[w.waiterId] ?? 1;
                        const { paged: pagedPeriods } = paginateSlice(periodGroups, curPeriodPage, 6);
                        const periodUnitLabel =
                          waiterGroupMode === 'day'
                            ? periodGroups.length === 1
                              ? 'día'
                              : 'días'
                            : waiterGroupMode === 'week'
                              ? periodGroups.length === 1
                                ? 'semana'
                                : 'semanas'
                              : periodGroups.length === 1
                                ? 'mes'
                                : 'meses';

                        return (
                          <div key={w.waiterId} className="bg-slate-900/60">
                            <button
                              type="button"
                              onClick={() => setExpandedWaiterId(expanded ? null : w.waiterId)}
                              className="w-full px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-800/40 text-left transition-colors"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <span className="w-6 h-6 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-xs font-black flex items-center justify-center shrink-0">
                                  {rankNum}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-bold text-sm text-slate-100">{w.waiterName}</span>
                                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-400 uppercase font-bold">
                                      {w.role === 'toma_pedidos' ? 'Tomador' : w.role}
                                    </span>
                                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 font-semibold">
                                      {periodGroups.length} {periodUnitLabel}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-slate-400 mt-0.5">
                                    {w.completedCount} cobrada(s) · {w.pendingCount} abierta(s) · {w.itemsSoldCount} prod. ·{' '}
                                    {w.tablesServed.length} mesa(s)
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center gap-4 ml-auto">
                                {w.pendingTotal > 0 && (
                                  <div className="text-right">
                                    <p className="text-[10px] text-amber-400/80 uppercase font-bold">En mesa</p>
                                    <p className="text-xs font-mono font-bold text-amber-300">{fmt(w.pendingTotal)}</p>
                                  </div>
                                )}
                                {w.completedTips > 0 && (
                                  <div className="text-right hidden sm:block">
                                    <p className="text-[10px] text-sky-400/80 uppercase font-bold">Propinas</p>
                                    <p className="text-xs font-mono font-bold text-sky-300">{fmt(w.completedTips)}</p>
                                  </div>
                                )}
                                <div className="text-right">
                                  <p className="text-[10px] text-emerald-400/80 uppercase font-bold">Total Cobrado</p>
                                  <p className="text-base font-mono font-black text-emerald-400">{fmt(w.completedTotal)}</p>
                                </div>
                                {expanded ? (
                                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                                ) : (
                                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                                )}
                              </div>
                            </button>

                            {expanded && (
                              <div className="px-4 pb-4 pt-2 bg-slate-950/60 border-t border-slate-800/70 space-y-2.5">
                                {pagedPeriods.map((dg, dIdx) => {
                                  const dateKey = `${w.waiterId}::${waiterGroupMode}::${dg.key}`;
                                  const isDateOpen =
                                    openWaiterDates[dateKey] ?? (dIdx === 0 || waiterDateFilter !== 'ALL');
                                  const curOrderPage = waiterOrderPages[dateKey] ?? 1;
                                  const { paged: pagedOrders } = paginateSlice(dg.items, curOrderPage, 8);
                                  return (
                                    <div key={dg.key} className="border border-slate-800 rounded-xl overflow-hidden bg-slate-900/70">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setOpenWaiterDates((prev) => ({
                                            ...prev,
                                            [dateKey]: !isDateOpen,
                                          }))
                                        }
                                        className="w-full px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 hover:bg-slate-800/60 text-left transition-colors"
                                      >
                                        <div className="flex items-center gap-2">
                                          <Calendar className="w-3.5 h-3.5 text-cyan-400" />
                                          <span className="text-xs font-bold text-slate-100 capitalize">
                                            {dg.label}
                                          </span>
                                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 font-semibold">
                                            {dg.items.length} orden(es)
                                          </span>
                                          {dg.tipsSum > 0 && (
                                            <span className="text-[10px] text-sky-300 font-mono">
                                              · Prop: {fmt(dg.tipsSum)}
                                            </span>
                                          )}
                                        </div>
                                        <div className="flex items-center gap-2">
                                          <span className="text-xs font-mono font-black text-emerald-400">
                                            {fmt(dg.completedSum)}
                                          </span>
                                          {isDateOpen ? (
                                            <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                                          ) : (
                                            <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                                          )}
                                        </div>
                                      </button>

                                      {isDateOpen && (
                                        <div className="border-t border-slate-800 bg-slate-950/60">
                                          <div className="p-2.5 grid grid-cols-1 md:grid-cols-2 gap-2">
                                            {pagedOrders.map((c) => (
                                              <div
                                                key={`${c.saleId}-${c.waiterId}`}
                                                className="bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-xs flex items-start justify-between gap-2"
                                              >
                                                <div className="min-w-0">
                                                  <div className="flex items-center gap-1.5 flex-wrap">
                                                    <span className="font-mono font-bold text-amber-400">#{c.invoiceNumber}</span>
                                                    <span className="text-slate-200 font-semibold truncate">{c.tableRef}</span>
                                                    <span
                                                      className={`text-[9px] px-1.5 py-0.5 rounded-full font-bold uppercase ${c.status === 'completed'
                                                        ? 'bg-emerald-500/15 text-emerald-300'
                                                        : 'bg-amber-500/15 text-amber-300'
                                                        }`}
                                                    >
                                                      {c.status === 'completed' ? 'Cobrada' : 'Pendiente'}
                                                    </span>
                                                    {c.isSharedTable && (
                                                      <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-semibold">
                                                        Mesa compartida
                                                      </span>
                                                    )}
                                                  </div>
                                                  <p className="text-[10px] text-slate-500 mt-0.5">
                                                    {new Date(c.completedAt ?? c.createdAt).toLocaleDateString('es-CO', {
                                                      day: '2-digit',
                                                      month: 'short',
                                                    })}{' '}
                                                    ·{' '}
                                                    {new Date(c.completedAt ?? c.createdAt).toLocaleTimeString('es-CO', {
                                                      hour: '2-digit',
                                                      minute: '2-digit',
                                                    })}
                                                    {c.tipShare > 0 ? ` · Propina: ${fmt(c.tipShare)}` : ''}
                                                  </p>
                                                </div>
                                                <span className="font-mono font-black text-slate-100 shrink-0">
                                                  {fmt(c.totalWithTip)}
                                                </span>
                                              </div>
                                            ))}
                                          </div>
                                          <PaginationBar
                                            page={curOrderPage}
                                            pageSize={8}
                                            totalItems={dg.items.length}
                                            onPageChange={(nextP) =>
                                              setWaiterOrderPages((prev) => ({ ...prev, [dateKey]: nextP }))
                                            }
                                            compact
                                          />
                                        </div>
                                      )}
                                    </div>
                                  );
                                })}

                                <PaginationBar
                                  page={curPeriodPage}
                                  pageSize={6}
                                  totalItems={periodGroups.length}
                                  onPageChange={(nextP) =>
                                    setWaiterPeriodPages((prev) => ({ ...prev, [w.waiterId]: nextP }))
                                  }
                                  compact
                                  className="rounded-xl border border-slate-800"
                                />
                              </div>
                            )}
                          </div>
                        );
                      });
                    })()}
                  </div>
                  <PaginationBar
                    page={waitersPage}
                    pageSize={10}
                    totalItems={displayedWaiterLeaderboard.length}
                    onPageChange={setWaitersPage}
                  />
                </>
              )}
            </div>
          </div>
        )}

        {/* ── TAB 1: RESUMEN Y GRÁFICAS ── */}
        {activeTab === 'resumen' && (
          <div className="space-y-5">
            {/* Charts row: line + donut */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-2xl p-5">
                <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-200 flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-amber-400" />
                      Ventas por{' '}
                      {chartGranularity === 'turno'
                        ? 'turno'
                        : chartGranularity === 'day'
                          ? 'día'
                          : chartGranularity === 'week'
                            ? 'semana'
                            : chartGranularity === 'month'
                              ? 'mes (día a día)'
                              : chartGranularity === 'months'
                                ? 'meses'
                                : chartGranularity === 'year'
                                  ? 'año (Ene – Dic)'
                                  : 'años'}
                    </h2>
                    {chartSubtitle && (
                      <p className="text-[11px] text-slate-400 mt-0.5">{chartSubtitle}</p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                      {(
                        [
                          { key: 'turno', label: 'Turno' },
                          { key: 'day', label: 'Día' },
                          { key: 'week', label: 'Semana' },
                          { key: 'month', label: 'Mes' },
                          { key: 'months', label: 'Meses' },
                          { key: 'year', label: 'Año' },
                          { key: 'years', label: 'Años' },
                        ] as { key: ChartGranularity; label: string }[]
                      ).map((m) => (
                        <button
                          key={m.key}
                          type="button"
                          onClick={() => setChartGranularity(m.key)}
                          className={`px-2 py-1 rounded-md text-[10px] font-bold transition-all ${chartGranularity === m.key
                            ? 'bg-amber-500 text-slate-950'
                            : 'text-slate-400 hover:text-slate-200'
                            }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                      <button
                        type="button"
                        onClick={() => setChartStyle('bar')}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold transition-all ${chartStyle === 'bar'
                          ? 'bg-cyan-500 text-slate-950'
                          : 'text-slate-400 hover:text-slate-200'
                          }`}
                      >
                        Barras
                      </button>
                      <button
                        type="button"
                        onClick={() => setChartStyle('line')}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold transition-all ${chartStyle === 'line'
                          ? 'bg-cyan-500 text-slate-950'
                          : 'text-slate-400 hover:text-slate-200'
                          }`}
                      >
                        Línea
                      </button>
                    </div>
                  </div>
                </div>

                {/* Sub-selector en Turno para alternar Hora a hora vs Comparar turnos */}
                {chartGranularity === 'turno' && preset === 'turno' && (
                  <div className="flex items-center gap-1.5 mb-3">
                    <button
                      type="button"
                      onClick={() => setTurnoChartView('hourly')}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-all ${turnoChartView === 'hourly'
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                        }`}
                    >
                      Hora a hora (turno actual)
                    </button>
                    <button
                      type="button"
                      onClick={() => setTurnoChartView('sessions')}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-bold border transition-all ${turnoChartView === 'sessions'
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                        : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                        }`}
                    >
                      Comparar últimos turnos
                    </button>
                  </div>
                )}

                {loadingChartSeries ? (
                  <Skeleton className="h-[240px]" />
                ) : chartStyle === 'bar' ? (
                  <ColumnChart points={chartSeries} height={240} formatValue={fmt} />
                ) : (
                  <MiniLineChart points={chartSeries} height={240} formatValue={fmt} />
                )}

                {!loadingChartSeries && chartSeries.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-slate-800 flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] text-slate-400">
                    <span>
                      Total gráfico:{' '}
                      <strong className="text-amber-400 font-mono">{fmt(chartTotal)}</strong>
                    </span>
                    <span>
                      Ventas:{' '}
                      <strong className="text-emerald-400 font-mono">{chartCountTotal}</strong>
                    </span>
                    {chartPeak && chartPeak.value > 0 && (
                      <span>
                        Pico:{' '}
                        <strong className="text-cyan-300 font-mono">
                          {fmt(chartPeak.value)}
                        </strong>{' '}
                        ({chartPeak.fullLabel ?? chartPeak.label})
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
                <h2 className="text-sm font-bold text-slate-200 mb-4 flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-amber-400" />
                  Métodos de pago
                </h2>
                {loadingCharts ? (
                  <Skeleton className="h-36" />
                ) : (
                  <DonutChart segments={donutSegments} formatValue={fmt} size={120} />
                )}
              </div>
            </div>

            {/* Top products bar chart */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <h2 className="text-sm font-bold text-slate-200 flex items-center gap-2">
                  <ShoppingBag className="w-4 h-4 text-amber-400" />
                  Top 10 productos más vendidos
                </h2>
                <div className="flex items-center gap-2">
                  {fiadosTotal !== null && (
                    <span className="text-xs px-2.5 py-1 rounded-lg bg-rose-950/40 border border-rose-500/30 text-rose-300 font-bold flex items-center gap-1.5">
                      <CreditCard className="w-3.5 h-3.5" />
                      Fiados activos: {fmt(fiadosTotal)}
                    </span>
                  )}
                  <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                    <button
                      onClick={() => setTopMetric('revenue')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${topMetric === 'revenue' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
                        }`}
                    >
                      Ingresos ($)
                    </button>
                    <button
                      onClick={() => setTopMetric('qty')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${topMetric === 'qty' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
                        }`}
                    >
                      Unidades
                    </button>
                  </div>
                </div>
              </div>
              {loadingProducts ? (
                <div className="space-y-3">
                  {Array.from({ length: 5 }).map((_, i) => (
                    <Skeleton key={i} className="h-7" />
                  ))}
                </div>
              ) : (
                <BarChart
                  items={barItems}
                  formatValue={topMetric === 'revenue' ? fmt : (v) => `${v} u.`}
                  maxBars={10}
                />
              )}
            </div>

            {/* Low stock warnings */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400" />
                <h2 className="font-bold text-sm text-slate-200">Alertas de Stock Mínimo</h2>
              </div>
              {loadingStock ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <Skeleton key={i} className="h-9" />
                  ))}
                </div>
              ) : lowStock.length === 0 ? (
                <p className="py-8 text-center text-emerald-400 text-sm font-semibold">
                  ✓ Todo el inventario está sobre los mínimos configurados.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider">
                      <tr>
                        <th className="py-2 px-5 text-left">Producto</th>
                        <th className="py-2 px-5 text-center">Stock Actual</th>
                        <th className="py-2 px-5 text-center">Mínimo</th>
                        <th className="py-2 px-5 text-center">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {lowStock.map((item) => (
                        <tr key={item.id} className="bg-rose-950/10 hover:bg-rose-950/20">
                          <td className="py-2.5 px-5 font-bold text-slate-200">{item.name}</td>
                          <td className="py-2.5 px-5 text-center font-black font-mono text-rose-400">
                            {item.stock}
                          </td>
                          <td className="py-2.5 px-5 text-center font-mono text-slate-400">
                            {item.min_stock_alert}
                          </td>
                          <td className="py-2.5 px-5 text-center">
                            {item.stock === 0 ? (
                              <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-400 text-[10px] font-bold">
                                AGOTADO
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full bg-orange-500/20 text-orange-400 text-[10px] font-bold">
                                BAJO
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── TAB: CIERRES DE CAJA Y TURNOS ACTUALES ── */}
        {activeTab === 'cierres' && (
          <div className="space-y-6">
            {/* 1. Turnos Actuales en Vivo */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
              <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-950/40">
                <div className="flex items-center gap-2">
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                  <h2 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                    <Coins className="w-4 h-4 text-emerald-400" />
                    Turnos Actuales en Vivo ({openCashSessions.length})
                  </h2>
                </div>
                <span className="text-xs text-slate-400">
                  Sesiones de caja abiertas en este momento
                </span>
              </div>

              {loadingCierres ? (
                <div className="p-4 space-y-2">
                  <Skeleton className="h-16" />
                </div>
              ) : openCashSessions.length === 0 ? (
                <div className="py-8 text-center text-slate-500 text-xs">
                  No hay cajas ni turnos abiertos en este momento.
                </div>
              ) : (
                <div className="divide-y divide-slate-800">
                  {openCashSessions.map((sess) => (
                    <div
                      key={sess.id}
                      className="p-4 flex flex-wrap items-center justify-between gap-4 bg-emerald-950/10 hover:bg-emerald-950/20 transition-colors"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold text-[10px] uppercase border border-emerald-500/30">
                            🟢 En Turno
                          </span>
                          <p className="text-sm font-black text-slate-100">
                            {sess.profiles?.full_name ?? 'Cajero de turno'}
                          </p>
                        </div>
                        <p className="text-xs text-slate-400">
                          Apertura: {new Date(sess.opened_at).toLocaleString('es-CO')}
                        </p>
                      </div>

                      <div className="flex items-center gap-6 text-right font-mono">
                        <div>
                          <p className="text-[10px] text-slate-500 uppercase font-bold">Base Inicial</p>
                          <p className="text-sm font-bold text-slate-300">{fmt(sess.initial_cash)}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-slate-500 uppercase font-bold">Efectivo Esperado</p>
                          <p className="text-sm font-bold text-emerald-400">{fmt(sess.expected_cash ?? 0)}</p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleExportShiftExcel(sess)}
                          disabled={exportingShiftId === sess.id}
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500 text-emerald-300 hover:text-slate-950 border border-emerald-500/40 text-xs font-bold transition-all shadow-sm disabled:opacity-50"
                        >
                          {exportingShiftId === sess.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                          )}
                          Excel Turno
                        </button>
                        <button
                          type="button"
                          onClick={() => handlePrintCashSession(sess)}
                          disabled={printingCierreId === sess.id}
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 hover:text-amber-200 border border-slate-700 text-xs font-bold transition-all shadow-sm disabled:opacity-50"
                        >
                          {printingCierreId === sess.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Printer className="w-3.5 h-3.5 text-amber-400" />
                          )}
                          Imprimir Arqueo en Vivo (80mm)
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 2. Historial de Cierres de Caja */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
              <div className="px-5 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-950/40">
                <div className="flex items-center gap-2 flex-wrap">
                  <History className="w-4 h-4 text-amber-400" />
                  <h2 className="text-sm font-bold text-slate-100">
                    Historial de Cierres de Caja ({closedCashSessions.length})
                  </h2>
                  {profile?.role === 'cajero' && (
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-bold text-slate-300">
                      Solo lectura
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex bg-slate-950 p-0.5 rounded-lg border border-slate-800">
                    <button
                      type="button"
                      onClick={() => {
                        setCierresScope('all');
                        setCierresPage(1);
                      }}
                      className={`px-2.5 py-1 rounded-md text-[10px] font-bold transition-all ${cierresScope === 'all'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                        }`}
                    >
                      Todos los días
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCierresScope('period');
                        setCierresPage(1);
                      }}
                      className={`px-2.5 py-1 rounded-md text-[10px] font-bold transition-all ${cierresScope === 'period'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                        }`}
                    >
                      Solo período filtrado
                    </button>
                  </div>
                  <p className="text-xs text-slate-400 font-mono">
                    {cierresScope === 'all' ? 'Histórico completo' : `${dateFrom} → ${dateTo}`}
                  </p>
                </div>
              </div>

              {loadingCierres ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Skeleton key={i} className="h-10" />
                  ))}
                </div>
              ) : closedCashSessions.length === 0 ? (
                <div className="py-12 text-center text-slate-500 text-xs">
                  {cierresScope === 'all'
                    ? 'Aún no hay turnos cerrados registrados.'
                    : `No se encontraron turnos cerrados en el rango seleccionado (${dateFrom} a ${dateTo}).`}
                </div>
              ) : (() => {
                const { paged: pagedCierres, safePage: safeCierresPage } = paginateSlice(closedCashSessions, cierresPage, 12);
                return (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                          <tr>
                            <th className="py-2.5 px-4 text-left">Fecha Cierre</th>
                            <th className="py-2.5 px-4 text-left">Cajero</th>
                            <th className="py-2.5 px-4 text-right">Base Inicial</th>
                            <th className="py-2.5 px-4 text-right">Efectivo Esperado</th>
                            <th className="py-2.5 px-4 text-right">Efectivo Contado</th>
                            <th className="py-2.5 px-4 text-right">Diferencia</th>
                            <th className="py-2.5 px-4 text-left">Notas / Modo</th>
                            <th className="py-2.5 px-4 text-center">Acción</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {pagedCierres.map((sess) => {
                            const diff = sess.difference ?? 0;
                            return (
                              <tr
                                key={sess.id}
                                className={`hover:bg-slate-800/40 transition-colors ${diff >= 0 ? 'bg-emerald-950/5' : 'bg-rose-950/5'
                                  }`}
                              >
                                <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                  {sess.closed_at ? new Date(sess.closed_at).toLocaleString('es-CO') : '—'}
                                </td>
                                <td className="py-2.5 px-4 text-slate-200 font-semibold">
                                  {sess.profiles?.full_name ?? '—'}
                                </td>
                                <td className="py-2.5 px-4 text-right font-mono text-slate-300">
                                  {fmt(sess.initial_cash)}
                                </td>
                                <td className="py-2.5 px-4 text-right font-mono text-slate-300">
                                  {fmt(sess.expected_cash ?? 0)}
                                </td>
                                <td className="py-2.5 px-4 text-right font-mono text-slate-300">
                                  {fmt(sess.actual_cash ?? 0)}
                                </td>
                                <td
                                  className={`py-2.5 px-4 text-right font-black font-mono ${diff >= 0 ? 'text-emerald-400' : 'text-rose-400'
                                    }`}
                                >
                                  {diff >= 0 ? '+' : ''}
                                  {fmt(diff)}
                                </td>
                                <td className="py-2.5 px-4 text-slate-400 max-w-[14rem] truncate text-xs">
                                  {(sess.auto_closed || sess.notes?.includes('Cierre automático')) && (
                                    <span className="inline-block mr-1.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
                                      Auto
                                    </span>
                                  )}
                                  {sess.notes || '—'}
                                </td>
                                <td className="py-2.5 px-4 text-center whitespace-nowrap">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleExportShiftExcel(sess)}
                                      disabled={exportingShiftId === sess.id}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500 text-emerald-300 hover:text-slate-950 border border-emerald-500/40 font-bold text-[11px] transition-all disabled:opacity-50"
                                      title="Exportar Excel exclusivo de este turno (pagos e inventario)"
                                    >
                                      {exportingShiftId === sess.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <FileSpreadsheet className="w-3.5 h-3.5" />
                                      )}
                                      <span>Excel</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handlePrintCashSession(sess)}
                                      disabled={printingCierreId === sess.id}
                                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/30 font-bold text-[11px] transition-all disabled:opacity-50"
                                      title="Imprimir tirilla térmica de 80mm de este cierre"
                                    >
                                      {printingCierreId === sess.id ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      ) : (
                                        <Printer className="w-3.5 h-3.5" />
                                      )}
                                      <span>Imprimir Cierre</span>
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        {closedCashSessions.length > 0 && (
                          <tfoot className="bg-slate-950 border-t-2 border-slate-700 font-mono font-black">
                            <tr>
                              <td colSpan={2} className="py-3 px-4 text-xs text-slate-300 uppercase tracking-wider">
                                TOTALES ({closedCashSessions.length} cierres)
                              </td>
                              <td className="py-3 px-4 text-right text-slate-300">
                                {fmt(closedCashSessions.reduce((acc, s) => acc + Number(s.initial_cash ?? 0), 0))}
                              </td>
                              <td className="py-3 px-4 text-right text-slate-300">
                                {fmt(closedCashSessions.reduce((acc, s) => acc + Number(s.expected_cash ?? 0), 0))}
                              </td>
                              <td className="py-3 px-4 text-right text-slate-300">
                                {fmt(closedCashSessions.reduce((acc, s) => acc + Number(s.actual_cash ?? 0), 0))}
                              </td>
                              <td
                                className={`py-3 px-4 text-right ${closedCashSessions.reduce((acc, s) => acc + Number(s.difference ?? 0), 0) >= 0
                                  ? 'text-emerald-400'
                                  : 'text-rose-400'
                                  }`}
                              >
                                {fmt(closedCashSessions.reduce((acc, s) => acc + Number(s.difference ?? 0), 0))}
                              </td>
                              <td colSpan={2} />
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                    <PaginationBar
                      page={safeCierresPage}
                      pageSize={12}
                      totalItems={closedCashSessions.length}
                      onPageChange={setCierresPage}
                    />
                  </>
                );
              })()}
            </div>
          </div>
        )}

        {/* ── TAB 2: FACTURAS DEL PERÍODO ── */}
        {activeTab === 'facturas' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <h2 className="font-bold text-sm text-slate-200 flex items-center gap-2">
                <Receipt className="w-4 h-4 text-amber-400" />
                Facturas y Comandas del Período ({periodSales.length})
              </h2>
            </div>
            {loadingCharts ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-9" />
                ))}
              </div>
            ) : periodSales.length === 0 ? (
              <p className="py-8 text-center text-slate-500 text-xs">
                Sin facturas registradas en el rango seleccionado.
              </p>
            ) : (() => {
              const { paged: pagedFacturas, safePage: safeFacturasPage } = paginateSlice(periodSales, facturasPage, facturasPageSize);
              return (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="py-2 px-4 text-left"># Factura</th>
                          <th className="py-2 px-4 text-left">Fecha</th>
                          <th className="py-2 px-4 text-left">Mesa / Ref</th>
                          <th className="py-2 px-4 text-left">Pago</th>
                          <th className="py-2 px-4 text-right">Total</th>
                          <th className="py-2 px-4 text-center">Estado</th>
                          {(canVoidSale || canDeleteSale) && (
                            <th className="py-2 px-4 text-right">Acción</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {pagedFacturas.map((s) => {
                          const isCompleted = ['completada', 'paid', 'completed'].includes(String(s.status));
                          return (
                            <tr
                              key={s.id}
                              className={`hover:bg-slate-800/40 ${!isCompleted ? 'opacity-60' : ''}`}
                            >
                              <td className="py-2.5 px-4 font-mono font-bold text-amber-400">
                                #{s.invoice_number}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                {new Date(s.completed_at ?? s.paid_at ?? s.created_at).toLocaleString('es-CO')}
                              </td>
                              <td className="py-2.5 px-4 text-slate-200">{s.table_or_reference}</td>
                              <td className="py-2.5 px-4 text-slate-300">
                                {formatPaymentSummary(s)}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-100">
                                {fmt(s.total ?? s.subtotal ?? 0)}
                              </td>
                              <td className="py-2.5 px-4 text-center">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${isCompleted
                                    ? 'bg-emerald-500/20 text-emerald-400'
                                    : 'bg-rose-500/20 text-rose-400'
                                    }`}
                                >
                                  {isCompleted ? 'Cobrada' : 'Anulada'}
                                </span>
                              </td>
                              {(canVoidSale || canDeleteSale) && (
                                <td className="py-2.5 px-4 text-right">
                                  <div className="inline-flex items-center gap-1.5 justify-end">
                                    {canVoidSale && isCompleted && (
                                      <button
                                        disabled={voidingId === s.id}
                                        onClick={() => handleVoidSale(s)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-500/30 text-[11px] font-bold disabled:opacity-50"
                                        title="Anular factura y reintegrar inventario"
                                      >
                                        <Ban className="w-3 h-3" />
                                        Anular
                                      </button>
                                    )}
                                    {canDeleteSale && (
                                      <button
                                        disabled={voidingId === s.id}
                                        onClick={() => handleDeleteSale(s)}
                                        className="inline-flex items-center gap-1 p-1 rounded-lg bg-red-950/60 hover:bg-red-900 text-red-300 border border-red-500/40 text-[11px] font-bold disabled:opacity-50"
                                        title="Eliminar factura permanentemente"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    page={safeFacturasPage}
                    pageSize={facturasPageSize}
                    totalItems={periodSales.length}
                    onPageChange={setFacturasPage}
                    onPageSizeChange={setFacturasPageSize}
                    pageSizeOptions={[15, 30, 50]}
                  />
                </>
              );
            })()}
          </div>
        )}

        {/* ── TAB 3: PEDIDOS ANULADOS Y ELIMINADOS ── */}
        {activeTab === 'anulados' && (
          <div className="space-y-5">
            {/* Sub-sección 1: Pedidos / Facturas Anuladas */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-sm text-rose-300 flex items-center gap-2">
                  <Ban className="w-4 h-4 text-rose-400" />
                  Pedidos y Facturas Anuladas ({cancelledSales.length})
                </h2>
                <span className="text-xs font-mono text-rose-400 font-bold">
                  Valor anulado: {fmt(cancelledSales.reduce((s, r) => s + Number(r.total ?? r.subtotal ?? 0), 0))}
                </span>
              </div>
              {loadingCharts ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <Skeleton key={i} className="h-9" />
                  ))}
                </div>
              ) : cancelledSales.length === 0 ? (
                <p className="py-8 text-center text-slate-500 text-xs">
                  No hay pedidos ni facturas anuladas en el rango seleccionado.
                </p>
              ) : (() => {
                const { paged: pagedCancelled, safePage: safeCancelledPage } = paginateSlice(cancelledSales, cancelledPage, 12);
                return (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                          <tr>
                            <th className="py-2 px-4 text-left"># Comanda/Fact</th>
                            <th className="py-2 px-4 text-left">Fecha</th>
                            <th className="py-2 px-4 text-left">Mesa / Ref</th>
                            <th className="py-2 px-4 text-right">Valor</th>
                            <th className="py-2 px-4 text-left">Anulado por</th>
                            <th className="py-2 px-4 text-left">Motivo</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {pagedCancelled.map((s) => {
                            const audit = cancelAuditBySaleId.get(s.id);
                            return (
                              <tr key={s.id} className="hover:bg-rose-950/10">
                                <td className="py-2.5 px-4 font-mono font-bold text-rose-400">
                                  #{s.invoice_number}
                                </td>
                                <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                  {new Date(audit?.created_at ?? s.created_at).toLocaleString('es-CO')}
                                </td>
                                <td className="py-2.5 px-4 text-slate-200">{s.table_or_reference}</td>
                                <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-200">
                                  {fmt(s.total ?? s.subtotal ?? 0)}
                                </td>
                                <td className="py-2.5 px-4 text-slate-300">
                                  {audit?.profiles?.full_name ?? audit?.details?.actor_name ?? '—'}
                                </td>
                                <td className="py-2.5 px-4 text-slate-400 max-w-xs truncate">
                                  {audit?.reason ?? 'Anulada en el sistema'}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <PaginationBar
                      page={safeCancelledPage}
                      pageSize={12}
                      totalItems={cancelledSales.length}
                      onPageChange={setCancelledPage}
                    />
                  </>
                );
              })()}
            </div>

            {/* Sub-sección 2: Pedidos Eliminados Permanentemente */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold text-sm text-red-300 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-red-400" />
                  Pedidos Eliminados Permanentemente ({deletedOrdersAudit.length})
                </h2>
              </div>
              {loadingAudit ? (
                <div className="p-4 space-y-2">
                  {Array.from({ length: 3 }).map((_, i) => (
                    <Skeleton key={i} className="h-9" />
                  ))}
                </div>
              ) : deletedOrdersAudit.length === 0 ? (
                <p className="py-8 text-center text-slate-500 text-xs">
                  No hay pedidos eliminados en el rango seleccionado.
                </p>
              ) : (() => {
                const { paged: pagedDeleted, safePage: safeDeletedPage } = paginateSlice(deletedOrdersAudit, deletedPage, 12);
                return (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                          <tr>
                            <th className="py-2 px-4 text-left"># Comanda/Fact</th>
                            <th className="py-2 px-4 text-left">Fecha Eliminación</th>
                            <th className="py-2 px-4 text-left">Mesa / Ref</th>
                            <th className="py-2 px-4 text-right">Valor</th>
                            <th className="py-2 px-4 text-center">Estado Previo</th>
                            <th className="py-2 px-4 text-left">Eliminado por</th>
                            <th className="py-2 px-4 text-left">Motivo</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800">
                          {pagedDeleted.map((log) => (
                            <tr key={log.id} className="hover:bg-red-950/15">
                              <td className="py-2.5 px-4 font-mono font-bold text-red-400">
                                {log.details?.invoice ? `#${log.details.invoice}` : '—'}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                                {new Date(log.created_at).toLocaleString('es-CO')}
                              </td>
                              <td className="py-2.5 px-4 text-slate-200">
                                {log.details?.table ?? '—'}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-200">
                                {fmt(Number(log.details?.total ?? log.details?.subtotal ?? 0))}
                              </td>
                              <td className="py-2.5 px-4 text-center">
                                <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 text-[10px] uppercase">
                                  {log.details?.status_before_delete ?? '—'}
                                </span>
                              </td>
                              <td className="py-2.5 px-4 text-slate-300">
                                {log.profiles?.full_name ?? log.details?.actor_name ?? 'Admin'}
                              </td>
                              <td className="py-2.5 px-4 text-slate-400 max-w-xs truncate">
                                {log.reason ?? '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <PaginationBar
                      page={safeDeletedPage}
                      pageSize={12}
                      totalItems={deletedOrdersAudit.length}
                      onPageChange={setDeletedPage}
                    />
                  </>
                );
              })()}
            </div>
          </div>
        )}

        {/* ── TAB 4: AUDITORÍA COMPLETA ── */}
        {activeTab === 'auditoria' && canFinancial && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-purple-400" />
              <h2 className="font-bold text-sm text-slate-200">
                Log de Auditoría — Acciones Críticas ({auditLogs.length})
              </h2>
            </div>
            {loadingAudit ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-9" />
                ))}
              </div>
            ) : (() => {
              const { paged: pagedAudit, safePage: safeAuditPage } = paginateSlice(auditLogs, auditPage, 15);
              return (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="py-2 px-4 text-left">Fecha</th>
                          <th className="py-2 px-4 text-left">Acción</th>
                          <th className="py-2 px-4 text-left">Detalle</th>
                          <th className="py-2 px-4 text-left">Usuario</th>
                          <th className="py-2 px-4 text-left">Motivo</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {auditLogs.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-8 text-center text-slate-500">
                              Sin registros de auditoría.
                            </td>
                          </tr>
                        ) : (
                          pagedAudit.map((log) => (
                            <tr key={log.id} className="hover:bg-slate-800/40">
                              <td className="py-2 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                                {new Date(log.created_at).toLocaleString('es-CO')}
                              </td>
                              <td className="py-2 px-4 font-bold text-purple-300">
                                {ACTION_LABELS[log.action] ?? log.action}
                              </td>
                              <td className="py-2 px-4 text-slate-300 font-mono text-[11px]">
                                {formatAuditDetails(log)}
                              </td>
                              <td className="py-2 px-4 text-slate-300">
                                {log.profiles?.full_name ?? log.details?.actor_name ?? 'Sistema'}
                              </td>
                              <td className="py-2 px-4 text-slate-500 max-w-xs truncate">
                                {log.reason ?? '—'}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    page={safeAuditPage}
                    pageSize={15}
                    totalItems={auditLogs.length}
                    onPageChange={setAuditPage}
                  />
                </>
              );
            })()}
          </div>
        )}
      </div>
      {canConfigPrinter && (
        <PrinterSettingsModal
          open={printerModalOpen}
          onClose={() => setPrinterModalOpen(false)}
        />
      )}
    </SidebarLayout>
  );
}
