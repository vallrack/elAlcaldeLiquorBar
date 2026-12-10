'use client';

import ExcelJS from 'exceljs';
import {
  expandSalePayments,
  formatPaymentSummary,
  PAYMENT_METHOD_LABELS,
  PaymentSplitItem,
} from './paymentBreakdown';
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
  id?: string;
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
  product_id?: string;
  product_name: string;
  type: string;
  quantity: number;
  stock_before: number;
  stock_after: number;
  reason: string;
  user_name: string;
}

function appendInventorySheetsToWorkbook(
  wb: ExcelJS.Workbook,
  invProducts: ExcelProductRow[],
  invMovements: ExcelMovementRow[],
  periodLabel?: string
) {
  // Hoja Extra Unificada: 1 sola fila por producto con Stock Inicial -> Entradas -> Salidas -> Stock Final
  const wsUnified = wb.addWorksheet('Balance Inventario Unificado');
  wsUnified.columns = [
    { width: 15 },
    { width: 32 },
    { width: 14 },
    { width: 18 },
    { width: 14 },
    { width: 14 },
    { width: 16 },
    { width: 16 },
    { width: 14 },
    { width: 18 },
    { width: 18 },
    { width: 22 },
    { width: 16 },
    { width: 16 },
    { width: 13 },
  ];
  const uTitle = wsUnified.addRow([
    `BALANCE UNIFICADO DE INVENTARIO POR PRODUCTO${periodLabel ? ` — ${periodLabel}` : ''}`,
  ]);
  uTitle.font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
  wsUnified.addRow([
    'Una sola fila por producto: Stock Inicial + Entradas + Devoluciones - Salidas/Ventas = Stock Final después del turno/período.',
  ]);
  wsUnified.addRow([]);

  const uHead = wsUnified.addRow([
    'Código',
    'Producto',
    'Presentación',
    'Categoría',
    'Stock Inicial',
    'Entradas (+)',
    'Devoluciones (+)',
    'Salidas / Ventas (-)',
    'Cambio Neto',
    'Stock Final (Turno)',
    'Stock Actual Sistema',
    'Cuadre',
    'Valor Costo Actual',
    'Valor Venta Actual',
    'Estado',
  ]);
  styleHeaderRow(uHead);

  // Agrupar movimientos por product_id (o product_name normalizado) ordenados cronológicamente
  const movsByProductId = new Map<string, ExcelMovementRow[]>();
  const movsByName = new Map<string, ExcelMovementRow[]>();
  const sortedMovs = [...invMovements].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
  for (const m of sortedMovs) {
    if (m.product_id) {
      if (!movsByProductId.has(m.product_id)) movsByProductId.set(m.product_id, []);
      movsByProductId.get(m.product_id)!.push(m);
    }
    const nameKey = String(m.product_name || '').trim().toLowerCase();
    if (nameKey) {
      if (!movsByName.has(nameKey)) movsByName.set(nameKey, []);
      movsByName.get(nameKey)!.push(m);
    }
  }

  let totInitial = 0;
  let totEntries = 0;
  let totReturns = 0;
  let totSalesOut = 0;
  let totNet = 0;
  let totFinalTurno = 0;
  let totSystemStock = 0;
  let totUnifiedCost = 0;
  let totUnifiedSale = 0;

  for (const p of invProducts) {
    const prodMovs =
      (p.id ? movsByProductId.get(p.id) : undefined) ??
      movsByName.get(String(p.name || '').trim().toLowerCase()) ??
      [];

    const currentStock = p.is_combo ? 0 : Number(p.stock || 0);
    const unitCost = Number(p.cost_price || 0);
    const unitSale = Number(p.sale_price || 0);

    let initialStock = currentStock;
    let entriesQty = 0;
    let returnsQty = 0;
    let salesOutQty = 0;
    let finalTurnoStock = currentStock;

    if (!p.is_combo && prodMovs.length > 0) {
      initialStock = Number(prodMovs[0].stock_before ?? currentStock);
      for (const m of prodMovs) {
        const q = Number(m.quantity || 0);
        const t = String(m.type || '').toLowerCase();
        if (q > 0) {
          if (t === 'cancellation' || t === 'return') {
            returnsQty += q;
          } else {
            entriesQty += q;
          }
        } else if (q < 0) {
          salesOutQty += Math.abs(q);
        }
      }
      finalTurnoStock = Number(prodMovs[prodMovs.length - 1].stock_after ?? currentStock);
    }

    const netChange = entriesQty + returnsQty - salesOutQty;
    const costVal = currentStock * unitCost;
    const saleVal = currentStock * unitSale;

    const cuadreLabel = p.is_combo
      ? 'Combo (descuenta componentes)'
      : prodMovs.length === 0
        ? 'Sin movimientos (OK)'
        : Math.abs(finalTurnoStock - currentStock) < 0.001
          ? '✓ Cuadra exacto'
          : `Corte histórico (Hoy: ${currentStock})`;

    const status = !p.active
      ? 'Inactivo'
      : p.is_combo
        ? 'Combo'
        : currentStock <= 0
          ? 'Agotado'
          : currentStock <= Number(p.min_stock_alert || 0)
            ? 'Stock Bajo'
            : 'OK';

    if (!p.is_combo) {
      totInitial += initialStock;
      totEntries += entriesQty;
      totReturns += returnsQty;
      totSalesOut += salesOutQty;
      totNet += netChange;
      totFinalTurno += finalTurnoStock;
      totSystemStock += currentStock;
      totUnifiedCost += costVal;
      totUnifiedSale += saleVal;
    }

    const uRow = wsUnified.addRow([
      p.barcode || '—',
      p.name,
      p.presentation || '—',
      p.category_name || 'General',
      p.is_combo ? 0 : initialStock,
      entriesQty,
      returnsQty,
      salesOutQty,
      netChange,
      p.is_combo ? 0 : finalTurnoStock,
      currentStock,
      cuadreLabel,
      costVal,
      saleVal,
      status,
    ]);
    uRow.getCell(13).numFmt = '$#,##0';
    uRow.getCell(14).numFmt = '$#,##0';
  }

  const uTotRow = wsUnified.addRow([
    '',
    'TOTALES BALANCE UNIFICADO',
    '',
    `${invProducts.filter((p) => !p.is_combo).length} prod. físicos`,
    totInitial,
    totEntries,
    totReturns,
    totSalesOut,
    totNet,
    totFinalTurno,
    totSystemStock,
    Math.abs(totFinalTurno - totSystemStock) < 0.001 ? '✓ Cuadra exacto' : 'Ver detalle histórico',
    totUnifiedCost,
    totUnifiedSale,
    '',
  ]);
  uTotRow.font = { bold: true, size: 11 };
  uTotRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  uTotRow.getCell(13).numFmt = '$#,##0';
  uTotRow.getCell(14).numFmt = '$#,##0';

  // Hoja: Productos e Inventario Actual
  const wsProds = wb.addWorksheet('Inventario Actual');
  wsProds.columns = [
    { width: 16 },
    { width: 32 },
    { width: 14 },
    { width: 18 },
    { width: 14 },
    { width: 14 },
    { width: 14 },
    { width: 12 },
    { width: 10 },
    { width: 10 },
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
    'Utilidad Unit.',
    'Margen %',
    'Stock',
    'Mínimo',
    'Valor Costo',
    'Valor Venta',
    'Estado',
  ]);
  styleHeaderRow(pHead);

  let sumStock = 0;
  let sumCostVal = 0;
  let sumSaleVal = 0;

  for (const p of invProducts) {
    const stock = p.is_combo ? 0 : Number(p.stock || 0);
    const unitCost = Number(p.cost_price || 0);
    const unitSale = Number(p.sale_price || 0);
    const unitProfit = unitSale - unitCost;
    const marginPct = unitSale > 0 ? Math.round((unitProfit / unitSale) * 1000) / 10 : 0;
    const costVal = stock * unitCost;
    const saleVal = stock * unitSale;
    sumStock += stock;
    sumCostVal += costVal;
    sumSaleVal += saleVal;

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
      unitCost,
      unitSale,
      unitProfit,
      `${marginPct}%`,
      stock,
      Number(p.min_stock_alert || 0),
      costVal,
      saleVal,
      status,
    ]);
    row.getCell(5).numFmt = '$#,##0';
    row.getCell(6).numFmt = '$#,##0';
    row.getCell(7).numFmt = '$#,##0';
    row.getCell(11).numFmt = '$#,##0';
    row.getCell(12).numFmt = '$#,##0';
  }

  const totRow = wsProds.addRow([
    '',
    'TOTALES INVENTARIO',
    '',
    `${invProducts.filter((p) => p.active).length} activos`,
    '',
    '',
    '',
    '',
    sumStock,
    '',
    sumCostVal,
    sumSaleVal,
    '',
  ]);
  totRow.font = { bold: true, size: 11 };
  totRow.getCell(11).numFmt = '$#,##0';
  totRow.getCell(12).numFmt = '$#,##0';

  // Hoja: Kardex Movimientos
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

  for (const m of invMovements) {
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
}

