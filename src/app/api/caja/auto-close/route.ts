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

function formatTimeHHMM(raw?: string | null, fallback = '03:00'): string {
  if (!raw) return fallback;
  const parts = String(raw).split(':');
  if (parts.length >= 2) {
    return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
  }
  return fallback;
}

function getSessionScheduledCloseIso(openedAtIso: string, autoCloseHHMM: string): string {
  const endTime = formatTimeHHMM(autoCloseHHMM, '03:00');
  const [hhStr, mmStr] = endTime.split(':');
  const parsedH = Number(hhStr);
  const parsedM = Number(mmStr);
  const hh = Number.isFinite(parsedH) ? Math.min(23, Math.max(0, parsedH)) : 3;
  const mm = Number.isFinite(parsedM) ? Math.min(59, Math.max(0, parsedM)) : 0;
  const endMin = hh * 60 + mm;

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(openedAtIso));

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const y = Number(get('year'));
  const m = Number(get('month'));
  const d = Number(get('day'));
  const curH = Number(get('hour')) % 24;
  const curM = Number(get('minute'));
  const openedMin = curH * 60 + curM;

  let ymd = `${get('year')}-${get('month')}-${get('day')}`;
  if (openedMin >= endMin) {
    const dt = new Date(Date.UTC(y, m - 1, d + 1, 12, 0, 0));
    ymd = dt.toISOString().slice(0, 10);
  }

  return new Date(`${ymd}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00-05:00`).toISOString();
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
  let shiftStartTime = '18:00';
  let autoCloseTime = '03:00';
  try {
    const { data: cfg, error: cfgErr } = await supabaseAdmin
      .from('cash_settings')
      .select('auto_close_enabled, shift_start_time, auto_close_time')
      .eq('id', 1)
      .maybeSingle();
    if (!cfgErr && cfg) {
      enabled = Boolean(cfg.auto_close_enabled);
      shiftStartTime = formatTimeHHMM((cfg as { shift_start_time?: string | null }).shift_start_time, '18:00');
      autoCloseTime = formatTimeHHMM(cfg.auto_close_time, '03:00');
    } else {
      const { data: fbCfg } = await supabaseAdmin
        .from('cash_settings')
        .select('auto_close_enabled, auto_close_time')
        .eq('id', 1)
        .maybeSingle();
      if (fbCfg) {
        enabled = Boolean(fbCfg.auto_close_enabled);
        autoCloseTime = formatTimeHHMM(fbCfg.auto_close_time, '03:00');
      }
    }
  } catch {
    // defaults 18:00 -> 03:00
  }

  if (!enabled) {
    return NextResponse.json({
      ok: true,
      result: {
        closed_count: 0,
        enabled: false,
        blocked_by_pending: false,
        pending_count: 0,
        shift_start_time: shiftStartTime,
        auto_close_time: autoCloseTime,
      },
      method: 'fallback',
    });
  }

  const nowMs = Date.now();
  const { data: openSessions, error: queryErr } = await supabaseAdmin
    .from('cash_sessions')
    .select('id, expected_cash, initial_cash, cashier_id, user_id, opened_at, notes')
    .in('status', ['abierta', 'open']);

  if (queryErr) {
    return NextResponse.json({ error: queryErr.message }, { status: 500 });
  }

  const expiredSessions = (openSessions ?? []).filter((sess) => {
    if (String(sess.notes ?? '').includes('Reabierto para recuperar')) return false;
    const scheduledIso = getSessionScheduledCloseIso(sess.opened_at, autoCloseTime);
    return nowMs >= new Date(scheduledIso).getTime();
  });

  if (expiredSessions.length > 0) {
    // Proteger cuentas por cobrar: nunca cerrar automáticamente si hay comandas pendientes
    const { data: pendingRows } = await supabaseAdmin
      .from('sales')
      .select('id, subtotal, tip_amount')
      .eq('status', 'pendiente');

    const pendingCount = (pendingRows ?? []).length;
    if (pendingCount > 0) {
      const pendingTotal = (pendingRows ?? []).reduce(
        (acc, r) => acc + Number(r.subtotal ?? 0) + Number(r.tip_amount ?? 0),
        0
      );
      return NextResponse.json({
        ok: true,
        result: {
          closed_count: 0,
          enabled: true,
          blocked_by_pending: true,
          pending_count: pendingCount,
          pending_total: pendingTotal,
          shift_start_time: shiftStartTime,
          auto_close_time: autoCloseTime,
        },
        method: 'fallback',
      });
    }
  }

  let closedCount = 0;
  for (const sess of expiredSessions) {
    const scheduledIso = getSessionScheduledCloseIso(sess.opened_at, autoCloseTime);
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
            cutoff_utc: scheduledIso,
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
