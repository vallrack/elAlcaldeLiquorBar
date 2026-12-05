import QRCode from 'qrcode';
import {
  PrinterSettings,
  getPaperMetrics,
  loadPrinterSettings,
} from './printerSettings';
import {
  ReceiptBrandingSettings,
  buildReceiptVerifyUrl,
  loadCachedReceiptSettings,
} from './receiptSettings';
import {
  EscPosBuilder,
  isBluetoothConnected,
  isSerialConnected,
  sendBytesViaRawBt,
  writeBluetoothBytes,
  writeSerialBytes,
} from './escpos';
import {
  PAYMENT_METHOD_LABELS,
  PaymentSplitItem,
  expandSalePayments,
} from './paymentBreakdown';

export interface ReceiptData {
  sale_id?: string;
  qr_data_url?: string;
  invoice_number: number | string;
  date: string;
  cashier: string;
  reference: string;
  payment_method: string;
  payment_breakdown?: PaymentSplitItem[] | null;
  items: { name: string; quantity: number; subtotal: number }[];
  subtotal: number;
  discount: number;
  tip?: number;
  total: number;
  cash_received?: number | null;
  change_given?: number | null;
  open_drawer?: boolean;
  is_pre_cuenta?: boolean;
}

export interface CashCloseReportData {
  session_id?: string;
  opened_at?: string;
  closed_at?: string;
  cashier_name?: string;
  initial_cash: number;
  expected_cash: number;
  actual_cash: number;
  difference: number;
  notes?: string;
  sales_by_method: { method: string; count: number; total: number }[];
  total_expenses?: number;
  total_sales?: number;
}

export interface WaiterShiftReportData {
  waiter_name: string;
  date: string;
  completed_count: number;
  total_completed: number;
  pending_count: number;
  total_pending: number;
  total_tips: number;
  base_salary: number;
  commission_percent: number;
  commission_earned: number;
  estimated_earnings: number;
  orders: {
    invoice_number: number | string;
    table_or_reference: string;
    total: number;
    tip_amount?: number;
    status: string;
    time: string;
  }[];
}

export type PrintMethodResult =
  | 'escpos_serial'
  | 'escpos_bluetooth'
  | 'escpos_rawbt'
  | 'escpos_local'
  | 'android_native'
  | 'browser_iframe'
  | 'dedicated_window';

const fmt = (n?: number | null) =>
  `$${Math.round(Number(n ?? 0)).toLocaleString('es-CO')}`;

