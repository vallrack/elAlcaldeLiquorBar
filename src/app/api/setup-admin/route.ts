import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export async function GET() {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Faltan variables en Vercel: SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY',
        },
        { status: 500 }
      );
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    const email = 'vallrack67@gmail.com';
    const password = 'Agnusde9-.';
    const pin = '1234';

    let userId: string | null = null;

    // 1. Intentar crear el usuario directamente en Auth
    const { data: createData, error: createError } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: 'Super Admin Vallrack',
        role: 'super_admin',
        pin_code: pin,
      },
    });

    if (createData?.user) {
      userId = createData.user.id;
    } else if (createError) {
      // 2. Si ya existe, buscar su ID en profiles o auth
      const { data: prof } = await supabaseAdmin
        .from('profiles')
        .select('id')
        .eq('pin_email', email)
        .maybeSingle();

      if (prof?.id) {
        userId = prof.id;
        await supabaseAdmin.auth.admin.updateUserById(prof.id, {
          password,
          email_confirm: true,
        });
      } else {
        return NextResponse.json(
          { ok: false, error: `Error de Supabase Auth: ${createError.message}` },
          { status: 500 }
        );
      }
    }

    if (!userId) {
      return NextResponse.json(
        { ok: false, error: 'No se pudo obtener el ID del usuario en Supabase Auth' },
        { status: 500 }
      );
    }

    // 3. Asegurar el perfil en public.profiles con rol super_admin
    const { error: profileError } = await supabaseAdmin.from('profiles').upsert(
      {
        id: userId,
        full_name: 'Super Admin Vallrack',
        username: 'vallrack',
        pin_code: pin,
        pin_email: email,
        role: 'super_admin',
        active: true,
      },
      { onConflict: 'id' }
    );

    if (profileError) {
      return NextResponse.json(
        { ok: false, error: `Error en tabla profiles: ${profileError.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      message: '¡Super Administrador configurado exitosamente!',
      user: {
        id: userId,
        email,
        role: 'super_admin',
        pin,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error desconocido';
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
