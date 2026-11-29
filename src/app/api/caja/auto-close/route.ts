import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * GET / POST /api/caja/auto-close
 * Endpoint invocable por cron externo (p. ej. Vercel Cron) o por el cliente para cerrar turnos vencidos.
 */
async function runAutoClose() {
  const supabaseAdmin = getAdminClient();
  if (!supabaseAdmin) {
    return NextResponse.json(
      { error: 'Variables de Supabase no configuradas en el servidor' },
      { status: 500 }
    );
  }

  const { data, error } = await supabaseAdmin.rpc('auto_close_expired_cash_sessions');
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, result: data });
}

export async function GET() {
  return runAutoClose();
}

export async function POST() {
  return runAutoClose();
}