function escHtml(v: unknown): string {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildThermalBaseStyles(settings: PrinterSettings): string {
  const m = getPaperMetrics(settings.paperWidth, settings.fontDensity);
  return `
    @page {
      size: ${m.paperMm}mm auto;
      margin: 0mm !important;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html, body {
      width: ${m.printableMm}mm;
      max-width: ${m.printableMm}mm;
      margin: 0 auto;
      padding: 2.5mm 1.5mm 6mm 1.5mm;
      font-family: 'Courier New', Courier, monospace;
      font-size: ${m.bodyFontPx}px;
      line-height: 1.25;
      color: #000;
      background: #fff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
      overflow-wrap: anywhere;
    }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .text-bold { font-weight: bold; }
    .divider {
      border-top: 1px dashed #000;
      margin: 5px 0;
    }
    .divider-double {
      border-top: 2px dashed #000;
      margin: 6px 0;
    }
    .header-title {
      font-size: ${m.titleFontPx}px;
      font-weight: bold;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .section-title {
      font-size: ${m.bodyFontPx}px;
      font-weight: bold;
      text-transform: uppercase;
      margin: 3px 0 2px 0;
    }
    .small {
      font-size: ${m.smallFontPx}px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 4px;
      margin: 2px 0;
      font-size: ${m.bodyFontPx}px;
    }
    .item-col-name {
      flex: 1;
      min-width: 0;
      word-break: break-word;
    }
    .item-col-price {
      white-space: nowrap;
      text-align: right;
      font-weight: bold;
      flex-shrink: 0;
    }
    .total-row {
      font-size: ${m.totalFontPx}px;
      font-weight: bold;
      margin: 3px 0;
    }
    @media print {
      @page {
        size: ${m.paperMm}mm auto;
        margin: 0mm !important;
      }
      html, body {
        width: ${m.printableMm}mm !important;
        max-width: ${m.printableMm}mm !important;
        margin: 0 !important;
        padding: 1.5mm 1mm 4mm 1mm !important;
      }
    }
  `;
}

/**
 * Genera el HTML limpio de factura/pre-cuenta para impresora térmica (58mm o 80mm).
 * No incluye botones ni barras visibles encima ni debajo del recibo.
 */
export function generateThermalReceiptHtml(
  data: ReceiptData,
  settingsOverride?: PrinterSettings,
  brandingOverride?: ReceiptBrandingSettings
): string {
  const settings = settingsOverride ?? loadPrinterSettings();
  const branding = brandingOverride ?? loadCachedReceiptSettings();
  const isPreCuenta = Boolean(data.is_pre_cuenta);
  const bizName = branding.business_name || settings.businessName;
  const bizSub = branding.business_subtitle || settings.businessSubtitle;
  const logoHtml = branding.logo_url
    ? `<div style="margin-bottom: 4px;"><img src="${escHtml(branding.logo_url)}" alt="Logo" style="max-width: 34mm; max-height: 16mm; object-fit: contain; filter: grayscale(100%) contrast(130%); display: block; margin: 0 auto;" /></div>`
    : '';
  const qrBlockHtml =
    branding.show_qr && data.qr_data_url
      ? `<div class="divider"></div>
         <div class="text-center" style="margin: 4px 0;">
           <img src="${escHtml(data.qr_data_url)}" alt="QR Validación" style="width: 24mm; height: 24mm; display: block; margin: 0 auto;" />
           <div class="small text-bold" style="margin-top: 2px;">Escanea para validar estado de pago</div>
         </div>`
      : '';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${isPreCuenta ? 'Pre-cuenta' : 'Factura'} #${escHtml(data.invoice_number)}</title>
  <style>${buildThermalBaseStyles(settings)}</style>
</head>
<body>
  <div class="text-center">
    ${logoHtml}
    <div class="header-title">${escHtml(bizName)}</div>
    ${bizSub ? `<div class="small">${escHtml(bizSub)}</div>` : ''}
    ${branding.nit ? `<div class="small">NIT: ${escHtml(branding.nit)}</div>` : ''}
    ${branding.address ? `<div class="small">${escHtml(branding.address)}</div>` : ''}
    ${branding.phones ? `<div class="small">Tel: ${escHtml(branding.phones)}</div>` : ''}
    <div class="divider"></div>
    <div class="text-bold">
      ${isPreCuenta ? `PRE-CUENTA · ${escHtml(data.reference)}` : `FACTURA N°: ${escHtml(data.invoice_number)}`}
    </div>
    <div class="small">${escHtml(data.date)}</div>
    <div class="small">Atendió: ${escHtml(data.cashier)} | ${escHtml(data.reference)}</div>
  </div>

  <div class="divider"></div>

  <div>
    ${data.items
      .map(
        (it) => `
      <div class="row">
        <span class="item-col-name">${it.quantity}× ${escHtml(it.name)}</span>
        <span class="item-col-price">${fmt(it.subtotal)}</span>
      </div>
    `
      )
      .join('')}
  </div>

  <div class="divider"></div>

  <div>
    <div class="row">
      <span class="item-col-name">Subtotal:</span>
      <span class="item-col-price">${fmt(data.subtotal)}</span>
    </div>
    ${
      data.discount > 0
        ? `
      <div class="row">
        <span class="item-col-name">Descuento:</span>
        <span class="item-col-price">-${fmt(data.discount)}</span>
      </div>
    `
        : ''
    }
    ${
      (data.tip ?? 0) > 0
        ? `
      <div class="row">
        <span class="item-col-name">Propina voluntaria:</span>
        <span class="item-col-price">+${fmt(data.tip)}</span>
      </div>
    `
        : isPreCuenta
        ? `
      <div class="row small">
        <span class="item-col-name">Prop. opcional (5%):</span>
        <span class="item-col-price">+${fmt(Math.round(data.subtotal * 0.05))}</span>
      </div>
      <div class="row text-bold small">
        <span class="item-col-name">Total c/prop. opc.:</span>
        <span class="item-col-price">${fmt(data.subtotal + Math.round(data.subtotal * 0.05))}</span>
      </div>
    `
        : ''
    }
    <div class="divider"></div>
    <div class="row total-row">
      <span class="item-col-name">TOTAL:</span>
      <span class="item-col-price">${fmt(data.total)}</span>
    </div>
  </div>

  <div class="divider"></div>

  <div>
    ${
      isPreCuenta
        ? `
      <div class="text-center text-bold small" style="padding: 4px; border: 1px solid #000; margin: 3px 0;">
        CUENTA ABIERTA — PENDIENTE DE COBRO
      </div>
    `
        : `
      <div class="row">
        <span class="item-col-name">Método de Pago:</span>
        <span class="item-col-price text-bold">${escHtml((data.payment_method || 'efectivo').toUpperCase())}</span>
      </div>
      ${
        data.payment_method?.toLowerCase() === 'mixto' && Array.isArray(data.payment_breakdown) && data.payment_breakdown.length > 0
          ? data.payment_breakdown
              .map(
                (p) => `
        <div class="row small">
          <span class="item-col-name">· ${escHtml(PAYMENT_METHOD_LABELS[p.method.toLowerCase()] ?? p.method)}:</span>
          <span class="item-col-price">${fmt(p.amount)}</span>
        </div>`
              )
              .join('')
          : ''
      }
      ${
        data.cash_received != null
          ? `
        <div class="row">
          <span class="item-col-name">Recibido:</span>
          <span class="item-col-price">${fmt(data.cash_received)}</span>
        </div>
        <div class="row">
          <span class="item-col-name">Cambio:</span>
          <span class="item-col-price text-bold">${fmt(data.change_given ?? 0)}</span>
        </div>
      `
          : ''
      }
    `
    }
  </div>

  ${qrBlockHtml}

  <div class="divider"></div>

  <div class="text-center small" style="margin-top: 4px;">
    <div class="text-bold">${escHtml(branding.footer_message || '¡Gracias por su compra!')}</div>
    ${
      branding.legal_note
        ? `<div style="margin-top: 3px; line-height: 1.2;">${escHtml(branding.legal_note)}</div>`
        : ''
    }
  </div>
</body>
</html>`;
}

export function generateCashCloseThermalHtml(
  data: CashCloseReportData,
  settingsOverride?: PrinterSettings
): string {
  const settings = settingsOverride ?? loadPrinterSettings();
  const methodLabels: Record<string, string> = {
    efectivo: 'Efectivo',
    nequi: 'Nequi',
    daviplata: 'Daviplata',
    bancolombia: 'Bancolombia',
    tarjeta: 'Datáfono',
    fiado: 'Fiado',
  };

  const totalSales =
    data.total_sales ??
    data.sales_by_method.reduce((sum, s) => sum + Number(s.total ?? 0), 0);

  const efectivoItem = data.sales_by_method.find(
    (s) => s.method.toLowerCase() === 'efectivo'
  );
  const efectivoSales = efectivoItem ? Number(efectivoItem.total) : 0;

  const diff = Number(data.difference ?? 0);
  const diffLabel =
    diff === 0
      ? 'CUADRADO ($0)'
      : diff > 0
      ? `SOBRANTE (+${fmt(diff)})`
      : `FALTANTE (${fmt(diff)})`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>Cierre de Caja - AlcaldeLiquorBar</title>
  <style>${buildThermalBaseStyles(settings)}</style>
</head>
<body>
  <div class="text-center">
    <div class="header-title">${escHtml(settings.businessName)}</div>
    <div class="small text-bold">COMPROBANTE DE CIERRE Y ARQUEO</div>
    <div class="divider"></div>
    <div class="small">Cajero: ${escHtml(data.cashier_name || 'Cajero de Turno')}</div>
    <div class="small">Apertura: ${escHtml(data.opened_at || '—')}</div>
    <div class="small">Cierre: ${escHtml(data.closed_at || new Date().toLocaleString('es-CO'))}</div>
  </div>

  <div class="divider-double"></div>

  <div>
    <div class="section-title text-center">CATEGORÍAS DE RECAUDO</div>
    <div class="divider"></div>
    ${
      data.sales_by_method.length === 0
        ? `<div class="text-center small">Sin ventas en el turno</div>`
        : data.sales_by_method
            .map(
              (s) => `
      <div class="row">
        <span>${escHtml(methodLabels[s.method.toLowerCase()] || s.method.toUpperCase())} (${s.count}):</span>
        <span class="text-bold">${fmt(s.total)}</span>
      </div>
    `
            )
            .join('')
    }
    <div class="divider"></div>
    <div class="row total-row">
      <span>TOTAL RECAUDADO:</span>
      <span>${fmt(totalSales)}</span>
    </div>
  </div>

  <div class="divider-double"></div>

  <div>
    <div class="section-title text-center">ARQUEO DE EFECTIVO</div>
    <div class="divider"></div>
    <div class="row">
      <span>Base Inicial:</span>
      <span>${fmt(data.initial_cash)}</span>
    </div>
    <div class="row">
      <span>(+) Efectivo Ventas:</span>
      <span>${fmt(efectivoSales)}</span>
    </div>
    ${
      (data.total_expenses ?? 0) > 0
        ? `
      <div class="row">
        <span>(-) Gastos Caja:</span>
        <span>-${fmt(data.total_expenses)}</span>
      </div>
    `
        : ''
    }
    <div class="divider"></div>
    <div class="row">
      <span class="text-bold">Esperado:</span>
      <span class="text-bold">${fmt(data.expected_cash)}</span>
    </div>
    <div class="row">
      <span class="text-bold">Contado:</span>
      <span class="text-bold">${fmt(data.actual_cash)}</span>
    </div>
    <div class="divider"></div>
    <div class="row total-row">
      <span>ARQUEO:</span>
      <span>${escHtml(diffLabel)}</span>
    </div>
  </div>

  ${
    data.notes
      ? `
    <div class="divider"></div>
    <div>
      <div class="text-bold small">Observaciones:</div>
      <div class="small">${escHtml(data.notes)}</div>
    </div>
  `
      : ''
  }

  <div class="divider-double"></div>

  <div style="margin-top: 22px;">
    <div class="row" style="margin-bottom: 18px;">
      <div style="width: 48%; border-top: 1px solid #000; text-align: center; padding-top: 3px;" class="small">
        Firma Cajero
      </div>
      <div style="width: 48%; border-top: 1px solid #000; text-align: center; padding-top: 3px;" class="small">
        Firma Admin
      </div>
    </div>
  </div>

  <div class="text-center small">AlcaldeLiquorBar POS — Reporte Interno</div>
</body>
</html>`;
}

export function generateWaiterShiftThermalHtml(
  data: WaiterShiftReportData,
  settingsOverride?: PrinterSettings
): string {
  const settings = settingsOverride ?? loadPrinterSettings();
  const ordersHtml =
    data.orders.length > 0
      ? data.orders
          .map(
            (o) => `
        <div class="row small">
          <span class="item-col-name">#${escHtml(o.invoice_number)} ${escHtml(o.table_or_reference)} (${escHtml(o.status)})</span>
          <span class="item-col-price">${fmt(o.total)}</span>
        </div>`
          )
          .join('')
      : '<div class="text-center small">Sin comandas registradas</div>';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>Resumen Turno - ${escHtml(data.waiter_name)}</title>
  <style>${buildThermalBaseStyles(settings)}</style>
</head>
<body>
  <div class="text-center">
    <div class="header-title">${escHtml(settings.businessName)}</div>
    <div class="small" style="margin-top: 2px;">REPORTE DE TURNO — TOMA PEDIDOS</div>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="text-bold">MESERO:</span>
    <span>${escHtml(data.waiter_name)}</span>
  </div>
  <div class="row">
    <span class="text-bold">FECHA:</span>
    <span>${escHtml(data.date)}</span>
  </div>

  <div class="divider"></div>
  <div class="section-title text-center">RESUMEN DE VENTAS</div>

  <div class="row">
    <span>Cobradas (${data.completed_count}):</span>
    <span class="text-bold">${fmt(data.total_completed)}</span>
  </div>
  <div class="row">
    <span>En Mesa (${data.pending_count}):</span>
    <span>${fmt(data.total_pending)}</span>
  </div>
  <div class="row">
    <span>Propinas:</span>
    <span class="text-bold">${fmt(data.total_tips)}</span>
  </div>

  <div class="divider"></div>
  <div class="section-title text-center">CÁLCULO DE SUELDO / TURNO</div>

  <div class="row">
    <span>Pago Base Turno:</span>
    <span>${fmt(data.base_salary)}</span>
  </div>
  <div class="row">
    <span>Comisión (${data.commission_percent}%):</span>
    <span>+${fmt(data.commission_earned)}</span>
  </div>
  <div class="row">
    <span>Propinas:</span>
    <span>+${fmt(data.total_tips)}</span>
  </div>

  <div class="divider-double"></div>
  <div class="row total-row">
    <span>TOTAL ESTIMADO:</span>
    <span>${fmt(data.estimated_earnings)}</span>
  </div>
  <div class="divider-double"></div>

  <div class="section-title">DETALLE COMANDAS (${data.orders.length})</div>
  ${ordersHtml}

  <div class="divider" style="margin-top: 8px;"></div>
  <div class="text-center small" style="margin-top: 4px;">
    Comprobante de entrega de turno.<br>
    AlcaldeLiquorBar POS Cloud
  </div>
</body>
</html>`;
}

// ─── Builders binarios ESC/POS (58mm = 32 cols, 80mm = 48 cols) ────────────────
function buildSaleReceiptEscPos(
  data: ReceiptData,
  settings: PrinterSettings,
  brandingOverride?: ReceiptBrandingSettings,
  verifyUrl?: string
): Uint8Array {
  const branding = brandingOverride ?? loadCachedReceiptSettings();
  const b = new EscPosBuilder(getPaperMetrics(settings.paperWidth, settings.fontDensity).columns);
  const isPre = Boolean(data.is_pre_cuenta);
  const bizName = branding.business_name || settings.businessName;
  const bizSub = branding.business_subtitle || settings.businessSubtitle;

  b.align('center')
    .bold(true)
    .size('tall')
    .line(bizName)
    .size('normal')
    .bold(false);
  if (bizSub) b.line(bizSub);
  if (branding.nit) b.line(`NIT: ${branding.nit}`);
  if (branding.address) b.line(branding.address);
  if (branding.phones) b.line(`Tel: ${branding.phones}`);

  b.hr('-')
    .bold(true)
    .line(isPre ? `PRE-CUENTA - ${data.reference}` : `FACTURA Nro: ${data.invoice_number}`)
    .bold(false)
    .line(data.date)
    .line(`Atendio: ${data.cashier} | ${data.reference}`)
    .hr('-');

  b.align('left');
  for (const it of data.items) {
    b.wrappedItem(it.quantity, it.name, fmt(it.subtotal));
  }

  b.hr('-');
  b.lr('Subtotal:', fmt(data.subtotal));
  if (data.discount > 0) b.lr('Descuento:', `-${fmt(data.discount)}`);
  if ((data.tip ?? 0) > 0) {
    b.lr('Propina:', `+${fmt(data.tip)}`);
  } else if (isPre) {
    const sug = Math.round(data.subtotal * 0.05);
    b.lr('Propina sug. (5%):', `+${fmt(sug)}`);
    b.lr('Total c/propina:', fmt(data.subtotal + sug));
  }

  b.hr('=');
  b.bold(true).size('tall').lr('TOTAL:', fmt(data.total)).size('normal').bold(false);
  b.hr('-');

  if (isPre) {
    b.align('center').bold(true).line('CUENTA ABIERTA - PENDIENTE').bold(false);
  } else {
    b.lr('Pago:', (data.payment_method || 'efectivo').toUpperCase());
    if (
      data.payment_method?.toLowerCase() === 'mixto' &&
      Array.isArray(data.payment_breakdown) &&
      data.payment_breakdown.length > 0
    ) {
      for (const p of data.payment_breakdown) {
        const lbl = PAYMENT_METHOD_LABELS[p.method.toLowerCase()] ?? p.method;
        b.lr(`  ${lbl}:`, fmt(p.amount));
      }
    }
    if (data.cash_received != null) {
      b.lr('Recibido:', fmt(data.cash_received));
      b.lr('Cambio:', fmt(data.change_given ?? 0));
    }
  }

  if (branding.show_qr && verifyUrl) {
    b.hr('-');
    b.qrCode(verifyUrl, settings.paperWidth === '58mm' ? 4 : 5);
    b.align('center').line('Escanea para validar pago');
  }

  b.hr('-')
    .align('center')
    .bold(true)
    .line(branding.footer_message || 'Gracias por su compra!')
    .bold(false);
  if (branding.legal_note) {
    b.line(branding.legal_note);
  }
  b.feed(4);

  if (data.open_drawer && settings.openDrawerOnCash) {
    b.openDrawer();
  }
  if (settings.cutPaper) {
    b.cut();
  }
  return b.build();
}

function buildCashCloseEscPos(data: CashCloseReportData, settings: PrinterSettings): Uint8Array {
  const b = new EscPosBuilder(getPaperMetrics(settings.paperWidth, settings.fontDensity).columns);
  const totalSales =
    data.total_sales ??
    data.sales_by_method.reduce((sum, s) => sum + Number(s.total ?? 0), 0);
  const efectivoSales =
    data.sales_by_method.find((s) => s.method.toLowerCase() === 'efectivo')?.total ?? 0;
  const diff = Number(data.difference ?? 0);

  b.align('center')
    .bold(true)
    .line(settings.businessName)
    .line('CIERRE Y ARQUEO DE CAJA')
    .bold(false)
    .hr('-')
    .align('left')
    .line(`Cajero: ${data.cashier_name || 'Cajero'}`)
    .line(`Apertura: ${data.opened_at || '-'}`)
    .line(`Cierre: ${data.closed_at || new Date().toLocaleString('es-CO')}`)
    .hr('=');

  b.align('center').bold(true).line('RECAUDO POR MEDIO').bold(false).align('left');
  for (const s of data.sales_by_method) {
    b.lr(`${s.method.toUpperCase()} (${s.count})`, fmt(s.total));
  }
  b.hr('-').bold(true).lr('TOTAL RECAUDADO:', fmt(totalSales)).bold(false).hr('=');

  b.align('center').bold(true).line('ARQUEO EFECTIVO').bold(false).align('left');
  b.lr('Base inicial:', fmt(data.initial_cash));
  b.lr('(+) Efectivo:', fmt(efectivoSales));
  if ((data.total_expenses ?? 0) > 0) b.lr('(-) Gastos:', `-${fmt(data.total_expenses)}`);
  b.lr('Esperado:', fmt(data.expected_cash));
  b.lr('Contado:', fmt(data.actual_cash));
  b.bold(true)
    .lr('Diferencia:', diff >= 0 ? `+${fmt(diff)}` : fmt(diff))
    .bold(false);

  if (data.notes) {
    b.hr('-').line(`Obs: ${data.notes}`);
  }
  b.hr('-').feed(4);
  if (settings.cutPaper) b.cut();
  return b.build();
}

function buildWaiterShiftEscPos(data: WaiterShiftReportData, settings: PrinterSettings): Uint8Array {
  const b = new EscPosBuilder(getPaperMetrics(settings.paperWidth, settings.fontDensity).columns);
  b.align('center')
    .bold(true)
    .line(settings.businessName)
    .line('REPORTE TURNO - MESERO')
    .bold(false)
    .hr('-')
    .align('left')
    .lr('MESERO:', data.waiter_name)
    .line(`FECHA: ${data.date}`)
    .hr('-')
    .lr(`Cobradas (${data.completed_count}):`, fmt(data.total_completed))
    .lr(`En mesa (${data.pending_count}):`, fmt(data.total_pending))
    .lr('Propinas:', fmt(data.total_tips))
    .hr('-')
    .lr('Pago base:', fmt(data.base_salary))
    .lr(`Comision (${data.commission_percent}%):`, `+${fmt(data.commission_earned)}`)
    .lr('Propinas:', `+${fmt(data.total_tips)}`)
    .hr('=')
    .bold(true)
    .lr('TOTAL ESTIMADO:', fmt(data.estimated_earnings))
    .bold(false)
    .hr('-');

  for (const o of data.orders) {
    b.lr(`#${o.invoice_number} ${o.table_or_reference}`, fmt(o.total));
  }
  b.feed(4);
  if (settings.cutPaper) b.cut();
  return b.build();
}

