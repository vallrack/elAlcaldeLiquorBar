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

/**
 * Envía la tirilla al agente ESC/POS local (printer_service.py).
 * Si el agente no responde, llama a window.print() como respaldo.
 */
export async function printThermalReceipt(payload: ReceiptData): Promise<{
  printed: boolean;
  method: 'escpos_local' | 'browser_fallback';
}> {
  const agentUrl =
    process.env.NEXT_PUBLIC_PRINT_AGENT_URL ?? 'http://127.0.0.1:5050';

  try {
    const res = await fetch(`${agentUrl}/print-receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    });

    if (!res.ok) throw new Error(`Error agente: ${res.status}`);
    return { printed: true, method: 'escpos_local' };
  } catch {
    if (typeof window !== 'undefined') {
      window.print();
    }
    return { printed: true, method: 'browser_fallback' };
  }
}
