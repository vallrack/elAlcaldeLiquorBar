'use client';

import { useEffect, useState, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import { BarChart, MiniLineChart, DonutChart, StatCard } from '@/components/Charts';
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
} from 'lucide-react';
import { useRouter } from 'next/navigation';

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

interface AuditEntry {
  id: string;
  action: string;
  target_entity: string;
  created_at: string;
  reason?: string;
  profiles?: { full_name: string };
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

interface RecentSale {
  id: string;
  invoice_number: number;
  table_or_reference: string;
  payment_method: string | null;
  total: number;
  status: string;
  completed_at: string | null;
  created_at: string;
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
  return { from: toStr, to: toStr };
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

const PAYMENT_LABELS: Record<string, string> = {
  efectivo: 'Efectivo',
  nequi: 'Nequi',
  daviplata: 'Daviplata',
  bancolombia: 'Bancolombia',
  tarjeta: 'Datáfono',
  fiado: 'Fiado',
};

const PAYMENT_COLORS: Record<string, string> = {
  efectivo: '#10b981',
  nequi: '#38bdf8',
  daviplata: '#a78bfa',
  bancolombia: '#f59e0b',
  tarjeta: '#fb7185',
  fiado: '#ec4899',
};

// ─── Skeleton ─────────────────────────────────────────────────────────────────

function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse bg-slate-800 rounded-xl ${className}`} />;
}

// ─── Main Page ────────────────────────────────────────────────────────────────

type Preset = 'hoy' | 'semana' | 'mes' | 'custom';

export default function ReportesPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Date range
  const [preset, setPreset] = useState<Preset>('mes');
  const [dateFrom, setDateFrom] = useState(() => getDateRange('mes').from);
  const [dateTo, setDateTo] = useState(() => getDateRange('mes').to);

  // Data
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [topProducts, setTopProducts] = useState<TopProduct[]>([]);
  const [topMetric, setTopMetric] = useState<'revenue' | 'qty'>('revenue');
  const [lowStock, setLowStock] = useState<LowStockItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [dailySales, setDailySales] = useState<DailySale[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethodGroup[]>([]);
  const [recentSales, setRecentSales] = useState<RecentSale[]>([]);
  const [fiadosTotal, setFiadosTotal] = useState<number | null>(null);

  // Loading states
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [loadingCharts, setLoadingCharts] = useState(true);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [loadingStock, setLoadingStock] = useState(true);
  const [loadingAudit, setLoadingAudit] = useState(true);
  const [voidingId, setVoidingId] = useState<string | null>(null);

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
      if (!data || !['super_admin', 'admin'].includes(data.role)) {
        router.replace('/pos');
        return;
      }
      setProfile(data);
      setAuthLoading(false);
    })();
  }, [router]);

  // ─── Loaders ─────────────────────────────────────────────────────────────

  const loadSummary = useCallback(
    async (from: string, to: string) => {
      setLoadingSummary(true);
      const { data } = await supabase.rpc('get_sales_summary', {
        p_date_from: from,
        p_date_to: to,
      });
      if (data) setSummary(data);
      setLoadingSummary(false);
    },
    []
  );

  const loadCharts = useCallback(async (from: string, to: string) => {
    setLoadingCharts(true);

    // Daily sales from sales table (en zona horaria Colombia -05:00)
    const { data: salesRows } = await supabase
      .from('sales')
      .select('id, invoice_number, table_or_reference, payment_method, status, completed_at, created_at, total')
      .in('status', ['completada', 'anulada'])
      .gte('completed_at', from + 'T00:00:00-05:00')
      .lte('completed_at', to + 'T23:59:59-05:00')
      .order('completed_at', { ascending: false });

    const completedRows = (salesRows ?? []).filter((r) => r.status === 'completada');
    setRecentSales((salesRows ?? []).slice(0, 40) as RecentSale[]);

    // Group by day on the frontend in Bogota timezone
    const dateArr = generateDateArray(from, to);
    const byDate: Record<string, { revenue: number; count: number }> = {};
    for (const d of dateArr) byDate[d] = { revenue: 0, count: 0 };
    for (const row of completedRows) {
      const ts = (row.completed_at ?? row.created_at) as string;
      const day = toBogotaDateStr(new Date(ts));
      if (byDate[day]) {
        byDate[day].revenue += Number(row.total ?? 0);
        byDate[day].count += 1;
      }
    }
    setDailySales(dateArr.map((d) => ({ date: d, revenue: byDate[d].revenue, count: byDate[d].count })));

    const pmGroup: Record<string, number> = {};
    for (const row of completedRows) {
      const pm = row.payment_method ?? 'efectivo';
      pmGroup[pm] = (pmGroup[pm] ?? 0) + Number(row.total ?? 0);
    }
    setPaymentMethods(
      Object.entries(pmGroup).map(([payment_method, total]) => ({ payment_method, total }))
    );

    // Total fiados pendientes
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

    setLoadingCharts(false);
  }, []);

  const loadTopProducts = useCallback(async (from: string, to: string) => {
    setLoadingProducts(true);
    const { data } = await supabase.rpc('get_top_products', {
      p_date_from: from,
      p_date_to: to,
      p_limit: 10,
    });
    if (data) setTopProducts(data);
    setLoadingProducts(false);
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
    const { data } = await supabase
      .from('audit_logs')
      .select('*, profiles(full_name)')
      .order('created_at', { ascending: false })
      .limit(50);
    if (data) setAuditLogs(data);
    setLoadingAudit(false);
  }, []);

  const loadAll = useCallback(
    (from: string, to: string) => {
      void loadSummary(from, to);
      void loadCharts(from, to);
      void loadTopProducts(from, to);
      void loadLowStock();
      void loadAudit();
    },
    [loadSummary, loadCharts, loadTopProducts, loadLowStock, loadAudit]
  );

  useEffect(() => {
    if (!authLoading && profile) {
      loadAll(dateFrom, dateTo);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, profile]);

  // ─── Preset handler ───────────────────────────────────────────────────────

  function applyPreset(p: Preset) {
    setPreset(p);
    if (p !== 'custom') {
      const { from, to } = getDateRange(p);
      setDateFrom(from);
      setDateTo(to);
      loadAll(from, to);
    }
  }

  function handleFilter() {
    loadAll(dateFrom, dateTo);
  }

  async function handleVoidSale(sale: RecentSale) {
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
    loadAll(dateFrom, dateTo);
  }

  async function handleDeleteSale(sale: RecentSale) {
    if (!confirm(`¿ELIMINAR DEFINITIVAMENTE la Factura #${sale.invoice_number} de ${sale.table_or_reference} (${fmt(sale.total)})?\n\nEsta acción borrará el registro por completo de la base de datos y no se puede deshacer.`)) return;
    setVoidingId(sale.id);
    const { error } = await supabase.rpc('delete_order', {
      p_sale_id: sale.id,
      p_reason: 'Eliminada desde Reportes por ' + (profile?.full_name || 'admin'),
    });
    setVoidingId(null);
    if (error) {
      alert(error.message);
      return;
    }
    loadAll(dateFrom, dateTo);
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