// ─── Despacho limpio de impresión sin botones encima del recibo ────────────────
function printHtmlViaHiddenIframe(html: string): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;

  try {
    const existing = document.getElementById('alb-thermal-print-frame');
    if (existing) existing.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'alb-thermal-print-frame';
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0px';
    iframe.style.height = '0px';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';

    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    const win = iframe.contentWindow;
    if (!doc || !win) {
      iframe.remove();
      return false;
    }

    doc.open();
    doc.write(html);
    doc.close();

    const cleanup = () => {
      setTimeout(() => {
        iframe.remove();
      }, 1500);
    };

    win.addEventListener('afterprint', cleanup, { once: true });

    setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        // fallback cleanup
      }
      setTimeout(() => {
        if (document.body.contains(iframe)) iframe.remove();
      }, 45_000);
    }, 180);

    return true;
  } catch {
    return false;
  }
}

function openCleanFallbackWindow(html: string): void {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  const autoHtmlScript = html.replace(
    '</body>',
    `<script>window.addEventListener('load',function(){setTimeout(function(){window.focus();window.print();},250);});</script></body>`
  );
  const autoBlob = new Blob([autoHtmlScript], { type: 'text/html;charset=utf-8' });
  const autoUrl = URL.createObjectURL(autoBlob);
  URL.revokeObjectURL(blobUrl);

  const w = 360;
  const h = 640;
  const left = Math.max(0, Math.round((window.screen.width - w) / 2));
  const top = Math.max(0, Math.round((window.screen.height - h) / 2));

  const printWindow = window.open(
    autoUrl,
    '_blank',
    `width=${w},height=${h},top=${top},left=${left},scrollbars=yes,resizable=yes,status=no,toolbar=no,menubar=no`
  );
  if (printWindow) {
    printWindow.addEventListener('load', () => URL.revokeObjectURL(autoUrl));
  } else {
    setTimeout(() => URL.revokeObjectURL(autoUrl), 5000);
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof window === 'undefined') return '';
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return window.btoa(binary);
}

