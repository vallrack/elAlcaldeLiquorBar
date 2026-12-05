'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import {
  clearActiveCart,
  clearOfflineQueue,
} from '@/lib/offlineQueue';
import {
  ConfigurableRole,
  PERMISSION_DEFINITIONS,
  PermissionKey,
  RolePermissionsMap,
  cloneDefaultPermissions,
  loadRolePermissionsMap,
} from '@/lib/permissions';
import {
  ShieldCheck,
  Database,
  Save,
  RotateCcw,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Trash2,
  RefreshCw,
  X,
} from 'lucide-react';

interface ResetTableOption {
  key: string;
  label: string;
  description: string;
  group: 'operativo' | 'catalogo' | 'sistema';
  dependenciesNote?: string;
}

const RESETTABLE_TABLE_LIST: ResetTableOption[] = [
  {
    key: 'sales',
    label: 'Ventas, Comandas y Facturas (sales)',
    description: 'Todas las ventas cobradas, comandas abiertas y anuladas.',
    group: 'operativo',
    dependenciesNote: 'También limpia los ítems de venta (sale_items).',
  },
  {
    key: 'sale_items',
    label: 'Detalle de Ítems Vendidos (sale_items)',
    description: 'Líneas individuales de productos por factura.',
    group: 'operativo',
  },
  {
    key: 'cash_sessions',
    label: 'Turnos y Cierres de Caja (cash_sessions)',
    description: 'Aperturas, arqueos ciegos e historial de cierres.',
    group: 'operativo',
  },
  {
    key: 'expenses',
    label: 'Gastos y Egresos (expenses)',
    description: 'Salidas de efectivo y gastos registrados en caja.',
    group: 'operativo',
  },
  {
    key: 'fiados',
    label: 'Clientes Fiados (fiados)',
    description: 'Cuentas corrientes y saldos acumulados de clientes.',
    group: 'operativo',
    dependenciesNote: 'También limpia fiado_transactions.',
  },
  {
    key: 'fiado_transactions',
    label: 'Movimientos y Abonos de Fiados (fiado_transactions)',
    description: 'Historial de cargos y abonos de cuentas fiadas.',
    group: 'operativo',
  },
  {
    key: 'stock_movements',
    label: 'Kardex de Inventario (stock_movements)',
    description: 'Historial de entradas, salidas, mermas y reintegros.',
    group: 'operativo',
  },
  {
    key: 'audit_logs',
    label: 'Auditoría del Sistema (audit_logs)',
    description: 'Registro de anulaciones, eliminaciones y cambios críticos.',
    group: 'operativo',
  },
  {
    key: 'products',
    label: 'Catálogo de Productos (products)',
    description: 'Todos los productos, precios, códigos y stock actual.',
    group: 'catalogo',
    dependenciesNote: 'También limpia combo_items, stock_movements y sale_items.',
  },
  {
    key: 'combo_items',
    label: 'Recetas de Combos (combo_items)',
    description: 'Componentes que descuentan los combos.',
    group: 'catalogo',
  },
  {
    key: 'categories',
    label: 'Categorías de Productos (categories)',
    description: 'Categorías del menú (Cervezas, Licores, etc.).',
    group: 'catalogo',
  },
  {
    key: 'tables',
    label: 'Mesas y Zonas (tables)',
    description: 'Mesas, barras y zonas configuradas en el bar.',
    group: 'catalogo',
  },
  {
    key: 'cash_settings',
    label: 'Configuración de Auto-Cierre (cash_settings)',
    description: 'Horario de cierre automático de caja.',
    group: 'sistema',
  },
  {
    key: 'role_permissions',
    label: 'Permisos por Rol (role_permissions)',
    description: 'Restaura los permisos de módulos y funciones a los valores iniciales de fábrica.',
    group: 'sistema',
  },
  {
    key: 'profiles',
    label: 'Usuarios del Sistema (profiles)',
    description: 'Elimina usuarios Admin, Cajero y Toma Pedidos (y sus accesos). Conserva siempre al Super Admin.',
    group: 'sistema',
    dependenciesNote: 'Tu cuenta Super Admin nunca se borra para garantizar el acceso.',
  },
];

