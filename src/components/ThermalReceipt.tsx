'use client';

import React from 'react';
import { ReceiptData } from '@/lib/printer';

interface Props {
  data: ReceiptData | null;
}

const fmt = (n: number) =>
  `$${Number(n ?? 0).toLocaleString('es-CO')}`;

/**
 * Tirilla térmica HTML — oculta en pantalla, visible solo al imprimir.
 * Ancho 76 mm (formato 80 mm con margen 2 mm cada lado).
 * Se usa como respaldo cuando el agente ESC/POS local no está activo.
 */
export function ThermalReceipt({ data }: Props) {
  if (!data) return null;

  return (
    <div className="hidden print:block w-[76mm] mx-auto text-black font-mono text-xs leading-tight p-1">

      {/* Encabezado */}
      <div className="text-center border-b border-dashed border-black pb-2 mb-2">
        <h1 className="text-base font-bold uppercase tracking-wide">AlcaldeLiquorBar</h1>
        <p className="text-[11px]">Licorera y Barra — Sede Principal</p>
        <p className="text-[11px] mt-1 font-semibold">
          {data.is_pre_cuenta
            ? `PRE-CUENTA MESA · Comanda(s): ${data.invoice_number}`
            : `Factura N°: ${data.invoice_number}`}
        </p>
        <p className="text-[11px]">{data.date}</p>
        <p className="text-[11px]">
          Atendió: {data.cashier} &nbsp;|&nbsp; {data.reference}
        </p>
      </div>

      {/* Ítems */}
      <div className="border-b border-dashed border-black pb-2 mb-2 space-y-0.5">
        {data.items.map((item, idx) => (
          <div key={idx} className="flex justify-between gap-1">
            <span className="truncate">
              {item.quantity}× {item.name.slice(0, 20)}
            </span>
            <span className="shrink-0">{fmt(item.subtotal)}</span>
          </div>
        ))}
      </div>

      {/* Totales */}
      <div className="space-y-0.5 text-right mb-2">
        <p>Subtotal: {fmt(data.subtotal)}</p>
        {data.discount > 0 && <p>Descuento: -{fmt(data.discount)}</p>}
        {(data.tip ?? 0) > 0 ? (
          <p>Propina voluntaria: +{fmt(data.tip ?? 0)}</p>
        ) : data.is_pre_cuenta ? (
          <>
            <p className="text-[11px] text-slate-600">Propina sugerida (5%): +{fmt(Math.round(data.subtotal * 0.05))}</p>
            <p className="text-[11px] font-bold">Total con propina (5%): {fmt(data.subtotal + Math.round(data.subtotal * 0.05))}</p>
          </>
        ) : null}
        <p className="text-sm font-bold border-t border-black pt-1 mt-1">
          TOTAL: {fmt(data.total)}
        </p>
      </div>

      {/* Pago */}
      <div className="border-t border-dashed border-black pt-2 mb-3 space-y-0.5">
        {data.is_pre_cuenta ? (
          <p className="font-semibold text-center">CUENTA ABIERTA — PENDIENTE DE COBRO</p>
        ) : (
          <>
            <p>Método: {data.payment_method.toUpperCase()}</p>
            {data.cash_received != null && (
              <>
                <p>Recibido: {fmt(data.cash_received)}</p>
                <p>Cambio:   {fmt(data.change_given ?? 0)}</p>
              </>
            )}
          </>
        )}
      </div>

      {/* Pie */}
      <div className="text-center space-y-1">
        <p className="font-semibold">¡Gracias por su compra!</p>
        <p className="text-[10px]">
          Prohibido el expendio de bebidas alcohólicas<br />a menores de 18 años — Ley 124 de 1994
        </p>
      </div>
    </div>
  );
}
