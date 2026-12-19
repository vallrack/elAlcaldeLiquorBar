'use client';

/**
 * /pedidos — Interfaz 100% móvil-friendly para meseras / toma de pedidos.
 * - Envuelta en SidebarLayout (en móvil el menú vertical izquierdo se abre desde el botón hamburguesa).
 * - Selector visual de mesa con conteo en tiempo real de pedidos pendientes por mesa.
 * - Grid táctil de productos por categoría.
 * - Drawer deslizable de comanda en móvil + panel fijo en escritorio.
 * - Botón "Mesas Activas" para ver el consumo acumulado pendiente de cada mesa.
 */

import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import { autoCloseExpiredCashSessions } from '@/lib/cashAutoClose';
import { QrBarcodeScannerModal } from '@/components/QrBarcodeScannerModal';
import { ScannedProductModal } from '@/components/ScannedProductModal';
import { QuickProductRegisterModal } from '@/components/QuickProductRegisterModal';
import { parseScannedCode, ScannableProduct } from '@/lib/qrPayload';
import { BarChart, MiniLineChart, LinePoint, BarChartItem } from '@/components/Charts';
import {
  saveActiveCart,
  loadActiveCart,
  clearActiveCart,
  enqueueOfflineOrder,
  flushOfflineOrders,
  CartItem,
} from '@/lib/offlineQueue';
import {
  UtensilsCrossed,
  Plus,
  Minus,
  Send,
  CheckCircle,
  Search,
  Trash2,
  Ban,
  Wifi,
  WifiOff,
  ShoppingBag,
  X,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Clock,
  Receipt,
  Camera,
  Edit3,
  HeartHandshake,
  Coins,
  DollarSign,
  Printer,
  BarChart3,
  TrendingUp,
  PieChart,
  Activity,
  Sparkles,
  Lock,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { openWaiterShiftInDedicatedWindow } from '@/lib/printer';
import { PrinterSettingsModal } from '@/components/PrinterSettingsModal';
import { loadPrinterSettings } from '@/lib/printerSettings';
import { extractWaiterContributions, WaiterSaleInput } from '@/lib/waiterSales';
import { hasPermission, loadRolePermissionsMap } from '@/lib/permissions';
import { PaginationBar, paginateSlice } from '@/components/Pagination';

interface WaiterSaleItem {
  id: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  products?: { name: string } | null;
}

interface WaiterSaleRecord {
  id: string;
  invoice_number: number | string;
  table_or_reference: string;
  total: number;
  subtotal: number;
  tip_amount: number;
  status: string;
  created_at: string;
  is_shared_table?: boolean;
  sale_items?: WaiterSaleItem[];
}

interface Product {
  id: string;
  barcode: string | null;
  name: string;
  presentation: string | null;
  sale_price: number;
  stock: number;
  is_combo: boolean;
  image_url?: string | null;
  category_id: string | null;
  categories?: { name: string } | null;
}

interface Category {
  id: string;
  name: string;
}

export interface PendingOrderItem {
  id: string;
  quantity: number;
  unit_price: number;
  subtotal: number;
  products?: { name: string } | null;
}

export interface PendingTableOrder {
  id: string;
  invoice_number: number;
  table_or_reference: string;
  subtotal: number;
  tip_amount?: number;
  total?: number;
  created_at: string;
  sale_items?: PendingOrderItem[];
}

export interface TableOrdersGroup {
  tableName: string;
  cleanTableName: string;
  customerNames: string[];
  orders: PendingTableOrder[];
  totalAmount: number;
  totalOrders: number;
}

export interface MesaItem {
  id: string;
  label: string;
  zone?: string;
  icon: string;
  assignedWaiterId?: string | null;
  assignedWaiterName?: string | null;
}

export default function PedidosPage() {
  const router = useRouter();

  const [profile, setProfile] = useState<{ id: string; full_name: string; role: string } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PendingTableOrder[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [mesas, setMesas] = useState<MesaItem[]>([]);
  const [mesa, setMesa] = useState<MesaItem | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [search, setSearch] = useState('');
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogPageSize, setCatalogPageSize] = useState(15);
  const [isOnline, setIsOnline] = useState(true);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState('');
  const [showCart, setShowCart] = useState(false);
  const [showActiveTables, setShowActiveTables] = useState(false);
  const [expandedTableKey, setExpandedTableKey] = useState<string | null>(null);
  const [onlyMyMesas, setOnlyMyMesas] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<{ baseTable: string; value: string } | null>(null);
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [tipMode, setTipMode] = useState<'0' | '5' | '10' | 'custom'>('0');
  const [tipAmount, setTipAmount] = useState('');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannedInfo, setScannedInfo] = useState<{
    product: ScannableProduct;
    qrPrice?: number;
    raw: string;
  } | null>(null);

  // Turno y ventas del Toma Pedidos
  const [showShiftModal, setShowShiftModal] = useState(false);
  const [canPrintTickets, setCanPrintTickets] = useState(false);
  const [canConfigPrinter, setCanConfigPrinter] = useState(false);
  const [printerModalOpen, setPrinterModalOpen] = useState(false);
  const [printerWidthLabel, setPrinterWidthLabel] = useState('58mm');

  useEffect(() => {
    setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    const sync = () => setPrinterWidthLabel(loadPrinterSettings().paperWidth);
    window.addEventListener('alb-printer-settings-changed', sync);
    return () => window.removeEventListener('alb-printer-settings-changed', sync);
  }, []);
  const [loadingShiftData, setLoadingShiftData] = useState(false);
  const [hasOpenCashSession, setHasOpenCashSession] = useState(true);
  const prevOpenSessionIdRef = useRef<string | null>(null);
  const [shiftTab, setShiftTab] = useState<'stats' | 'calculator' | 'orders'>('stats');
  const [statsProductMetric, setStatsProductMetric] = useState<'revenue' | 'qty'>('revenue');
  const [quickRegisterBarcode, setQuickRegisterBarcode] = useState<string | null>(null);
  const [quickRegisterPhoto, setQuickRegisterPhoto] = useState<string | null>(null);
  const [quickRegisterNotice, setQuickRegisterNotice] = useState<string | null>(null);
  const [waiterSales, setWaiterSales] = useState<WaiterSaleRecord[]>([]);
  const [baseSalary, setBaseSalary] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('alcalde_waiter_base_salary') || '40000';
    }
    return '40000';
  });
  const [commissionPercent, setCommissionPercent] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('alcalde_waiter_commission_rate');
      if (saved && saved !== '10') return saved;
      return '5';
    }
    return '5';
  });

  const subtotal = cart.reduce((s, it) => s + it.price * it.quantity, 0);

  // Sincronizar propina automáticamente si está en modo 5% o 10%
  useEffect(() => {
    if (tipMode === '5') {
      setTipAmount(subtotal > 0 ? String(Math.round(subtotal * 0.05)) : '');
    } else if (tipMode === '10') {
      setTipAmount(subtotal > 0 ? String(Math.round(subtotal * 0.1)) : '');
    } else if (tipMode === '0') {
      setTipAmount('');
    }
  }, [subtotal, tipMode]);

  const total = subtotal + Math.max(0, Number(tipAmount || 0));
  const cartCount = cart.reduce((s, it) => s + it.quantity, 0);

  const fetchMesas = useCallback(async () => {
    try {
      const [primary, { data: profs }] = await Promise.all([
        supabase
          .from('tables')
          .select('id, name, zone, display_order, active, assigned_waiter_id')
          .eq('active', true)
          .order('display_order', { ascending: true }),
        supabase.from('profiles').select('id, full_name'),
      ]);

      let data = primary.data as
        | { id: string; name: string; zone?: string; assigned_waiter_id?: string | null }[]
        | null;
      let error = primary.error;

      if (error) {
        const fb = await supabase
          .from('tables')
          .select('id, name, zone, display_order, active')
          .eq('active', true)
          .order('display_order', { ascending: true });
        data = (fb.data ?? []).map((t) => ({ ...t, assigned_waiter_id: null }));
        error = fb.error;
      }

      const nameMap = new Map<string, string>(
        (profs ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name])
      );

      if (!error && data && data.length > 0) {
        const mapped: MesaItem[] = data.map((t) => {
          let icon = '🪑';
          const lower = (t.name + ' ' + (t.zone ?? '')).toLowerCase();
          if (lower.includes('mostrador') || lower.includes('caja')) icon = '🏪';
          else if (lower.includes('barra')) icon = '🍺';
          else if (lower.includes('vip')) icon = '⭐';
          else if (lower.includes('terraza')) icon = '🌿';
          else if (lower.includes('privad')) icon = '🔒';
          return {
            id: t.id,
            label: t.name,
            zone: t.zone,
            icon,
            assignedWaiterId: t.assigned_waiter_id ?? null,
            assignedWaiterName: t.assigned_waiter_id ? nameMap.get(t.assigned_waiter_id) ?? null : null,
          };
        });
        setMesas(mapped);
        setMesa((prev) => (prev ? mapped.find((m) => m.id === prev.id) || mapped[0] : mapped[0]));
      } else {
        setMesas([]);
        setMesa(null);
      }
    } catch {
      setMesas([]);
      setMesa(null);
    }
  }, []);

  const fetchPending = useCallback(async () => {
    try {
      const { data: openSess } = await supabase
        .from('cash_sessions')
        .select('id, opened_at')
        .in('status', ['abierta', 'open'])
        .order('opened_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!openSess) {
        setPendingOrders([]);
        return;
      }

      const { data, error } = await supabase
        .from('sales')
        .select(`
          id,
          invoice_number,
          table_or_reference,
          subtotal,
          tip_amount,
          total,
          created_at,
          sale_items (
            id,
            quantity,
            unit_price,
            subtotal,
            products (
              name
            )
          )
        `)
        .eq('status', 'pendiente')
        .or(`cash_session_id.eq.${openSess.id},created_at.gte.${openSess.opened_at}`)
        .order('created_at', { ascending: true });

      if (!error && data) {
        setPendingOrders(data as unknown as PendingTableOrder[]);
      } else {
        const { data: simple } = await supabase
          .from('sales')
          .select('id, invoice_number, table_or_reference, subtotal, created_at')
          .eq('status', 'pendiente')
          .or(`cash_session_id.eq.${openSess.id},created_at.gte.${openSess.opened_at}`)
          .order('created_at', { ascending: true });
        if (simple) setPendingOrders(simple as unknown as PendingTableOrder[]);
      }
    } catch {
      // ignore
    }
  }, []);

  const resetWaiterShiftUi = useCallback(async () => {
    setCart([]);
    await clearActiveCart();
    setCustomerName('');
    setTipMode('0');
    setTipAmount('');
    setOnlyMyMesas(false);
    setEditingCustomer(null);
    setShowCart(false);
    setExpandedTableKey(null);
  }, []);

  const fetchWaiterShiftData = useCallback(async () => {
    if (!profile?.id) return;
    setLoadingShiftData(true);
    try {
      const { data: openSess } = await supabase
        .from('cash_sessions')
        .select('id, opened_at')
        .in('status', ['abierta', 'open'])
        .order('opened_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!openSess) {
        const hadOpen = Boolean(prevOpenSessionIdRef.current);
        prevOpenSessionIdRef.current = null;
        setHasOpenCashSession(false);
        setWaiterSales([]);
        if (hadOpen) {
          await resetWaiterShiftUi();
          showToast('Turno de caja cerrado — todo se reinició en $0.');
        }
        return;
      }

      prevOpenSessionIdRef.current = openSess.id;
      setHasOpenCashSession(true);

      const { data, error } = await supabase
        .from('sales')
        .select(`
          id,
          invoice_number,
          table_or_reference,
          total,
          subtotal,
          discount,
          tip_amount,
          status,
          cash_session_id,
          created_at,
          completed_at,
          waiter_id,
          created_by,
          merged_into_sale_id,
          sale_items (
            id,
            quantity,
            unit_price,
            subtotal,
            waiter_id,
            products (
              name
            )
          )
        `)
        .or(`cash_session_id.eq.${openSess.id},created_at.gte.${openSess.opened_at}`)
        .order('created_at', { ascending: false });

      if (!error && data) {
        const validRows = (data as unknown as WaiterSaleInput[]).filter((r) =>
          ['pendiente', 'completada', 'paid', 'completed'].includes(String(r.status))
        );
        const contributions = extractWaiterContributions(validRows)
          .filter((c) => c.waiterId === profile.id);
        const mapped: WaiterSaleRecord[] = contributions.map((c) => ({
          id: `${c.saleId}::${c.waiterId}`,
          invoice_number: c.invoiceNumber,
          table_or_reference: c.tableRef,
          total: c.totalWithTip,
          subtotal: c.itemsSubtotal,
          tip_amount: c.tipShare,
          status: c.status === 'completed' ? 'completada' : 'pendiente',
          created_at: c.createdAt,
          is_shared_table: c.isSharedTable,
          sale_items: c.items.map((it, idx) => ({
            id: it.id ?? `${c.saleId}-item-${idx}`,
            quantity: Number(it.quantity ?? 0),
            unit_price: Number(it.unit_price ?? 0),
            subtotal: Number(it.subtotal ?? 0),
            products: it.products ?? null,
          })),
        }));
        setWaiterSales(mapped);
      } else {
        // Fallback previo a migración 010 (si aún no existen sale_items.waiter_id / merged_into_sale_id)
        const { data: fallbackData } = await supabase
          .from('sales')
          .select(`
            id,
            invoice_number,
            table_or_reference,
            total,
            subtotal,
            tip_amount,
            status,
            created_at,
            waiter_id,
            created_by,
            sale_items (
              id,
              quantity,
              unit_price,
              subtotal,
              products (
                name
              )
            )
          `)
          .or(`waiter_id.eq.${profile.id},created_by.eq.${profile.id}`)
          .gte('created_at', openSess.opened_at)
          .order('created_at', { ascending: false });
        if (fallbackData) {
          setWaiterSales(
            (fallbackData as unknown as WaiterSaleRecord[]).filter((r) =>
              ['pendiente', 'completada', 'paid', 'completed'].includes(String(r.status))
            )
          );
        }
      }
    } catch {
      // ignore
    } finally {
      setLoadingShiftData(false);
    }
  }, [profile?.id, resetWaiterShiftUi]);

  const waiterShiftMetrics = useMemo(() => {
    const completedOrders = waiterSales.filter((s) =>
      ['completada', 'paid', 'completed'].includes(String(s.status))
    );
    const pendingOrdersForWaiter = waiterSales.filter(
      (s) => String(s.status) === 'pendiente'
    );

    const totalCompletedSold = completedOrders.reduce(
      (acc, s) => acc + Number(s.total ?? s.subtotal ?? 0),
      0
    );
    const totalPendingSold = pendingOrdersForWaiter.reduce(
      (acc, s) => acc + Number(s.total ?? s.subtotal ?? 0),
      0
    );
    const totalTipsCollected = completedOrders.reduce(
      (acc, s) => acc + Number(s.tip_amount ?? 0),
      0
    );
    const commissionEarned = Math.round(
      (totalCompletedSold * Number(commissionPercent || 0)) / 100
    );
    const estimatedEarnings =
      Number(baseSalary || 0) + commissionEarned + totalTipsCollected;

    return {
      completedOrders,
      pendingOrdersForWaiter,
      totalCompletedSold,
      totalPendingSold,
      totalTipsCollected,
      commissionEarned,
      estimatedEarnings,
    };
  }, [waiterSales, commissionPercent, baseSalary]);

  const waiterStats = useMemo(() => {
    // 1. Puntos horarios para curva de tendencia (MiniLineChart)
    const hourMap = new Map<string, { label: string; hourNum: number; value: number }>();

    const chronoSales = [...waiterSales].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );

    chronoSales.forEach((s) => {
      const d = new Date(s.created_at);
      const hourNum = d.getHours();
      const hourKey = `${hourNum}:00`;
      const ampm = hourNum >= 12 ? 'PM' : 'AM';
      const displayHour = hourNum % 12 === 0 ? 12 : hourNum % 12;
      const label = `${displayHour} ${ampm}`;

      const prev = hourMap.get(hourKey) || { label, hourNum, value: 0 };
      hourMap.set(hourKey, {
        label,
        hourNum,
        value: prev.value + Number(s.total ?? s.subtotal ?? 0),
      });
    });

    const hourlyPoints: LinePoint[] = Array.from(hourMap.values()).map((h) => ({
      label: h.label,
      value: h.value,
    }));

    let peakHour = '—';
    let maxHourVal = 0;
    hourMap.forEach((h) => {
      if (h.value > maxHourVal) {
        maxHourVal = h.value;
        peakHour = `${h.label} ($${h.value.toLocaleString('es-CO')})`;
      }
    });

    // 2. Top productos vendidos por este mesero (BarChart)
    const productMap = new Map<string, { name: string; qty: number; revenue: number }>();
    let totalItemsCount = 0;

    waiterSales.forEach((s) => {
      s.sale_items?.forEach((it) => {
        const pName = it.products?.name || 'Bebida';
        const q = Number(it.quantity || 0);
        const sub = Number(it.subtotal || q * Number(it.unit_price || 0) || 0);
        totalItemsCount += q;

        const prev = productMap.get(pName) || { name: pName, qty: 0, revenue: 0 };
        productMap.set(pName, {
          name: pName,
          qty: prev.qty + q,
          revenue: prev.revenue + sub,
        });
      });
    });

    const topProductsRevenue: BarChartItem[] = Array.from(productMap.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 8)
      .map((p) => ({
        label: p.name,
        value: p.revenue,
      }));

    const topProductsQty: BarChartItem[] = Array.from(productMap.values())
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 8)
      .map((p) => ({
        label: p.name,
        value: p.qty,
        color: 'linear-gradient(90deg, #0ea5e9, #38bdf8)',
      }));

    // 3. Ventas por Mesa / Ubicación
    const tableMap = new Map<string, { label: string; value: number }>();
    waiterSales.forEach((s) => {
      const tbl = s.table_or_reference || 'Sin mesa';
      const prev = tableMap.get(tbl) || { label: tbl, value: 0 };
      tableMap.set(tbl, {
        label: tbl,
        value: prev.value + Number(s.total ?? s.subtotal ?? 0),
      });
    });

    const tableSales: BarChartItem[] = Array.from(tableMap.values())
      .sort((a, b) => b.value - a.value)
      .slice(0, 6)
      .map((t) => ({
        label: t.label,
        value: t.value,
        color: 'linear-gradient(90deg, #10b981, #34d399)',
      }));

    const totalSalesAmount = waiterShiftMetrics.totalCompletedSold + waiterShiftMetrics.totalPendingSold;
    const totalOrdersCount = waiterSales.length;
    const avgTicket = totalOrdersCount > 0 ? Math.round(totalSalesAmount / totalOrdersCount) : 0;

    return {
      hourlyPoints,
      peakHour,
      topProductsRevenue,
      topProductsQty,
      tableSales,
      totalItemsCount,
      avgTicket,
    };
  }, [waiterSales, waiterShiftMetrics]);

  useEffect(() => {
    if (profile?.id) {
      fetchWaiterShiftData();
    }
  }, [profile?.id, fetchWaiterShiftData]);

  useEffect(() => {
    setIsOnline(navigator.onLine);

    const handleOnline = async () => {
      setIsOnline(true);
      const res = await flushOfflineOrders();
      if (res.synced > 0) {
        showToast(`✓ ${res.synced} comanda(s) sincronizada(s).`);
        await fetchPending();
      }
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }

      const { data: prof } = await supabase
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', user.id)
        .single();
      if (prof) {
        setProfile(prof);
      }
      const { map: permMap } = await loadRolePermissionsMap();
      if (!hasPermission(permMap, prof?.role, 'pedidos')) {
        router.replace('/pos');
        return;
      }
      setCanPrintTickets(hasPermission(permMap, prof?.role, 'imprimir_tickets'));
      setCanConfigPrinter(hasPermission(permMap, prof?.role, 'configurar_impresora'));

      const saved = await loadActiveCart();
      if (saved.length) setCart(saved);

      if (navigator.onLine) {
        await autoCloseExpiredCashSessions();
      }
      await Promise.all([fetchProducts(), fetchCategories(), fetchPending(), fetchMesas()]);
    })();

    const channel = supabase
      .channel('pedidos-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => fetchProducts())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales' }, () => {
        fetchPending();
        fetchWaiterShiftData();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sale_items' }, () => {
        fetchPending();
        fetchWaiterShiftData();
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' }, () => fetchMesas())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_sessions' }, () => {
        fetchWaiterShiftData();
        fetchPending();
        fetchMesas();
      })
      .subscribe();

    const autoClosePoll = setInterval(async () => {
      if (!navigator.onLine) return;
      const res = await autoCloseExpiredCashSessions();
      if (res.closed_count > 0) {
        await Promise.all([fetchWaiterShiftData(), fetchPending(), fetchMesas(), fetchProducts()]);
      }
    }, 60_000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      supabase.removeChannel(channel);
      clearInterval(autoClosePoll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchProducts() {
    const { data } = await supabase
      .from('products')
      .select('id, barcode, name, presentation, sale_price, stock, is_combo, image_url, category_id, categories(name)')
      .eq('active', true)
      .order('name');
    if (data) {
      setProducts(data as unknown as Product[]);
    }
  }

  async function fetchCategories() {
    const { data } = await supabase.from('categories').select('id, name').order('display_order');
    if (data) setCategories(data);
  }

  const updateCart = useCallback(async (next: CartItem[]) => {
    setCart(next);
    await saveActiveCart(next);
  }, []);

  function addProduct(product: Product, customQty = 1, customPrice?: number) {
    if (!product.is_combo && product.stock <= 0) {
      showToast(`Sin stock: ${product.name}`);
      return;
    }
    const unitPrice = customPrice !== undefined ? customPrice : product.sale_price;
    const existing = cart.find((c) => c.product_id === product.id);
    updateCart(
      existing
        ? cart.map((c) =>
          c.product_id === product.id
            ? { ...c, quantity: c.quantity + customQty, price: customPrice !== undefined ? customPrice : c.price }
            : c
        )
        : [...cart, { product_id: product.id, name: product.name, price: unitPrice, quantity: customQty }]
    );
  }

  function changeQty(productId: string, delta: number) {
    updateCart(
      cart
        .map((c) => (c.product_id === productId ? { ...c, quantity: c.quantity + delta } : c))
        .filter((c) => c.quantity > 0)
    );
  }

  function changePrice(productId: string, newPrice: number) {
    updateCart(
      cart.map((c) => (c.product_id === productId ? { ...c, price: Math.max(0, newPrice) } : c))
    );
  }

  const isPrivilegedForTables =
    profile?.role === 'super_admin' ||
    profile?.role === 'admin' ||
    profile?.role === 'cajero';

  const isMesaBlocked = useCallback(
    (m?: MesaItem | null): boolean => {
      if (!m || !m.assignedWaiterId || isPrivilegedForTables) return false;
      if (!profile?.id) return false;
      return m.assignedWaiterId !== profile.id;
    },
    [isPrivilegedForTables, profile?.id]
  );

  // Si la mesa seleccionada queda asignada a otro tomador, cambiar automáticamente a una mesa libre/propia
  useEffect(() => {
    if (mesas.length === 0 || !profile?.id) return;
    if (!mesa || isMesaBlocked(mesa)) {
      const firstAllowed = mesas.find((m) => !isMesaBlocked(m)) || null;
      setMesa(firstAllowed);
    }
  }, [mesas, mesa, profile?.id, isMesaBlocked]);

  async function handleSend() {
    if (cart.length === 0 || sending) return;
    if (mesa && isMesaBlocked(mesa)) {
      showToast(
        `🔒 ${mesa.label} está asignada a ${mesa.assignedWaiterName || 'otro tomador'}. No puedes atenderla.`
      );
      return;
    }
    setSending(true);

    const tableName = mesa?.label || 'General';
    const tableRef = customerName.trim()
      ? `${tableName} — ${customerName.trim()}`
      : tableName;
    const tip = Math.max(0, Number(tipAmount || 0));

    const payload = {
      idempotency_key: crypto.randomUUID(),
      table_or_reference: tableRef,
      items: cart.map((c) => ({ product_id: c.product_id, quantity: c.quantity, unit_price: c.price })),
      tip_amount: tip,
      created_at: new Date().toISOString(),
    };

    try {
      if (!navigator.onLine) {
        await enqueueOfflineOrder(payload);
        showToast('Sin internet — comanda guardada localmente.');
      } else {
        let { data: orderRes, error } = await supabase.rpc('create_order', {
          p_idempotency_key: payload.idempotency_key,
          p_table_or_reference: payload.table_or_reference,
          p_items: payload.items,
          p_tip: tip,
        });

        if (error && (error.message?.includes('p_tip') || error.code === 'PGRST202' || error.message?.includes('schema cache'))) {
          const retry = await supabase.rpc('create_order', {
            p_idempotency_key: payload.idempotency_key,
            p_table_or_reference: payload.table_or_reference,
            p_items: payload.items,
          });
          orderRes = retry.data;
          error = retry.error;
        }

        if (error) throw error;
        showToast(
          orderRes?.merged
            ? `✓ Agregado a comanda #${orderRes.invoice_number} — ${tableRef}`
            : `✓ Comanda enviada a Caja — ${tableRef}`
        );
        await Promise.all([fetchPending(), fetchProducts(), fetchWaiterShiftData()]);
      }

      await clearActiveCart();
      setCart([]);
      setCustomerName('');
      setTipAmount('');
      setTipMode('0');
      setShowCart(false);
    } catch (err: unknown) {
      console.error('[pedidos] Error al enviar comanda:', err);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e = err as any;
      const errorMsg = e?.message || e?.details || (err instanceof Error ? err.message : '');
      await enqueueOfflineOrder(payload);
      await clearActiveCart();
      setCart([]);
      setTipAmount('');
      showToast(errorMsg ? `Aviso: ${errorMsg} — guardada offline` : 'Error de red — comanda respaldada localmente.');
    } finally {
      setSending(false);
    }
  }

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(''), 4000);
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
      showToast(cleanCustomer ? `✓ Cliente actualizado: ${cleanCustomer}` : '✓ Nombre de cliente eliminado.');
      await fetchPending();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'No se pudo actualizar el nombre del cliente.');
    } finally {
      setSavingCustomer(false);
    }
  }

  const isAdmin = profile?.role === 'super_admin' || profile?.role === 'admin';

  async function handleCancelOrder(ord: PendingTableOrder) {
    if (!confirm(`¿Anular la comanda #${ord.invoice_number} de ${ord.table_or_reference}?`)) return;
    try {
      const { error } = await supabase.rpc('cancel_pending_order', {
        p_sale_id: ord.id,
        p_reason: 'Anulada desde Pedidos por ' + (profile?.full_name || 'mesero'),
      });
      if (error) {
        // Fallback directo a UPDATE si la RPC no existe aún
        const { error: updErr } = await supabase
          .from('sales')
          .update({ status: 'anulada' })
          .eq('id', ord.id);
        if (updErr) throw error;
        await supabase.from('audit_logs').insert({
          user_id: profile?.id ?? null,
          action: 'CANCEL_PENDING_ORDER',
          entity: 'sales',
          target_entity: 'sales',
          target_id: ord.id,
          details: {
            invoice: ord.invoice_number,
            table: ord.table_or_reference,
            subtotal: ord.subtotal,
            total: ord.total ?? ord.subtotal,
            role: profile?.role,
            actor_name: profile?.full_name,
          },
          reason: 'Anulada desde Pedidos por ' + (profile?.full_name || 'mesero'),
        });
      }
      showToast(`✓ Comanda #${ord.invoice_number} anulada.`);
      await Promise.all([fetchPending(), fetchProducts()]);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'No se pudo anular la comanda');
    }
  }

  async function handleDeleteOrder(ord: PendingTableOrder) {
    if (!isAdmin) {
      alert('Solo Super Admin y Admin tienen permisos para eliminar pedidos permanentemente.');
      return;
    }
    if (!confirm(`¿ELIMINAR DEFINITIVAMENTE la comanda #${ord.invoice_number} (${ord.table_or_reference})?\n\nEsta acción borrará el registro de la base de datos y no se puede deshacer.`)) return;
    try {
      const { error } = await supabase.rpc('delete_order', {
        p_sale_id: ord.id,
        p_reason: 'Eliminada permanentemente por ' + (profile?.full_name || 'administrador'),
      });
      if (error) {
        // Fallback directo a DELETE si la RPC no existe aún
        await supabase.from('audit_logs').insert({
          user_id: profile?.id ?? null,
          action: 'DELETE_ORDER',
          entity: 'sales',
          target_entity: 'sales',
          target_id: ord.id,
          details: {
            invoice: ord.invoice_number,
            table: ord.table_or_reference,
            subtotal: ord.subtotal,
            total: ord.total ?? ord.subtotal,
            status_before_delete: 'pendiente',
            role: profile?.role,
            actor_name: profile?.full_name,
          },
          reason: 'Eliminada permanentemente por ' + (profile?.full_name || 'administrador'),
        });
        await supabase.from('sale_items').delete().eq('sale_id', ord.id);
        const { error: delErr } = await supabase.from('sales').delete().eq('id', ord.id);
        if (delErr) throw error;
      }
      showToast(`✓ Comanda #${ord.invoice_number} eliminada permanentemente.`);
      await Promise.all([fetchPending(), fetchProducts()]);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'No se pudo eliminar el pedido');
    }
  }

  function getBaseTableName(tableRef: string): string {
    if (!tableRef) return 'General';
    const parts = tableRef.split('—');
    return parts[0].trim();
  }

  function getCustomerFromRef(tableRef: string): string | null {
    if (!tableRef || !tableRef.includes('—')) return null;
    const customer = tableRef.split('—').slice(1).join('—').trim();
    return customer || null;
  }

  const tableGroups = useMemo(() => {
    const map = new Map<string, PendingTableOrder[]>();
    for (const ord of pendingOrders) {
      const key = getBaseTableName(ord.table_or_reference);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(ord);
    }
    const groups: TableOrdersGroup[] = [];
    for (const [key, ords] of map.entries()) {
      const sortedOrds = [...ords].sort((a, b) => {
        const diff = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return diff !== 0 ? diff : Number(a.invoice_number ?? 0) - Number(b.invoice_number ?? 0);
      });
      const totalAmount = sortedOrds.reduce((sum, o) => sum + (o.total ?? o.subtotal), 0);
      const customerNames = Array.from(
        new Set(
          sortedOrds
            .map((o) => getCustomerFromRef(o.table_or_reference))
            .filter((c): c is string => Boolean(c))
        )
      );
      groups.push({
        tableName: key,
        cleanTableName: key,
        customerNames,
        orders: sortedOrds,
        totalAmount,
        totalOrders: sortedOrds.length,
      });
    }
    return groups.sort((a, b) => {
      const aTime = new Date(a.orders[0]?.created_at ?? 0).getTime();
      const bTime = new Date(b.orders[0]?.created_at ?? 0).getTime();
      if (aTime !== bTime) return aTime - bTime;
      return Number(a.orders[0]?.invoice_number ?? 0) - Number(b.orders[0]?.invoice_number ?? 0);
    });
  }, [pendingOrders]);

  const currentMesaOrders = useMemo(() => {
    if (!mesa) return [];
    return pendingOrders.filter(
      (o) =>
        o.table_or_reference === mesa.label ||
        o.table_or_reference.startsWith(`${mesa.label} —`)
    );
  }, [pendingOrders, mesa]);

  const currentMesaCustomers = useMemo(() => {
    return Array.from(
      new Set(
        currentMesaOrders
          .map((o) => getCustomerFromRef(o.table_or_reference))
          .filter((c): c is string => Boolean(c))
      )
    );
  }, [currentMesaOrders]);

  const currentMesaTotal = useMemo(() => {
    return currentMesaOrders.reduce((sum, o) => sum + (o.total ?? o.subtotal), 0);
  }, [currentMesaOrders]);

  // Contar comandas activas por mesa y nombres de clientes
  function countOrdersForMesa(mesaLabel: string): number {
    return pendingOrders.filter(
      (o) =>
        o.table_or_reference === mesaLabel ||
        o.table_or_reference.startsWith(`${mesaLabel} —`)
    ).length;
  }

  function getCustomersForMesa(mesaLabel: string): string[] {
    return Array.from(
      new Set(
        pendingOrders
          .filter(
            (o) =>
              o.table_or_reference === mesaLabel ||
              o.table_or_reference.startsWith(`${mesaLabel} —`)
          )
          .map((o) => getCustomerFromRef(o.table_or_reference))
          .filter((c): c is string => Boolean(c))
      )
    );
  }

  const filtered = products.filter((p) => {
    const matchSearch =
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.barcode && p.barcode.includes(search));
    const matchCat = activeCat ? p.category_id === activeCat : true;
    return matchSearch && matchCat;
  });

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="flex flex-col h-[calc(100dvh-57px)] md:h-dvh overflow-hidden">

        {/* Toast flotante */}
        {toast && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] bg-emerald-700 text-white px-4 py-2.5 rounded-2xl shadow-2xl flex items-center gap-2 max-w-[90vw] sm:max-w-xs text-xs sm:text-sm font-semibold">
            <CheckCircle className="w-4 h-4 sm:w-5 sm:h-5 shrink-0" />
            <span className="truncate">{toast}</span>
          </div>
        )}

        {/* Sub-barra de estado y mesas activas */}
        <div className="shrink-0 bg-slate-900/70 border-b border-slate-800 px-2.5 sm:px-3 py-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0 flex-1">
            <span className={`text-[10px] sm:text-[11px] px-2 sm:px-2.5 py-1 rounded-full border font-semibold flex items-center gap-1 shrink-0 ${isOnline
              ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/40'
              : 'bg-rose-950/60 text-rose-300 border-rose-700/40'
              }`}>
              {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              <span className="hidden xs:inline sm:inline">{isOnline ? 'En línea' : 'Offline'}</span>
            </span>

            <button
              onClick={() => setShowActiveTables(true)}
              className="text-[10px] sm:text-[11px] px-2 sm:px-2.5 py-1 rounded-full border border-amber-500/40 bg-amber-500/10 text-amber-300 font-bold flex items-center gap-1 hover:bg-amber-500/20 shrink-0"
            >
              <Clock className="w-3 h-3 shrink-0" />
              <span>Mesas ({tableGroups.length})</span>
              <span className="hidden sm:inline">· {pendingOrders.length} ped.</span>
            </button>

            <button
              onClick={() => {
                fetchWaiterShiftData();
                setShowShiftModal(true);
              }}
              className="text-[10px] sm:text-[11px] px-2 sm:px-2.5 py-1 rounded-full border border-sky-500/50 bg-sky-500/15 text-sky-200 font-extrabold flex items-center gap-1 hover:bg-sky-500/25 transition-all shadow-sm shrink-0"
              title="Ver mis ventas del turno y calcular pago/comisión"
            >
              <DollarSign className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-sky-400 shrink-0" />
              <span className="hidden sm:inline">Mis Ventas:</span>
              <span className="font-mono text-emerald-300 font-black">
                ${waiterShiftMetrics.totalCompletedSold.toLocaleString('es-CO')}
              </span>
              {waiterShiftMetrics.pendingOrdersForWaiter.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                  +${waiterShiftMetrics.totalPendingSold.toLocaleString('es-CO')} pend.
                </span>
              )}
            </button>
            {canConfigPrinter && (
              <button
                type="button"
                onClick={() => setPrinterModalOpen(true)}
                className="text-[10px] sm:text-[11px] px-2 sm:px-2.5 py-1 rounded-full border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold flex items-center gap-1 shrink-0"
                title="Configurar impresora térmica (58mm / 80mm)"
              >
                <Printer className="w-3 h-3 text-cyan-400 shrink-0" />
                <span className="hidden sm:inline">{printerWidthLabel}</span>
              </button>
            )}
          </div>

          <button
            onClick={() => setShowCart(true)}
            className="relative px-3 py-1.5 rounded-xl bg-brand-500/15 border border-brand-500/30 text-brand-300 text-xs font-bold flex items-center gap-1.5 md:hidden shrink-0"
          >
            <ShoppingBag className="w-4 h-4" />
            <span>{cartCount}</span>
          </button>
        </div>

        {/* Selector de mesa con conteo de pedidos activos y asignación opcional */}
        <div className="shrink-0 bg-slate-900/40 border-b border-slate-800 px-3 py-2">
          {mesas.length > 0 ? (
            <div className="flex items-center gap-2 overflow-x-auto scrollbar-none pb-0.5">
              {profile?.id && mesas.some((m) => m.assignedWaiterId === profile.id) && (
                <button
                  type="button"
                  onClick={() => setOnlyMyMesas((v) => !v)}
                  className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold whitespace-nowrap shrink-0 border transition-all ${
                    onlyMyMesas
                      ? 'bg-cyan-500 text-slate-950 border-cyan-400'
                      : 'bg-slate-900 text-cyan-300 border-cyan-500/40 hover:bg-cyan-950/40'
                  }`}
                  title="Filtrar solo mis mesas asignadas (opcional)"
                >
                  {onlyMyMesas ? '✓ Mis mesas' : 'Mis mesas'}
                </button>
              )}
              {(onlyMyMesas && profile?.id
                ? mesas.filter((m) => m.assignedWaiterId === profile.id)
                : mesas
              ).map((m) => {
                const activeCount = countOrdersForMesa(m.label);
                const mesaCustomers = activeCount > 0 ? getCustomersForMesa(m.label) : [];
                const isMine = Boolean(profile?.id && m.assignedWaiterId === profile.id);
                const blocked = isMesaBlocked(m);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      if (blocked) {
                        showToast(
                          `🔒 ${m.label} está asignada a ${m.assignedWaiterName || 'otro tomador'}.`
                        );
                        return;
                      }
                      setMesa(m);
                    }}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all shrink-0 ${
                      blocked
                        ? 'bg-slate-950/70 border border-slate-800/80 text-slate-500 opacity-60 cursor-not-allowed'
                        : mesa?.id === m.id
                          ? 'bg-amber-500 text-slate-950 shadow-lg shadow-amber-500/30'
                          : activeCount > 0
                            ? 'bg-amber-950/40 border border-amber-500/40 text-amber-200 hover:bg-amber-950/60'
                            : isMine
                              ? 'bg-cyan-950/40 border border-cyan-500/40 text-cyan-200 hover:bg-cyan-950/60'
                              : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                    }`}
                    title={
                      blocked
                        ? `Mesa asignada exclusivamente a ${m.assignedWaiterName || 'otro tomador'}`
                        : m.assignedWaiterName
                          ? `Atendida por: ${m.assignedWaiterName}`
                          : 'Mesa libre (cualquier tomador puede atenderla)'
                    }
                  >
                    <span>{blocked ? '🔒' : m.icon}</span>
                    <span>{m.label}</span>
                    {m.assignedWaiterName && (
                      <span
                        className={`text-[9px] px-1.5 py-0.2 rounded-md font-bold ${
                          blocked
                            ? 'bg-rose-950/60 text-rose-300 border border-rose-500/30'
                            : mesa?.id === m.id
                              ? 'bg-slate-950/20 text-slate-950'
                              : isMine
                                ? 'bg-cyan-500/20 text-cyan-300'
                                : 'bg-slate-800 text-slate-300'
                        }`}
                        title={`Asignada a: ${m.assignedWaiterName}`}
                      >
                        {isMine ? 'Tuya' : m.assignedWaiterName.split(' ')[0]}
                      </span>
                    )}
                    {mesaCustomers.length > 0 && (
                      <span
                        className={`text-[10px] font-semibold max-w-[90px] truncate ${mesa?.id === m.id ? 'text-slate-900' : 'text-sky-300'}`}
                        title={mesaCustomers.join(', ')}
                      >
                        · {mesaCustomers.join(', ')}
                      </span>
                    )}
                    {activeCount > 0 && (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${mesa?.id === m.id
                          ? 'bg-slate-950 text-amber-400'
                          : 'bg-amber-500 text-slate-950'
                          }`}
                      >
                        {activeCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs text-slate-400 py-1">
              <span>No hay mesas configuradas aún en la base de datos.</span>
              <button
                type="button"
                onClick={() => router.push('/mesas')}
                className="text-amber-400 hover:underline font-bold"
              >
                + Administrar Mesas
              </button>
            </div>
          )}
        </div>

        {/* Banner informativo de pedidos de la mesa actualmente seleccionada */}
        {mesa && currentMesaOrders.length > 0 && (
          <div className="shrink-0 bg-amber-500/10 border-b border-amber-500/30 px-3 py-1.5 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse shrink-0" />
              <span className="font-bold text-amber-200 truncate">
                {mesa.label}: {currentMesaOrders.length} {currentMesaOrders.length === 1 ? 'comanda activa' : 'comandas activas'}
              </span>
              {currentMesaCustomers.length > 0 ? (
                <span className="text-[11px] px-2 py-0.5 rounded-md bg-sky-500/20 text-sky-200 border border-sky-500/30 font-bold truncate max-w-[180px]">
                  Cliente: {currentMesaCustomers.join(', ')}
                </span>
              ) : null}
              <button
                type="button"
                onClick={() =>
                  setEditingCustomer({
                    baseTable: mesa.label,
                    value: currentMesaCustomers.join(', '),
                  })
                }
                className="p-1 rounded-md bg-slate-900/70 hover:bg-sky-500/20 text-sky-300 border border-sky-500/30 shrink-0"
                title="Editar nombre del cliente de esta mesa"
              >
                <Edit3 className="w-3 h-3" />
              </button>
              <span className="bg-amber-500/20 text-amber-300 font-mono font-bold px-2 py-0.5 rounded-md text-[11px] border border-amber-500/30 shrink-0">
                Consumo: ${currentMesaTotal.toLocaleString('es-CO')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setExpandedTableKey(mesa.label);
                setShowActiveTables(true);
              }}
              className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] transition-all shrink-0 ml-2 shadow-sm flex items-center gap-1"
            >
              <span>Ver pedidos</span>
              <ChevronRight className="w-3.5 h-3.5 stroke-[2.5]" />
            </button>
          </div>
        )}
        <div className="flex-1 flex overflow-hidden">

          {/* Catálogo */}
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="shrink-0 px-3 py-2 space-y-2 bg-slate-950/40">
              <div className="flex gap-2 items-center">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setCatalogPage(1);
                    }}
                    placeholder="Buscar licor, cerveza, combo…"
                    className="w-full bg-slate-900 border border-slate-700 focus:border-brand-500 rounded-xl pl-9 pr-4 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold flex items-center gap-1.5 shrink-0"
                  title="Escanear código QR o de barras con cámara"
                >
                  <Camera className="w-4 h-4" />
                  <span className="hidden sm:inline">Escanear</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none">
                <button
                  onClick={() => {
                    setActiveCat(null);
                    setCatalogPage(1);
                  }}
                  className={`px-3 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 transition-all ${!activeCat ? 'bg-brand-500 text-slate-950' : 'bg-slate-900 text-slate-400 border border-slate-800'
                    }`}
                >
                  Todos
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => {
                      setActiveCat(cat.id);
                      setCatalogPage(1);
                    }}
                    className={`px-3 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 transition-all ${activeCat === cat.id ? 'bg-brand-500 text-slate-950' : 'bg-slate-900 text-slate-400 border border-slate-800'
                      }`}
                  >
                    {cat.name}
                  </button>
                ))}
              </div>
            </div>

            {(() => {
              const { paged: pagedProds, safePage: safeCatalogPage } = paginateSlice(filtered, catalogPage, catalogPageSize);
              return (
              <div className="flex-1 flex flex-col overflow-hidden">
                <div className="flex-1 overflow-y-auto scrollbar-none p-3 pb-24 md:pb-3 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5 content-start">
                  {pagedProds.map((prod) => {
                const inCart = cart.find((c) => c.product_id === prod.id);
                const outOfStock = !prod.is_combo && prod.stock <= 0;
                return (
                  <button
                    key={prod.id}
                    onClick={() => addProduct(prod)}
                    disabled={outOfStock}
                    className={`text-left p-3 rounded-xl flex flex-col justify-between transition-all active:scale-[0.96] relative border ${outOfStock
                      ? 'bg-slate-900/40 border-slate-800/50 opacity-50 cursor-not-allowed'
                      : inCart
                        ? 'bg-brand-950/40 border-brand-500/50 shadow-md shadow-brand-500/10'
                        : 'bg-slate-900 border-slate-800 hover:border-slate-700 hover:bg-slate-800'
                      }`}
                  >
                    {inCart && (
                      <span className="absolute top-2 right-2 z-10 w-5 h-5 rounded-full bg-brand-500 text-slate-950 text-[10px] font-black flex items-center justify-center shadow">
                        {inCart.quantity}
                      </span>
                    )}

                    <div>
                      {prod.image_url && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={prod.image_url}
                          alt={prod.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-20 object-cover rounded-lg mb-2 bg-slate-950 border border-slate-800/80"
                        />
                      )}
                      <p className="text-[9px] text-slate-500 font-mono leading-tight">{prod.presentation}</p>
                      <p className="font-semibold text-sm text-slate-100 line-clamp-2 leading-tight mt-0.5 pr-5">
                        {prod.name}
                      </p>
                    </div>
                    <div className="mt-2 pt-1.5 border-t border-slate-800/60 flex items-center justify-between">
                      <span className="text-amber-400 font-bold text-sm font-mono">
                        ${prod.sale_price.toLocaleString('es-CO')}
                      </span>
                      <span className="w-6 h-6 rounded-lg bg-brand-500/20 text-brand-300 flex items-center justify-center text-xs font-black shrink-0">
                        {outOfStock ? '×' : '+'}
                      </span>
                    </div>
                  </button>
                );
              })}

              {filtered.length === 0 && (
                <div className="col-span-full flex flex-col items-center justify-center h-40 text-slate-500 text-sm gap-2">
                  <UtensilsCrossed className="w-10 h-10 stroke-[1] text-slate-800" />
                  Sin productos para mostrar.
                </div>
              )}
                </div>
                <PaginationBar
                  compact
                  page={safeCatalogPage}
                  pageSize={catalogPageSize}
                  totalItems={filtered.length}
                  onPageChange={setCatalogPage}
                  onPageSizeChange={setCatalogPageSize}
                  pageSizeOptions={[15, 25, 40]}
                  className="shrink-0 mb-14 md:mb-0"
                />
              </div>
              );
            })()}
          </div>

          {/* Panel Comanda (escritorio) */}
          <div className="hidden md:flex w-80 bg-slate-900 border-l border-slate-800 flex-col shrink-0">
            <ComandaPanel
              cart={cart}
              mesa={mesa}
              mesaBlocked={isMesaBlocked(mesa)}
              customerName={customerName}
              subtotal={subtotal}
              tipAmount={tipAmount}
              tipMode={tipMode}
              total={total}
              sending={sending}
              onChangeQty={changeQty}
              onChangePrice={changePrice}
              onClearCart={() => { updateCart([]); setTipAmount(''); setTipMode('0'); }}
              onChangeCustomer={setCustomerName}
              onChangeTip={setTipAmount}
              onChangeTipMode={setTipMode}
              onSend={handleSend}
            />
          </div>
        </div>

        {/* Drawer Comanda móvil */}
        {showCart && (
          <div className="fixed inset-0 z-50 flex flex-col justify-end md:hidden">
            <div className="absolute inset-0 bg-black/75" onClick={() => setShowCart(false)} />
            <div className="relative bg-slate-900 border-t border-slate-800 rounded-t-2xl flex flex-col max-h-[85vh]">
              <div className="flex items-center justify-between px-5 py-3 border-b border-slate-800 shrink-0">
                <span className="font-bold text-sm text-slate-100">
                  Comanda — {mesa ? mesa.label : 'General'}
                </span>
                <button onClick={() => setShowCart(false)} className="text-slate-400 hover:text-slate-100">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <ComandaPanel
                cart={cart}
                mesa={mesa}
                mesaBlocked={isMesaBlocked(mesa)}
                customerName={customerName}
                subtotal={subtotal}
                tipAmount={tipAmount}
                tipMode={tipMode}
                total={total}
                sending={sending}
                onChangeQty={changeQty}
                onChangePrice={changePrice}
                onClearCart={() => { updateCart([]); setTipAmount(''); setTipMode('0'); }}
                onChangeCustomer={setCustomerName}
                onChangeTip={setTipAmount}
                onChangeTipMode={setTipMode}
                onSend={handleSend}
              />
            </div>
          </div>
        )}

        {/* Modal Mesas Activas / Comandas agrupadas por Mesa */}
        {showActiveTables && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
            <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
              <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex justify-between items-center shrink-0">
                <div className="flex items-center gap-2">
                  <Receipt className="w-5 h-5 text-amber-400" />
                  <div>
                    <h3 className="font-bold text-sm text-slate-100">
                      Mesas Activas ({tableGroups.length})
                    </h3>
                    <p className="text-[10px] text-slate-400">
                      {pendingOrders.length} comanda(s) pendientes de cobro en caja
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setShowActiveTables(false)}
                  className="text-slate-400 hover:text-slate-100 p-1 rounded-lg"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3">
                {tableGroups.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-12 text-slate-500 text-xs gap-2">
                    <CheckCircle className="w-8 h-8 text-emerald-500/50" />
                    <p>No hay comandas pendientes. Todas las mesas están al día.</p>
                  </div>
                ) : (
                  tableGroups.map((group) => {
                    const isExpanded = expandedTableKey === group.cleanTableName || tableGroups.length === 1;
                    const matchingMesaObj = mesas.find(
                      (m) => m.label.toLowerCase() === group.cleanTableName.toLowerCase()
                    );
                    const icon = matchingMesaObj?.icon || '🪑';

                    return (
                      <div
                        key={group.cleanTableName}
                        className="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden transition-all shadow-md"
                      >
                        {/* Cabecera de la mesa */}
                        <div className="p-3.5 flex items-center justify-between gap-2 bg-slate-900/60 border-b border-slate-800/80">
                          <div
                            className="flex items-center gap-2.5 cursor-pointer flex-1 min-w-0"
                            onClick={() => setExpandedTableKey(isExpanded ? null : group.cleanTableName)}
                          >
                            <span className="text-xl shrink-0">{icon}</span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <h4 className="font-extrabold text-sm text-slate-100 truncate">
                                  {group.cleanTableName}
                                </h4>
                                <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-bold text-[10px] border border-amber-500/30 shrink-0">
                                  {group.totalOrders} {group.totalOrders === 1 ? 'comanda' : 'comandas'}
                                </span>
                                {group.customerNames.length > 0 && (
                                  <span className="px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-200 font-bold text-[10px] border border-sky-500/30 truncate max-w-[200px]">
                                    Cliente: {group.customerNames.join(', ')}
                                  </span>
                                )}
                                <span
                                  role="button"
                                  tabIndex={0}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingCustomer({
                                      baseTable: group.cleanTableName,
                                      value: group.customerNames.join(', '),
                                    });
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' || e.key === ' ') {
                                      e.stopPropagation();
                                      setEditingCustomer({
                                        baseTable: group.cleanTableName,
                                        value: group.customerNames.join(', '),
                                      });
                                    }
                                  }}
                                  className="p-1 rounded-md bg-slate-800 hover:bg-sky-500/20 text-sky-300 border border-slate-700 cursor-pointer"
                                  title="Editar nombre del cliente"
                                >
                                  <Edit3 className="w-3 h-3" />
                                </span>
                              </div>
                              <p className="text-[11px] font-mono text-amber-400 font-black">
                                Total mesa: ${group.totalAmount.toLocaleString('es-CO')}
                              </p>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {(() => {
                              const targetMesa = mesas.find(
                                (m) => m.label.toLowerCase() === group.cleanTableName.toLowerCase()
                              );
                              const blocked = Boolean(targetMesa && isMesaBlocked(targetMesa));
                              if (blocked) {
                                return (
                                  <span
                                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-slate-400 font-bold text-[11px] flex items-center gap-1"
                                    title={`Asignada a ${targetMesa?.assignedWaiterName || 'otro tomador'}`}
                                  >
                                    <Lock className="w-3 h-3 text-rose-400" />
                                    <span>De {targetMesa?.assignedWaiterName?.split(' ')[0] || 'otro'}</span>
                                  </span>
                                );
                              }
                              return (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (targetMesa) {
                                      setMesa(targetMesa);
                                    } else {
                                      setCustomerName(group.cleanTableName);
                                    }
                                    setShowActiveTables(false);
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs transition-all shadow flex items-center gap-1"
                                  title="Agregar más pedidos a esta mesa"
                                >
                                  <Plus className="w-3.5 h-3.5 stroke-[3]" />
                                  <span>Pedir</span>
                                </button>
                              );
                            })()}
                            <button
                              type="button"
                              onClick={() => setExpandedTableKey(isExpanded ? null : group.cleanTableName)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-200"
                            >
                              {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>

                        {/* Comandas y productos de la mesa */}
                        {isExpanded && (
                          <div className="p-3 space-y-2.5 bg-slate-950/80">
                            {group.orders.map((ord) => (
                              <div
                                key={ord.id}
                                className="bg-slate-900 border border-slate-800/90 rounded-lg p-2.5 space-y-2 text-xs"
                              >
                                {/* Cabecera de la comanda */}
                                <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                                  <div>
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="font-bold text-slate-200">
                                        Comanda #{ord.invoice_number}
                                      </span>
                                      {getCustomerFromRef(ord.table_or_reference) && (
                                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-200 border border-sky-500/30 font-bold">
                                          Cliente: {getCustomerFromRef(ord.table_or_reference)}
                                        </span>
                                      )}
                                    </div>
                                    <span className="text-[10px] text-slate-500">
                                      {new Date(ord.created_at).toLocaleTimeString('es-CO', {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-1.5">
                                    <span className="font-mono font-black text-amber-300 text-xs">
                                      ${(ord.total ?? ord.subtotal).toLocaleString('es-CO')}
                                    </span>
                                    {/* Botón Anular */}
                                    <button
                                      type="button"
                                      onClick={() => handleCancelOrder(ord)}
                                      className="p-1 rounded-md bg-rose-950/40 hover:bg-rose-900/60 text-rose-400 border border-rose-500/30"
                                      title="Anular comanda"
                                    >
                                      <Ban className="w-3.5 h-3.5" />
                                    </button>
                                    {/* Botón Eliminar (Solo Admin) */}
                                    {isAdmin && (
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteOrder(ord)}
                                        className="p-1 rounded-md bg-red-950/70 hover:bg-red-900 text-red-300 border border-red-500/40"
                                        title="Eliminar pedido permanentemente (Solo Admin)"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Ítems y productos de la comanda */}
                                {ord.sale_items && ord.sale_items.length > 0 ? (
                                  <div className="space-y-1 pt-0.5">
                                    {ord.sale_items.map((item, idx) => (
                                      <div
                                        key={item.id || idx}
                                        className="flex items-center justify-between text-[11px] text-slate-300"
                                      >
                                        <span className="truncate pr-2">
                                          <strong className="text-amber-400 font-bold">{item.quantity}×</strong>{' '}
                                          {item.products?.name || 'Producto'}
                                        </span>
                                        <span className="font-mono text-slate-400 shrink-0">
                                          ${item.subtotal.toLocaleString('es-CO')}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="text-[10px] text-slate-500 italic">
                                    Productos en preparación
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}

        {/* Modal: Mi Turno / Mis Ventas con Gráficos Estadísticos y Sueldo (Toma Pedidos) */}
        {showShiftModal && (
          <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
            <div className="bg-slate-900 border border-slate-700 w-full max-w-2xl rounded-2xl shadow-2xl overflow-hidden max-h-[94vh] flex flex-col">
              {/* Header del Modal */}
              <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex justify-between items-center shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-amber-500/20 border border-amber-500/30 flex items-center justify-center">
                    <BarChart3 className="w-5 h-5 text-amber-400" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-sm text-slate-100 flex items-center gap-1.5">
                      Ventas y Rendimiento del Turno
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                        {profile?.full_name || 'Toma Pedidos'}
                      </span>
                    </h3>
                    <p className="text-[10px] text-slate-400">
                      Estadísticas gráficas en vivo, ventas por hora y liquidación
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {canPrintTickets && (
                    <button
                      type="button"
                      onClick={() => {
                        openWaiterShiftInDedicatedWindow({
                          waiter_name: profile?.full_name || 'Toma Pedidos',
                          date: new Date().toLocaleString('es-CO'),
                          completed_count: waiterShiftMetrics.completedOrders.length,
                          total_completed: waiterShiftMetrics.totalCompletedSold,
                          pending_count: waiterShiftMetrics.pendingOrdersForWaiter.length,
                          total_pending: waiterShiftMetrics.totalPendingSold,
                          total_tips: waiterShiftMetrics.totalTipsCollected,
                          base_salary: Number(baseSalary || 0),
                          commission_percent: Number(commissionPercent || 0),
                          commission_earned: waiterShiftMetrics.commissionEarned,
                          estimated_earnings: waiterShiftMetrics.estimatedEarnings,
                          orders: waiterSales.map((s) => ({
                            invoice_number: s.invoice_number ?? '—',
                            table_or_reference: s.table_or_reference,
                            total: Number(s.total ?? s.subtotal ?? 0),
                            tip_amount: Number(s.tip_amount ?? 0),
                            status: ['completada', 'paid', 'completed'].includes(s.status) ? 'Cobrada' : 'En mesa',
                            time: new Date(s.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }),
                          })),
                        });
                      }}
                      className="p-1.5 px-2.5 rounded-xl border border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 text-xs font-bold flex items-center gap-1.5 transition-all"
                      title="Imprimir comprobante térmico de mi turno"
                    >
                      <Printer className="w-3.5 h-3.5 text-sky-400" />
                      <span className="hidden sm:inline">Ticket Térmico</span>
                    </button>
                  )}
                  <button
                    onClick={() => setShowShiftModal(false)}
                    className="text-slate-400 hover:text-slate-100 p-1 rounded-lg"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Selector de pestañas */}
              <div className="flex border-b border-slate-800 bg-slate-950/70 px-4 pt-2 gap-1.5 shrink-0 overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setShiftTab('stats')}
                  className={`pb-2.5 px-3 text-xs font-bold flex items-center gap-1.5 border-b-2 transition-all shrink-0 ${
                    shiftTab === 'stats'
                      ? 'border-amber-400 text-amber-400 font-extrabold'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  Gráficos y Estadísticas
                </button>
                <button
                  type="button"
                  onClick={() => setShiftTab('calculator')}
                  className={`pb-2.5 px-3 text-xs font-bold flex items-center gap-1.5 border-b-2 transition-all shrink-0 ${
                    shiftTab === 'calculator'
                      ? 'border-sky-400 text-sky-400 font-extrabold'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Coins className="w-3.5 h-3.5" />
                  Calculadora y Sueldo
                </button>
                <button
                  type="button"
                  onClick={() => setShiftTab('orders')}
                  className={`pb-2.5 px-3 text-xs font-bold flex items-center gap-1.5 border-b-2 transition-all shrink-0 ${
                    shiftTab === 'orders'
                      ? 'border-emerald-400 text-emerald-400 font-extrabold'
                      : 'border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Receipt className="w-3.5 h-3.5" />
                  Comandas ({waiterSales.length})
                </button>
              </div>

              {/* Contenido scrolleable */}
              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {loadingShiftData ? (
                  <div className="py-12 flex flex-col items-center justify-center text-slate-400 text-xs gap-2">
                    <div className="w-6 h-6 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                    <span>Cargando tus métricas y ventas del turno...</span>
                  </div>
                ) : (
                  <>
                    {!hasOpenCashSession && (
                      <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-3 text-xs text-amber-200">
                        Sin turno de caja abierto. Al cerrarse la caja (manual o automáticamente), el contador se reinicia en <strong>$0</strong> hasta la próxima apertura de turno.
                      </div>
                    )}
                    {/* ── PESTAÑA 1: GRÁFICOS Y ESTADÍSTICAS ── */}
                    {shiftTab === 'stats' && (
                      <div className="space-y-4">
                        {/* 4 KPIs Cards */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                            <p className="text-[10px] text-slate-400 font-bold uppercase">Total Facturado</p>
                            <p className="text-base font-black font-mono text-emerald-400 mt-0.5">
                              ${(waiterShiftMetrics.totalCompletedSold + waiterShiftMetrics.totalPendingSold).toLocaleString('es-CO')}
                            </p>
                            <p className="text-[10px] text-slate-500">{waiterSales.length} comandas</p>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                            <p className="text-[10px] text-slate-400 font-bold uppercase">Ticket Promedio</p>
                            <p className="text-base font-black font-mono text-amber-400 mt-0.5">
                              ${waiterStats.avgTicket.toLocaleString('es-CO')}
                            </p>
                            <p className="text-[10px] text-slate-500">Por mesa atendida</p>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                            <p className="text-[10px] text-slate-400 font-bold uppercase">Bebidas / Items</p>
                            <p className="text-base font-black font-mono text-sky-400 mt-0.5">
                              {waiterStats.totalItemsCount} u.
                            </p>
                            <p className="text-[10px] text-slate-500">Despachadas en turno</p>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                            <p className="text-[10px] text-slate-400 font-bold uppercase">Hora Pico</p>
                            <p className="text-xs font-black font-mono text-purple-300 mt-1 truncate">
                              {waiterStats.peakHour}
                            </p>
                            <p className="text-[10px] text-slate-500">Mayor volumen</p>
                          </div>
                        </div>

                        {/* Gráfico 1: Curva de ventas por hora */}
                        <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4">
                          <div className="flex items-center justify-between mb-3">
                            <h4 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                              <TrendingUp className="w-4 h-4 text-amber-400" />
                              Ritmo y Curva de Ventas por Hora
                            </h4>
                            <span className="text-[10px] text-slate-400 font-mono">Tendencia del turno</span>
                          </div>
                          <MiniLineChart
                            points={waiterStats.hourlyPoints}
                            height={130}
                            color="#f59e0b"
                            formatValue={(v) => `$${v.toLocaleString('es-CO')}`}
                          />
                        </div>

                        {/* Gráfico 2: Top Productos Vendidos */}
                        <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4">
                          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                            <h4 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                              <ShoppingBag className="w-4 h-4 text-sky-400" />
                              Tus Productos Más Vendidos
                            </h4>
                            <div className="flex bg-slate-900 p-0.5 rounded-lg border border-slate-800">
                              <button
                                type="button"
                                onClick={() => setStatsProductMetric('revenue')}
                                className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                  statsProductMetric === 'revenue'
                                    ? 'bg-amber-500 text-slate-950'
                                    : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                Ingresos ($)
                              </button>
                              <button
                                type="button"
                                onClick={() => setStatsProductMetric('qty')}
                                className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                                  statsProductMetric === 'qty'
                                    ? 'bg-sky-500 text-slate-950'
                                    : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                Unidades
                              </button>
                            </div>
                          </div>
                          <BarChart
                            items={
                              statsProductMetric === 'revenue'
                                ? waiterStats.topProductsRevenue
                                : waiterStats.topProductsQty
                            }
                            formatValue={
                              statsProductMetric === 'revenue'
                                ? (v) => `$${v.toLocaleString('es-CO')}`
                                : (v) => `${v} u.`
                            }
                            maxBars={6}
                          />
                        </div>

                        {/* Gráfico 3: Mesas con mayor facturación */}
                        {waiterStats.tableSales.length > 0 && (
                          <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-4">
                            <h4 className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-3">
                              <UtensilsCrossed className="w-4 h-4 text-emerald-400" />
                              Tus Mesas y Zonas con Mayor Facturación
                            </h4>
                            <BarChart
                              items={waiterStats.tableSales}
                              formatValue={(v) => `$${v.toLocaleString('es-CO')}`}
                              maxBars={5}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* ── PESTAÑA 2: CALCULADORA Y SUELDO ── */}
                    {shiftTab === 'calculator' && (
                      <div className="space-y-4">
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                            <p className="text-[10px] text-slate-400 font-bold uppercase">Vendido y Cobrado</p>
                            <p className="text-base font-black font-mono text-emerald-400 mt-0.5">
                              ${waiterShiftMetrics.totalCompletedSold.toLocaleString('es-CO')}
                            </p>
                            <p className="text-[10px] text-slate-500">{waiterShiftMetrics.completedOrders.length} comandas cobradas</p>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                            <p className="text-[10px] text-slate-400 font-bold uppercase">Por Cobrar en Mesa</p>
                            <p className="text-base font-black font-mono text-amber-400 mt-0.5">
                              ${waiterShiftMetrics.totalPendingSold.toLocaleString('es-CO')}
                            </p>
                            <p className="text-[10px] text-slate-500">{waiterShiftMetrics.pendingOrdersForWaiter.length} abiertas</p>
                          </div>

                          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 col-span-2 sm:col-span-1">
                            <p className="text-[10px] text-slate-400 font-bold uppercase">Propinas Generadas</p>
                            <p className="text-base font-black font-mono text-sky-400 mt-0.5">
                              ${waiterShiftMetrics.totalTipsCollected.toLocaleString('es-CO')}
                            </p>
                            <p className="text-[10px] text-slate-500">De tus mesas atendidas</p>
                          </div>
                        </div>

                        <div className="bg-gradient-to-br from-slate-950 to-sky-950/30 border border-sky-900/50 rounded-2xl p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-black uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
                              <Coins className="w-4 h-4 text-sky-400" />
                              Liquidación de Pago / Sueldo
                            </h4>
                            <span className="text-[10px] text-slate-400 font-semibold">Configuración de turno</span>
                          </div>

                          <div className="grid grid-cols-2 gap-3 text-xs">
                            <div>
                              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                                Pago Base Turno ($)
                              </label>
                              <input
                                type="number"
                                min="0"
                                step="1000"
                                value={baseSalary}
                                onChange={(e) => {
                                  setBaseSalary(e.target.value);
                                  if (typeof window !== 'undefined') localStorage.setItem('alcalde_waiter_base_salary', e.target.value);
                                }}
                                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 font-mono text-slate-100 font-bold outline-none focus:border-sky-500"
                                placeholder="Ej: 40000"
                              />
                            </div>

                            <div>
                              <label className="text-[11px] font-bold text-slate-300 block mb-1">
                                % Comisión / Propina Ventas
                              </label>
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="0.5"
                                value={commissionPercent}
                                onChange={(e) => {
                                  setCommissionPercent(e.target.value);
                                  if (typeof window !== 'undefined') localStorage.setItem('alcalde_waiter_commission_rate', e.target.value);
                                }}
                                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-1.5 font-mono text-slate-100 font-bold outline-none focus:border-sky-500"
                                placeholder="Ej: 5"
                              />
                            </div>
                          </div>

                          <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 space-y-1.5 text-xs">
                            <div className="flex justify-between text-slate-400">
                              <span>Base fija del turno:</span>
                              <span className="font-mono text-slate-200">${Number(baseSalary || 0).toLocaleString('es-CO')}</span>
                            </div>
                            <div className="flex justify-between text-slate-400">
                              <span>Comisión ({commissionPercent}% de ${waiterShiftMetrics.totalCompletedSold.toLocaleString('es-CO')}):</span>
                              <span className="font-mono text-emerald-300">+${waiterShiftMetrics.commissionEarned.toLocaleString('es-CO')}</span>
                            </div>
                            <div className="flex justify-between text-slate-400">
                              <span>Propinas voluntarias:</span>
                              <span className="font-mono text-sky-300">+${waiterShiftMetrics.totalTipsCollected.toLocaleString('es-CO')}</span>
                            </div>
                            <div className="pt-2 border-t border-slate-800 flex justify-between items-baseline font-black">
                              <span className="text-slate-200 text-sm">TOTAL ESTIMADO A COBRAR:</span>
                              <span className="text-xl font-mono text-amber-400">
                                ${waiterShiftMetrics.estimatedEarnings.toLocaleString('es-CO')}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* ── PESTAÑA 3: COMANDAS DEL TURNO ── */}
                    {shiftTab === 'orders' && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h4 className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                            Comandas Atendidas Hoy ({waiterSales.length})
                          </h4>
                          <button
                            type="button"
                            onClick={fetchWaiterShiftData}
                            className="text-[11px] text-sky-400 hover:underline"
                          >
                            Actualizar
                          </button>
                        </div>

                        {waiterSales.length === 0 ? (
                          <p className="text-xs text-slate-500 text-center py-6">
                            No tienes comandas registradas en las últimas 24 horas.
                          </p>
                        ) : (
                          <div className="space-y-1.5 max-h-96 overflow-y-auto">
                            {waiterSales.map((sale) => {
                              const isPaid = ['completada', 'paid', 'completed'].includes(sale.status);
                              return (
                                <div
                                  key={sale.id}
                                  className="bg-slate-950 border border-slate-800/80 rounded-xl p-2.5 flex items-center justify-between text-xs"
                                >
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <span className="font-bold text-slate-200">
                                        #{sale.invoice_number}
                                      </span>
                                      <span className="text-slate-400 truncate">
                                        {sale.table_or_reference}
                                      </span>
                                      <span
                                        className={`text-[9px] px-2 py-0.5 rounded-full font-bold uppercase ${
                                          isPaid
                                            ? 'bg-emerald-950/60 text-emerald-400 border border-emerald-700/40'
                                            : 'bg-amber-950/60 text-amber-400 border border-amber-700/40'
                                        }`}
                                      >
                                        {isPaid ? 'Cobrada' : 'En mesa'}
                                      </span>
                                      {sale.is_shared_table && (
                                        <span className="text-[9px] px-1.5 py-0.5 rounded-full font-semibold bg-cyan-950/60 text-cyan-300 border border-cyan-500/30">
                                          Mesa compartida
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-[10px] text-slate-500 mt-0.5">
                                      {new Date(sale.created_at).toLocaleTimeString('es-CO', {
                                        hour: '2-digit',
                                        minute: '2-digit',
                                      })}
                                      {sale.tip_amount > 0 && ` · Propina: $${sale.tip_amount.toLocaleString('es-CO')}`}
                                    </p>
                                  </div>
                                  <span className="font-mono font-black text-slate-100 text-sm">
                                    ${(sale.total ?? sale.subtotal ?? 0).toLocaleString('es-CO')}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* Footer */}
              <div className="px-5 py-3 bg-slate-950 border-t border-slate-800 flex justify-between items-center shrink-0">
                <button
                  type="button"
                  onClick={() => setShowShiftModal(false)}
                  className="px-3.5 py-1.5 rounded-xl text-xs font-bold text-slate-400 hover:text-slate-200"
                >
                  Cerrar
                </button>
                {canPrintTickets && (
                  <button
                    type="button"
                    onClick={() => {
                      openWaiterShiftInDedicatedWindow({
                        waiter_name: profile?.full_name || 'Toma Pedidos',
                        date: new Date().toLocaleString('es-CO'),
                        completed_count: waiterShiftMetrics.completedOrders.length,
                        total_completed: waiterShiftMetrics.totalCompletedSold,
                        pending_count: waiterShiftMetrics.pendingOrdersForWaiter.length,
                        total_pending: waiterShiftMetrics.totalPendingSold,
                        total_tips: waiterShiftMetrics.totalTipsCollected,
                        base_salary: Number(baseSalary || 0),
                        commission_percent: Number(commissionPercent || 0),
                        commission_earned: waiterShiftMetrics.commissionEarned,
                        estimated_earnings: waiterShiftMetrics.estimatedEarnings,
                        orders: waiterSales.map((s) => ({
                          invoice_number: s.invoice_number ?? '—',
                          table_or_reference: s.table_or_reference,
                          total: Number(s.total ?? s.subtotal ?? 0),
                          tip_amount: Number(s.tip_amount ?? 0),
                          status: ['completada', 'paid', 'completed'].includes(s.status) ? 'Cobrada' : 'En mesa',
                          time: new Date(s.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' }),
                        })),
                      });
                    }}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-sky-500 hover:bg-sky-400 text-slate-950 flex items-center gap-2 shadow-lg shadow-sky-500/20 active:scale-95 transition-all"
                  >
                    <Printer className="w-4 h-4" />
                    <span>Imprimir Ticket de Turno</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* FAB flotante en móvil cuando hay items */}
        {!showCart && cartCount > 0 && (
          <div className="fixed bottom-4 right-4 left-4 md:hidden z-40">
            <button
              onClick={() => setShowCart(true)}
              className="w-full flex items-center justify-between px-5 py-3.5 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 font-black text-sm shadow-2xl shadow-emerald-500/30 active:scale-[0.98] transition-all"
            >
              <span className="flex items-center gap-2">
                <ShoppingBag className="w-5 h-5" />
                {mesa?.label ? `${mesa.label} (${cartCount})` : `Pedido (${cartCount})`}
              </span>
              <span className="flex items-center gap-1 font-mono">
                ${total.toLocaleString('es-CO')}
                <ChevronDown className="w-4 h-4" />
              </span>
            </button>
          </div>
        )}
      </div>
      {/* Escáner cámara QR + Barras */}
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
          const parsed = parseScannedCode(
            decoded,
            products.map((p) => ({
              ...p,
              category_name: p.categories?.name,
            }))
          );
          if (parsed.product) {
            setScannedInfo({
              product: parsed.product,
              qrPrice: parsed.qrPrice,
              raw: decoded,
            });
          } else {
            setQuickRegisterPhoto(capturedPhoto ?? null);
            setQuickRegisterNotice(null);
            setQuickRegisterBarcode(decoded);
          }
        }}
      />

      {/* Modal de alta rápida en inventario desde escáner de comanda */}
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
            addProduct(
              {
                id: newProduct.id,
                barcode: newProduct.barcode,
                name: newProduct.name,
                presentation: newProduct.presentation,
                sale_price: newProduct.sale_price,
                stock: newProduct.stock,
                is_combo: newProduct.is_combo,
                category_id: newProduct.category_id,
                categories: newProduct.category_name ? { name: newProduct.category_name } : null,
              },
              1
            );
            setQuickRegisterBarcode(null);
            setQuickRegisterPhoto(null);
            setQuickRegisterNotice(null);
            showToast(`✓ ${newProduct.name} registrado en inventario y agregado al pedido`);
          }}
        />
      )}

      {/* Info del producto escaneado */}
      <ScannedProductModal
        product={scannedInfo?.product ?? null}
        initialPrice={scannedInfo?.qrPrice}
        scannedRaw={scannedInfo?.raw}
        onClose={() => setScannedInfo(null)}
        onConfirmAdd={(prod, quantity, customPrice) => {
          const fullProd = products.find((p) => p.id === prod.id);
          if (fullProd) addProduct(fullProd, quantity, customPrice);
          setScannedInfo(null);
          showToast(`+ ${quantity}× ${prod.name}`);
        }}
      />
      {canConfigPrinter && (
        <PrinterSettingsModal
          open={printerModalOpen}
          onClose={() => setPrinterModalOpen(false)}
        />
      )}

      {/* Modal: Editar Nombre del Cliente en Mesa */}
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
                  className="px-5 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 text-xs font-black disabled:opacity-50"
                >
                  {savingCustomer ? 'Guardando…' : 'Guardar Cliente'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </SidebarLayout>
  );
}

interface ComandaPanelProps {
  cart: CartItem[];
  mesa: MesaItem | null;
  mesaBlocked?: boolean;
  customerName: string;
  subtotal: number;
  tipAmount: string;
  tipMode: '0' | '5' | '10' | 'custom';
  total: number;
  sending: boolean;
  onChangeQty: (id: string, delta: number) => void;
  onChangePrice: (id: string, newPrice: number) => void;
  onClearCart: () => void;
  onChangeCustomer: (v: string) => void;
  onChangeTip: (v: string) => void;
  onChangeTipMode: (mode: '0' | '5' | '10' | 'custom') => void;
  onSend: () => void;
}

function ComandaPanel({
  cart,
  mesa,
  mesaBlocked = false,
  customerName,
  subtotal,
  tipAmount,
  tipMode,
  total,
  sending,
  onChangeQty,
  onChangePrice,
  onClearCart,
  onChangeCustomer,
  onChangeTip,
  onChangeTipMode,
  onSend,
}: ComandaPanelProps) {
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);

  return (
    <>
      <div className="px-4 py-3 border-b border-slate-800 shrink-0 space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-bold text-sm text-slate-200 flex items-center gap-1.5">
            <span>{mesa?.icon || '🏷️'}</span>
            {mesa?.label || 'General / Barra'}
          </span>
          {cart.length > 0 && (
            <button onClick={onClearCart} className="text-rose-400 hover:text-rose-300 p-1">
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
        <input
          type="text"
          value={customerName}
          onChange={(e) => onChangeCustomer(e.target.value)}
          placeholder="Nombre del cliente (opcional)"
          className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-brand-500"
        />
      </div>

      <div className="flex-1 overflow-y-auto scrollbar-none p-3 space-y-2">
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-32 text-slate-500 text-xs text-center gap-2">
            <ShoppingBag className="w-9 h-9 stroke-[1.2] text-slate-800" />
            Toca o escanea productos del catálogo
          </div>
        ) : (
          cart.map((item) => (
            <div
              key={item.product_id}
              className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2"
            >
              <div className="flex-1 min-w-0">
                <p className="font-bold text-xs text-slate-200 truncate">{item.name}</p>
                {editingPriceId === item.product_id ? (
                  <input
                    type="number"
                    min="0"
                    autoFocus
                    value={item.price}
                    onChange={(e) => onChangePrice(item.product_id, Number(e.target.value))}
                    onBlur={() => setEditingPriceId(null)}
                    onKeyDown={(e) => { if (e.key === 'Enter') setEditingPriceId(null); }}
                    className="w-24 mt-0.5 bg-slate-900 border border-amber-500 rounded px-1.5 py-0.5 text-[11px] font-mono text-amber-300 outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingPriceId(item.product_id)}
                    className="text-[11px] text-slate-400 hover:text-amber-300 font-mono flex items-center gap-1"
                    title="Tocar para cambiar precio manualmente"
                  >
                    ${item.price.toLocaleString('es-CO')}
                    <Edit3 className="w-2.5 h-2.5 opacity-60" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-0.5 shrink-0">
                <button
                  onClick={() => onChangeQty(item.product_id, -1)}
                  className="w-7 h-7 flex items-center justify-center rounded text-slate-400 hover:text-slate-100 active:bg-slate-700"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="w-6 text-center text-sm font-bold font-mono text-slate-100">{item.quantity}</span>
                <button
                  onClick={() => onChangeQty(item.product_id, 1)}
                  className="w-7 h-7 flex items-center justify-center rounded text-slate-400 hover:text-slate-100 active:bg-slate-700"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
              <span className="font-bold text-xs font-mono text-amber-400 w-16 text-right shrink-0">
                ${(item.price * item.quantity).toLocaleString('es-CO')}
              </span>
            </div>
          ))
        )}
      </div>

      <div className="px-4 py-3 border-t border-slate-800 space-y-2.5 shrink-0">
        {/* Propina voluntaria (5% de la venta) */}
        {cart.length > 0 && (
          <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span className="flex items-center gap-1 font-semibold">
                <HeartHandshake className="w-3.5 h-3.5 text-emerald-400" />
                Propina (opcional)
              </span>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onChangeTipMode('0');
                    onChangeTip('');
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                    tipMode === '0' || (!tipAmount && tipMode !== '5' && tipMode !== '10')
                      ? 'bg-slate-700 text-white'
                      : 'bg-slate-900 text-slate-400'
                  }`}
                  title="Sin propina"
                >
                  0
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChangeTipMode('5');
                    onChangeTip(String(Math.round(subtotal * 0.05)));
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-black transition-all ${
                    tipMode === '5' || (Number(tipAmount) === Math.round(subtotal * 0.05) && subtotal > 0 && tipMode !== '0')
                      ? 'bg-emerald-500 text-slate-950 shadow-sm shadow-emerald-500/30 font-black'
                      : 'bg-emerald-950/60 border border-emerald-700/50 text-emerald-300 hover:bg-emerald-900/60'
                  }`}
                  title="5% voluntario sobre esta venta"
                >
                  5%
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChangeTipMode('10');
                    onChangeTip(String(Math.round(subtotal * 0.1)));
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                    tipMode === '10' || (Number(tipAmount) === Math.round(subtotal * 0.1) && subtotal > 0 && tipMode !== '0')
                      ? 'bg-slate-200 text-slate-900'
                      : 'bg-slate-900 text-slate-400 hover:text-slate-200'
                  }`}
                  title="10% voluntario sobre esta venta"
                >
                  10%
                </button>
              </div>
            </div>
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-emerald-500 font-mono text-xs font-bold">$</span>
              <input
                type="number"
                min="0"
                step="50"
                value={tipAmount}
                onChange={(e) => {
                  onChangeTipMode('custom');
                  onChangeTip(e.target.value);
                }}
                placeholder="0"
                className="w-full bg-slate-900 border border-slate-700 rounded-lg pl-6 pr-2.5 py-1 text-xs font-mono text-emerald-300 font-bold outline-none focus:border-emerald-500"
              />
            </div>
          </div>
        )}

        <div className="flex justify-between items-baseline">
          <span className="text-xs font-bold text-slate-400">TOTAL ESTIMADO:</span>
          <span className="text-2xl font-black font-mono text-amber-400">${total.toLocaleString('es-CO')}</span>
        </div>
        {mesaBlocked && mesa && (
          <div className="bg-rose-950/50 border border-rose-500/40 rounded-lg px-3 py-2 text-[11px] text-rose-200 font-semibold flex items-center gap-1.5">
            <Lock className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>
              {mesa.label} asignada a {mesa.assignedWaiterName || 'otro tomador'}. Elige una mesa libre o tuya.
            </span>
          </div>
        )}
        <button
          disabled={cart.length === 0 || sending || mesaBlocked}
          onClick={onSend}
          className="w-full py-4 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 disabled:opacity-40 shadow-lg shadow-emerald-500/20 transition-all active:scale-[0.98]"
        >
          <Send className="w-4 h-4" />
          {mesaBlocked
            ? 'MESA ASIGNADA A OTRO TOMADOR'
            : sending
              ? 'Enviando…'
              : 'ENVIAR COMANDA A CAJA'}
        </button>
      </div>
    </>
  );
}
