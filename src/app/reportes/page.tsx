'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { AppNav } from '@/components/AppNav';
import { BarChart3, TrendingUp, AlertTriangle, ShieldAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';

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
  id: string; name: string; stock: number; min_stock_alert: number;
}

interface AuditEntry {
  id: string; action: string; target_entity: string;
  created_at: string; reason?: string;
  profiles?: { full_name: string };
}

export default function ReportesPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ role: string } | null>(null);
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [topProducts, setTopProducts] = useState<TopProduct[]>([]);
  const [lowStock, setLowStock] = useState<LowStockItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [dateFrom, setDateFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }
      const { data } = await supabase.from('profiles').select('role').eq('id', user.id).single();
      if (!data || !['super_admin', 'admin'].includes(data.role)) { router.replace('/pos'); return; }
      setProfile(data);
      await loadAll();
      setLoading(false);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadAll() {
    await Promise.all([loadSummary(), loadTopProducts(), loadLowStock(), loadAudit()]);
  }

  async function loadSummary() {
    const { data } = await supabase.rpc('get_sales_summary', {
      p_date_from: dateFrom,
      p_date_to: dateTo,
    });
    if (data) setSummary(data);
  }

  async function loadTopProducts() {
    const { data } = await supabase.rpc('get_top_products', {
      p_date_from: dateFrom,
      p_date_to: dateTo,
      p_limit: 10,
    });
    if (data) setTopProducts(data);
  }

  async function loadLowStock() {
    const { data } = await supabase
      .from('products')
      .select('id, name, stock, min_stock_alert')
      .eq('active', true)
      .eq('is_combo', false)
      .filter('stock', 'lte', 'min_stock_alert')
      .order('stock');
    if (data) setLowStock(data);
  }

  async function loadAudit() {
    const { data } = await supabase
      .from('audit_logs')
      .select('*, profiles(full_name)')
      .order('created_at', { ascending: false })
      .limit(50);
    if (data) setAuditLogs(data);
  }

  const fmt = (n: number) => `$${(n ?? 0).toLocaleString('es-CO')}`;

  if (loading) return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center">
      <div className="w-10 h-10 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <AppNav role={profile?.role} />
      <div className="p-4 space-y-5 max-w-6xl w-full mx-auto">

      {/* Header + Filtros de Fecha */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-extrabold text-amber-400 flex items-center gap-2">
          <BarChart3 className="w-6 h-6 text-brand-400" /> Reportes y Analítica
        </h1>
        <div className="flex items-center gap-2">
          <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
            className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-brand-500" />
          <span className="text-slate-400 text-xs">a</span>
          <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
            className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-brand-500" />
          <button onClick={loadAll}
            className="px-4 py-1.5 bg-brand-500 hover:bg-brand-400 text-slate-950 rounded-lg text-xs font-bold">
            Filtrar
          </button>
        </div>
      </div>

      {/* KPIs */}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: 'Ventas', value: summary.total_sales, unit: 'facturas', color: 'text-slate-100' },
            { label: 'Ingresos Brutos', value: fmt(summary.total_revenue), color: 'text-amber-400' },
            { label: 'Costo de Ventas', value: fmt(summary.total_cost), color: 'text-rose-400' },
            { label: 'Utilidad Bruta', value: fmt(summary.gross_profit), color: 'text-emerald-400' },
            { label: 'Gastos / Egresos', value: fmt(summary.total_expenses), color: 'text-orange-400' },
            { label: 'Efectivo Neto Caja', value: fmt(summary.net_cash), color: 'text-teal-300' },
          ].map(kpi => (
            <div key={kpi.label} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-1">
              <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">{kpi.label}</p>
              <p className={`text-lg font-black font-mono ${kpi.color}`}>{kpi.value}</p>
              {kpi.unit && <p className="text-[10px] text-slate-500">{kpi.unit}</p>}
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">

        {/* Top Productos */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-brand-400" />
            <h2 className="font-bold text-sm">Productos Más Vendidos</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider">
                <tr>
                  <th className="py-2 px-4 text-left">#</th>
                  <th className="py-2 px-4 text-left">Producto</th>
                  <th className="py-2 px-4 text-center">Unidades</th>
                  <th className="py-2 px-4 text-right">Ingresos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {topProducts.length === 0 ? (
                  <tr><td colSpan={4} className="py-6 text-center text-slate-500">Sin datos para el período.</td></tr>
                ) : topProducts.map((p, i) => (
                  <tr key={i} className="hover:bg-slate-800/50">
                    <td className="py-2 px-4 font-bold text-slate-500">{i + 1}</td>
                    <td className="py-2 px-4 font-semibold text-slate-200">{p.product_name}</td>
                    <td className="py-2 px-4 text-center font-mono font-bold text-slate-200">{p.total_qty}</td>
                    <td className="py-2 px-4 text-right font-mono font-bold text-amber-400">{fmt(p.total_revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Stock Bajo */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400" />
            <h2 className="font-bold text-sm">Alertas de Stock Mínimo</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider">
                <tr>
                  <th className="py-2 px-4 text-left">Producto</th>
                  <th className="py-2 px-4 text-center">Stock Actual</th>
                  <th className="py-2 px-4 text-center">Mínimo Config.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {lowStock.length === 0 ? (
                  <tr><td colSpan={3} className="py-6 text-center text-emerald-400 font-semibold">✓ Todo el inventario sobre mínimos.</td></tr>
                ) : lowStock.map(item => (
                  <tr key={item.id} className="bg-rose-950/10 hover:bg-rose-950/20">
                    <td className="py-2.5 px-4 font-bold text-slate-200">{item.name}</td>
                    <td className="py-2.5 px-4 text-center font-black font-mono text-rose-400">{item.stock}</td>
                    <td className="py-2.5 px-4 text-center font-mono text-slate-400">{item.min_stock_alert}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Log de Auditoría (solo Super Admin) */}
      {profile?.role === 'super_admin' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-purple-400" />
            <h2 className="font-bold text-sm">Log de Auditoría — Acciones Críticas</h2>
          </div>
          <div className="overflow-x-auto max-h-72 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-950 text-slate-400 text-[10px] uppercase tracking-wider sticky top-0">
                <tr>
                  <th className="py-2 px-4 text-left">Fecha</th>
                  <th className="py-2 px-4 text-left">Acción</th>
                  <th className="py-2 px-4 text-left">Entidad</th>
                  <th className="py-2 px-4 text-left">Usuario</th>
                  <th className="py-2 px-4 text-left">Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {auditLogs.map(log => (
                  <tr key={log.id} className="hover:bg-slate-800/50">
                    <td className="py-2 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(log.created_at).toLocaleString('es-CO')}
                    </td>
                    <td className="py-2 px-4 font-bold text-purple-300">{log.action}</td>
                    <td className="py-2 px-4 text-slate-400 capitalize">{log.target_entity}</td>
                    <td className="py-2 px-4 text-slate-300">{log.profiles?.full_name ?? '—'}</td>
                    <td className="py-2 px-4 text-slate-500 max-w-xs truncate">{log.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
