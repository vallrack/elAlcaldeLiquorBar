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
  blocked_by_pending?: boolean;
  pending_count?: number;
  pending_total?: number;
  shift_start_time?: string;
  auto_close_time: string;
  reset_result?: {
    cancelled_pending_count: number;
    released_tables_count: number;
  };
}

export interface RecoverablePendingSummary {
  count: number;
  total: number;
  has_open_session: boolean;
  last_closed_session_id: string | null;
  last_closed_at: string | null;
  last_auto_closed: boolean;
}

export interface RecoverShiftResult {
  recovered_session_id: string | null;
  reopened_session: boolean;
  recovered_sales_count: number;
  recovered_total: number;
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
 * Calcula la fecha/hora exacta programada de cierre para una sesión abierta
 * (ej. si abre el día 18 a las 17:30 y el cierre es a las 03:00, cierra el día 19 a las 03:00).
 */
export function getSessionScheduledCloseInfo(
  openedAtIso: string,
  autoCloseHHMM: string
): {
  closeIso: string;
  closeLabel: string;
  endDateBogota: string;
  endTime: string;
} {
  const endTime = formatTimeHHMM(autoCloseHHMM, DEFAULT_TIME);
  const [eh, em] = endTime.split(':').map(Number);
  const endMin = (Number.isFinite(eh) ? eh : 3) * 60 + (Number.isFinite(em) ? em : 0);

  const openedDt = new Date(openedAtIso);
  const { ymd: openedYmd, curH, curM } = getBogotaDateTimeParts(openedDt);
  const openedMin = curH * 60 + curM;

  const endDateBogota = openedMin >= endMin ? addDaysToYmd(openedYmd, 1) : openedYmd;
  const closeIso = new Date(`${endDateBogota}T${endTime}:00-05:00`).toISOString();
  const closeLabel = new Date(closeIso).toLocaleString('es-CO', {
    timeZone: 'America/Bogota',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

  return { closeIso, closeLabel, endDateBogota, endTime };
}

/**
 * Calcula el timestamp ISO (UTC) del último corte programado en hora Colombia (UTC-5).
 */
export function getLatestBogotaCutoffIso(timeHHMM: string): string {
  const [hhStr, mmStr] = formatTimeHHMM(timeHHMM).split(':');
  const parsedH = Number(hhStr);
  const parsedM = Number(mmStr);
  const hh = Number.isFinite(parsedH) ? Math.min(23, Math.max(0, parsedH)) : 3;
  const mm = Number.isFinite(parsedM) ? Math.min(59, Math.max(0, parsedM)) : 0;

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
            blocked_by_pending: Boolean(r.blocked_by_pending ?? false),
            pending_count: Number(r.pending_count ?? 0),
            pending_total: Number(r.pending_total ?? 0),
            shift_start_time: r.shift_start_time ? formatTimeHHMM(r.shift_start_time, DEFAULT_START_TIME) : undefined,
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
        blocked_by_pending: Boolean(data.blocked_by_pending ?? false),
        pending_count: Number(data.pending_count ?? 0),
        pending_total: Number(data.pending_total ?? 0),
        shift_start_time: data.shift_start_time ? formatTimeHHMM(data.shift_start_time, DEFAULT_START_TIME) : undefined,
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
      blocked_by_pending: false,
      pending_count: 0,
      shift_start_time: settings.shift_start_time,
      auto_close_time: settings.auto_close_time,
    };
  }

  const nowMs = Date.now();
  const { data: openSessions } = await supabase
    .from('cash_sessions')
    .select('id, expected_cash, initial_cash, opened_at, status, notes')
    .in('status', ['abierta', 'open']);

  const expiredSessions = (openSessions ?? []).filter((sess) => {
    if (String(sess.notes ?? '').includes('Reabierto para recuperar')) return false;
    const { closeIso } = getSessionScheduledCloseInfo(sess.opened_at, settings.auto_close_time);
    return nowMs >= new Date(closeIso).getTime();
  });

  if (expiredSessions.length === 0) {
    return {
      closed_count: 0,
      enabled: true,
      blocked_by_pending: false,
      pending_count: 0,
      shift_start_time: settings.shift_start_time,
      auto_close_time: settings.auto_close_time,
    };
  }

  // Proteger cuentas por cobrar: nunca cerrar automáticamente si hay comandas pendientes
  const { data: pendingRows } = await supabase
    .from('sales')
    .select('id, subtotal, tip_amount')
    .eq('status', 'pendiente');

  if ((pendingRows ?? []).length > 0) {
    const pendingTotal = (pendingRows ?? []).reduce(
      (acc, r) => acc + Number(r.subtotal ?? 0) + Number(r.tip_amount ?? 0),
      0
    );
    return {
      closed_count: 0,
      enabled: true,
      blocked_by_pending: true,
      pending_count: (pendingRows ?? []).length,
      pending_total: pendingTotal,
      shift_start_time: settings.shift_start_time,
      auto_close_time: settings.auto_close_time,
    };
  }

  let closedCount = 0;
  for (const sess of expiredSessions) {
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
    blocked_by_pending: false,
    pending_count: 0,
    shift_start_time: settings.shift_start_time,
    auto_close_time: settings.auto_close_time,
    reset_result: resetResult,
  };
}

async function findRecoverableCancelledSalesFallback(): Promise<
  {
    id: string;
    invoice_number: number;
    table_or_reference: string | null;
    subtotal: number | null;
    tip_amount: number | null;
    stock_deducted: boolean | null;
  }[]
> {
  const sinceIso = new Date(Date.now() - 72 * 60 * 60 * 1000).toISOString();
  const minShiftIso = '2026-12-18T00:00:00-05:00';

  const [auditRes, movRes, manualAuditRes, uncompletedRes] = await Promise.all([
    supabase
      .from('audit_logs')
      .select('target_id')
      .eq('action', 'CANCEL_PENDING_ON_CASH_CLOSE')
      .gte('created_at', sinceIso),
    supabase
      .from('stock_movements')
      .select('reference_id, reason')
      .eq('type', 'cancellation')
      .gte('created_at', sinceIso),
    supabase
      .from('audit_logs')
      .select('target_id')
      .in('action', ['CANCEL_PENDING_ORDER', 'VOID_SALE', 'DELETE_ORDER'])
      .gte('created_at', sinceIso),
    supabase
      .from('sales')
      .select('id, invoice_number, table_or_reference, subtotal, tip_amount, stock_deducted, status')
      .eq('status', 'anulada')
      .is('completed_at', null)
      .is('paid_at', null)
      .is('payment_method', null)
      .gte('created_at', minShiftIso)
      .order('created_at', { ascending: true }),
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

  if (candidateIds.size === 0) return [];

  const { data: sales } = await supabase
    .from('sales')
    .select('id, invoice_number, table_or_reference, subtotal, tip_amount, stock_deducted, status')
    .in('id', Array.from(candidateIds))
    .eq('status', 'anulada')
    .gte('created_at', minShiftIso)
    .order('created_at', { ascending: true });

  return (sales ?? []) as {
    id: string;
    invoice_number: number;
    table_or_reference: string | null;
    subtotal: number | null;
    tip_amount: number | null;
    stock_deducted: boolean | null;
  }[];
}

/**
 * Consulta si hay cuentas por cobrar (comandas pendientes) anuladas en un cierre reciente
 * o un turno recién cerrado automáticamente que puedan recuperarse.
 */
export async function getRecoverablePendingSummary(): Promise<RecoverablePendingSummary> {
  try {
    const { data, error } = await supabase.rpc('get_recoverable_pending_summary');
    if (!error && data) {
      return {
        count: Number(data.count ?? 0),
        total: Number(data.total ?? 0),
        has_open_session: Boolean(data.has_open_session ?? false),
        last_closed_session_id: data.last_closed_session_id ?? null,
        last_closed_at: data.last_closed_at ?? null,
        last_auto_closed: Boolean(data.last_auto_closed ?? false),
      };
    }
  } catch {
    // Fallback JS si la migración 018 aún no se ha aplicado
  }

  const [{ data: openSess }, { data: lastClosed }, cancelledSales] = await Promise.all([
    supabase
      .from('cash_sessions')
      .select('id')
      .in('status', ['abierta', 'open'])
      .limit(1)
      .maybeSingle(),
    supabase
      .from('cash_sessions')
      .select('id, closed_at, auto_closed')
      .in('status', ['cerrada', 'closed'])
      .order('closed_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    findRecoverableCancelledSalesFallback(),
  ]);

  const total = cancelledSales.reduce(
    (acc, s) => acc + Number(s.subtotal ?? 0) + Number(s.tip_amount ?? 0),
    0
  );

  return {
    count: cancelledSales.length,
    total,
    has_open_session: Boolean(openSess),
    last_closed_session_id: lastClosed?.id ?? null,
    last_closed_at: lastClosed?.closed_at ?? null,
    last_auto_closed: Boolean(lastClosed?.auto_closed ?? false),
  };
}

/**
 * Reabre el último turno cerrado (si no hay uno abierto) y restaura las cuentas por cobrar
 * anuladas durante un cierre automático o accidental, re-descontando su inventario.
 */
export async function recoverClosedShiftPendingAccounts(
  sessionId?: string | null,
  actorId?: string | null
): Promise<RecoverShiftResult> {
  // 1. Llamar primero al endpoint de servidor con service_role (rápido e inmune a RLS)
  if (typeof window !== 'undefined' && navigator.onLine) {
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        const res = await fetch('/api/caja/recover-shift', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({ sessionId: sessionId ?? null }),
          cache: 'no-store',
        });
        if (res.ok) {
          const json = await res.json();
          const r = json?.result;
          if (r) {
            return {
              recovered_session_id: r.recovered_session_id ?? null,
              reopened_session: Boolean(r.reopened_session ?? false),
              recovered_sales_count: Number(r.recovered_sales_count ?? 0),
              recovered_total: Number(r.recovered_total ?? 0),
            };
          }
        }
      }
    } catch {
      // sigue a RPC directa
    }
  }

  try {
    const { data, error } = await supabase.rpc('recover_closed_shift_pending_accounts', {
      p_session_id: sessionId ?? null,
      p_actor_id: actorId ?? null,
    });
    if (!error && data) {
      return {
        recovered_session_id: data.recovered_session_id ?? null,
        reopened_session: Boolean(data.reopened_session ?? false),
        recovered_sales_count: Number(data.recovered_sales_count ?? 0),
        recovered_total: Number(data.recovered_total ?? 0),
      };
    }
  } catch {
    // Fallback JS si la migración 018 aún no se ha aplicado
  }

  const { data: openSess } = await supabase
    .from('cash_sessions')
    .select('id')
    .in('status', ['abierta', 'open'])
    .order('opened_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  let destSessionId: string | null = openSess?.id ?? null;
  let reopened = false;

  if (!destSessionId) {
    const targetQuery = sessionId
      ? supabase.from('cash_sessions').select('id, notes').eq('id', sessionId).maybeSingle()
      : supabase
          .from('cash_sessions')
          .select('id, notes')
          .in('status', ['cerrada', 'closed'])
          .order('closed_at', { ascending: false })
          .limit(1)
          .maybeSingle();
    const { data: targetSess } = await targetQuery;

    if (targetSess?.id) {
      const prevNotes = String(targetSess.notes ?? '').trim();
      const nextNotes = prevNotes
        ? `${prevNotes} | Reabierto para recuperar cuentas por cobrar`
        : 'Reabierto para recuperar cuentas por cobrar';
      const { error: reErr } = await supabase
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

  const cancelledSales = await findRecoverableCancelledSalesFallback();
  let recoveredCount = 0;
  let recoveredTotal = 0;

  for (const s of cancelledSales) {
    if (!s.stock_deducted) {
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
              const after = before - qty;
              await supabase
                .from('products')
                .update({ stock: after, updated_at: new Date().toISOString() })
                .eq('id', c.component_product_id);
              await supabase.from('stock_movements').insert({
                product_id: c.component_product_id,
                type: 'sale',
                quantity: -qty,
                stock_before: before,
                stock_after: after,
                reason: `Re-descuento al recuperar cuenta por cobrar (Comanda #${s.invoice_number})`,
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
            const after = before - qty;
            await supabase
              .from('products')
              .update({ stock: after, updated_at: new Date().toISOString() })
              .eq('id', it.product_id);
            await supabase.from('stock_movements').insert({
              product_id: it.product_id,
              type: 'sale',
              quantity: -qty,
              stock_before: before,
              stock_after: after,
              reason: `Re-descuento al recuperar cuenta por cobrar (Comanda #${s.invoice_number})`,
              reference_id: s.id,
              user_id: actorId ?? null,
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

    const { error: updErr } = await supabase.from('sales').update(updatePayload).eq('id', s.id);
    if (!updErr) {
      recoveredCount += 1;
      recoveredTotal += Number(s.subtotal ?? 0) + Number(s.tip_amount ?? 0);
    }
  }

  return {
    recovered_session_id: destSessionId,
    reopened_session: reopened,
    recovered_sales_count: recoveredCount,
    recovered_total: recoveredTotal,
  };
}