const OPERATIVE_KEYS = RESETTABLE_TABLE_LIST.filter((t) => t.group === 'operativo').map((t) => t.key);

const CONFIGURABLE_ROLES: { key: ConfigurableRole; label: string; badge: string }[] = [
  { key: 'admin', label: 'Administrador', badge: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  { key: 'cajero', label: 'Cajero', badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  { key: 'toma_pedidos', label: 'Toma Pedidos', badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
];

export default function ConfiguracionPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ id: string; role: string; full_name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'permisos' | 'basedatos'>('permisos');

  // Permisos
  const [perms, setPerms] = useState<RolePermissionsMap>(cloneDefaultPermissions);
  const [tableExists, setTableExists] = useState(true);
  const [savingPerms, setSavingPerms] = useState(false);
  const [permMsg, setPermMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Reinicio BD
  const [tableCounts, setTableCounts] = useState<Record<string, number | null>>({});
  const [discoveredTables, setDiscoveredTables] = useState<string[]>([]);
  const [loadingCounts, setLoadingCounts] = useState(false);
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [resetInvoiceSeq, setResetInvoiceSeq] = useState(true);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetResult, setResetResult] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadCounts = useCallback(async () => {
    setLoadingCounts(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/admin/reset-db', {
        headers: { Authorization: `Bearer ${session?.access_token ?? ''}` },
      });
      if (res.ok) {
        const data = await res.json();
        setTableCounts(data.counts ?? {});
        if (Array.isArray(data.discovered)) {
          setDiscoveredTables(data.discovered);
        }
      }
    } finally {
      setLoadingCounts(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }
      const { data: prof } = await supabase
        .from('profiles')
        .select('id, role, full_name')
        .eq('id', user.id)
        .single();

      if (!prof || !['super_admin', 'admin'].includes(prof.role)) {
        router.replace('/pos');
        return;
      }

      setProfile(prof);
      const { map, tableExists: exists } = await loadRolePermissionsMap();
      setPerms(map);
      setTableExists(exists);
      setLoading(false);
      if (prof.role === 'super_admin') {
        void loadCounts();
      }
    })();
  }, [router, loadCounts]);

  const isSuperAdmin = profile?.role === 'super_admin';
  const visibleRoles = isSuperAdmin
    ? CONFIGURABLE_ROLES
    : CONFIGURABLE_ROLES.filter((r) => r.key !== 'admin');

  function togglePerm(role: ConfigurableRole, key: PermissionKey) {
    if (key === 'configurar_impresora' && role !== 'admin') return;
    if (!isSuperAdmin && role === 'admin') return;
    setPermMsg(null);
    setPerms((prev) => ({
      ...prev,
      [role]: {
        ...prev[role],
        [key]: !prev[role][key],
      },
    }));
  }

  async function handleSavePermissions() {
    setSavingPerms(true);
    setPermMsg(null);
    try {
      const rows: { role: string; permission_key: string; enabled: boolean; updated_at: string }[] = [];
      const now = new Date().toISOString();
      for (const r of visibleRoles) {
        for (const def of PERMISSION_DEFINITIONS) {
          if (!isSuperAdmin && def.key === 'configurar_impresora') continue;
          const forcedDisabled = def.key === 'configurar_impresora' && r.key !== 'admin';
          rows.push({
            role: r.key,
            permission_key: def.key,
            enabled: forcedDisabled ? false : Boolean(perms[r.key]?.[def.key]),
            updated_at: now,
          });
        }
      }

      const { error } = await supabase
        .from('role_permissions')
        .upsert(rows, { onConflict: 'role,permission_key' });

      if (error) throw error;
      setTableExists(true);
      setPermMsg({ type: 'ok', text: '✓ Permisos guardados y aplicados correctamente en el sistema.' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error guardando permisos';
      setPermMsg({
        type: 'err',
        text: `No se pudieron guardar los permisos (${msg}). Ejecuta primero la migración 010 en Supabase SQL Editor.`,
      });
    } finally {
      setSavingPerms(false);
    }
  }

  function toggleTableSelection(key: string) {
    setSelectedTables((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  }

  const extraTables: ResetTableOption[] = discoveredTables
    .filter((name) => !RESETTABLE_TABLE_LIST.some((t) => t.key === name))
    .map((name) => ({
      key: name,
      label: `Tabla adicional (${name})`,
      description: 'Tabla detectada en el esquema público de la base de datos.',
      group: 'sistema',
    }));

  const allTableOptions = [...RESETTABLE_TABLE_LIST, ...extraTables];

  async function handleConfirmReset(e: React.FormEvent) {
    e.preventDefault();
    if (confirmText.trim() !== 'REINICIAR' || selectedTables.length === 0) return;

    setResetting(true);
    setResetResult(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch('/api/admin/reset-db', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session?.access_token ?? ''}`,
        },
        body: JSON.stringify({
          tables: selectedTables,
          confirmation: confirmText.trim(),
          resetInvoiceSeq,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se pudo reiniciar');

      setConfirmOpen(false);
      setConfirmText('');
      setSelectedTables([]);
      if (Array.isArray(data.cleared) && data.cleared.includes('sales')) {
        await Promise.allSettled([clearOfflineQueue(), clearActiveCart()]);
      }
      if (data.remainingCounts) {
        setTableCounts((prev) => ({ ...prev, ...data.remainingCounts }));
      }
      setResetResult({
        type: 'ok',
        text: `✓ Reinicio completado en: ${(data.cleared ?? []).join(', ')}.${data.note ? ' ' + data.note : ''}`,
      });
      await loadCounts();
      if (Array.isArray(data.cleared) && data.cleared.includes('role_permissions')) {
        const { map, tableExists: exists } = await loadRolePermissionsMap();
        setPerms(map);
        setTableExists(exists);
      }
    } catch (err: unknown) {
      setResetResult({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error reiniciando tablas',
      });
      setConfirmOpen(false);
    } finally {
      setResetting(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-3 sm:p-4 md:p-6 space-y-5 max-w-6xl w-full mx-auto">
        {/* Cabecera */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-amber-400 flex items-center gap-2">
              <ShieldCheck className="w-6 h-6 text-amber-500 shrink-0" />
              {isSuperAdmin
                ? 'Panel Super Admin: Permisos y Base de Datos'
                : 'Gestión de Permisos de Personal'}
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              {isSuperAdmin
                ? 'Controla qué funciones puede usar cada rol y reinicia tablas específicas cuando lo necesites.'
                : 'Activa o desactiva funciones (como impresión de tomadores de pedidos) para Cajero y Toma Pedidos.'}
            </p>
          </div>

          <div className="flex gap-1 bg-slate-900 border border-slate-800 rounded-xl p-1 w-full sm:w-fit overflow-x-auto scrollbar-none">
            <button
              type="button"
              onClick={() => setTab('permisos')}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                tab === 'permisos' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-slate-100'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Permisos por Rol
            </button>
            {isSuperAdmin && (
              <button
                type="button"
                onClick={() => setTab('basedatos')}
                className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-all ${
                  tab === 'basedatos' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                <Database className="w-3.5 h-3.5" />
                Reiniciar Base de Datos
              </button>
            )}
          </div>
        </div>

        {/* ── TAB 1: PERMISOS POR ROL ── */}
        {tab === 'permisos' && (
          <div className="space-y-4">
            {!tableExists && (
              <div className="bg-amber-950/40 border border-amber-500/40 text-amber-200 rounded-2xl p-4 text-xs flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">Falta ejecutar la migración 010 en Supabase</p>
                  <p className="text-amber-300/80 mt-0.5">
                    Actualmente ves los permisos predeterminados. Para guardar cambios personalizados, ejecuta{' '}
                    <code className="bg-slate-950 px-1.5 py-0.5 rounded text-amber-300">
                      supabase/migrations/010_waiters_permissions_and_db_reset.sql
                    </code>{' '}
                    en Supabase SQL Editor.
                  </p>
                </div>
              </div>
            )}

            {permMsg && (
              <div
                className={`rounded-xl px-4 py-3 text-xs font-semibold flex items-center gap-2 border ${
                  permMsg.type === 'ok'
                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                    : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
                }`}
              >
                {permMsg.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
                <span>{permMsg.text}</span>
              </div>
            )}

            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
              <div className="px-4 sm:px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-slate-300">
                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                  <span>
                    El rol <strong className="text-amber-400">Super Admin</strong> siempre conserva acceso total.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPerms(cloneDefaultPermissions());
                      setPermMsg(null);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-300 flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Predeterminados
                  </button>
                  <button
                    type="button"
                    disabled={savingPerms}
                    onClick={handleSavePermissions}
                    className="px-4 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-brand-500 hover:from-amber-400 hover:to-brand-400 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg shadow-amber-500/20 disabled:opacity-50"
                  >
                    {savingPerms ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                    Guardar Permisos
                  </button>
                </div>
              </div>

              {/* Vista tarjetas móvil */}
              <div className="md:hidden divide-y divide-slate-800">
                {PERMISSION_DEFINITIONS.map((def) => (
                  <div key={def.key} className="p-4 space-y-2.5">
                    <div>
                      <p className="font-bold text-xs text-slate-100">{def.label}</p>
                      <p className="text-[11px] text-slate-400">{def.description}</p>
                    </div>
                    <div className={`grid ${visibleRoles.length === 2 ? 'grid-cols-2' : 'grid-cols-3'} gap-2`}>
                      {visibleRoles.map((r) => {
                        const lockedPrinter = def.key === 'configurar_impresora' && r.key !== 'admin';
                        const checked = lockedPrinter ? false : Boolean(perms[r.key]?.[def.key]);
                        return (
                          <button
                            key={r.key}
                            type="button"
                            disabled={lockedPrinter}
                            onClick={() => togglePerm(r.key, def.key)}
                            className={`py-2 px-2 rounded-xl border text-[11px] font-bold transition-all text-center disabled:opacity-45 disabled:cursor-not-allowed ${
                              checked
                                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                                : 'bg-slate-950 border-slate-800 text-slate-500'
                            }`}
                          >
                            <div>{r.label}</div>
                            <div className="text-[9px] mt-0.5">
                              {lockedPrinter ? '🔒 Solo Admin' : checked ? '✓ Activo' : '✕ Inactivo'}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* Vista tabla escritorio */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                    <tr>
                      <th className="py-3 px-5">Función / Módulo</th>
                      {visibleRoles.map((r) => (
                        <th key={r.key} className="py-3 px-4 text-center">
                          <span className={`px-2.5 py-0.5 rounded-full border text-[10px] font-bold ${r.badge}`}>
                            {r.label}
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {PERMISSION_DEFINITIONS.map((def) => (
                      <tr key={def.key} className="hover:bg-slate-800/40">
                        <td className="py-3 px-5">
                          <p className="font-bold text-slate-100">{def.label}</p>
                          <p className="text-[11px] text-slate-400">{def.description}</p>
                        </td>
                        {visibleRoles.map((r) => {
                          const lockedPrinter = def.key === 'configurar_impresora' && r.key !== 'admin';
                          const checked = lockedPrinter ? false : Boolean(perms[r.key]?.[def.key]);
                          return (
                            <td key={r.key} className="py-3 px-4 text-center">
                              {lockedPrinter ? (
                                <span
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-950 border border-slate-800 text-[10px] text-slate-500"
                                  title="Solo Super Admin y Admin pueden configurar la impresora"
                                >
                                  <Lock className="w-2.5 h-2.5" />
                                  Restringido
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => togglePerm(r.key, def.key)}
                                  className={`w-12 h-6 rounded-full transition-all p-0.5 inline-flex items-center ${
                                    checked ? 'bg-emerald-500 justify-end' : 'bg-slate-700 justify-start'
                                  }`}
                                  aria-label={`${def.label} para ${r.label}`}
                                >
                                  <span className="w-5 h-5 rounded-full bg-white shadow" />
                                </button>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ── TAB 2: REINICIAR BASE DE DATOS SELECTIVO ── */}
        {tab === 'basedatos' && isSuperAdmin && (
          <div className="space-y-4">
            <div className="bg-rose-950/25 border border-rose-500/40 rounded-2xl p-4 flex items-start gap-3 text-xs text-rose-200">
              <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold text-rose-300">Zona de Reinicio Selectivo (Solo Super Admin)</p>
                <p>
                  Elige exactamente qué tablas deseas vaciar. Puedes seleccionar tablas operativas, catálogo, permisos o usuarios; tu cuenta{' '}
                  <strong>Super Admin</strong> siempre se conserva protegida para que nunca pierdas acceso.
                </p>
              </div>
            </div>

            {resetResult && (
              <div
                className={`rounded-xl px-4 py-3 text-xs font-semibold flex items-center gap-2 border ${
                  resetResult.type === 'ok'
                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                    : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
                }`}
              >
                {resetResult.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
                <span>{resetResult.text}</span>
              </div>
            )}

            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
              <div className="px-4 sm:px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedTables(OPERATIVE_KEYS)}
                    className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold"
                  >
                    Solo Ventas / Pruebas (conserva catálogo y mesas)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedTables(allTableOptions.map((t) => t.key))}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold"
                  >
                    Seleccionar todas
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedTables([])}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 text-xs font-bold"
                  >
                    Limpiar selección
                  </button>
                </div>

                <button
                  type="button"
                  onClick={loadCounts}
                  disabled={loadingCounts}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-300 flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${loadingCounts ? 'animate-spin' : ''}`} />
                  Actualizar conteos
                </button>
              </div>

              <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {allTableOptions.map((tbl) => {
                  const checked = selectedTables.includes(tbl.key);
                  const count = tableCounts[tbl.key];
                  return (
                    <label
                      key={tbl.key}
                      className={`cursor-pointer rounded-xl p-3.5 border transition-all flex items-start gap-3 ${
                        checked
                          ? 'bg-rose-950/30 border-rose-500/50'
                          : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTableSelection(tbl.key)}
                        className="mt-0.5 w-4 h-4 accent-rose-500 rounded shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-xs text-slate-100 truncate">{tbl.label}</span>
                          <span className="px-2 py-0.5 rounded-full bg-slate-900 border border-slate-700 font-mono text-[10px] font-bold text-amber-300 shrink-0">
                            {count === undefined
                              ? (loadingCounts ? '…' : '—')
                              : count === null
                                ? '—'
                                : `${count} reg.`}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">{tbl.description}</p>
                        {tbl.dependenciesNote && (
                          <p className="text-[10px] text-amber-400/90 mt-1">⚠ {tbl.dependenciesNote}</p>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>

              <div className="px-4 sm:px-5 py-4 bg-slate-950 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={resetInvoiceSeq}
                    onChange={(e) => setResetInvoiceSeq(e.target.checked)}
                    className="w-4 h-4 accent-amber-500 rounded"
                  />
                  Reiniciar numeración de facturas a <strong>#1</strong> (si se reinicia <code>sales</code>)
                </label>

                <button
                  type="button"
                  disabled={selectedTables.length === 0}
                  onClick={() => {
                    setConfirmText('');
                    setConfirmOpen(true);
                  }}
                  className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-black flex items-center justify-center gap-2 shadow-lg shadow-rose-700/25 transition-all"
                >
                  <Trash2 className="w-4 h-4" />
                  Reiniciar {selectedTables.length} tabla(s) seleccionada(s)
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Modal de confirmación de seguridad */}
      {confirmOpen && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-slate-900 border border-rose-500/40 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-sm text-rose-400 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                Confirmar Reinicio de Base de Datos
              </h3>
              <button onClick={() => setConfirmOpen(false)} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmReset} className="p-5 space-y-4">
              <div className="text-xs text-slate-300 space-y-2">
                <p>Vas a vaciar permanentemente las siguientes tablas:</p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedTables.map((t) => (
                    <span key={t} className="px-2 py-0.5 rounded bg-rose-950/60 border border-rose-500/30 text-rose-300 font-mono text-[11px]">
                      {t}
                    </span>
                  ))}
                </div>
                <p className="text-slate-400">
                  Tu cuenta <code>Super Admin</code> se mantendrá protegida en todo momento.
                </p>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Escribe <span className="text-rose-400 font-mono">REINICIAR</span> para confirmar:
                </label>
                <input
                  required
                  autoFocus
                  type="text"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="REINICIAR"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-sm font-mono font-bold text-rose-300 outline-none focus:border-rose-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setConfirmOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={resetting || confirmText.trim() !== 'REINICIAR'}
                  className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-black flex items-center gap-1.5"
                >
                  {resetting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                  Confirmar y Reiniciar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </SidebarLayout>
  );
}
