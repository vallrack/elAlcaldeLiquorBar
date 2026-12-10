'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import { QrBarcodeScannerModal } from '@/components/QrBarcodeScannerModal';
import { QuickProductRegisterModal } from '@/components/QuickProductRegisterModal';
import { CameraPhotoCaptureModal } from '@/components/CameraPhotoCaptureModal';
import { buildProductQrValue, parseScannedCode } from '@/lib/qrPayload';
import { QRCodeSVG } from 'qrcode.react';
import {
  Package,
  Plus,
  AlertTriangle,
  History,
  Search,
  Edit2,
  Trash2,
  X,
  Sparkles,
  Tags,
  Loader2,
  AlertCircle,
  ImagePlus,
  QrCode,
  Camera,
  Wine,
  Printer,
  Upload,
  FileSpreadsheet,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { hasPermission, loadRolePermissionsMap } from '@/lib/permissions';
import { exportInventoryExcel } from '@/lib/excelExport';
import { PaginationBar, paginateSlice } from '@/components/Pagination';

interface Category {
  id: string;
  name: string;
  slug?: string;
  display_order: number;
}

interface Product {
  id: string;
  barcode: string | null;
  name: string;
  presentation: string | null;
  cost_price: number;
  sale_price: number;
  stock: number;
  min_stock_alert: number;
  is_combo: boolean;
  active: boolean;
  image_url?: string | null;
  category_id?: string | null;
  categories?: { name: string } | null;
}

/** Comprime imagen a máx 400px JPEG para guardar de forma liviana sin requerir configuración extra */
async function compressImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 400;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.onerror = () => reject(new Error('No se pudo leer la imagen'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Error leyendo archivo'));
    reader.readAsDataURL(file);
  });
}

interface ComboComponent {
  component_product_id: string;
  quantity_deducted: number;
}

interface Movement {
  id: string;
  product_id?: string | null;
  type: string;
  quantity: number;
  stock_before: number;
  stock_after: number;
  reason: string;
  created_at: string;
  products?: { name: string } | null;
  profiles?: { full_name: string } | null;
}

