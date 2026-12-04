'use client';

import React, { useEffect, useState } from 'react';
import { ReceiptData } from '@/lib/printer';
import {
  PaperWidth,
  getPaperMetrics,
  loadPrinterSettings,
} from '@/lib/printerSettings';

interface Props {
  data: ReceiptData | null;
}

const fmt = (n: number) =>
  `$${Number(n ?? 0).toLocaleString('es-CO')}`;

/**
 * Tirilla térmica HTML — oculta en pantalla, visible solo al imprimir.
 * Se adapta automáticamente a rollos de 58mm (48mm útil) u 80mm (72mm útil).
 */
export function ThermalReceipt({ data }: Props) {
  const [paperWidth, setPaperWidth] = useState<PaperWidth>('58mm');

  useEffect(() => {
    const sync = () => setPaperWidth(loadPrinterSettings().paperWidth);
    sync();
    window.addEventListener('alb-printer-settings-changed', sync);
    return () => window.removeEventListener('alb-printer-settings-changed', sync);
  }, []);

  if (!data) return null;

  const metrics = getPaperMetrics(paperWidth);

  return (
    <div
      style={{ width: `${metrics.printableMm}mm`, maxWidth: `${metrics.printableMm}mm` }}
      className="hidden print:block mx-auto text-black font-mono text-[11px] leading-tight p-1"
    >
      {/* Encabezado */}
      <div className="text-center border-b border-dashed border-black pb-2 mb-2">
        <h1 className="text-sm font-bold uppercase tracking-wide">AlcaldeLiquorBar</h1>
        <p className="text-[10px]">Licorera y Barra — Sede Principal</p>
        <p className="text-[10px] mt-1 font-semibold">
          {data.is_pre_cuenta
            ? `PRE-CUENTA · ${data.reference}`
            : `Factura N°: ${data.invoice_number}`}
        </p>
        <p className="text-[10px]">{data.date}</p>
        <p className="text-[10px]">
          Atendió: {data.cashier} | {data.reference}
        </p>
      </div>

      {/* Ítems */}
      <div className="border-b border-dashed border-black pb-2 mb-2 space-y-0.5">
        {data.items.map((item, idx) => (
          <div key={idx} className="flex justify-between gap-1 text-[10px]">
            <span className="break-words">
              {item.quantity}× {item.name}
            </span>
            <span className="shrink-0 font-semibold">{fmt(item.subtotal)}</span>
          </div>
        ))}
      </div>

      {/* Totales */}
      <div className="space-y-0.5 text-right mb-2 text-[10px]">
        <p>Subtotal: {fmt(data.subtotal)}</p>
        {data.discount > 0 && <p>Descuento: -{fmt(data.discount)}</p>}
        {(data.tip ?? 0) > 0 ? (
          <p>Propina voluntaria: +{fmt(data.tip ?? 0)}</p>
        ) : data.is_pre_cuenta ? (
          <>
            <p>Propina sugerida (5%): +{fmt(Math.round(data.subtotal * 0.05))}</p>
            <p className="font-bold">
              Total con propina (5%): {fmt(data.subtotal + Math.round(data.subtotal * 0.05))}
            </p>
          </>
        ) : null}
        <p className="text-xs font-bold border-t border-black pt-1 mt-1">
          TOTAL: {fmt(data.total)}
        </p>
      </div>

      {/* Pago */}
      <div className="border-t border-dashed border-black pt-2 mb-2 space-y-0.5 text-[10px]">
        {data.is_pre_cuenta ? (
          <p className="font-semibold text-center">CUENTA ABIERTA — PENDIENTE</p>
        ) : (
          <>
            <p>Método: {data.payment_method.toUpperCase()}</p>
            {data.cash_received != null && (
              <>
                <p>Recibido: {fmt(data.cash_received)}</p>
                <p>Cambio: {fmt(data.change_given ?? 0)}</p>
              </>
            )}
          </>
        )}
      </div>

      {/* Pie */}
      <div className="text-center space-y-1 text-[9px]">
        <p className="font-semibold">¡Gracias por su compra!</p>
        <p>
          Prohibido el expendio de bebidas alcohólicas a menores de 18 años — Ley 124 de 1994
        </p>
      </div>
    </div>
  );
}
