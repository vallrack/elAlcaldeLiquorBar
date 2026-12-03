export interface WaiterSaleItemInput {
  id?: string;
  quantity: number;
  unit_price?: number;
  subtotal: number;
  waiter_id?: string | null;
  products?: { name: string } | null;
}

export interface WaiterSaleInput {
  id: string;
  invoice_number?: number | string;
  table_or_reference: string;
  subtotal?: number | null;
  discount?: number | null;
  tip_amount?: number | null;
  total?: number | null;
  status: string;
  created_at: string;
  completed_at?: string | null;
  paid_at?: string | null;
  waiter_id?: string | null;
  created_by?: string | null;
  cash_session_id?: string | null;
  merged_into_sale_id?: string | null;
  sale_items?: WaiterSaleItemInput[];
}

export interface WaiterSaleContribution {
  waiterId: string;
  saleId: string;
  invoiceNumber: number | string;
  tableRef: string;
  status: 'completed' | 'pending' | 'cancelled';
  createdAt: string;
  completedAt: string | null;
  itemsSubtotal: number;
  netSalesAmount: number;
  tipShare: number;
  totalWithTip: number;
  isSharedTable: boolean;
  items: WaiterSaleItemInput[];
}

export interface WaiterLeaderboardRow {
  waiterId: string;
  waiterName: string;
  role: string;
  completedTotal: number;
  completedNet: number;
  completedTips: number;
  completedCount: number;
  pendingTotal: number;
  pendingCount: number;
  itemsSoldCount: number;
  tablesServed: string[];
  contributions: WaiterSaleContribution[];
}

/**
 * Calcula las contribuciones por mesero dentro de cada venta.
 * Si varios meseros atendieron la misma mesa y Caja cobró todo en una sola factura
 * (`merge_and_complete_sales`), cada mesero recibe el valor exacto de sus propios ítems
 * más su proporción exacta de propina y descuento.
 */
export function extractWaiterContributions(sales: WaiterSaleInput[]): WaiterSaleContribution[] {
  const out: WaiterSaleContribution[] = [];

  for (const sale of sales) {
    const rawStatus = String(sale.status);
    // Las comandas absorbidas al cobrar una mesa ya tienen sus ítems en la factura primaria
    if (sale.merged_into_sale_id && rawStatus === 'anulada') continue;

    const status: 'completed' | 'pending' | 'cancelled' = ['completada', 'paid', 'completed'].includes(rawStatus)
      ? 'completed'
      : rawStatus === 'pendiente'
        ? 'pending'
        : 'cancelled';

    if (status === 'cancelled') continue;

    const fallbackWaiter = sale.waiter_id || sale.created_by || 'sin_asignar';
    const items = sale.sale_items ?? [];

    if (items.length === 0) {
      const baseNet = Math.max(0, Number(sale.subtotal ?? sale.total ?? 0) - Number(sale.discount ?? 0));
      const tip = Number(sale.tip_amount ?? 0);
      const totalVal = Number(sale.total ?? baseNet + tip);
      out.push({
        waiterId: fallbackWaiter,
        saleId: sale.id,
        invoiceNumber: sale.invoice_number ?? '—',
        tableRef: sale.table_or_reference,
        status,
        createdAt: sale.created_at,
        completedAt: sale.completed_at ?? sale.paid_at ?? null,
        itemsSubtotal: Number(sale.subtotal ?? totalVal),
        netSalesAmount: baseNet,
        tipShare: tip,
        totalWithTip: totalVal,
        isSharedTable: false,
        items: [],
      });
      continue;
    }

    const byWaiter = new Map<string, WaiterSaleItemInput[]>();
    let itemsSum = 0;

    for (const it of items) {
      const wId = it.waiter_id || fallbackWaiter;
      if (!byWaiter.has(wId)) byWaiter.set(wId, []);
      byWaiter.get(wId)!.push(it);
      itemsSum += Number(it.subtotal ?? 0);
    }

    const isSharedTable = byWaiter.size > 1;
    const saleSubtotal = Number(sale.subtotal ?? itemsSum);
    const saleDiscount = Number(sale.discount ?? 0);
    const saleTip = Number(sale.tip_amount ?? 0);
    const denominator = itemsSum > 0 ? itemsSum : saleSubtotal > 0 ? saleSubtotal : 1;

    for (const [wId, wItems] of byWaiter.entries()) {
      const wSub = wItems.reduce((s, it) => s + Number(it.subtotal ?? 0), 0);
      const ratio = isSharedTable ? wSub / denominator : 1;
      const discountShare = Math.round(saleDiscount * ratio);
      const tipShare = isSharedTable ? Math.round(saleTip * ratio) : saleTip;
      const netSalesAmount = isSharedTable
        ? Math.max(0, wSub - discountShare)
        : Math.max(0, Number(sale.subtotal ?? wSub) - saleDiscount);
      const totalWithTip = isSharedTable
        ? netSalesAmount + tipShare
        : Number(sale.total ?? netSalesAmount + tipShare);

      out.push({
        waiterId: wId,
        saleId: sale.id,
        invoiceNumber: sale.invoice_number ?? '—',
        tableRef: sale.table_or_reference,
        status,
        createdAt: sale.created_at,
        completedAt: sale.completed_at ?? sale.paid_at ?? null,
        itemsSubtotal: wSub,
        netSalesAmount,
        tipShare,
        totalWithTip,
        isSharedTable,
        items: wItems,
      });
    }
  }

  return out;
}

/**
 * Agrupa las contribuciones por mesero/tomador de pedidos para Reportes, Caja y Arqueo.
 */
export function buildWaiterLeaderboard(
  sales: WaiterSaleInput[],
  profileMap: Map<string, { full_name: string; role: string }>
): WaiterLeaderboardRow[] {
  const contributions = extractWaiterContributions(sales);
  const byWaiter = new Map<string, WaiterLeaderboardRow>();

  for (const c of contributions) {
    const prof = profileMap.get(c.waiterId);
    if (!byWaiter.has(c.waiterId)) {
      byWaiter.set(c.waiterId, {
        waiterId: c.waiterId,
        waiterName:
          prof?.full_name ?? (c.waiterId === 'sin_asignar' ? 'Mostrador / Sin asignar' : 'Personal'),
        role: prof?.role ?? 'toma_pedidos',
        completedTotal: 0,
        completedNet: 0,
        completedTips: 0,
        completedCount: 0,
        pendingTotal: 0,
        pendingCount: 0,
        itemsSoldCount: 0,
        tablesServed: [],
        contributions: [],
      });
    }

    const row = byWaiter.get(c.waiterId)!;
    row.contributions.push(c);
    if (!row.tablesServed.includes(c.tableRef)) {
      row.tablesServed.push(c.tableRef);
    }

    if (c.status === 'completed') {
      row.completedTotal += c.totalWithTip;
      row.completedNet += c.netSalesAmount;
      row.completedTips += c.tipShare;
      row.completedCount += 1;
      row.itemsSoldCount += c.items.reduce((acc, it) => acc + Number(it.quantity ?? 0), 0);
    } else if (c.status === 'pending') {
      row.pendingTotal += c.totalWithTip;
      row.pendingCount += 1;
    }
  }

  return Array.from(byWaiter.values()).sort(
    (a, b) => b.completedTotal - a.completedTotal || b.pendingTotal - a.pendingTotal
  );
}
