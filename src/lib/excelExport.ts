'use client';

import ExcelJS from 'exceljs';
import { formatPaymentSummary, PaymentSplitItem } from './paymentBreakdown';
import { WaiterLeaderboardRow } from './waiterSales';

function downloadBuffer(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const fmtCurrency = (n: number) => `$${Math.round(Number(n ?? 0)).toLocaleString('es-CO')}`;

// ─── Renderizadores de Gráficos Estadísticos en Canvas PNG para Excel ─────────

function renderBarChartPng(
  title: string,
  items: { label: string; value: number; color?: string }[]
): string {
  const w = 960;
  const h = 440;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);

  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 20px Segoe UI, Arial, sans-serif';
  ctx.fillText(title, 28, 38);

  const visible = items.slice(0, 10);
  if (visible.length === 0) {
    ctx.fillStyle = '#64748b';
    ctx.font = '16px Segoe UI, Arial, sans-serif';
    ctx.fillText('Sin datos disponibles para graficar en este rango.', 28, 90);
    return canvas.toDataURL('image/png');
  }

  const maxVal = Math.max(1, ...visible.map((i) => Math.max(0, i.value)));
  const startX = 240;
  const endX = w - 130;
  const chartW = endX - startX;
  const startY = 66;
  const rowH = Math.min(34, Math.floor((h - 90) / visible.length));

  const palette = ['#d97706', '#059669', '#0284c7', '#7c3aed', '#e11d48', '#0d9488'];

  visible.forEach((item, idx) => {
    const y = startY + idx * rowH;
    const barH = Math.max(14, rowH - 10);
    const barW = Math.max(4, Math.round((Math.max(0, item.value) / maxVal) * chartW));

    ctx.fillStyle = '#334155';
    ctx.font = 'bold 13px Segoe UI, Arial, sans-serif';
    ctx.textAlign = 'right';
    const lbl = item.label.length > 26 ? `${item.label.slice(0, 25)}…` : item.label;
    ctx.fillText(lbl, startX - 12, y + barH * 0.72);

    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(startX, y, chartW, barH);

    ctx.fillStyle = item.color || palette[idx % palette.length];
    ctx.fillRect(startX, y, barW, barH);

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 12px Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.fillText(fmtCurrency(item.value), startX + barW + 8, y + barH * 0.72);
  });

  ctx.textAlign = 'left';
  return canvas.toDataURL('image/png');
}

function renderLineChartPng(
  title: string,
  points: { label: string; value: number }[]
): string {
  const w = 960;
  const h = 420;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 20px Segoe UI, Arial, sans-serif';
  ctx.fillText(title, 28, 38);

  if (points.length === 0) {
    ctx.fillStyle = '#64748b';
    ctx.font = '16px Segoe UI, Arial, sans-serif';
    ctx.fillText('Sin puntos diarios para graficar.', 28, 90);
    return canvas.toDataURL('image/png');
  }

  const padL = 95;
  const padR = 35;
  const padT = 65;
  const padB = 55;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...points.map((p) => p.value));

  // Líneas guía horizontales
  for (let i = 0; i <= 4; i++) {
    const gy = padT + (plotH * i) / 4;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padL, gy);
    ctx.lineTo(w - padR, gy);
    ctx.stroke();

    const val = Math.round(maxVal * (1 - i / 4));
    ctx.fillStyle = '#64748b';
    ctx.font = '11px Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(fmtCurrency(val), padL - 10, gy + 4);
  }

  const coords = points.map((p, idx) => ({
    x: points.length === 1 ? padL + plotW / 2 : padL + (idx / (points.length - 1)) * plotW,
    y: padT + plotH - (p.value / maxVal) * plotH,
    label: p.label,
    value: p.value,
  }));

  // Área bajo curva
  ctx.fillStyle = 'rgba(217, 119, 6, 0.14)';
  ctx.beginPath();
  ctx.moveTo(coords[0].x, padT + plotH);
  coords.forEach((c) => ctx.lineTo(c.x, c.y));
  ctx.lineTo(coords[coords.length - 1].x, padT + plotH);
  ctx.closePath();
  ctx.fill();

  // Línea principal
  ctx.strokeStyle = '#d97706';
  ctx.lineWidth = 3;
  ctx.beginPath();
  coords.forEach((c, idx) => (idx === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)));
  ctx.stroke();

  // Puntos y etiquetas
  const step = Math.max(1, Math.ceil(coords.length / 10));
  coords.forEach((c, idx) => {
    ctx.fillStyle = '#b45309';
    ctx.beginPath();
    ctx.arc(c.x, c.y, 4, 0, Math.PI * 2);
    ctx.fill();

    if (idx % step === 0 || idx === coords.length - 1) {
      ctx.fillStyle = '#475569';
      ctx.font = '11px Segoe UI, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(c.label, c.x, h - 20);
    }
  });

  ctx.textAlign = 'left';
  return canvas.toDataURL('image/png');
}