async function dispatchPrintJob(opts: {
  html: string;
  escPosBytes: Uint8Array;
  jobName: string;
  jsonPayload?: unknown;
}): Promise<{ printed: boolean; method: PrintMethodResult }> {
  const settings = loadPrinterSettings();
  const metrics = getPaperMetrics(settings.paperWidth, settings.fontDensity);

  // 1. Web Serial explícito o conectado en modo auto
  if (
    settings.transport === 'serial' ||
    (settings.transport === 'auto' && isSerialConnected())
  ) {
    if (isSerialConnected()) {
      try {
        await writeSerialBytes(opts.escPosBytes);
        return { printed: true, method: 'escpos_serial' };
      } catch {
        // continúa al respaldo si se desconectó
      }
    }
  }

  // 2. Web Bluetooth explícito o conectado en modo auto
  if (
    settings.transport === 'bluetooth' ||
    (settings.transport === 'auto' && isBluetoothConnected())
  ) {
    if (isBluetoothConnected()) {
      try {
        await writeBluetoothBytes(opts.escPosBytes);
        return { printed: true, method: 'escpos_bluetooth' };
      } catch {
        // continúa al respaldo si se desconectó
      }
    }
  }

  // 3. RawBT en Android explícito
  if (settings.transport === 'rawbt') {
    sendBytesViaRawBt(opts.escPosBytes);
    return { printed: true, method: 'escpos_rawbt' };
  }

  // 4. Agente ESC/POS local/LAN si está configurado
  const configuredAgent =
    settings.agentUrl.trim() || process.env.NEXT_PUBLIC_PRINT_AGENT_URL?.trim() || '';
  if (
    configuredAgent &&
    (settings.transport === 'agent' || settings.transport === 'auto')
  ) {
    try {
      const res = await fetch(`${configuredAgent.replace(/\/$/, '')}/print-receipt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(typeof opts.jsonPayload === 'object' && opts.jsonPayload ? opts.jsonPayload : {}),
          paper_width: settings.paperWidth,
          escpos_base64: uint8ToBase64(opts.escPosBytes),
        }),
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        return { printed: true, method: 'escpos_local' };
      }
    } catch {
      // Si el agente no responde, continúa con sistema/navegador
    }
  }

  // 5. Puente nativo de la APK Android (PrintManager con tamaño exacto 58mm / 80mm)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const androidBridge = typeof window !== 'undefined' ? (window as any).AndroidPOSPrinter : null;
  if (androidBridge && typeof androidBridge.printHtml === 'function') {
    try {
      androidBridge.printHtml(opts.html, opts.jobName, metrics.paperMm);
      return { printed: true, method: 'android_native' };
    } catch {
      // sigue a iframe
    }
  }

  // 6. Impresión limpia por iframe oculto (sin botón "Imprimir" encima ni pestaña blob:)
  if (printHtmlViaHiddenIframe(opts.html)) {
    return { printed: true, method: 'browser_iframe' };
  }

  openCleanFallbackWindow(opts.html);
  return { printed: true, method: 'dedicated_window' };
}

export function getPrintMethodLabel(method: PrintMethodResult | string): string {
  switch (method) {
    case 'escpos_serial':
      return '🔌 Impresora USB/Serial';
    case 'escpos_bluetooth':
      return '📶 Impresora Bluetooth';
    case 'escpos_rawbt':
      return '📱 RawBT Android';
    case 'escpos_local':
      return '🖨️ Agente ESC/POS';
    case 'android_native':
      return '📱 Impresión Android';
    case 'browser_iframe':
      return '🖨️ Impresora del Sistema';
    default:
      return '🌐 Impresión Navegador';
  }
}

export function openReceiptInDedicatedWindow(payload: ReceiptData): void {
  if (typeof window === 'undefined') return;
  const settings = loadPrinterSettings();
  const html = generateThermalReceiptHtml(payload, settings);
  if (!printHtmlViaHiddenIframe(html)) {
    openCleanFallbackWindow(html);
  }
}

export async function printThermalReceipt(payload: ReceiptData): Promise<{
  printed: boolean;
  method: PrintMethodResult;
}> {
  const settings = loadPrinterSettings();
  const branding = loadCachedReceiptSettings();

  let verifyUrl: string | undefined;
  let enrichedPayload = payload;

  if (branding.show_qr && payload.sale_id) {
    verifyUrl = buildReceiptVerifyUrl(payload.sale_id, branding);
    if (!payload.qr_data_url) {
      try {
        const qrDataUrl = await QRCode.toDataURL(verifyUrl, {
          width: 150,
          margin: 1,
          errorCorrectionLevel: 'M',
        });
        enrichedPayload = { ...payload, qr_data_url: qrDataUrl };
      } catch {
        // continúa sin imagen QR si falla
      }
    }
  }

  return dispatchPrintJob({
    html: generateThermalReceiptHtml(enrichedPayload, settings, branding),
    escPosBytes: buildSaleReceiptEscPos(enrichedPayload, settings, branding, verifyUrl),
    jobName: `Ticket-${payload.invoice_number}`,
    jsonPayload: enrichedPayload,
  });
}

export function openCashCloseInDedicatedWindow(data: CashCloseReportData): void {
  if (typeof window === 'undefined') return;
  const settings = loadPrinterSettings();
  void dispatchPrintJob({
    html: generateCashCloseThermalHtml(data, settings),
    escPosBytes: buildCashCloseEscPos(data, settings),
    jobName: `Cierre-Caja-${data.session_id || 'turno'}`,
    jsonPayload: { type: 'cash_close', ...data },
  });
}

export async function printFullCashSessionClose(
  session: {
    id: string;
    opened_at?: string;
    closed_at?: string | null;
    initial_cash: number;
    expected_cash?: number | null;
    actual_cash?: number | null;
    difference?: number | null;
    notes?: string | null;
    profiles?: { full_name: string } | null;
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseClient: any
): Promise<void> {
  const { data: sales } = await supabaseClient
    .from('sales')
    .select('payment_method, payment_breakdown, total, subtotal, status')
    .eq('cash_session_id', session.id);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const completedSales = (sales ?? []).filter((s: any) =>
    ['completada', 'paid', 'completed'].includes(String(s.status))
  );

  const map = new Map<string, { count: number; total: number }>();
  for (const s of completedSales) {
    const parts = expandSalePayments(s);
    for (const part of parts) {
      const m = part.method;
      if (!map.has(m)) map.set(m, { count: 0, total: 0 });
      const cur = map.get(m)!;
      cur.count += 1;
      cur.total += part.amount;
    }
  }

  const salesByMethod = Array.from(map.entries()).map(([method, v]) => ({
    method,
    ...v,
  }));

  const { data: expData } = await supabaseClient
    .from('expenses')
    .select('amount, from_cash_drawer')
    .eq('session_id', session.id);

  const totalExpenses = (expData ?? []).reduce(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (sum: number, e: any) => sum + (e.from_cash_drawer ? Number(e.amount) : 0),
    0
  );

  const totalSales = salesByMethod.reduce((sum, s) => sum + s.total, 0);
  const efectivoSales =
    salesByMethod.find((s) => s.method.toLowerCase() === 'efectivo')?.total ?? 0;
  const initial = Number(session.initial_cash ?? 0);
  const expected = session.expected_cash ?? initial + efectivoSales - totalExpenses;
  const actual = session.actual_cash ?? expected;
  const diff = session.difference ?? actual - expected;

  openCashCloseInDedicatedWindow({
    session_id: session.id,
    opened_at: session.opened_at ? new Date(session.opened_at).toLocaleString('es-CO') : undefined,
    closed_at: session.closed_at
      ? new Date(session.closed_at).toLocaleString('es-CO')
      : new Date().toLocaleString('es-CO'),
    cashier_name: session.profiles?.full_name ?? 'Cajero',
    initial_cash: initial,
    expected_cash: expected,
    actual_cash: actual,
    difference: diff,
    notes: session.notes ?? undefined,
    sales_by_method: salesByMethod,
    total_expenses: totalExpenses,
    total_sales: totalSales,
  });
}

export function openWaiterShiftInDedicatedWindow(data: WaiterShiftReportData): void {
  if (typeof window === 'undefined') return;
  const settings = loadPrinterSettings();
  void dispatchPrintJob({
    html: generateWaiterShiftThermalHtml(data, settings),
    escPosBytes: buildWaiterShiftEscPos(data, settings),
    jobName: `Turno-${data.waiter_name}`,
    jsonPayload: { type: 'waiter_shift', ...data },
  });
}

export async function printTestTicket(): Promise<{
  printed: boolean;
  method: PrintMethodResult;
}> {
  const settings = loadPrinterSettings();
  const sample: ReceiptData = {
    sale_id: '00000000-0000-0000-0000-000000000001',
    invoice_number: 'PRUEBA-001',
    date: new Date().toLocaleString('es-CO'),
    cashier: 'Super Admin',
    reference: `Ancho ${settings.paperWidth}`,
    payment_method: 'efectivo',
    items: [
      { name: 'Cerveza Aguila Light 330ml', quantity: 2, subtotal: 10000 },
      { name: 'Aguardiente Antioqueno 750ml', quantity: 1, subtotal: 60000 },
    ],
    subtotal: 70000,
    discount: 0,
    tip: 0,
    total: 70000,
    cash_received: 100000,
    change_given: 30000,
    open_drawer: false,
  };
  return printThermalReceipt(sample);
}
