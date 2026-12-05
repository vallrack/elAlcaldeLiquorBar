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

  return NextResponse.json({
    ok: true,
    result: {
      closed_count: closedCount,
      enabled: true,
      auto_close_time: autoCloseTime,
      cutoff_utc: cutoffIso,
    },
    method: 'fallback',
  });
}

export async function GET() {
  return runAutoClose();
}

export async function POST() {
  return runAutoClose();
}