export async function exportInventoryExcel(params: {
  products: ExcelProductRow[];
  movements: ExcelMovementRow[];
  periodLabel?: string;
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

  appendInventorySheetsToWorkbook(wb, params.products, params.movements, params.periodLabel);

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
  topProductsFull?: { product_name: string; total_qty: number; total_revenue: number }[];
  waiters?: WaiterLeaderboardRow[];
  cashSessions?: ExcelCashSessionRow[];
  inventoryProducts?: ExcelProductRow[];
  inventoryMovements?: ExcelMovementRow[];
  inventoryPeriodLabel?: string;
}): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AlcaldeLiquorBar POS';
  wb.created = new Date();

  // Centralizar pagos reales desde las facturas cobradas para garantizar 100% de coincidencia
  const completedSalesList = params.sales.filter((s) => s.status === 'Cobrada');
  const ORDERED_PAYMENT_METHODS = [
    'efectivo',
    'nequi',
    'daviplata',
    'bancolombia',
    'tarjeta',
    'fiado',
  ];
  const PM_HEX_COLORS: Record<string, string> = {
    efectivo: '#10b981',
    nequi: '#38bdf8',
    daviplata: '#a78bfa',
    bancolombia: '#f59e0b',
    tarjeta: '#fb7185',
    fiado: '#ec4899',
    mixto: '#06b6d4',
  };

  interface MethodAgg {
    directCount: number;
    directTotal: number;
    mixCount: number;
    mixTotal: number;
  }
  const methodAggMap = new Map<string, MethodAgg>();
  for (const key of ORDERED_PAYMENT_METHODS) {
    methodAggMap.set(key, { directCount: 0, directTotal: 0, mixCount: 0, mixTotal: 0 });
  }

  let exactSubSum = 0;
  let exactDiscSum = 0;
  let exactTipSum = 0;
  let exactCompletedTotal = 0;

  for (const s of completedSalesList) {
    exactSubSum += Number(s.subtotal || 0);
    exactDiscSum += Number(s.discount || 0);
    exactTipSum += Number(s.tip_amount || 0);
    exactCompletedTotal += Number(s.total || 0);

    const isMix = String(s.payment_method || '').toLowerCase() === 'mixto';
    const splits = expandSalePayments({
      payment_method: s.payment_method,
      payment_breakdown: s.payment_breakdown ?? null,
      total: s.total,
      subtotal: s.subtotal,
    });
    for (const sp of splits) {
      const mKey = String(sp.method || 'efectivo').toLowerCase();
      if (!methodAggMap.has(mKey)) {
        methodAggMap.set(mKey, { directCount: 0, directTotal: 0, mixCount: 0, mixTotal: 0 });
      }
      const entry = methodAggMap.get(mKey)!;
      if (isMix) {
        entry.mixCount += 1;
        entry.mixTotal += sp.amount;
      } else {
        entry.directCount += 1;
        entry.directTotal += sp.amount;
      }
    }
  }

  const effectiveTotalSalesCount =
    completedSalesList.length > 0 ? completedSalesList.length : params.summary.total_sales;
  const effectiveTotalRevenue =
    completedSalesList.length > 0 ? exactCompletedTotal : params.summary.total_revenue;

  const effectivePaymentMethodsForChart =
    completedSalesList.length > 0
      ? Array.from(methodAggMap.entries())
          .map(([key, agg]) => ({
            label: PAYMENT_METHOD_LABELS[key] ?? key.toUpperCase(),
            value: agg.directTotal + agg.mixTotal,
            color: PM_HEX_COLORS[key] ?? '#94a3b8',
          }))
          .filter((item) => item.value > 0)
      : params.paymentMethods;

  const invProds = params.inventoryProducts ?? [];
  const activeInvProds = invProds.filter((p) => p.active);
  const invUnits = activeInvProds.reduce((s, p) => s + (p.is_combo ? 0 : Number(p.stock || 0)), 0);
  const invCostVal = activeInvProds.reduce(
    (s, p) => s + (p.is_combo ? 0 : Number(p.stock || 0) * Number(p.cost_price || 0)),
    0
  );
  const invSaleVal = activeInvProds.reduce(
    (s, p) => s + (p.is_combo ? 0 : Number(p.stock || 0) * Number(p.sale_price || 0)),
    0
  );
  const invLowStock = activeInvProds.filter(
    (p) => !p.is_combo && Number(p.stock) <= Number(p.min_stock_alert)
  ).length;

  // Hoja 1: Gráficos y Resumen Ejecutivo
  const wsSum = wb.addWorksheet('Gráficos y Resumen');
  wsSum.columns = [{ width: 30 }, { width: 22 }, { width: 30 }, { width: 22 }];
  const t = wsSum.addRow([
    `REPORTE GENERAL VENTAS, GASTOS E INVENTARIO (${params.dateFrom} a ${params.dateTo}) — ALCALDE LIQUOR BAR`,
  ]);
  t.font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
  wsSum.addRow([`Generado: ${new Date().toLocaleString('es-CO')}`]);
  wsSum.addRow([]);

  const h = wsSum.addRow(['Indicador Ventas / Gastos', 'Valor', 'Indicador Inventario', 'Valor']);
  styleHeaderRow(h);
  const k1 = wsSum.addRow([
    'Total Facturas Cobradas',
    effectiveTotalSalesCount,
    'Productos Activos',
    activeInvProds.length,
  ]);
  const k2 = wsSum.addRow([
    'Ingresos Totales ($)',
    effectiveTotalRevenue,
    'Unidades en Stock',
    invUnits,
  ]);
  k2.getCell(2).numFmt = '$#,##0';
  const k3 = wsSum.addRow([
    'Costo de Ventas ($)',
    params.summary.total_cost,
    'Valor Inventario (Costo)',
    invCostVal,
  ]);
  k3.getCell(2).numFmt = '$#,##0';
  k3.getCell(4).numFmt = '$#,##0';
  const k4 = wsSum.addRow([
    'Utilidad Bruta ($)',
    effectiveTotalRevenue - params.summary.total_cost,
    'Valor Potencial Venta',
    invSaleVal,
  ]);
  k4.getCell(2).numFmt = '$#,##0';
  k4.getCell(4).numFmt = '$#,##0';
  const k5 = wsSum.addRow([
    'Total Gastos / Egresos ($)',
    params.summary.total_expenses,
    'Productos Stock Bajo / Agotado',
    invLowStock,
  ]);
  k5.getCell(2).numFmt = '$#,##0';
  const k6 = wsSum.addRow([
    'Efectivo / Flujo Neto ($)',
    params.summary.net_cash,
    'Utilidad Potencial Stock',
    invSaleVal - invCostVal,
  ]);
  k6.getCell(2).numFmt = '$#,##0';
  k6.getCell(4).numFmt = '$#,##0';
  void k1;

  const linePng = renderLineChartPng(
    'Tendencia de Ventas por Día ($)',
    params.dailySales.map((d) => ({ label: d.date.slice(5), value: d.revenue }))
  );
  if (linePng) {
    const id = wb.addImage({ base64: linePng, extension: 'png' });
    wsSum.addImage(id, { tl: { col: 0, row: 12 }, ext: { width: 680, height: 300 } });
  }

  const donutPng = renderDonutChartPng('Distribución por Método de Pago (incl. Mixto)', effectivePaymentMethodsForChart);
  if (donutPng) {
    const id = wb.addImage({ base64: donutPng, extension: 'png' });
    wsSum.addImage(id, { tl: { col: 0, row: 29 }, ext: { width: 680, height: 300 } });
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
    wsSum.addImage(id, { tl: { col: 0, row: 46 }, ext: { width: 680, height: 310 } });
  }

  const expPng = renderBarChartPng('Gastos y Egresos por Categoría ($)', expBars);
  if (expPng) {
    const id = wb.addImage({ base64: expPng, extension: 'png' });
    wsSum.addImage(id, { tl: { col: 0, row: 63 }, ext: { width: 680, height: 310 } });
  }

  if (invProds.length > 0) {
    const topInvBars = activeInvProds
      .filter((p) => !p.is_combo)
      .map((p) => ({ label: p.name, value: Number(p.stock || 0) * Number(p.sale_price || 0) }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 10);
    const invCatMap = new Map<string, number>();
    for (const p of activeInvProds) {
      if (p.is_combo) continue;
      const cat = p.category_name || 'General';
      invCatMap.set(cat, (invCatMap.get(cat) ?? 0) + Number(p.stock || 0) * Number(p.cost_price || 0));
    }
    const invCatBars = Array.from(invCatMap.entries())
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value);

    const invPng1 = renderBarChartPng('Top 10 Productos por Valor en Inventario (Venta)', topInvBars);
    if (invPng1) {
      const id = wb.addImage({ base64: invPng1, extension: 'png' });
      wsSum.addImage(id, { tl: { col: 0, row: 80 }, ext: { width: 680, height: 310 } });
    }
    const invPng2 = renderBarChartPng('Costo Total de Inventario por Categoría ($)', invCatBars);
    if (invPng2) {
      const id = wb.addImage({ base64: invPng2, extension: 'png' });
      wsSum.addImage(id, { tl: { col: 0, row: 97 }, ext: { width: 680, height: 310 } });
    }
  }

  // Hoja 2: Centralización y Cuadre por Método de Pago
  const wsPay = wb.addWorksheet('Centralización Pagos');
  wsPay.columns = [
    { width: 24 },
    { width: 18 },
    { width: 20 },
    { width: 18 },
    { width: 20 },
    { width: 22 },
    { width: 14 },
  ];
  const payTitle = wsPay.addRow([
    `CENTRALIZACIÓN DE RECAUDO POR MÉTODO DE PAGO (${params.dateFrom} a ${params.dateTo})`,
  ]);
  payTitle.font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };
  wsPay.addRow([
    'Los pagos mixtos se descomponen en sus métodos reales (Efectivo, Nequi, Daviplata, Bancolombia, Datáfono, Fiado) para que el arqueo cuadre exacto.',
  ]);
  wsPay.addRow([]);

  const payHead = wsPay.addRow([
    'Método de Pago',
    'Facturas Directas (#)',
    'Recaudo Directo ($)',
    'Aportes Mixtos (#)',
    'Recaudo en Mixto ($)',
    'Total Real Recaudado ($)',
    '% del Total',
  ]);
  styleHeaderRow(payHead);

  let sumDirectCount = 0;
  let sumDirectTotal = 0;
  let sumMixCount = 0;
  let sumMixTotal = 0;
  let sumMethodsGrand = 0;

  const allMethodEntries = Array.from(methodAggMap.entries()).filter(
    ([key, agg]) =>
      ORDERED_PAYMENT_METHODS.includes(key) || agg.directTotal + agg.mixTotal > 0
  );

  for (const [key, agg] of allMethodEntries) {
    const combined = agg.directTotal + agg.mixTotal;
    sumDirectCount += agg.directCount;
    sumDirectTotal += agg.directTotal;
    sumMixCount += agg.mixCount;
    sumMixTotal += agg.mixTotal;
    sumMethodsGrand += combined;
  }

  for (const [key, agg] of allMethodEntries) {
    const combined = agg.directTotal + agg.mixTotal;
    const pct = sumMethodsGrand > 0 ? Math.round((combined / sumMethodsGrand) * 1000) / 10 : 0;
    const label =
      key === 'mixto'
        ? 'Mixto (sin desglose previo)'
        : PAYMENT_METHOD_LABELS[key] ?? key.toUpperCase();
    const row = wsPay.addRow([
      label,
      agg.directCount,
      agg.directTotal,
      agg.mixCount,
      agg.mixTotal,
      combined,
      `${pct}%`,
    ]);
    row.getCell(3).numFmt = '$#,##0';
    row.getCell(5).numFmt = '$#,##0';
    row.getCell(6).numFmt = '$#,##0';
    row.getCell(6).font = { bold: true };
  }

  const payTotRow = wsPay.addRow([
    'TOTAL RECAUDADO POR MÉTODOS',
    sumDirectCount,
    sumDirectTotal,
    sumMixCount,
    sumMixTotal,
    sumMethodsGrand,
    sumMethodsGrand > 0 ? '100%' : '0%',
  ]);
  payTotRow.font = { bold: true, size: 11 };
  payTotRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  payTotRow.getCell(3).numFmt = '$#,##0';
  payTotRow.getCell(5).numFmt = '$#,##0';
  payTotRow.getCell(6).numFmt = '$#,##0';

  wsPay.addRow([]);
  const concHead = wsPay.addRow(['CONCILIACIÓN: FACTURAS COBRADAS VS MÉTODOS DE PAGO', 'Valor / Estado']);
  styleHeaderRow(concHead);

  const concDiff = exactCompletedTotal - sumMethodsGrand;
  const concRows: [string, number | string, boolean][] = [
    ['Facturas Cobradas (# en hoja Ventas y Facturas)', completedSalesList.length, false],
    ['Subtotal de Facturas Cobradas ($)', exactSubSum, true],
    ['(-) Descuentos Aplicados ($)', exactDiscSum, true],
    ['(+) Propinas Recaudadas ($)', exactTipSum, true],
    ['(=) Total Cobrado en Facturas ($)', exactCompletedTotal, true],
    ['(=) Suma Centralizada por Métodos de Pago ($)', sumMethodsGrand, true],
    [
      Math.abs(concDiff) < 1
        ? 'Diferencia de Cuadre (✓ COINCIDE EXACTO)'
        : 'Diferencia de Cuadre (Revisar pagos mixtos previos)',
      concDiff,
      true,
    ],
  ];
  for (const [lbl, val, isMoney] of concRows) {
    const r = wsPay.addRow([lbl, val]);
    if (isMoney) r.getCell(2).numFmt = '$#,##0';
    if (lbl.startsWith('(=)') || lbl.startsWith('Diferencia')) r.font = { bold: true };
  }

  const cashAgg = methodAggMap.get('efectivo') ?? { directTotal: 0, mixTotal: 0 };
  const totalCashIn = cashAgg.directTotal + cashAgg.mixTotal;
  const drawerExpenses = params.expenses
    .filter((e) => e.from_cash_drawer)
    .reduce((s, e) => s + Number(e.amount || 0), 0);
  const nonDrawerExpenses = params.expenses
    .filter((e) => !e.from_cash_drawer)
    .reduce((s, e) => s + Number(e.amount || 0), 0);

  wsPay.addRow([]);
  const cashHead = wsPay.addRow(['FLUJO DE EFECTIVO EN CAJA FÍSICA VS GASTOS', 'Monto ($)']);
  styleHeaderRow(cashHead);
  const cashFlowRows: [string, number][] = [
    ['Total Recaudado en Efectivo (Directo + Mixto)', totalCashIn],
    ['(-) Gastos que Salieron de Caja Física', drawerExpenses],
    ['(=) Efectivo Neto en Caja (Ventas Efectivo - Gastos Caja)', totalCashIn - drawerExpenses],
    ['Otros Gastos Registrados Fuera de Caja', nonDrawerExpenses],
    ['Total Gastos / Egresos del Período', drawerExpenses + nonDrawerExpenses],
  ];
  for (const [lbl, val] of cashFlowRows) {
    const r = wsPay.addRow([lbl, val]);
    r.getCell(2).numFmt = '$#,##0';
    if (lbl.startsWith('(=)')) r.font = { bold: true };
  }

  // Hoja 3: Facturas y Ventas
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
  let sumSub = 0;
  let sumDisc = 0;
  let sumTip = 0;
  let sumTotalSales = 0;
  for (const s of params.sales) {
    const sub = Number(s.subtotal || 0);
    const disc = Number(s.discount || 0);
    const tip = Number(s.tip_amount || 0);
    const tot = Number(s.total || 0);
    if (s.status === 'Cobrada') {
      sumSub += sub;
      sumDisc += disc;
      sumTip += tip;
      sumTotalSales += tot;
    }
    const r = wsSales.addRow([
      `#${s.invoice_number}`,
      s.date_str,
      s.table_or_reference,
      s.payment_method.toUpperCase(),
      formatPaymentSummary(s),
      sub,
      disc,
      tip,
      tot,
      s.status,
    ]);
    r.getCell(6).numFmt = '$#,##0';
    r.getCell(7).numFmt = '$#,##0';
    r.getCell(8).numFmt = '$#,##0';
    r.getCell(9).numFmt = '$#,##0';
  }
  const sTotRow = wsSales.addRow([
    '',
    'TOTAL COBRADAS',
    `${params.sales.filter((s) => s.status === 'Cobrada').length} facturas`,
    '',
    '',
    sumSub,
    sumDisc,
    sumTip,
    sumTotalSales,
    '',
  ]);
  sTotRow.font = { bold: true, size: 11 };
  sTotRow.getCell(6).numFmt = '$#,##0';
  sTotRow.getCell(7).numFmt = '$#,##0';
  sTotRow.getCell(8).numFmt = '$#,##0';
  sTotRow.getCell(9).numFmt = '$#,##0';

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
  let sumExp = 0;
  for (const ex of params.expenses) {
    const amt = Number(ex.amount || 0);
    sumExp += amt;
    const r = wsExp.addRow([
      new Date(ex.created_at).toLocaleString('es-CO'),
      ex.category,
      ex.description,
      amt,
      ex.from_cash_drawer ? 'Sí' : 'No',
      ex.user_name,
    ]);
    r.getCell(4).numFmt = '$#,##0';
  }
  const eTotRow = wsExp.addRow(['', 'TOTAL GASTOS', `${params.expenses.length} registros`, sumExp, '', '']);
  eTotRow.font = { bold: true, size: 11 };
  eTotRow.getCell(4).numFmt = '$#,##0';

  // Hojas de Inventario: Balance Unificado, Inventario Actual y Kardex Movimientos
  if (invProds.length > 0 || (params.inventoryMovements && params.inventoryMovements.length > 0)) {
    appendInventorySheetsToWorkbook(
      wb,
      invProds,
      params.inventoryMovements ?? [],
      params.inventoryPeriodLabel ?? `${params.dateFrom} a ${params.dateTo}`
    );
  }

  // Hoja 6: Top Productos Vendidos
  if (params.topProductsFull && params.topProductsFull.length > 0) {
    const wsTop = wb.addWorksheet('Top Productos Vendidos');
    wsTop.columns = [{ width: 8 }, { width: 34 }, { width: 18 }, { width: 20 }];
    const tpHead = wsTop.addRow(['#', 'Producto', 'Unidades Vendidas', 'Ingresos ($)']);
    styleHeaderRow(tpHead);
    params.topProductsFull.forEach((tp, idx) => {
      const r = wsTop.addRow([idx + 1, tp.product_name, Number(tp.total_qty || 0), Number(tp.total_revenue || 0)]);
      r.getCell(4).numFmt = '$#,##0';
    });
  }

  // Hojas 7 y 8: Tomadores de Pedidos (Resumen + Detalle por Fecha)
  if (params.waiters && params.waiters.length > 0) {
    const wsW = wb.addWorksheet('Tomadores de Pedidos');
    wsW.columns = [
      { width: 26 },
      { width: 16 },
      { width: 12 },
      { width: 12 },
      { width: 16 },
      { width: 16 },
      { width: 18 },
      { width: 16 },
      { width: 16 },
      { width: 18 },
    ];
    const wHead = wsW.addRow([
      'Tomador de Pedidos',
      'Rol',
      'Cobradas',
      'Abiertas',
      'Prod. Vendidos',
      'Mesas Atendidas',
      'Venta Neta ($)',
      'En Mesa ($)',
      'Propinas ($)',
      'Total Cobrado ($)',
    ]);
    styleHeaderRow(wHead);
    for (const w of params.waiters) {
      const r = wsW.addRow([
        w.waiterName,
        w.role === 'toma_pedidos' ? 'Tomador' : w.role,
        w.completedCount,
        w.pendingCount,
        w.itemsSoldCount,
        w.tablesServed.length,
        w.completedNet,
        w.pendingTotal,
        w.completedTips,
        w.completedTotal,
      ]);
      r.getCell(7).numFmt = '$#,##0';
      r.getCell(8).numFmt = '$#,##0';
      r.getCell(9).numFmt = '$#,##0';
      r.getCell(10).numFmt = '$#,##0';
    }

    // Hoja Detalle por Fecha y Orden de Tomadores
    const wsWD = wb.addWorksheet('Detalle Tomadores Fecha');
    wsWD.columns = [
      { width: 14 },
      { width: 24 },
      { width: 14 },
      { width: 12 },
      { width: 24 },
      { width: 12 },
      { width: 32 },
      { width: 16 },
      { width: 14 },
      { width: 16 },
    ];
    const wdHead = wsWD.addRow([
      'Fecha',
      'Tomador de Pedidos',
      'Rol',
      'Factura #',
      'Mesa / Cliente',
      'Estado',
      'Productos',
      'Subtotal ($)',
      'Propina ($)',
      'Total ($)',
    ]);
    styleHeaderRow(wdHead);
    for (const w of params.waiters) {
      for (const c of w.contributions) {
        const dt = new Date(c.completedAt ?? c.createdAt);
        const dateBogota = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(dt);
        const prodList = c.items
          .map((it) => `${it.quantity}x ${it.products?.name ?? 'Producto'}`)
          .join(', ');
        const r = wsWD.addRow([
          dateBogota,
          w.waiterName,
          w.role === 'toma_pedidos' ? 'Tomador' : w.role,
          `#${c.invoiceNumber}`,
          c.tableRef,
          c.status === 'completed' ? 'Cobrada' : 'Pendiente',
          prodList || '—',
          c.netSalesAmount,
          c.tipShare,
          c.totalWithTip,
        ]);
        r.getCell(8).numFmt = '$#,##0';
        r.getCell(9).numFmt = '$#,##0';
        r.getCell(10).numFmt = '$#,##0';
      }
    }
  }

  // Hoja 9: Cierres de Caja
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
    `Reporte_Completo_AlcaldeBar_${params.dateFrom}_a_${params.dateTo}.xlsx`
  );
}
