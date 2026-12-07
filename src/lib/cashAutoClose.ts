import { supabase } from '@/lib/supabaseClient';

export interface CashAutoCloseSettings {
  auto_close_enabled: boolean;
  auto_close_time: string; // HH:MM
  timezone: string;
}

export interface AutoCloseResult {
  closed_count: number;
  enabled: boolean;
  auto_close_time: string;
  reset_result?: {
    cancelled_pending_count: number;
    released_tables_count: number;
  };
}

const DEFAULT_TIME = '03:00';
const LOCAL_SETTINGS_KEY = 'alcalde_cash_autoclose_settings_v1';

/**
 * Normaliza formato "HH:MM:SS" -> "HH:MM".
 */
export function formatTimeHHMM(raw?: string | null): string {
  if (!raw) return DEFAULT_TIME;
  const parts = String(raw).split(':');
  if (parts.length >= 2) {
    return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
  }
  return DEFAULT_TIME;
}

/**
 * Obtiene la configuración de cierre automático desde `cash_settings` (con respaldo local).
 */
export async function getCashAutoCloseSettings(): Promise<CashAutoCloseSettings> {
  try {
    const { data, error } = await supabase
      .from('cash_settings')
      .select('auto_close_enabled, auto_close_time, timezone')
      .eq('id', 1)
      .maybeSingle();

    if (!error && data) {
      const cfg: CashAutoCloseSettings = {
        auto_close_enabled: Boolean(data.auto_close_enabled),
        auto_close_time: formatTimeHHMM(data.auto_close_time),
        timezone: data.timezone || 'America/Bogota',
      };
      if (typeof window !== 'undefined') {
        localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(cfg));
      }
      return cfg;
    }
  } catch {
    // Fallback si aún no existe cash_settings
  }

  if (typeof window !== 'undefined') {
    try {
      const saved = localStorage.getItem(LOCAL_SETTINGS_KEY);
      if (saved) return JSON.parse(saved) as CashAutoCloseSettings;
    } catch {
      // ignore
    }
  }

  return {
    auto_close_enabled: true,
    auto_close_time: DEFAULT_TIME,
    timezone: 'America/Bogota',
  };
}

/**
 * Calcula el timestamp ISO (UTC) del último corte programado en hora Colombia (UTC-5).
 */
export function getLatestBogotaCutoffIso(timeHHMM: string): string {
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

  const cutoffToday = new Date(
    `${y}-${m}-${d}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00-05:00`
  );

  if (curH < hh || (curH === hh && curM < mm)) {
    cutoffToday.setTime(cutoffToday.getTime() - 24 * 60 * 60 * 1000);
  }

  return cutoffToday.toISOString();
}

/**
 * Reinicia el estado operativo al cerrar la caja (anula comandas pendientes
 * reintegrando stock y libera asignaciones fijas de mesas para que el nuevo
 * turno arranque limpio desde cero).
 * Intenta primero vía RPC `reset_shift_operational_state` (migración 015) y
 * posee respaldo directo en cliente.
 */
