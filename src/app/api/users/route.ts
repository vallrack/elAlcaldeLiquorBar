import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

function getAdminClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) return null;
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function verifyRequester(req: NextRequest) {
  const supabaseAdmin = getAdminClient();
  if (!supabaseAdmin) {
    return { error: 'Variables de entorno de Supabase no configuradas en el servidor', status: 500 };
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
    return { error: 'Token inválido', status: 401 };
  }

  const { data: requester } = await supabaseAdmin
    .from('profiles')
    .select('id, role, active')
    .eq('id', user.id)
    .single();

  if (!requester?.active || !['super_admin', 'admin'].includes(requester.role)) {
    return { error: 'Sin permisos suficientes', status: 403 };
  }

  return { supabaseAdmin, requester };
}

/**
 * GET /api/users — Listar usuarios ocultando PIN según rol:
 *   - super_admin: ve todos los PINs
 *   - admin: ve PINs de todos EXCEPTO de usuarios super_admin
 *   - otros roles (si tienen acceso por permiso): NO ven ningún PIN
 */
export async function GET(req: NextRequest) {
  try {
    const supabaseAdmin = getAdminClient();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { error: 'Variables de entorno de Supabase no configuradas en el servidor' },
        { status: 500 }
      );
    }

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return NextResponse.json({ error: 'No autenticado' }, { status: 401 });
    }

    const token = authHeader.replace('Bearer ', '');
    const {
      data: { user },
      error: authErr,
    } = await supabaseAdmin.auth.getUser(token);

    if (authErr || !user) {
      return NextResponse.json({ error: 'Token inválido' }, { status: 401 });
    }

    const { data: requester } = await supabaseAdmin
      .from('profiles')
      .select('id, role, active')
      .eq('id', user.id)
      .single();

    if (!requester?.active) {
      return NextResponse.json({ error: 'Sin permisos suficientes' }, { status: 403 });
    }

    const isSuperAdmin = requester.role === 'super_admin';
    const isAdmin = requester.role === 'admin';

    if (!isSuperAdmin && !isAdmin) {
      // Verificar si el rol tiene permiso 'usuarios' configurado por Super Admin
      const { data: perm } = await supabaseAdmin
        .from('role_permissions')
        .select('enabled')
        .eq('role', requester.role)
        .eq('permission_key', 'usuarios')
        .maybeSingle();

      if (!perm?.enabled) {
        return NextResponse.json({ error: 'Sin permisos suficientes' }, { status: 403 });
      }
    }

    const { data: users, error: listErr } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, username, pin_code, pin_email, role, active, created_at')
      .order('created_at', { ascending: true });

    if (listErr) {
      return NextResponse.json({ error: listErr.message }, { status: 400 });
    }

    const sanitized = (users ?? []).map((u) => {
      const canSeeThisPin = isSuperAdmin || (isAdmin && u.role !== 'super_admin');
      return {
        ...u,
        pin_code: canSeeThisPin ? u.pin_code : null,
        pin_hidden: !canSeeThisPin,
      };
    });

    return NextResponse.json({ users: sanitized });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error interno del servidor';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * POST /api/users — Crear nuevo usuario (super_admin o admin)
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await verifyRequester(req);
    if ('error' in ctx) {
      return NextResponse.json({ error: ctx.error }, { status: ctx.status });
    }
    const { supabaseAdmin, requester } = ctx;

    const body = await req.json();
    const { email, password, full_name, username, pin_code, role } = body;

    if (!email || !password || !full_name || !role) {
      return NextResponse.json({ error: 'Faltan campos obligatorios' }, { status: 400 });
    }

    // Admin no puede crear super_admin
    if (requester.role === 'admin' && role === 'super_admin') {
      return NextResponse.json(
        { error: 'Solo el Super Admin puede crear otro Super Admin' },
        { status: 403 }
      );
    }

    // Validar PIN único si se proporcionó
    if (pin_code) {
      const { data: existingPin } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('pin_code', String(pin_code).trim())
        .maybeSingle();
      if (existingPin) {
        return NextResponse.json(
          { error: `El PIN "${pin_code}" ya está asignado a otro usuario` },
          { status: 400 }
        );
      }
    }

    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email: String(email).trim().toLowerCase(),
      password,
      email_confirm: true,
      user_metadata: { full_name, username, pin_code, role },
    });

    if (createErr || !created.user) {
      return NextResponse.json(
        { error: createErr?.message ?? 'Error al crear usuario' },
        { status: 400 }
      );
    }

    // Asegurar perfil actualizado
    await supabaseAdmin.from('profiles').upsert(
      {
        id: created.user.id,
        full_name,
        username: username || String(email).split('@')[0],
        pin_code: pin_code || null,
        pin_email: String(email).trim().toLowerCase(),
        role,
        active: true,
      },
      { onConflict: 'id' }
    );

    return NextResponse.json({ ok: true, user_id: created.user.id });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error interno del servidor';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * PATCH /api/users — Actualizar usuario (perfil + Auth email/contraseña)
 */
