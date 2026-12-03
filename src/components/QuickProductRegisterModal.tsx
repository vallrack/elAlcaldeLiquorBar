'use client';

import { useEffect, useState, useCallback } from 'react';
import {
  X,
  Search,
  Loader2,
  CheckCircle2,
  Wine,
  ImagePlus,
  PackagePlus,
  AlertCircle,
  Upload,
  Trash2,
  Camera,
} from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import { CameraPhotoCaptureModal } from '@/components/CameraPhotoCaptureModal';

// Comprimir imagen seleccionada a JPEG base64 (máx 400px, calidad 78%)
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
        if (!ctx) { resolve(String(reader.result)); return; }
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

export interface QuickRegisteredProduct {
  id: string;
  barcode: string | null;
  name: string;
  presentation: string | null;
  cost_price: number;
  sale_price: number;
  stock: number;
  is_combo: boolean;
  active: boolean;
  image_url: string | null;
  category_id: string | null;
  category_name?: string;
}

interface CategoryOption {
  id: string;
  name: string;
}

interface QuickProductRegisterModalProps {
  open: boolean;
  initialBarcode: string;
  initialImageUrl?: string | null;
  initialNotice?: string | null;
  onClose: () => void;
  onSuccess: (newProduct: QuickRegisteredProduct) => void;
  title?: string;
  profile?: { id: string; full_name?: string; role?: string } | null;
}

