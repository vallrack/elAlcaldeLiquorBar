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

/**
 * POST /api/caja/recover-shift
 * Reabre el último turno cerrado automáticamente (si no hay uno abierto)
 * y restaura las cuentas por cobrar (`sales.status = 'pendiente'`) anuladas en ese cierre.
 */
export async function POST(req: NextRequest) {
  const supabaseAdmin = getAdminClient();
  if (!supabaseAdmin) {
    return NextResponse.json(
      { error: 'Variables de Supabase no configuradas en el servidor' },
      { status: 500 }
    );
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
  }

  const token = authHeader.replace('Bearer ', '');
  const {
    data: { user },
    error: authErr,
  } = await supabaseAdmin.auth.getUser(token);

  if (authErr || !user) {
    return NextResponse.json({ error: 'Sesión inválida' }, { status: 401 });
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, active')
    .eq('id', user.id)
    .single();

  if (!profile?.active || profile.role !== 'super_admin') {
    return NextResponse.json(
      { error: 'Acceso exclusivo para Super Admin: solo Super Admin puede recuperar turnos y cuentas.' },
      { status: 403 }
    );
  }

  let body: { sessionId?: string | null } = {};
  try {
    body = (await req.json()) as { sessionId?: string | null };
  } catch {
    body = {};
  }

  // 1. Intentar RPC atómico (migración 018)
  const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc(
    'recover_closed_shift_pending_accounts',
    {
      p_session_id: body.sessionId ?? null,
      p_actor_id: profile.id,
    }
  );
  if (!rpcErr && rpcData) {
    return NextResponse.json({ ok: true, result: rpcData, method: 'rpc' });
  }

  // 2. Respaldo directo en servidor con service_role
  const { data: openSess } = await supabaseAdmin
    .from('cash_sessions')
    .select('id')
    .in('status', ['abierta', 'open'])
    .order('opened_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  let destSessionId: string | null = openSess?.id ?? null;
  let reopened = false;

  if (!destSessionId) {
    const targetQuery = body.sessionId
      ? supabaseAdmin.from('cash_sessions').select('id, notes').eq('id', body.sessionId).maybeSingle()
      : supabaseAdmin
          .from('cash_sessions')
          .select('id, notes')
          .in('status', ['cerrada', 'closed'])
          .order('closed_at', { ascending: false })
          .limit(1)
          .maybeSingle();
    const { data: targetSess } = await targetQuery;

    if (targetSess?.id) {
      const prevNotes = String(targetSess.notes ?? '').trim();
      const nextNotes = prevNotes.includes('Reabierto para recuperar')
        ? prevNotes
        : prevNotes
          ? `${prevNotes} | Reabierto para recuperar cuentas por cobrar`
          : 'Reabierto para recuperar cuentas por cobrar';

      const { error: reErr } = await supabaseAdmin
        .from('cash_sessions')
        .update({
          status: 'abierta',
          closed_at: null,
          actual_cash: null,
          difference: null,
          auto_closed: false,
          notes: nextNotes,
        })
        .eq('id', targetSess.id);
      if (!reErr) {
        destSessionId = targetSess.id;
        reopened = true;
      }
    }
  }

  const sinceIso = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
  const minShiftIso = '2026-12-18T00:00:00-05:00';

  const [auditRes, movRes, manualAuditRes, uncompletedRes] = await Promise.all([
    supabaseAdmin
      .from('audit_logs')
      .select('target_id')
      .eq('action', 'CANCEL_PENDING_ON_CASH_CLOSE')
      .gte('created_at', sinceIso),
    supabaseAdmin
      .from('stock_movements')
      .select('reference_id, reason')
      .eq('type', 'cancellation')
      .gte('created_at', sinceIso),
    supabaseAdmin
      .from('audit_logs')
      .select('target_id')
      .in('action', ['CANCEL_PENDING_ORDER', 'VOID_SALE', 'DELETE_ORDER'])
      .gte('created_at', sinceIso),
    supabaseAdmin
      .from('sales')
      .select('id')
      .eq('status', 'anulada')
      .is('completed_at', null)
      .is('paid_at', null)
      .is('payment_method', null)
      .gte('created_at', minShiftIso),
  ]);

  const manualCancelledIds = new Set<string>(
    (manualAuditRes.data ?? []).map((a) => String(a.target_id)).filter(Boolean)
  );
  const candidateIds = new Set<string>();
  for (const a of auditRes.data ?? []) {
    if (a.target_id) candidateIds.add(String(a.target_id));
  }
  for (const m of movRes.data ?? []) {
    const r = String(m.reason ?? '');
    if (
      m.reference_id &&
      (r.startsWith('Reintegro por cierre') || r.startsWith('Reintegro por inicio de nuevo turno'))
    ) {
      candidateIds.add(String(m.reference_id));
    }
  }
  for (const s of uncompletedRes.data ?? []) {
    if (s.id && !manualCancelledIds.has(String(s.id))) {
      candidateIds.add(String(s.id));
    }
  }

  let recoveredCount = 0;
  let recoveredTotal = 0;

  if (candidateIds.size > 0) {
    const { data: cancelledSales } = await supabaseAdmin
      .from('sales')
      .select('id, invoice_number, subtotal, tip_amount, stock_deducted')
      .in('id', Array.from(candidateIds))
      .eq('status', 'anulada')
      .gte('created_at', minShiftIso)
      .order('created_at', { ascending: true });

    for (const s of cancelledSales ?? []) {
      if (!s.stock_deducted) {
        const { data: items } = await supabaseAdmin
          .from('sale_items')
          .select('product_id, quantity, products(is_combo)')
          .eq('sale_id', s.id);

        for (const it of (items ?? []) as unknown as {
          product_id: string;
          quantity: number;
          products?: { is_combo?: boolean } | null;
        }[]) {
          if (it.products?.is_combo) {
            const { data: comps } = await supabaseAdmin
              .from('combo_items')
              .select('component_product_id, quantity_deducted')
              .eq('parent_combo_id', it.product_id);
            for (const c of comps ?? []) {
              const { data: prod } = await supabaseAdmin
                .from('products')
                .select('stock')
                .eq('id', c.component_product_id)
                .maybeSingle();
              if (prod) {
                const before = Number(prod.stock ?? 0);
                const qty = Number(it.quantity ?? 0) * Number(c.quantity_deducted ?? 0);
                const after = before - qty;
                await supabaseAdmin
                  .from('products')
                  .update({ stock: after, updated_at: new Date().toISOString() })
                  .eq('id', c.component_product_id);
                await supabaseAdmin.from('stock_movements').insert({
                  product_id: c.component_product_id,
                  type: 'sale',
                  quantity: -qty,
                  stock_before: before,
                  stock_after: after,
                  reason: `Re-descuento al recuperar cuenta por cobrar (Comanda #${s.invoice_number})`,
                  reference_id: s.id,
                  user_id: profile.id,
                });
              }
            }
          } else {
            const { data: prod } = await supabaseAdmin
              .from('products')
              .select('stock')
              .eq('id', it.product_id)
              .maybeSingle();
            if (prod) {
              const before = Number(prod.stock ?? 0);
              const qty = Number(it.quantity ?? 0);
              const after = before - qty;
              await supabaseAdmin
                .from('products')
                .update({ stock: after, updated_at: new Date().toISOString() })
                .eq('id', it.product_id);
              await supabaseAdmin.from('stock_movements').insert({
                product_id: it.product_id,
                type: 'sale',
                quantity: -qty,
                stock_before: before,
                stock_after: after,
                reason: `Re-descuento al recuperar cuenta por cobrar (Comanda #${s.invoice_number})`,
                reference_id: s.id,
                user_id: profile.id,
              });
            }
          }
        }
      }

      const updatePayload: { status: string; stock_deducted: boolean; cash_session_id?: string } = {
        status: 'pendiente',
        stock_deducted: true,
      };
      if (destSessionId) updatePayload.cash_session_id = destSessionId;

      const { error: updErr } = await supabaseAdmin.from('sales').update(updatePayload).eq('id', s.id);
      if (!updErr) {
        recoveredCount += 1;
        recoveredTotal += Number(s.subtotal ?? 0) + Number(s.tip_amount ?? 0);
      }
    }
  }

  return NextResponse.json({
    ok: true,
    result: {
      recovered_session_id: destSessionId,
      reopened_session: reopened,
      recovered_sales_count: recoveredCount,
      recovered_total: recoveredTotal,
    },
    method: 'fallback',
  });
}
