'use client';

import React, { useEffect, useState, useRef } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabaseClient';
import {
  CartItem,
  saveActiveCart,
  loadActiveCart,
  clearActiveCart,
  enqueueOfflineOrder,
  flushOfflineOrders,
} from '@/lib/offlineQueue';
import { printThermalReceipt, ReceiptData } from '@/lib/printer';
import { ThermalReceipt } from '@/components/ThermalReceipt';
import {
  Wine,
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
  LogOut,
} from 'lucide-react';
import { useRouter } from 'next/navigation';

interface Product {
  id: string;
  barcode: string | null;
  name: string;
  presentation: string | null;
  sale_price: number;
  stock: number;
  is_combo: boolean;
  category_name?: string;
}

interface PendingOrder {
  id: string;
  invoice_number: number;
  table_or_reference: string;
  subtotal: number;
  created_at: string;
}

type PaymentMethod = 'efectivo' | 'tarjeta' | 'nequi' | 'daviplata' | 'bancolombia';

export default function POSPage() {
  const router = useRouter();
  const barcodeInputRef = useRef<HTMLInputElement>(null);

  const [profile, setProfile] = useState<{ id: string; full_name: string; role: string } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [pendingOrders, setPendingOrders] = useState<PendingOrder[]>([]);
  const [search, setSearch] = useState('');
  const [reference, setReference] = useState('Mostrador');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('efectivo');
  const [cashReceived, setCashReceived] = useState('');
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<ReceiptData | null>(null);
  const [printMethod, setPrintMethod] = useState<string>('');

  const subtotal = cart.reduce((acc, it) => acc + it.price * it.quantity, 0);
  const changePreview =
    paymentMethod === 'efectivo' && Number(cashReceived) >= subtotal
      ? Number(cashReceived) - subtotal
      : 0;

  /* ── Bootstrap ──────────────────────────────────────────────────────────── */
  useEffect(() => {
    setIsOnline(navigator.onLine);

    const handleOnline = async () => {
      setIsOnline(true);
      const res = await flushOfflineOrders();
      if (res.synced > 0) {
        alert(`Se sincronizaron ${res.synced} pedido(s) guardados sin conexión.`);
        fetchPending();
      }
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    (async () => {
      // Cargar carrito persistido
      const saved = await loadActiveCart();
      if (saved.length > 0) setCart(saved);

      // Sesión Supabase
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }

      const { data: prof } = await supabase
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', user.id)
        .single();
      if (prof) setProfile(prof);

      const { data: session } = await supabase
        .from('cash_sessions')
        .select('id')
        .eq('status', 'abierta')
        .order('opened_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (session) setActiveSessionId(session.id);

      await fetchProducts();
      await fetchPending();
    })();

    // Realtime Supabase CDC (RF-19)
    const channel = supabase
      .channel('pos-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, fetchProducts)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales' }, fetchPending)
      .subscribe();

    // Respaldo de polling cada 25 s por si el socket WebSocket entra en suspensión
    const poll = setInterval(() => { if (navigator.onLine) fetchPending(); }, 25_000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      supabase.removeChannel(channel);
      clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Funciones de datos ─────────────────────────────────────────────────── */
  async function fetchProducts() {
    const { data } = await supabase
      .from('products')
      .select('id, barcode, name, presentation, sale_price, stock, is_combo, categories(name)')
      .eq('active', true)
      .order('name');
    if (data) {
      setProducts(
        data.map((p: any) => ({
          ...p,
          category_name: p.categories?.name ?? 'General',
        }))
      );
    }
  }

  async function fetchPending() {
    const { data } = await supabase
      .from('sales')
      .select('id, invoice_number, table_or_reference, subtotal, created_at')
      .eq('status', 'pendiente')
      .order('created_at', { ascending: true });
    if (data) setPendingOrders(data);
  }

  /* ── Carrito ─────────────────────────────────────────────────────────────── */
  async function updateCart(next: CartItem[]) {
    setCart(next);
    await saveActiveCart(next);
  }

  function addToCart(product: Product) {
    if (!product.is_combo && product.stock <= 0) {
      alert(`Sin existencias: ${product.name}`);
      return;
    }
    const existing = cart.find(c => c.product_id === product.id);
    updateCart(
      existing
        ? cart.map(c =>
            c.product_id === product.id ? { ...c, quantity: c.quantity + 1 } : c
          )
        : [
            ...cart,
            {
              product_id: product.id,
              name: product.name,
              price: product.sale_price,
              quantity: 1,
            },
          ]
    );
  }

  function changeQty(productId: string, delta: number) {
    updateCart(
      cart
        .map(c =>
          c.product_id === productId ? { ...c, quantity: c.quantity + delta } : c
        )
        .filter(c => c.quantity > 0)
    );
  }

  /* ── Lector de código de barras ─────────────────────────────────────────── */
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && search.trim()) {
      const hit = products.find(p => p.barcode === search.trim());
      if (hit) { addToCart(hit); setSearch(''); }
      else alert(`Código de barras "${search}" no encontrado.`);
    }
  }

  /* ── Enviar a Cola (Mesero o Pestaña guardada) ──────────────────────────── */
  async function handleSendToQueue() {
    if (cart.length === 0 || processing) return;
    setProcessing(true);

    const payload = {
      idempotency_key: crypto.randomUUID(),
      table_or_reference: reference,
      items: cart.map(c => ({ product_id: c.product_id, quantity: c.quantity })),
      created_at: new Date().toISOString(),
    };

    try {
      if (!navigator.onLine) {
        await enqueueOfflineOrder(payload);
        await clearActiveCart();
        setCart([]);
        alert('Sin internet — Pedido guardado localmente. Se enviará al recuperar la red.');
        return;
      }

      const { error } = await supabase.rpc('create_order', {
        p_idempotency_key: payload.idempotency_key,
        p_table_or_reference: payload.table_or_reference,
        p_items: payload.items,
      });
      if (error) throw error;

      await clearActiveCart();
      setCart([]);
      setReference('Mostrador');
    } catch (err: unknown) {
      await enqueueOfflineOrder(payload);
      await clearActiveCart();
      setCart([]);
      alert(`Error de red — pedido respaldado en cola local: ${(err as Error).message}`);
    } finally {
      setProcessing(false);
    }
  }

  /* ── Cobro Directo en Caja (crea pedido + cobra atómicamente + imprime) ─── */
  async function handleDirectCheckout() {
    if (cart.length === 0 || processing) return;
    if (!activeSessionId) {
      alert('Debes abrir un turno de caja antes de cobrar. Ve a /caja');
      return;
    }
    if (paymentMethod === 'efectivo' && Number(cashReceived) < subtotal) {
      alert('El efectivo recibido es menor al total de la venta.');
      return;
    }

    setProcessing(true);
    try {
      // 1 — Crear pedido (RPC atómica con validación de stock)
      const { data: orderData, error: orderErr } = await supabase.rpc('create_order', {
        p_idempotency_key: crypto.randomUUID(),
        p_table_or_reference: reference,
        p_items: cart.map(c => ({ product_id: c.product_id, quantity: c.quantity })),
      });
      if (orderErr) throw orderErr;

      // 2 — Completar venta (descuenta stock, registra pago, genera número de factura)
      const { data: saleData, error: saleErr } = await supabase.rpc('complete_sale', {
        p_sale_id: orderData.sale_id,
        p_cash_session_id: activeSessionId,
        p_payment_method: paymentMethod,
        p_cash_received: paymentMethod === 'efectivo' ? Number(cashReceived) : null,
        p_discount: 0,
      });
      if (saleErr) throw saleErr;

      // 3 — Preparar datos de tirilla
      const receipt: ReceiptData = {
        invoice_number: saleData.invoice_number,
        date: new Date().toLocaleString('es-CO'),
        cashier: profile?.full_name ?? 'Caja',
        reference,
        payment_method: paymentMethod,
        items: cart.map(c => ({
          name: c.name,
          quantity: c.quantity,
          subtotal: c.price * c.quantity,
        })),
        subtotal,
        discount: 0,
        total: saleData.total,
        cash_received: paymentMethod === 'efectivo' ? Number(cashReceived) : null,
        change_given: saleData.change_given,
        open_drawer: paymentMethod === 'efectivo',
      };

      setLastReceipt(receipt);
      await clearActiveCart();
      setCart([]);
      setCashReceived('');
      setReference('Mostrador');

      // 4 — Imprimir (ESC/POS o respaldo navegador)
      setTimeout(async () => {
        const result = await printThermalReceipt(receipt);
        setPrintMethod(
          result.method === 'escpos_local' ? '🖨️ Impresora Térmica' : '🌐 Respaldo Navegador'
        );
      }, 150);
    } catch (err: unknown) {
      alert(`Error al cobrar: ${(err as Error).message}`);
    } finally {
      setProcessing(false);
      barcodeInputRef.current?.focus();
    }
  }

  /* ── Cobrar comanda pendiente enviada por mesero ────────────────────────── */
  async function handleCheckoutPendingOrder(order: PendingOrder) {
    if (!activeSessionId) {
      alert('Abre una caja primero para cobrar comandas.');
      return;
    }

    const efectivo =
      paymentMethod === 'efectivo'
        ? Number(
            prompt(
              `Total: $${order.subtotal.toLocaleString('es-CO')}\nIngrese efectivo recibido:`,
              String(order.subtotal)
            )
          )
        : null;

    if (paymentMethod === 'efectivo' && (!efectivo || efectivo < order.subtotal)) return;

    setProcessing(true);
    try {
      const { data: itemsData } = await supabase
        .from('sale_items')
        .select('quantity, subtotal, products(name)')
        .eq('sale_id', order.id);

      const { data: saleData, error } = await supabase.rpc('complete_sale', {
        p_sale_id: order.id,
        p_cash_session_id: activeSessionId,
        p_payment_method: paymentMethod,
        p_cash_received: efectivo,
        p_discount: 0,
      });
      if (error) throw error;

      const receipt: ReceiptData = {
        invoice_number: saleData.invoice_number,
        date: new Date().toLocaleString('es-CO'),
        cashier: profile?.full_name ?? 'Caja',
        reference: order.table_or_reference,
        payment_method: paymentMethod,
        items: (itemsData ?? []).map((i: any) => ({
          name: i.products?.name ?? 'Producto',
          quantity: i.quantity,
          subtotal: i.subtotal,
        })),
        subtotal: order.subtotal,
        discount: 0,
        total: saleData.total,
        cash_received: efectivo,
        change_given: saleData.change_given,
        open_drawer: paymentMethod === 'efectivo',
      };

      setLastReceipt(receipt);
      setTimeout(() => printThermalReceipt(receipt), 150);
    } catch (err: unknown) {
      alert(`Error cobrando comanda: ${(err as Error).message}`);
    } finally {
      setProcessing(false);
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut();
    router.replace('/login');
  }

  /* ── Render ─────────────────────────────────────────────────────────────── */
  const filteredProducts = products.filter(
    p =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.barcode && p.barcode.includes(search))
  );

  const paymentMethods: { key: PaymentMethod; label: string }[] = [
    { key: 'efectivo',    label: 'Efectivo' },
    { key: 'nequi',       label: 'Nequi' },
    { key: 'daviplata',   label: 'Daviplata' },
    { key: 'bancolombia', label: 'Bancolombia' },
    { key: 'tarjeta',     label: 'Datáfono' },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 print:bg-white">

      {/* ── Tirilla oculta para window.print() ── */}
      <ThermalReceipt data={lastReceipt} />

      <div className="print:hidden max-w-[1600px] mx-auto flex flex-col h-screen p-3 gap-3">

        {/* ── Cabecera ── */}
        <header className="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center shadow-lg shadow-brand-500/20">
              <Wine className="w-5 h-5 text-slate-950 stroke-[2.5]" />
            </div>
            <div>
              <span className="font-extrabold text-base tracking-tight text-amber-400">
                AlcaldeLiquorBar
              </span>
              <span className="ml-2 text-[10px] font-bold uppercase tracking-widest bg-slate-800 border border-slate-700 text-amber-300 px-1.5 py-0.5 rounded">
                POS
              </span>
              <p className="text-[11px] text-slate-400 leading-tight">
                {profile?.full_name} &nbsp;·&nbsp; {profile?.role}
                {activeSessionId
                  ? ' · 🟢 Caja abierta'
                  : ' · 🔴 Sin turno — ve a /caja'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Navegación rápida */}
            <nav className="hidden md:flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 mr-2">
              <Link href="/pedidos" className="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-100 hover:bg-slate-800">
                Pedidos
              </Link>
              <Link href="/caja" className="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-100 hover:bg-slate-800">
                Caja
              </Link>
              {profile && ['super_admin', 'admin'].includes(profile.role) && (
                <>
                  <Link href="/inventario" className="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-100 hover:bg-slate-800">
                    Inventario
                  </Link>
                  <Link href="/reportes" className="px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-100 hover:bg-slate-800">
                    Reportes
                  </Link>
                </>
              )}
            </nav>

            {/* Estado de conexión */}
            <span className={`flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full border ${
              isOnline
                ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/40'
                : 'bg-rose-950/60 text-rose-300 border-rose-700/40'
            }`}>
              {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              {isOnline ? 'En línea' : 'Sin internet — Modo local'}
            </span>

            {/* Reimprimir última factura */}
            {lastReceipt && (
              <button
                onClick={() => printThermalReceipt(lastReceipt)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs font-semibold"
                title={`Último método: ${printMethod}`}
              >
                <Printer className="w-3.5 h-3.5 text-brand-400" />
                Reimprimir #{lastReceipt.invoice_number}
              </button>
            )}

            <button
              onClick={handleLogout}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-slate-100"
              title="Cerrar sesión"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* ── Cuerpo principal ── */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 overflow-hidden">

          {/* Columna Izquierda: Catálogo + Búsqueda ─────────────────────── */}
          <div className="lg:col-span-7 flex flex-col gap-3 overflow-hidden">

            {/* Búsqueda / Escáner (RF-10) */}
            <div className="relative">
              <Barcode className="w-5 h-5 absolute left-3.5 top-1/2 -translate-y-1/2 text-brand-400" />
              <input
                ref={barcodeInputRef}
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder="Escanear código de barras o buscar producto… (Enter para agregar)"
                className="w-full bg-slate-900 border border-slate-700 focus:border-brand-500 rounded-xl pl-11 pr-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none font-mono transition-all"
                autoFocus
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-100"
                >
                  <Search className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Grid de Productos */}
            <div className="flex-1 overflow-y-auto scrollbar-none grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 pr-0.5">
              {filteredProducts.map(prod => (
                <button
                  key={prod.id}
                  onClick={() => addToCart(prod)}
                  className="text-left p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-brand-500/50 flex flex-col justify-between transition-all active:scale-[0.97]"
                >
                  <div>
                    <p className="text-[10px] text-slate-500 font-mono leading-tight mb-0.5">
                      {prod.presentation ?? ''}
                    </p>
                    <p className="font-semibold text-sm text-slate-100 line-clamp-2 leading-tight">
                      {prod.name}
                    </p>
                  </div>
                  <div className="mt-2 pt-1.5 border-t border-slate-800 flex items-center justify-between">
                    <span className="text-amber-400 font-bold text-sm font-mono">
                      ${prod.sale_price.toLocaleString('es-CO')}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {prod.is_combo ? '✦ Combo' : `Stock: ${prod.stock}`}
                    </span>
                  </div>
                </button>
              ))}

              {filteredProducts.length === 0 && (
                <div className="col-span-full flex items-center justify-center h-48 text-slate-500 text-sm">
                  No se encontraron productos.
                </div>
              )}
            </div>
          </div>

          {/* Columna Derecha: Carrito + Comandas ───────────────────────── */}
          <div className="lg:col-span-5 flex flex-col gap-3 overflow-hidden">

            {/* Carrito (RF-10, RF-11, RF-12) */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl flex flex-col overflow-hidden">

              {/* Header carrito */}
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                  <ShoppingCart className="w-4 h-4 text-brand-400" />
                  <span className="font-bold text-sm text-slate-100">
                    Pedido Actual ({cart.length} productos)
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={reference}
                    onChange={e => setReference(e.target.value)}
                    placeholder="Mesa / Barra / Cliente"
                    className="px-2.5 py-1 text-xs rounded-lg bg-slate-950 border border-slate-700 text-slate-200 w-36 outline-none focus:border-brand-500"
                  />
                  {cart.length > 0 && (
                    <button
                      onClick={() => updateCart([])}
                      className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-950/40 hover:text-rose-300 border border-transparent hover:border-rose-800/40"
                      title="Vaciar carrito"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Ítems del carrito */}
              <div className="flex-1 overflow-y-auto scrollbar-none max-h-52 p-3 space-y-2">
                {cart.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-24 text-slate-500 text-xs">
                    <ShoppingCart className="w-8 h-8 mb-1.5 stroke-[1.2] text-slate-800" />
                    Carrito vacío — escanea o toca un producto
                  </div>
                ) : (
                  cart.map(item => (
                    <div
                      key={item.product_id}
                      className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-lg px-3 py-2"
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold text-slate-200 truncate">{item.name}</p>
                        <p className="text-[11px] text-slate-400 font-mono">
                          ${item.price.toLocaleString('es-CO')} c/u
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-lg p-0.5">
                        <button
                          onClick={() => changeQty(item.product_id, -1)}
                          className="w-6 h-6 flex items-center justify-center rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="w-6 text-center text-xs font-bold font-mono text-slate-100">
                          {item.quantity}
                        </span>
                        <button
                          onClick={() => changeQty(item.product_id, 1)}
                          className="w-6 h-6 flex items-center justify-center rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </div>
                      <span className="text-xs font-bold font-mono text-amber-400 w-20 text-right">
                        ${(item.price * item.quantity).toLocaleString('es-CO')}
                      </span>
                    </div>
                  ))
                )}
              </div>

              {/* Footer — Total + Pago + Botones */}
              <div className="px-4 py-3 border-t border-slate-800 space-y-3 shrink-0">

                {/* Total */}
                <div className="flex justify-between items-baseline">
                  <span className="text-sm font-bold text-slate-300">TOTAL:</span>
                  <span className="text-2xl font-black font-mono text-amber-400">
                    ${subtotal.toLocaleString('es-CO')}
                  </span>
                </div>

                {/* Métodos de pago (RF-11) */}
                <div className="grid grid-cols-5 gap-1">
                  {paymentMethods.map(m => (
                    <button
                      key={m.key}
                      onClick={() => setPaymentMethod(m.key)}
                      className={`py-1.5 rounded-lg text-[11px] font-bold transition-all ${
                        paymentMethod === m.key
                          ? 'bg-brand-500 text-slate-950 shadow-md shadow-brand-500/20'
                          : 'bg-slate-800 text-slate-400 hover:bg-slate-700 border border-slate-700'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* Campo Efectivo + Cambio */}
                {paymentMethod === 'efectivo' && (
                  <div className="flex gap-2 items-center">
                    <input
                      type="number"
                      value={cashReceived}
                      onChange={e => setCashReceived(e.target.value)}
                      placeholder="Efectivo recibido"
                      className="flex-1 p-2 rounded-lg bg-slate-950 border border-slate-700 text-sm font-mono text-slate-100 outline-none focus:border-brand-500"
                    />
                    <span className="text-xs text-emerald-400 font-bold whitespace-nowrap">
                      Cambio: ${changePreview.toLocaleString('es-CO')}
                    </span>
                  </div>
                )}

                {/* Botones de acción */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    disabled={processing || cart.length === 0}
                    onClick={handleSendToQueue}
                    className="py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold text-xs flex items-center justify-center gap-1.5 disabled:opacity-40 transition-all"
                  >
                    <Clock className="w-3.5 h-3.5 text-brand-400" />
                    Enviar a Comandas
                  </button>

                  <button
                    disabled={processing || cart.length === 0}
                    onClick={handleDirectCheckout}
                    className="py-2.5 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 disabled:opacity-40 transition-all shadow-lg shadow-brand-500/20"
                  >
                    {processing ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Coins className="w-3.5 h-3.5" />
                    )}
                    {processing ? 'Procesando…' : 'Cobrar e Imprimir'}
                  </button>
                </div>
              </div>
            </div>

            {/* Cola de Comandas en Tiempo Real (RF-09, RF-19) */}
            <div className="bg-slate-900 border border-slate-800 rounded-xl flex flex-col overflow-hidden flex-1">
              <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between shrink-0">
                <h2 className="font-bold text-sm flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-400" />
                  Comandas Pendientes ({pendingOrders.length})
                </h2>
                <button
                  onClick={fetchPending}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
                  title="Actualizar manualmente"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto scrollbar-none p-3 space-y-2">
                {pendingOrders.length === 0 ? (
                  <div className="flex flex-col items-center justify-center h-24 text-slate-500 text-xs">
                    <CheckCircle2 className="w-7 h-7 mb-1.5 stroke-[1.5] text-slate-800" />
                    Sin comandas pendientes — todo al día
                  </div>
                ) : (
                  pendingOrders.map(ord => (
                    <div
                      key={ord.id}
                      className="flex items-center justify-between gap-2 bg-slate-950 border border-amber-500/30 rounded-xl px-3 py-2.5"
                    >
                      <div>
                        <p className="text-xs font-bold text-slate-200">
                          #{ord.invoice_number} &mdash; {ord.table_or_reference}
                        </p>
                        <p className="text-xs text-amber-400 font-bold font-mono">
                          ${ord.subtotal.toLocaleString('es-CO')}
                        </p>
                        <p className="text-[10px] text-slate-500">
                          {new Date(ord.created_at).toLocaleTimeString('es-CO', {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </p>
                      </div>
                      <button
                        onClick={() => handleCheckoutPendingOrder(ord)}
                        disabled={processing}
                        className="px-3 py-1.5 bg-brand-500 hover:bg-brand-400 text-slate-950 rounded-lg font-bold text-xs disabled:opacity-50 flex items-center gap-1 shrink-0"
                      >
                        <Coins className="w-3.5 h-3.5" />
                        Cobrar
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

          </div>
        </div>
      </div>
    </div>
  );
}
