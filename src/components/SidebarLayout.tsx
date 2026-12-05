'use client';

import { ReactNode, useEffect } from 'react';
import { AppNav } from '@/components/AppNav';
import { fetchReceiptSettings } from '@/lib/receiptSettings';
import { autoCloseExpiredCashSessions } from '@/lib/cashAutoClose';

interface SidebarLayoutProps {
  role?: string | null;
  fullName?: string | null;
  children: ReactNode;
}

/**
 * Wrapper reutilizable:
 * - Escritorio (md+): sidebar vertical izquierdo fijo + contenido scrollable.
 * - Móvil (<md): barra superior con botón de menú que abre el sidebar vertical izquierdo + contenido.
 */
export function SidebarLayout({ role, fullName, children }: SidebarLayoutProps) {
  useEffect(() => {
    void fetchReceiptSettings();
    void autoCloseExpiredCashSessions();
  }, []);

  return (
    <div className="flex flex-col md:flex-row min-h-screen bg-slate-950">
      <AppNav role={role} fullName={fullName} />
      <main className="flex-1 min-w-0 overflow-y-auto md:min-h-screen">
        {children}
      </main>
    </div>
  );
}
