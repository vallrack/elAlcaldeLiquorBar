'use client';

import { useEffect, useState } from 'react';
import { ScannableProduct } from '@/lib/qrPayload';
import { X, Wine, Plus, Minus, ShoppingBag, PackageCheck, Edit3 } from 'lucide-react';

interface ScannedProductModalProps {
  product: ScannableProduct | null;
  initialPrice?: number;
  scannedRaw?: string;
  onClose: () => void;
  onConfirmAdd: (product: ScannableProduct, quantity: number, customPrice: number) => void;
}

/**
 * Muestra toda la información del producto escaneado (foto, precio, stock, presentación)
 * y permite ajustar cantidad o cambiar el precio manualmente antes de agregarlo al pedido.
 */
export function ScannedProductModal({
  product,
  initialPrice,
  scannedRaw,
  onClose,
  onConfirmAdd,
}: ScannedProductModalProps) {
  const [qty, setQty] = useState(1);
  const [price, setPrice] = useState('');

  useEffect(() => {
    if (product) {
      setQty(1);
      setPrice(String(initialPrice ?? product.sale_price ?? 0));
    }
  }, [product, initialPrice]);

  if (!product) return null;

  const numericPrice = Math.max(0, Number(price || 0));
  const outOfStock = !product.is_combo && product.stock <= 0;

  return (
    <div className="fixed inset-0 z-[75] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
            <PackageCheck className="w-4 h-4" />
            Producto Escaneado
          </span>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-100 p-1">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Imagen + Info */}
        <div className="p-5 space-y-4">
          <div className="flex gap-4 items-center">
            {product.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={product.image_url}
                alt={product.name}
                className="w-20 h-20 rounded-xl object-cover border border-slate-700 shrink-0 bg-slate-950"
              />
            ) : (
              <div className="w-20 h-20 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center shrink-0">
                <Wine className="w-8 h-8 text-amber-400/50" />
              </div>
            )}

            <div className="min-w-0 flex-1 space-y-1">
              <h3 className="font-black text-base text-slate-100 leading-tight">
                {product.name}
              </h3>
              <p className="text-xs text-slate-400">
                {product.presentation ?? 'Sin presentación'}
                {product.category_name ? ` · ${product.category_name}` : ''}
              </p>
              <div className="flex items-center gap-2 flex-wrap pt-0.5">
                {product.barcode && (
                  <span className="text-[10px] font-mono bg-slate-950 border border-slate-800 px-2 py-0.5 rounded text-slate-400">
                    {product.barcode}
                  </span>
                )}
                <span
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    product.is_combo
                      ? 'bg-purple-950/60 text-purple-300'
                      : outOfStock
                      ? 'bg-rose-950/60 text-rose-400'
                      : 'bg-emerald-950/60 text-emerald-300'
                  }`}
                >
                  {product.is_combo ? 'Combo' : `Stock: ${product.stock}`}
                </span>
              </div>
            </div>
          </div>

          {scannedRaw && scannedRaw !== product.barcode && (
            <p className="text-[10px] text-slate-500 font-mono truncate bg-slate-950/60 px-2.5 py-1 rounded">
              QR: {scannedRaw}
            </p>
          )}

          {/* Precio (editable manualmente) + Cantidad */}
          <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-800">
            <div>
              <label className="text-[11px] font-bold text-slate-400 flex items-center gap-1 mb-1">
                <Edit3 className="w-3 h-3 text-amber-400" />
                Precio Unitario (COP)
              </label>
              <input
                type="number"
                min="0"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 focus:border-brand-500 rounded-xl px-3 py-2 text-sm font-mono font-bold text-amber-400 outline-none"
              />
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">
                Cantidad
              </label>
              <div className="flex items-center justify-between bg-slate-950 border border-slate-700 rounded-xl p-1">
                <button
                  type="button"
                  onClick={() => setQty((q) => Math.max(1, q - 1))}
                  className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="font-mono font-black text-base text-slate-100">{qty}</span>
                <button
                  type="button"
                  onClick={() => setQty((q) => q + 1)}
                  className="w-8 h-8 flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between bg-slate-950 rounded-xl px-4 py-2.5">
            <span className="text-xs font-bold text-slate-400">Subtotal ítem:</span>
            <span className="text-lg font-black font-mono text-amber-400">
              ${(numericPrice * qty).toLocaleString('es-CO')}
            </span>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-3 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold hover:bg-slate-800"
            >
              Cerrar
            </button>
            <button
              type="button"
              disabled={outOfStock}
              onClick={() => onConfirmAdd(product, qty, numericPrice)}
              className="flex-1 py-3 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 text-xs font-black flex items-center justify-center gap-2 disabled:opacity-40 shadow-lg shadow-brand-500/20"
            >
              <ShoppingBag className="w-4 h-4" />
              {outOfStock ? 'Sin Existencias' : 'Agregar al Pedido'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