function renderDonutChartPng(
  title: string,
  segments: { label: string; value: number; color: string }[]
): string {
  const w = 960;
  const h = 420;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, w - 2, h - 2);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 20px Segoe UI, Arial, sans-serif';
  ctx.fillText(title, 28, 38);

  const nonZero = segments.filter((s) => s.value > 0);
  const total = nonZero.reduce((s, seg) => s + seg.value, 0);
  if (total <= 0) {
    ctx.fillStyle = '#64748b';
    ctx.font = '16px Segoe UI, Arial, sans-serif';
    ctx.fillText('Sin recaudos para graficar.', 28, 90);
    return canvas.toDataURL('image/png');
  }

  const cx = 230;
  const cy = 230;
  const r = 135;
  let angle = -Math.PI / 2;

  nonZero.forEach((seg) => {
    const slice = (seg.value / total) * Math.PI * 2;
    ctx.fillStyle = seg.color;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, angle, angle + slice);
    ctx.closePath();
    ctx.fill();
    angle += slice;
  });

  // Centro hueco
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx, cy, 68, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 14px Segoe UI, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('TOTAL', cx, cy - 6);
  ctx.font = 'bold 15px Consolas, monospace';
  ctx.fillText(fmtCurrency(total), cx, cy + 16);
  ctx.textAlign = 'left';

  // Leyenda derecha
  let ly = 95;
  nonZero.forEach((seg) => {
    const pct = ((seg.value / total) * 100).toFixed(1);
    ctx.fillStyle = seg.color;
    ctx.fillRect(440, ly - 12, 16, 16);
    ctx.fillStyle = '#1e293b';
    ctx.font = 'bold 14px Segoe UI, Arial, sans-serif';
    ctx.fillText(`${seg.label} (${pct}%)`, 468, ly);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 14px Consolas, monospace';
    ctx.fillText(fmtCurrency(seg.value), 740, ly);
    ly += 34;
  });

  return canvas.toDataURL('image/png');
}

function styleHeaderRow(row: ExcelJS.Row, fillHex = 'FF0F172A', fontHex = 'FFFBBF24') {
  row.font = { bold: true, color: { argb: fontHex }, size: 11 };
  row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillHex } };
  row.alignment = { vertical: 'middle', horizontal: 'left' };
  row.height = 24;
}

// ─── 1. Exportar Inventario + Kardex con Gráficos ────────────────────────────
export interface ExcelProductRow {
  barcode?: string | null;
  name: string;
  presentation?: string | null;
  category_name?: string;
  cost_price: number;
  sale_price: number;
  stock: number;
  min_stock_alert: number;
  is_combo: boolean;
  active: boolean;
}

export interface ExcelMovementRow {
  created_at: string;
  product_name: string;
  type: string;
  quantity: number;
  stock_before: number;
  stock_after: number;
  reason: string;
  user_name: string;
}

