'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import {
  Wine,
  ShoppingCart,
  Smartphone,
  Package,
  Coins,
  BarChart3,
  LogOut,
} from 'lucide-react';

interface AppNavProps {
  role?: string | null;
  fullName?: string | null;
}

export function AppNav({ role, fullName }: AppNavProps) {
  const pathname = usePathname();
  const router = useRouter();

  const links = [
    { href: '/pos', label: 'Caja POS', icon: ShoppingCart, roles: ['super_admin', 'admin', 'cajero'] },
    { href: '/pedidos', label: 'Pedidos', icon: Smartphone, roles: ['super_admin', 'admin', 'cajero', 'toma_pedidos'] },
    { href: '/inventario', label: 'Inventario', icon: Package, roles: ['super_admin', 'admin'] },
    { href: '/caja', label: 'Caja', icon: Coins, roles: ['super_admin', 'admin', 'cajero'] },
    { href: '/reportes', label: 'Reportes', icon: BarChart3, roles: ['super_admin', 'admin'] },
  ];

  async function handleLogout() {
    await supabase.auth.signOut();
    router.replace('/login');
  }

  return (
    <nav className="print:hidden bg-slate-900 border-b border-slate-800 px-4 py-2 flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <Link href="/" className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center">
            <Wine className="w-4 h-4 text-slate-950 stroke-[2.5]" />
          </div>
          <span className="font-extrabold text-sm text-amber-400 hidden sm:inline">
            AlcaldeLiquorBar
          </span>
        </Link>

        <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-xl border border-slate-800 overflow-x-auto scrollbar-none">
          {links
            .filter(l => !role || l.roles.includes(role))
            .map(item => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-all ${
                    active
                      ? 'bg-brand-500 text-slate-950 shadow-sm'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {fullName && (
          <span className="text-xs text-slate-400 hidden md:inline">
            {fullName} {role ? `(${role})` : ''}
          </span>
        )}
        <button
          onClick={handleLogout}
          className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-slate-100"
          title="Cerrar sesión"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </nav>
  );
}
