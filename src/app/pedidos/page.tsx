'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { supabase } from '@/lib/supabaseClient';
import {
  saveActiveCart,
  loadActiveCart,
  clearActiveCart,
  enqueueOfflineOrder,
  CartItem,
} from '@/lib/offlineQueue';
import {
  Smartphone,
  Plus,
  Minus,
  Send,
  CheckCircle,
  Wine,
  Search,
  Trash2,
  Wifi,
  WifiOff,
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
}

const LOCATIONS = [
  'Mostrador', 'Mesa 1', 'Mesa 2', 'Mesa 3', 'Mesa 4', 'Mesa 5',
  'Barra 1', 'Barra 2', 'Barra 3', 'VIP Terraza', 'Sala Privada', 'Para Llevar',
];

export default function PedidosPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ id: string; full_name: string; role: string } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [location, setLocation] = useState('Mostrador');
  const [customerName, setCustomerName] = useState('');
  const [search, setSearch] = useState('');
  const [isOnline, setIsOnline] = useState(true);
  const [sending, setSending] = useState(false);
  const [toast, setToast] = useState('');

  const total = cart.reduce((sum, it) => sum + it.price * it.quantity, 0);

  useEffect(() => {
    setIsOnline(navigator.onLine);
    window.addEventListener('online', () => setIsOnline(true));
    window.addEventListener('offline', () => setIsOnline(false));

    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }
      const { data } = await supabase.from('profiles').select('id, full_name, role').eq('id', user.id).single();
      if (data) setProfile(data);

      const saved = await loadActiveCart();
      if (saved.length) setCart(saved);

      const { data: prods } = await supabase
        .from('products')
        .select('id, barcode, name, presentation, sale_price, stock, is_combo')
        .eq('active', true)
        .order('name');
      if (prods) setProducts(prods);
    })();
  }, [router]);

  async function updateCart(next: CartItem[]) {
    setCart(next);
    await saveActiveCart(next);
  }

  function addProduct(product: Product) {
    if (!product.is_combo && product.stock <= 0) {
      alert(`Sin existencias: ${product.name}`);
      return;
    }
    const existing = cart.find(c => c.product_id === product.id);
    updateCart(
      existing
        ? cart.map(c => c.product_id === product.id ? { ...c, quantity: c.quantity + 1 } : c)
        : [...cart, { product_id: product.id, name: product.name, price: product.sale_price, quantity: 1 }]
    );
  }

  function changeQty(productId: string, delta: number) {
    updateCart(cart.map(c => c.product_id === productId ? { ...c, quantity: c.quantity + delta } : c).filter(c => c.quantity > 0));
  }

  async function handleSend() {
    if (cart.length === 0 || sending) return;
    setSending(true);

    const payload = {
      idempotency_key: crypto.randomUUID(),
      table_or_reference: customerName ? `${location} — ${customerName}` : location,
      items: cart.map(c => ({ product_id: c.product_id, quantity: c.quantity })),
      created_at: new Date().toISOString(),
    };

    try {
      if (!navigator.onLine) {
        await enqueueOfflineOrder(payload);
        setToast('Sin internet — comanda guardada localmente.');
      } else {
        const { error } = await supabase.rpc('create_order', {
          p_idempotency_key: payload.idempotency_key,
          p_table_or_reference: payload.table_or_reference,
          p_items: payload.items,
        });
        if (error) throw error;
        setToast(`¡Comanda enviada a Caja! — ${payload.table_or_reference}`);
      }

      await clearActiveCart();
      setCart([]);
      setCustomerName('');
      setTimeout(() => setToast(''), 4000);
    } catch (err: unknown) {
      await enqueueOfflineOrder(payload);
      await clearActiveCart();
      setCart([]);
      setToast(`Error — comanda respaldada localmente: ${(err as Error).message}`);
      setTimeout(() => setToast(''), 5000);
    } finally {
      setSending(false);
    }
  }

  const filtered = products.filter(p =>
    p.name.toLowerCase().includes(search.toLowerCase()) ||
    (p.barcode && p.barcode.includes(search))
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col lg:flex-row h-screen overflow-hidden">

      {/* Toast de confirmación (RF-09: envío en tiempo real) */}
      {toast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 bg-emerald-700 text-white px-5 py-3 rounded-2xl shadow-2xl flex items-center gap-2.5 animate-bounce-in max-w-sm text-sm font-semibold">
          <CheckCircle className="w-5 h-5 text-emerald-200 shrink-0" />
          {toast}
        </div>
      )}

      {/* Panel Izquierdo: Catálogo */}
      <div className="flex-1 flex flex-col p-4 overflow-hidden gap-3 border-r border-slate-800">

        {/* Header */}
        <div className="flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Smartphone className="w-5 h-5 text-brand-400" />
            <h1 className="font-bold text-base">Toma de Pedidos</h1>
            <span className={`text-[11px] px-2 py-0.5 rounded-full border font-semibold flex items-center gap-1 ${isOnline ? 'bg-emerald-950/60 text-emerald-300 border-emerald-700/40' : 'bg-rose-950/60 text-rose-300 border-rose-700/40'}`}>
              {isOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
              {isOnline ? 'En línea' : 'Offline'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {profile && profile.role !== 'toma_pedidos' && (
              <Link
                href="/pos"
                className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs font-semibold text-amber-300"
              >
                Ir a Caja POS
              </Link>
            )}
            <span className="text-xs text-slate-400 hidden sm:inline">{profile?.full_name}</span>
            <button
              onClick={async () => {
                await supabase.auth.signOut();
                router.replace('/login');
              }}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-slate-100"
              title="Cerrar sesión"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Selector de mesa / ubicación (RF-09) */}
        <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none shrink-0">
          {LOCATIONS.map(loc => (
            <button
              key={loc}
              onClick={() => setLocation(loc)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                location === loc
                  ? 'bg-amber-500 text-slate-950 shadow-lg shadow-amber-500/20'
                  : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {loc}
            </button>
          ))}
        </div>

        {/* Buscador */}
        <div className="relative shrink-0">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Buscar licor, cerveza, combo…"
            className="w-full bg-slate-900 border border-slate-700 focus:border-brand-500 rounded-xl pl-9 pr-4 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none"
          />
        </div>

        {/* Grid de productos */}
        <div className="flex-1 overflow-y-auto scrollbar-none grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
          {filtered.map(prod => (
            <button
              key={prod.id}
              onClick={() => addProduct(prod)}
              className="text-left p-3 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 hover:border-brand-500/40 flex flex-col justify-between active:scale-[0.97] transition-all"
            >
              <div>
                <p className="text-[10px] text-slate-500 font-mono">{prod.presentation}</p>
                <p className="font-semibold text-sm text-slate-100 line-clamp-2 leading-tight mt-0.5">{prod.name}</p>
              </div>
              <div className="mt-2 pt-1.5 border-t border-slate-800 flex items-center justify-between">
                <span className="text-amber-400 font-bold text-sm font-mono">
                  ${prod.sale_price.toLocaleString('es-CO')}
                </span>
                <span className="w-5 h-5 rounded bg-brand-500/20 text-brand-300 flex items-center justify-center text-xs font-black">+</span>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Panel Derecho: Resumen de Comanda */}
      <div className="w-full lg:w-80 bg-slate-900 flex flex-col border-t lg:border-t-0 border-slate-800 overflow-hidden">

        <div className="px-4 py-3 border-b border-slate-800 shrink-0 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold text-sm text-slate-200 flex items-center gap-1.5">
              <Wine className="w-4 h-4 text-brand-400" />
              Comanda: {location}
            </span>
            {cart.length > 0 && (
              <button onClick={() => updateCart([])} className="text-rose-400 hover:text-rose-300">
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
          <input
            type="text"
            value={customerName}
            onChange={e => setCustomerName(e.target.value)}
            placeholder="Nombre del cliente (opcional)"
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-200 outline-none focus:border-brand-500"
          />
        </div>

        {/* Items */}
        <div className="flex-1 overflow-y-auto scrollbar-none p-3 space-y-2">
          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 text-slate-500 text-xs text-center">
              <Wine className="w-9 h-9 mb-1.5 stroke-[1.2] text-slate-800" />
              Selecciona productos del catálogo
            </div>
          ) : (
            cart.map(item => (
              <div key={item.product_id} className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2">
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-xs text-slate-200 truncate">{item.name}</p>
                  <p className="text-[11px] text-slate-400 font-mono">${item.price.toLocaleString('es-CO')}</p>
                </div>
                <div className="flex items-center gap-1 bg-slate-900 rounded-lg border border-slate-800 p-0.5">
                  <button onClick={() => changeQty(item.product_id, -1)} className="w-6 h-6 flex items-center justify-center rounded text-slate-400 hover:text-slate-100">
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="w-6 text-center text-xs font-bold font-mono text-slate-200">{item.quantity}</span>
                  <button onClick={() => changeQty(item.product_id, 1)} className="w-6 h-6 flex items-center justify-center rounded text-slate-400 hover:text-slate-100">
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
                <span className="font-bold text-xs font-mono text-amber-400 w-16 text-right">
                  ${(item.price * item.quantity).toLocaleString('es-CO')}
                </span>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-4 border-t border-slate-800 space-y-3 shrink-0">
          <div className="flex justify-between items-baseline">
            <span className="text-xs font-bold text-slate-400">TOTAL ESTIMADO:</span>
            <span className="text-xl font-black font-mono text-amber-400">${total.toLocaleString('es-CO')}</span>
          </div>
          <button
            disabled={cart.length === 0 || sending}
            onClick={handleSend}
            className="w-full py-3.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-black text-sm flex items-center justify-center gap-2 disabled:opacity-40 shadow-lg shadow-emerald-500/20 transition-all"
          >
            <Send className="w-4 h-4" />
            {sending ? 'Enviando…' : 'ENVIAR COMANDA A CAJA'}
          </button>
        </div>
      </div>
    </div>
  );
}
