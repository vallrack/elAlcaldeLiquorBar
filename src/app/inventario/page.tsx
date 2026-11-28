'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { AppNav } from '@/components/AppNav';
import {
  Package, Plus, AlertTriangle, History, Search, Edit2, X, Sparkles,
} from 'lucide-react';
import { useRouter } from 'next/navigation';

interface Category { id: string; name: string; }
interface Product {
  id: string; barcode: string; name: string; presentation: string;
  cost_price: number; sale_price: number; stock: number;
  min_stock_alert: number; is_combo: boolean; active: boolean;
  category_id?: string | null;
  categories?: { name: string };
}
interface Movement {
  id: string; type: string; quantity: number; stock_before: number;
  stock_after: number; reason: string; created_at: string;
  products?: { name: string };
  profiles?: { full_name: string };
}

export default function InventarioPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ role: string } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [view, setView] = useState<'catalog' | 'movements'>('catalog');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  // Modal producto
  const [modalOpen, setModalOpen] = useState(false);
  const [editProduct, setEditProduct] = useState<Partial<Product> | null>(null);

  // Modal ajuste
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustType, setAdjustType] = useState('purchase');
  const [adjustQty, setAdjustQty] = useState(1);
  const [adjustReason, setAdjustReason] = useState('');

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }
      const { data } = await supabase.from('profiles').select('role').eq('id', user.id).single();
      if (!data || !['super_admin', 'admin'].includes(data.role)) {
        router.replace('/pos'); return;
      }
      setProfile(data);
      await Promise.all([fetchProducts(), fetchCategories(), fetchMovements()]);
      setLoading(false);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchProducts() {
    const { data } = await supabase
      .from('products')
      .select('*, categories(name)')
      .order('name');
    if (data) setProducts(data);
  }

  async function fetchCategories() {
    const { data } = await supabase.from('categories').select('id, name').order('display_order');
    if (data) setCategories(data);
  }

  async function fetchMovements() {
    const { data } = await supabase
      .from('stock_movements')
      .select('*, products(name), profiles(full_name)')
      .order('created_at', { ascending: false })
      .limit(200);
    if (data) setMovements(data);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!editProduct) return;
    if (editProduct.id) {
      await supabase.from('products').update({
        barcode: editProduct.barcode,
        name: editProduct.name,
        presentation: editProduct.presentation,
        cost_price: editProduct.cost_price,
        sale_price: editProduct.sale_price,
        min_stock_alert: editProduct.min_stock_alert,
        is_combo: editProduct.is_combo,
        category_id: editProduct.category_id ?? null,
      }).eq('id', editProduct.id);
    } else {
      await supabase.from('products').insert({
        barcode: editProduct.barcode ?? String(Date.now()).slice(-8),
        name: editProduct.name,
        presentation: editProduct.presentation ?? '750ml',
        cost_price: editProduct.cost_price ?? 0,
        sale_price: editProduct.sale_price ?? 0,
        stock: editProduct.stock ?? 0,
        min_stock_alert: editProduct.min_stock_alert ?? 5,
        is_combo: editProduct.is_combo ?? false,
        active: true,
        category_id: editProduct.category_id ?? null,
      });
    }
    setModalOpen(false);
    setEditProduct(null);
    await fetchProducts();
  }

  async function handleAdjust(e: React.FormEvent) {
    e.preventDefault();
    if (!adjustTarget) return;
    await supabase.rpc('adjust_inventory', {
      p_product_id: adjustTarget.id,
      p_type: adjustType,
      p_quantity: adjustQty,
      p_reason: adjustReason,
    });
    setAdjustOpen(false);
    setAdjustTarget(null);
    await Promise.all([fetchProducts(), fetchMovements()]);
  }

  const filtered = products.filter(p =>
    p.name.toLowerCase().includes(search.toLowerCase()) ||
    p.barcode?.includes(search)
  );

  if (loading) return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center">
      <div className="w-10 h-10 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <AppNav role={profile?.role} />
      <div className="p-4 space-y-4 flex-1">

      {/* Cabecera */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 bg-slate-900 p-1 rounded-xl border border-slate-800">
          <button
            onClick={() => setView('catalog')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 ${view === 'catalog' ? 'bg-brand-500 text-slate-950' : 'text-slate-400'}`}
          >
            <Package className="w-3.5 h-3.5" /> Catálogo ({products.length})
          </button>
          <button
            onClick={() => setView('movements')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 ${view === 'movements' ? 'bg-brand-500 text-slate-950' : 'text-slate-400'}`}
          >
            <History className="w-3.5 h-3.5" /> Kardex ({movements.length})
          </button>
        </div>

        <div className="flex gap-3 items-center">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Buscar producto…"
              className="bg-slate-900 border border-slate-700 rounded-xl pl-9 pr-3 py-1.5 text-xs text-slate-100 outline-none focus:border-brand-500 w-56"
            />
          </div>
          <button
            onClick={() => { setEditProduct({}); setModalOpen(true); }}
            className="px-4 py-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg shadow-brand-500/20"
          >
            <Plus className="w-4 h-4 stroke-[3]" /> Nuevo Producto
          </button>
        </div>
      </div>

      {/* Tabla de Catálogo */}
      {view === 'catalog' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">Código</th>
                  <th className="py-3 px-4">Producto</th>
                  <th className="py-3 px-4">Categoría</th>
                  <th className="py-3 px-4 text-right">Costo</th>
                  <th className="py-3 px-4 text-right">Precio Venta</th>
                  <th className="py-3 px-4 text-center">Stock</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {filtered.map(p => {
                  const low = !p.is_combo && p.stock <= p.min_stock_alert;
                  return (
                    <tr key={p.id} className="hover:bg-slate-800/50">
                      <td className="py-3 px-4 font-mono text-slate-500 text-[11px]">{p.barcode}</td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-100">{p.name}</div>
                        <div className="text-[10px] text-slate-500">{p.presentation}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-400">{p.categories?.name ?? '—'}</td>
                      <td className="py-3 px-4 text-right font-mono text-slate-400">${p.cost_price.toLocaleString('es-CO')}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-amber-400">${p.sale_price.toLocaleString('es-CO')}</td>
                      <td className="py-3 px-4 text-center">
                        {p.is_combo ? (
                          <span className="text-[11px] font-bold text-purple-300 bg-purple-950/50 border border-purple-500/30 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                            <Sparkles className="w-3 h-3" /> Combo
                          </span>
                        ) : low ? (
                          <span className="text-[11px] font-bold text-rose-400 bg-rose-950/60 border border-rose-500/30 px-2 py-0.5 rounded-full inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" /> {p.stock} ¡Bajo!
                          </span>
                        ) : (
                          <span className="text-[11px] font-bold text-slate-200 bg-slate-800 px-2.5 py-0.5 rounded-md border border-slate-700">
                            {p.stock}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5">
                        <button
                          onClick={() => { setAdjustTarget(p); setAdjustOpen(true); }}
                          className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 text-[11px] font-semibold border border-slate-700"
                        >
                          Ajustar Stock
                        </button>
                        <button
                          onClick={() => { setEditProduct({ ...p }); setModalOpen(true); }}
                          className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tabla Kardex */}
      {view === 'movements' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">Fecha</th>
                  <th className="py-3 px-4">Producto</th>
                  <th className="py-3 px-4">Tipo</th>
                  <th className="py-3 px-4 text-center">Cantidad</th>
                  <th className="py-3 px-4 text-center">Stock Antes</th>
                  <th className="py-3 px-4 text-center">Stock Después</th>
                  <th className="py-3 px-4">Motivo</th>
                  <th className="py-3 px-4">Usuario</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {movements.map(m => (
                  <tr key={m.id} className="hover:bg-slate-800/50">
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400">{new Date(m.created_at).toLocaleString('es-CO')}</td>
                    <td className="py-2.5 px-4 font-bold text-slate-100">{m.products?.name ?? '—'}</td>
                    <td className="py-2.5 px-4 capitalize text-slate-300">{m.type}</td>
                    <td className={`py-2.5 px-4 text-center font-mono font-bold ${m.quantity > 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                    </td>
                    <td className="py-2.5 px-4 text-center font-mono text-slate-400">{m.stock_before}</td>
                    <td className="py-2.5 px-4 text-center font-mono font-bold text-slate-200">{m.stock_after}</td>
                    <td className="py-2.5 px-4 text-slate-400 max-w-xs truncate">{m.reason}</td>
                    <td className="py-2.5 px-4 text-slate-500">{m.profiles?.full_name ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal Producto */}
      {modalOpen && editProduct !== null && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-6 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100">{editProduct.id ? 'Editar Producto' : 'Nuevo Producto'}</h3>
              <button onClick={() => { setModalOpen(false); setEditProduct(null); }} className="text-slate-400 hover:text-slate-100"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleSaveProduct} className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Código de Barras</label>
                  <input type="text" value={editProduct.barcode ?? ''} onChange={e => setEditProduct(p => ({ ...p!, barcode: e.target.value }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500" />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Categoría</label>
                  <select value={editProduct.category_id ?? ''} onChange={e => setEditProduct(p => ({ ...p!, category_id: e.target.value || null }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500">
                    <option value="">Sin categoría</option>
                    {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Nombre del Producto</label>
                <input required type="text" value={editProduct.name ?? ''} onChange={e => setEditProduct(p => ({ ...p!, name: e.target.value }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500" />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Presentación</label>
                  <input type="text" value={editProduct.presentation ?? ''} onChange={e => setEditProduct(p => ({ ...p!, presentation: e.target.value }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500" />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Precio Compra ($)</label>
                  <input type="number" value={editProduct.cost_price ?? 0} onChange={e => setEditProduct(p => ({ ...p!, cost_price: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500" />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Precio Venta ($)</label>
                  <input type="number" value={editProduct.sale_price ?? 0} onChange={e => setEditProduct(p => ({ ...p!, sale_price: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-amber-400 font-bold outline-none focus:border-brand-500" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Stock Inicial</label>
                  <input type="number" value={editProduct.stock ?? 0} onChange={e => setEditProduct(p => ({ ...p!, stock: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500" />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Alerta Mínimo</label>
                  <input type="number" value={editProduct.min_stock_alert ?? 5} onChange={e => setEditProduct(p => ({ ...p!, min_stock_alert: Number(e.target.value) }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button type="button" onClick={() => { setModalOpen(false); setEditProduct(null); }} className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold">Cancelar</button>
                <button type="submit" className="px-6 py-2 rounded-xl bg-brand-500 hover:bg-brand-400 text-slate-950 text-xs font-extrabold shadow-lg shadow-brand-500/20">Guardar</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Ajuste Stock */}
      {adjustOpen && adjustTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-6 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <div>
                <h3 className="font-bold text-slate-100 text-sm">Ajuste de Stock</h3>
                <p className="text-xs text-amber-400 font-bold">{adjustTarget.name}</p>
              </div>
              <button onClick={() => setAdjustOpen(false)} className="text-slate-400 hover:text-slate-100"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleAdjust} className="p-5 space-y-4">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Tipo de Movimiento</label>
                <select value={adjustType} onChange={e => setAdjustType(e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500">
                  <option value="purchase">Entrada por Compra</option>
                  <option value="waste">Merma / Vencimiento</option>
                  <option value="breakage">Rotura de Botella</option>
                  <option value="internal_consumption">Consumo Interno</option>
                  <option value="adjustment">Ajuste Inventario Físico</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Cantidad</label>
                <input required type="number" min="1" value={adjustQty} onChange={e => setAdjustQty(Number(e.target.value))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-bold font-mono text-slate-100 outline-none focus:border-brand-500" />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Motivo (Auditable)</label>
                <textarea required rows={2} value={adjustReason} onChange={e => setAdjustReason(e.target.value)} placeholder="Ej: Factura proveedor #4589 / rotura accidental" className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500" />
              </div>
              <div className="flex justify-end gap-2 pt-1 border-t border-slate-800">
                <button type="button" onClick={() => setAdjustOpen(false)} className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold">Cancelar</button>
                <button type="submit" className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black shadow-md shadow-amber-500/20">Confirmar</button>
              </div>
            </form>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