export async function exportInventoryExcel(params: {
  products: ExcelProductRow[];
  movements: ExcelMovementRow[];
}): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AlcaldeLiquorBar POS';
  wb.created = new Date();

  const activeProds = params.products.filter((p) => p.active);
  const totalUnits = activeProds.reduce((s, p) => s + (p.is_combo ? 0 : Number(p.stock || 0)), 0);
  const totalCostVal = activeProds.reduce(
    (s, p) => s + (p.is_combo ? 0 : Number(p.stock || 0) * Number(p.cost_price || 0)),
    0
  );
  const totalSaleVal = activeProds.reduce(
    (s, p) => s + (p.is_combo ? 0 : Number(p.stock || 0) * Number(p.sale_price || 0)),
    0
  );
  const lowStockCount = activeProds.filter(
    (p) => !p.is_combo && Number(p.stock) <= Number(p.min_stock_alert)
  ).length;

  // Hoja 1: Resumen + Gráficos Estadísticos
  const wsSummary = wb.addWorksheet('Resumen y Gráficos');
  wsSummary.columns = [{ width: 32 }, { width: 24 }, { width: 32 }, { width: 24 }];
  const titleRow = wsSummary.addRow(['REPORTE ESTADÍSTICO DE INVENTARIO — ALCALDE LIQUOR BAR']);
  titleRow.font = { bold: true, size: 14, color: { argb: 'FF0F172A' } };
  wsSummary.addRow([`Generado: ${new Date().toLocaleString('es-CO')}`]);
  wsSummary.addRow([]);

  const kpiHeader = wsSummary.addRow(['Indicador', 'Valor', 'Indicador', 'Valor']);
  styleHeaderRow(kpiHeader);
  const r1 = wsSummary.addRow([
    'Productos Activos',
    activeProds.length,
    'Unidades en Stock',
    totalUnits,
  ]);
  const r2 = wsSummary.addRow([
    'Valor Inventario (Costo)',
    totalCostVal,
    'Valor Potencial (Venta)',
    totalSaleVal,
  ]);
  r2.getCell(2).numFmt = '$#,##0';
  r2.getCell(4).numFmt = '$#,##0';
  const r3 = wsSummary.addRow([
    'Utilidad Potencial',
    totalSaleVal - totalCostVal,
    'Productos con Stock Bajo',
    lowStockCount,
  ]);
  r3.getCell(2).numFmt = '$#,##0';
  void r1;

  // Gráficos Canvas
  const topStockItems = activeProds
    .filter((p) => !p.is_combo)
    .map((p) => ({
      label: p.name,
      value: Number(p.stock || 0) * Number(p.sale_price || 0),
    }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 10);

  const catTotals = new Map<string, number>();
  for (const p of activeProds) {
    if (p.is_combo) continue;
    const cat = p.category_name || 'Sin categoría';
    catTotals.set(cat, (catTotals.get(cat) ?? 0) + Number(p.stock || 0) * Number(p.cost_price || 0));
  }
  const catItems = Array.from(catTotals.entries())
    .map(([label, value]) => ({ label, value }))
    .sort((a, b) => b.value - a.value);

  const barImg1 = renderBarChartPng('Top 10 Productos por Valor en Inventario (Venta)', topStockItems);
  if (barImg1) {
    const id1 = wb.addImage({ base64: barImg1, extension: 'png' });
    wsSummary.addImage(id1, { tl: { col: 0, row: 9 }, ext: { width: 680, height: 310 } });
  }
  const barImg2 = renderBarChartPng('Costo Total de Inventario por Categoría', catItems);
  if (barImg2) {
    const id2 = wb.addImage({ base64: barImg2, extension: 'png' });
    wsSummary.addImage(id2, { tl: { col: 0, row: 26 }, ext: { width: 680, height: 310 } });
  }

  // Hoja 2: Productos e Inventario
  const wsProds = wb.addWorksheet('Productos e Inventario');
  wsProds.columns = [
    { width: 16 },
    { width: 32 },
    { width: 14 },
    { width: 18 },
    { width: 14 },
    { width: 14 },
    { width: 12 },
    { width: 12 },
    { width: 18 },
    { width: 18 },
    { width: 14 },
  ];
  const pHead = wsProds.addRow([
    'Código',
    'Producto',
    'Presentación',
    'Categoría',
    'Costo Unit.',
    'Precio Venta',
    'Stock',
    'Mínimo',
    'Valor Costo',
    'Valor Venta',
    'Estado',
  ]);
  styleHeaderRow(pHead);

  for (const p of params.products) {
    const stock = p.is_combo ? 0 : Number(p.stock || 0);
    const costVal = stock * Number(p.cost_price || 0);
    const saleVal = stock * Number(p.sale_price || 0);
    const status = !p.active
      ? 'Inactivo'
      : p.is_combo
        ? 'Combo'
        : stock <= 0
          ? 'Agotado'
          : stock <= Number(p.min_stock_alert || 0)
            ? 'Stock Bajo'
            : 'OK';
    const row = wsProds.addRow([
      p.barcode || '—',
      p.name,
      p.presentation || '—',
      p.category_name || 'General',
      Number(p.cost_price || 0),
      Number(p.sale_price || 0),
      stock,
      Number(p.min_stock_alert || 0),
      costVal,
      saleVal,
      status,
    ]);
    row.getCell(5).numFmt = '$#,##0';
    row.getCell(6).numFmt = '$#,##0';
    row.getCell(9).numFmt = '$#,##0';
    row.getCell(10).numFmt = '$#,##0';
  }

  // Hoja 3: Kardex Movimientos
  const wsKardex = wb.addWorksheet('Kardex Movimientos');
  wsKardex.columns = [
    { width: 22 },
    { width: 30 },
    { width: 18 },
    { width: 12 },
    { width: 12 },
    { width: 14 },
    { width: 36 },
    { width: 22 },
  ];
  const kHead = wsKardex.addRow([
    'Fecha',
    'Producto',
    'Tipo',
    'Cantidad',
    'Stock Antes',
    'Stock Después',
    'Motivo',
    'Usuario',
  ]);
  styleHeaderRow(kHead);

  for (const m of params.movements) {
    wsKardex.addRow([
      new Date(m.created_at).toLocaleString('es-CO'),
      m.product_name,
      m.type,
      Number(m.quantity || 0),
      Number(m.stock_before || 0),
      Number(m.stock_after || 0),
      m.reason,
      m.user_name,
    ]);
  }

  const buffer = await wb.xlsx.writeBuffer();
  const today = new Date().toISOString().slice(0, 10);
  downloadBuffer(buffer as ArrayBuffer, `Inventario_Kardex_${today}.xlsx`);
}

