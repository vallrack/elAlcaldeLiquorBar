'use client';

import { useState } from 'react';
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
  Users,
  ChevronRight,
  CreditCard,
  Menu,
  X,
  LayoutGrid,
  Sliders,
  Receipt,
} from 'lucide-react';
import { PermissionKey, useRolePermissions } from '@/lib/permissions';

interface AppNavProps {
  role?: string | null;
  fullName?: string | null;
}

const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Super Admin',
  admin: 'Administrador',
  cajero: 'Cajero',
  toma_pedidos: 'Toma Pedidos',
};

export function AppNav({ role, fullName }: AppNavProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { can } = useRolePermissions(role);

  const links: Array<{
    href: string;
    label: string;
    icon: typeof ShoppingCart;
    roles: string[];
    permission?: PermissionKey;
    superAdminOnly?: boolean;
    color: string;
  }> = [
    {
      href: '/pos',
      label: 'Caja POS',
      icon: ShoppingCart,
      roles: ['super_admin', 'admin', 'cajero'],
      permission: 'pos',
      color: 'text-amber-400',
    },
    {
      href: '/pedidos',
      label: 'Pedidos',
      icon: Smartphone,
      roles: ['super_admin', 'admin', 'cajero', 'toma_pedidos'],
      permission: 'pedidos',
      color: 'text-sky-400',
    },
    {
      href: '/inventario',
      label: 'Inventario',
      icon: Package,
      roles: ['super_admin', 'admin', 'cajero'],
      permission: 'inventario',
      color: 'text-emerald-400',
    },
    {
      href: '/usuarios',
      label: 'Usuarios',
      icon: Users,
      roles: ['super_admin', 'admin'],
      permission: 'usuarios',
      color: 'text-purple-400',
    },
    {
      href: '/mesas',
      label: 'Mesas / Zonas',
      icon: LayoutGrid,
      roles: ['super_admin', 'admin', 'cajero'],
      permission: 'mesas',
      color: 'text-teal-400',
    },
    {
      href: '/caja',
      label: 'Control Caja',
      icon: Coins,
      roles: ['super_admin', 'admin', 'cajero'],
      permission: 'caja',
      color: 'text-orange-400',
    },
    {
      href: '/fiados',
      label: 'Fiados',
      icon: CreditCard,
      roles: ['super_admin', 'admin', 'cajero'],
      permission: 'fiados',
      color: 'text-rose-400',
    },
    {
      href: '/reportes',
      label: 'Reportes',
      icon: BarChart3,
      roles: ['super_admin', 'admin', 'cajero'],
      permission: 'reportes',
      color: 'text-brand-400',
    },
    {
      href: '/recibos',
      label: 'Recibos / QR',
      icon: Receipt,
      roles: ['super_admin', 'admin'],
      color: 'text-cyan-400',
    },
    {
      href: '/configuracion',
      label: role === 'admin' ? 'Permisos' : 'Configuración',
      icon: Sliders,
      roles: ['super_admin', 'admin'],
      color: 'text-amber-300',
    },
  ];

  async function handleLogout() {
    await supabase.auth.signOut();
    router.replace('/login');
  }

  const visibleLinks = links.filter((l) => {
    if (!role) return !l.superAdminOnly;
    if (l.superAdminOnly) return role === 'super_admin';
    if (l.permission) return can(l.permission);
    return l.roles.includes(role);
  });
  const currentLink = visibleLinks.find(
    (l) => pathname === l.href || pathname.startsWith(l.href + '/')
  );

  const navContent = (
    <div className="flex flex-col h-full">
      {/* Logo */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-slate-800 shrink-0">
        <Link
          href="/"
          onClick={() => setMobileOpen(false)}
          className="flex items-center gap-3 min-w-0"
        >
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center shadow-lg shadow-brand-500/30 shrink-0">
            <Wine className="w-5 h-5 text-slate-950 stroke-[2.5]" />
          </div>
          <div className="min-w-0">
            <p className="font-extrabold text-sm text-amber-400 leading-tight truncate">
              AlcaldeLiquorBar
            </p>
            <p className="text-[10px] text-slate-500 leading-tight">Sistema POS</p>
          </div>
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="md:hidden p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800"
          aria-label="Cerrar menú"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Nav Links (Vertical) */}
      <nav className="flex-1 py-4 px-3 space-y-1 overflow-y-auto">
        {visibleLinks.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href || pathname.startsWith(item.href + '/');
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-semibold transition-all group ${
                active
                  ? 'bg-brand-500/15 text-brand-300 border border-brand-500/30 shadow-sm'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 transition-colors ${
                  active ? 'text-brand-400' : item.color + ' opacity-70 group-hover:opacity-100'
                }`}
              />
              <span className="flex-1">{item.label}</span>
              {active && <ChevronRight className="w-3.5 h-3.5 text-brand-400 shrink-0" />}
            </Link>
          );
        })}
      </nav>

      {/* Footer: usuario + logout */}
      <div className="border-t border-slate-800 p-3 space-y-2 shrink-0">
        {fullName && (
          <div className="px-3 py-2 bg-slate-950/60 rounded-xl">
            <p className="text-xs font-bold text-slate-200 truncate">{fullName}</p>
            <p className="text-[10px] text-slate-500 mt-0.5">
              {role ? (ROLE_LABELS[role] ?? role) : ''}
            </p>
          </div>
        )}
        <button
          onClick={handleLogout}
          className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-rose-400 hover:bg-rose-950/30 transition-all"
        >
          <LogOut className="w-4 h-4" />
          Cerrar sesión
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* ── Barra superior compacta solo en móvil (< md) ── */}
      <div
        className="print:hidden md:hidden sticky top-0 z-30 bg-slate-900/95 backdrop-blur border-b border-slate-800 px-3 pb-2.5 flex items-center justify-between gap-3"
        style={{ paddingTop: 'max(0.625rem, env(safe-area-inset-top))' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 shrink-0"
            aria-label="Abrir menú"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <p className="font-extrabold text-sm text-amber-400 leading-tight truncate">
              {currentLink?.label ?? 'AlcaldeLiquorBar'}
            </p>
            <p className="text-[10px] text-slate-500 truncate">
              {fullName ? `${fullName} · ${role ? (ROLE_LABELS[role] ?? role) : ''}` : 'AlcaldeLiquorBar POS'}
            </p>
          </div>
        </div>
        <button
          onClick={handleLogout}
          className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 hover:text-rose-400 shrink-0"
          title="Cerrar sesión"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>

      {/* ── Drawer lateral izquierdo en móvil ── */}
      {mobileOpen && (
        <div className="print:hidden fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside
            className="relative w-64 max-w-[80vw] bg-slate-900 border-r border-slate-800 h-full z-10 shadow-2xl"
            style={{ paddingTop: 'env(safe-area-inset-top)' }}
          >
            {navContent}
          </aside>
        </div>
      )}

      {/* ── Sidebar vertical izquierdo fijo en escritorio (md+) ── */}
      <aside className="print:hidden hidden md:flex w-56 h-screen sticky top-0 bg-slate-900 border-r border-slate-800 flex-col shrink-0 z-20">
        {navContent}
      </aside>
    </>
  );
}
