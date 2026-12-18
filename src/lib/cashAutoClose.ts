import { supabase } from '@/lib/supabaseClient';

export interface CashAutoCloseSettings {
  auto_close_enabled: boolean;
  shift_start_time: string; // HH:MM (ej. 18:00)
  auto_close_time: string; // HH:MM (ej. 03:00)
  timezone: string;
}

export interface AutoCloseResult {
  closed_count: number;
  enabled: boolean;
  shift_start_time?: string;
  auto_close_time: string;
  reset_result?: {
    cancelled_pending_count: number;
    released_tables_count: number;
  };
}

const DEFAULT_START_TIME = '18:00';
const DEFAULT_TIME = '03:00';
const LOCAL_SETTINGS_KEY = 'alcalde_cash_autoclose_settings_v1';

/**
 * Normaliza formato "HH:MM:SS" -> "HH:MM".
 */
export function formatTimeHHMM(raw?: string | null, fallback = DEFAULT_TIME): string {
  if (!raw) return fallback;
  const parts = String(raw).split(':');
  if (parts.length >= 2) {
    return `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
  }
  return fallback;
}

/**
 * Obtiene la configuración de horario del turno y cierre automático desde `cash_settings` (con respaldo local).
 */
export async function getCashAutoCloseSettings(): Promise<CashAutoCloseSettings> {
  let localSaved: Partial<CashAutoCloseSettings> | null = null;
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
      if (raw) localSaved = JSON.parse(raw) as Partial<CashAutoCloseSettings>;
    } catch {
      // ignore
    }
  }

  try {
    const { data, error } = await supabase
      .from('cash_settings')
      .select('auto_close_enabled, shift_start_time, auto_close_time, timezone')
      .eq('id', 1)
      .maybeSingle();

    if (!error && data) {
      const cfg: CashAutoCloseSettings = {
        auto_close_enabled: Boolean(data.auto_close_enabled),
        shift_start_time: formatTimeHHMM(
          (data as { shift_start_time?: string | null }).shift_start_time ?? localSaved?.shift_start_time,
          DEFAULT_START_TIME
        ),
        auto_close_time: formatTimeHHMM(data.auto_close_time, DEFAULT_TIME),
        timezone: data.timezone || 'America/Bogota',
      };
      if (typeof window !== 'undefined') {
        localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(cfg));
      }
      return cfg;
    }

    // Fallback si la columna shift_start_time aún no existe (previo a migración 017)
    const fb = await supabase
      .from('cash_settings')
      .select('auto_close_enabled, auto_close_time, timezone')
      .eq('id', 1)
      .maybeSingle();
    if (!fb.error && fb.data) {
      const cfg: CashAutoCloseSettings = {
        auto_close_enabled: Boolean(fb.data.auto_close_enabled),
        shift_start_time: formatTimeHHMM(localSaved?.shift_start_time, DEFAULT_START_TIME),
        auto_close_time: formatTimeHHMM(fb.data.auto_close_time, DEFAULT_TIME),
        timezone: fb.data.timezone || 'America/Bogota',
      };
      if (typeof window !== 'undefined') {
        localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(cfg));
      }
      return cfg;
    }
  } catch {
    // Fallback si aún no existe cash_settings
  }

  if (localSaved) {
    return {
      auto_close_enabled: localSaved.auto_close_enabled ?? true,
      shift_start_time: formatTimeHHMM(localSaved.shift_start_time, DEFAULT_START_TIME),
      auto_close_time: formatTimeHHMM(localSaved.auto_close_time, DEFAULT_TIME),
      timezone: localSaved.timezone || 'America/Bogota',
    };
  }

  return {
    auto_close_enabled: true,
    shift_start_time: DEFAULT_START_TIME,
    auto_close_time: DEFAULT_TIME,
    timezone: 'America/Bogota',
  };
}

/**
 * Guarda horario de inicio y fin de turno en `cash_settings` (permitido para super_admin, admin y cajero).
 */
export async function saveCashShiftScheduleSettings(
  cfg: CashAutoCloseSettings,
  actorId?: string | null
): Promise<{ ok: boolean; warning?: string }> {
  const cleanCfg: CashAutoCloseSettings = {
    auto_close_enabled: Boolean(cfg.auto_close_enabled),
    shift_start_time: formatTimeHHMM(cfg.shift_start_time, DEFAULT_START_TIME),
    auto_close_time: formatTimeHHMM(cfg.auto_close_time, DEFAULT_TIME),
    timezone: cfg.timezone || 'America/Bogota',
  };

  if (typeof window !== 'undefined') {
    localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(cleanCfg));
  }

  const payloadWithStart = {
    id: 1,
    auto_close_enabled: cleanCfg.auto_close_enabled,
    shift_start_time: `${cleanCfg.shift_start_time}:00`,
    auto_close_time: `${cleanCfg.auto_close_time}:00`,
    timezone: 'America/Bogota',
    updated_at: new Date().toISOString(),
    updated_by: actorId ?? null,
  };

  const { error } = await supabase.from('cash_settings').upsert(payloadWithStart);
  if (!error) return { ok: true };

  // Si aún falta la columna shift_start_time (migración 017), intentar guardar al menos auto_close_time
  if (error.message?.includes('shift_start_time')) {
    const fbErr = await supabase.from('cash_settings').upsert({
      id: 1,
      auto_close_enabled: cleanCfg.auto_close_enabled,
      auto_close_time: `${cleanCfg.auto_close_time}:00`,
      timezone: 'America/Bogota',
      updated_at: new Date().toISOString(),
      updated_by: actorId ?? null,
    });
    if (!fbErr.error) {
      return {
        ok: true,
        warning:
          'Horario guardado (hora de inicio guardada localmente; ejecuta migración 017 en Supabase para sincronizarla entre dispositivos).',
      };
    }
    return { ok: false, warning: fbErr.error.message };
  }

  return { ok: false, warning: error.message };
}

function getBogotaDateTimeParts(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    y: get('year'),
    m: get('month'),
    d: get('day'),
    ymd: `${get('year')}-${get('month')}-${get('day')}`,
    curH: Number(get('hour')) % 24,
    curM: Number(get('minute')),
  };
}

function addDaysToYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return dt.toISOString().slice(0, 10);
}

/**
 * Calcula la ventana comercial vigente del turno [startIso, endIso] en hora Colombia.
 * Si el turno cruza la medianoche (ej. 18:00 → 03:00), a las 00:30 AM la ventana
 * sigue siendo "ayer 18:00 → hoy 03:00", evitando que las ventas se pierdan a las 12:00 AM.
 */
export function getActiveShiftWindow(
  settings: Pick<CashAutoCloseSettings, 'shift_start_time' | 'auto_close_time'>,
  now = new Date()
): {
  startIso: string;
  endIso: string;
  startDateBogota: string;
  endDateBogota: string;
  crossesMidnight: boolean;
  startTime: string;
  endTime: string;
} {
  const startTime = formatTimeHHMM(settings.shift_start_time, DEFAULT_START_TIME);
  const endTime = formatTimeHHMM(settings.auto_close_time, DEFAULT_TIME);
  const [sh, sm] = startTime.split(':').map(Number);
  const [eh, em] = endTime.split(':').map(Number);

  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const crossesMidnight = startMin >= endMin;

  const { ymd, curH, curM } = getBogotaDateTimeParts(now);
  const curMin = curH * 60 + curM;

  let startDateBogota = ymd;
  let endDateBogota = ymd;

  if (crossesMidnight) {
    if (curMin < endMin) {
      startDateBogota = addDaysToYmd(ymd, -1);
      endDateBogota = ymd;
    } else {
      startDateBogota = ymd;
      endDateBogota = addDaysToYmd(ymd, 1);
    }
  } else {
    if (curMin < startMin) {
      startDateBogota = addDaysToYmd(ymd, -1);
      endDateBogota = addDaysToYmd(ymd, -1);
    }
  }

  return {
    startIso: new Date(`${startDateBogota}T${startTime}:00-05:00`).toISOString(),
    endIso: new Date(`${endDateBogota}T${endTime}:00-05:00`).toISOString(),
    startDateBogota,
    endDateBogota,
    crossesMidnight,
    startTime,
    endTime,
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
