export interface PaymentSplitItem {
  method: string;
  amount: number;
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  efectivo: 'Efectivo',
  nequi: 'Nequi',
  daviplata: 'Daviplata',
  bancolombia: 'Bancolombia',
  tarjeta: 'Datáfono',
  fiado: 'Fiado',
  mixto: 'Mixto',
};

export interface SalePaymentInput {
  payment_method?: string | null;
  payment_breakdown?: PaymentSplitItem[] | null;
  total?: number | null;
  subtotal?: number | null;
}

/**
 * Normaliza y descompone cualquier venta (simple o mixta) en sus montos por método real.
 * Si una venta fue cobrada como 'mixto' ($50.000 Efectivo + $80.000 Nequi), cada método
 * recibe exactamente su fracción para que arqueos de caja, reportes y Excel cuadren al centavo.
 */
export function expandSalePayments(sale: SalePaymentInput): PaymentSplitItem[] {
  const totalAmount = Number(sale.total ?? sale.subtotal ?? 0);
  const method = String(sale.payment_method ?? 'efectivo').toLowerCase();
  const rawBreakdown = Array.isArray(sale.payment_breakdown) ? sale.payment_breakdown : null;

  if (method === 'mixto' && rawBreakdown && rawBreakdown.length > 0) {
    const clean = rawBreakdown
      .map((item) => ({
        method: String(item.method ?? 'efectivo').toLowerCase(),
        amount: Math.max(0, Number(item.amount ?? 0)),
      }))
      .filter((item) => item.amount > 0);
    if (clean.length > 0) return clean;
  }

  return [{ method, amount: totalAmount }];
}

/**
 * Devuelve cuánto efectivo físico ingresó al cajón por esta venta.
 */
export function getCashPortionFromSale(sale: SalePaymentInput): number {
  return expandSalePayments(sale)
    .filter((p) => p.method === 'efectivo')
    .reduce((sum, p) => sum + p.amount, 0);
}

/**
 * Formatea un resumen legible para tablas o tickets (ej. "Mixto (Efectivo $40.000 + Nequi $60.000)").
 */
export function formatPaymentSummary(sale: SalePaymentInput): string {
  const method = String(sale.payment_method ?? 'efectivo').toLowerCase();
  if (method !== 'mixto') {
    return PAYMENT_METHOD_LABELS[method] ?? method.toUpperCase();
  }
  const splits = expandSalePayments(sale);
  if (splits.length === 1 && splits[0].method === 'mixto') {
    return 'Mixto';
  }
  const detail = splits
    .map(
      (s) =>
        `${PAYMENT_METHOD_LABELS[s.method] ?? s.method} $${Math.round(s.amount).toLocaleString('es-CO')}`
    )
    .join(' + ');
  return `Mixto (${detail})`;
}
