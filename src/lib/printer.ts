export interface ReceiptData {
  invoice_number: number | string;
  date: string;
  cashier: string;
  reference: string;
  payment_method: string;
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

const fmt = (n?: number | null) =>
  `$${Math.round(Number(n ?? 0)).toLocaleString('es-CO')}`;

/**
 * Genera el documento HTML completo y optimizado para rollo de impresora térmica (80mm / 58mm).
 */
export function generateThermalReceiptHtml(data: ReceiptData): string {
  const isPreCuenta = Boolean(data.is_pre_cuenta);

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${isPreCuenta ? 'Pre-cuenta' : 'Factura'} #${data.invoice_number} - AlcaldeLiquorBar</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 0mm !important;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      width: 74mm;
      max-width: 76mm;
      margin: 0 auto;
      padding: 4mm 2mm 10mm 2mm;
      font-family: 'Courier New', Courier, monospace;
      font-size: 12px;
      line-height: 1.25;
      color: #000;
      background: #fff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .text-bold { font-weight: bold; }
    .divider {
      border-top: 1px dashed #000;
      margin: 6px 0;
    }
    .header-title {
      font-size: 16px;
      font-weight: bold;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .row {
      display: flex;
      justify-content: space-between;
      margin: 2px 0;
      font-size: 11.5px;
    }
    .item-col-name {
      flex: 1;
      padding-right: 4px;
      word-break: break-word;
    }
    .item-col-price {
      white-space: nowrap;
      text-align: right;
      font-weight: 600;
    }
    .total-row {
      font-size: 15px;
      font-weight: bold;
      margin: 4px 0;
    }
    .actions-bar {
      margin-bottom: 10px;
      padding: 6px;
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      text-align: center;
    }
    .btn-action {
      background: #0f172a;
      color: #fff;
      padding: 7px 14px;
      font-weight: bold;
      border: none;
      cursor: pointer;
      font-size: 12px;
      border-radius: 4px;
      margin: 0 4px;
    }
    .btn-secondary {
      background: #64748b;
    }
    @media print {
      .no-print {
        display: none !important;
      }
      body {
        width: 100% !important;
        margin: 0 !important;
        padding: 1.5mm 1.5mm 3mm 1.5mm !important;
      }
    }
  </style>
</head>
<body>
  <div class="no-print actions-bar">
    <button class="btn-action" onclick="window.print()">🖨️ Imprimir Ticket</button>
    <button class="btn-action btn-secondary" onclick="window.close()">Cerrar Ventana</button>
  </div>

  <div class="text-center">
    <div class="header-title">ALCALDE LIQUOR BAR</div>
    <div style="font-size: 11px;">Licorera y Barra — Sede Principal</div>
    <div class="divider"></div>
    <div class="text-bold" style="font-size: 13px;">
      ${isPreCuenta ? `PRE-CUENTA · Mesa: ${data.reference}` : `FACTURA N°: ${data.invoice_number}`}
    </div>
    <div style="font-size: 11px;">${data.date}</div>
    <div style="font-size: 11px;">Atendió: ${data.cashier} | ${data.reference}</div>
  </div>

  <div class="divider"></div>

  <!-- Detalle de Ítems -->
  <div>
    ${data.items
      .map(
        (it) => `
      <div class="row">
        <span class="item-col-name">${it.quantity}× ${it.name}</span>
        <span class="item-col-price">${fmt(it.subtotal)}</span>
      </div>
    `
      )
      .join('')}
  </div>

  <div class="divider"></div>

  <!-- Totales -->
  <div>
    <div class="row">
      <span>Subtotal:</span>
      <span>${fmt(data.subtotal)}</span>
    </div>
    ${
      data.discount > 0
        ? `
      <div class="row">
        <span>Descuento:</span>
        <span>-${fmt(data.discount)}</span>
      </div>
    `
        : ''
    }
    ${
      (data.tip ?? 0) > 0
        ? `
      <div class="row">
        <span>Propina voluntaria:</span>
        <span>+${fmt(data.tip)}</span>
      </div>
    `
        : isPreCuenta
        ? `
      <div class="row" style="font-size: 11px; color: #444;">
        <span>Propina sugerida (5%):</span>
        <span>+${fmt(Math.round(data.subtotal * 0.05))}</span>
      </div>
      <div class="row text-bold" style="font-size: 11px;">
        <span>Total con propina (5%):</span>
        <span>${fmt(data.subtotal + Math.round(data.subtotal * 0.05))}</span>
      </div>
    `
        : ''
    }
    <div class="divider"></div>
    <div class="row total-row">
      <span>TOTAL:</span>
      <span>${fmt(data.total)}</span>
    </div>
  </div>

  <div class="divider"></div>

  <!-- Información de Pago -->
  <div>
    ${
      isPreCuenta
        ? `
      <div class="text-center text-bold" style="padding: 4px 0; font-size: 12px; border: 1px solid #000; margin: 3px 0;">
        CUENTA ABIERTA — PENDIENTE DE COBRO
      </div>
    `
        : `
      <div class="row">
        <span>Método de Pago:</span>
        <span class="text-bold">${(data.payment_method || 'efectivo').toUpperCase()}</span>
      </div>
      ${
        data.cash_received != null
          ? `
        <div class="row">
          <span>Efectivo Recibido:</span>
          <span>${fmt(data.cash_received)}</span>
        </div>
        <div class="row">
          <span>Devuelta / Cambio:</span>
          <span class="text-bold">${fmt(data.change_given ?? 0)}</span>
        </div>
      `
          : ''
      }
    `
    }
  </div>

  <div class="divider"></div>

  <!-- Pie de página -->
  <div class="text-center" style="font-size: 10.5px; margin-top: 6px;">
    <div class="text-bold">¡Gracias por su compra!</div>
    <div style="font-size: 9.5px; margin-top: 4px; line-height: 1.2;">
      Prohibido el expendio de bebidas embriagantes a menores de edad — Ley 124 de 1994
    </div>
  </div>

  <script>
    window.addEventListener('load', function() {
      setTimeout(function() {
        window.focus();
        window.print();
      }, 300);
    });
  </script>
</body>
</html>`;
}

/**
 * Abre el ticket en una VENTANA AISLADA EMERGENTE para que el POS nunca se congele ni se cierre.
 * Si el navegador bloquea la ventana emergente, utiliza un iframe oculto como respaldo inmediato.
 */
export function openReceiptInDedicatedWindow(payload: ReceiptData): void {
  if (typeof window === 'undefined') return;

  const width = 420;
  const height = 700;
  const left = Math.max(0, Math.round((window.screen.width - width) / 2));
  const top = Math.max(0, Math.round((window.screen.height - height) / 2));

  const html = generateThermalReceiptHtml(payload);

  // Usar Blob URL para evitar restricciones de CSP con document.write
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);

  const printWindow = window.open(
    blobUrl,
    '_blank',
    `width=${width},height=${height},top=${top},left=${left},scrollbars=yes,resizable=yes,status=no,toolbar=no,menubar=no`
  );

  // Liberar el Blob URL después de que la ventana lo cargue
  if (printWindow) {
    printWindow.addEventListener('load', () => {
      URL.revokeObjectURL(blobUrl);
    });
  } else {
    // Respaldo: abrir en nueva pestaña si el popup fue bloqueado
    const link = document.createElement('a');
    link.href = blobUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    link.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  }
}

/**
 * Función principal de impresión:
 * 1. Intenta enviar al agente local de red/USB si está configurado explícitamente.
 * 2. Si no, abre directamente la tirilla en su ventana emergente independiente.
 */
export async function printThermalReceipt(payload: ReceiptData): Promise<{
  printed: boolean;
  method: 'escpos_local' | 'dedicated_window';
}> {
  const agentUrl = process.env.NEXT_PUBLIC_PRINT_AGENT_URL;

  // Si hay un agente local explícito configurado (e.g. en entorno de red local)
  if (agentUrl && agentUrl.trim() !== '') {
    try {
      const res = await fetch(`${agentUrl}/print-receipt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) {
        return { printed: true, method: 'escpos_local' };
      }
    } catch {
      // Si falla el agente, usa la ventana emergente
    }
  }

  // Apertura directa en ventana independiente
  openReceiptInDedicatedWindow(payload);
  return { printed: true, method: 'dedicated_window' };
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