export async function resetShiftOperationalState(
  reason: string,
  actorId?: string | null
): Promise<{ cancelled_pending_count: number; released_tables_count: number }> {
  try {
    const { data, error } = await supabase.rpc('reset_shift_operational_state', {
      p_reason: reason,
      p_actor_id: actorId ?? null,
    });
    if (!error && data) {
      return {
        cancelled_pending_count: Number(data.cancelled_pending_count ?? 0),
        released_tables_count: Number(data.released_tables_count ?? 0),
      };
    }
  } catch {
    // Fallback JS si la migración 015 aún no se ha aplicado
  }

  let cancelledCount = 0;
  let releasedTables = 0;

  try {
    const { data: openSess } = await supabase
      .from('cash_sessions')
      .select('id')
      .in('status', ['abierta', 'open'])
      .limit(1);
    if (openSess && openSess.length > 0) {
      return { cancelled_pending_count: 0, released_tables_count: 0 };
    }

    const { data: pendingSales } = await supabase
      .from('sales')
      .select('id, invoice_number, table_or_reference, subtotal, stock_deducted')
      .eq('status', 'pendiente');

    for (const s of pendingSales ?? []) {
      if (s.stock_deducted) {
        const { data: items } = await supabase
          .from('sale_items')
          .select('product_id, quantity, products(is_combo)')
          .eq('sale_id', s.id);

        for (const it of (items ?? []) as unknown as {
          product_id: string;
          quantity: number;
          products?: { is_combo?: boolean } | null;
        }[]) {
          if (it.products?.is_combo) {
            const { data: comps } = await supabase
              .from('combo_items')
              .select('component_product_id, quantity_deducted')
              .eq('parent_combo_id', it.product_id);
            for (const c of comps ?? []) {
              const { data: prod } = await supabase
                .from('products')
                .select('stock')
                .eq('id', c.component_product_id)
                .maybeSingle();
              if (prod) {
                const before = Number(prod.stock ?? 0);
                const qty = Number(it.quantity ?? 0) * Number(c.quantity_deducted ?? 0);
                const after = before + qty;
                await supabase
                  .from('products')
                  .update({ stock: after, updated_at: new Date().toISOString() })
                  .eq('id', c.component_product_id);
                await supabase.from('stock_movements').insert({
                  product_id: c.component_product_id,
                  type: 'cancellation',
                  quantity: qty,
                  stock_before: before,
                  stock_after: after,
                  reason: `Reintegro por cierre de turno (Comanda #${s.invoice_number})`,
                  reference_id: s.id,
                  user_id: actorId ?? null,
                });
              }
            }
          } else {
            const { data: prod } = await supabase
              .from('products')
              .select('stock')
              .eq('id', it.product_id)
              .maybeSingle();
            if (prod) {
              const before = Number(prod.stock ?? 0);
              const qty = Number(it.quantity ?? 0);
              const after = before + qty;
              await supabase
                .from('products')
                .update({ stock: after, updated_at: new Date().toISOString() })
                .eq('id', it.product_id);
              await supabase.from('stock_movements').insert({
                product_id: it.product_id,
                type: 'cancellation',
                quantity: qty,
                stock_before: before,
                stock_after: after,
                reason: `Reintegro por cierre de turno (Comanda #${s.invoice_number})`,
                reference_id: s.id,
                user_id: actorId ?? null,
              });
            }
          }
        }
      }

      const { error: updSaleErr } = await supabase
        .from('sales')
        .update({ status: 'anulada', stock_deducted: false })
        .eq('id', s.id);
      if (!updSaleErr) {
        cancelledCount += 1;
        try {
          await supabase.from('audit_logs').insert({
            user_id: actorId ?? null,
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
          // ignore
        }
      }
    }

    const { data: releasedRows } = await supabase
      .from('tables')
      .update({ assigned_waiter_id: null, updated_at: new Date().toISOString() })
      .not('assigned_waiter_id', 'is', null)
      .select('id');
    releasedTables = releasedRows?.length ?? 0;
  } catch {
    // ignore fallback errors
  }

  return {
    cancelled_pending_count: cancelledCount,
    released_tables_count: releasedTables,
  };
}

/**
 * Ejecuta el cierre automático de turnos abiertos que superaron la hora programada.
 * Intenta primero vía RPC atómica y tiene respaldo directo si la migración SQL aún no corre.
 */
export async function autoCloseExpiredCashSessions(): Promise<AutoCloseResult> {
  // 1. Llamar primero al endpoint de servidor (usa service_role y no depende de RLS ni de que falte migración SQL)
  if (typeof window !== 'undefined' && navigator.onLine) {
    try {
      const res = await fetch('/api/caja/auto-close', {
        method: 'POST',
        cache: 'no-store',
      });
      if (res.ok) {
        const json = await res.json();
        const r = json?.result;
        if (r) {
          return {
            closed_count: Number(r.closed_count ?? 0),
            enabled: Boolean(r.enabled ?? true),
            auto_close_time: formatTimeHHMM(r.auto_close_time),
            reset_result: r.reset_result,
          };
        }
      }
    } catch {
      // sigue a RPC directa
    }
  }

  try {
    const { data, error } = await supabase.rpc('auto_close_expired_cash_sessions');
    if (!error && data) {
      const closedCount = Number(data.closed_count ?? 0);
      let resetResult = data.reset_result as
        | { cancelled_pending_count: number; released_tables_count: number }
        | undefined;
      if (closedCount > 0 && !resetResult) {
        resetResult = await resetShiftOperationalState(
          `Cierre automático programado (${formatTimeHHMM(data.auto_close_time)} hora Colombia)`,
          null
        );
      }
      return {
        closed_count: closedCount,
        enabled: Boolean(data.enabled ?? true),
        auto_close_time: formatTimeHHMM(data.auto_close_time),
        reset_result: resetResult,
      };
    }
  } catch {
    // Fallback below
  }

  const settings = await getCashAutoCloseSettings();
  if (!settings.auto_close_enabled) {
    return {
      closed_count: 0,
      enabled: false,
      auto_close_time: settings.auto_close_time,
    };
  }

  const cutoffIso = getLatestBogotaCutoffIso(settings.auto_close_time);
  const { data: openSessions } = await supabase
    .from('cash_sessions')
    .select('id, expected_cash, initial_cash, opened_at, status')
    .in('status', ['abierta', 'open'])
    .lt('opened_at', cutoffIso);

  if (!openSessions || openSessions.length === 0) {
    return {
      closed_count: 0,
      enabled: true,
      auto_close_time: settings.auto_close_time,
    };
  }

  let closedCount = 0;
  for (const sess of openSessions) {
    const expected = Number(sess.expected_cash ?? sess.initial_cash ?? 0);
    const { error: updErr } = await supabase
      .from('cash_sessions')
      .update({
        status: 'cerrada',
        closed_at: new Date().toISOString(),
        actual_cash: expected,
        difference: 0,
        auto_closed: true,
        notes: `Cierre automático programado (${settings.auto_close_time} hora Colombia) — sin cierre manual`,
      })
      .eq('id', sess.id);

    if (!updErr) closedCount += 1;
  }

  let resetResult: { cancelled_pending_count: number; released_tables_count: number } | undefined;
  if (closedCount > 0) {
    resetResult = await resetShiftOperationalState(
      `Cierre automático programado (${settings.auto_close_time} hora Colombia)`,
      null
    );
  }

  return {
    closed_count: closedCount,
    enabled: true,
    auto_close_time: settings.auto_close_time,
    reset_result: resetResult,
  };
}
