'use client';

/**
 * /pos — Caja POS para cajero, admin y super_admin.
 *
 * ALERTAS VISUALES (NO SONORAS):
 *   - Supabase Realtime escucha INSERT/UPDATE en `sales`.
 *   - Cuando llega una comanda nueva, se resalta la mesa con borde ámbar pulsante,
 *     punto naranja brillante y un banner superior con contador de pedidos nuevos.
 *   - Las comandas se agrupan POR MESA contabilizando cantidad de pedidos y total acumulado.
 *   - Al hacer clic en una mesa para revisar su detalle, la alerta visual de esa mesa se marca como vista.
 *   - Cobro completo por mesa o individual mediante Modal (soporta Efectivo, Nequi, Daviplata, Bancolombia, Datáfono y Fiado).
 */

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import {
  CartItem,
  saveActiveCart,
  loadActiveCart,
  clearActiveCart,
  enqueueOfflineOrder,
  flushOfflineOrders,
} from '@/lib/offlineQueue';
import { printThermalReceipt, openCashCloseInDedicatedWindow, getPrintMethodLabel, ReceiptData } from '@/lib/printer';
import { PrinterSettingsModal } from '@/components/PrinterSettingsModal';
import { loadPrinterSettings } from '@/lib/printerSettings';
import { fetchReceiptSettings } from '@/lib/receiptSettings';
import {
  autoCloseExpiredCashSessions,
  getCashAutoCloseSettings,
  getSessionScheduledCloseInfo,
  CashAutoCloseSettings,
  resetShiftOperationalState,
  getRecoverablePendingSummary,
  recoverClosedShiftPendingAccounts,
  RecoverablePendingSummary,
} from '@/lib/cashAutoClose';
import { ThermalReceipt } from '@/components/ThermalReceipt';
import { SidebarLayout } from '@/components/SidebarLayout';
import {
  Barcode,
  Search,
  Plus,
  Minus,
  Trash2,
  Printer,
  ShoppingCart,
  Wifi,
  WifiOff,
  Coins,
  RefreshCw,
  Clock,
  CheckCircle2,
  Bell,
  X,
  ChevronDown,
  ChevronRight,
  Loader2,
  UtensilsCrossed,
  CreditCard,
  Ban,
  Camera,
  HeartHandshake,
  Wine,
  Lock,
  Timer,
  Receipt,
  User,
  Users,
  Edit3,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { QrBarcodeScannerModal } from '@/components/QrBarcodeScannerModal';
import { ScannedProductModal } from '@/components/ScannedProductModal';
import { QuickProductRegisterModal } from '@/components/QuickProductRegisterModal';
import { PaginationBar, paginateSlice } from '@/components/Pagination';
import { parseScannedCode, ScannableProduct } from '@/lib/qrPayload';
import { hasPermission, loadRolePermissionsMap, useRolePermissions } from '@/lib/permissions';
import {
  expandSalePayments,
  formatPaymentSummary,
  PaymentSplitItem,
  PAYMENT_METHOD_LABELS,
} from '@/lib/paymentBreakdown';

/* ── Types ───────────────────────────────────────────────────────────────── */
interface Product extends ScannableProduct {
  id: string;
  barcode: string | null;
  name: string;
  presentation: string | null;
  sale_price: number;
  stock: number;
  is_combo: boolean;
  category_name?: string;
  image_url?: string | null;
}

interface PendingOrder {
  id: string;
  invoice_number: number;
  table_or_reference: string;
  subtotal: number;
  tip_amount?: number;
  created_at: string;
  waiter_id?: string | null;
  created_by?: string | null;
  waiter_name?: string | null;
  items?: PendingItem[];
  loadingItems?: boolean;
}

interface PendingItem {
  quantity: number;
  unit_price: number;
  subtotal: number;
  products?: { name: string } | null;
}

interface TableGroup {
  tableRef: string;
  baseTable: string;
  customerName: string;
  orders: PendingOrder[];
  totalAmount: number;
  totalOrders: number;
  oldestAt: string;
  isNew: boolean;
  waiterNames: string[];
}

interface BarTableOption {
  id: string;
  name: string;
  zone: string;
  assigned_waiter_id?: string | null;
}

interface StaffOption {
  id: string;
  full_name: string;
  role: string;
}

interface FiadoCustomer {
  id: string;
  customer_name: string;
  total_debt: number;
}

type PaymentMethod = 'efectivo' | 'nequi' | 'daviplata' | 'bancolombia' | 'tarjeta' | 'fiado' | 'mixto';
type DigitalMethod = 'nequi' | 'daviplata' | 'bancolombia' | 'tarjeta';

interface CheckoutTarget {
  mode: 'single' | 'table';
  label: string;
  saleIds: string[];
  subtotal: number;
  orders: PendingOrder[];
}

interface ActiveCashSession {
  id: string;
  initial_cash: number;
  expected_cash: number | null;
  opened_at: string;
}

interface CompletedInvoiceRow {
  id: string;
  invoice_number: number;
  table_or_reference: string;
  payment_method: string | null;
  payment_breakdown?: PaymentSplitItem[] | null;
  subtotal: number;
  discount: number;
  tip_amount: number;
  total: number;
  cash_received: number | null;
  change_given: number | null;
  completed_at: string | null;
  created_at: string;
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */
const PAY_METHODS: { key: PaymentMethod; label: string }[] = [
  { key: 'efectivo',    label: 'Efectivo' },
  { key: 'nequi',       label: 'Nequi' },
  { key: 'daviplata',   label: 'Daviplata' },
  { key: 'bancolombia', label: 'Bancolombia' },
  { key: 'tarjeta',     label: 'Datáfono' },
  { key: 'mixto',       label: 'Mixto' },
  { key: 'fiado',       label: 'Fiado' },
];

const MIX_DIGITAL_METHODS: { key: DigitalMethod; label: string }[] = [
  { key: 'nequi',       label: 'Nequi' },
  { key: 'daviplata',   label: 'Daviplata' },
  { key: 'bancolombia', label: 'Bancolombia' },
  { key: 'tarjeta',     label: 'Datáfono' },
];

function fmt(n: number) {
  return `$${(n ?? 0).toLocaleString('es-CO')}`;
}

function getBogotaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

function groupByTable(orders: PendingOrder[], newIds: Set<string>): TableGroup[] {
  const map = new Map<string, PendingOrder[]>();
  for (const ord of orders) {
    const baseKey = ord.table_or_reference.split('—')[0].trim() || 'Mostrador';
    if (!map.has(baseKey)) map.set(baseKey, []);
    map.get(baseKey)!.push(ord);
  }
  return Array.from(map.entries())
    .map(([baseTable, grpOrders]) => {
      const sortedOrders = [...grpOrders].sort((a, b) => {
        const diff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return diff !== 0 ? diff : Number(a.invoice_number ?? 0) - Number(b.invoice_number ?? 0);
      });
      const waiterSet = new Set<string>();
      const customerSet = new Set<string>();
      for (const o of sortedOrders) {
        if (o.waiter_name && o.waiter_name.trim()) {
          o.waiter_name
            .split(',')
            .map((w) => w.trim())
            .filter(Boolean)
            .forEach((w) => waiterSet.add(w));
        }
        if (o.table_or_reference.includes('—')) {
          const cName = o.table_or_reference.split('—').slice(1).join('—').trim();
          if (cName) customerSet.add(cName);
        }
      }
      const customerName = Array.from(customerSet).join(', ');
      const tableRef = customerName ? `${baseTable} — ${customerName}` : baseTable;
      return {
        tableRef,
        baseTable,
        customerName,
        orders: sortedOrders,
        totalAmount: sortedOrders.reduce((s, o) => s + Number(o.subtotal ?? 0), 0),
        totalOrders: sortedOrders.length,
        oldestAt: sortedOrders[0].created_at,
        isNew: sortedOrders.some((o) => newIds.has(o.id)),
        waiterNames: Array.from(waiterSet),
      };
    })
    .sort((a, b) => {
      // Orden estricto de llegada (FIFO): la primera mesa/comanda que ingresó arriba
      const timeDiff = new Date(a.oldestAt).getTime() - new Date(b.oldestAt).getTime();
      if (timeDiff !== 0) return timeDiff;
      return Number(a.orders[0]?.invoice_number ?? 0) - Number(b.orders[0]?.invoice_number ?? 0);
    });
}

/* ══════════════════════════════════════════════════════════════════════════ */
export default function POSPage() {
  const router = useRouter();
  const barcodeRef = useRef<HTMLInputElement>(null);

  /* ── State ─────────────────────────────────────────────────────────────── */
  const [profile, setProfile]             = useState<{ id: string; full_name: string; role: string } | null>(null);
  const [products, setProducts]           = useState<Product[]>([]);
  const [cart, setCart]                   = useState<CartItem[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PendingOrder[]>([]);
  const [tableGroups, setTableGroups]     = useState<TableGroup[]>([]);
  const [newOrderIds, setNewOrderIds]     = useState<Set<string>>(new Set());
  const [fiados, setFiados]               = useState<FiadoCustomer[]>([]);

  const [search, setSearch]               = useState('');
  const [reference, setReference]         = useState('Mostrador');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('efectivo');
  const [cashReceived, setCashReceived]   = useState('');
  const [mixCash, setMixCash]             = useState('');
  const [mixSecondMethod, setMixSecondMethod] = useState<DigitalMethod>('nequi');
  const [discount, setDiscount]           = useState('');
  const [selectedFiadoId, setSelectedFiadoId] = useState('');
  const [newFiadoName, setNewFiadoName]   = useState('');

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [activeSession, setActiveSession] = useState<ActiveCashSession | null>(null);
  const prevActiveSessionIdRef = useRef<string | null>(null);
  const [autoCloseCfg, setAutoCloseCfg] = useState<CashAutoCloseSettings>({
    auto_close_enabled: true,
    shift_start_time: '18:00',
    auto_close_time: '03:00',
    timezone: 'America/Bogota',
  });
  const [autoCloseBanner, setAutoCloseBanner] = useState<string | null>(null);
  const [recoverableInfo, setRecoverableInfo] = useState<RecoverablePendingSummary | null>(null);
  const [recoveringShift, setRecoveringShift] = useState(false);
  const [closeCashModalOpen, setCloseCashModalOpen] = useState(false);
  const [openCashModalOpen, setOpenCashModalOpen] = useState(false);
  const [printerModalOpen, setPrinterModalOpen] = useState(false);
  const [printerWidthLabel, setPrinterWidthLabel] = useState('58mm');
  const [closeActualCash, setCloseActualCash] = useState('');
  const [closeCashNotes, setCloseCashNotes] = useState('');
  const [openInitialCash, setOpenInitialCash] = useState('');
  const [cashActionBusy, setCashActionBusy] = useState(false);
  const [cashModalError, setCashModalError] = useState<string | null>(null);
  const [closePaymentBreakdown, setClosePaymentBreakdown] = useState<{ method: string; count: number; total: number }[]>([]);

  // Modal de facturas por mesa
  const [invoicesModalOpen, setInvoicesModalOpen] = useState(false);
  const [recentInvoices, setRecentInvoices] = useState<CompletedInvoiceRow[]>([]);
  const [loadingInvoices, setLoadingInvoices] = useState(false);
  const [invoiceTableFilter, setInvoiceTableFilter] = useState<string>('TODAS');
  const [invoicesModalPage, setInvoicesModalPage] = useState(1);
  const [posCatalogPage, setPosCatalogPage] = useState(1);
  const [posCatalogPageSize, setPosCatalogPageSize] = useState(15);
  const [comandasPage, setComandasPage] = useState(1);

  useEffect(() => {
    setPosCatalogPage(1);
  }, [search]);

  useEffect(() => {
    setInvoicesModalPage(1);
  }, [invoiceTableFilter, invoicesModalOpen]);

  const [isOnline, setIsOnline]           = useState(true);
  const [processing, setProcessing]       = useState(false);
  const [lastReceipt, setLastReceipt]     = useState<ReceiptData | null>(null);
  const [printMethod, setPrintMethod]     = useState('');
  const [summaryTick, setSummaryTick]     = useState(0);

  // Mobile tab switcher
  const [mobileTab, setMobileTab] = useState<'catalog' | 'cart' | 'comandas'>('catalog');

  // Comandas: mesa expandida & modal de cobro
  const [expandedTable, setExpandedTable]   = useState<string | null>(null);
  const [checkoutTarget, setCheckoutTarget] = useState<CheckoutTarget | null>(null);
  const [modalMethod, setModalMethod]       = useState<PaymentMethod>('efectivo');
  const [modalCash, setModalCash]           = useState('');
  const [modalMixCash, setModalMixCash]     = useState('');
  const [modalMixSecondMethod, setModalMixSecondMethod] = useState<DigitalMethod>('nequi');
  const [modalDiscount, setModalDiscount]   = useState('');
  const [modalTip, setModalTip]             = useState('');
  const [modalFiadoId, setModalFiadoId]     = useState('');
  const [modalNewFiado, setModalNewFiado]   = useState('');
  const [modalError, setModalError]         = useState<string | null>(null);

  // Scanner & Propinas
  const [tipAmount, setTipAmount]           = useState('');
  const [scannerOpen, setScannerOpen]       = useState(false);
  const [quickRegisterBarcode, setQuickRegisterBarcode] = useState<string | null>(null);
  const [quickRegisterPhoto, setQuickRegisterPhoto] = useState<string | null>(null);
  const [quickRegisterNotice, setQuickRegisterNotice] = useState<string | null>(null);
  const [scannedInfo, setScannedInfo]       = useState<{
    product: Product;
    qrPrice?: number;
    raw: string;
  } | null>(null);
  const [registeredTables, setRegisteredTables] = useState<string[]>([]);
  const [tableRecords, setTableRecords] = useState<BarTableOption[]>([]);
  const [staffProfiles, setStaffProfiles] = useState<StaffOption[]>([]);
  const [assignTablesOpen, setAssignTablesOpen] = useState(false);
  const [assignBusyId, setAssignBusyId] = useState<string | null>(null);
  const [editingCustomer, setEditingCustomer] = useState<{ baseTable: string; value: string } | null>(null);
  const [savingCustomer, setSavingCustomer] = useState(false);

  const isAdmin = profile?.role === 'super_admin' || profile?.role === 'admin';
  const { can } = useRolePermissions(profile?.role);
  const canVoidSale = can('anular_facturas');
  const canDeleteSale = can('eliminar_facturas');
  const canConfigPrinter = can('configurar_impresora');
  const canPrintTickets = can('imprimir_tickets');
  const subtotal = cart.reduce((acc, it) => acc + it.price * it.quantity, 0);
  const netTotal = Math.max(0, subtotal - Number(discount || 0)) + Number(tipAmount || 0);
  const changePreview =
    paymentMethod === 'efectivo' && Number(cashReceived) >= netTotal
      ? Number(cashReceived) - netTotal
      : 0;

  /* ── Data Fetchers ──────────────────────────────────────────────────────── */
  const fetchProducts = useCallback(async () => {
    const { data } = await supabase
      .from('products')
      .select('id, barcode, name, presentation, sale_price, stock, is_combo, image_url, categories(name)')
      .eq('active', true)
      .order('name');
    if (data) {
      setProducts(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        data.map((p: any) => ({ ...p, category_name: p.categories?.name ?? 'General' }))
      );
    }
  }, []);

  const fetchPending = useCallback(async () => {
    const { data: openSess } = await supabase
      .from('cash_sessions')
      .select('id, opened_at')
      .in('status', ['abierta', 'open'])
      .order('opened_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!openSess) {
      setPendingOrders([]);
      setNewOrderIds(new Set());
      setExpandedTable(null);
      return;
    }

    const [salesPrimary, { data: profs }] = await Promise.all([
      supabase
        .from('sales')
        .select('id, invoice_number, table_or_reference, subtotal, tip_amount, created_at, waiter_id, created_by, sale_items(waiter_id)')
        .eq('status', 'pendiente')
        .or(`cash_session_id.eq.${openSess.id},created_at.gte.${openSess.opened_at}`)
        .order('created_at', { ascending: true }),
      supabase.from('profiles').select('id, full_name, role, active').eq('active', true),
    ]);

    let data = salesPrimary.data as
      | {
          id: string;
          invoice_number: number;
          table_or_reference: string;
          subtotal: number;
          tip_amount?: number;
          created_at: string;
          waiter_id?: string | null;
          created_by?: string | null;
          sale_items?: { waiter_id?: string | null }[];
        }[]
      | null;
    if (salesPrimary.error) {
      const fb = await supabase
        .from('sales')
        .select('id, invoice_number, table_or_reference, subtotal, tip_amount, created_at, waiter_id, created_by')
        .eq('status', 'pendiente')
        .or(`cash_session_id.eq.${openSess.id},created_at.gte.${openSess.opened_at}`)
        .order('created_at', { ascending: true });
      data = fb.data as typeof data;
    }

    if (profs) {
      const sortedStaff = (profs as (StaffOption & { active?: boolean })[]).sort((a, b) => {
        const aW = a.role === 'toma_pedidos' ? 0 : 1;
        const bW = b.role === 'toma_pedidos' ? 0 : 1;
        return aW - bW || a.full_name.localeCompare(b.full_name);
      });
      setStaffProfiles(sortedStaff);
    }

      if (data) {
        const nameMap = new Map<string, string>(
          (profs ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name])
        );
        setPendingOrders((prev) => {
          const itemsMap = new Map(prev.map((p) => [p.id, p.items]));
          return data.map((d) => {
            const itemOwnerNames = Array.from(
              new Set(
                (d.sale_items ?? [])
                  .map((it) => (it.waiter_id ? nameMap.get(it.waiter_id) : null))
                  .filter((n): n is string => Boolean(n))
              )
            );
            const ownerId = d.waiter_id || d.created_by || null;
            const fallbackName = ownerId ? nameMap.get(ownerId) ?? 'Mesero' : null;
            const waiterLabel =
              itemOwnerNames.length > 0 ? itemOwnerNames.join(', ') : fallbackName;
            return {
              ...d,
              waiter_name: waiterLabel,
              items: itemsMap.get(d.id),
            };
          });
        });
      }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchFiados = useCallback(async () => {
    try {
      const { data } = await supabase
        .from('fiados')
        .select('id, customer_name, total_debt')
        .eq('active', true)
        .order('customer_name');
      if (data) setFiados(data);
    } catch {
      // Tabla fiados opcional si no se ha ejecutado migración aún
    }
  }, []);

  const fetchTables = useCallback(async () => {
    try {
      const primary = await supabase
        .from('tables')
        .select('id, name, zone, assigned_waiter_id')
        .eq('active', true)
        .order('display_order');
      if (!primary.error && primary.data) {
        const list = primary.data as BarTableOption[];
        setTableRecords(list);
        setRegisteredTables(list.map((t) => t.name));
        return;
      }
      const fb = await supabase
        .from('tables')
        .select('id, name, zone')
        .eq('active', true)
        .order('display_order');
      if (fb.data) {
        const list = (fb.data as BarTableOption[]).map((t) => ({ ...t, assigned_waiter_id: null }));
        setTableRecords(list);
        setRegisteredTables(list.map((t) => t.name));
      }
    } catch {
      // Tabla tables opcional si no se ha ejecutado migración aún
    }
  }, []);

  async function handleAssignWaiterPos(tableId: string, waiterId: string | null) {
    setAssignBusyId(tableId);
    try {
      const { error: rpcErr } = await supabase.rpc('assign_table_waiter', {
        p_table_id: tableId,
        p_waiter_id: waiterId || null,
      });
      if (rpcErr) {
        const { error: updErr } = await supabase
          .from('tables')
          .update({ assigned_waiter_id: waiterId || null, updated_at: new Date().toISOString() })
          .eq('id', tableId);
        if (updErr) throw updErr;
      }
      setTableRecords((prev) =>
        prev.map((t) => (t.id === tableId ? { ...t, assigned_waiter_id: waiterId || null } : t))
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : 'No se pudo asignar el tomador a la mesa.');
    } finally {
      setAssignBusyId(null);
    }
  }

  async function handleSaveCustomerEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingCustomer) return;
    setSavingCustomer(true);
    try {
      const cleanCustomer = editingCustomer.value.trim();
      const newRef = cleanCustomer
        ? `${editingCustomer.baseTable} — ${cleanCustomer}`
        : editingCustomer.baseTable;

      const { error: rpcErr } = await supabase.rpc('update_table_customer_name', {
        p_base_table: editingCustomer.baseTable,
        p_customer_name: cleanCustomer,
      });
      if (rpcErr) {
        const targetIds = pendingOrders
          .filter(
            (o) =>
              o.table_or_reference === editingCustomer.baseTable ||
              o.table_or_reference.startsWith(`${editingCustomer.baseTable} —`)
          )
          .map((o) => o.id);
        if (targetIds.length > 0) {
          const { error: updErr } = await supabase
            .from('sales')
            .update({ table_or_reference: newRef })
            .in('id', targetIds);
          if (updErr) throw updErr;
        }
      }
      setEditingCustomer(null);
      await fetchPending();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'No se pudo actualizar el nombre del cliente.');
    } finally {
      setSavingCustomer(false);
    }
  }

  const resetPosShiftUi = useCallback(async () => {
    setCart([]);
    await clearActiveCart();
    setReference('Mostrador');
    setPaymentMethod('efectivo');
    setCashReceived('');
    setMixCash('');
    setDiscount('');
    setSelectedFiadoId('');
    setNewFiadoName('');
    setExpandedTable(null);
    setNewOrderIds(new Set());
    setRecentInvoices([]);
    setCheckoutTarget(null);
    setEditingCustomer(null);
    setInvoicesModalOpen(false);
  }, []);

  const fetchActiveSession = useCallback(async () => {
    const { data: sess } = await supabase
      .from('cash_sessions')
      .select('id, initial_cash, expected_cash, opened_at, status')
      .eq('status', 'abierta')
      .order('opened_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const prevId = prevActiveSessionIdRef.current;
    if (sess) {
      prevActiveSessionIdRef.current = sess.id;
      setActiveSessionId(sess.id);
      setActiveSession(sess as ActiveCashSession);
    } else {
      prevActiveSessionIdRef.current = null;
      setActiveSessionId(null);
      setActiveSession(null);
      if (prevId) {
        await resetPosShiftUi();
        setSummaryTick((t) => t + 1);
      }
    }
  }, [resetPosShiftUi]);

  const fetchClosePaymentBreakdown = useCallback(async (sessionId: string) => {
    try {
      const primary = await supabase
        .from('sales')
        .select('payment_method, payment_breakdown, total, subtotal, status')
        .eq('cash_session_id', sessionId);

      let rawSales = primary.data as
        | { payment_method: string | null; payment_breakdown?: PaymentSplitItem[] | null; total: number | null; subtotal: number | null; status: string }[]
        | null;
      if (primary.error) {
        const fb = await supabase
          .from('sales')
          .select('payment_method, total, subtotal, status')
          .eq('cash_session_id', sessionId);
        rawSales = (fb.data ?? []).map((r) => ({ ...r, payment_breakdown: null }));
      }

      const completed = (rawSales ?? []).filter((s) =>
        ['completada', 'paid', 'completed'].includes(String(s.status))
      );

      const map = new Map<string, { count: number; total: number }>();
      for (const s of completed) {
        const splits = expandSalePayments(s);
        for (const sp of splits) {
          const m = sp.method.toLowerCase();
          if (!map.has(m)) map.set(m, { count: 0, total: 0 });
          const cur = map.get(m)!;
          cur.count += 1;
          cur.total += sp.amount;
        }
      }
      setClosePaymentBreakdown(
        Array.from(map.entries()).map(([method, v]) => ({ method, ...v }))
      );
    } catch {
      setClosePaymentBreakdown([]);
    }
  }, []);

  useEffect(() => {
    if (closeCashModalOpen && activeSession?.id) {
      fetchClosePaymentBreakdown(activeSession.id);
    }
  }, [closeCashModalOpen, activeSession?.id, fetchClosePaymentBreakdown]);

  /* ── Bootstrap ─────────────────────────────────────────────────────────── */
  useEffect(() => {
    setIsOnline(navigator.onLine);
    setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    const handlePrinterChange = () => setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    window.addEventListener('alb-printer-settings-changed', handlePrinterChange);

    const handleOnline = async () => {
      setIsOnline(true);
      const res = await flushOfflineOrders();
      if (res.synced > 0) {
        await fetchPending();
      }
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    (async () => {
      const saved = await loadActiveCart();
      if (saved.length > 0) setCart(saved);

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }

      const { data: prof } = await supabase
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', user.id)
        .single();
      if (prof) setProfile(prof);

      const { map: permMap } = await loadRolePermissionsMap();
      if (!hasPermission(permMap, prof?.role, 'pos')) {
        router.replace('/pedidos');
        return;
      }

      const [autoRes, cfg, recSummary] = await Promise.all([
        autoCloseExpiredCashSessions(),
        getCashAutoCloseSettings(),
        getRecoverablePendingSummary(),
      ]);
      setAutoCloseCfg(cfg);
      setRecoverableInfo(recSummary);
      if (autoRes.closed_count > 0) {
        setAutoCloseBanner(
          `Se cerró automáticamente ${autoRes.closed_count} turno(s) vencido(s) por horario (${autoRes.auto_close_time} hora Colombia). Turno reiniciado en cero.`
        );
      } else if (autoRes.blocked_by_pending) {
        setAutoCloseBanner(
          `⚠ Auto-cierre pausado (${autoRes.auto_close_time} COL): hay ${autoRes.pending_count ?? 0} cuenta(s) por cobrar (${fmt(autoRes.pending_total ?? 0)}) abiertas en mesas. El turno sigue abierto para no perderlas.`
        );
      }

      await fetchActiveSession();
      await Promise.all([
        fetchProducts(),
        fetchPending(),
        fetchFiados(),
        fetchTables(),
        fetchReceiptSettings(),
      ]);
    })();

    const channel = supabase
      .channel('pos-realtime-v3')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' }, () => fetchTables())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => fetchProducts())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'sales' }, (payload) => {
        const newId = payload.new?.id as string;
        if (payload.new?.status === 'pendiente' && newId) {
          setNewOrderIds((prev) => new Set([...prev, newId]));
        }
        fetchPending();
        setSummaryTick((t) => t + 1);
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'sales' }, () => {
        fetchPending();
        setSummaryTick((t) => t + 1);
      })
      .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'sales' }, () => {
        fetchPending();
        setSummaryTick((t) => t + 1);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_sessions' }, () => {
        void fetchActiveSession();
        void fetchPending();
        void fetchTables();
      })
      .subscribe();

    const poll = setInterval(() => {
      if (navigator.onLine) fetchPending();
    }, 20_000);

    const autoClosePoll = setInterval(async () => {
      if (!navigator.onLine) return;
      const res = await autoCloseExpiredCashSessions();
      if (res.closed_count > 0) {
        setAutoCloseBanner(
          `Turno cerrado automáticamente por horario cumplido (${res.auto_close_time} hora Colombia). Todo se reinició para el nuevo turno.`
        );
        await fetchActiveSession();
        await Promise.all([fetchPending(), fetchTables(), fetchProducts()]);
        setRecoverableInfo(await getRecoverablePendingSummary());
      } else if (res.blocked_by_pending) {
        setAutoCloseBanner(
          `⚠ Auto-cierre pausado (${res.auto_close_time} COL): hay ${res.pending_count ?? 0} cuenta(s) por cobrar (${fmt(res.pending_total ?? 0)}) pendientes.`
        );
      }
      setSummaryTick((t) => t + 1);
    }, 60_000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('alb-printer-settings-changed', handlePrinterChange);
      supabase.removeChannel(channel);
      clearInterval(poll);
      clearInterval(autoClosePoll);
    };
  }, [router, fetchProducts, fetchPending, fetchFiados, fetchTables, fetchActiveSession]);

  useEffect(() => {
    setTableGroups(groupByTable(pendingOrders, newOrderIds));
  }, [pendingOrders, newOrderIds]);

  async function fetchOrderItems(orderId: string): Promise<PendingItem[]> {
    const primary = await supabase
      .from('sale_items')
      .select('quantity, unit_price, subtotal, products(name)')
      .eq('sale_id', orderId)
      .order('created_at', { ascending: true });
    if (!primary.error && primary.data) {
      return primary.data as unknown as PendingItem[];
    }
    const fb = await supabase
      .from('sale_items')
      .select('quantity, unit_price, subtotal, products(name)')
      .eq('sale_id', orderId)
      .order('id', { ascending: true });
    return (fb.data ?? []) as unknown as PendingItem[];
  }

  /* ── Carrito ─────────────────────────────────────────────────────────────── */
  async function updateCart(next: CartItem[]) {
    setCart(next);
    await saveActiveCart(next);
  }

  function addToCart(product: Product, quantity = 1, customPrice?: number) {
    if (!product.is_combo && product.stock <= 0) {
      alert(`Sin existencias: ${product.name}`);
      return;
    }
    const finalPrice = customPrice !== undefined ? customPrice : product.sale_price;
    const existing = cart.find((c) => c.product_id === product.id && c.price === finalPrice);
    updateCart(
      existing
        ? cart.map((c) => (c.product_id === product.id && c.price === finalPrice ? { ...c, quantity: c.quantity + quantity } : c))
        : [...cart, { product_id: product.id, name: product.name, price: finalPrice, quantity }]
    );
  }

  function handleScannedCode(rawText: string, capturedPhoto?: string) {
    const parsed = parseScannedCode(rawText, products);
    if (!parsed.product) {
      // Código comercial o nuevo no registrado: abrir alta rápida
      setQuickRegisterPhoto(capturedPhoto ?? null);
      setQuickRegisterNotice(null);
      setQuickRegisterBarcode(rawText);
      return;
    }
    setScannedInfo({
      product: parsed.product as Product,
      qrPrice: parsed.qrPrice,
      raw: rawText,
    });
  }

  function changeQty(productId: string, delta: number) {
    updateCart(
      cart
        .map((c) => (c.product_id === productId ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0)
    );
  }

  async function resolveFiadoCustomerId(existingId: string, newName: string): Promise<string> {
    if (existingId) return existingId;
    if (!newName.trim()) {
      throw new Error('Selecciona o escribe el nombre del cliente para fiar.');
    }
    const { data, error } = await supabase
      .from('fiados')
      .insert({
        customer_name: newName.trim(),
        created_by: profile?.id ?? null,
      })
      .select('id')
      .single();
    if (error) throw error;
    await fetchFiados();
    return data.id;
  }

  async function registerFiadoCargo(fiadoId: string, amount: number, desc: string) {
    if (amount <= 0) return;
    const { error } = await supabase.from('fiado_transactions').insert({
      fiado_id: fiadoId,
      type: 'cargo',
      amount,
      description: desc,
      created_by: profile?.id ?? null,
    });
    if (error) throw error;
  }

  /* ── Guardar carrito en cola (comanda) ──────────────────────────────────── */
  async function handleSendToQueue() {
    if (cart.length === 0 || processing) return;
    setProcessing(true);

    const tipNum = Number(tipAmount || 0);
    const payload = {
      idempotency_key: crypto.randomUUID(),
      table_or_reference: reference.trim() || 'Mostrador',
      items: cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity, unit_price: c.price })),
      tip_amount: tipNum,
      created_at: new Date().toISOString(),
    };

    try {
      if (!navigator.onLine) {
        await enqueueOfflineOrder(payload);
        await clearActiveCart();
        setCart([]);
        setTipAmount('');
        alert('Sin internet — Pedido guardado localmente.');
        return;
      }

      const { error } = await supabase.rpc('create_order', {
        p_idempotency_key: payload.idempotency_key,
        p_table_or_reference: payload.table_or_reference,
        p_items: payload.items,
        p_tip: payload.tip_amount,
      });
      if (error) throw error;

      await clearActiveCart();
      setCart([]);
      setTipAmount('');
      setReference('Mostrador');
      await fetchPending();
    } catch (err: unknown) {
      await enqueueOfflineOrder(payload);
      await clearActiveCart();
      setCart([]);
      setTipAmount('');
      alert(`Error de red — pedido respaldado localmente: ${(err as Error).message}`);
    } finally {
      setProcessing(false);
    }
  }

  /* ── Cobro directo (desde carrito) ─────────────────────────────────────── */
  async function handleDirectCheckout() {
    if (cart.length === 0 || processing) return;
    if (!activeSessionId) {
      alert('Abre un turno de caja primero. Ve a Control Caja.');
      return;
    }
    if (paymentMethod === 'efectivo' && Number(cashReceived) < netTotal) {
      alert('El efectivo recibido es menor al total.');
      return;
    }

    let mixBreakdown: PaymentSplitItem[] | null = null;
    if (paymentMethod === 'mixto') {
      const cashPart = Math.round(Number(mixCash || 0));
      const otherPart = Math.round(netTotal - cashPart);
      if (cashPart <= 0 || otherPart <= 0) {
        alert('En pago mixto debes ingresar una parte en Efectivo mayor a $0 y menor al total.');
        return;
      }
      mixBreakdown = [
        { method: 'efectivo', amount: cashPart },
        { method: mixSecondMethod, amount: otherPart },
      ];
    }

    setProcessing(true);
    try {
      let fiadoId = '';
      if (paymentMethod === 'fiado') {
        fiadoId = await resolveFiadoCustomerId(selectedFiadoId, newFiadoName);
      }

      const tipNum = Number(tipAmount || 0);
      let { data: orderData, error: orderErr } = await supabase.rpc('create_order', {
        p_idempotency_key: crypto.randomUUID(),
        p_table_or_reference: reference.trim() || 'Mostrador',
        p_items: cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity, unit_price: c.price })),
        p_tip: tipNum,
        p_allow_merge: false,
      });
      if (orderErr && (orderErr.message?.includes('p_allow_merge') || orderErr.code === 'PGRST202')) {
        const retry = await supabase.rpc('create_order', {
          p_idempotency_key: crypto.randomUUID(),
          p_table_or_reference: reference.trim() || 'Mostrador',
          p_items: cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity, unit_price: c.price })),
          p_tip: tipNum,
        });
        orderData = retry.data;
        orderErr = retry.error;
      }
      if (orderErr) throw orderErr;

      const discNum = Number(discount || 0);
      const completePayload: Record<string, unknown> = {
        p_sale_id: orderData.sale_id,
        p_cash_session_id: activeSessionId,
        p_payment_method: paymentMethod,
        p_cash_received:
          paymentMethod === 'efectivo'
            ? Number(cashReceived)
            : paymentMethod === 'mixto' && mixBreakdown
              ? mixBreakdown[0].amount
              : null,
        p_discount: discNum,
        p_tip: tipNum,
      };
      if (paymentMethod === 'mixto' && mixBreakdown) {
        completePayload.p_payment_breakdown = mixBreakdown;
      }

      const { data: saleData, error: saleErr } = await supabase.rpc('complete_sale', completePayload);
      if (saleErr) throw saleErr;

      if (paymentMethod === 'fiado' && fiadoId) {
        await registerFiadoCargo(
          fiadoId,
          saleData.total,
          `Factura #${saleData.invoice_number} (${reference || 'Mostrador'})`
        );
      }

      const receipt: ReceiptData = {
        sale_id: orderData.sale_id,
        invoice_number: saleData.invoice_number,
        date: new Date().toLocaleString('es-CO'),
        cashier: profile?.full_name ?? 'Caja',
        reference: reference || 'Mostrador',
        payment_method: paymentMethod,
        payment_breakdown: mixBreakdown,
        items: cart.map((c) => ({ name: c.name, quantity: c.quantity, subtotal: c.price * c.quantity })),
        subtotal,
        discount: discNum,
        tip: tipNum,
        total: saleData.total,
        cash_received:
          paymentMethod === 'efectivo'
            ? Number(cashReceived)
            : paymentMethod === 'mixto' && mixBreakdown
              ? mixBreakdown[0].amount
              : null,
        change_given: saleData.change_given,
        open_drawer:
          paymentMethod === 'efectivo' ||
          (paymentMethod === 'mixto' && Boolean(mixBreakdown && mixBreakdown[0].amount > 0)),
      };

      setLastReceipt(receipt);
      await clearActiveCart();
      setCart([]);
      setCashReceived('');
      setMixCash('');
      setDiscount('');
      setTipAmount('');
      setSelectedFiadoId('');
      setNewFiadoName('');
      setReference('Mostrador');
      setSummaryTick((t) => t + 1);
      await fetchProducts();

      if (canPrintTickets) {
        setTimeout(async () => {
          const result = await printThermalReceipt(receipt);
          setPrintMethod(getPrintMethodLabel(result.method));
        }, 150);
      }
    } catch (err: unknown) {
      alert(`Error al cobrar: ${(err as Error).message}`);
    } finally {
      setProcessing(false);
      barcodeRef.current?.focus();
    }
  }

  /* ── Abrir Modal de Cobro de Mesa o Comanda Individual ──────────────────── */
  async function openPendingCheckout(mode: 'single' | 'table', label: string, orders: PendingOrder[]) {
    if (!activeSessionId) {
      alert('Abre una caja primero en Control Caja.');
      return;
    }

    // Asegurar que todos los items estén cargados para la tirilla
    const loadedOrders = await Promise.all(
      orders.map(async (ord) => ({
        ...ord,
        items: ord.items ?? (await fetchOrderItems(ord.id)),
      }))
    );

    const totalSub = loadedOrders.reduce((s, o) => s + Number(o.subtotal ?? 0), 0);
    const totalTip = loadedOrders.reduce((s, o) => s + Number(o.tip_amount ?? 0), 0);
    setModalMethod('efectivo');
    setModalCash(String(totalSub + totalTip));
    setModalMixCash(String(Math.round((totalSub + totalTip) / 2)));
    setModalMixSecondMethod('nequi');
    setModalDiscount('');
    setModalTip(totalTip > 0 ? String(totalTip) : '');
    setModalFiadoId('');
    setModalNewFiado('');
    setModalError(null);
    setCheckoutTarget({
      mode,
      label,
      saleIds: loadedOrders.map((o) => o.id),
      subtotal: totalSub,
      orders: loadedOrders,
    });
  }

  /* ── Confirmar cobro del modal ──────────────────────────────────────────── */
  async function handleConfirmPendingCheckout(e: React.FormEvent) {
    e.preventDefault();
    if (!checkoutTarget || !activeSessionId || processing) return;

    const discNum = Number(modalDiscount || 0);
    const tipNum = Number(modalTip || 0);
    const finalTotal = Math.max(0, checkoutTarget.subtotal - discNum) + tipNum;
    let cashNum = modalMethod === 'efectivo' ? Number(modalCash || 0) : null;

    if (modalMethod === 'efectivo' && (cashNum === null || cashNum < finalTotal)) {
      setModalError('El efectivo recibido es menor al total a cobrar.');
      return;
    }

    let mixBreakdown: PaymentSplitItem[] | null = null;
    if (modalMethod === 'mixto') {
      const cashPart = Math.round(Number(modalMixCash || 0));
      const otherPart = Math.round(finalTotal - cashPart);
      if (cashPart <= 0 || otherPart <= 0) {
        setModalError('En pago mixto ingresa una parte en Efectivo mayor a $0 y menor al total.');
        return;
      }
      mixBreakdown = [
        { method: 'efectivo', amount: cashPart },
        { method: modalMixSecondMethod, amount: otherPart },
      ];
      cashNum = cashPart;
    }

    setProcessing(true);
    setModalError(null);

    try {
      let fiadoId = '';
      if (modalMethod === 'fiado') {
        fiadoId = await resolveFiadoCustomerId(modalFiadoId, modalNewFiado);
      }

      let saleData: { sale_id?: string; invoice_number: number; total: number; change_given: number };

      // Intentar consolidar si son varias comandas mediante merge_and_complete_sales
      if (checkoutTarget.saleIds.length > 1) {
        const mergePayload: Record<string, unknown> = {
          p_sale_ids: checkoutTarget.saleIds,
          p_cash_session_id: activeSessionId,
          p_payment_method: modalMethod,
          p_cash_received: cashNum,
          p_discount: discNum,
          p_tip: tipNum,
        };
        if (modalMethod === 'mixto' && mixBreakdown) {
          mergePayload.p_payment_breakdown = mixBreakdown;
        }
        const { data: mergedData, error: mergeErr } = await supabase.rpc('merge_and_complete_sales', mergePayload);

        if (mergeErr) {
          if (modalMethod === 'mixto') {
            throw mergeErr;
          }
          // Respaldo: si aún no corrieron el SQL nuevo, cobrar una a una
          let lastSale: { invoice_number: number; total: number; change_given: number } | null = null;
          for (let i = 0; i < checkoutTarget.orders.length; i++) {
            const ord = checkoutTarget.orders[i];
            const isFirst = i === 0;
            const { data: sData, error: sErr } = await supabase.rpc('complete_sale', {
              p_sale_id: ord.id,
              p_cash_session_id: activeSessionId,
              p_payment_method: modalMethod,
              p_cash_received: modalMethod === 'efectivo' ? ord.subtotal : null,
              p_discount: isFirst ? discNum : 0,
              p_tip: isFirst ? tipNum : 0,
            });
            if (sErr) throw sErr;
            lastSale = sData;
          }
          saleData = lastSale!;
        } else {
          saleData = mergedData;
        }
      } else {
        const completePayload: Record<string, unknown> = {
          p_sale_id: checkoutTarget.saleIds[0],
          p_cash_session_id: activeSessionId,
          p_payment_method: modalMethod,
          p_cash_received: cashNum,
          p_discount: discNum,
          p_tip: tipNum,
        };
        if (modalMethod === 'mixto' && mixBreakdown) {
          completePayload.p_payment_breakdown = mixBreakdown;
        }
        const { data: sData, error: sErr } = await supabase.rpc('complete_sale', completePayload);
        if (sErr) throw sErr;
        saleData = sData;
      }

      if (modalMethod === 'fiado' && fiadoId) {
        await registerFiadoCargo(
          fiadoId,
          finalTotal,
          `Factura #${saleData.invoice_number} (${checkoutTarget.label})`
        );
      }

      const allItems = checkoutTarget.orders.flatMap((o) => o.items ?? []);
      const receipt: ReceiptData = {
        sale_id: saleData.sale_id ?? checkoutTarget.saleIds[0],
        invoice_number: saleData.invoice_number,
        date: new Date().toLocaleString('es-CO'),
        cashier: profile?.full_name ?? 'Caja',
        reference: checkoutTarget.label,
        payment_method: modalMethod,
        payment_breakdown: mixBreakdown,
        items: allItems.map((i) => ({
          name: i.products?.name ?? 'Producto',
          quantity: i.quantity,
          subtotal: i.subtotal,
        })),
        subtotal: checkoutTarget.subtotal,
        discount: discNum,
        tip: tipNum,
        total: finalTotal,
        cash_received: cashNum,
        change_given: modalMethod === 'efectivo' && cashNum !== null ? Math.max(0, cashNum - finalTotal) : 0,
        open_drawer:
          modalMethod === 'efectivo' ||
          (modalMethod === 'mixto' && Boolean(mixBreakdown && mixBreakdown[0].amount > 0)),
      };

      setLastReceipt(receipt);
      setNewOrderIds((prev) => {
        const next = new Set(prev);
        checkoutTarget.saleIds.forEach((id) => next.delete(id));
        return next;
      });
      setCheckoutTarget(null);
      setExpandedTable(null);
      setSummaryTick((t) => t + 1);

      await Promise.all([fetchPending(), fetchProducts()]);
      if (canPrintTickets) {
        setTimeout(() => printThermalReceipt(receipt), 150);
      }
    } catch (err: unknown) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e = err as any;
      const msg = e?.message || e?.details || (err instanceof Error ? err.message : 'Error cobrando comanda');
      setModalError(msg);
    } finally {
      setProcessing(false);
    }
  }

  /* ── Cancelar / Anular una comanda pendiente ────────────────────────────── */
  async function handleCancelPending(order: PendingOrder) {
    if (!confirm(`¿Anular la comanda #${order.invoice_number} de ${order.table_or_reference}?`)) return;
    setProcessing(true);
    try {
      const { error } = await supabase.rpc('cancel_pending_order', {
        p_sale_id: order.id,
        p_reason: 'Anulada desde Caja POS por ' + (profile?.full_name || 'cajero'),
      });
      if (error) {
        // Fallback directo
        const { error: updErr } = await supabase
          .from('sales')
          .update({ status: 'anulada' })
          .eq('id', order.id)
          .eq('status', 'pendiente');
        if (updErr) throw updErr;
        await supabase.from('audit_logs').insert({
          user_id: profile?.id ?? null,
          action: 'CANCEL_PENDING_ORDER',
          entity: 'sales',
          target_entity: 'sales',
          target_id: order.id,
          details: {
            invoice: order.invoice_number,
            table: order.table_or_reference,
            subtotal: order.subtotal,
            total: order.subtotal,
            role: profile?.role,
            actor_name: profile?.full_name,
          },
          reason: 'Anulada desde Caja POS por ' + (profile?.full_name || 'cajero'),
        });
      }
      setNewOrderIds((prev) => {
        const next = new Set(prev);
        next.delete(order.id);
        return next;
      });
      await fetchPending();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'No se pudo anular');
    } finally {
      setProcessing(false);
    }
  }

  /* ── Eliminar definitivamente una comanda (configurable por Super Admin) ──── */
  async function handleDeletePending(order: PendingOrder) {
    if (!canDeleteSale) {
      alert('No tienes permisos para eliminar pedidos permanentemente.');
      return;
    }
    if (!confirm(`¿ELIMINAR DEFINITIVAMENTE la comanda #${order.invoice_number} de ${order.table_or_reference}?\n\nEsta acción borrará el registro de la base de datos y no se puede deshacer.`)) return;
    setProcessing(true);
    try {
      const { error } = await supabase.rpc('delete_order', {
        p_sale_id: order.id,
        p_reason: 'Eliminada desde Caja POS por ' + (profile?.full_name || 'admin'),
      });
      if (error) {
        await supabase.from('audit_logs').insert({
          user_id: profile?.id ?? null,
          action: 'DELETE_ORDER',
          entity: 'sales',
          target_entity: 'sales',
          target_id: order.id,
          details: {
            invoice: order.invoice_number,
            table: order.table_or_reference,
            subtotal: order.subtotal,
            total: order.subtotal,
            status_before_delete: 'pendiente',
            role: profile?.role,
            actor_name: profile?.full_name,
          },
          reason: 'Eliminada desde Caja POS por ' + (profile?.full_name || 'admin'),
        });
        await supabase.from('sale_items').delete().eq('sale_id', order.id);
        const { error: delErr } = await supabase.from('sales').delete().eq('id', order.id);
        if (delErr) throw error;
      }
      setNewOrderIds((prev) => {
        const next = new Set(prev);
        next.delete(order.id);
        return next;
      });
      await fetchPending();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'No se pudo eliminar el pedido');
    } finally {
      setProcessing(false);
    }
  }

  function markTableSeen(tableRef: string) {
    const group = tableGroups.find((g) => g.tableRef === tableRef);
    if (!group) return;
    setNewOrderIds((prev) => {
      const next = new Set(prev);
      group.orders.forEach((o) => next.delete(o.id));
      return next;
    });
  }

  async function toggleTable(tableRef: string) {
    markTableSeen(tableRef);
    if (expandedTable === tableRef) {
      setExpandedTable(null);
      return;
    }
    setExpandedTable(tableRef);

    const group = tableGroups.find((g) => g.tableRef === tableRef);
    if (!group) return;

    setPendingOrders((prev) =>
      prev.map((o) =>
        group.orders.some((go) => go.id === o.id) && !o.items ? { ...o, loadingItems: true } : o
      )
    );

    for (const ord of group.orders) {
      if (!ord.items) {
        const items = await fetchOrderItems(ord.id);
        setPendingOrders((prev) =>
          prev.map((o) => (o.id === ord.id ? { ...o, items, loadingItems: false } : o))
        );
      }
    }
  }

  /* ── Apertura y Cierre rápido de Caja desde POS ──────────────────────────── */
  async function handleQuickOpenCash(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setCashActionBusy(true);
    setCashModalError(null);
    const initial = Number(openInitialCash || 0);
    const { error: err } = await supabase.from('cash_sessions').insert({
      cashier_id: profile.id,
      user_id: profile.id,
      initial_cash: initial,
      expected_cash: initial,
      status: 'abierta',
    });
    setCashActionBusy(false);
    if (err) {
      setCashModalError(err.message);
      return;
    }
    setOpenInitialCash('');
    setOpenCashModalOpen(false);
    await fetchActiveSession();
    await Promise.all([fetchPending(), fetchTables(), fetchProducts()]);
    setRecoverableInfo(await getRecoverablePendingSummary());
    setSummaryTick((t) => t + 1);
  }

  async function handleRecoverShiftAccounts() {
    if (recoveringShift) return;
    setRecoveringShift(true);
    try {
      const res = await recoverClosedShiftPendingAccounts(
        recoverableInfo?.last_closed_session_id ?? null,
        profile?.id ?? null
      );
      await fetchActiveSession();
      await Promise.all([fetchPending(), fetchTables(), fetchProducts()]);
      setRecoverableInfo(await getRecoverablePendingSummary());
      setSummaryTick((t) => t + 1);
      setAutoCloseBanner(
        res.recovered_sales_count > 0
          ? `✓ Recuperado: ${res.recovered_sales_count} cuenta(s) por cobrar (${fmt(res.recovered_total)}) restauradas${res.reopened_session ? ' y turno de caja reabierto' : ''}.`
          : res.reopened_session
            ? '✓ Turno anterior reabierto correctamente.'
            : 'No se encontraron cuentas pendientes anuladas por recuperar.'
      );
    } catch (err: unknown) {
      setAutoCloseBanner(
        `No se pudo completar la recuperación: ${err instanceof Error ? err.message : 'Error inesperado'}`
      );
    } finally {
      setRecoveringShift(false);
    }
  }

  async function handleQuickCloseCash(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSession) return;
    setCashActionBusy(true);
    setCashModalError(null);
    const actual = Number(closeActualCash || 0);
    const expected = Number(activeSession.expected_cash ?? activeSession.initial_cash ?? 0);
    const diff = actual - expected;

    const { data: closeRpcData, error: err } = await supabase.rpc('close_cash_session', {
      p_session_id: activeSession.id,
      p_actual_cash: actual,
      p_notes: closeCashNotes,
    });
    let resetInfo = (closeRpcData as {
      reset_result?: { cancelled_pending_count?: number; released_tables_count?: number };
    } | null)?.reset_result;

    if (err) {
      const { error: updErr } = await supabase
        .from('cash_sessions')
        .update({
          status: 'cerrada',
          closed_at: new Date().toISOString(),
          actual_cash: actual,
          difference: diff,
          notes: closeCashNotes || 'Cierre manual desde Caja POS',
        })
        .eq('id', activeSession.id);
      if (updErr) {
        setCashModalError(err.message);
        setCashActionBusy(false);
        return;
      }
    }

    if (!resetInfo) {
      resetInfo = await resetShiftOperationalState(
        closeCashNotes || 'Cierre manual desde Caja POS',
        profile?.id ?? null
      );
    }

    setCashActionBusy(false);
    setCloseCashModalOpen(false);
    setCloseActualCash('');
    setCloseCashNotes('');
    setAutoCloseBanner(
      `✓ Turno cerrado correctamente. Diferencia: ${fmt(diff)}. ` +
        ((resetInfo?.cancelled_pending_count ?? 0) > 0 || (resetInfo?.released_tables_count ?? 0) > 0
          ? `Turno reiniciado (${resetInfo?.cancelled_pending_count ?? 0} comanda(s) pendiente(s) anulada(s), ${resetInfo?.released_tables_count ?? 0} mesa(s) liberada(s)).`
          : 'Sistema reiniciado para iniciar el próximo turno desde cero.')
    );

    if (canPrintTickets) {
      openCashCloseInDedicatedWindow({
        session_id: activeSession.id,
        opened_at: activeSession.opened_at ? new Date(activeSession.opened_at).toLocaleString('es-CO') : undefined,
        closed_at: new Date().toLocaleString('es-CO'),
        cashier_name: profile?.full_name,
        initial_cash: activeSession.initial_cash,
        expected_cash: expected,
        actual_cash: actual,
        difference: diff,
        notes: closeCashNotes || undefined,
        sales_by_method: closePaymentBreakdown,
      });
    }

    await resetPosShiftUi();
    await fetchActiveSession();
    await Promise.all([fetchPending(), fetchTables(), fetchProducts()]);
    setSummaryTick((t) => t + 1);
  }

  /* ── Imprimir pre-cuenta / factura de una mesa o comanda pendiente ───────── */
  async function handlePrintTableBill(label: string, orders: PendingOrder[]) {
    setProcessing(true);
    try {
      const allItems: { name: string; quantity: number; subtotal: number }[] = [];
      let totalTip = 0;
      let subSum = 0;

      for (const ord of orders) {
        const items = ord.items ?? (await fetchOrderItems(ord.id));
        for (const it of items) {
          allItems.push({
            name: it.products?.name ?? 'Producto',
            quantity: it.quantity,
            subtotal: it.subtotal,
          });
        }
        subSum += Number(ord.subtotal ?? 0);
        totalTip += Number(ord.tip_amount ?? 0);
      }

      const receipt: ReceiptData = {
        sale_id: orders[0]?.id,
        invoice_number: orders.map((o) => `#${o.invoice_number}`).join(', '),
        date: new Date().toLocaleString('es-CO'),
        cashier: profile?.full_name ?? 'Caja',
        reference: label,
        payment_method: 'pendiente',
        items: allItems,
        subtotal: subSum,
        discount: 0,
        tip: totalTip,
        total: subSum + totalTip,
        is_pre_cuenta: true,
      };

      setLastReceipt(receipt);
      setTimeout(async () => {
        const res = await printThermalReceipt(receipt);
        setPrintMethod(res.method);
      }, 100);
    } finally {
      setProcessing(false);
    }
  }

  /* ── Cargar e imprimir facturas ya cobradas del turno actual por mesa ────── */
  async function openInvoicesModal() {
    setInvoicesModalOpen(true);
    if (!activeSessionId) {
      setRecentInvoices([]);
      setLoadingInvoices(false);
      return;
    }
    setLoadingInvoices(true);
    const primary = await supabase
      .from('sales')
      .select(
        'id, invoice_number, table_or_reference, payment_method, payment_breakdown, subtotal, discount, tip_amount, total, cash_received, change_given, completed_at, created_at, status'
      )
      .eq('cash_session_id', activeSessionId)
      .order('created_at', { ascending: false })
      .limit(120);
    let data = primary.data as (CompletedInvoiceRow & { status: string })[] | null;
    if (primary.error) {
      const fb = await supabase
        .from('sales')
        .select(
          'id, invoice_number, table_or_reference, payment_method, subtotal, discount, tip_amount, total, cash_received, change_given, completed_at, created_at, status'
        )
        .eq('cash_session_id', activeSessionId)
        .order('created_at', { ascending: false })
        .limit(120);
      data = (fb.data ?? []) as (CompletedInvoiceRow & { status: string })[];
    }
    const completed = (data ?? []).filter((r) =>
      ['completada', 'paid', 'completed'].includes(String(r.status))
    );
    setRecentInvoices(completed as CompletedInvoiceRow[]);
    setLoadingInvoices(false);
  }

  async function handlePrintCompletedInvoice(inv: CompletedInvoiceRow) {
    setProcessing(true);
    try {
      const items = await fetchOrderItems(inv.id);
      const receipt: ReceiptData = {
        sale_id: inv.id,
        invoice_number: inv.invoice_number,
        date: new Date(inv.completed_at ?? inv.created_at).toLocaleString('es-CO'),
        cashier: profile?.full_name ?? 'Caja',
        reference: inv.table_or_reference,
        payment_method: inv.payment_method ?? 'efectivo',
        payment_breakdown: inv.payment_breakdown ?? null,
        items: items.map((i) => ({
          name: i.products?.name ?? 'Producto',
          quantity: i.quantity,
          subtotal: i.subtotal,
        })),
        subtotal: Number(inv.subtotal ?? inv.total ?? 0),
        discount: Number(inv.discount ?? 0),
        tip: Number(inv.tip_amount ?? 0),
        total: Number(inv.total ?? inv.subtotal ?? 0),
        cash_received: inv.cash_received,
        change_given: inv.change_given,
      };
      setLastReceipt(receipt);
      setTimeout(async () => {
        const res = await printThermalReceipt(receipt);
        setPrintMethod(res.method);
      }, 100);
    } finally {
      setProcessing(false);
    }
  }

  async function handleVoidCompletedInvoice(inv: CompletedInvoiceRow) {
    if (!canVoidSale) return;
    const reason = prompt(`Motivo para anular Factura #${inv.invoice_number} (${fmt(inv.total ?? inv.subtotal ?? 0)}):`);
    if (!reason || !reason.trim()) return;
    setProcessing(true);
    try {
      const { error } = await supabase.rpc('void_sale', {
        p_sale_id: inv.id,
        p_reason: reason.trim(),
      });
      if (error) {
        alert(error.message);
        return;
      }
      setRecentInvoices((prev) => prev.filter((r) => r.id !== inv.id));
      await Promise.all([fetchProducts(), fetchActiveSession()]);
      setSummaryTick((t) => t + 1);
    } finally {
      setProcessing(false);
    }
  }

  const filteredProducts = products.filter(
    (p) =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.barcode && p.barcode.includes(search))
  );

  const totalNewAlerts = newOrderIds.size;
  const totalCartItems = cart.reduce((s, c) => s + c.quantity, 0);

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <ThermalReceipt data={lastReceipt} />

      <div className="print:hidden min-h-[calc(100dvh-57px)] lg:h-dvh flex flex-col lg:overflow-hidden p-2.5 sm:p-3 gap-3">

        {/* ── Barra de estado y alerta visual no sonora ── */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-xl px-4 py-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className={`text-xs font-bold px-3 py-1 rounded-full border flex items-center gap-1.5 ${
              activeSessionId
                ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/40'
                : 'bg-rose-950/60 text-rose-300 border-rose-700/40'
            }`}>
              <span className={`w-2 h-2 rounded-full ${activeSessionId ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'}`} />
              {activeSessionId ? 'Caja Abierta' : 'Sin turno — Abre caja'}
            </span>

            {activeSessionId ? (
              <button
                type="button"
                onClick={() => {
                  setCashModalError(null);
                  setCloseCashModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black shadow-md shadow-rose-700/25 transition-all"
                title="Cerrar turno de caja actual"
              >
                <Lock className="w-3.5 h-3.5" />
                Cerrar Caja
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setCashModalError(null);
                  setOpenCashModalOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black shadow-md transition-all"
                title="Abrir turno de caja"
              >
                <Coins className="w-3.5 h-3.5" />
                Abrir Caja
              </button>
            )}

            <button
              type="button"
              onClick={() => router.push('/caja')}
              className="text-[11px] font-mono px-2.5 py-1 rounded-full bg-slate-950 hover:bg-slate-800 border border-slate-800 text-amber-300/90 flex items-center gap-1 transition-colors"
              title="Configurar hora de inicio y fin del turno en Control de Caja"
            >
              <Timer className="w-3 h-3 text-amber-400" />
              {autoCloseCfg.auto_close_enabled
                ? activeSession?.opened_at
                  ? `Turno ${autoCloseCfg.shift_start_time} → Cierra ${getSessionScheduledCloseInfo(activeSession.opened_at, autoCloseCfg.auto_close_time).closeLabel}`
                  : `Turno ${autoCloseCfg.shift_start_time} → ${autoCloseCfg.auto_close_time}`
                : `Turno ${autoCloseCfg.shift_start_time} · Manual`}
            </button>

            <span className={`text-xs font-semibold flex items-center gap-1 ${isOnline ? 'text-emerald-400' : 'text-rose-400'}`}>
              {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              {isOnline ? 'En línea' : 'Offline'}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {totalNewAlerts > 0 && (
              <button
                onClick={() => setMobileTab('comandas')}
                className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-amber-500 text-slate-950 font-black text-xs shadow-lg shadow-amber-500/30 animate-pulse"
              >
                <Bell className="w-4 h-4" />
                ¡{totalNewAlerts} pedido(s) nuevo(s) en mesa!
              </button>
            )}

            {canConfigPrinter && (
              <button
                type="button"
                onClick={() => setPrinterModalOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs font-bold text-slate-200"
                title="Configurar impresora térmica (58mm / 80mm / USB / Bluetooth)"
              >
                <Printer className="w-3.5 h-3.5 text-cyan-400" />
                Impresora ({printerWidthLabel})
              </button>
            )}

            <button
              type="button"
              onClick={() => setAssignTablesOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-cyan-500/40 rounded-lg text-xs font-bold text-cyan-300"
              title="Asignar mesas a tomadores de pedidos (opcional)"
            >
              <Users className="w-3.5 h-3.5 text-cyan-400" />
              Asignar Mesas
            </button>

            <button
              type="button"
              onClick={openInvoicesModal}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs font-bold text-amber-300"
              title="Buscar e imprimir factura según la mesa"
            >
              <Receipt className="w-3.5 h-3.5 text-amber-400" />
              Facturas por Mesa
            </button>

            {lastReceipt && canPrintTickets && (
              <button
                onClick={() => printThermalReceipt(lastReceipt)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs font-semibold"
                title={`Último: ${printMethod}`}
              >
                <Printer className="w-3.5 h-3.5 text-brand-400" />
                Reimprimir #{lastReceipt.invoice_number}
              </button>
            )}
          </div>
        </div>

        {autoCloseBanner && (
          <div className="shrink-0 bg-amber-950/40 border border-amber-600/50 text-amber-200 rounded-xl px-4 py-2 text-xs flex items-center justify-between gap-2">
            <span>{autoCloseBanner}</span>
            <button onClick={() => setAutoCloseBanner(null)} className="text-amber-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {recoverableInfo &&
          (recoverableInfo.count > 0 ||
            (!activeSessionId && recoverableInfo.last_auto_closed && recoverableInfo.last_closed_session_id)) && (
            <div className="shrink-0 bg-cyan-950/50 border border-cyan-500/50 text-cyan-100 rounded-xl px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-bold text-cyan-300">
                  {recoverableInfo.count > 0
                    ? `🔄 Se detectaron ${recoverableInfo.count} cuenta(s) por cobrar (${fmt(recoverableInfo.total)}) anuladas en el último cierre.`
                    : '🔄 El turno anterior se cerró automáticamente hace poco.'}
                </p>
                <p className="text-[11px] text-cyan-200/80">
                  Puedes restaurar las cuentas pendientes en sus mesas y continuar el turno sin perder los pedidos.
                </p>
              </div>
              <button
                type="button"
                disabled={recoveringShift}
                onClick={handleRecoverShiftAccounts}
                className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs shadow-md disabled:opacity-50"
              >
                {recoveringShift ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                {recoveringShift ? 'Restaurando…' : 'Restaurar Cuentas por Cobrar'}
              </button>
            </div>
          )}

        {/* ── Tabs solo para móvil/tablet (< lg) ── */}
        <div className="lg:hidden grid grid-cols-3 gap-1.5 bg-slate-900 p-1 rounded-xl border border-slate-800 shrink-0">
          <button
            onClick={() => setMobileTab('catalog')}
            className={`py-2 rounded-lg text-xs font-bold ${
              mobileTab === 'catalog' ? 'bg-brand-500 text-slate-950' : 'text-slate-400'
            }`}
          >
            Catálogo
          </button>
          <button
            onClick={() => setMobileTab('cart')}
            className={`py-2 rounded-lg text-xs font-bold ${
              mobileTab === 'cart' ? 'bg-brand-500 text-slate-950' : 'text-slate-400'
            }`}
          >
            Caja ({totalCartItems})
          </button>
          <button
            onClick={() => setMobileTab('comandas')}
            className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
              mobileTab === 'comandas'
                ? 'bg-brand-500 text-slate-950'
                : totalNewAlerts > 0
                ? 'text-amber-300 bg-amber-500/15 animate-pulse'
                : 'text-slate-400'
            }`}
          >
            Mesas ({tableGroups.length})
          </button>
        </div>

        {/* ── Cuerpo principal ── */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 lg:overflow-hidden">

          {/* Columna 1: Catálogo */}
          <div className={`${mobileTab === 'catalog' ? 'flex' : 'hidden'} lg:flex lg:col-span-5 flex-col gap-3 lg:overflow-hidden`}>
            <div className="relative shrink-0 flex items-center gap-1.5">
              <div className="relative flex-1">
                <Barcode className="w-5 h-5 absolute left-3.5 top-1/2 -translate-y-1/2 text-brand-400" />
                <input
                  ref={barcodeRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && search.trim()) {
                      const hit = products.find((p) => p.barcode === search.trim());
                      if (hit) { addToCart(hit); setSearch(''); }
                      else alert(`Código "${search}" no encontrado.`);
                    }
                  }}
                  placeholder="Código de barras o buscar… (Enter = agregar)"
                  className="w-full bg-slate-900 border border-slate-700 focus:border-brand-500 rounded-xl pl-11 pr-9 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none font-mono transition-all"
                />
                {search && (
                  <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-100">
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="p-2.5 bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30 rounded-xl transition-all flex items-center justify-center shrink-0 active:scale-95"
                title="Escanear con cámara (QR o Código de Barras)"
              >
                <Camera className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto scrollbar-none grid grid-cols-2 xl:grid-cols-3 gap-2 content-start">
              {paginateSlice(filteredProducts, posCatalogPage, posCatalogPageSize).paged.map((prod) => (
                <button
                  key={prod.id}
                  onClick={() => addToCart(prod)}
                  className="text-left p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-brand-500/50 flex flex-col justify-between transition-all active:scale-[0.97] group"
                >
                  <div className="flex items-start gap-2">
                    {prod.image_url ? (
                      <img
                        src={prod.image_url}
                        alt={prod.name}
                        referrerPolicy="no-referrer"
                        className="w-10 h-10 rounded-lg object-cover bg-slate-950 shrink-0 border border-slate-800"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-slate-950 border border-slate-800/80 flex items-center justify-center shrink-0 text-slate-600 group-hover:text-amber-400/70 transition-colors">
                        <Wine className="w-5 h-5" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="text-[9px] text-slate-500 font-mono truncate">{prod.presentation}</p>
                      <p className="font-semibold text-xs sm:text-sm text-slate-100 line-clamp-2 leading-tight mt-0.5">{prod.name}</p>
                    </div>
                  </div>
                  <div className="mt-2 pt-1.5 border-t border-slate-800 flex items-center justify-between">
                    <span className="text-amber-400 font-bold text-xs sm:text-sm font-mono">{fmt(prod.sale_price)}</span>
                    <span className="text-[10px] text-slate-500">
                      {prod.is_combo ? '✦ Combo' : `Stock: ${prod.stock}`}
                    </span>
                  </div>
                </button>
              ))}
              {filteredProducts.length === 0 && (
                <div className="col-span-full flex flex-col items-center justify-center h-40 text-slate-500 text-sm">
                  <Search className="w-8 h-8 mb-2 text-slate-800" /> Sin resultados.
                </div>
              )}
            </div>
            <PaginationBar
              page={posCatalogPage}
              pageSize={posCatalogPageSize}
              totalItems={filteredProducts.length}
              onPageChange={setPosCatalogPage}
              onPageSizeChange={(s) => {
                setPosCatalogPageSize(s);
                setPosCatalogPage(1);
              }}
              pageSizeOptions={[15, 24, 36]}
              compact
              className="mt-2 pt-2 border-t border-slate-800/80 shrink-0"
            />
          </div>

          {/* Columna 2: Caja Directa / Carrito */}
          <div className={`${mobileTab === 'cart' ? 'flex' : 'hidden'} lg:flex lg:col-span-3 flex-col gap-3 lg:overflow-hidden`}>
            <div className="bg-slate-900 border border-slate-800 rounded-xl flex flex-col overflow-hidden flex-1">
              <div className="px-3.5 py-3 border-b border-slate-800 flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5">
                  <ShoppingCart className="w-4 h-4 text-brand-400" />
                  <span className="font-bold text-xs sm:text-sm">Venta Rápida</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    list="pos-tables-list"
                    type="text"
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                    placeholder="Mesa / Barra"
                    className="px-2 py-1 text-xs rounded-lg bg-slate-950 border border-slate-700 text-slate-200 w-28 outline-none focus:border-brand-500 font-semibold"
                  />
                  <datalist id="pos-tables-list">
                    {registeredTables.map((t) => (
                      <option key={t} value={t} />
                    ))}
                  </datalist>
                  {cart.length > 0 && (
                    <button onClick={() => updateCart([])} className="p-1 rounded text-rose-400 hover:bg-rose-950/40" title="Vaciar">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto scrollbar-none p-3 space-y-2 min-h-[120px]">
                {cart.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-full min-h-[100px] text-slate-600 text-xs">
                    <UtensilsCrossed className="w-7 h-7 mb-1 stroke-[1.2]" />
                    Escanea o toca un producto
                  </div>
                ) : cart.map((item) => (
                  <div key={item.product_id} className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-semibold text-slate-200 truncate">{item.name}</p>
                      <p className="text-[10px] text-slate-400 font-mono">{fmt(item.price)} c/u</p>
                    </div>
                    <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5">
                      <button onClick={() => changeQty(item.product_id, -1)} className="w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-slate-100">
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-5 text-center text-xs font-bold font-mono">{item.quantity}</span>
                      <button onClick={() => changeQty(item.product_id, 1)} className="w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-slate-100">
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                    <span className="text-xs font-bold font-mono text-amber-400 w-16 text-right">{fmt(item.price * item.quantity)}</span>
                  </div>
                ))}
              </div>

              <div className="px-3.5 py-3 border-t border-slate-800 space-y-2.5 shrink-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-400">Descuento:</span>
                  <input
                    type="number"
                    min="0"
                    value={discount}
                    onChange={(e) => setDiscount(e.target.value)}
                    placeholder="$0"
                    className="w-24 px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-right text-slate-200 outline-none focus:border-brand-500"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-400">Propina (opc.):</span>
                    <button
                      type="button"
                      onClick={() => setTipAmount(String(Math.round(subtotal * 0.05)))}
                      className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 font-mono font-bold"
                      title="Propina opcional del 5%"
                    >
                      +5%
                    </button>
                    <button
                      type="button"
                      onClick={() => setTipAmount(String(Math.round(subtotal * 0.1)))}
                      className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 border border-slate-700 font-mono font-bold"
                      title="Propina opcional del 10%"
                    >
                      +10%
                    </button>
                    {tipAmount && (
                      <button
                        type="button"
                        onClick={() => setTipAmount('')}
                        className="text-[9px] px-1 py-0.5 rounded text-rose-400 hover:bg-rose-950/40 font-mono"
                        title="Sin propina"
                      >
                        0
                      </button>
                    )}
                  </div>
                  <input
                    type="number"
                    min="0"
                    value={tipAmount}
                    onChange={(e) => setTipAmount(e.target.value)}
                    placeholder="Opcional $0"
                    className="w-24 px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-right text-amber-300 font-bold outline-none focus:border-amber-500"
                  />
                </div>

                <div className="flex justify-between items-baseline">
                  <span className="text-xs font-bold text-slate-400">TOTAL:</span>
                  <span className="text-xl font-black font-mono text-amber-400">{fmt(netTotal)}</span>
                </div>

                <div className="grid grid-cols-3 gap-1">
                  {PAY_METHODS.map((m) => (
                    <button
                      key={m.key}
                      onClick={() => {
                        setPaymentMethod(m.key);
                        if (m.key === 'mixto' && !mixCash && netTotal > 0) {
                          setMixCash(String(Math.round(netTotal / 2)));
                        }
                      }}
                      className={`py-1.5 rounded-lg text-[10px] font-bold transition-all ${
                        m.key === 'mixto' ? 'col-span-2' : ''
                      } ${
                        paymentMethod === m.key
                          ? m.key === 'fiado'
                            ? 'bg-rose-600 text-white'
                            : m.key === 'mixto'
                              ? 'bg-cyan-500 text-slate-950'
                              : 'bg-brand-500 text-slate-950'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700 border border-slate-700'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {paymentMethod === 'mixto' && (
                  <div className="space-y-1.5 bg-cyan-950/20 border border-cyan-500/30 rounded-lg p-2">
                    <div className="flex items-center justify-between text-[10px] text-cyan-300 font-bold">
                      <span>Pago Mixto (Efectivo + Transferencia)</span>
                      <span className="font-mono">{fmt(netTotal)}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <label className="text-[9px] text-slate-400 block mb-0.5">Efectivo ($)</label>
                        <input
                          type="number"
                          min="0"
                          max={netTotal}
                          value={mixCash}
                          onChange={(e) => setMixCash(e.target.value)}
                          placeholder="0"
                          className="w-full p-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-emerald-300 font-bold outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="text-[9px] text-slate-400 block mb-0.5">
                          {PAYMENT_METHOD_LABELS[mixSecondMethod] ?? mixSecondMethod} ($)
                        </label>
                        <input
                          type="number"
                          min="0"
                          max={netTotal}
                          value={Math.max(0, netTotal - Number(mixCash || 0))}
                          onChange={(e) => {
                            const other = Math.max(0, Math.min(netTotal, Number(e.target.value || 0)));
                            setMixCash(String(Math.max(0, netTotal - other)));
                          }}
                          className="w-full p-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-sky-300 font-bold outline-none focus:border-cyan-500"
                        />
                      </div>
                    </div>
                    <div className="flex gap-1">
                      {MIX_DIGITAL_METHODS.map((dm) => (
                        <button
                          key={dm.key}
                          type="button"
                          onClick={() => setMixSecondMethod(dm.key)}
                          className={`flex-1 py-1 rounded text-[9px] font-bold border ${
                            mixSecondMethod === dm.key
                              ? 'bg-sky-500 text-slate-950 border-sky-400'
                              : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
                          }`}
                        >
                          {dm.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {paymentMethod === 'efectivo' && (
                  <div className="space-y-1.5">
                    <div className="flex gap-2 items-center">
                      <input
                        type="number"
                        value={cashReceived}
                        onChange={(e) => setCashReceived(e.target.value)}
                        placeholder="Efectivo recibido"
                        className="flex-1 p-2 rounded-lg bg-slate-950 border border-slate-700 text-xs font-mono text-slate-100 outline-none focus:border-brand-500"
                      />
                      <span className="text-[11px] text-emerald-400 font-bold whitespace-nowrap">
                        Cambio: {fmt(changePreview)}
                      </span>
                    </div>
                    {netTotal > 0 && (
                      <div className="flex gap-1">
                        {[netTotal, 20000, 50000, 100000].map((v, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => setCashReceived(String(v))}
                            className="flex-1 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-mono text-slate-300"
                          >
                            {i === 0 ? 'Exacto' : `$${v / 1000}k`}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {paymentMethod === 'fiado' && (
                  <div className="space-y-1.5 bg-rose-950/20 border border-rose-500/30 rounded-lg p-2">
                    <select
                      value={selectedFiadoId}
                      onChange={(e) => setSelectedFiadoId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 outline-none"
                    >
                      <option value="">-- Nuevo cliente fiado --</option>
                      {fiados.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.customer_name} (Debe {fmt(f.total_debt)})
                        </option>
                      ))}
                    </select>
                    {!selectedFiadoId && (
                      <input
                        type="text"
                        value={newFiadoName}
                        onChange={(e) => setNewFiadoName(e.target.value)}
                        placeholder="Nombre cliente nuevo…"
                        className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-100 outline-none"
                      />
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    disabled={processing || cart.length === 0}
                    onClick={handleSendToQueue}
                    className="py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold text-xs flex items-center justify-center gap-1 disabled:opacity-40"
                  >
                    <Clock className="w-3.5 h-3.5 text-brand-400" />
                    A Mesa
                  </button>
                  <button
                    disabled={processing || cart.length === 0}
                    onClick={handleDirectCheckout}
                    className="py-2.5 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1 disabled:opacity-40 shadow-lg shadow-brand-500/20"
                  >
                    {processing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Coins className="w-3.5 h-3.5" />}
                    Cobrar
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Columna 3: Comandas por Mesa con Alertas Visuales + Resumen Día */}
          <div className={`${mobileTab === 'comandas' ? 'flex' : 'hidden'} lg:flex lg:col-span-4 flex-col gap-3 lg:overflow-hidden`}>
            {/* Monitor de Mesas / Comandas */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl flex flex-col overflow-hidden flex-1 min-h-[260px]">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between shrink-0">
                <h2 className="font-bold text-sm flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-400" />
                  Comandas por Mesa
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 text-[10px] font-black border border-amber-500/30">
                    {pendingOrders.length} ped. / {tableGroups.length} mesas
                  </span>
                </h2>
                <button
                  onClick={fetchPending}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                  title="Actualizar comandas"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto scrollbar-none p-2.5 space-y-2">
                {!activeSessionId ? (
                  <div className="flex flex-col items-center justify-center h-32 text-slate-500 text-xs text-center px-4">
                    <CheckCircle2 className="w-8 h-8 mb-1.5 stroke-[1.5] text-slate-600" />
                    Sin turno abierto — las comandas inician en cero al abrir caja
                  </div>
                ) : tableGroups.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-32 text-slate-600 text-xs">
                    <CheckCircle2 className="w-8 h-8 mb-1.5 stroke-[1.5]" />
                    Sin comandas pendientes — todo al día
                  </div>
                ) : paginateSlice(tableGroups, comandasPage, 8).paged.map((group) => (
                  <div
                    key={group.tableRef}
                    className={`rounded-xl border overflow-hidden transition-all ${
                      group.isNew
                        ? 'border-amber-400 bg-amber-500/10 shadow-lg shadow-amber-500/20 ring-1 ring-amber-400/50'
                        : 'border-slate-800 bg-slate-950/60'
                    }`}
                  >
                    {/* Cabecera Mesa */}
                    <button
                      className="w-full flex items-center justify-between gap-2 px-3.5 py-3 text-left"
                      onClick={() => toggleTable(group.tableRef)}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {group.isNew ? (
                          <span className="relative flex h-3 w-3 shrink-0">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                            <span className="relative inline-flex rounded-full h-3 w-3 bg-amber-500" />
                          </span>
                        ) : (
                          <span className="w-2.5 h-2.5 rounded-full bg-slate-600 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <p className={`text-sm font-black truncate ${group.isNew ? 'text-amber-300' : 'text-slate-100'}`}>
                              {group.baseTable}
                            </p>
                            {group.customerName ? (
                              <span className="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-200 border border-sky-500/35 text-[10px] font-bold truncate max-w-[140px]">
                                Cliente: {group.customerName}
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded-full bg-slate-800/80 text-slate-400 border border-slate-700 text-[9px] font-semibold">
                                Sin cliente
                              </span>
                            )}
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingCustomer({ baseTable: group.baseTable, value: group.customerName });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.stopPropagation();
                                  setEditingCustomer({ baseTable: group.baseTable, value: group.customerName });
                                }
                              }}
                              className="p-1 rounded-md bg-slate-800 hover:bg-sky-500/20 text-slate-300 hover:text-sky-300 border border-slate-700 cursor-pointer"
                              title="Editar nombre del cliente de esta mesa"
                            >
                              <Edit3 className="w-3 h-3" />
                            </span>
                            {group.isNew && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[9px] font-black uppercase tracking-wider">
                                ¡Nuevo!
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-400">
                            <span className="font-bold text-slate-300">{group.totalOrders}</span> pedido(s) realizado(s) · Desde{' '}
                            {new Date(group.oldestAt).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}
                          </p>
                          {group.waiterNames.length > 0 && (
                            <div className="mt-1 flex items-center gap-1 flex-wrap">
                              {group.waiterNames.map((wName) => (
                                <span
                                  key={wName}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 text-[10px] font-semibold"
                                >
                                  <User className="w-2.5 h-2.5" />
                                  {wName}
                                </span>
                              ))}
                              {group.waiterNames.length > 1 && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9px] font-bold">
                                  {group.waiterNames.length} tomadores
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-sm font-black font-mono text-amber-400">
                          {fmt(group.totalAmount)}
                        </span>
                        {expandedTable === group.tableRef
                          ? <ChevronDown className="w-4 h-4 text-slate-400" />
                          : <ChevronRight className="w-4 h-4 text-slate-400" />
                        }
                      </div>
                    </button>

                    {/* Detalle expandido por mesa */}
                    {expandedTable === group.tableRef && (
                      <div className="border-t border-slate-800 p-2.5 space-y-2 bg-slate-950/40">
                        <div className="flex items-center gap-1.5">
                          {canPrintTickets && (
                            <button
                              type="button"
                              onClick={() => handlePrintTableBill(group.tableRef, group.orders)}
                              disabled={processing}
                              className="flex-1 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 font-bold text-xs flex items-center justify-center gap-1.5"
                              title="Imprimir cuenta consolidada de esta mesa"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              Imprimir Cuenta Mesa
                            </button>
                          )}
                          {group.orders.length > 1 && (
                            <button
                              onClick={() => openPendingCheckout('table', group.tableRef, group.orders)}
                              disabled={processing}
                              className="flex-1 py-2 rounded-lg bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 shadow-md"
                            >
                              <Coins className="w-3.5 h-3.5" />
                              Cobrar Mesa ({fmt(group.totalAmount)})
                            </button>
                          )}
                        </div>

                        {group.orders.map((ord) => {
                          const ordData = pendingOrders.find((o) => o.id === ord.id);
                          return (
                            <div key={ord.id} className="bg-slate-900 border border-slate-800 rounded-lg p-2.5 space-y-2">
                              <div className="flex items-center justify-between gap-2">
                                <div>
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <p className="text-xs font-bold text-slate-200">
                                      Comanda #{ord.invoice_number}
                                    </p>
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-cyan-300 text-[10px] font-semibold">
                                      <User className="w-2.5 h-2.5" />
                                      {ord.waiter_name || 'Sin asignar'}
                                    </span>
                                  </div>
                                  <p className="text-[10px] text-slate-500">
                                    {new Date(ord.created_at).toLocaleTimeString('es-CO', {
                                      hour: '2-digit', minute: '2-digit', second: '2-digit',
                                    })}
                                  </p>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {canPrintTickets && (
                                    <button
                                      type="button"
                                      onClick={() => handlePrintTableBill(`${group.tableRef} (#${ord.invoice_number})`, [ord])}
                                      disabled={processing}
                                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700"
                                      title="Imprimir comanda de esta mesa"
                                    >
                                      <Printer className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {canVoidSale && (
                                    <button
                                      onClick={() => handleCancelPending(ord)}
                                      disabled={processing}
                                      className="p-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-500/30"
                                      title="Anular comanda"
                                    >
                                      <Ban className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {canDeleteSale && (
                                    <button
                                      onClick={() => handleDeletePending(ord)}
                                      disabled={processing}
                                      className="p-1.5 rounded-lg bg-red-950/60 hover:bg-red-900 text-red-300 border border-red-500/40"
                                      title="Eliminar comanda definitivamente"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  <button
                                    onClick={() => openPendingCheckout('single', `${group.tableRef} (#${ord.invoice_number})`, [ord])}
                                    disabled={processing}
                                    className="px-2.5 py-1.5 bg-brand-500 hover:bg-brand-400 text-slate-950 rounded-lg font-black text-xs disabled:opacity-50 flex items-center gap-1"
                                  >
                                    <Coins className="w-3 h-3" />
                                    Cobrar {fmt(ord.subtotal)}
                                  </button>
                                </div>
                              </div>

                              {ordData?.loadingItems ? (
                                <div className="flex items-center gap-2 text-slate-500 text-xs">
                                  <Loader2 className="w-3 h-3 animate-spin" /> Cargando productos…
                                </div>
                              ) : ordData?.items ? (
                                <div className="space-y-0.5 border-t border-slate-800/80 pt-1.5">
                                  {ordData.items.map((item, idx) => (
                                    <div key={idx} className="flex justify-between text-[11px] text-slate-300">
                                      <span>{item.products?.name ?? 'Producto'} <strong className="text-amber-300">×{item.quantity}</strong></span>
                                      <span className="font-mono text-slate-400">{fmt(item.subtotal)}</span>
                                    </div>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <PaginationBar
                page={comandasPage}
                pageSize={8}
                totalItems={tableGroups.length}
                onPageChange={setComandasPage}
                compact
              />
            </div>

            {/* Resumen del día */}
            <DailySummaryPanel sessionId={activeSessionId} refreshTick={summaryTick} />
          </div>
        </div>
      </div>

      {/* ── Modal de Cobro de Mesa / Comanda ── */}
      {checkoutTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <div>
                <h3 className="font-bold text-slate-100 text-sm">Cobrar: {checkoutTarget.label}</h3>
                <p className="text-[11px] text-slate-400">
                  {checkoutTarget.orders.length} comanda(s) · Subtotal {fmt(checkoutTarget.subtotal)}
                </p>
              </div>
              <button onClick={() => setCheckoutTarget(null)} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmPendingCheckout} className="p-5 space-y-4">
              {/* Lista consolidada de productos */}
              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 max-h-36 overflow-y-auto space-y-1">
                {checkoutTarget.orders.flatMap((o) => o.items ?? []).map((it, idx) => (
                  <div key={idx} className="flex justify-between text-xs text-slate-300">
                    <span>{it.products?.name ?? 'Producto'} ×{it.quantity}</span>
                    <span className="font-mono text-amber-400">{fmt(it.subtotal)}</span>
                  </div>
                ))}
              </div>

              {/* Descuento */}
              <div className="flex items-center justify-between gap-3">
                <label className="text-xs font-bold text-slate-300">Descuento (COP)</label>
                <input
                  type="number"
                  min="0"
                  max={checkoutTarget.subtotal}
                  value={modalDiscount}
                  onChange={(e) => setModalDiscount(e.target.value)}
                  placeholder="0"
                  className="w-32 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-right text-slate-100 outline-none focus:border-brand-500"
                />
              </div>

              {/* Propina voluntaria / opcional */}
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-1.5">
                  <label className="text-xs font-bold text-slate-300">Propina (opcional)</label>
                  <button
                    type="button"
                    onClick={() => setModalTip(String(Math.round(checkoutTarget.subtotal * 0.05)))}
                    className="text-[10px] px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 font-mono font-bold"
                    title="Propina opcional del 5%"
                  >
                    +5%
                  </button>
                  <button
                    type="button"
                    onClick={() => setModalTip(String(Math.round(checkoutTarget.subtotal * 0.1)))}
                    className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 border border-slate-700 font-mono font-bold"
                    title="Propina opcional del 10%"
                  >
                    +10%
                  </button>
                  {modalTip && (
                    <button
                      type="button"
                      onClick={() => setModalTip('')}
                      className="text-[10px] px-1.5 py-0.5 rounded text-rose-400 hover:bg-rose-950/40 font-mono"
                      title="Quitar propina"
                    >
                      Sin propina
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  min="0"
                  value={modalTip}
                  onChange={(e) => setModalTip(e.target.value)}
                  placeholder="Opcional $0"
                  className="w-32 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-right text-amber-300 font-bold outline-none focus:border-amber-500"
                />
              </div>

              <div className="flex items-baseline justify-between border-y border-slate-800 py-2.5">
                <span className="text-sm font-bold text-slate-300">TOTAL A COBRAR:</span>
                <span className="text-2xl font-black font-mono text-amber-400">
                  {fmt(Math.max(0, checkoutTarget.subtotal - Number(modalDiscount || 0)) + Number(modalTip || 0))}
                </span>
              </div>

              {/* Método de pago */}
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1.5">Método de Pago</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {PAY_METHODS.map((m) => (
                    <button
                      type="button"
                      key={m.key}
                      onClick={() => {
                        setModalMethod(m.key);
                        if (m.key === 'mixto' && !modalMixCash) {
                          const tot = Math.max(0, checkoutTarget.subtotal - Number(modalDiscount || 0)) + Number(modalTip || 0);
                          setModalMixCash(String(Math.round(tot / 2)));
                        }
                      }}
                      className={`py-2 rounded-lg text-xs font-bold transition-all ${
                        m.key === 'mixto' ? 'col-span-2' : ''
                      } ${
                        modalMethod === m.key
                          ? m.key === 'fiado'
                            ? 'bg-rose-600 text-white'
                            : m.key === 'mixto'
                              ? 'bg-cyan-500 text-slate-950'
                              : 'bg-brand-500 text-slate-950'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700 border border-slate-700'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {modalMethod === 'mixto' && (() => {
                const tot = Math.max(0, checkoutTarget.subtotal - Number(modalDiscount || 0)) + Number(modalTip || 0);
                const cashVal = Number(modalMixCash || 0);
                const otherVal = Math.max(0, tot - cashVal);
                return (
                  <div className="space-y-2.5 bg-cyan-950/25 border border-cyan-500/35 rounded-xl p-3">
                    <div className="flex items-center justify-between text-xs font-bold text-cyan-300">
                      <span>Pago Mixto (Parte Efectivo + Parte Digital)</span>
                      <span className="font-mono">{fmt(tot)}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[11px] text-slate-300 font-semibold block mb-1">Efectivo (COP)</label>
                        <input
                          type="number"
                          min="0"
                          max={tot}
                          value={modalMixCash}
                          onChange={(e) => setModalMixCash(e.target.value)}
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-emerald-300 outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-300 font-semibold block mb-1">
                          {PAYMENT_METHOD_LABELS[modalMixSecondMethod] ?? modalMixSecondMethod} (COP)
                        </label>
                        <input
                          type="number"
                          min="0"
                          max={tot}
                          value={otherVal}
                          onChange={(e) => {
                            const ov = Math.max(0, Math.min(tot, Number(e.target.value || 0)));
                            setModalMixCash(String(Math.max(0, tot - ov)));
                          }}
                          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-sky-300 outline-none focus:border-cyan-500"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {MIX_DIGITAL_METHODS.map((dm) => (
                        <button
                          key={dm.key}
                          type="button"
                          onClick={() => setModalMixSecondMethod(dm.key)}
                          className={`py-1.5 rounded-lg text-[11px] font-bold border transition-all ${
                            modalMixSecondMethod === dm.key
                              ? 'bg-sky-500 text-slate-950 border-sky-400'
                              : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
                          }`}
                        >
                          {dm.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-1.5">
                      {[Math.round(tot / 2), 20000, 50000, 100000].map((v, i) => (
                        <button
                          key={i}
                          type="button"
                          disabled={v >= tot}
                          onClick={() => setModalMixCash(String(v))}
                          className="flex-1 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[10px] font-mono text-slate-200 border border-slate-700 disabled:opacity-40"
                        >
                          {i === 0 ? '50%' : `$${v / 1000}k ef.`}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {modalMethod === 'efectivo' && (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-300 block">Efectivo Recibido (COP)</label>
                  <input
                    required
                    type="number"
                    min="0"
                    value={modalCash}
                    onChange={(e) => setModalCash(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-base font-mono font-bold text-slate-100 outline-none focus:border-brand-500"
                  />
                  <div className="flex gap-1.5">
                    {[
                      Math.max(0, checkoutTarget.subtotal - Number(modalDiscount || 0)) + Number(modalTip || 0),
                      20000,
                      50000,
                      100000,
                    ].map((v, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setModalCash(String(v))}
                        className="flex-1 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-slate-200 border border-slate-700"
                      >
                        {i === 0 ? 'Exacto' : `$${v / 1000}k`}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs font-bold text-emerald-400">
                    Devuelta / Cambio:{' '}
                    {fmt(
                      Math.max(
                        0,
                        Number(modalCash || 0) -
                          (Math.max(0, checkoutTarget.subtotal - Number(modalDiscount || 0)) + Number(modalTip || 0))
                      )
                    )}
                  </p>
                </div>
              )}

              {modalMethod === 'fiado' && (
                <div className="space-y-2 bg-rose-950/20 border border-rose-500/30 rounded-xl p-3">
                  <label className="text-xs font-bold text-rose-300 flex items-center gap-1.5">
                    <CreditCard className="w-3.5 h-3.5" /> Cliente de Fiado
                  </label>
                  <select
                    value={modalFiadoId}
                    onChange={(e) => setModalFiadoId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none"
                  >
                    <option value="">-- Crear cliente nuevo --</option>
                    {fiados.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.customer_name} (Deuda actual: {fmt(f.total_debt)})
                      </option>
                    ))}
                  </select>
                  {!modalFiadoId && (
                    <input
                      type="text"
                      value={modalNewFiado}
                      onChange={(e) => setModalNewFiado(e.target.value)}
                      placeholder="Nombre completo del cliente"
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none"
                    />
                  )}
                </div>
              )}

              {modalError && (
                <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg">
                  {modalError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setCheckoutTarget(null)}
                  className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={processing}
                  className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-lg shadow-brand-500/20"
                >
                  {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
                  Confirmar e Imprimir
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* ── Modal: Cerrar Caja rápido desde POS ── */}
      {closeCashModalOpen && activeSession && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                <Lock className="w-4 h-4 text-rose-400" />
                Cerrar Caja — Arqueo
              </h3>
              <button
                onClick={() => setCloseCashModalOpen(false)}
                className="text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleQuickCloseCash} className="p-5 space-y-3.5">
              <div className="grid grid-cols-2 gap-2 bg-slate-950 border border-slate-800 rounded-xl p-3 text-center">
                <div>
                  <p className="text-[10px] text-slate-400 uppercase">Base inicial</p>
                  <p className="text-xs font-mono font-black text-slate-200">
                    {fmt(activeSession.initial_cash)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] text-slate-400 uppercase">Esperado en caja</p>
                  <p className="text-xs font-mono font-black text-amber-400">
                    {fmt(activeSession.expected_cash ?? activeSession.initial_cash)}
                  </p>
                </div>
              </div>

              {/* Desglose por método de pago */}
              {closePaymentBreakdown.length > 0 && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-2">
                    Ventas del Turno por Categoría de Pago
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {closePaymentBreakdown.map((s) => (
                      <div key={s.method} className="bg-slate-900 border border-slate-800 rounded-lg p-2 text-center">
                        <p className="text-[10px] text-slate-400 uppercase font-bold">{s.method} ({s.count})</p>
                        <p className="text-xs font-mono font-black text-amber-400 mt-0.5">{fmt(s.total)}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {pendingOrders.length > 0 && (
                <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-2.5 text-[11px] text-amber-200">
                  Hay <strong>{pendingOrders.length}</strong> comanda(s) pendiente(s) sin cobrar. Al cerrar caja se anularán reintegrando su inventario y se liberarán las mesas para iniciar el nuevo turno desde cero.
                </div>
              )}
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Efectivo contado físicamente (COP)
                </label>
                <input
                  required
                  autoFocus
                  type="number"
                  min="0"
                  step="500"
                  value={closeActualCash}
                  onChange={(e) => setCloseActualCash(e.target.value)}
                  placeholder="Ej: 350000"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm font-mono font-bold text-slate-100 outline-none focus:border-amber-500"
                />
                {closeActualCash && (
                  <p
                    className={`text-xs mt-1 font-bold ${
                      Number(closeActualCash) >= (activeSession.expected_cash ?? 0)
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }`}
                  >
                    Diferencia:{' '}
                    {fmt(Number(closeActualCash) - (activeSession.expected_cash ?? 0))}
                  </p>
                )}
              </div>
              {pendingOrders.length > 0 && (
                <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-2.5 text-[11px] text-amber-200">
                  Hay <strong>{pendingOrders.length}</strong> comanda(s) pendiente(s) sin cobrar. Al cerrar caja se anularán reintegrando su inventario y se liberarán las mesas para iniciar el nuevo turno desde cero.
                </div>
              )}
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Notas del cierre (opcional)
                </label>
                <textarea
                  rows={2}
                  value={closeCashNotes}
                  onChange={(e) => setCloseCashNotes(e.target.value)}
                  placeholder="Observaciones del turno..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              {cashModalError && (
                <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg">
                  {cashModalError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setCloseCashModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={cashActionBusy}
                  className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black flex items-center gap-1.5 disabled:opacity-50"
                >
                  {cashActionBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
                  Confirmar Cierre
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Abrir Caja rápido desde POS ── */}
      {openCashModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                <Coins className="w-4 h-4 text-emerald-400" />
                Abrir Turno de Caja
              </h3>
              <button
                onClick={() => setOpenCashModalOpen(false)}
                className="text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleQuickOpenCash} className="p-5 space-y-4">
              {pendingOrders.length > 0 && (
                <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-2.5 text-[11px] text-amber-200">
                  Hay <strong>{pendingOrders.length}</strong> comanda(s) pendiente(s) sin cobrar. Al cerrar caja se anularán reintegrando su inventario y se liberarán las mesas para iniciar el nuevo turno desde cero.
                </div>
              )}
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Efectivo inicial en caja (COP)
                </label>
                <input
                  required
                  autoFocus
                  type="number"
                  min="0"
                  step="1000"
                  value={openInitialCash}
                  onChange={(e) => setOpenInitialCash(e.target.value)}
                  placeholder="Ej: 100000"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm font-mono font-bold text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              {cashModalError && (
                <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg">
                  {cashModalError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setOpenCashModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={cashActionBusy}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center gap-1.5 disabled:opacity-50"
                >
                  {cashActionBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Abrir Turno
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Imprimir Factura según la Mesa ── */}
      {invoicesModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-2xl rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center shrink-0">
              <div>
                <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                  <Receipt className="w-4 h-4 text-amber-400" />
                  Imprimir Factura según la Mesa
                </h3>
                <p className="text-[11px] text-slate-400">
                  Filtra por mesa para imprimir o reimprimir su factura
                </p>
              </div>
              <button
                onClick={() => setInvoicesModalOpen(false)}
                className="text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2 overflow-x-auto scrollbar-none shrink-0 bg-slate-950/50">
              {['TODAS', ...Array.from(new Set(recentInvoices.map((i) => i.table_or_reference.split('—')[0].trim())))].map(
                (tName) => (
                  <button
                    key={tName}
                    type="button"
                    onClick={() => {
                      setInvoiceTableFilter(tName);
                      setInvoicesModalPage(1);
                    }}
                    className={`px-3 py-1 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                      invoiceTableFilter === tName
                        ? 'bg-amber-500 text-slate-950'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {tName === 'TODAS' ? 'Todas las mesas' : tName}
                  </button>
                )
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {loadingInvoices ? (
                <div className="flex items-center justify-center py-12 text-slate-400 text-xs gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" /> Cargando facturas…
                </div>
              ) : (
                (() => {
                  const list =
                    invoiceTableFilter === 'TODAS'
                      ? recentInvoices
                      : recentInvoices.filter(
                          (inv) =>
                            inv.table_or_reference.split('—')[0].trim() === invoiceTableFilter
                        );
                  if (list.length === 0) {
                    return (
                      <p className="py-10 text-center text-slate-500 text-xs">
                        No hay facturas cobradas para esta mesa.
                      </p>
                    );
                  }
                  const { paged: pagedInvoices } = paginateSlice(list, invoicesModalPage, 10);
                  return (
                    <>
                      {pagedInvoices.map((inv) => (
                    <div
                      key={inv.id}
                      className="flex items-center justify-between gap-3 bg-slate-950 border border-slate-800 rounded-xl px-4 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-black text-xs text-amber-400">
                            #{inv.invoice_number}
                          </span>
                          <span className="font-bold text-xs text-slate-200 truncate">
                            {inv.table_or_reference}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500">
                          {new Date(inv.completed_at ?? inv.created_at).toLocaleString('es-CO')} ·{' '}
                          <span>{formatPaymentSummary(inv)}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                        <span className="font-mono font-black text-sm text-emerald-400">
                          {fmt(inv.total ?? inv.subtotal ?? 0)}
                        </span>
                        {canPrintTickets && (
                          <button
                            type="button"
                            disabled={processing}
                            onClick={() => handlePrintCompletedInvoice(inv)}
                            className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 disabled:opacity-50"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            Imprimir
                          </button>
                        )}
                        {canVoidSale && (
                          <button
                            type="button"
                            disabled={processing}
                            onClick={() => handleVoidCompletedInvoice(inv)}
                            className="px-2.5 py-1.5 rounded-lg bg-rose-950/50 hover:bg-rose-900 text-rose-300 border border-rose-500/40 font-bold text-xs flex items-center gap-1 disabled:opacity-50"
                            title="Anular factura y reintegrar inventario"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            Anular
                          </button>
                        )}
                      </div>
                    </div>
                      ))}
                      <PaginationBar
                        page={invoicesModalPage}
                        pageSize={10}
                        totalItems={list.length}
                        onPageChange={setInvoicesModalPage}
                        compact
                        className="pt-2 border-t border-slate-800"
                      />
                    </>
                  );
                })()
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de producto escaneado con cámara ── */}
      {scannedInfo && (
        <ScannedProductModal
          product={scannedInfo.product}
          initialPrice={scannedInfo.qrPrice ?? scannedInfo.product.sale_price}
          scannedRaw={scannedInfo.raw}
          onClose={() => setScannedInfo(null)}
          onConfirmAdd={(prod, quantity, customPrice) => {
            addToCart(prod as Product, quantity, customPrice);
            setScannedInfo(null);
          }}
        />
      )}

      {/* ── Modal de lector de códigos de barra / QR por cámara ── */}
      {scannerOpen && (
        <QrBarcodeScannerModal
          open={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onSkipToManual={(capturedPhoto) => {
            setScannerOpen(false);
            setQuickRegisterPhoto(capturedPhoto ?? null);
            setQuickRegisterNotice(
              capturedPhoto
                ? 'Foto capturada. Completa los datos del producto para ingresarlo al inventario:'
                : null
            );
            setQuickRegisterBarcode('__manual__');
          }}
          skipLabel="Registrar producto manualmente (sin escáner)"
          onScan={(decoded, capturedPhoto) => {
            setScannerOpen(false);
            handleScannedCode(decoded, capturedPhoto);
          }}
        />
      )}

      {/* ── Modal de alta rápida de producto no encontrado ── */}
      {quickRegisterBarcode && (
        <QuickProductRegisterModal
          open={Boolean(quickRegisterBarcode)}
          initialBarcode={quickRegisterBarcode === '__manual__' ? '' : quickRegisterBarcode}
          initialImageUrl={quickRegisterPhoto}
          initialNotice={quickRegisterNotice}
          onClose={() => {
            setQuickRegisterBarcode(null);
            setQuickRegisterPhoto(null);
            setQuickRegisterNotice(null);
          }}
          profile={profile}
          onSuccess={async (newProduct) => {
            await fetchProducts();
            addToCart({
              id: newProduct.id,
              barcode: newProduct.barcode,
              name: newProduct.name,
              presentation: newProduct.presentation,
              sale_price: newProduct.sale_price,
              stock: newProduct.stock,
              is_combo: newProduct.is_combo,
              category_name: newProduct.category_name,
              image_url: newProduct.image_url,
            }, 1);
            setQuickRegisterBarcode(null);
            setQuickRegisterPhoto(null);
            setQuickRegisterNotice(null);
          }}
        />
      )}
      {canConfigPrinter && (
        <PrinterSettingsModal
          open={printerModalOpen}
          onClose={() => setPrinterModalOpen(false)}
        />
      )}

      {/* ── Modal: Editar Nombre del Cliente en Mesa ── */}
      {editingCustomer && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                <Edit3 className="w-4 h-4 text-sky-400" />
                Cliente de {editingCustomer.baseTable}
              </h3>
              <button onClick={() => setEditingCustomer(null)} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveCustomerEdit} className="p-5 space-y-4">
              {pendingOrders.length > 0 && (
                <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-2.5 text-[11px] text-amber-200">
                  Hay <strong>{pendingOrders.length}</strong> comanda(s) pendiente(s) sin cobrar. Al cerrar caja se anularán reintegrando su inventario y se liberarán las mesas para iniciar el nuevo turno desde cero.
                </div>
              )}
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Nombre del cliente (dejar vacío para quitar)
                </label>
                <input
                  type="text"
                  autoFocus
                  value={editingCustomer.value}
                  onChange={(e) => setEditingCustomer({ ...editingCustomer, value: e.target.value })}
                  placeholder="Ej: Carlos Pérez"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingCustomer(null)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={savingCustomer}
                  className="px-5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-black flex items-center gap-1.5 disabled:opacity-50"
                >
                  {savingCustomer && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Guardar Cliente
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Asignar Mesas a Tomadores de Pedidos (Opcional) ── */}
      {assignTablesOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-xl rounded-2xl shadow-2xl overflow-hidden max-h-[88vh] flex flex-col">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center shrink-0">
              <div>
                <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                  <Users className="w-4 h-4 text-cyan-400" />
                  Asignación Opcional de Mesas a Tomadores
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Un mismo tomador puede tener una o varias mesas. Si las dejan &quot;Sin asignar&quot;, se trabajan libremente / verbal.
                </p>
              </div>
              <button onClick={() => setAssignTablesOpen(false)} className="text-slate-400 hover:text-slate-100 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {tableRecords.length === 0 ? (
                <p className="text-center text-xs text-slate-500 py-8">No hay mesas activas registradas.</p>
              ) : (
                tableRecords.map((t) => (
                  <div
                    key={t.id}
                    className="flex flex-wrap items-center justify-between gap-3 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5"
                  >
                    <div>
                      <p className="text-xs font-bold text-slate-100">{t.name}</p>
                      <p className="text-[10px] text-slate-500">{t.zone}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      {assignBusyId === t.id && <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />}
                      <select
                        value={t.assigned_waiter_id || ''}
                        disabled={assignBusyId === t.id}
                        onChange={(e) => handleAssignWaiterPos(t.id, e.target.value || null)}
                        className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold border outline-none ${
                          t.assigned_waiter_id
                            ? 'bg-cyan-950/30 border-cyan-500/40 text-cyan-200'
                            : 'bg-slate-900 border-slate-700 text-slate-400'
                        }`}
                      >
                        <option value="">Sin asignar (libre)</option>
                        {staffProfiles.map((sp) => (
                          <option key={sp.id} value={sp.id}>
                            {sp.full_name} ({sp.role === 'toma_pedidos' ? 'Tomador' : sp.role})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="px-5 py-3 bg-slate-950 border-t border-slate-800 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setAssignTablesOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </SidebarLayout>
  );
}

/* ── Panel resumen del día ───────────────────────────────────────────────── */
function DailySummaryPanel({
  sessionId,
  refreshTick,
}: {
  sessionId: string | null;
  refreshTick: number;
}) {
  const [data, setData] = useState<{
    total_sales: number;
    total_revenue: number;
    payment_breakdown: { method: string; count: number; total: number }[];
  } | null>(null);

  useEffect(() => {
    (async () => {
      // Si no hay turno de caja abierto, el resumen del turno/día arranca en $0 hasta abrir caja
      if (!sessionId) {
        setData({
          total_sales: 0,
          total_revenue: 0,
          payment_breakdown: [],
        });
        return;
      }

      const primary = await supabase
        .from('sales')
        .select('total, subtotal, payment_method, payment_breakdown, status, completed_at, paid_at, created_at')
        .eq('cash_session_id', sessionId)
        .limit(500);

      let rawSales = primary.data as
        | {
            total: number | null;
            subtotal: number | null;
            payment_method: string | null;
            payment_breakdown?: PaymentSplitItem[] | null;
            status: string;
            completed_at?: string | null;
            paid_at?: string | null;
            created_at: string;
          }[]
        | null;
      if (primary.error) {
        const fb = await supabase
          .from('sales')
          .select('total, subtotal, payment_method, status, completed_at, paid_at, created_at')
          .eq('cash_session_id', sessionId)
          .limit(500);
        rawSales = (fb.data ?? []).map((r) => ({ ...r, payment_breakdown: null }));
      }

      const sales = (rawSales ?? []).filter((s) =>
        ['completada', 'paid', 'completed'].includes(String(s.status))
      );

      const breakdown = new Map<string, { count: number; total: number }>();
      let totalRevenue = 0;

      for (const s of sales) {
        totalRevenue += Number(s.total ?? 0);
        for (const sp of expandSalePayments(s)) {
          if (!breakdown.has(sp.method)) breakdown.set(sp.method, { count: 0, total: 0 });
          const entry = breakdown.get(sp.method)!;
          entry.count++;
          entry.total += sp.amount;
        }
      }

      setData({
        total_sales: sales.length,
        total_revenue: totalRevenue,
        payment_breakdown: Array.from(breakdown.entries())
          .map(([method, v]) => ({ method, ...v }))
          .sort((a, b) => b.total - a.total),
      });
    })();
  }, [sessionId, refreshTick]);

  const PAY_LABELS: Record<string, string> = {
    efectivo: 'Efectivo',
    nequi: 'Nequi',
    daviplata: 'Daviplata',
    bancolombia: 'Bancolombia',
    tarjeta: 'Datáfono',
    fiado: 'Fiado',
    mixto: 'Mixto',
  };

  const PAY_COLORS: Record<string, string> = {
    efectivo: 'bg-emerald-500',
    nequi: 'bg-sky-500',
    daviplata: 'bg-purple-500',
    bancolombia: 'bg-amber-500',
    tarjeta: 'bg-rose-500',
    fiado: 'bg-pink-500',
    mixto: 'bg-cyan-500',
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl p-3.5 space-y-3 shrink-0">
      <h3 className="font-bold text-xs text-slate-200 flex items-center justify-between">
        <span className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${sessionId ? 'bg-brand-400' : 'bg-slate-600'}`} />
          Resumen del Turno / Día
        </span>
        {data && <span className="text-[11px] font-mono text-amber-400">{data.total_sales} ventas · {fmt(data.total_revenue)}</span>}
      </h3>

      {!sessionId ? (
        <p className="text-[11px] text-slate-500">
          Sin turno abierto — abre caja para iniciar el conteo desde $0.
        </p>
      ) : !data ? (
        <div className="h-12 bg-slate-800 rounded-lg animate-pulse" />
      ) : data.payment_breakdown.length > 0 ? (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
          {data.payment_breakdown.map((pb) => {
            const pct = data.total_revenue > 0 ? (pb.total / data.total_revenue) * 100 : 0;
            return (
              <div key={pb.method}>
                <div className="flex justify-between text-[10px] mb-0.5">
                  <span className="text-slate-300 font-semibold">
                    {PAY_LABELS[pb.method] ?? pb.method} ({pb.count})
                  </span>
                  <span className="text-slate-400 font-mono">{fmt(pb.total)}</span>
                </div>
                <div className="h-1 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${PAY_COLORS[pb.method] ?? 'bg-slate-600'}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[11px] text-slate-500">Sin ventas completadas hoy.</p>
      )}

      {!sessionId && (
        <div className="bg-rose-950/30 border border-rose-500/30 rounded-lg px-3 py-2 text-[11px] text-rose-300 font-semibold">
          ⚠️ Sin turno activo. Ve a Control Caja para abrir caja.
        </div>
      )}
    </div>
  );
}
