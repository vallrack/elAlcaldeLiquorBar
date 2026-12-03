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
  'role_permissions',
  'profiles',
] as const;

type ResettableTable = string;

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

    // 1. Intentar descubrimiento dinámico de TODAS las tablas del schema `public`
    const { data: dynTables, error: dynErr } = await supabaseAdmin.rpc('admin_list_public_tables');
    if (!dynErr && Array.isArray(dynTables)) {
      for (const row of dynTables as { table_name: string; row_count: number }[]) {
        counts[row.table_name] = Number(row.row_count ?? 0);
      }
      return NextResponse.json({ counts, discovered: Object.keys(counts) });
    }

    // 2. Fallback: contar todas las tablas conocidas si aún no se ejecuta migración 011
    await Promise.all(
      RESETTABLE_TABLES.map(async (tbl) => {
        const { count, error } = await supabaseAdmin
          .from(tbl)
          .select('*', { count: 'exact', head: true });
        counts[tbl] = error ? null : (count ?? 0);
      })
    );

    return NextResponse.json({ counts, discovered: [...RESETTABLE_TABLES] });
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
    const { data: dynTables } = await supabaseAdmin.rpc('admin_list_public_tables');
    if (Array.isArray(dynTables)) {
      for (const row of dynTables as { table_name: string }[]) {
        allowedSet.add(row.table_name);
      }
    }
    const tables = Array.from(new Set(rawTables.map(String).filter((t) => allowedSet.has(t)))) as ResettableTable[];

    if (tables.length === 0) {
      return NextResponse.json({ error: 'Ninguna tabla válida seleccionada.' }, { status: 400 });
    }

    // Si se pidió reiniciar `profiles`, capturar IDs no-super_admin antes para eliminar también su Auth
    let nonSuperIdsToDeleteFromAuth: string[] = [];
    if (tables.includes('profiles')) {
      const { data: nonSuperProfiles } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .neq('role', 'super_admin');
      nonSuperIdsToDeleteFromAuth = (nonSuperProfiles ?? []).map((p: { id: string }) => p.id);
    }

    // Helper para verificar conteos reales posteriores al reinicio
    async function verifyClearedTables(targets: string[]) {
      const remainingCounts: Record<string, number | null> = {};
      const nonEmptyFailures: string[] = [];
      await Promise.all(
        targets.map(async (tbl) => {
          const { count, error } = await supabaseAdmin
            .from(tbl)
            .select('*', { count: 'exact', head: true });
          remainingCounts[tbl] = error ? null : (count ?? 0);
          if (
            tbl !== 'profiles' &&
            tbl !== 'role_permissions' &&
            typeof count === 'number' &&
            count > 0
          ) {
            nonEmptyFailures.push(`${tbl} (${count} reg.)`);
          }
        })
      );
      return { remainingCounts, nonEmptyFailures };
    }

    // 1. Intentar RPC atómico admin_reset_tables (soporta reinicio de secuencia de facturas)
    const { data: rpcData, error: rpcErr } = await supabaseAdmin.rpc('admin_reset_tables', {
      p_tables: tables,
      p_reset_invoice_seq: resetInvoiceSeq,
    });

    if (!rpcErr) {
      if (nonSuperIdsToDeleteFromAuth.length > 0) {
        await Promise.allSettled(
          nonSuperIdsToDeleteFromAuth.map((uid) => supabaseAdmin.auth.admin.deleteUser(uid))
        );
      }
      const clearedList: string[] = rpcData?.cleared ?? tables;
      const { remainingCounts, nonEmptyFailures } = await verifyClearedTables(clearedList);
      if (nonEmptyFailures.length > 0) {
        return NextResponse.json(
          {
            error: `Algunas tablas aún conservan registros tras el reinicio: ${nonEmptyFailures.join(', ')}`,
            remainingCounts,
          },
          { status: 500 }
        );
      }
      return NextResponse.json({
        ok: true,
        cleared: clearedList,
        remainingCounts,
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
      // Desvincular auto-referencia si existe merged_into_sale_id
      await supabaseAdmin
        .from('sales')
        .update({ merged_into_sale_id: null })
        .not('merged_into_sale_id', 'is', null);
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
        await supabaseAdmin.from('expenses').update({ session_id: null }).not('session_id', 'is', null);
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

    if (selected.has('role_permissions')) {
      await supabaseAdmin
        .from('role_permissions')
        .delete()
        .neq('role', '__none__');
      cleared.push('role_permissions');
    }

    if (selected.has('profiles')) {
      if (nonSuperIdsToDeleteFromAuth.length > 0) {
        if (!selected.has('sales')) {
          await supabaseAdmin.from('sales').update({ cashier_id: null }).in('cashier_id', nonSuperIdsToDeleteFromAuth);
          await supabaseAdmin.from('sales').update({ waiter_id: null }).in('waiter_id', nonSuperIdsToDeleteFromAuth);
          await supabaseAdmin.from('sales').update({ created_by: null }).in('created_by', nonSuperIdsToDeleteFromAuth);
        }
        if (!selected.has('cash_sessions')) {
          await supabaseAdmin.from('cash_sessions').update({ cashier_id: null }).in('cashier_id', nonSuperIdsToDeleteFromAuth);
          await supabaseAdmin.from('cash_sessions').update({ user_id: null }).in('user_id', nonSuperIdsToDeleteFromAuth);
        }
        if (!selected.has('expenses')) {
          await supabaseAdmin.from('expenses').update({ cashier_id: null }).in('cashier_id', nonSuperIdsToDeleteFromAuth);
        }
        if (!selected.has('fiados')) {
          await supabaseAdmin.from('fiados').update({ created_by: null }).in('created_by', nonSuperIdsToDeleteFromAuth);
        }
        if (!selected.has('fiado_transactions')) {
          await supabaseAdmin.from('fiado_transactions').update({ created_by: null }).in('created_by', nonSuperIdsToDeleteFromAuth);
        }
        if (!selected.has('stock_movements')) {
          await supabaseAdmin.from('stock_movements').update({ user_id: null }).in('user_id', nonSuperIdsToDeleteFromAuth);
        }
        if (!selected.has('audit_logs')) {
          await supabaseAdmin.from('audit_logs').update({ user_id: null }).in('user_id', nonSuperIdsToDeleteFromAuth);
        }
        await supabaseAdmin.from('profiles').delete().neq('role', 'super_admin');
        await Promise.allSettled(
          nonSuperIdsToDeleteFromAuth.map((uid) => supabaseAdmin.auth.admin.deleteUser(uid))
        );
      }
      cleared.push('profiles');
    }

    const { remainingCounts, nonEmptyFailures } = await verifyClearedTables(cleared);
    if (nonEmptyFailures.length > 0) {
      return NextResponse.json(
        {
          error: `Algunas tablas aún conservan registros tras el reinicio: ${nonEmptyFailures.join(', ')}`,
          remainingCounts,
        },
        { status: 500 }
      );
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
      remainingCounts,
      method: 'fallback',
      note: resetInvoiceSeq && selected.has('sales')
        ? 'Tablas reiniciadas. Para reiniciar la numeración de facturas a #1, ejecuta las migraciones 010 y 011.'
        : undefined,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error reiniciando base de datos' },
      { status: 500 }
    );
  }
}