// ─── 2. Exportar Ventas, Gastos, Tomadores y Cierres con Gráficos ─────────────
export interface ExcelSaleRow {
  invoice_number: number | string;
  date_str: string;
  table_or_reference: string;
  payment_method: string;
  payment_breakdown?: PaymentSplitItem[] | null;
  subtotal: number;
  discount: number;
  tip_amount: number;
  total: number;
  status: string;
}

export interface ExcelExpenseRow {
  created_at: string;
  category: string;
  description: string;
  amount: number;
  from_cash_drawer: boolean;
  user_name: string;
}

export interface ExcelCashSessionRow {
  opened_at: string;
  closed_at?: string | null;
  cashier_name: string;
  initial_cash: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  auto_closed?: boolean | null;
  notes?: string | null;
}

export async function exportSalesAndExpensesExcel(params: {
  dateFrom: string;
  dateTo: string;
  summary: {
    total_sales: number;
    total_revenue: number;
    total_cost: number;
    gross_profit: number;
    total_expenses: number;
    net_cash: number;
  };
  sales: ExcelSaleRow[];
  expenses: ExcelExpenseRow[];
  dailySales: { date: string; revenue: number }[];
  paymentMethods: { label: string; value: number; color: string }[];
  topProducts: { label: string; value: number }[];
  waiters?: WaiterLeaderboardRow[];
  cashSessions?: ExcelCashSessionRow[];
}): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AlcaldeLiquorBar POS';
  wb.created = new Date();

  // Hoja 1: Gráficos y Resumen Ejecutivo
  const wsSum = wb.addWorksheet('Gráficos y Resumen');
  wsSum.columns = [{ width: 28 }, { width: 22 }, { width: 28 }, { width: 22 }];
  const t = wsSum.addRow([
    `REPORTE VENTAS Y GASTOS (${params.dateFrom} a ${params.dateTo}) — ALCALDE LIQUOR BAR`,
  ]);
  t.font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
  wsSum.addRow([`Generado: ${new Date().toLocaleString('es-CO')}`]);
  wsSum.addRow([]);

  const h = wsSum.addRow(['Indicador', 'Valor', 'Indicador', 'Valor']);
  styleHeaderRow(h);
  const k1 = wsSum.addRow([
    'Total Facturas Cobradas',
    params.summary.total_sales,
    'Ingresos Totales ($)',
    params.summary.total_revenue,
  ]);
  k1.getCell(4).numFmt = '$#,##0';
  const k2 = wsSum.addRow([
    'Costo de Ventas ($)',
    params.summary.total_cost,
    'Utilidad Bruta ($)',
    params.summary.gross_profit,
  ]);
  k2.getCell(2).numFmt = '$#,##0';
  k2.getCell(4).numFmt = '$#,##0';
  const k3 = wsSum.addRow([
    'Total Gastos / Egresos ($)',
    params.summary.total_expenses,
    'Efectivo / Flujo Neto ($)',
    params.summary.net_cash,
  ]);
  k3.getCell(2).numFmt = '$#,##0';
  k3.getCell(4).numFmt = '$#,##0';

  const linePng = renderLineChartPng(
    'Tendencia de Ventas por Día ($)',
    params.dailySales.map((d) => ({ label: d.date.slice(5), value: d.revenue }))
  );
  if (linePng) {
    const id = wb.addImage({ base64: linePng, extension: 'png' });
    wsSum.addImage(id, { tl: { col: 0, row: 9 }, ext: { width: 680, height: 300 } });
  }

  const donutPng = renderDonutChartPng('Distribución por Método de Pago (incl. Mixto)', params.paymentMethods);
  if (donutPng) {
    const id = wb.addImage({ base64: donutPng, extension: 'png' });
    wsSum.addImage(id, { tl: { col: 0, row: 25 }, ext: { width: 680, height: 300 } });
  }

  const expByCatMap = new Map<string, number>();
  for (const e of params.expenses) {
    expByCatMap.set(e.category || 'Otros', (expByCatMap.get(e.category || 'Otros') ?? 0) + Number(e.amount || 0));
  }
  const expBars = Array.from(expByCatMap.entries())
    .map(([label, value]) => ({ label, value, color: '#e11d48' }))
    .sort((a, b) => b.value - a.value);

  const prodPng = renderBarChartPng('Top 10 Productos Más Vendidos ($)', params.topProducts);
  if (prodPng) {
    const id = wb.addImage({ base64: prodPng, extension: 'png' });
    wsSum.addImage(id, { tl: { col: 0, row: 41 }, ext: { width: 680, height: 310 } });
  }

  const expPng = renderBarChartPng('Gastos y Egresos por Categoría ($)', expBars);
  if (expPng) {
    const id = wb.addImage({ base64: expPng, extension: 'png' });
    wsSum.addImage(id, { tl: { col: 0, row: 58 }, ext: { width: 680, height: 310 } });
  }

  // Hoja 2: Facturas y Ventas
  const wsSales = wb.addWorksheet('Ventas y Facturas');
  wsSales.columns = [
    { width: 12 },
    { width: 22 },
    { width: 24 },
    { width: 16 },
    { width: 32 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 16 },
    { width: 14 },
  ];
  const sHead = wsSales.addRow([
    'Factura #',
    'Fecha',
    'Mesa / Referencia',
    'Método Pago',
    'Detalle / Mixto',
    'Subtotal',
    'Descuento',
    'Propina',
    'Total',
    'Estado',
  ]);
  styleHeaderRow(sHead);
  for (const s of params.sales) {
    const r = wsSales.addRow([
      `#${s.invoice_number}`,
      s.date_str,
      s.table_or_reference,
      s.payment_method.toUpperCase(),
      formatPaymentSummary(s),
      Number(s.subtotal || 0),
      Number(s.discount || 0),
      Number(s.tip_amount || 0),
      Number(s.total || 0),
      s.status,
    ]);
    r.getCell(6).numFmt = '$#,##0';
    r.getCell(7).numFmt = '$#,##0';
    r.getCell(8).numFmt = '$#,##0';
    r.getCell(9).numFmt = '$#,##0';
  }

  // Hoja 3: Gastos y Egresos
  const wsExp = wb.addWorksheet('Gastos y Egresos');
  wsExp.columns = [{ width: 22 }, { width: 20 }, { width: 36 }, { width: 16 }, { width: 18 }, { width: 22 }];
  const eHead = wsExp.addRow([
    'Fecha',
    'Categoría',
    'Descripción',
    'Monto',
    'Sale de Caja Física',
    'Registrado Por',
  ]);
  styleHeaderRow(eHead);
  for (const ex of params.expenses) {
    const r = wsExp.addRow([
      new Date(ex.created_at).toLocaleString('es-CO'),
      ex.category,
      ex.description,
      Number(ex.amount || 0),
      ex.from_cash_drawer ? 'Sí' : 'No',
      ex.user_name,
    ]);
    r.getCell(4).numFmt = '$#,##0';
  }

  // Hoja 4: Tomadores de Pedidos
  if (params.waiters && params.waiters.length > 0) {
    const wsW = wb.addWorksheet('Tomadores de Pedidos');
    wsW.columns = [{ width: 26 }, { width: 16 }, { width: 14 }, { width: 16 }, { width: 16 }, { width: 18 }];
    const wHead = wsW.addRow([
      'Tomador de Pedidos',
      'Rol',
      'Cobradas',
      'En Mesa ($)',
      'Propinas ($)',
      'Total Cobrado ($)',
    ]);
    styleHeaderRow(wHead);
    for (const w of params.waiters) {
      const r = wsW.addRow([
        w.waiterName,
        w.role,
        w.completedCount,
        w.pendingTotal,
        w.completedTips,
        w.completedTotal,
      ]);
      r.getCell(4).numFmt = '$#,##0';
      r.getCell(5).numFmt = '$#,##0';
      r.getCell(6).numFmt = '$#,##0';
    }
  }

  // Hoja 5: Cierres de Caja
  if (params.cashSessions && params.cashSessions.length > 0) {
    const wsC = wb.addWorksheet('Cierres de Caja');
    wsC.columns = [
      { width: 22 },
      { width: 22 },
      { width: 22 },
      { width: 16 },
      { width: 16 },
      { width: 16 },
      { width: 16 },
      { width: 16 },
      { width: 32 },
    ];
    const cHead = wsC.addRow([
      'Apertura',
      'Cierre',
      'Cajero',
      'Base Inicial',
      'Esperado',
      'Contado',
      'Diferencia',
      'Tipo Cierre',
      'Notas',
    ]);
    styleHeaderRow(cHead);
    for (const cs of params.cashSessions) {
      const r = wsC.addRow([
        new Date(cs.opened_at).toLocaleString('es-CO'),
        cs.closed_at ? new Date(cs.closed_at).toLocaleString('es-CO') : 'Abierta',
        cs.cashier_name,
        Number(cs.initial_cash || 0),
        Number(cs.expected_cash || 0),
        Number(cs.actual_cash || 0),
        Number(cs.difference || 0),
        cs.auto_closed ? 'Automático' : 'Manual',
        cs.notes || '',
      ]);
      r.getCell(4).numFmt = '$#,##0';
      r.getCell(5).numFmt = '$#,##0';
      r.getCell(6).numFmt = '$#,##0';
      r.getCell(7).numFmt = '$#,##0';
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  downloadBuffer(
    buffer as ArrayBuffer,
    `Ventas_Gastos_AlcaldeBar_${params.dateFrom}_a_${params.dateTo}.xlsx`
  );
}
