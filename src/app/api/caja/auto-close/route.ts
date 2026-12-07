import { NextResponse } from 'next/server';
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

function formatTimeHHMM(raw?: string | null): string {
  if (!raw) return '03:00';
  const parts = String(raw).split(':');
  if (parts.length >= 2) {
    return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
  }
  return '03:00';
}

function computeBogotaCutoffIso(timeHHMM: string): string {
  const [hhStr, mmStr] = formatTimeHHMM(timeHHMM).split(':');
  const hh = Math.min(23, Math.max(0, Number(hhStr) || 3));
  const mm = Math.min(59, Math.max(0, Number(mmStr) || 0));

  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const curH = Number(get('hour')) % 24;
  const curM = Number(get('minute'));

  const cutoff = new Date(
    `${y}-${m}-${d}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00-05:00`
  );

  if (curH < hh || (curH === hh && curM < mm)) {
    cutoff.setTime(cutoff.getTime() - 24 * 60 * 60 * 1000);
  }
  return cutoff.toISOString();
}

/**
 * GET / POST /api/caja/auto-close
 * Cierra turnos vencidos con service_role (usado por Vercel Cron y clientes web/APK).
 */
async function runAutoClose() {
  const supabaseAdmin = getAdminClient();
  if (!supabaseAdmin) {
    return NextResponse.json(
      { error: 'Variables de Supabase no configuradas en el servidor' },
      { status: 500 }
    );
  }

  // 1. Intentar RPC atómico
  const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('auto_close_expired_cash_sessions');
  if (!rpcErr && rpcData) {
    // Si la RPC aún corresponde a la migración 013 (sin reset_result), garantizar reinicio del turno aquí
    const closedCnt = Number((rpcData as { closed_count?: number }).closed_count ?? 0);
    if (closedCnt > 0 && !(rpcData as { reset_result?: unknown }).reset_result) {
      await resetShiftOnServer(
        supabaseAdmin,
        `Cierre automático programado (${formatTimeHHMM((rpcData as { auto_close_time?: string }).auto_close_time)} hora Colombia)`
      );
    }
    return NextResponse.json({ ok: true, result: rpcData, method: 'rpc' });
  }

  // 2. Respaldo directo en servidor con service_role (nunca depende de RLS ni de si audit_logs falla)
  let enabled = true;
  let autoCloseTime = '03:00';
  try {
    const { data: cfg } = await supabaseAdmin
      .from('cash_settings')
      .select('auto_close_enabled, auto_close_time')
      .eq('id', 1)
      .maybeSingle();
    if (cfg) {
      enabled = Boolean(cfg.auto_close_enabled);
      autoCloseTime = formatTimeHHMM(cfg.auto_close_time);
    }
  } catch {
    // defaults 03:00
  }

  if (!enabled) {
    return NextResponse.json({
      ok: true,
      result: { closed_count: 0, enabled: false, auto_close_time: autoCloseTime },
      method: 'fallback',
    });
  }

  const cutoffIso = computeBogotaCutoffIso(autoCloseTime);
  const { data: expiredSessions, error: queryErr } = await supabaseAdmin
    .from('cash_sessions')
    .select('id, expected_cash, initial_cash, cashier_id, user_id, opened_at')
    .in('status', ['abierta', 'open'])
    .lt('opened_at', cutoffIso);

  if (queryErr) {
    return NextResponse.json({ error: queryErr.message }, { status: 500 });
  }

  let closedCount = 0;
  for (const sess of expiredSessions ?? []) {
    const expected = Number(sess.expected_cash ?? sess.initial_cash ?? 0);
    const { error: updErr } = await supabaseAdmin
      .from('cash_sessions')
      .update({
        status: 'cerrada',
        closed_at: new Date().toISOString(),
        actual_cash: expected,
        difference: 0,
        auto_closed: true,
        notes: `Cierre automático programado (${autoCloseTime} hora Colombia) — sin cierre manual`,
      })
      .eq('id', sess.id);

    if (!updErr) {
      closedCount += 1;
      try {
        await supabaseAdmin.from('audit_logs').insert({
          user_id: sess.cashier_id ?? sess.user_id ?? null,
          action: 'AUTO_CLOSE_CASH_SESSION',
          entity: 'cash_sessions',
          target_entity: 'cash_sessions',
          target_id: sess.id,
          details: {
            opened_at: sess.opened_at,
            cutoff_utc: cutoffIso,
            expected,
            auto_closed: true,
            auto_close_time: autoCloseTime,
          },
          reason: 'Cierre automático por horario cumplido',
        });
      } catch {
        // noop
      }
    }
  }

  let resetResult = { cancelled_pending_count: 0, released_tables_count: 0 };
  if (closedCount > 0) {
    resetResult = await resetShiftOnServer(
      supabaseAdmin,
      `Cierre automático programado (${autoCloseTime} hora Colombia)`
    );
  }

  return NextResponse.json({
    ok: true,
    result: {
      closed_count: closedCount,
      enabled: true,
      auto_close_time: autoCloseTime,
      cutoff_utc: cutoffIso,
      reset_result: resetResult,
    },
    method: 'fallback',
  });
}

