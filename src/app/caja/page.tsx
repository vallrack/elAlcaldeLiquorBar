'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import {
  autoCloseExpiredCashSessions,
  getCashAutoCloseSettings,
  getSessionScheduledCloseInfo,
  saveCashShiftScheduleSettings,
  CashAutoCloseSettings,
  resetShiftOperationalState,
  getRecoverablePendingSummary,
  recoverClosedShiftPendingAccounts,
  RecoverablePendingSummary,
} from '@/lib/cashAutoClose';
import {
  Coins,
  Plus,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Clock,
  ChevronDown,
  ChevronRight,
  History,
  ArrowDownCircle,
  Printer,
  Lock,
  Timer,
  Users,
  FileSpreadsheet,
  RefreshCw,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { openCashCloseInDedicatedWindow, printFullCashSessionClose } from '@/lib/printer';
import { PrinterSettingsModal } from '@/components/PrinterSettingsModal';
import { loadPrinterSettings } from '@/lib/printerSettings';
import { expandSalePayments, PaymentSplitItem } from '@/lib/paymentBreakdown';
import { exportCashSessionShiftExcel } from '@/lib/excelExport';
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

// ─── Types ───────────────────────────────────────────────────────────────────

interface Profile {
  id: string;
  full_name: string;
  role: string;
}

interface CashSession {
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
  cashier_id?: string;
  profiles?: { full_name: string } | null;
}

interface Expense {
  id: string;
  category: string;
  description: string;
  amount: number;
  from_cash_drawer: boolean;
  created_at: string;
  profiles?: { full_name: string } | null;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const EXPENSE_CATEGORIES = [
  'Hielo',
  'Domicilio',
  'Proveedor menor',
  'Aseo / Insumos',
  'Publicidad',
  'Gastos Bancarios',
  'Otros',
];

const fmt = (n: number) => `$${(n ?? 0).toLocaleString('es-CO')}`;
const fmtDate = (s: string) => new Date(s).toLocaleString('es-CO');

function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse bg-slate-800 rounded-xl ${className}`} />;
}

// ─── Expandable Session Row ────────────────────────────────────────────────

function ClosedSessionRow({ session, isLast }: { session: CashSession; isLast: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [loadingExp, setLoadingExp] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [exportingShift, setExportingShift] = useState(false);
  const diff = session.difference ?? 0;

  async function handleExportShift(e: React.MouseEvent) {
    e.stopPropagation();
    setExportingShift(true);
    try {
      await exportCashSessionShiftExcel(supabase, {
        ...session,
        cashier_name: session.profiles?.full_name ?? 'Caja',
      });
    } catch (err) {
      console.error('Error exportando Excel del turno:', err);
      alert('No se pudo exportar el Excel de este turno.');
    } finally {
      setExportingShift(false);
    }
  }

  async function handlePrint(e: React.MouseEvent) {
    e.stopPropagation();
    setPrinting(true);
    try {
      await printFullCashSessionClose(session, supabase);
    } catch (err) {
      console.error('Error al imprimir cierre de caja:', err);
    } finally {
      setPrinting(false);
    }
  }

  async function handleExpand() {
    if (!expanded) {
      setLoadingExp(true);
      const { data, error } = await supabase
        .from('expenses')
        .select('*, profiles(full_name)')
        .eq('session_id', session.id)
        .order('created_at');
      if (error) {
        const { data: plain } = await supabase
          .from('expenses')
          .select('*')
          .eq('session_id', session.id)
          .order('created_at');
        setExpenses((plain ?? []) as Expense[]);
      } else {
        setExpenses((data ?? []) as Expense[]);
      }
      setLoadingExp(false);
    }
    setExpanded((v) => !v);
  }

  return (
    <>
      <tr
        className={`cursor-pointer hover:bg-slate-800/50 transition-colors ${diff >= 0 ? 'bg-emerald-950/5' : 'bg-rose-950/5'
          }`}
        onClick={handleExpand}
      >
        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
          {session.closed_at ? fmtDate(session.closed_at) : '—'}
        </td>
        <td className="py-2.5 px-4 text-slate-200 font-semibold">
          {session.profiles?.full_name ?? '—'}
        </td>
        <td className="py-2.5 px-4 text-right font-mono text-slate-300">
          {fmt(session.initial_cash)}
        </td>
        <td className="py-2.5 px-4 text-right font-mono text-slate-300">
          {fmt(session.expected_cash ?? 0)}
        </td>
        <td className="py-2.5 px-4 text-right font-mono text-slate-300">
          {fmt(session.actual_cash ?? 0)}
        </td>
        <td
          className={`py-2.5 px-4 text-right font-black font-mono ${diff >= 0 ? 'text-emerald-400' : 'text-rose-400'
            }`}
        >
          {diff >= 0 ? '+' : ''}
          {fmt(diff)}
        </td>
        <td className="py-2.5 px-4 text-slate-500 max-w-[14rem] truncate text-xs">
          {(session.auto_closed || session.notes?.includes('Cierre automático')) && (
            <span className="inline-block mr-1.5 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
              Auto
            </span>
          )}
          {session.notes ?? '—'}
        </td>
        <td className="py-2 px-3 text-center whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
          <div className="inline-flex items-center gap-1.5">
            <button
              type="button"
              title="Exportar Excel completo de este turno"
              onClick={handleExportShift}
              disabled={exportingShift}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500 text-emerald-300 hover:text-slate-950 border border-emerald-500/40 font-bold text-[11px] transition-all disabled:opacity-50"
            >
              {exportingShift ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-3.5 h-3.5" />
              )}
              <span>Excel</span>
            </button>
            <button
              type="button"
              title="Imprimir Ticket Térmico de Cierre"
              onClick={handlePrint}
              disabled={printing}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/10 hover:bg-amber-500 text-amber-300 hover:text-slate-950 border border-amber-500/30 font-bold text-[11px] transition-all disabled:opacity-50"
            >
              {printing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Printer className="w-3.5 h-3.5" />
              )}
              <span>Ticket</span>
            </button>
          </div>
        </td>
        <td className="py-2.5 px-3 text-center">
          {expanded ? (
            <ChevronDown className="w-4 h-4 text-slate-400 mx-auto" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-400 mx-auto" />
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="bg-slate-950/60">
          <td colSpan={9} className="px-6 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-800">
              <div>
                <p className="text-xs font-bold text-slate-200">
                  Comprobante de Turno — ID #{session.id.slice(0, 8)}
                </p>
                <p className="text-[11px] text-slate-400">
                  Abierto: {session.opened_at ? fmtDate(session.opened_at) : '—'} · Cerrado:{' '}
                  {session.closed_at ? fmtDate(session.closed_at) : '—'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportShift}
                  disabled={exportingShift}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500 text-emerald-300 hover:text-slate-950 border border-emerald-500/40 font-black text-xs transition-all shadow-md disabled:opacity-50"
                >
                  {exportingShift ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                  )}
                  Exportar Excel del Turno
                </button>
                <button
                  type="button"
                  onClick={handlePrint}
                  disabled={printing}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs transition-all shadow-md disabled:opacity-50"
                >
                  {printing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Printer className="w-3.5 h-3.5" />
                  )}
                  Re-imprimir Ticket Térmico (80mm)
                </button>
              </div>
            </div>
            {loadingExp ? (
              <div className="space-y-2">
                <Skeleton className="h-6" />
                <Skeleton className="h-6" />
              </div>
            ) : expenses.length === 0 ? (
              <p className="text-xs text-slate-500 py-1">Sin gastos registrados en este turno.</p>
            ) : (
              <div className="space-y-1">
                <p className="text-[10px] text-slate-500 uppercase tracking-wider mb-2 font-bold">
                  Gastos del turno
                </p>
                {expenses.map((exp) => (
                  <div
                    key={exp.id}
                    className="flex items-center gap-3 text-xs bg-slate-900/80 rounded-lg px-3 py-2"
                  >
                    <span className="text-slate-500 font-mono text-[10px] w-32 shrink-0">
                      {new Date(exp.created_at).toLocaleTimeString('es-CO')}
                    </span>
                    <span className="text-slate-400 w-28 shrink-0">{exp.category}</span>
                    <span className="flex-1 text-slate-300">{exp.description}</span>
                    <span className="font-mono font-bold text-rose-400 shrink-0">
                      -{fmt(exp.amount)}
                    </span>
                    {exp.from_cash_drawer && (
                      <span className="text-[10px] text-orange-400 bg-orange-500/10 px-1.5 py-0.5 rounded">
                        Caja
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function CajaPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Active session
  const [session, setSession] = useState<CashSession | null>(null);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [shiftSales, setShiftSales] = useState<{ method: string; count: number; total: number }[]>([]);
  const [shiftWaiters, setShiftWaiters] = useState<WaiterLeaderboardRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // After close
  const [closedResult, setClosedResult] = useState<CashSession | null>(null);
  const [closedShiftSales, setClosedShiftSales] = useState<{ method: string; count: number; total: number }[]>([]);
  const [closedShiftWaiters, setClosedShiftWaiters] = useState<WaiterLeaderboardRow[]>([]);

  // Forms
  const [initialCash, setInitialCash] = useState('');
  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [expModal, setExpModal] = useState(false);
  const [expForm, setExpForm] = useState({
    category: 'Hielo',
    description: '',
    amount: '',
    from_cash_drawer: true,
  });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [printerModalOpen, setPrinterModalOpen] = useState(false);
  const [printerWidthLabel, setPrinterWidthLabel] = useState('58mm');
  const [exportingExcel, setExportingExcel] = useState(false);

  useEffect(() => {
    setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    const sync = () => setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    window.addEventListener('alb-printer-settings-changed', sync);
    return () => window.removeEventListener('alb-printer-settings-changed', sync);
  }, []);

  // Tabs
  const [tab, setTab] = useState<'turno' | 'historial'>('turno');

  // Historial
  const [closedSessions, setClosedSessions] = useState<CashSession[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [expensesPage, setExpensesPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [pendingOrdersCount, setPendingOrdersCount] = useState(0);

  // Cierre automático programado
  const [autoCloseSettings, setAutoCloseSettings] = useState<CashAutoCloseSettings>({
    auto_close_enabled: true,
    shift_start_time: '18:00',
    auto_close_time: '03:00',
    timezone: 'America/Bogota',
  });
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleNotice, setScheduleNotice] = useState<string | null>(null);
  const [recoverableInfo, setRecoverableInfo] = useState<RecoverablePendingSummary | null>(null);
  const [recoveringShift, setRecoveringShift] = useState(false);
  const closeSectionRef = useRef<HTMLDivElement>(null);
  const actualCashInputRef = useRef<HTMLInputElement>(null);

  const isAdmin = profile?.role === 'super_admin' || profile?.role === 'admin';
  const isSuperAdmin = profile?.role === 'super_admin';
  const canManageShiftSchedule = ['super_admin', 'admin', 'cajero'].includes(profile?.role ?? '');
  const { can } = useRolePermissions(profile?.role);
  const canViewWaiters = can('ver_ventas_meseros');
  const canConfigPrinter = can('configurar_impresora');
  const canPrintTickets = can('imprimir_tickets');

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
      if (!data) return;
      const { map: permMap } = await loadRolePermissionsMap();
      if (!hasPermission(permMap, data.role, 'caja')) {
        router.replace('/pedidos');
        return;
      }
      setProfile(data);
      setAuthLoading(false);
    })();
  }, [router]);

  // ─── Fetch active session ─────────────────────────────────────────────────

  const fetchSession = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let data: CashSession | null = null;
      const res = await supabase
        .from('cash_sessions')
        .select('*, profiles(full_name)')
        .eq('status', 'abierta')
        .order('opened_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (res.error) {
        const fallback = await supabase
          .from('cash_sessions')
          .select('*')
          .eq('status', 'abierta')
          .order('opened_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (fallback.error) throw fallback.error;
        data = fallback.data as CashSession | null;
      } else {
        data = res.data as CashSession | null;
      }

      setSession(data ?? null);

      const { count: pendCount } = await supabase
        .from('sales')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pendiente');
      setPendingOrdersCount(pendCount ?? 0);

      if (data) {
        const expRes = await supabase
          .from('expenses')
          .select('*, profiles(full_name)')
          .eq('session_id', data.id)
          .order('created_at', { ascending: false });

        if (expRes.error) {
          const expFallback = await supabase
            .from('expenses')
            .select('*')
            .eq('session_id', data.id)
            .order('created_at', { ascending: false });
          if (expFallback.error) throw expFallback.error;
          setExpenses((expFallback.data ?? []) as Expense[]);
        } else {
          setExpenses((expRes.data ?? []) as Expense[]);
        }

        // Ventas de este turno agrupadas por método de pago + por tomador de pedidos
        const [{ data: rawSalesRows, error: salesWaiterErr }, { data: profs }] = await Promise.all([
          supabase
            .from('sales')
            .select(`
              id,
              invoice_number,
              table_or_reference,
              payment_method,
              payment_breakdown,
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
            .eq('cash_session_id', data.id),
          supabase.from('profiles').select('id, full_name, role'),
        ]);

        let effectiveSales = rawSalesRows as
          | (WaiterSaleInput & { payment_method?: string | null; payment_breakdown?: PaymentSplitItem[] | null })[]
          | null;
        if (salesWaiterErr) {
          const { data: fallbackSales } = await supabase
            .from('sales')
            .select('id, invoice_number, table_or_reference, payment_method, subtotal, tip_amount, total, status, created_at, completed_at, paid_at')
            .eq('cash_session_id', data.id);
          effectiveSales = (fallbackSales ?? []).map((r) => ({ ...r, payment_breakdown: null })) as unknown as typeof effectiveSales;
        }

        const salesRows = (effectiveSales ?? []).filter((s) =>
          ['completada', 'paid', 'completed'].includes(String(s.status))
        );

        const map = new Map<string, { count: number; total: number }>();
        for (const s of salesRows) {
          const splits = expandSalePayments({
            payment_method: s.payment_method ?? 'efectivo',
            payment_breakdown: s.payment_breakdown ?? null,
            total: s.total,
            subtotal: s.subtotal,
          });
          for (const sp of splits) {
            if (!map.has(sp.method)) map.set(sp.method, { count: 0, total: 0 });
            const cur = map.get(sp.method)!;
            cur.count += 1;
            cur.total += sp.amount;
          }
        }
        setShiftSales(
          Array.from(map.entries()).map(([method, v]) => ({ method, ...v }))
        );

        const profMap = new Map<string, { full_name: string; role: string }>(
          (profs ?? []).map((p: { id: string; full_name: string; role: string }) => [
            p.id,
            { full_name: p.full_name, role: p.role },
          ])
        );
        setShiftWaiters(
          buildWaiterLeaderboard(
            salesRows as unknown as WaiterSaleInput[],
            profMap
          )
        );
      } else {
        setExpenses([]);
        setShiftSales([]);
        setShiftWaiters([]);
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Error cargando sesión');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const { data, error: histErr } = await supabase
        .from('cash_sessions')
        .select('*, profiles(full_name)')
        .in('status', ['cerrada', 'closed'])
        .order('closed_at', { ascending: false })
        .limit(500);
      if (histErr) {
        const [{ data: plain }, { data: profs }] = await Promise.all([
          supabase
            .from('cash_sessions')
            .select('*')
            .in('status', ['cerrada', 'closed'])
            .order('closed_at', { ascending: false })
            .limit(500),
          supabase.from('profiles').select('id, full_name'),
        ]);
        const profMap = new Map<string, string>(
          (profs ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name])
        );
        const hydrated = ((plain ?? []) as (CashSession & { user_id?: string | null })[]).map((row) => {
          const cid = row.cashier_id ?? row.user_id ?? null;
          return {
            ...row,
            profiles: cid && profMap.has(cid) ? { full_name: profMap.get(cid)! } : null,
          };
        });
        setClosedSessions(hydrated);
      } else {
        setClosedSessions((data ?? []) as CashSession[]);
      }
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && profile) {
      (async () => {
        const isSuper = profile.role === 'super_admin';
        const [res, cfg, recSummary] = await Promise.all([
          autoCloseExpiredCashSessions(),
          getCashAutoCloseSettings(),
          isSuper ? getRecoverablePendingSummary() : Promise.resolve(null),
        ]);
        setAutoCloseSettings(cfg);
        setRecoverableInfo(isSuper ? recSummary : null);
        if (res.closed_count > 0) {
          const cancelled = res.reset_result?.cancelled_pending_count ?? 0;
          const released = res.reset_result?.released_tables_count ?? 0;
          setScheduleNotice(
            `Se cerró automáticamente ${res.closed_count} turno(s) vencido(s) (${res.auto_close_time}).` +
            (cancelled > 0 || released > 0
              ? ` Turno reiniciado: ${cancelled} comanda(s) pendiente(s) anulada(s) y ${released} mesa(s) liberada(s).`
              : '')
          );
        } else if (res.blocked_by_pending) {
          setScheduleNotice(
            `⚠ Auto-cierre pausado (${res.auto_close_time} COL): hay ${res.pending_count ?? 0} cuenta(s) por cobrar (${fmt(res.pending_total ?? 0)}) abiertas en mesas. El turno sigue abierto para protegerlas.`
          );
        }
        await fetchSession();
      })();

      const timer = setInterval(async () => {
        const res = await autoCloseExpiredCashSessions();
        if (res.closed_count > 0) {
          setScheduleNotice(
            `Turno cerrado automáticamente por horario cumplido (${res.auto_close_time} hora Colombia).`
          );
          await fetchSession();
          await fetchHistory();
          if (profile.role === 'super_admin') {
            setRecoverableInfo(await getRecoverablePendingSummary());
          }
        } else if (res.blocked_by_pending) {
          setScheduleNotice(
            `⚠ Auto-cierre pausado (${res.auto_close_time} COL): hay ${res.pending_count ?? 0} cuenta(s) por cobrar (${fmt(res.pending_total ?? 0)}) pendientes.`
          );
        }
      }, 60_000);

      return () => clearInterval(timer);
    }
  }, [authLoading, profile, fetchSession, fetchHistory]);

  useEffect(() => {
    if (tab === 'historial') void fetchHistory();
  }, [tab, fetchHistory]);

  // ─── Handlers ─────────────────────────────────────────────────────────────

  async function handleExportCajaExcel() {
    setExportingExcel(true);
    try {
      let targetSession: CashSession | null = session ?? closedResult ?? closedSessions[0] ?? null;
      if (!targetSession) {
        const { data: latestSess } = await supabase
          .from('cash_sessions')
          .select('*, profiles(full_name)')
          .order('opened_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (latestSess) targetSession = latestSess as CashSession;
      }

      if (targetSession) {
        await exportCashSessionShiftExcel(supabase, {
          ...targetSession,
          cashier_name: targetSession.profiles?.full_name ?? profile?.full_name ?? 'Caja',
        });
        return;
      }

      alert('Aún no hay ningún turno abierto o cerrado para exportar.');
    } catch (err) {
      console.error('Error exportando Excel de Caja:', err);
      alert('No se pudo exportar el Excel del turno de Caja.');
    } finally {
      setExportingExcel(false);
    }
  }

  function scrollToCloseForm() {
    closeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => actualCashInputRef.current?.focus(), 250);
  }

  async function handleSaveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!canManageShiftSchedule || !profile) return;
    setSavingSchedule(true);
    setScheduleNotice(null);
    const res = await saveCashShiftScheduleSettings(autoCloseSettings, profile.id);
    setSavingSchedule(false);
    if (!res.ok) {
      setScheduleNotice(`No se pudo guardar el horario en Supabase: ${res.warning ?? 'Error'}`);
    } else if (res.warning) {
      setScheduleNotice(res.warning);
    } else {
      const crosses = autoCloseSettings.shift_start_time >= autoCloseSettings.auto_close_time;
      setScheduleNotice(
        autoCloseSettings.auto_close_enabled
          ? `✓ Horario guardado: turno ${autoCloseSettings.shift_start_time} → ${autoCloseSettings.auto_close_time}${crosses ? ' (día siguiente, sin corte a medianoche)' : ''} con cierre automático activo.`
          : `✓ Horario guardado: turno ${autoCloseSettings.shift_start_time} → ${autoCloseSettings.auto_close_time} (cierre manual).`
      );
    }
  }

  async function handleRunAutoCloseNow() {
    const res = await autoCloseExpiredCashSessions();
    if (res.closed_count > 0) {
      setScheduleNotice(`✓ Se cerraron ${res.closed_count} turno(s) vencido(s).`);
      await fetchSession();
      if (tab === 'historial') await fetchHistory();
      if (isSuperAdmin) {
        setRecoverableInfo(await getRecoverablePendingSummary());
      }
    } else if (res.blocked_by_pending) {
      setScheduleNotice(
        `⚠ No se cerró automáticamente: hay ${res.pending_count ?? 0} cuenta(s) por cobrar (${fmt(res.pending_total ?? 0)}) abiertas.`
      );
    } else {
      setScheduleNotice('No hay turnos abiertos vencidos respecto al horario configurado.');
    }
  }

  async function handleRecoverShiftAccounts() {
    if (!isSuperAdmin || recoveringShift) return;
    setRecoveringShift(true);
    try {
      const res = await recoverClosedShiftPendingAccounts(
        recoverableInfo?.last_closed_session_id ?? null,
        profile?.id ?? null
      );
      await fetchSession();
      await fetchHistory();
      setRecoverableInfo(await getRecoverablePendingSummary());
      setScheduleNotice(
        res.recovered_sales_count > 0
          ? `✓ Recuperación exitosa: ${res.recovered_sales_count} cuenta(s) por cobrar (${fmt(res.recovered_total)}) restauradas${res.reopened_session ? ' y turno de caja reabierto' : ''}.`
          : res.reopened_session
            ? '✓ Turno cerrado reabierto correctamente.'
            : 'No había cuentas pendientes anuladas por recuperar.'
      );
    } catch (err: unknown) {
      setScheduleNotice(
        `No se pudo completar la recuperación: ${err instanceof Error ? err.message : 'Error inesperado'}`
      );
    } finally {
      setRecoveringShift(false);
    }
  }

  async function handleOpen(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setBusy(true);
    setFormError(null);
    const { error: err } = await supabase.from('cash_sessions').insert({
      cashier_id: profile.id,
      user_id: profile.id,
      initial_cash: Number(initialCash),
      expected_cash: Number(initialCash),
      status: 'abierta',
    });
    if (err) {
      setFormError(err.message);
    } else {
      setInitialCash('');
      await fetchSession();
      if (isSuperAdmin) {
        setRecoverableInfo(await getRecoverablePendingSummary());
      }
    }
    setBusy(false);
  }

  async function handleClose(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setBusy(true);
    setFormError(null);
    const actual = Number(actualCash);
    const difference = actual - (session.expected_cash ?? 0);

    const { data: closeRpcData, error: err } = await supabase.rpc('close_cash_session', {
      p_session_id: session.id,
      p_actual_cash: actual,
      p_notes: closeNotes,
    });
    let resetInfo = (closeRpcData as {
      reset_result?: { cancelled_pending_count?: number; released_tables_count?: number };
    } | null)?.reset_result;

    if (err) {
      // Fallback directo si la RPC falla
      const { error: updErr } = await supabase
        .from('cash_sessions')
        .update({
          status: 'cerrada',
          closed_at: new Date().toISOString(),
          actual_cash: actual,
          difference,
          notes: closeNotes || 'Cierre manual de caja',
        })
        .eq('id', session.id);

      if (updErr) {
        setFormError(err.message);
        setBusy(false);
        return;
      }
    }

    if (!resetInfo) {
      resetInfo = await resetShiftOperationalState(
        closeNotes || 'Cierre manual de caja',
        profile?.id ?? null
      );
    }

    setPendingOrdersCount(0);
    if ((resetInfo?.cancelled_pending_count ?? 0) > 0 || (resetInfo?.released_tables_count ?? 0) > 0) {
      setScheduleNotice(
        `Turno reiniciado desde cero: ${resetInfo?.cancelled_pending_count ?? 0} comanda(s) pendiente(s) anulada(s) con reintegro de stock y ${resetInfo?.released_tables_count ?? 0} mesa(s) liberada(s).`
      );
    }

    setClosedResult({
      ...session,
      actual_cash: actual,
      difference,
      closed_at: new Date().toISOString(),
      status: 'cerrada',
      notes: closeNotes,
    });
    setClosedShiftSales([...shiftSales]);
    setClosedShiftWaiters([...shiftWaiters]);
    setSession(null);
    setExpenses([]);
    setShiftSales([]);
    setShiftWaiters([]);
    setActualCash('');
    setCloseNotes('');
    setBusy(false);
  }

  async function handleAddExpense(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !profile) return;
    setBusy(true);
    setFormError(null);
    const amount = Number(expForm.amount);
    const { error: err } = await supabase.from('expenses').insert({
      session_id: session.id,
      cashier_id: profile.id,
      user_id: profile.id,
      category: expForm.category,
      description: expForm.description,
      amount,
      from_cash_drawer: expForm.from_cash_drawer,
    });
    if (err) {
      setFormError(err.message);
      setBusy(false);
      return;
    }
    if (expForm.from_cash_drawer) {
      await supabase
        .from('cash_sessions')
        .update({ expected_cash: (session.expected_cash ?? 0) - amount })
        .eq('id', session.id);
    }
    setExpModal(false);
    setExpForm({ category: 'Hielo', description: '', amount: '', from_cash_drawer: true });
    await fetchSession();
    setBusy(false);
  }

  // ─── Render: auth loading ──────────────────────────────────────────────────

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // ─── Summary totals for history ────────────────────────────────────────────

  const historyTotals = closedSessions.reduce(
    (acc, s) => ({
      initial: acc.initial + (s.initial_cash ?? 0),
      expected: acc.expected + (s.expected_cash ?? 0),
      actual: acc.actual + (s.actual_cash ?? 0),
      difference: acc.difference + (s.difference ?? 0),
    }),
    { initial: 0, expected: 0, actual: 0, difference: 0 }
  );

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-3 sm:p-4 md:p-6 space-y-5 max-w-5xl w-full mx-auto">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Coins className="w-6 h-6 text-orange-400 shrink-0" />
            <h1 className="text-lg sm:text-xl font-extrabold text-amber-400">Control de Caja</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportingExcel}
              onClick={handleExportCajaExcel}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-xs font-bold text-emerald-300 disabled:opacity-50"
              title="Exportar Excel exclusivo del turno actual (o último turno)"
            >
              {exportingExcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
              <span>{exportingExcel ? 'Exportando…' : 'Excel del Turno'}</span>
            </button>
            {canConfigPrinter && (
              <button
                type="button"
                onClick={() => setPrinterModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-200"
                title="Configurar impresora térmica"
              >
                <Printer className="w-3.5 h-3.5 text-cyan-400" />
                Impresora ({printerWidthLabel})
              </button>
            )}
            {session && (
              <button
                type="button"
                onClick={scrollToCloseForm}
                className="flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black shadow-lg shadow-rose-700/30 transition-all"
              >
                <Lock className="w-3.5 h-3.5" />
                Cerrar Caja Ahora
              </button>
            )}
          </div>
        </div>

        {/* Horario de turno (inicio / fin) y cierre automático */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center shrink-0">
              <Timer className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <p className="text-xs font-bold text-slate-200 flex items-center gap-2 flex-wrap">
                <span>Horario del Turno y Cierre Automático</span>
                {autoCloseSettings.shift_start_time >= autoCloseSettings.auto_close_time && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-semibold">
                    Cruza medianoche (sin corte a las 12 AM)
                  </span>
                )}
              </p>
              <p className="text-[11px] text-slate-400">
                Jornada: <strong className="text-slate-200">{autoCloseSettings.shift_start_time}</strong> →{' '}
                <strong className="text-amber-300">{autoCloseSettings.auto_close_time}</strong> (hora Colombia) ·{' '}
                {autoCloseSettings.auto_close_enabled
                  ? 'Cierra automáticamente al terminar si no se cerró manualmente.'
                  : 'Solo cierre manual.'}
              </p>
            </div>
          </div>

          {canManageShiftSchedule ? (
            <form onSubmit={handleSaveSchedule} className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-[11px] text-slate-300 font-semibold bg-slate-950 border border-slate-800 px-2.5 py-1 rounded-lg">
                <span>Inicia:</span>
                <input
                  type="time"
                  value={autoCloseSettings.shift_start_time}
                  onChange={(e) =>
                    setAutoCloseSettings((s) => ({ ...s, shift_start_time: e.target.value }))
                  }
                  className="bg-transparent text-xs font-mono text-slate-100 outline-none"
                />
              </label>
              <label className="flex items-center gap-1.5 text-[11px] text-slate-300 font-semibold bg-slate-950 border border-slate-800 px-2.5 py-1 rounded-lg">
                <span>Termina:</span>
                <input
                  type="time"
                  value={autoCloseSettings.auto_close_time}
                  onChange={(e) =>
                    setAutoCloseSettings((s) => ({ ...s, auto_close_time: e.target.value }))
                  }
                  className="bg-transparent text-xs font-mono text-amber-300 outline-none"
                />
              </label>
              <label className="flex items-center gap-1.5 text-xs text-slate-300 font-semibold cursor-pointer bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg">
                <input
                  type="checkbox"
                  checked={autoCloseSettings.auto_close_enabled}
                  onChange={(e) =>
                    setAutoCloseSettings((s) => ({ ...s, auto_close_enabled: e.target.checked }))
                  }
                  className="accent-amber-500 w-3.5 h-3.5"
                />
                Auto-cierre
              </label>
              <button
                type="submit"
                disabled={savingSchedule}
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black disabled:opacity-50"
              >
                {savingSchedule ? 'Guardando…' : 'Guardar horario'}
              </button>
              <button
                type="button"
                onClick={handleRunAutoCloseNow}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold"
                title="Verificar y cerrar turnos abiertos vencidos ahora"
              >
                Verificar ahora
              </button>
            </form>
          ) : (
            <span className="text-[11px] font-mono px-3 py-1 rounded-full bg-slate-950 border border-slate-800 text-amber-300 font-bold">
              Turno: {autoCloseSettings.shift_start_time} → {autoCloseSettings.auto_close_time} COL
            </span>
          )}
        </div>

        {scheduleNotice && (
          <div className="bg-amber-950/30 border border-amber-700/50 text-amber-200 rounded-xl px-4 py-2.5 text-xs flex items-center justify-between gap-2">
            <span>{scheduleNotice}</span>
            <button onClick={() => setScheduleNotice(null)} className="text-amber-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {autoCloseSettings.auto_close_enabled && autoCloseSettings.auto_close_time === '00:00' && (
          <div className="bg-rose-950/40 border border-rose-500/40 text-rose-200 rounded-xl px-4 py-2.5 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>
              <strong>Atención:</strong> la hora de cierre está en <strong>00:00 (12:00 a. m. medianoche)</strong>. Si el turno continúa en la madrugada, cámbiala a <strong>02:00</strong> o <strong>03:00</strong> y guarda.
            </span>
          </div>
        )}

        {isSuperAdmin &&
          recoverableInfo &&
          (recoverableInfo.count > 0 ||
            (!session && recoverableInfo.last_auto_closed && recoverableInfo.last_closed_session_id)) && (
            <div className="bg-cyan-950/50 border border-cyan-500/50 text-cyan-100 rounded-2xl px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-bold text-cyan-300 text-sm">
                  {recoverableInfo.count > 0
                    ? `🔄 Cuentas por cobrar recuperables: ${recoverableInfo.count} comanda(s) (${fmt(recoverableInfo.total)})`
                    : '🔄 Turno reciente cerrado automáticamente'}
                </p>
                <p className="text-[11px] text-cyan-200/80 mt-0.5">
                  Restaura las cuentas pendientes que quedaron anuladas en el cierre y reabre el turno si está cerrado.
                </p>
              </div>
              <button
                type="button"
                disabled={recoveringShift}
                onClick={handleRecoverShiftAccounts}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs shadow-lg disabled:opacity-50"
              >
                {recoveringShift ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
                {recoveringShift ? 'Recuperando…' : 'Recuperar Turno y Cuentas por Cobrar'}
              </button>
            </div>
          )}

        {/* Tabs */}
        <div className="flex gap-1 bg-slate-900 border border-slate-800 rounded-xl p-1 w-full sm:w-fit overflow-x-auto scrollbar-none">
          {(
            [
              { key: 'turno', label: 'Turno Actual', Icon: Clock },
              { key: 'historial', label: 'Historial de Cierres', Icon: History },
            ] as const
          ).map(({ key, label, Icon }) => (
            <button
              key={key}
              onClick={() => setTab(key)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${tab === key
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-400 hover:text-slate-100'
                }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* ── TAB 1: Turno Actual ─────────────────────────────────────────── */}
        {tab === 'turno' && (
          <>
            {error && (
              <div className="bg-rose-950/30 border border-rose-800 text-rose-400 rounded-xl px-4 py-3 text-sm flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {error}
              </div>
            )}

            {loading ? (
              <div className="space-y-3">
                <Skeleton className="h-24" />
                <Skeleton className="h-48" />
              </div>
            ) : (
              <>
                {/* Result after close */}
                {closedResult && !session && (
                  <div
                    className={`border rounded-2xl p-5 ${(closedResult.difference ?? 0) >= 0
                        ? 'bg-emerald-950/20 border-emerald-700'
                        : 'bg-rose-950/20 border-rose-700'
                      }`}
                  >
                    <div className="flex items-center gap-2 mb-4">
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                      <h2 className="font-bold text-slate-100">Turno Cerrado — Resumen de Arqueo</h2>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                      {[
                        { label: 'Base apertura', value: fmt(closedResult.initial_cash) },
                        { label: 'Efectivo esperado', value: fmt(closedResult.expected_cash ?? 0) },
                        { label: 'Efectivo contado', value: fmt(closedResult.actual_cash ?? 0) },
                        {
                          label: 'Diferencia',
                          value:
                            (closedResult.difference ?? 0) >= 0
                              ? `+${fmt(closedResult.difference ?? 0)}`
                              : fmt(closedResult.difference ?? 0),
                          accent:
                            (closedResult.difference ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400',
                        },
                      ].map((item) => (
                        <div key={item.label} className="bg-slate-900/60 rounded-xl p-3">
                          <p className="text-[10px] text-slate-400 uppercase tracking-wider">
                            {item.label}
                          </p>
                          <p className={`text-lg font-black ${item.accent ?? 'text-amber-400'}`}>
                            {item.value}
                          </p>
                        </div>
                      ))}
                    </div>
                    {closedResult.notes && (
                      <p className="mt-3 text-xs text-slate-400 bg-slate-900/50 rounded-lg px-3 py-2">
                        <span className="font-bold text-slate-300">Notas:</span> {closedResult.notes}
                      </p>
                    )}

                    {/* Desglose por categoría de pago */}
                    {closedShiftSales.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-slate-800">
                        <p className="text-xs font-bold text-slate-300 uppercase tracking-wider mb-2">
                          Ventas del Turno por Categoría de Pago
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
                          {closedShiftSales.map((s) => (
                            <div key={s.method} className="bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-center">
                              <p className="text-[10px] text-slate-400 font-bold uppercase">{s.method} ({s.count})</p>
                              <p className="text-xs font-mono font-black text-amber-400 mt-0.5">{fmt(s.total)}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Desglose por tomador de pedidos al cerrar */}
                    {canViewWaiters && closedShiftWaiters.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-slate-800">
                        <p className="text-xs font-bold text-cyan-300 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5" />
                          Ventas por Tomador de Pedidos en este Cierre
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                          {closedShiftWaiters.map((w) => (
                            <div key={w.waiterId} className="bg-slate-900 border border-slate-800 rounded-xl p-2.5 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-100 truncate">{w.waiterName}</p>
                                <p className="text-[10px] text-slate-400">
                                  {w.completedCount} pedido(s) · {w.itemsSoldCount} prod.
                                  {w.completedTips > 0 ? ` · Prop: ${fmt(w.completedTips)}` : ''}
                                </p>
                              </div>
                              <span className="text-xs font-mono font-black text-emerald-400 shrink-0">
                                {fmt(w.completedTotal)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="mt-4 flex flex-wrap items-center gap-3 print:hidden">
                      <button
                        type="button"
                        disabled={exportingExcel}
                        onClick={handleExportCajaExcel}
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500 text-emerald-300 hover:text-slate-950 border border-emerald-500/40 text-xs font-black shadow-lg transition-all disabled:opacity-50"
                      >
                        {exportingExcel ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
                        Exportar Excel del Turno
                      </button>
                      {canPrintTickets && (
                        <button
                          onClick={() =>
                            openCashCloseInDedicatedWindow({
                              session_id: closedResult.id,
                              opened_at: closedResult.opened_at ? new Date(closedResult.opened_at).toLocaleString('es-CO') : undefined,
                              closed_at: closedResult.closed_at ? new Date(closedResult.closed_at).toLocaleString('es-CO') : undefined,
                              cashier_name: profile?.full_name,
                              initial_cash: closedResult.initial_cash,
                              expected_cash: closedResult.expected_cash ?? 0,
                              actual_cash: closedResult.actual_cash ?? 0,
                              difference: closedResult.difference ?? 0,
                              notes: closedResult.notes || undefined,
                              sales_by_method: closedShiftSales,
                            })
                          }
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black shadow-lg transition-all"
                        >
                          <Printer className="w-4 h-4" />
                          Imprimir Comprobante de Cierre (Térmico)
                        </button>
                      )}
                      <button
                        onClick={() => setClosedResult(null)}
                        className="text-xs text-slate-500 hover:text-slate-300 underline"
                      >
                        Ocultar resumen
                      </button>
                    </div>
                  </div>
                )}

                {/* No session: open form */}
                {!session && (
                  <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 max-w-md">
                    <h2 className="font-bold text-slate-200 mb-4 flex items-center gap-2 text-sm">
                      <Coins className="w-4 h-4 text-orange-400" />
                      Abrir nuevo turno
                    </h2>
                    <form onSubmit={handleOpen} className="space-y-4">
                      <div>
                        <label className="text-xs font-bold text-slate-300 block mb-1">
                          Efectivo inicial en caja (COP)
                        </label>
                        <input
                          required
                          type="number"
                          min="0"
                          step="1000"
                          value={initialCash}
                          onChange={(e) => setInitialCash(e.target.value)}
                          placeholder="Ej: 200000"
                          className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm font-mono font-bold text-slate-100 outline-none focus:border-amber-500"
                        />
                      </div>
                      {formError && (
                        <p className="text-xs text-rose-400 flex items-center gap-1">
                          <AlertCircle className="w-3.5 h-3.5" />
                          {formError}
                        </p>
                      )}
                      <button
                        type="submit"
                        disabled={busy}
                        className="w-full py-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Coins className="w-4 h-4" />}
                        Abrir Turno
                      </button>
                    </form>
                  </div>
                )}

                {/* Active session */}
                {session && (
                  <div className="space-y-5">
                    {/* Session banner */}
                    <div className="bg-emerald-950/20 border border-emerald-800/50 rounded-2xl p-5">
                      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                          <span className="text-xs font-bold text-emerald-400 uppercase tracking-wider">
                            Turno en curso
                          </span>
                          {autoCloseSettings.auto_close_enabled &&
                            !String(session.notes ?? '').includes('Reabierto para recuperar') && (
                              <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 text-amber-300">
                                Cierre programado:{' '}
                                {getSessionScheduledCloseInfo(session.opened_at, autoCloseSettings.auto_close_time).closeLabel}
                              </span>
                            )}
                        </div>
                        <button
                          type="button"
                          onClick={() => printFullCashSessionClose(session, supabase)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold border border-slate-700 transition-all shadow-sm"
                        >
                          <Printer className="w-3.5 h-3.5 text-amber-400" />
                          Imprimir Arqueo en Vivo (80mm)
                        </button>
                      </div>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-center">
                        {[
                          {
                            label: 'Apertura',
                            value: fmtDate(session.opened_at),
                            mono: false,
                          },
                          {
                            label: 'Cajero',
                            value: session.profiles?.full_name ?? profile?.full_name ?? '—',
                            mono: false,
                          },
                          { label: 'Base inicial', value: fmt(session.initial_cash), mono: true },
                          {
                            label: 'Efectivo esperado',
                            value: fmt(session.expected_cash ?? 0),
                            mono: true,
                          },
                        ].map((item) => (
                          <div key={item.label} className="bg-slate-900/60 rounded-xl p-3">
                            <p className="text-[10px] text-slate-400 uppercase tracking-wider">
                              {item.label}
                            </p>
                            <p
                              className={`text-sm font-black text-amber-400 leading-tight mt-0.5 ${item.mono ? 'font-mono' : ''
                                }`}
                            >
                              {item.value}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Ventas del turno por método */}
                    {shiftSales.length > 0 && (
                      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                        <h3 className="font-bold text-xs text-slate-300 uppercase tracking-wider mb-3">
                          Ventas del Turno por Método de Pago
                        </h3>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5">
                          {shiftSales.map((s) => (
                            <div key={s.method} className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                              <p className="text-[10px] text-slate-400 uppercase font-bold">
                                {s.method} ({s.count})
                              </p>
                              <p className="text-sm font-black font-mono text-amber-400 mt-0.5">
                                {fmt(s.total)}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Ventas por tomador de pedidos en el turno activo */}
                    {canViewWaiters && shiftWaiters.length > 0 && (
                      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
                        <h3 className="font-bold text-xs text-cyan-300 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                          <Users className="w-3.5 h-3.5" />
                          Ventas por Tomador de Pedidos (Turno Actual)
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                          {shiftWaiters.map((w) => (
                            <div key={w.waiterId} className="bg-slate-950 border border-slate-800 rounded-xl p-3 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-bold text-slate-100 truncate">{w.waiterName}</p>
                                <p className="text-[10px] text-slate-400">
                                  {w.completedCount} pedido(s) · {w.tablesServed.length} mesa(s)
                                  {w.completedTips > 0 ? ` · Prop: ${fmt(w.completedTips)}` : ''}
                                </p>
                              </div>
                              <p className="text-sm font-black font-mono text-emerald-400 shrink-0">
                                {fmt(w.completedTotal)}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Expenses */}
                    <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
                      <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
                        <h2 className="font-bold text-sm text-slate-200 flex items-center gap-2">
                          <ArrowDownCircle className="w-4 h-4 text-rose-400" />
                          Gastos / Egresos del turno
                        </h2>
                        <button
                          onClick={() => setExpModal(true)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Registrar gasto
                        </button>
                      </div>
                      {expenses.length === 0 ? (
                        <p className="py-8 text-center text-slate-500 text-xs">
                          Sin gastos registrados en este turno.
                        </p>
                      ) : (() => {
                        const { paged: pagedExpenses, safePage: safeExpPage } = paginateSlice(expenses, expensesPage, 10);
                        return (
                          <>
                            <div className="overflow-x-auto">
                              <table className="w-full text-xs">
                                <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider">
                                  <tr>
                                    <th className="py-2 px-4 text-left">Hora</th>
                                    <th className="py-2 px-4 text-left">Categoría</th>
                                    <th className="py-2 px-4 text-left">Descripción</th>
                                    <th className="py-2 px-4 text-right">Monto</th>
                                    <th className="py-2 px-4 text-center">Caja</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-800">
                                  {pagedExpenses.map((exp) => (
                                    <tr key={exp.id} className="hover:bg-slate-800/40">
                                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                                        {new Date(exp.created_at).toLocaleTimeString('es-CO')}
                                      </td>
                                      <td className="py-2.5 px-4 text-slate-400">{exp.category}</td>
                                      <td className="py-2.5 px-4 text-slate-300">{exp.description}</td>
                                      <td className="py-2.5 px-4 text-right font-mono font-bold text-rose-400">
                                        -{fmt(exp.amount)}
                                      </td>
                                      <td className="py-2.5 px-4 text-center">
                                        {exp.from_cash_drawer ? (
                                          <span className="text-[10px] text-orange-400 bg-orange-500/10 px-1.5 py-0.5 rounded">
                                            Sí
                                          </span>
                                        ) : (
                                          <span className="text-[10px] text-slate-500">—</span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                            <PaginationBar
                              page={safeExpPage}
                              pageSize={10}
                              totalItems={expenses.length}
                              onPageChange={setExpensesPage}
                            />
                          </>
                        );
                      })()}
                    </div>

                    {/* Close session form */}
                    <div ref={closeSectionRef} className="bg-slate-900 border border-rose-900/50 rounded-2xl p-5">
                      <h2 className="font-bold text-sm text-slate-200 mb-4 flex items-center gap-2">
                        <Lock className="w-4 h-4 text-rose-400" />
                        Cerrar turno — Arqueo ciego
                      </h2>
                      {pendingOrdersCount > 0 && (
                        <div className="mb-4 bg-amber-950/40 border border-amber-500/40 rounded-xl p-3 text-xs text-amber-200 flex items-start gap-2">
                          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                          <span>
                            Hay <strong>{pendingOrdersCount}</strong> comanda(s) pendiente(s) sin cobrar. Al cerrar el turno se anularán devolviendo su inventario, se liberarán las asignaciones de mesas y el sistema iniciará en cero para el próximo turno.
                          </span>
                        </div>
                      )}
                      <form onSubmit={handleClose} className="space-y-4">
                        <div>
                          <label className="text-xs font-bold text-slate-300 block mb-1">
                            Efectivo contado en caja (COP)
                          </label>
                          <input
                            ref={actualCashInputRef}
                            required
                            type="number"
                            min="0"
                            step="1000"
                            value={actualCash}
                            onChange={(e) => setActualCash(e.target.value)}
                            placeholder="Ingresa el dinero contado físicamente"
                            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm font-mono text-slate-100 outline-none focus:border-amber-500"
                          />
                          {actualCash && (
                            <p
                              className={`text-xs mt-1.5 font-bold flex items-center gap-1 ${Number(actualCash) >= (session.expected_cash ?? 0)
                                  ? 'text-emerald-400'
                                  : 'text-rose-400'
                                }`}
                            >
                              Diferencia estimada:{' '}
                              {(Number(actualCash) - (session.expected_cash ?? 0)).toLocaleString(
                                'es-CO'
                              )}{' '}
                              COP
                            </p>
                          )}
                        </div>
                        <div>
                          <label className="text-xs font-bold text-slate-300 block mb-1">
                            Notas del arqueo (opcional)
                          </label>
                          <textarea
                            rows={2}
                            value={closeNotes}
                            onChange={(e) => setCloseNotes(e.target.value)}
                            placeholder="Observaciones del turno..."
                            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-xs text-slate-100 outline-none focus:border-amber-500"
                          />
                        </div>
                        {formError && (
                          <p className="text-xs text-rose-400 flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5" />
                            {formError}
                          </p>
                        )}
                        <button
                          type="submit"
                          disabled={busy}
                          className="w-full py-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black text-sm flex items-center justify-center gap-2 disabled:opacity-50 shadow-lg shadow-rose-700/20"
                        >
                          {busy ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <AlertCircle className="w-4 h-4" />
                          )}
                          Cerrar Turno y Arquear Caja
                        </button>
                      </form>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {/* ── TAB 2: Historial ───────────────────────────────────────────── */}
        {tab === 'historial' && (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-amber-400" />
                <h2 className="font-bold text-sm text-slate-200">
                  Historial de Cierres ({closedSessions.length})
                </h2>
                {profile?.role === 'cajero' && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-bold text-slate-300">
                    Solo lectura
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-400">Todos los días</span>
            </div>

            {loadingHistory ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="animate-pulse bg-slate-800 h-10 rounded-lg" />
                ))}
              </div>
            ) : closedSessions.length === 0 ? (
              <p className="py-10 text-center text-slate-500 text-sm">
                No hay turnos cerrados registrados.
              </p>
            ) : (() => {
              const { paged: pagedClosedSessions, safePage: safeHistPage } = paginateSlice(closedSessions, historyPage, 12);
              return (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-950 text-slate-500 text-[10px] uppercase tracking-wider sticky top-0">
                        <tr>
                          <th className="py-2 px-4 text-left">Fecha cierre</th>
                          <th className="py-2 px-4 text-left">Cajero</th>
                          <th className="py-2 px-4 text-right">Base apertura</th>
                          <th className="py-2 px-4 text-right">Esperado</th>
                          <th className="py-2 px-4 text-right">Contado</th>
                          <th className="py-2 px-4 text-right">Diferencia</th>
                          <th className="py-2 px-4 text-left">Notas</th>
                          <th className="py-2 px-3 text-center">Acciones</th>
                          <th className="py-2 px-4 text-center w-8" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800">
                        {pagedClosedSessions.map((s, i) => (
                          <ClosedSessionRow
                            key={s.id}
                            session={s}
                            isLast={i === pagedClosedSessions.length - 1}
                          />
                        ))}
                      </tbody>
                      {/* Summary row */}
                      <tfoot className="bg-slate-950 border-t-2 border-slate-700">
                        <tr>
                          <td
                            colSpan={2}
                            className="py-3 px-4 text-xs font-black text-slate-300 uppercase tracking-wider"
                          >
                            TOTALES ({closedSessions.length} turnos)
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-black text-slate-300">
                            {fmt(historyTotals.initial)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-black text-slate-300">
                            {fmt(historyTotals.expected)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-black text-slate-300">
                            {fmt(historyTotals.actual)}
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono font-black ${historyTotals.difference >= 0 ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                          >
                            {historyTotals.difference >= 0 ? '+' : ''}
                            {fmt(historyTotals.difference)}
                          </td>
                          <td colSpan={3} />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                  <PaginationBar
                    page={safeHistPage}
                    pageSize={12}
                    totalItems={closedSessions.length}
                    onPageChange={setHistoryPage}
                  />
                </>
              );
            })()}
          </div>
        )}
      </div>

      {/* ── Expense Modal ─────────────────────────────────────────────────── */}
      {expModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm">Registrar Gasto / Egreso</h3>
              <button
                onClick={() => {
                  setExpModal(false);
                  setFormError(null);
                }}
                className="text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddExpense} className="p-5 space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Categoría</label>
                <select
                  value={expForm.category}
                  onChange={(e) => setExpForm((f) => ({ ...f, category: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                >
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Descripción</label>
                <input
                  required
                  type="text"
                  value={expForm.description}
                  onChange={(e) => setExpForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Ej: Hielo para barra"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Monto (COP)</label>
                <input
                  required
                  type="number"
                  min="1"
                  value={expForm.amount}
                  onChange={(e) => setExpForm((f) => ({ ...f, amount: e.target.value }))}
                  placeholder="15000"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="from_drawer"
                  checked={expForm.from_cash_drawer}
                  onChange={(e) =>
                    setExpForm((f) => ({ ...f, from_cash_drawer: e.target.checked }))
                  }
                  className="w-4 h-4 rounded border-slate-700 accent-amber-500"
                />
                <label htmlFor="from_drawer" className="text-xs text-slate-300 font-semibold">
                  Salió del efectivo de la caja
                </label>
              </div>
              {formError && (
                <p className="text-xs text-rose-400 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  {formError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setExpModal(false);
                    setFormError(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Registrar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {canConfigPrinter && (
        <PrinterSettingsModal
          open={printerModalOpen}
          onClose={() => setPrinterModalOpen(false)}
        />
      )}
    </SidebarLayout>
  );
}