export default function InventarioPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ id?: string; role: string; full_name: string } | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [view, setView] = useState<'catalog' | 'categories' | 'movements'>('catalog');
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [catalogPage, setCatalogPage] = useState(1);
  const [catalogPageSize, setCatalogPageSize] = useState(12);
  const [catPage, setCatPage] = useState(1);
  const [kardexPage, setKardexPage] = useState(1);
  const [kardexPageSize, setKardexPageSize] = useState(15);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Modal producto
  const [modalOpen, setModalOpen] = useState(false);
  const [editProduct, setEditProduct] = useState<Partial<Product> | null>(null);
  const [comboComponents, setComboComponents] = useState<ComboComponent[]>([]);

  // Modal eliminar producto
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);

  // Modal ajuste stock
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState<Product | null>(null);
  const [adjustType, setAdjustType] = useState('purchase');
  const [adjustQty, setAdjustQty] = useState(1);
  const [adjustReason, setAdjustReason] = useState('');

  // Modal categoría
  const [catModal, setCatModal] = useState(false);
  const [editCategory, setEditCategory] = useState<Partial<Category> | null>(null);

  // Modal QR + Escáner
  const [qrProduct, setQrProduct] = useState<Product | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [quickRegisterBarcode, setQuickRegisterBarcode] = useState<string | null>(null);
  const [quickRegisterPhoto, setQuickRegisterPhoto] = useState<string | null>(null);
  const [quickRegisterNotice, setQuickRegisterNotice] = useState<string | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [modalImgError, setModalImgError] = useState(false);
  const [photoCamOpen, setPhotoCamOpen] = useState(false);
  const [exportingExcel, setExportingExcel] = useState(false);

  async function handleExportInventoryExcel() {
    setExportingExcel(true);
    try {
      const todayBogota = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
      const todayStartIso = new Date(`${todayBogota}T00:00:00-05:00`).toISOString();

      const [freshProds, { data: activeOrLastSess }] = await Promise.all([
        fetchProducts(),
        supabase
          .from('cash_sessions')
          .select('opened_at, closed_at, status')
          .order('opened_at', { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

      const effectiveProds = freshProds.length > 0 ? freshProds : products;

      let sinceIso = todayStartIso;
      let periodLabel = `Movimientos del día (${todayBogota})`;
      if (activeOrLastSess?.opened_at) {
        const sessTime = new Date(activeOrLastSess.opened_at).getTime();
        const dayTime = new Date(todayStartIso).getTime();
        sinceIso = new Date(Math.min(sessTime, dayTime)).toISOString();
        const openedStr = new Date(activeOrLastSess.opened_at).toLocaleString('es-CO');
        periodLabel =
          activeOrLastSess.status === 'abierta'
            ? `Turno activo (desde ${openedStr}) y día ${todayBogota}`
            : `Último turno (${openedStr}) y día ${todayBogota}`;
      }

      const movPrimary = await supabase
        .from('stock_movements')
        .select('*, products(name), profiles(full_name)')
        .gte('created_at', sinceIso)
        .order('created_at', { ascending: false })
        .limit(2000);

      let effectiveMovs: Movement[] = [];
      if (!movPrimary.error && movPrimary.data) {
        effectiveMovs = movPrimary.data as Movement[];
      } else {
        const freshMovs = await fetchMovements();
        effectiveMovs = freshMovs.length > 0 ? freshMovs : movements;
      }

      await exportInventoryExcel({
        periodLabel,
        products: effectiveProds.map((p) => ({
          id: p.id,
          barcode: p.barcode,
          name: p.name,
          presentation: p.presentation,
          category_name:
            p.categories?.name ??
            categories.find((c) => c.id === p.category_id)?.name ??
            'General',
          cost_price: p.cost_price,
          sale_price: p.sale_price,
          stock: p.stock,
          min_stock_alert: p.min_stock_alert,
          is_combo: p.is_combo,
          active: p.active,
        })),
        movements: effectiveMovs.map((m) => ({
          created_at: m.created_at,
          product_id: m.product_id ?? undefined,
          product_name: m.products?.name ?? 'Producto',
          type: m.type,
          quantity: m.quantity,
          stock_before: m.stock_before,
          stock_after: m.stock_after,
          reason: m.reason,
          user_name: m.profiles?.full_name ?? 'Sistema',
        })),
      });
    } catch (err) {
      console.error('Error exportando inventario:', err);
      alert('No se pudo exportar el Excel de inventario.');
    } finally {
      setExportingExcel(false);
    }
  }

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }
      const { data } = await supabase
        .from('profiles')
        .select('id, role, full_name')
        .eq('id', user.id)
        .single();
      const { map: permMap } = await loadRolePermissionsMap();
      if (!data || !hasPermission(permMap, data.role, 'inventario')) {
        router.replace('/pos'); return;
      }
      setProfile(data);
      await Promise.all([fetchProducts(), fetchCategories(), fetchMovements()]);
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchProducts(): Promise<Product[]> {
    const { data, error } = await supabase
      .from('products')
      .select('*, categories(name)')
      .order('name');
    if (error) {
      // Fallback sin join si no existiera FK aún
      const { data: plain } = await supabase.from('products').select('*').order('name');
      const list = (plain ?? []) as Product[];
      if (plain) setProducts(list);
      return list;
    }
    const list = (data ?? []) as Product[];
    if (data) setProducts(list);
    return list;
  }

  async function fetchCategories() {
    const { data } = await supabase
      .from('categories')
      .select('id, name, slug, display_order')
      .order('display_order');
    if (data) setCategories(data as Category[]);
  }

  async function fetchMovements(): Promise<Movement[]> {
    const { data, error } = await supabase
      .from('stock_movements')
      .select('*, products(name), profiles(full_name)')
      .order('created_at', { ascending: false })
      .limit(200);

    if (!error && data) {
      const list = data as Movement[];
      setMovements(list);
      return list;
    }

    // Fallback sin relaciones FK (si falta FK entre stock_movements y profiles/products en PostgREST)
    const { data: plain } = await supabase
      .from('stock_movements')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);

    if (!plain) return [];

    const [{ data: prods }, { data: profs }] = await Promise.all([
      supabase.from('products').select('id, name'),
      supabase.from('profiles').select('id, full_name'),
    ]);

    const prodMap = new Map<string, string>(
      (prods ?? []).map((p: { id: string; name: string }) => [p.id, p.name])
    );
    const profMap = new Map<string, string>(
      (profs ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name])
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const mapped: Movement[] = (plain as any[]).map((m) => {
      const uid = m.user_id || m.created_by;
      return {
        ...m,
        products: m.product_id && prodMap.has(m.product_id) ? { name: prodMap.get(m.product_id)! } : null,
        profiles: uid && profMap.has(uid) ? { full_name: profMap.get(uid)! } : null,
      };
    });
    setMovements(mapped);
    return mapped;
  }

  async function openProductModal(prod?: Product) {
    setErrorMsg(null);
    setModalImgError(false);
    if (prod) {
      setEditProduct({ ...prod });
      if (prod.is_combo) {
        const { data } = await supabase
          .from('combo_items')
          .select('component_product_id, quantity_deducted')
          .eq('parent_combo_id', prod.id);
        setComboComponents((data ?? []) as ComboComponent[]);
      } else {
        setComboComponents([]);
      }
    } else {
      setEditProduct({
        active: true,
        is_combo: false,
        presentation: '750ml',
        cost_price: 0,
        sale_price: 0,
        stock: 0,
        min_stock_alert: 5,
      });
      setComboComponents([]);
    }
    setModalOpen(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!editProduct) return;
    setBusy(true);
    setErrorMsg(null);

    try {
      let productId = editProduct.id;
      const newStock = Number(editProduct.stock ?? 0);
      const prevStock = productId
        ? Number(products.find((p) => p.id === productId)?.stock ?? 0)
        : 0;

      if (productId) {
        const { error } = await supabase.from('products').update({
          barcode: editProduct.barcode || null,
          name: editProduct.name,
          presentation: editProduct.presentation ?? '750ml',
          cost_price: Number(editProduct.cost_price ?? 0),
          sale_price: Number(editProduct.sale_price ?? 0),
          stock: newStock,
          stock_current: newStock,
          min_stock_alert: Number(editProduct.min_stock_alert ?? 5),
          is_combo: Boolean(editProduct.is_combo),
          active: editProduct.active ?? true,
          is_active: editProduct.active ?? true,
          image_url: editProduct.image_url?.trim() || null,
          category_id: editProduct.category_id || null,
          updated_at: new Date().toISOString(),
        }).eq('id', productId);
        if (error) throw error;

        if (!editProduct.is_combo && newStock !== prevStock) {
          const diff = newStock - prevStock;
          await supabase.from('stock_movements').insert({
            product_id: productId,
            type: diff > 0 ? 'purchase' : 'adjustment',
            quantity: diff,
            stock_before: prevStock,
            stock_after: newStock,
            reason: 'Actualización de stock al editar producto',
            user_id: profile?.id ?? null,
          });
        }
      } else {
        const { data: inserted, error } = await supabase.from('products').insert({
          barcode: editProduct.barcode?.trim() || String(Date.now()).slice(-8),
          name: editProduct.name,
          presentation: editProduct.presentation ?? '750ml',
          cost_price: Number(editProduct.cost_price ?? 0),
          sale_price: Number(editProduct.sale_price ?? 0),
          stock: newStock,
          stock_current: newStock,
          min_stock_alert: Number(editProduct.min_stock_alert ?? 5),
          is_combo: Boolean(editProduct.is_combo),
          active: editProduct.active ?? true,
          is_active: editProduct.active ?? true,
          image_url: editProduct.image_url?.trim() || null,
          category_id: editProduct.category_id || null,
        }).select('id').single();
        if (error) throw error;
        productId = inserted.id;

        if (!editProduct.is_combo && newStock > 0) {
          await supabase.from('stock_movements').insert({
            product_id: productId,
            type: 'purchase',
            quantity: newStock,
            stock_before: 0,
            stock_after: newStock,
            reason: 'Stock inicial al crear producto',
            user_id: profile?.id ?? null,
          });
        }
      }

      // Guardar componentes si es combo
      if (productId) {
        await supabase.from('combo_items').delete().eq('parent_combo_id', productId);
        if (editProduct.is_combo && comboComponents.length > 0) {
          const validRows = comboComponents
            .filter((c) => c.component_product_id && c.quantity_deducted > 0)
            .map((c) => ({
              parent_combo_id: productId!,
              component_product_id: c.component_product_id,
              quantity_deducted: Number(c.quantity_deducted),
            }));
          if (validRows.length > 0) {
            const { error: comboErr } = await supabase.from('combo_items').insert(validRows);
            if (comboErr) throw comboErr;
          }
        }
      }

      setModalOpen(false);
      setEditProduct(null);
      await Promise.all([fetchProducts(), fetchMovements()]);
    } catch (err: unknown) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e = err as any;
      const msg = e?.message || e?.error_description || (err instanceof Error ? err.message : 'Error guardando producto');
      const details = e?.details ? ` (${e.details})` : e?.hint ? ` (${e.hint})` : '';
      setErrorMsg(`${msg}${details}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProduct(mode: 'soft' | 'hard') {
    if (!deleteTarget) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (mode === 'soft') {
        const { error } = await supabase
          .from('products')
          .update({ active: false })
          .eq('id', deleteTarget.id);
        if (error) throw error;
      } else {
        const { error } = await supabase
          .from('products')
          .delete()
          .eq('id', deleteTarget.id);
        if (error) {
          // Si ya tiene ventas asociadas por FK, archivar
          await supabase.from('products').update({ active: false }).eq('id', deleteTarget.id);
          alert('El producto ya tiene ventas en el historial, por lo que fue desactivado en lugar de borrarse.');
        }
      }
      setDeleteTarget(null);
      await fetchProducts();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Error eliminando producto');
    } finally {
      setBusy(false);
    }
  }

  async function handleAdjust(e: React.FormEvent) {
    e.preventDefault();
    if (!adjustTarget) return;
    setBusy(true);
    const { error } = await supabase.rpc('adjust_inventory', {
      p_product_id: adjustTarget.id,
      p_type: adjustType,
      p_quantity: adjustQty,
      p_reason: adjustReason,
    });
    setBusy(false);
    if (error) {
      alert(error.message);
      return;
    }
    setAdjustOpen(false);
    setAdjustTarget(null);
    setAdjustReason('');
    setAdjustQty(1);
    await Promise.all([fetchProducts(), fetchMovements()]);
  }

  async function handleSaveCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!editCategory?.name?.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    const name = editCategory.name.trim();
    const slug = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    try {
      if (editCategory.id) {
        const { error } = await supabase
          .from('categories')
          .update({ name, slug, display_order: Number(editCategory.display_order ?? 0) })
          .eq('id', editCategory.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('categories').insert({
          name,
          slug,
          display_order: Number(editCategory.display_order ?? categories.length + 1),
        });
        if (error) throw error;
      }
      setCatModal(false);
      setEditCategory(null);
      await Promise.all([fetchCategories(), fetchProducts()]);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Error guardando categoría');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCategory(cat: Category) {
    if (!confirm(`¿Eliminar la categoría "${cat.name}"? Los productos asociados quedarán sin categoría.`)) return;
    const { error } = await supabase.from('categories').delete().eq('id', cat.id);
    if (error) {
      alert(error.message);
      return;
    }
    await Promise.all([fetchCategories(), fetchProducts()]);
  }

  const filtered = products.filter((p) => {
    const matchStatus = showInactive ? true : p.active;
    const matchSearch =
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.barcode && p.barcode.includes(search));
    return matchStatus && matchSearch;
  });

  if (loading) return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center">
      <div className="w-10 h-10 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-3 sm:p-4 md:p-6 space-y-4 max-w-7xl w-full mx-auto">

        {/* Cabecera */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-slate-900 p-1 rounded-xl border border-slate-800 overflow-x-auto scrollbar-none w-full lg:w-auto">
            <button
              onClick={() => setView('catalog')}
              className={`px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 ${view === 'catalog' ? 'bg-brand-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'}`}
            >
              <Package className="w-3.5 h-3.5" /> Productos ({products.filter((p) => p.active).length})
            </button>
            <button
              onClick={() => setView('categories')}
              className={`px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 ${view === 'categories' ? 'bg-brand-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'}`}
            >
              <Tags className="w-3.5 h-3.5" /> Categorías ({categories.length})
            </button>
            <button
              onClick={() => {
                setView('movements');
                void fetchMovements();
              }}
              className={`px-3 sm:px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 ${view === 'movements' ? 'bg-brand-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'}`}
            >
              <History className="w-3.5 h-3.5" /> Kardex ({movements.length})
            </button>
          </div>

          <div className="flex flex-wrap gap-2 items-center w-full lg:w-auto">
            {view === 'catalog' && (
              <>
                <div className="relative flex-1 min-w-[180px] sm:flex-initial sm:w-52">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setCatalogPage(1);
                    }}
                    placeholder="Buscar producto o código…"
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
                  />
                </div>
                <label className="flex items-center gap-1.5 text-xs text-slate-400 cursor-pointer px-1">
                  <input
                    type="checkbox"
                    checked={showInactive}
                    onChange={(e) => {
                      setShowInactive(e.target.checked);
                      setCatalogPage(1);
                    }}
                    className="rounded accent-brand-500"
                  />
                  Ver inactivos
                </label>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    type="button"
                    onClick={() => setScannerOpen(true)}
                    className="flex-1 sm:flex-initial justify-center px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 text-xs font-bold flex items-center gap-1.5"
                    title="Escanear código de barras o QR"
                  >
                    <Camera className="w-4 h-4" />
                    Escanear
                  </button>
                  <button
                    onClick={() => openProductModal()}
                    className="flex-1 sm:flex-initial justify-center px-4 py-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg shadow-brand-500/20"
                  >
                    <Plus className="w-4 h-4 stroke-[3]" /> Nuevo Producto
                  </button>
                </div>
              </>
            )}
            {view === 'categories' && (
              <button
                onClick={() => {
                  setErrorMsg(null);
                  setEditCategory({ name: '', display_order: categories.length + 1 });
                  setCatModal(true);
                }}
                className="w-full sm:w-auto justify-center px-4 py-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg shadow-brand-500/20"
              >
                <Plus className="w-4 h-4 stroke-[3]" /> Nueva Categoría
              </button>
            )}
            <button
              type="button"
              disabled={exportingExcel}
              onClick={handleExportInventoryExcel}
              className="px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 shrink-0"
              title="Exportar catálogo de inventario, Kardex y gráficos estadísticos en Excel (.xlsx)"
            >
              {exportingExcel ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileSpreadsheet className="w-4 h-4" />}
              <span>{exportingExcel ? 'Exportando…' : 'Exportar Excel'}</span>
            </button>
          </div>
        </div>

        {/* Catálogo: Tarjetas en móvil + Tabla en escritorio */}
        {view === 'catalog' && (() => {
          const { paged: pagedCatalog, safePage: safeCatPage } = paginateSlice(filtered, catalogPage, catalogPageSize);
          return (
          <>
            {/* Vista tarjetas móvil */}
            <div className="md:hidden space-y-2.5">
              {pagedCatalog.map((p) => {
                const low = !p.is_combo && p.stock <= p.min_stock_alert;
                const catName =
                  p.categories?.name ??
                  categories.find((c) => c.id === p.category_id)?.name ??
                  'Sin categoría';
                return (
                  <div
                    key={p.id}
                    className={`bg-slate-900 border border-slate-800 rounded-2xl p-3.5 space-y-3 ${!p.active ? 'opacity-55' : ''}`}
                  >
                    <div className="flex items-start gap-3">
                      {p.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.image_url}
                          alt={p.name}
                          referrerPolicy="no-referrer"
                          className="w-12 h-12 rounded-xl object-cover border border-slate-700 shrink-0 bg-slate-950"
                        />
                      ) : (
                        <div className="w-12 h-12 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center shrink-0">
                          <Wine className="w-5 h-5 text-slate-700" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-bold text-sm text-slate-100 leading-tight">{p.name}</p>
                          {p.is_combo ? (
                            <span className="text-[10px] font-bold text-purple-300 bg-purple-950/50 border border-purple-500/30 px-2 py-0.5 rounded-full shrink-0">
                              Combo
                            </span>
                          ) : low ? (
                            <span className="text-[10px] font-bold text-rose-400 bg-rose-950/60 border border-rose-500/30 px-2 py-0.5 rounded-full shrink-0">
                              Stock: {p.stock}
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-slate-200 bg-slate-800 px-2 py-0.5 rounded-full border border-slate-700 shrink-0">
                              Stock: {p.stock}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5 truncate">
                          {p.presentation || '—'} · {catName}
                        </p>
                        {p.barcode && (
                          <p className="text-[10px] font-mono text-slate-500 mt-0.5 truncate">
                            Cód: {p.barcode}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-800/80">
                      <div className="flex items-baseline gap-3">
                        <div>
                          <span className="text-[10px] text-slate-500 block">Venta</span>
                          <span className="font-mono font-black text-sm text-amber-400">
                            ${p.sale_price.toLocaleString('es-CO')}
                          </span>
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-500 block">Costo</span>
                          <span className="font-mono text-xs text-slate-400">
                            ${p.cost_price.toLocaleString('es-CO')}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {!p.is_combo && (
                          <button
                            onClick={() => { setAdjustTarget(p); setAdjustOpen(true); }}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 text-[11px] font-bold border border-slate-700"
                          >
                            Stock
                          </button>
                        )}
                        <button
                          onClick={() => setQrProduct(p)}
                          className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700"
                          title="QR"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => openProductModal(p)}
                          className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                          title="Editar"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setDeleteTarget(p)}
                          className="p-2 rounded-lg bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-500/30"
                          title="Eliminar"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {filtered.length === 0 && (
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
                  No hay productos registrados. Crea categorías y agrega tus primeros productos.
                </div>
              )}
            </div>

            {/* Vista tabla escritorio */}
            <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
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
                    {pagedCatalog.map((p) => {
                      const low = !p.is_combo && p.stock <= p.min_stock_alert;
                      const catName =
                        p.categories?.name ??
                        categories.find((c) => c.id === p.category_id)?.name ??
                        '—';
                      return (
                        <tr key={p.id} className={`hover:bg-slate-800/50 ${!p.active ? 'opacity-50' : ''}`}>
                          <td className="py-3 px-4 font-mono text-slate-500 text-[11px]">{p.barcode ?? '—'}</td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2.5">
                              {p.image_url ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={p.image_url}
                                  alt={p.name}
                                  referrerPolicy="no-referrer"
                                  className="w-9 h-9 rounded-lg object-cover border border-slate-700 shrink-0 bg-slate-950"
                                />
                              ) : (
                                <div className="w-9 h-9 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-center shrink-0">
                                  <Wine className="w-4 h-4 text-slate-700" />
                                </div>
                              )}
                              <div>
                                <div className="font-bold text-slate-100 flex items-center gap-2">
                                  {p.name}
                                  {!p.active && (
                                    <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                                      Inactivo
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-slate-500">{p.presentation}</div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 text-slate-400">{catName}</td>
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
                          <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                            {!p.is_combo && (
                              <button
                                onClick={() => { setAdjustTarget(p); setAdjustOpen(true); }}
                                className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 text-[11px] font-semibold border border-slate-700"
                              >
                                Ajustar Stock
                              </button>
                            )}
                            <button
                              onClick={() => setQrProduct(p)}
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700"
                              title="Ver / Imprimir QR del producto"
                            >
                              <QrCode className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => openProductModal(p)}
                              className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
                              title="Editar producto"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setDeleteTarget(p)}
                              className="p-1.5 rounded bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-500/30"
                              title="Eliminar producto"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {filtered.length === 0 && (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-500">
                          No hay productos registrados. Crea categorías y agrega tus primeros productos.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={safeCatPage}
                pageSize={catalogPageSize}
                totalItems={filtered.length}
                onPageChange={setCatalogPage}
                onPageSizeChange={setCatalogPageSize}
                pageSizeOptions={[12, 24, 50]}
              />
            </div>

            <div className="md:hidden bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <PaginationBar
                compact
                page={safeCatPage}
                pageSize={catalogPageSize}
                totalItems={filtered.length}
                onPageChange={setCatalogPage}
                onPageSizeChange={setCatalogPageSize}
                pageSizeOptions={[12, 24, 50]}
                className="border-t-0"
              />
            </div>
          </>
          );
        })()}

        {/* Tabla de Categorías */}
        {view === 'categories' && (() => {
          const { paged: pagedCats, safePage: safeCatListPage } = paginateSlice(categories, catPage, 12);
          return (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl max-w-3xl">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                  <tr>
                    <th className="py-3 px-4">Orden</th>
                    <th className="py-3 px-4">Nombre</th>
                    <th className="py-3 px-4">Productos</th>
                    <th className="py-3 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {pagedCats.map((cat) => {
                    const count = products.filter((p) => p.category_id === cat.id && p.active).length;
                    return (
                      <tr key={cat.id} className="hover:bg-slate-800/50">
                        <td className="py-3 px-4 font-mono text-slate-400">{cat.display_order}</td>
                        <td className="py-3 px-4 font-bold text-slate-100">{cat.name}</td>
                        <td className="py-3 px-4 text-slate-400">{count} producto(s)</td>
                        <td className="py-3 px-4 text-right space-x-1.5">
                          <button
                            onClick={() => {
                              setErrorMsg(null);
                              setEditCategory({ ...cat });
                              setCatModal(true);
                            }}
                            className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
                            title="Editar categoría"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleDeleteCategory(cat)}
                            className="p-1.5 rounded bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-500/30"
                            title="Eliminar categoría"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {categories.length === 0 && (
                    <tr>
                      <td colSpan={4} className="py-10 text-center text-slate-500">
                        No hay categorías creadas aún.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={safeCatListPage}
              pageSize={12}
              totalItems={categories.length}
              onPageChange={setCatPage}
            />
          </div>
          );
        })()}

        {/* Tabla Kardex */}
        {view === 'movements' && (() => {
          const { paged: pagedMovements, safePage: safeKardexPage } = paginateSlice(movements, kardexPage, kardexPageSize);
          return (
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
                  {pagedMovements.map((m) => {
                    const delta = Number(m.stock_after ?? 0) - Number(m.stock_before ?? 0);
                    const signedQty = delta !== 0 ? delta : Number(m.quantity ?? 0);
                    const typeLabels: Record<string, string> = {
                      sale: 'Venta',
                      purchase: 'Entrada / Compra',
                      entry: 'Entrada',
                      cancellation: 'Anulación / Reintegro',
                      adjustment: 'Ajuste',
                      loss: 'Merma / Pérdida',
                      merma: 'Merma / Pérdida',
                    };
                    const typeLabel = typeLabels[String(m.type).toLowerCase()] ?? m.type;
                    return (
                      <tr key={m.id} className="hover:bg-slate-800/50">
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                          {new Date(m.created_at).toLocaleString('es-CO')}
                        </td>
                        <td className="py-2.5 px-4 font-bold text-slate-100">{m.products?.name ?? '—'}</td>
                        <td className="py-2.5 px-4 text-slate-300">
                          <span className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] font-semibold">
                            {typeLabel}
                          </span>
                        </td>
                        <td className={`py-2.5 px-4 text-center font-mono font-bold ${signedQty >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {signedQty > 0 ? `+${signedQty}` : signedQty}
                        </td>
                        <td className="py-2.5 px-4 text-center font-mono text-slate-400">{m.stock_before}</td>
                        <td className="py-2.5 px-4 text-center font-mono font-bold text-slate-200">{m.stock_after}</td>
                        <td className="py-2.5 px-4 text-slate-400 max-w-xs truncate">{m.reason}</td>
                        <td className="py-2.5 px-4 text-slate-500">{m.profiles?.full_name ?? '—'}</td>
                      </tr>
                    );
                  })}
                  {movements.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-slate-500">
                        Sin movimientos registrados todavía.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={safeKardexPage}
              pageSize={kardexPageSize}
              totalItems={movements.length}
              onPageChange={setKardexPage}
              onPageSizeChange={setKardexPageSize}
              pageSizeOptions={[15, 30, 50]}
            />
          </div>
          );
        })()}
      </div>

      {/* Modal Producto */}
      {modalOpen && editProduct !== null && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden max-h-[94dvh] flex flex-col">
            <div className="px-4 sm:px-6 py-3.5 sm:py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center shrink-0">
              <h3 className="font-bold text-sm sm:text-base text-slate-100">{editProduct.id ? 'Editar Producto' : 'Nuevo Producto'}</h3>
              <button onClick={() => { setModalOpen(false); setEditProduct(null); }} className="text-slate-400 hover:text-slate-100 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveProduct} className="p-4 sm:p-6 space-y-4 overflow-y-auto flex-1">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Código de Barras</label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={editProduct.barcode ?? ''}
                      onChange={(e) => setEditProduct((p) => ({ ...p!, barcode: e.target.value }))}
                      placeholder="Auto si vacío"
                      className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500"
                    />
                    <button
                      type="button"
                      disabled={lookupLoading || !editProduct.barcode?.trim()}
                      onClick={async () => {
                        const code = editProduct.barcode?.trim();
                        if (!code) return;
                        setLookupLoading(true);
                        try {
                          const res = await fetch(`/api/barcode-lookup?barcode=${encodeURIComponent(code)}`);
                          if (res.ok) {
                            const data = await res.json();
                            if (data.found) {
                              setModalImgError(false);
                              setEditProduct((p) => ({
                                ...p!,
                                name: p?.name ? p.name : (data.name || ''),
                                presentation: data.presentation || p?.presentation || '750ml',
                                image_url: data.imageUrl || p?.image_url || null,
                              }));
                            } else {
                              alert('Código no encontrado en base de datos abierta. Ingresa los datos manualmente.');
                            }
                          }
                        } catch {
                          // noop
                        } finally {
                          setLookupLoading(false);
                        }
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-[11px] font-bold text-amber-400 border border-slate-700 flex items-center gap-1 shrink-0"
                      title="Buscar datos comerciales en internet"
                    >
                      {lookupLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                      Buscar
                    </button>
                  </div>
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Categoría</label>
                  <select
                    value={editProduct.category_id ?? ''}
                    onChange={(e) => setEditProduct((p) => ({ ...p!, category_id: e.target.value || null }))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
                  >
                    <option value="">Sin categoría</option>
                    {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Nombre del Producto</label>
                <input
                  required
                  type="text"
                  value={editProduct.name ?? ''}
                  onChange={(e) => setEditProduct((p) => ({ ...p!, name: e.target.value }))}
                  placeholder="Ej: Aguardiente Antioqueño Tapa Azul"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
                />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div className="col-span-2 sm:col-span-1">
                  <label className="text-xs font-bold text-slate-300 block mb-1">Presentación</label>
                  <input
                    type="text"
                    value={editProduct.presentation ?? ''}
                    onChange={(e) => setEditProduct((p) => ({ ...p!, presentation: e.target.value }))}
                    placeholder="750ml / 330ml"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Precio Compra ($)</label>
                  <input
                    type="number"
                    min="0"
                    value={editProduct.cost_price ?? 0}
                    onChange={(e) => setEditProduct((p) => ({ ...p!, cost_price: Number(e.target.value) }))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Precio Venta ($)</label>
                  <input
                    required
                    type="number"
                    min="0"
                    value={editProduct.sale_price ?? 0}
                    onChange={(e) => setEditProduct((p) => ({ ...p!, sale_price: Number(e.target.value) }))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-amber-400 font-bold outline-none focus:border-brand-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(editProduct.is_combo)}
                    onChange={(e) => setEditProduct((p) => ({ ...p!, is_combo: e.target.checked }))}
                    className="w-4 h-4 rounded accent-purple-500"
                  />
                  Es un Combo (descuenta componentes)
                </label>
                {editProduct.id && (
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editProduct.active ?? true}
                      onChange={(e) => setEditProduct((p) => ({ ...p!, active: e.target.checked }))}
                      className="w-4 h-4 rounded accent-emerald-500"
                    />
                    Producto Activo
                  </label>
                )}
              </div>

              {!editProduct.is_combo && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-xs font-bold text-slate-300 block mb-1">
                      {editProduct.id ? 'Stock Actual' : 'Stock Inicial'}
                    </label>
                    <input
                      type="number"
                      min="0"
                      value={editProduct.stock ?? 0}
                      onChange={(e) => setEditProduct((p) => ({ ...p!, stock: Number(e.target.value) }))}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-bold text-slate-300 block mb-1">Alerta Mínimo</label>
                    <input
                      type="number"
                      min="0"
                      value={editProduct.min_stock_alert ?? 5}
                      onChange={(e) => setEditProduct((p) => ({ ...p!, min_stock_alert: Number(e.target.value) }))}
                      className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500"
                    />
                  </div>
                </div>
              )}

              {/* Foto del producto (Opcional) */}
              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-2">
                <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                  <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
                  Foto del Producto (Opcional)
                </label>
                <div className="flex items-start gap-3">
                  {editProduct.image_url && !modalImgError ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={editProduct.image_url}
                      alt="Vista previa"
                      referrerPolicy="no-referrer"
                      onError={() => setModalImgError(true)}
                      className="w-16 h-16 rounded-xl object-cover border border-slate-700 shrink-0 bg-slate-950"
                    />
                  ) : (
                    <div className="w-16 h-16 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                      <Wine className="w-6 h-6 text-slate-700" />
                    </div>
                  )}
                  <div className="flex-1 space-y-1.5 min-w-0">
                    <div className="flex flex-wrap gap-1.5 sm:gap-2 items-center">
                      <button
                        type="button"
                        onClick={() => setPhotoCamOpen(true)}
                        className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] sm:text-xs font-bold text-amber-300 flex items-center gap-1.5"
                      >
                        <Camera className="w-3.5 h-3.5" />
                        Tomar foto
                      </button>
                      <label className="cursor-pointer px-2.5 sm:px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] sm:text-xs font-bold text-slate-200 flex items-center gap-1.5">
                        <Upload className="w-3.5 h-3.5 text-amber-400" />
                        Subir imagen
                        <input
                          type="file"
                          accept="image/*"
                          className="hidden"
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setModalImgError(false);
                            try {
                              const compressed = await compressImageFile(file);
                              setEditProduct((p) => ({ ...p!, image_url: compressed }));
                            } catch (err) {
                              alert(err instanceof Error ? err.message : 'Error cargando imagen');
                            }
                          }}
                        />
                      </label>
                      {editProduct.image_url && (
                        <button
                          type="button"
                          onClick={() => {
                            setModalImgError(false);
                            setEditProduct((p) => ({ ...p!, image_url: null }));
                          }}
                          className="px-2 py-1.5 rounded-lg text-[11px] sm:text-xs text-rose-400 hover:bg-rose-950/40 font-semibold"
                        >
                          Quitar
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      inputMode="url"
                      value={editProduct.image_url?.startsWith('data:') ? '' : (editProduct.image_url ?? '')}
                      onChange={(e) => {
                        setModalImgError(false);
                        setEditProduct((p) => ({ ...p!, image_url: e.target.value.trim() || null }));
                      }}
                      placeholder="O pega URL directa de imagen (https://...)"
                      className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-200 outline-none focus:border-brand-500 font-mono"
                    />
                    {modalImgError && editProduct.image_url && (
                      <p className="text-[10px] text-rose-400 flex items-center gap-1">
                        <AlertCircle className="w-3 h-3 shrink-0" /> URL no accesible o protegida. Usa &quot;Subir imagen&quot; o pega enlace directo.
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Constructor de Combo */}
              {editProduct.is_combo && (
                <div className="bg-purple-950/20 border border-purple-500/30 rounded-xl p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-purple-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5" /> Productos incluidos en el Combo
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setComboComponents((prev) => [
                          ...prev,
                          { component_product_id: '', quantity_deducted: 1 },
                        ])
                      }
                      className="text-[11px] font-bold text-purple-300 hover:text-purple-200 bg-purple-900/40 px-2 py-1 rounded-lg"
                    >
                      + Agregar componente
                    </button>
                  </div>
                  {comboComponents.length === 0 ? (
                    <p className="text-[11px] text-slate-500">Agrega los productos que descuenta este combo al venderse.</p>
                  ) : (
                    <div className="space-y-2">
                      {comboComponents.map((comp, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <select
                            required
                            value={comp.component_product_id}
                            onChange={(e) => {
                              const val = e.target.value;
                              setComboComponents((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, component_product_id: val } : c))
                              );
                            }}
                            className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100 outline-none"
                          >
                            <option value="">Selecciona producto…</option>
                            {products
                              .filter((p) => !p.is_combo && p.id !== editProduct.id)
                              .map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.presentation})
                                </option>
                              ))}
                          </select>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            value={comp.quantity_deducted}
                            onChange={(e) => {
                              const qty = Number(e.target.value);
                              setComboComponents((prev) =>
                                prev.map((c, i) => (i === idx ? { ...c, quantity_deducted: qty } : c))
                              );
                            }}
                            className="w-16 bg-slate-950 border border-slate-700 rounded-lg px-2 py-1.5 text-xs font-mono text-center text-slate-100 outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setComboComponents((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-rose-400 hover:text-rose-300 p-1"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {errorMsg && (
                <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {errorMsg}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => { setModalOpen(false); setEditProduct(null); }}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-6 py-2 rounded-xl bg-brand-500 hover:bg-brand-400 text-slate-950 text-xs font-extrabold shadow-lg shadow-brand-500/20 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Guardar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Eliminar Producto */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-rose-700/40 w-full max-w-sm rounded-2xl shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-950/50 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h3 className="font-bold text-slate-100">Eliminar Producto</h3>
                <p className="text-xs text-slate-400 mt-1">
                  ¿Deseas eliminar <span className="font-bold text-rose-300">{deleteTarget.name}</span>?
                  Si ya tiene ventas registradas, se desactivará automáticamente para conservar reportes.
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
              >
                Cancelar
              </button>
              <button
                onClick={() => handleDeleteProduct('soft')}
                disabled={busy}
                className="px-3 py-2 rounded-xl bg-slate-800 text-amber-300 text-xs font-bold border border-slate-700"
              >
                Desactivar
              </button>
              <button
                onClick={() => handleDeleteProduct('hard')}
                disabled={busy}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black flex items-center gap-1.5"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Eliminar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Categoría */}
      {catModal && editCategory !== null && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-6 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm">
                {editCategory.id ? 'Editar Categoría' : 'Nueva Categoría'}
              </h3>
              <button onClick={() => { setCatModal(false); setEditCategory(null); }} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveCategory} className="p-5 space-y-4">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Nombre</label>
                <input
                  required
                  type="text"
                  value={editCategory.name ?? ''}
                  onChange={(e) => setEditCategory((c) => ({ ...c!, name: e.target.value }))}
                  placeholder="Ej: Cervezas / Whiskies / Cócteles"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Orden de visualización</label>
                <input
                  type="number"
                  min="0"
                  value={editCategory.display_order ?? 1}
                  onChange={(e) => setEditCategory((c) => ({ ...c!, display_order: Number(e.target.value) }))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none focus:border-brand-500"
                />
              </div>
              {errorMsg && (
                <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg">
                  {errorMsg}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => { setCatModal(false); setEditCategory(null); }}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 rounded-xl bg-brand-500 hover:bg-brand-400 text-slate-950 text-xs font-black flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Guardar
                </button>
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
              <button onClick={() => setAdjustOpen(false)} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAdjust} className="p-5 space-y-4">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Tipo de Movimiento</label>
                <select
                  value={adjustType}
                  onChange={(e) => setAdjustType(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
                >
                  <option value="purchase">Entrada por Compra (+)</option>
                  <option value="waste">Merma / Vencimiento (-)</option>
                  <option value="breakage">Rotura de Botella (-)</option>
                  <option value="internal_consumption">Consumo Interno (-)</option>
                  <option value="adjustment">Ajuste Inventario Físico (+)</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Cantidad</label>
                <input
                  required
                  type="number"
                  min="1"
                  value={adjustQty}
                  onChange={(e) => setAdjustQty(Number(e.target.value))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-bold font-mono text-slate-100 outline-none focus:border-brand-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Motivo (Auditable)</label>
                <textarea
                  required
                  rows={2}
                  value={adjustReason}
                  onChange={(e) => setAdjustReason(e.target.value)}
                  placeholder="Ej: Factura proveedor #4589 / rotura accidental"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1 border-t border-slate-800">
                <button type="button" onClick={() => setAdjustOpen(false)} className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black shadow-md shadow-amber-500/20 flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Confirmar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Modal Ver / Imprimir QR */}
      {qrProduct && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-xs rounded-2xl shadow-2xl overflow-hidden text-center">
            <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex justify-between items-center print:hidden">
              <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                <QrCode className="w-4 h-4 text-amber-400" />
                Código QR del Producto
              </h3>
              <button onClick={() => setQrProduct(null)} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div className="bg-white p-4 rounded-2xl inline-block mx-auto">
                <QRCodeSVG
                  value={buildProductQrValue(qrProduct)}
                  size={180}
                  level="M"
                />
              </div>
              <div>
                <p className="font-black text-base text-slate-100">{qrProduct.name}</p>
                <p className="text-xs text-slate-400">{qrProduct.presentation}</p>
                <p className="text-lg font-black font-mono text-amber-400 mt-1">
                  ${qrProduct.sale_price.toLocaleString('es-CO')}
                </p>
                {qrProduct.barcode && (
                  <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                    Cód: {qrProduct.barcode}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => window.print()}
                className="print:hidden w-full py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black flex items-center justify-center gap-2"
              >
                <Printer className="w-4 h-4" />
                Imprimir Etiqueta QR
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Escáner de cámara en inventario */}
      <QrBarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onSkipToManual={(capturedPhoto) => {
          setScannerOpen(false);
          setQuickRegisterPhoto(capturedPhoto ?? null);
          setQuickRegisterNotice(
            capturedPhoto
              ? 'Foto capturada. Completa los datos del producto (o ingresa el código y pulsa Buscar online).'
              : null
          );
          setQuickRegisterBarcode('__manual__');
        }}
        skipLabel="Registrar producto manualmente (sin escáner)"
        onScan={(decoded, capturedPhoto) => {
          setScannerOpen(false);
          const parsed = parseScannedCode(decoded, products);
          if (parsed.product) {
            openProductModal(parsed.product);
          } else {
            // Abrir modal de registro rápido con autofill comercial
            setQuickRegisterPhoto(capturedPhoto ?? null);
            setQuickRegisterNotice(null);
            setQuickRegisterBarcode(decoded);
          }
        }}
      />

      {/* Modal de alta rápida con autofill desde internet */}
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
          profile={profile ? { id: '', full_name: profile.full_name, role: profile.role } : null}
          onSuccess={async (newProduct) => {
            await fetchProducts();
            setQuickRegisterBarcode(null);
            setQuickRegisterPhoto(null);
            setQuickRegisterNotice(null);
            setToastMsg(`✓ "${newProduct.name}" registrado en inventario exitosamente.`);
            setTimeout(() => setToastMsg(null), 4000);
          }}
        />
      )}

      {/* Cámara en vivo para foto del producto */}
      <CameraPhotoCaptureModal
        open={photoCamOpen}
        onClose={() => setPhotoCamOpen(false)}
        onCapture={(dataUrl) => {
          setModalImgError(false);
          setEditProduct((p) => (p ? { ...p, image_url: dataUrl } : p));
        }}
      />

      {/* Toast flotante */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-emerald-500 text-slate-950 font-bold px-4 py-2.5 rounded-xl shadow-2xl flex items-center gap-2 text-xs border border-emerald-400">
          <Sparkles className="w-4 h-4" />
          <span>{toastMsg}</span>
        </div>
      )}
    </SidebarLayout>
  );
}