export function generateCashCloseThermalHtml(data: CashCloseReportData): string {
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
      ? 'CUADRADO EXACTO ($0)'
      : diff > 0
      ? `SOBRANTE (+${fmt(diff)})`
      : `FALTANTE (${fmt(diff)})`;

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>Cierre de Caja - AlcaldeLiquorBar</title>
  <style>
    @page {
      size: 80mm auto;
      margin: 0mm !important;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    body {
      width: 74mm;
      max-width: 76mm;
      margin: 0 auto;
      padding: 4mm 2mm 10mm 2mm;
      font-family: 'Courier New', Courier, monospace;
      font-size: 11.5px;
      line-height: 1.25;
      color: #000;
      background: #fff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .text-bold { font-weight: bold; }
    .divider { border-top: 1px dashed #000; margin: 6px 0; }
    .divider-double { border-top: 2px dashed #000; margin: 8px 0; }
    .header-title { font-size: 15px; font-weight: bold; text-transform: uppercase; }
    .section-title { font-size: 12px; font-weight: bold; text-transform: uppercase; margin: 4px 0 2px 0; }
    .row { display: flex; justify-content: space-between; margin: 2px 0; }
    .total-row { font-size: 13.5px; font-weight: bold; margin: 4px 0; }
    .actions-bar {
      margin-bottom: 10px;
      padding: 6px;
      background: #f1f5f9;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      text-align: center;
    }
    .btn-action {
      background: #0f172a;
      color: #fff;
      padding: 7px 14px;
      font-weight: bold;
      border: none;
      cursor: pointer;
      font-size: 12px;
      border-radius: 4px;
      margin: 0 4px;
    }
    @media print {
      .no-print { display: none !important; }
      body { width: 100% !important; margin: 0 !important; padding: 1.5mm !important; }
    }
  </style>
</head>
<body>
  <div class="no-print actions-bar">
    <button class="btn-action" onclick="window.print()">🖨️ Imprimir Cierre</button>
    <button class="btn-action" style="background: #64748b;" onclick="window.close()">Cerrar</button>
  </div>

  <div class="text-center">
    <div class="header-title">ALCALDE LIQUOR BAR</div>
    <div>COMPROBANTE DE CIERRE Y ARQUEO</div>
    <div class="divider"></div>
    <div style="font-size: 11px;">Cajero: ${data.cashier_name || 'Cajero de Turno'}</div>
    <div style="font-size: 10.5px;">Apertura: ${data.opened_at || '—'}</div>
    <div style="font-size: 10.5px;">Cierre: ${data.closed_at || new Date().toLocaleString('es-CO')}</div>
  </div>

  <div class="divider-double"></div>

  <!-- Desglose por método de pago -->
  <div>
    <div class="section-title text-center">CATEGORÍAS DE RECAUDO</div>
    <div class="divider"></div>
    ${
      data.sales_by_method.length === 0
        ? `<div class="text-center" style="font-size: 11px;">Sin ventas en el turno</div>`
        : data.sales_by_method
            .map(
              (s) => `
      <div class="row">
        <span>${methodLabels[s.method.toLowerCase()] || s.method.toUpperCase()} (${s.count}):</span>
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

  <!-- Cuadre de efectivo físico -->
  <div>
    <div class="section-title text-center">ARQUEO FÍSICO DE CAJA (EFECTIVO)</div>
    <div class="divider"></div>
    <div class="row">
      <span>Base Inicial en Caja:</span>
      <span>${fmt(data.initial_cash)}</span>
    </div>
    <div class="row">
      <span>(+) Ventas en Efectivo:</span>
      <span>${fmt(efectivoSales)}</span>
    </div>
    ${
      (data.total_expenses ?? 0) > 0
        ? `
      <div class="row">
        <span>(-) Egresos / Gastos Caja:</span>
        <span>-${fmt(data.total_expenses)}</span>
      </div>
    `
        : ''
    }
    <div class="divider"></div>
    <div class="row">
      <span class="text-bold">Efectivo Esperado:</span>
      <span class="text-bold">${fmt(data.expected_cash)}</span>
    </div>
    <div class="row">
      <span class="text-bold">Efectivo Físico Contado:</span>
      <span class="text-bold">${fmt(data.actual_cash)}</span>
    </div>
    <div class="divider"></div>
    <div class="row total-row" style="color: ${diff === 0 ? '#000' : diff < 0 ? '#b91c1c' : '#15803d'};">
      <span>ESTADO ARQUEO:</span>
      <span>${diffLabel}</span>
    </div>
  </div>

  ${
    data.notes
      ? `
    <div class="divider"></div>
    <div>
      <div class="text-bold">Observaciones:</div>
      <div style="font-size: 10.5px;">${data.notes}</div>
    </div>
  `
      : ''
  }

  <div class="divider-double"></div>

  <!-- Firmas de entrega -->
  <div style="margin-top: 25px;">
    <div class="row" style="margin-bottom: 25px;">
      <div style="width: 48%; border-top: 1px solid #000; text-align: center; font-size: 10px; padding-top: 3px;">
        Firma Cajero
      </div>
      <div style="width: 48%; border-top: 1px solid #000; text-align: center; font-size: 10px; padding-top: 3px;">
        Firma Administrador
      </div>
    </div>
  </div>

  <div class="text-center" style="font-size: 9.5px; margin-top: 6px;">
    AlcaldeLiquorBar POS — Reporte Interno
  </div>

  <script>
    window.addEventListener('load', function() {
      setTimeout(function() {
        window.focus();
        window.print();
      }, 300);
    });
  </script>
</body>
</html>`;
}

/**
 * Abre el comprobante de cierre de caja en una ventana emergente dedicada.
 */
export function openCashCloseInDedicatedWindow(data: CashCloseReportData): void {
  if (typeof window === 'undefined') return;

  const width = 420;
  const height = 700;
  const left = Math.max(0, Math.round((window.screen.width - width) / 2));
  const top = Math.max(0, Math.round((window.screen.height - height) / 2));

  const html = generateCashCloseThermalHtml(data);

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);

  const printWindow = window.open(
    blobUrl,
    '_blank',
    `width=${width},height=${height},top=${top},left=${left},scrollbars=yes,resizable=yes`
  );

  if (printWindow) {
    printWindow.addEventListener('load', () => {
      URL.revokeObjectURL(blobUrl);
    });
  } else {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    link.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  }
}

/**
 * Consulta las ventas y egresos de cualquier sesión de caja (abierta o cerrada)
 * y abre automáticamente el comprobante de cierre térmico en una ventana dedicada.
 */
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
  supabaseClient: any
): Promise<void> {
  const { data: sales } = await supabaseClient
    .from('sales')
    .select('payment_method, total, subtotal, status')
    .eq('cash_session_id', session.id);

  const completedSales = (sales ?? []).filter((s: any) =>
    ['completada', 'paid', 'completed'].includes(String(s.status))
  );

  const map = new Map<string, { count: number; total: number }>();
  for (const s of completedSales) {
    const m = s.payment_method ?? 'efectivo';
    if (!map.has(m)) map.set(m, { count: 0, total: 0 });
    const cur = map.get(m)!;
    cur.count += 1;
    cur.total += Number(s.total ?? s.subtotal ?? 0);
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
    (sum: number, e: any) => sum + (e.from_cash_drawer ? Number(e.amount) : 0),
    0
  );

  const totalSales = salesByMethod.reduce((sum, s) => sum + s.total, 0);
  const efectivoSales = salesByMethod.find((s) => s.method.toLowerCase() === 'efectivo')?.total ?? 0;
  const initial = Number(session.initial_cash ?? 0);
  const expected = session.expected_cash ?? (initial + efectivoSales - totalExpenses);
  const actual = session.actual_cash ?? expected;
  const diff = session.difference ?? (actual - expected);

  openCashCloseInDedicatedWindow({
    session_id: session.id,
    opened_at: session.opened_at ? new Date(session.opened_at).toLocaleString('es-CO') : undefined,
    closed_at: session.closed_at ? new Date(session.closed_at).toLocaleString('es-CO') : new Date().toLocaleString('es-CO'),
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

// ─── TICKET TÉRMICO DE TURNO / VENTAS DE MESERO (TOMA PEDIDOS) ───────────────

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

export function generateWaiterShiftThermalHtml(data: WaiterShiftReportData): string {
  const ordersHtml = data.orders.length > 0
    ? data.orders
        .map(
          (o) => `
        <div class="row" style="font-size: 10px;">
          <span>#${o.invoice_number} ${o.table_or_reference} (${o.status})</span>
          <span class="text-bold">${fmt(o.total)}</span>
        </div>`
        )
        .join('')
    : '<div class="text-center" style="font-size: 10px; color: #555;">Sin comandas registradas</div>';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>Resumen Turno - ${data.waiter_name}</title>
  <style>
    @page { size: 80mm auto; margin: 0mm !important; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      width: 74mm;
      max-width: 76mm;
      margin: 0 auto;
      padding: 4mm 2mm 10mm 2mm;
      font-family: 'Courier New', Courier, monospace;
      font-size: 11px;
      line-height: 1.25;
      color: #000;
      background: #fff;
    }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .text-bold { font-weight: bold; }
    .divider { border-top: 1px dashed #000; margin: 6px 0; }
    .divider-double { border-top: 2px dashed #000; margin: 8px 0; }
    .header-title { font-size: 14px; font-weight: bold; text-transform: uppercase; }
    .section-title { font-size: 11px; font-weight: bold; text-transform: uppercase; margin: 4px 0 2px 0; }
    .row { display: flex; justify-content: space-between; margin: 2px 0; }
    .total-row { font-size: 13px; font-weight: bold; margin: 4px 0; }
    .print-actions { margin-top: 15px; text-align: center; }
    .btn-print {
      background: #000; color: #fff; border: none; padding: 8px 16px;
      font-size: 12px; font-weight: bold; border-radius: 4px; cursor: pointer;
    }
    @media print {
      .print-actions { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="text-center">
    <div class="header-title">ALCALDE LIQUOR BAR</div>
    <div style="font-size: 10px; margin-top: 2px;">REPORTE DE TURNO — TOMA PEDIDOS</div>
  </div>

  <div class="divider"></div>

  <div class="row">
    <span class="text-bold">MESERO:</span>
    <span>${data.waiter_name}</span>
  </div>
  <div class="row">
    <span class="text-bold">FECHA:</span>
    <span>${data.date}</span>
  </div>

  <div class="divider"></div>
  <div class="section-title text-center">RESUMEN DE VENTAS</div>

  <div class="row">
    <span>Comandas Cobradas (${data.completed_count}):</span>
    <span class="text-bold">${fmt(data.total_completed)}</span>
  </div>
  <div class="row">
    <span>Por Cobrar en Mesa (${data.pending_count}):</span>
    <span>${fmt(data.total_pending)}</span>
  </div>
  <div class="row">
    <span>Propinas Generadas:</span>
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

  <div class="section-title">DETALLE DE COMANDAS (${data.orders.length})</div>
  ${ordersHtml}

  <div class="divider" style="margin-top: 10px;"></div>
  <div class="text-center" style="font-size: 9.5px; margin-top: 8px; color: #444;">
    Comprobante de entrega de turno.<br>
    AlcaldeLiquorBar POS Cloud
  </div>

  <div class="print-actions">
    <button class="btn-print" onclick="window.print()">🖨️ Imprimir Ticket</button>
  </div>

  <script>
    window.addEventListener('load', function() {
      setTimeout(function() {
        window.print();
      }, 350);
    });
  </script>
</body>
</html>`;
}

export function openWaiterShiftInDedicatedWindow(data: WaiterShiftReportData): void {
  if (typeof window === 'undefined') return;

  const width = 420;
  const height = 700;
  const left = Math.max(0, Math.round((window.screen.width - width) / 2));
  const top = Math.max(0, Math.round((window.screen.height - height) / 2));

  const html = generateWaiterShiftThermalHtml(data);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);

  const printWindow = window.open(
    blobUrl,
    '_blank',
    `width=${width},height=${height},top=${top},left=${left},scrollbars=yes,resizable=yes`
  );

  if (printWindow) {
    printWindow.addEventListener('load', () => {
      URL.revokeObjectURL(blobUrl);
    });
  } else {
    const link = document.createElement('a');
    link.href = blobUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    link.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
  }
}
