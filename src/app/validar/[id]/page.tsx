'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import {
  CheckCircle2,
  Clock,
  Ban,
  AlertTriangle,
  Loader2,
  Wine,
  Receipt,
  MapPin,
  Phone,
  ShieldCheck,
} from 'lucide-react';

import {
  formatPaymentSummary,
  PaymentSplitItem,
} from '@/lib/paymentBreakdown';

interface VerifiedInvoice {
  found: boolean;
  error?: string;
  id?: string;
  invoice_number?: number | string;
  status?: string;
  paid?: boolean;
  table_or_reference?: string;
  payment_method?: string;
  payment_breakdown?: PaymentSplitItem[] | null;
  subtotal?: number;
  discount?: number;
  tip_amount?: number;
  total?: number;
  created_at?: string;
  completed_at?: string | null;
  items?: { name: string; quantity: number; subtotal: number }[];
  business?: {
    name?: string;
    subtitle?: string;
    nit?: string;
    address?: string;
    phones?: string;
    logo_url?: string;
  };
}

const fmt = (n?: number | null) =>
  `$${Math.round(Number(n ?? 0)).toLocaleString('es-CO')}`;

export default function ValidarFacturaPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<VerifiedInvoice | null>(null);

  useEffect(() => {
    if (!id) return;
    (async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/verify-invoice/${encodeURIComponent(id)}`, {
          cache: 'no-store',
        });
        const json = (await res.json()) as VerifiedInvoice;
        setData(json);
      } catch {
        setData({ found: false, error: 'No se pudo consultar el servidor.' });
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-6 gap-3">
        <Loader2 className="w-8 h-8 text-amber-400 animate-spin" />
        <p className="text-sm text-slate-400 font-semibold">Validando factura en el sistema…</p>
      </div>
    );
  }

  if (!data?.found) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-slate-900 border border-rose-500/40 rounded-2xl p-6 text-center space-y-3 shadow-2xl">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-950/60 border border-rose-500/40 flex items-center justify-center">
            <AlertTriangle className="w-8 h-8 text-rose-400" />
          </div>
          <h1 className="text-lg font-black text-rose-300">Factura no válida o no encontrada</h1>
          <p className="text-xs text-slate-400">
            {data?.error || 'Este código QR no corresponde a una factura activa en el sistema.'}
          </p>
        </div>
      </div>
    );
  }

  const isPaid = Boolean(data.paid);
  const isCancelled = ['anulada', 'cancelled'].includes(String(data.status));

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 py-6 px-3 sm:px-4 flex items-start sm:items-center justify-center">
      <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
        {/* Cabecera del Establecimiento */}
        <div className="bg-slate-950 px-5 py-4 border-b border-slate-800 text-center space-y-1.5">
          {data.business?.logo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={data.business.logo_url}
              alt={data.business.name || 'Logo'}
              className="max-h-16 max-w-[160px] mx-auto object-contain rounded-lg bg-white p-1"
            />
          ) : (
            <div className="w-11 h-11 mx-auto rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
              <Wine className="w-6 h-6 text-amber-400" />
            </div>
          )}
          <h1 className="text-base font-black text-amber-400 uppercase tracking-wide">
            {data.business?.name || 'ALCALDE LIQUOR BAR'}
          </h1>
          {data.business?.subtitle && (
            <p className="text-[11px] text-slate-400">{data.business.subtitle}</p>
          )}
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-slate-400 pt-1">
            {data.business?.nit && <span>NIT: {data.business.nit}</span>}
            {data.business?.address && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3 h-3 text-slate-500" />
                {data.business.address}
              </span>
            )}
            {data.business?.phones && (
              <span className="inline-flex items-center gap-1">
                <Phone className="w-3 h-3 text-slate-500" />
                {data.business.phones}
              </span>
            )}
          </div>
        </div>

        {/* Estado de Pago */}
        <div
          className={`px-5 py-4 border-b flex items-center gap-3 ${
            isPaid
              ? 'bg-emerald-950/50 border-emerald-700/50 text-emerald-200'
              : isCancelled
                ? 'bg-rose-950/50 border-rose-700/50 text-rose-200'
                : 'bg-amber-950/50 border-amber-700/50 text-amber-200'
          }`}
        >
          {isPaid ? (
            <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0" />
          ) : isCancelled ? (
            <Ban className="w-8 h-8 text-rose-400 shrink-0" />
          ) : (
            <Clock className="w-8 h-8 text-amber-400 shrink-0" />
          )}
          <div>
            <p className="text-sm font-black uppercase tracking-wide">
              {isPaid
                ? 'Factura Pagada y Verificada'
                : isCancelled
                  ? 'Factura Anulada'
                  : 'Cuenta Abierta — Pendiente de Pago'}
            </p>
            <p className="text-[11px] opacity-85 mt-0.5">
              {isPaid && data.completed_at
                ? `Pagada el ${new Date(data.completed_at).toLocaleString('es-CO')}`
                : `Emitida el ${data.created_at ? new Date(data.created_at).toLocaleString('es-CO') : '—'}`}
            </p>
          </div>
        </div>

        {/* Datos de Factura */}
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-2.5 text-xs bg-slate-950 border border-slate-800 rounded-xl p-3">
            <div>
              <p className="text-[10px] text-slate-500 uppercase font-bold">Factura N°</p>
              <p className="font-mono font-black text-amber-400 text-sm flex items-center gap-1">
                <Receipt className="w-3.5 h-3.5" />
                #{data.invoice_number}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-slate-500 uppercase font-bold">Mesa / Ref</p>
              <p className="font-bold text-slate-200 truncate">{data.table_or_reference || '—'}</p>
            </div>
            <div>
              <p className="text-[10px] text-slate-500 uppercase font-bold">Método de Pago</p>
              <p className="font-bold text-slate-200 uppercase">
                {isPaid
                  ? formatPaymentSummary({
                      payment_method: data.payment_method,
                      payment_breakdown: data.payment_breakdown,
                      total: data.total,
                    })
                  : 'Pendiente'}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-slate-500 uppercase font-bold">Estado</p>
              <p
                className={`font-black uppercase ${
                  isPaid ? 'text-emerald-400' : isCancelled ? 'text-rose-400' : 'text-amber-400'
                }`}
              >
                {isPaid ? 'Pagada' : isCancelled ? 'Anulada' : 'Pendiente'}
              </p>
            </div>
          </div>

          {/* Detalle de productos */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Detalle del Consumo
            </p>
            <div className="bg-slate-950 border border-slate-800 rounded-xl divide-y divide-slate-800/70">
              {(data.items ?? []).length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">Sin ítems registrados.</p>
              ) : (
                data.items!.map((it, idx) => (
                  <div key={idx} className="px-3 py-2 flex items-center justify-between text-xs gap-2">
                    <span className="text-slate-200">
                      <strong className="text-amber-300">{it.quantity}×</strong> {it.name}
                    </span>
                    <span className="font-mono font-bold text-slate-100 shrink-0">
                      {fmt(it.subtotal)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Totales */}
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-1 text-xs">
            <div className="flex justify-between text-slate-400">
              <span>Subtotal:</span>
              <span className="font-mono">{fmt(data.subtotal)}</span>
            </div>
            {(data.discount ?? 0) > 0 && (
              <div className="flex justify-between text-rose-400">
                <span>Descuento:</span>
                <span className="font-mono">-{fmt(data.discount)}</span>
              </div>
            )}
            {(data.tip_amount ?? 0) > 0 && (
              <div className="flex justify-between text-sky-300">
                <span>Propina:</span>
                <span className="font-mono">+{fmt(data.tip_amount)}</span>
              </div>
            )}
            <div className="flex justify-between items-center pt-2 border-t border-slate-800 text-base font-black text-amber-400">
              <span>TOTAL:</span>
              <span className="font-mono">{fmt(data.total)}</span>
            </div>
          </div>

          <div className="flex items-center justify-center gap-1.5 text-[10px] text-slate-500 pt-1">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            Comprobante verificado digitalmente en tiempo real
          </div>
        </div>
      </div>
    </div>
  );
}
