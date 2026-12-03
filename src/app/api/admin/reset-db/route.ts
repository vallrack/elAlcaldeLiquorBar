import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const runtime = 'nodejs';

const RESETTABLE_TABLES = [
  'sales',
  'sale_items',
  'cash_sessions',
  'expenses',
  'fiados',
  'fiado_transactions',
  'stock_movements',
  'audit_logs',
  'products',
  'combo_items',
  'categories',
  'tables',
  'cash_settings',
] as const;

type ResettableTable = (typeof RESETTABLE_TABLES)[number];

function getAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function verifySuperAdmin(req: NextRequest) {
  const supabaseAdmin = getAdminClient();
  if (!supabaseAdmin) {
    return { error: 'SUPABASE_SERVICE_ROLE_KEY no configurada en el servidor', status: 500 };
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return { error: 'No autenticado', status: 401 };
  }

  const token = authHeader.replace('Bearer ', '');
  const {
    data: { user },
    error: authErr,
  } = await supabaseAdmin.auth.getUser(token);

  if (authErr || !user) {
    return { error: 'Sesión inválida', status: 401 };
  }

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, role, full_name, active')
    .eq('id', user.id)
    .single();

  if (!profile?.active || profile.role !== 'super_admin') {
    return { error: 'Acceso exclusivo para Super Admin', status: 403 };
  }

  return { supabaseAdmin, profile };
}

/**
 * GET /api/admin/reset-db — Devuelve el conteo actual de filas de cada tabla reiniciable
 */
export async function GET(req: NextRequest) {
  try {
    const ctx = await verifySuperAdmin(req);
    if ('error' in ctx) {
      return NextResponse.json({ error: ctx.error }, { status: ctx.status });
    }
    const { supabaseAdmin } = ctx;

    const counts: Record<string, number | null> = {};
    await Promise.all(
      RESETTABLE_TABLES.map(async (tbl) => {
        const { count, error } = await supabaseAdmin
          .from(tbl)
          .select('*', { count: 'exact', head: true });
        counts[tbl] = error ? null : (count ?? 0);
      })
    );

    return NextResponse.json({ counts });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error leyendo tablas' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/admin/reset-db — Reinicia únicamente las tablas elegidas por el Super Admin
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await verifySuperAdmin(req);
    if ('error' in ctx) {
      return NextResponse.json({ error: ctx.error }, { status: ctx.status });
    }
    const { supabaseAdmin, profile } = ctx;

    const body = await req.json();
    const rawTables: unknown = body?.tables;
    const confirmation: string = String(body?.confirmation ?? '').trim();
    const resetInvoiceSeq: boolean = body?.resetInvoiceSeq !== false;

    if (confirmation !== 'REINICIAR') {
      return NextResponse.json(
        { error: 'Confirmación inválida. Escribe REINICIAR en mayúsculas.' },
        { status: 400 }
      );
    }

    if (!Array.isArray(rawTables) || rawTables.length === 0) {
      return NextResponse.json({ error: 'Selecciona al menos una tabla.' }, { status: 400 });
    }

    const allowedSet = new Set<string>(RESETTABLE_TABLES);
    const tables = Array.from(new Set(rawTables.map(String).filter((t) => allowedSet.has(t)))) as ResettableTable[];

    if (tables.length === 0) {
      return NextResponse.json({ error: 'Ninguna tabla válida seleccionada.' }, { status: 400 });
    }

    // 1. Intentar RPC atómico admin_reset_tables (soporta reinicio de secuencia de facturas)
    const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('admin_reset_tables', {
      p_tables: tables,
      p_reset_invoice_seq: resetInvoiceSeq,
    });

    if (!rpcErr) {
      return NextResponse.json({
        ok: true,
        cleared: rpcData?.cleared ?? tables,
        method: 'rpc',
      });
    }

    // 2. Fallback directo vía service_role en orden seguro de dependencias FK
    const selected = new Set<ResettableTable>(tables);
    const cleared: string[] = [];
    const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

    async function deleteAllRows(tbl: ResettableTable) {
      const { error } = await supabaseAdmin.from(tbl).delete().neq('id', ZERO_UUID);
      if (error) {
        // Tablas cuya PK puede no ser UUID (ej: cash_settings con id=1)
        const fallback = await supabaseAdmin.from(tbl).delete().gte('id', 0);
        if (fallback.error) throw fallback.error;
      }
    }

    if (selected.has('audit_logs')) {
      await deleteAllRows('audit_logs');
      cleared.push('audit_logs');
    }

    if (selected.has('stock_movements') || selected.has('products')) {
      await deleteAllRows('stock_movements');
      if (selected.has('stock_movements')) cleared.push('stock_movements');
    }

    if (selected.has('fiado_transactions') || selected.has('fiados')) {
      await deleteAllRows('fiado_transactions');
      if (selected.has('fiado_transactions')) cleared.push('fiado_transactions');
    }

    if (selected.has('sale_items') || selected.has('sales') || selected.has('products')) {
      await deleteAllRows('sale_items');
      if (selected.has('sale_items')) cleared.push('sale_items');
    }

    if (selected.has('sales')) {
      await supabaseAdmin.from('fiado_transactions').update({ sale_id: null }).not('sale_id', 'is', null);
      await deleteAllRows('sales');
      cleared.push('sales');
    }

    if (selected.has('fiados')) {
      await deleteAllRows('fiados');
      cleared.push('fiados');
    }

    if (selected.has('expenses')) {
      await deleteAllRows('expenses');
      cleared.push('expenses');
    }

    if (selected.has('cash_sessions')) {
      if (!selected.has('sales')) {
        await supabaseAdmin.from('sales').update({ cash_session_id: null }).not('cash_session_id', 'is', null);
      }
      if (!selected.has('expenses')) {
        await supabaseAdmin.from('expenses').update({ cash_session_id: null }).not('cash_session_id', 'is', null);
      }
      await deleteAllRows('cash_sessions');
      cleared.push('cash_sessions');
    }

    if (selected.has('combo_items') || selected.has('products')) {
      await deleteAllRows('combo_items');
      if (selected.has('combo_items')) cleared.push('combo_items');
    }

    if (selected.has('products')) {
      await deleteAllRows('products');
      cleared.push('products');
    }

    if (selected.has('categories')) {
      if (!selected.has('products')) {
        await supabaseAdmin.from('products').update({ category_id: null }).not('category_id', 'is', null);
      }
      await deleteAllRows('categories');
      cleared.push('categories');
    }

    if (selected.has('tables')) {
      await deleteAllRows('tables');
      cleared.push('tables');
    }

    if (selected.has('cash_settings')) {
      await deleteAllRows('cash_settings');
      cleared.push('cash_settings');
    }

    if (!(selected.has('audit_logs') && selected.size === 1)) {
      try {
        await supabaseAdmin.from('audit_logs').insert({
          user_id: profile.id,
          action: 'DB_SELECTIVE_RESET',
          entity: 'system',
          target_entity: 'system',
          details: { tables: cleared, actor_name: profile.full_name },
          reason: 'Reinicio selectivo desde panel Super Admin',
        });
      } catch {
        // noop
      }
    }

    return NextResponse.json({
      ok: true,
      cleared,
      method: 'fallback',
      note: resetInvoiceSeq && selected.has('sales')
        ? 'Tablas reiniciadas. Para reiniciar la numeración de facturas a #1, ejecuta la migración 010.'
        : undefined,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error reiniciando base de datos' },
      { status: 500 }
    );
  }
}