  const linePoints = dailySales.map((d) => ({
    label: d.date.slice(5), // MM-DD
    value: d.revenue,
  }));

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
    { key: 'hoy', label: 'Hoy' },
    { key: 'semana', label: 'Esta semana' },
    { key: 'mes', label: 'Este mes' },
    { key: 'custom', label: 'Personalizado' },
  ];

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-4 md:p-6 space-y-6 max-w-7xl w-full mx-auto">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-xl font-extrabold text-amber-400 flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-amber-500" />
            Reportes y Analítica
          </h1>
        </div>

        {/* Date filter */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap gap-3 items-end">
          <div className="flex flex-wrap gap-2">
            {PRESET_BUTTONS.map((btn) => (
              <button
                key={btn.key}
                onClick={() => applyPreset(btn.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  preset === btn.key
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
          <p className="text-[11px] text-slate-500 ml-auto">
            {dateFrom} → {dateTo}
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
              label="Total ventas"
              value={(summary?.total_sales ?? 0).toLocaleString('es-CO')}
              accent="bg-amber-500/10"
            />
            <StatCard
              icon={<DollarSign className="w-4 h-4 text-emerald-400" />}
              label="Ingresos brutos"
              value={fmt(summary?.total_revenue ?? 0)}
              accent="bg-emerald-500/10"
            />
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
          </div>
        )}

        {/* Charts row: line + donut */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Daily sales line chart */}
          <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-2xl p-5">
            <h2 className="text-sm font-bold text-slate-200 mb-4 flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-amber-400" />
              Ventas por día
            </h2>
            {loadingCharts ? (
              <Skeleton className="h-36" />
            ) : (
              <MiniLineChart points={linePoints} height={140} formatValue={fmt} />
            )}
          </div>

          {/* Payment method donut */}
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
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
                    topMetric === 'revenue' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
                  }`}
                >
                  Ingresos ($)
                </button>
                <button
                  onClick={() => setTopMetric('qty')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold ${
                    topMetric === 'qty' ? 'bg-amber-500 text-slate-950' : 'text-slate-400'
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

        {/* Historial de facturas / Anulación */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
            <h2 className="font-bold text-sm text-slate-200 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-amber-400" />
              Facturas del Período ({recentSales.length})
            </h2>
          </div>
          {loadingCharts ? (
            <div className="p-4 space-y-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-9" />
              ))}
            </div>
          ) : recentSales.length === 0 ? (
            <p className="py-8 text-center text-slate-500 text-xs">
              Sin facturas completadas en el rango seleccionado.
            </p>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                  <tr>
                    <th className="py-2 px-4 text-left"># Factura</th>
                    <th className="py-2 px-4 text-left">Fecha</th>
                    <th className="py-2 px-4 text-left">Mesa / Ref</th>
                    <th className="py-2 px-4 text-left">Pago</th>
                    <th className="py-2 px-4 text-right">Total</th>
                    <th className="py-2 px-4 text-center">Estado</th>
                    <th className="py-2 px-4 text-right">Acción</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {recentSales.map((s) => (
                    <tr key={s.id} className={`hover:bg-slate-800/40 ${s.status === 'anulada' ? 'opacity-50' : ''}`}>
                      <td className="py-2.5 px-4 font-mono font-bold text-amber-400">#{s.invoice_number}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                        {new Date(s.completed_at ?? s.created_at).toLocaleString('es-CO')}
                      </td>
                      <td className="py-2.5 px-4 text-slate-200">{s.table_or_reference}</td>
                      <td className="py-2.5 px-4 capitalize text-slate-300">
                        {PAYMENT_LABELS[s.payment_method ?? ''] ?? s.payment_method ?? '—'}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-100">
                        {fmt(s.total)}
                      </td>
                      <td className="py-2.5 px-4 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            s.status === 'completada'
                              ? 'bg-emerald-500/20 text-emerald-400'
                              : 'bg-rose-500/20 text-rose-400'
                          }`}
                        >
                          {s.status === 'completada' ? 'Cobrada' : 'Anulada'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5 justify-end">
                          {s.status === 'completada' && (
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
                          <button
                            disabled={voidingId === s.id}
                            onClick={() => handleDeleteSale(s)}
                            className="inline-flex items-center gap-1 p-1 rounded-lg bg-red-950/60 hover:bg-red-900 text-red-300 border border-red-500/40 text-[11px] font-bold disabled:opacity-50"
                            title="Eliminar factura permanentemente de la BD (Solo Admin)"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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

        {/* Audit log — super_admin only */}
        {profile?.role === 'super_admin' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-purple-400" />
              <h2 className="font-bold text-sm text-slate-200">Log de Auditoría — Acciones Críticas</h2>
            </div>
            {loadingAudit ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-9" />
                ))}
              </div>
            ) : (
              <div className="overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                    <tr>
                      <th className="py-2 px-4 text-left">Fecha</th>
                      <th className="py-2 px-4 text-left">Acción</th>
                      <th className="py-2 px-4 text-left">Entidad</th>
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
                      auditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-800/40">
                          <td className="py-2 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                            {new Date(log.created_at).toLocaleString('es-CO')}
                          </td>
                          <td className="py-2 px-4 font-bold text-purple-300">{log.action}</td>
                          <td className="py-2 px-4 text-slate-400 capitalize">{log.target_entity}</td>
                          <td className="py-2 px-4 text-slate-300">
                            {log.profiles?.full_name ?? '—'}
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
            )}
          </div>
        )}
      </div>
    </SidebarLayout>
  );
}
