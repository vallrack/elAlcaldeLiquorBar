import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const TARGET_EMAIL = 'vallrack67@gmail.com';
const TARGET_PASSWORD = 'Agnusde9-.';
const TARGET_PIN = '1234';

export async function GET() {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json(
        { ok: false, error: 'Faltan variables: SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY' },
        { status: 500 }
      );
    }

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Guard de seguridad: si ya existe un super_admin activo, bloquear el restablecimiento público
    const { data: existingAdmin } = await admin
      .from('profiles')
      .select('id')
      .eq('role', 'super_admin')
      .eq('active', true)
      .limit(1)
      .maybeSingle();

    if (existingAdmin) {
      return NextResponse.json(
        { ok: false, error: 'El Super Administrador ya fue configurado. Endpoint deshabilitado por seguridad.' },
        { status: 403 }
      );
    }

    const log: string[] = [];

    // ── 1. Reparar trigger roto antes de crear el usuario ──────────────────
    // El trigger handle_new_user falla si profiles.role es un ENUM.
    // Lo reemplazamos por una versión que hace el cast correctamente.
    const { error: triggerErr } = await admin.rpc('exec_sql' as never, {
      sql: `
        CREATE OR REPLACE FUNCTION public.handle_new_user()
        RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
        DECLARE v_role_val TEXT;
        BEGIN
          v_role_val := COALESCE(NEW.raw_user_meta_data->>'role', 'toma_pedidos');
          BEGIN
            INSERT INTO public.profiles (id, full_name, username, pin_code, pin_email, role, active)
            VALUES (
              NEW.id,
              COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email,'@',1)),
              COALESCE(NEW.raw_user_meta_data->>'username', split_part(NEW.email,'@',1)),
              COALESCE(NEW.raw_user_meta_data->>'pin_code','1234'),
              NEW.email,
              v_role_val::public.user_role,
              true
            ) ON CONFLICT (id) DO UPDATE SET
              full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
              pin_code  = COALESCE(EXCLUDED.pin_code,  public.profiles.pin_code),
              pin_email = EXCLUDED.pin_email,
              role      = EXCLUDED.role;
          EXCEPTION WHEN others THEN
            INSERT INTO public.profiles (id, full_name, username, pin_code, pin_email, active)
            VALUES (
              NEW.id,
              COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email,'@',1)),
              COALESCE(NEW.raw_user_meta_data->>'username', split_part(NEW.email,'@',1)),
              COALESCE(NEW.raw_user_meta_data->>'pin_code','1234'),
              NEW.email,
              true
            ) ON CONFLICT (id) DO NOTHING;
          END;
          RETURN NEW;
        END; $$;

        DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
        CREATE TRIGGER on_auth_user_created
          AFTER INSERT ON auth.users
          FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

        UPDATE auth.users
          SET confirmation_token   = COALESCE(confirmation_token, ''),
              recovery_token       = COALESCE(recovery_token, ''),
              email_change_token_new = COALESCE(email_change_token_new, ''),
              email_change         = COALESCE(email_change, '')
          WHERE confirmation_token IS NULL
             OR recovery_token     IS NULL;
      `,
    } as never);

    if (triggerErr) {
      log.push(`[warn] exec_sql RPC no disponible (${triggerErr.message}) – continuando sin reparar trigger`);
    } else {
      log.push('[ok] Trigger reparado y NULLs de auth.users limpiados');
    }

    // ── 2. Crear o actualizar el usuario en Supabase Auth ─────────────────
    let userId: string | null = null;

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email: TARGET_EMAIL,
      password: TARGET_PASSWORD,
      email_confirm: true,
      user_metadata: {
        full_name: 'Super Admin Vallrack',
        role: 'super_admin',
        pin_code: TARGET_PIN,
      },
    });

    if (created?.user) {
      userId = created.user.id;
      log.push(`[ok] Usuario creado en Auth: ${userId}`);
    } else {
      log.push(`[info] createUser error: ${createErr?.message}`);

      // Ya existía → buscar su ID en profiles
      const { data: prof } = await admin
        .from('profiles')
        .select('id')
        .eq('pin_email', TARGET_EMAIL)
        .maybeSingle();

      if (prof?.id) {
        userId = prof.id;
        const { error: updErr } = await admin.auth.admin.updateUserById(prof.id, {
          password: TARGET_PASSWORD,
          email_confirm: true,
          user_metadata: {
            full_name: 'Super Admin Vallrack',
            role: 'super_admin',
            pin_code: TARGET_PIN,
          },
        });
        if (updErr) {
          return NextResponse.json(
            { ok: false, error: `updateUserById: ${updErr.message}`, log },
            { status: 500 }
          );
        }
        log.push(`[ok] Contraseña y metadata actualizadas para: ${userId}`);
      } else {
        return NextResponse.json(
          { ok: false, error: `No existe usuario ni perfil con ese email. Auth error: ${createErr?.message}`, log },
          { status: 500 }
        );
      }
    }

    // ── 3. Forzar el perfil con super_admin ───────────────────────────────
    const profilePayload = {
      id: userId,
      full_name: 'Super Admin Vallrack',
      username: 'vallrack',
      pin_code: TARGET_PIN,
      pin_email: TARGET_EMAIL,
      active: true,
    };

    // Intentar primero con el enum, luego sin el campo role si falla
    const { error: upErr1 } = await admin.from('profiles').upsert(
      { ...profilePayload, role: 'super_admin' },
      { onConflict: 'id' }
    );

    if (upErr1) {
      log.push(`[warn] upsert con role falló (${upErr1.message}), intentando sin role…`);
      const { error: upErr2 } = await admin.from('profiles').upsert(profilePayload, { onConflict: 'id' });
      if (upErr2) {
        return NextResponse.json(
          { ok: false, error: `profiles upsert: ${upErr2.message}`, log },
          { status: 500 }
        );
      }
      log.push('[ok] Perfil guardado (sin campo role – deberás asignarlo manualmente en Supabase > Table Editor > profiles)');
    } else {
      log.push('[ok] Perfil guardado con role = super_admin');
    }

    // ── 4. Verificar que el perfil quedó bien ─────────────────────────────
    const { data: check } = await admin
      .from('profiles')
      .select('id, role, pin_code, active')
      .eq('id', userId)
      .single();

    return NextResponse.json({
      ok: true,
      message: '¡Super Administrador configurado exitosamente!',
      user: {
        id: userId,
        email: TARGET_EMAIL,
        profile: check,
        credentials: { email: TARGET_EMAIL, password: TARGET_PASSWORD, pin: TARGET_PIN },
      },
      log,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error desconocido';
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
