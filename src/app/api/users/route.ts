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

    const [{ data: users, error: listErr }, authListRes] = await Promise.all([
      supabaseAdmin
        .from('profiles')
        .select('id, full_name, username, pin_code, pin_email, role, active, created_at')
        .order('created_at', { ascending: true }),
      supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    ]);

    if (listErr) {
      return NextResponse.json({ error: listErr.message }, { status: 400 });
    }

    const authEmailMap = new Map<string, string>();
    if (!authListRes.error && authListRes.data?.users) {
      for (const au of authListRes.data.users) {
        if (au.id && au.email) authEmailMap.set(au.id, au.email);
      }
    }

    const sanitized = (users ?? []).map((u) => {
      const canSeeThisPin = isSuperAdmin || (isAdmin && u.role !== 'super_admin');
      const resolvedEmail = authEmailMap.get(u.id) ?? u.pin_email ?? null;
      return {
        ...u,
        pin_email: resolvedEmail,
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

    const cleanEmail = String(email).trim().toLowerCase();
    const cleanName = String(full_name).trim();
    const cleanUsername = String(username || cleanEmail.split('@')[0]).trim();
    const cleanPin = pin_code ? String(pin_code).trim() : null;

    // Validar correo único antes de crear
    const { data: existingEmailProf } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, active')
      .ilike('pin_email', cleanEmail)
      .maybeSingle();
    if (existingEmailProf) {
      return NextResponse.json(
        {
          error: existingEmailProf.active
            ? `El correo "${cleanEmail}" ya está registrado para otro usuario`
            : `El correo "${cleanEmail}" ya pertenece al usuario inactivo "${existingEmailProf.full_name}". Búscalo en la pestaña "Inactivos" y haz clic en Reactivar.`,
        },
        { status: 400 }
      );
    }

    // Validar PIN único si se proporcionó
    if (cleanPin) {
      const { data: existingPin } = await supabaseAdmin
        .from('profiles')
        .select('id, full_name, active')
        .eq('pin_code', cleanPin)
        .maybeSingle();
      if (existingPin) {
        return NextResponse.json(
          {
            error: existingPin.active
              ? `El PIN "${cleanPin}" ya está asignado a otro usuario`
              : `El PIN "${cleanPin}" ya pertenece al usuario inactivo "${existingPin.full_name}". Puedes reactivarlo en la pestaña "Inactivos".`,
          },
          { status: 400 }
        );
      }
    }

    const { data: created, error: createErr } = await supabaseAdmin.auth.admin.createUser({
      email: cleanEmail,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: cleanName,
        username: cleanUsername,
        pin_code: cleanPin,
        role,
      },
    });

    if (createErr || !created.user) {
      return NextResponse.json(
        { error: createErr?.message ?? 'Error al crear usuario' },
        { status: 400 }
      );
    }

    // Asegurar perfil actualizado y validar que no falle silenciosamente
    const { error: upsertErr } = await supabaseAdmin.from('profiles').upsert(
      {
        id: created.user.id,
        full_name: cleanName,
        username: cleanUsername,
        pin_code: cleanPin,
        pin_email: cleanEmail,
        role,
        active: true,
      },
      { onConflict: 'id' }
    );

    if (upsertErr) {
      await supabaseAdmin.auth.admin.deleteUser(created.user.id).catch(() => {});
      return NextResponse.json(
        { error: `No se pudo guardar el perfil del usuario: ${upsertErr.message}` },
        { status: 400 }
      );
    }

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

    const cleanName = full_name !== undefined && full_name !== null ? String(full_name).trim() : undefined;
    const cleanUsername = username !== undefined ? (username ? String(username).trim() : null) : undefined;
    const cleanEmail = email && String(email).trim() ? String(email).trim().toLowerCase() : undefined;
    const cleanPin = pin_code !== undefined ? (pin_code ? String(pin_code).trim() : null) : undefined;

    if (cleanEmail) {
      const { data: existingEmail } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .ilike('pin_email', cleanEmail)
        .neq('id', id)
        .maybeSingle();
      if (existingEmail) {
        return NextResponse.json(
          { error: `El correo "${cleanEmail}" ya pertenece a otro usuario` },
          { status: 400 }
        );
      }
    }

    // Validar PIN único excluyendo este usuario
    if (cleanPin) {
      const { data: existingPin } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('pin_code', cleanPin)
        .neq('id', id)
        .maybeSingle();
      if (existingPin) {
        return NextResponse.json(
          { error: `El PIN "${cleanPin}" ya pertenece a otro usuario` },
          { status: 400 }
        );
      }
    }

    // Actualizar Auth solo con campos enviados (y quitar cualquier ban al reactivar)
    const metaPayload: Record<string, unknown> = {};
    if (cleanName !== undefined) metaPayload.full_name = cleanName;
    if (cleanUsername !== undefined) metaPayload.username = cleanUsername;
    if (role !== undefined) metaPayload.role = role;
    if (cleanPin !== undefined) metaPayload.pin_code = cleanPin;

    const authUpdate: {
      email?: string;
      password?: string;
      email_confirm?: boolean;
      ban_duration?: string;
      user_metadata?: Record<string, unknown>;
    } = {};

    if (Object.keys(metaPayload).length > 0) {
      authUpdate.user_metadata = metaPayload;
    }
    if (cleanEmail) {
      authUpdate.email = cleanEmail;
      authUpdate.email_confirm = true;
    }
    if (password && String(password).length >= 6) {
      authUpdate.password = String(password);
    }
    if (active === true) {
      authUpdate.ban_duration = 'none';
      authUpdate.email_confirm = true;
    }

    let updatedAuthEmail: string | undefined;
    if (Object.keys(authUpdate).length > 0) {
      const { data: updatedAuth, error: authUpdErr } = await supabaseAdmin.auth.admin.updateUserById(id, authUpdate);
      if (authUpdErr) {
        return NextResponse.json({ error: authUpdErr.message }, { status: 400 });
      }
      updatedAuthEmail = updatedAuth?.user?.email;
    }

    const profileUpdate: Record<string, unknown> = {};
    if (cleanName !== undefined) profileUpdate.full_name = cleanName;
    if (cleanUsername !== undefined) profileUpdate.username = cleanUsername;
    if (role !== undefined) profileUpdate.role = role;
    if (typeof active === 'boolean') profileUpdate.active = active;
    if (cleanPin !== undefined) profileUpdate.pin_code = cleanPin;
    if (cleanEmail) {
      profileUpdate.pin_email = updatedAuthEmail ?? cleanEmail;
    }

    if (Object.keys(profileUpdate).length === 0) {
      return NextResponse.json({ ok: true });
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
