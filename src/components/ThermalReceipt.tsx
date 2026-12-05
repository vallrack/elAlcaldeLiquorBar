'use client';

import React, { useEffect, useState } from 'react';
import { ReceiptData } from '@/lib/printer';
import { PAYMENT_METHOD_LABELS } from '@/lib/paymentBreakdown';
import {
  PaperWidth,
  getPaperMetrics,
  loadPrinterSettings,
} from '@/lib/printerSettings';
import {
  DEFAULT_RECEIPT_SETTINGS,
  ReceiptBrandingSettings,
  buildReceiptVerifyUrl,
  loadCachedReceiptSettings,
} from '@/lib/receiptSettings';
import { QRCodeSVG } from 'qrcode.react';

interface Props {
  data: ReceiptData | null;
}

const fmt = (n: number) =>
  `$${Number(n ?? 0).toLocaleString('es-CO')}`;

/**
 * Tirilla térmica HTML — oculta en pantalla, visible solo al imprimir.
 * Se adapta automáticamente a rollos de 58mm (48mm útil) u 80mm (72mm útil),
 * incluyendo logo, dirección, teléfonos y QR de validación de pago.
 */
export function ThermalReceipt({ data }: Props) {
  const [paperWidth, setPaperWidth] = useState<PaperWidth>('58mm');
  const [branding, setBranding] = useState<ReceiptBrandingSettings>(DEFAULT_RECEIPT_SETTINGS);

  useEffect(() => {
    const syncPrinter = () => setPaperWidth(loadPrinterSettings().paperWidth);
    const syncReceipt = () => setBranding(loadCachedReceiptSettings());
    syncPrinter();
    syncReceipt();
    window.addEventListener('alb-printer-settings-changed', syncPrinter);
    window.addEventListener('alb-receipt-settings-changed', syncReceipt);
    return () => {
      window.removeEventListener('alb-printer-settings-changed', syncPrinter);
      window.removeEventListener('alb-receipt-settings-changed', syncReceipt);
    };
  }, []);

  if (!data) return null;

  const metrics = getPaperMetrics(paperWidth);
  const verifyUrl =
    branding.show_qr && data.sale_id
      ? buildReceiptVerifyUrl(data.sale_id, branding)
      : null;

  return (
    <div
      style={{ width: `${metrics.printableMm}mm`, maxWidth: `${metrics.printableMm}mm` }}
      className="hidden print:block mx-auto text-black font-mono text-[11px] leading-tight p-1"
    >
      {/* Encabezado */}
      <div className="text-center border-b border-dashed border-black pb-2 mb-2">
        {branding.logo_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={branding.logo_url}
            alt="Logo"
            className="max-h-14 max-w-[34mm] mx-auto object-contain grayscale contrast-125 mb-1"
          />
        )}
        <h1 className="text-sm font-bold uppercase tracking-wide">
          {branding.business_name || 'AlcaldeLiquorBar'}
        </h1>
        {branding.business_subtitle && <p className="text-[10px]">{branding.business_subtitle}</p>}
        {branding.nit && <p className="text-[10px]">NIT: {branding.nit}</p>}
        {branding.address && <p className="text-[10px]">{branding.address}</p>}
        {branding.phones && <p className="text-[10px]">Tel: {branding.phones}</p>}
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
            <p>Propina opcional (5%): +{fmt(Math.round(data.subtotal * 0.05))}</p>
            <p className="font-bold">
              Total c/propina opcional (5%): {fmt(data.subtotal + Math.round(data.subtotal * 0.05))}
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
            {data.payment_method.toLowerCase() === 'mixto' &&
              Array.isArray(data.payment_breakdown) &&
              data.payment_breakdown.map((p, i) => (
                <p key={i}>
                  · {PAYMENT_METHOD_LABELS[p.method.toLowerCase()] ?? p.method}: {fmt(p.amount)}
                </p>
              ))}
            {data.cash_received != null && (
              <>
                <p>Recibido: {fmt(data.cash_received)}</p>
                <p>Cambio: {fmt(data.change_given ?? 0)}</p>
              </>
            )}
          </>
        )}
      </div>

      {/* QR de validación */}
      {verifyUrl && (
        <div className="border-t border-dashed border-black pt-2 mb-2 text-center space-y-1">
          <div className="inline-block bg-white p-1">
            <QRCodeSVG value={verifyUrl} size={82} level="M" />
          </div>
          <p className="text-[9px] font-bold">Escanea para validar estado de pago</p>
        </div>
      )}

      {/* Pie */}
      <div className="text-center space-y-1 text-[9px]">
        <p className="font-semibold">{branding.footer_message || '¡Gracias por su compra!'}</p>
        {branding.legal_note && <p>{branding.legal_note}</p>}
      </div>
    </div>
  );
}