async function resetShiftOnServer(
  supabaseAdmin: NonNullable<ReturnType<typeof getAdminClient>>,
  reason: string
): Promise<{ cancelled_pending_count: number; released_tables_count: number }> {
  // Intentar RPC 015 primero
  const { data: rpcReset, error: rpcResetErr } = await supabaseAdmin.rpc(
    'reset_shift_operational_state',
    { p_reason: reason, p_actor_id: null }
  );
  if (!rpcResetErr && rpcReset) {
    return {
      cancelled_pending_count: Number(rpcReset.cancelled_pending_count ?? 0),
      released_tables_count: Number(rpcReset.released_tables_count ?? 0),
    };
  }

  let cancelledCount = 0;
  let releasedTables = 0;

  const { data: stillOpen } = await supabaseAdmin
    .from('cash_sessions')
    .select('id')
    .in('status', ['abierta', 'open'])
    .limit(1);
  if (stillOpen && stillOpen.length > 0) {
    return { cancelled_pending_count: 0, released_tables_count: 0 };
  }

  const { data: pendingSales } = await supabaseAdmin
    .from('sales')
    .select('id, invoice_number, table_or_reference, subtotal, stock_deducted')
    .eq('status', 'pendiente');

  for (const s of pendingSales ?? []) {
    if (s.stock_deducted) {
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
              const after = before + qty;
              await supabaseAdmin
                .from('products')
                .update({ stock: after, updated_at: new Date().toISOString() })
                .eq('id', c.component_product_id);
              await supabaseAdmin.from('stock_movements').insert({
                product_id: c.component_product_id,
                type: 'cancellation',
                quantity: qty,
                stock_before: before,
                stock_after: after,
                reason: `Reintegro por cierre de turno (Comanda #${s.invoice_number})`,
                reference_id: s.id,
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
            const after = before + qty;
            await supabaseAdmin
              .from('products')
              .update({ stock: after, updated_at: new Date().toISOString() })
              .eq('id', it.product_id);
            await supabaseAdmin.from('stock_movements').insert({
              product_id: it.product_id,
              type: 'cancellation',
              quantity: qty,
              stock_before: before,
              stock_after: after,
              reason: `Reintegro por cierre de turno (Comanda #${s.invoice_number})`,
              reference_id: s.id,
            });
          }
        }
      }
    }

    const { error: updErr } = await supabaseAdmin
      .from('sales')
      .update({ status: 'anulada', stock_deducted: false })
      .eq('id', s.id);
    if (!updErr) {
      cancelledCount += 1;
      try {
        await supabaseAdmin.from('audit_logs').insert({
          action: 'CANCEL_PENDING_ON_CASH_CLOSE',
          entity: 'sales',
          target_entity: 'sales',
          target_id: s.id,
          details: {
            invoice: s.invoice_number,
            table: s.table_or_reference,
            subtotal: s.subtotal,
          },
          reason,
        });
      } catch {
        // noop
      }
    }
  }

  try {
    const { data: releasedRows } = await supabaseAdmin
      .from('tables')
      .update({ assigned_waiter_id: null, updated_at: new Date().toISOString() })
      .not('assigned_waiter_id', 'is', null)
      .select('id');
    releasedTables = releasedRows?.length ?? 0;
  } catch {
    // noop
  }

  return { cancelled_pending_count: cancelledCount, released_tables_count: releasedTables };
}

export async function GET() {
  return runAutoClose();
}

export async function POST() {
  return runAutoClose();
}
