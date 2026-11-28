'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';

/**
 * Raíz: detecta sesión activa y redirige al módulo según el rol,
 * o al login si no hay sesión.
 */
export default function RootPage() {
  const router = useRouter();

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        router.replace('/login');
        return;
      }

      const { data: profile } = await supabase
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .single();

      switch (profile?.role) {
        case 'toma_pedidos':
          router.replace('/pedidos');
          break;
        case 'cajero':
        case 'admin':
        case 'super_admin':
        default:
          router.replace('/pos');
      }
    })();
  }, [router]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-950">
      <div className="text-center space-y-3">
        <div className="w-12 h-12 border-4 border-brand-500 border-t-transparent rounded-full animate-spin mx-auto" />
        <p className="text-slate-400 text-sm">Verificando sesión…</p>
      </div>
    </div>
  );
}