export async function PATCH(req: NextRequest) {
  try {
    const ctx = await verifyRequester(req);
    if ('error' in ctx) {
      return NextResponse.json({ error: ctx.error }, { status: ctx.status });
    }
    const { supabaseAdmin, requester } = ctx;

    const body = await req.json();
    const { id, email, password, full_name, username, pin_code, role, active } = body;

    if (!id) {
      return NextResponse.json({ error: 'ID de usuario requerido' }, { status: 400 });
    }

    const { data: target } = await supabaseAdmin
      .from('profiles')
      .select('id, role')
      .eq('id', id)
      .single();

    if (!target) {
      return NextResponse.json({ error: 'Usuario no encontrado' }, { status: 404 });
    }

    if (requester.role === 'admin' && (target.role === 'super_admin' || role === 'super_admin')) {
      return NextResponse.json(
        { error: 'Un administrador no puede modificar o asignar rol Super Admin' },
        { status: 403 }
      );
    }

    // Validar PIN único excluyendo este usuario
    if (pin_code) {
      const { data: existingPin } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('pin_code', String(pin_code).trim())
        .neq('id', id)
        .maybeSingle();
      if (existingPin) {
        return NextResponse.json(
          { error: `El PIN "${pin_code}" ya pertenece a otro usuario` },
          { status: 400 }
        );
      }
    }

    // Actualizar Auth si cambió email o password o metadata
    const metaPayload: Record<string, unknown> = { full_name, username, role };
    if (pin_code !== undefined) {
      metaPayload.pin_code = pin_code;
    }

    const authUpdate: {
      email?: string;
      password?: string;
      email_confirm?: boolean;
      user_metadata?: Record<string, unknown>;
    } = {
      user_metadata: metaPayload,
    };

    if (email && String(email).trim()) {
      authUpdate.email = String(email).trim().toLowerCase();
      authUpdate.email_confirm = true;
    }
    if (password && String(password).length >= 6) {
      authUpdate.password = String(password);
    }

    const { error: authUpdErr } = await supabaseAdmin.auth.admin.updateUserById(id, authUpdate);
    if (authUpdErr) {
      return NextResponse.json({ error: authUpdErr.message }, { status: 400 });
    }

    const profileUpdate: Record<string, unknown> = {
      full_name,
      username,
      role,
      active,
      updated_at: new Date().toISOString(),
    };
    if (pin_code !== undefined) {
      profileUpdate.pin_code = pin_code || null;
    }
    if (email && String(email).trim()) {
      profileUpdate.pin_email = String(email).trim().toLowerCase();
    }

    const { error: profErr } = await supabaseAdmin
      .from('profiles')
      .update(profileUpdate)
      .eq('id', id);

    if (profErr) {
      return NextResponse.json({ error: profErr.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error interno del servidor';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/**
 * DELETE /api/users?id=... — Eliminar usuario o desactivar si tiene historial
 */
export async function DELETE(req: NextRequest) {
  try {
    const ctx = await verifyRequester(req);
    if ('error' in ctx) {
      return NextResponse.json({ error: ctx.error }, { status: ctx.status });
    }
    const { supabaseAdmin, requester } = ctx;

    const id = req.nextUrl.searchParams.get('id');
    const mode = req.nextUrl.searchParams.get('mode') ?? 'hard';

    if (!id) {
      return NextResponse.json({ error: 'ID requerido' }, { status: 400 });
    }
    if (id === requester.id) {
      return NextResponse.json({ error: 'No puedes eliminar tu propio usuario' }, { status: 400 });
    }

    const { data: target } = await supabaseAdmin
      .from('profiles')
      .select('id, role')
      .eq('id', id)
      .single();

    if (!target) {
      return NextResponse.json({ error: 'Usuario no encontrado' }, { status: 404 });
    }

    if (requester.role === 'admin' && target.role === 'super_admin') {
      return NextResponse.json(
        { error: 'Un administrador no puede eliminar un Super Admin' },
        { status: 403 }
      );
    }

    if (mode === 'soft') {
      await supabaseAdmin.from('profiles').update({ active: false }).eq('id', id);
      return NextResponse.json({ ok: true, softDeleted: true });
    }

    // Intentar borrar perfil y usuario en Auth
    const { error: delProfErr } = await supabaseAdmin.from('profiles').delete().eq('id', id);
    if (delProfErr) {
      // Si tiene ventas/turnos asociados por FK, desactivar en lugar de fallar
      await supabaseAdmin.from('profiles').update({ active: false }).eq('id', id);
      return NextResponse.json({
        ok: true,
        softDeleted: true,
        message: 'El usuario tiene historial de ventas/turnos; fue desactivado para conservar la auditoría.',
      });
    }

    const { error: delAuthErr } = await supabaseAdmin.auth.admin.deleteUser(id);
    if (delAuthErr) {
      return NextResponse.json({ error: delAuthErr.message }, { status: 400 });
    }

    return NextResponse.json({ ok: true, softDeleted: false });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error interno del servidor';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
