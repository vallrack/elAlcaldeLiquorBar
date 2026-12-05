import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const cleanId = String(id ?? '').trim();

    if (!UUID_REGEX.test(cleanId)) {
      return NextResponse.json({ found: false, error: 'Código de factura inválido' }, { status: 400 });
    }

    const supabaseAdmin = getAdminClient();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { found: false, error: 'Configuración de servidor incompleta' },
        { status: 500 }
      );
    }

    // 1. Intentar RPC si ya se corrió migración 012
    const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('verify_invoice_public', {
      p_sale_id: cleanId,
    });
    if (!rpcErr && rpcData) {
      return NextResponse.json(rpcData);
    }

    // 2. Consulta directa segura como respaldo
    let targetId = cleanId;
    const { data: saleInitial, error: saleErr } = await supabaseAdmin
      .from('sales')
      .select('*')
      .eq('id', cleanId)
      .maybeSingle();

    if (saleErr || !saleInitial) {
      return NextResponse.json({ found: false }, { status: 404 });
    }

    let sale = saleInitial;
    if (saleInitial.merged_into_sale_id) {
      targetId = String(saleInitial.merged_into_sale_id);
      const { data: mergedSale } = await supabaseAdmin
        .from('sales')
        .select('*')
        .eq('id', targetId)
        .maybeSingle();
      if (mergedSale) sale = mergedSale;
    }

    const [{ data: items }, { data: biz }] = await Promise.all([
      supabaseAdmin
        .from('sale_items')
        .select('quantity, subtotal, products(name)')
        .eq('sale_id', targetId),
      supabaseAdmin
        .from('receipt_settings')
        .select('business_name, business_subtitle, nit, address, phones, logo_url')
        .eq('id', 1)
        .maybeSingle(),
    ]);

    const status = String(sale.status ?? 'pendiente');
    const paid = ['completada', 'paid', 'completed'].includes(status);

    return NextResponse.json({
      found: true,
      id: sale.id,
      invoice_number: sale.invoice_number,
      status,
      paid,
      table_or_reference: sale.table_or_reference,
      payment_method: sale.payment_method,
      payment_breakdown: sale.payment_breakdown ?? null,
      subtotal: Number(sale.subtotal ?? 0),
      discount: Number(sale.discount ?? 0),
      tip_amount: Number(sale.tip_amount ?? 0),
      total: Number(sale.total ?? sale.subtotal ?? 0),
      created_at: sale.created_at,
      completed_at: sale.completed_at ?? sale.paid_at ?? null,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      items: (items ?? []).map((it: any) => ({
        name: it.products?.name ?? 'Producto',
        quantity: Number(it.quantity ?? 0),
        subtotal: Number(it.subtotal ?? 0),
      })),
      business: {
        name: biz?.business_name ?? 'ALCALDE LIQUOR BAR',
        subtitle: biz?.business_subtitle ?? '',
        nit: biz?.nit ?? '',
        address: biz?.address ?? '',
        phones: biz?.phones ?? '',
        logo_url: biz?.logo_url ?? '',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { found: false, error: err instanceof Error ? err.message : 'Error consultando factura' },
      { status: 500 }
    );
  }
}
