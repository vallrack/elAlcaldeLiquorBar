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
      return {
        closed_count: Number(data.closed_count ?? 0),
        enabled: Boolean(data.enabled ?? true),
        auto_close_time: formatTimeHHMM(data.auto_close_time),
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

  return {
    closed_count: closedCount,
    enabled: true,
    auto_close_time: settings.auto_close_time,
  };
}
