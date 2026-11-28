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
          hasUrl: !!supabaseUrl,
          hasKey: !!serviceRoleKey,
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

    // 1. Buscar si el usuario ya existe en Supabase Auth
    const { data: userList, error: listError } = await supabaseAdmin.auth.admin.listUsers();
    if (listError) {
      return NextResponse.json({ ok: false, error: listError.message }, { status: 500 });
    }

    let user = userList.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());

    if (!user) {
      // 2. Crear usuario si no existe
      const { data: newUser, error: createError } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: {
          full_name: 'Super Admin Vallrack',
          role: 'super_admin',
          pin_code: pin,
        },
      });

      if (createError) {
        return NextResponse.json({ ok: false, error: createError.message }, { status: 500 });
      }
      user = newUser.user;
    } else {
      // 3. Si ya existe, actualizar contraseña y confirmar email
      const { data: updatedUser, error: updateError } = await supabaseAdmin.auth.admin.updateUserById(
        user.id,
        {
          password,
          email_confirm: true,
          user_metadata: {
            full_name: 'Super Admin Vallrack',
            role: 'super_admin',
            pin_code: pin,
          },
        }
      );
      if (updateError) {
        return NextResponse.json({ ok: false, error: updateError.message }, { status: 500 });
      }
      user = updatedUser.user;
    }

    // 4. Asegurar el perfil en public.profiles
    const { error: profileError } = await supabaseAdmin.from('profiles').upsert(
      {
        id: user.id,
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
        { ok: false, error: `Error en perfil: ${profileError.message}` },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      message: 'Super Administrador creado y configurado con éxito en Supabase Auth y Profiles',
      user: {
        id: user.id,
        email: user.email,
        role: 'super_admin',
        pin: pin,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error desconocido';
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
