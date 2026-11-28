import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key);
}

/**
 * POST /api/auth/pin
 * Permite a cajeros y meseros iniciar sesión rápidamente con PIN de 4-6 dígitos.
 * Genera un enlace de sesión y token OTP de forma segura en el servidor sin exponer claves.
 */
export async function POST(req: NextRequest) {
  try {
    const supabaseAdmin = getSupabaseAdmin();
    if (!supabaseAdmin) {
      return NextResponse.json(
        { error: 'Variables de Supabase (URL o SERVICE_ROLE_KEY) no configuradas en el servidor' },
        { status: 500 }
      );
    }
    const { pin } = await req.json();

    if (!pin || typeof pin !== 'string' || pin.length < 4) {
      return NextResponse.json({ error: 'PIN inválido' }, { status: 400 });
    }

    // 1. Buscar perfil activo con este PIN
    const { data: profile, error: profError } = await supabaseAdmin
      .from('profiles')
      .select('id, full_name, role, pin_email')
      .eq('pin_code', pin.trim())
      .eq('active', true)
      .maybeSingle();

    if (profError || !profile) {
      return NextResponse.json({ error: 'PIN incorrecto o usuario inactivo' }, { status: 401 });
    }

    const email = profile.pin_email;
    if (!email) {
      return NextResponse.json(
        { error: 'El usuario no tiene un correo asignado para autenticación' },
        { status: 400 }
      );
    }

    // 2. Generar token de sesión en Supabase Auth
    const { data: linkData, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
      type: 'magiclink',
      email: email,
    });

    if (linkError || !linkData?.properties?.hashed_token) {
      return NextResponse.json(
        { error: linkError?.message || 'Error al generar sesión para el PIN' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      token_hash: linkData.properties.hashed_token,
      profile: {
        id: profile.id,
        full_name: profile.full_name,
        role: profile.role,
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Error interno';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