export function QuickProductRegisterModal({
  open,
  initialBarcode,
  initialImageUrl = null,
  initialNotice = null,
  onClose,
  onSuccess,
  title = 'Registrar Producto al Inventario',
  profile,
}: QuickProductRegisterModalProps) {
  const [barcode, setBarcode] = useState(initialBarcode);
  const [name, setName] = useState('');
  const [presentation, setPresentation] = useState('750ml');
  const [costPrice, setCostPrice] = useState<string>('0');
  const [salePrice, setSalePrice] = useState<string>('0');
  const [stock, setStock] = useState<string>('1');
  const [minStockAlert, setMinStockAlert] = useState<string>('5');
  const [categoryId, setCategoryId] = useState<string>('');
  const [imageUrl, setImageUrl] = useState<string | null>(null);

  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [searchingOnline, setSearchingOnline] = useState(false);
  const [onlineStatus, setOnlineStatus] = useState<'idle' | 'found' | 'not_found'>('idle');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);
  const [compressingImg, setCompressingImg] = useState(false);
  const [photoCamOpen, setPhotoCamOpen] = useState(false);

  // Cargar categorías disponibles
  useEffect(() => {
    if (!open) return;
    (async () => {
      try {
        const { data } = await supabase
          .from('categories')
          .select('id, name')
          .order('display_order', { ascending: true });
        if (data) setCategories(data);
      } catch {
        // noop
      }
    })();
  }, [open]);

  // Consulta automática a internet del código de barras
  const queryBarcodeOnline = useCallback(async (codeToQuery: string) => {
    const cleanCode = codeToQuery.trim();
    if (!cleanCode) return;

    setSearchingOnline(true);
    setErrorMsg(null);
    setOnlineStatus('idle');

    try {
      const res = await fetch(`/api/barcode-lookup?barcode=${encodeURIComponent(cleanCode)}`);
      if (res.ok) {
        const data = await res.json();
        if (data.found) {
          if (data.name) setName(data.name);
          if (data.presentation) setPresentation(data.presentation);
          if (data.imageUrl) setImageUrl((prev) => prev || data.imageUrl);
          setOnlineStatus('found');
          return;
        }
      }
      setOnlineStatus('not_found');
    } catch {
      setOnlineStatus('not_found');
    } finally {
      setSearchingOnline(false);
    }
  }, []);

  // Reiniciar formulario al abrir
  useEffect(() => {
    if (!open) return;
    setBarcode(initialBarcode);
    setName('');
    setPresentation('750ml');
    setCostPrice('0');
    setSalePrice('0');
    setStock('1');
    setMinStockAlert('5');
    setCategoryId('');
    setImageUrl(initialImageUrl ?? null);
    setErrorMsg(null);
    setImgError(false);

    if (initialBarcode.trim()) {
      queryBarcodeOnline(initialBarcode.trim());
    } else {
      setOnlineStatus('idle');
    }
  }, [open, initialBarcode, initialImageUrl, queryBarcodeOnline]);

  if (!open) return null;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    const cleanName = name.trim();
    if (!cleanName) {
      setErrorMsg('Ingresa el nombre del producto.');
      return;
    }

    const nCost = Number(costPrice) || 0;
    const nSale = Number(salePrice) || 0;
    const nStock = Number(stock) || 0;
    const nMinAlert = Number(minStockAlert) || 5;

    if (nSale <= 0) {
      setErrorMsg('Ingresa un precio de venta mayor a $0.');
      return;
    }

    setSaving(true);
    try {
      const finalBarcode = barcode.trim() || String(Date.now()).slice(-8);

      const { data: inserted, error: insertErr } = await supabase
        .from('products')
        .insert({
          barcode: finalBarcode,
          name: cleanName,
          presentation: presentation.trim() || '750ml',
          cost_price: nCost,
          sale_price: nSale,
          stock: nStock,
          stock_current: nStock,
          min_stock_alert: nMinAlert,
          is_combo: false,
          active: true,
          is_active: true,
          image_url: imageUrl?.trim() || null,
          category_id: categoryId || null,
        })
        .select('*, categories(name)')
        .single();

      if (insertErr) throw insertErr;

      // Registrar movimiento inicial en Kardex si tiene stock inicial
      if (nStock > 0) {
        try {
          await supabase.from('stock_movements').insert({
            product_id: inserted.id,
            type: 'purchase',
            quantity: nStock,
            stock_before: 0,
            stock_after: nStock,
            reason: 'Stock inicial (alta rápida en inventario)',
            user_id: profile?.id ?? null,
          });
        } catch {
          // No bloquear si el kardex falla
        }
      }

      // Auditoría de creación
      try {
        await supabase.from('audit_logs').insert({
          user_id: profile?.id ?? null,
          action: 'CREATE_PRODUCT_FROM_SCAN',
          entity: 'products',
          target_entity: 'products',
          target_id: inserted.id,
          details: {
            barcode: finalBarcode,
            name: cleanName,
            cost_price: nCost,
            sale_price: nSale,
            stock: nStock,
            actor_name: profile?.full_name || 'Usuario',
            role: profile?.role || 'staff',
          },
          reason: 'Alta rápida en inventario mediante escaneo de código de barras',
        });
      } catch {
        // No bloquear si la auditoría falla
      }

      const formattedProduct: QuickRegisteredProduct = {
        id: inserted.id,
        barcode: inserted.barcode,
        name: inserted.name,
        presentation: inserted.presentation,
        cost_price: Number(inserted.cost_price || 0),
        sale_price: Number(inserted.sale_price || 0),
        stock: Number(inserted.stock || 0),
        is_combo: Boolean(inserted.is_combo),
        active: Boolean(inserted.active),
        image_url: inserted.image_url,
        category_id: inserted.category_id,
        category_name: inserted.categories?.name,
      };

      onSuccess(formattedProduct);
      onClose();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo guardar el producto');
    } finally {
      setSaving(false);
    }
  }

  async function handleImageFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setCompressingImg(true);
    setImgError(false);
    try {
      const compressed = await compressImageFile(file);
      setImageUrl(compressed);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Error cargando imagen');
    } finally {
      setCompressingImg(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden max-h-[94dvh] flex flex-col">
        {/* Cabecera */}
        <div className="px-4 sm:px-5 py-3 bg-slate-950 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <PackagePlus className="w-5 h-5 text-amber-400 shrink-0" />
            <h3 className="font-bold text-xs sm:text-sm text-slate-100 truncate">{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-100 p-1 rounded-lg shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Indicador de estado de búsqueda comercial */}
        <div className="px-4 sm:px-5 py-2.5 bg-slate-950/70 border-b border-slate-800/80 flex items-center justify-between text-xs shrink-0">
          {searchingOnline ? (
            <div className="flex items-center gap-2 text-amber-400 font-semibold animate-pulse">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>Buscando información comercial del código en internet…</span>
            </div>
          ) : onlineStatus === 'found' ? (
            <div className="flex items-center gap-2 text-emerald-400 font-semibold">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>¡Producto encontrado! Datos autocompletados.</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-slate-400">
              <AlertCircle className="w-4 h-4 text-amber-400/80 shrink-0" />
              <span>
                {initialNotice || 'Completa los datos, precios e imagen para ingresar al inventario:'}
              </span>
            </div>
          )}
        </div>

        {/* Formulario con scroll */}
        <form onSubmit={handleSave} className="p-4 sm:p-5 space-y-3.5 sm:space-y-4 overflow-y-auto flex-1">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-950/50 border border-rose-500/40 text-rose-300 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Código de barras y botón buscar */}
          <div>
            <label className="text-xs font-bold text-slate-300 block mb-1">
              Código de Barras (opcional)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="Ej: 7702004001234 (auto si vacío)"
                className="flex-1 min-w-0 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-amber-300 outline-none focus:border-brand-500 font-bold"
              />
              <button
                type="button"
                disabled={searchingOnline || !barcode.trim()}
                onClick={() => queryBarcodeOnline(barcode)}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-50 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 shrink-0"
                title="Consultar datos del código en internet"
              >
                {searchingOnline ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span className="hidden xs:inline sm:inline">Buscar online</span>
              </button>
            </div>
          </div>

          {/* Nombre del producto */}
          <div>
            <label className="text-xs font-bold text-slate-300 block mb-1">
              Nombre del Producto <span className="text-rose-400">*</span>
            </label>
            <input
              required
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ej: Cerveza Corona Extra / Whisky Old Parr 12 Años"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500 font-semibold"
            />
          </div>

          {/* Presentación y Categoría */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">Presentación</label>
              <input
                type="text"
                value={presentation}
                onChange={(e) => setPresentation(e.target.value)}
                placeholder="750ml, 330ml, Lata..."
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">Categoría</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500"
              >
                <option value="">Sin categoría asignada</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Precios: Compra (Costo) y Venta */}
          <div className="grid grid-cols-2 gap-3 p-3 bg-slate-950/80 rounded-xl border border-slate-800">
            <div>
              <label className="text-xs font-bold text-slate-400 block mb-1">
                Precio de Compra (Costo $)
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 text-xs font-mono">
                  $
                </span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={costPrice}
                  onChange={(e) => setCostPrice(e.target.value)}
                  placeholder="0"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg pl-7 pr-3 py-2 text-xs font-mono text-slate-200 outline-none focus:border-brand-500"
                />
              </div>
              <span className="text-[10px] text-slate-500 mt-0.5 block">Lo que te costó comprarla</span>
            </div>

            <div>
              <label className="text-xs font-bold text-amber-400 block mb-1">
                Precio de Venta ($) <span className="text-rose-400">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-amber-500 text-xs font-mono font-bold">
                  $
                </span>
                <input
                  required
                  type="number"
                  min="1"
                  step="1"
                  value={salePrice}
                  onChange={(e) => setSalePrice(e.target.value)}
                  placeholder="0"
                  className="w-full bg-slate-900 border border-amber-500/50 rounded-lg pl-7 pr-3 py-2 text-xs font-mono text-amber-300 font-bold outline-none focus:border-brand-500"
                />
              </div>
              <span className="text-[10px] text-slate-500 mt-0.5 block">Precio al cliente en el bar</span>
            </div>
          </div>

          {/* Cantidad Comprada / Stock Inicial */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">
                Cantidad Comprada / Stock
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={stock}
                onChange={(e) => setStock(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-emerald-400 font-bold outline-none focus:border-brand-500"
              />
              <span className="text-[10px] text-slate-500 mt-0.5 block">Unidades a ingresar ahora</span>
            </div>
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">Alerta Mínima</label>
              <input
                type="number"
                min="0"
                step="1"
                value={minStockAlert}
                onChange={(e) => setMinStockAlert(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-slate-200 outline-none focus:border-brand-500"
              />
              <span className="text-[10px] text-slate-500 mt-0.5 block">Aviso cuando queden pocas</span>
            </div>
          </div>

          {/* Foto del Producto (Cámara, PC/Celular o URL) */}
          <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 space-y-2.5">
            <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
              Foto del Producto (Opcional)
            </label>
            <div className="flex items-start gap-3">
              {/* Preview */}
              {imageUrl && !imgError ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={imageUrl}
                  alt="Vista previa"
                  referrerPolicy="no-referrer"
                  onError={() => setImgError(true)}
                  className="w-16 h-16 rounded-xl object-cover border border-slate-700 bg-slate-950 shrink-0"
                />
              ) : (
                <div className="w-16 h-16 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                  <Wine className="w-6 h-6 text-slate-700" />
                </div>
              )}

              <div className="flex-1 space-y-2 min-w-0">
                <div className="flex flex-wrap gap-1.5 sm:gap-2 items-center">
                  <button
                    type="button"
                    onClick={() => setPhotoCamOpen(true)}
                    disabled={compressingImg}
                    className="px-2.5 sm:px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] sm:text-xs font-bold text-amber-300 flex items-center gap-1.5"
                  >
                    <Camera className="w-3.5 h-3.5 shrink-0" />
                    <span>Tomar foto</span>
                  </button>
                  <label className="cursor-pointer px-2.5 sm:px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] sm:text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    {compressingImg ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400 shrink-0" />
                    ) : (
                      <Upload className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    )}
                    <span>{compressingImg ? 'Cargando…' : 'Subir imagen'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      disabled={compressingImg}
                      onChange={handleImageFileChange}
                    />
                  </label>
                  {imageUrl && (
                    <button
                      type="button"
                      onClick={() => { setImageUrl(null); setImgError(false); }}
                      className="px-2 py-1.5 rounded-lg text-[11px] sm:text-xs text-rose-400 hover:bg-rose-950/40 font-semibold flex items-center gap-1"
                    >
                      <Trash2 className="w-3 h-3" /> Quitar
                    </button>
                  )}
                </div>

                {/* Campo URL alternativo */}
                <input
                  type="text"
                  inputMode="url"
                  value={imageUrl?.startsWith('data:') ? '' : (imageUrl ?? '')}
                  onChange={(e) => {
                    setImgError(false);
                    const val = e.target.value.trim();
                    setImageUrl(val || null);
                  }}
                  placeholder="O pega URL directa de la imagen (https://...)"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-200 outline-none focus:border-brand-500 font-mono"
                />
                {imgError && imageUrl && (
                  <p className="text-[10px] text-rose-400 flex items-center gap-1">
                    <AlertCircle className="w-3 h-3 shrink-0" /> URL no accesible o protegida. Usa &quot;Subir imagen&quot; o pega enlace directo a .jpg/.png.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Botones de acción al final */}
          <div className="pt-2 flex items-center justify-end gap-3 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 font-black text-xs flex items-center gap-2 shadow-lg shadow-amber-500/20 active:scale-95 transition disabled:opacity-50"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Guardando en Inventario…
                </>
              ) : (
                <>
                  <PackagePlus className="w-4 h-4 stroke-[2.5]" />
                  Guardar en Inventario
                </>
              )}
            </button>
          </div>
        </form>
      </div>

      <CameraPhotoCaptureModal
        open={photoCamOpen}
        onClose={() => setPhotoCamOpen(false)}
        onCapture={(dataUrl) => {
          setImgError(false);
          setImageUrl(dataUrl);
        }}
      />
    </div>
  );
}
