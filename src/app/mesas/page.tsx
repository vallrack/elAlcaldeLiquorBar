'use client';

import { useEffect, useState, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import {
  LayoutGrid,
  Plus,
  Edit2,
  Trash2,
  X,
  Loader2,
  Search,
  CheckCircle2,
  Power,
  UtensilsCrossed,
  UserCheck,
  Users,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { hasPermission, loadRolePermissionsMap } from '@/lib/permissions';
import { PaginationBar, paginateSlice } from '@/components/Pagination';

export interface BarTable {
  id: string;
  name: string;
  zone: string;
  display_order: number;
  active: boolean;
  assigned_waiter_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

interface StaffProfile {
  id: string;
  full_name: string;
  role: string;
}

const DEFAULT_ZONES = ['Principal', 'Barra', 'Terraza', 'VIP', 'Segundo Piso'];

export default function MesasPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ id: string; role: string; full_name: string } | null>(null);
  const [tables, setTables] = useState<BarTable[]>([]);
  const [staffList, setStaffList] = useState<StaffProfile[]>([]);
  const [search, setSearch] = useState('');
  const [selectedZone, setSelectedZone] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Modals
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [editTarget, setEditTarget] = useState<BarTable | null>(null);
  const [formName, setFormName] = useState('');
  const [formZone, setFormZone] = useState('Principal');
  const [formCustomZone, setFormCustomZone] = useState('');
  const [formOrder, setFormOrder] = useState<number>(0);
  const [formActive, setFormActive] = useState(true);
  const [formWaiterId, setFormWaiterId] = useState<string>('');

  // Modal asignación múltiple
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false);
  const [bulkWaiterId, setBulkWaiterId] = useState<string>('');
  const [bulkSelectedTableIds, setBulkSelectedTableIds] = useState<string[]>([]);

  // Confirm delete
  const [deleteTarget, setDeleteTarget] = useState<BarTable | null>(null);

  // Paginación
  const [mesasPage, setMesasPage] = useState(1);
  const [mesasPageSize, setMesasPageSize] = useState(8);
  const [bulkMesasPage, setBulkMesasPage] = useState(1);

  /* ── Auth check ─────────────────────────────────────────────────────────── */
  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }
      const { data } = await supabase
        .from('profiles')
        .select('id, role, full_name')
        .eq('id', user.id)
        .single();
      const { map: permMap } = await loadRolePermissionsMap();
      if (!data || !hasPermission(permMap, data.role, 'mesas')) {
        router.replace('/pos'); return;
      }
      setProfile(data);
    })();
  }, [router]);

  const fetchStaff = useCallback(async () => {
    const { data } = await supabase
      .from('profiles')
      .select('id, full_name, role, active')
      .eq('active', true)
      .order('full_name');
    if (data) {
      const sorted = (data as (StaffProfile & { active: boolean })[]).sort((a, b) => {
        const aIsWaiter = a.role === 'toma_pedidos' ? 0 : 1;
        const bIsWaiter = b.role === 'toma_pedidos' ? 0 : 1;
        return aIsWaiter - bIsWaiter || a.full_name.localeCompare(b.full_name);
      });
      setStaffList(sorted);
    }
  }, []);

  /* ── Fetch tables ───────────────────────────────────────────────────────── */
  const fetchTables = useCallback(async () => {
    setLoading(true);
    const { data, error: err } = await supabase
      .from('tables')
      .select('*')
      .order('zone', { ascending: true })
      .order('display_order', { ascending: true });

    if (err) {
      setError(err.message);
    } else {
      setTables(data ?? []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    fetchTables();
    fetchStaff();

    // Suscripción Realtime para actualizar inmediatamente
    const channel = supabase
      .channel('tables_changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' }, () => {
        fetchTables();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [fetchTables, fetchStaff]);

  function notify(msg: string) {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  }

  /* ── Open create modal ──────────────────────────────────────────────────── */
  function openCreate() {
    setError(null);
    setEditTarget(null);
    setFormName('');
    setFormZone('Principal');
    setFormCustomZone('');
    setFormOrder(tables.length + 1);
    setFormActive(true);
    setFormWaiterId('');
    setModalMode('create');
  }

  /* ── Open edit modal ────────────────────────────────────────────────────── */
  function openEdit(t: BarTable) {
    setError(null);
    setEditTarget(t);
    setFormName(t.name);
    const isStandard = DEFAULT_ZONES.includes(t.zone);
    setFormZone(isStandard ? t.zone : 'Otro');
    setFormCustomZone(isStandard ? '' : t.zone);
    setFormOrder(t.display_order ?? 0);
    setFormActive(t.active);
    setFormWaiterId(t.assigned_waiter_id || '');
    setModalMode('edit');
  }

  async function handleAssignTableWaiter(tableId: string, waiterId: string | null) {
    setError(null);
    const { error: rpcErr } = await supabase.rpc('assign_table_waiter', {
      p_table_id: tableId,
      p_waiter_id: waiterId || null,
    });
    if (rpcErr) {
      const { error: updErr } = await supabase
        .from('tables')
        .update({ assigned_waiter_id: waiterId || null, updated_at: new Date().toISOString() })
        .eq('id', tableId);
      if (updErr) {
        setError(updErr.message || rpcErr.message);
        return;
      }
    }
    setTables((prev) =>
      prev.map((item) => (item.id === tableId ? { ...item, assigned_waiter_id: waiterId || null } : item))
    );
    const wName = waiterId ? staffList.find((s) => s.id === waiterId)?.full_name : null;
    notify(wName ? `Mesa asignada a ${wName}.` : 'Mesa dejada sin asignación fija (libre).');
  }

  async function handleBulkAssignSave(e: React.FormEvent) {
    e.preventDefault();
    if (bulkSelectedTableIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const targetWaiter = bulkWaiterId || null;
      for (const tId of bulkSelectedTableIds) {
        const { error: rpcErr } = await supabase.rpc('assign_table_waiter', {
          p_table_id: tId,
          p_waiter_id: targetWaiter,
        });
        if (rpcErr) {
          const { error: updErr } = await supabase
            .from('tables')
            .update({ assigned_waiter_id: targetWaiter, updated_at: new Date().toISOString() })
            .eq('id', tId);
          if (updErr) throw updErr;
        }
      }
      setBulkAssignOpen(false);
      await fetchTables();
      const wName = targetWaiter ? staffList.find((s) => s.id === targetWaiter)?.full_name : null;
      notify(
        wName
          ? `${bulkSelectedTableIds.length} mesa(s) asignadas a ${wName}.`
          : `${bulkSelectedTableIds.length} mesa(s) liberadas (sin asignación).`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error asignando mesas');
    } finally {
      setBusy(false);
    }
  }

  /* ── Save (Create / Update) ─────────────────────────────────────────────── */
  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!formName.trim()) return;

    setBusy(true);
    setError(null);

    const finalZone = formZone === 'Otro' ? formCustomZone.trim() || 'Principal' : formZone;

    try {
      const waiterVal = formWaiterId || null;
      if (modalMode === 'create') {
        const { error: insErr } = await supabase.from('tables').insert({
          name: formName.trim(),
          zone: finalZone,
          display_order: Number(formOrder || 0),
          active: formActive,
          assigned_waiter_id: waiterVal,
        });
        if (insErr) throw insErr;
        notify(`Mesa "${formName.trim()}" creada con éxito.`);
      } else if (modalMode === 'edit' && editTarget) {
        const { error: updErr } = await supabase
          .from('tables')
          .update({
            name: formName.trim(),
            zone: finalZone,
            display_order: Number(formOrder || 0),
            active: formActive,
            assigned_waiter_id: waiterVal,
            updated_at: new Date().toISOString(),
          })
          .eq('id', editTarget.id);
        if (updErr) throw updErr;
        notify(`Mesa "${formName.trim()}" actualizada.`);
      }

      setModalMode(null);
      await fetchTables();
    } catch (err: unknown) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e = err as any;
      setError(e?.message || (err instanceof Error ? err.message : 'Error guardando mesa'));
    } finally {
      setBusy(false);
    }
  }

  /* ── Toggle Active ──────────────────────────────────────────────────────── */
  async function handleToggleActive(t: BarTable) {
    const next = !t.active;
    const { error: err } = await supabase
      .from('tables')
      .update({ active: next, updated_at: new Date().toISOString() })
      .eq('id', t.id);

    if (err) {
      setError(err.message);
    } else {
      setTables((prev) => prev.map((item) => (item.id === t.id ? { ...item, active: next } : item)));
      notify(`Mesa "${t.name}" ${next ? 'activada' : 'desactivada'}.`);
    }
  }

  /* ── Delete Table ───────────────────────────────────────────────────────── */
  async function handleDelete() {
    if (!deleteTarget) return;
    setBusy(true);
    setError(null);

    try {
      const { error: delErr } = await supabase.from('tables').delete().eq('id', deleteTarget.id);
      if (delErr) throw delErr;
      notify(`Mesa "${deleteTarget.name}" eliminada.`);
      setDeleteTarget(null);
      await fetchTables();
    } catch (err: unknown) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e = err as any;
      setError(e?.message || (err instanceof Error ? err.message : 'Error eliminando mesa'));
    } finally {
      setBusy(false);
    }
  }

  /* ── Filtered tables & Zones ────────────────────────────────────────────── */
  const allZones = Array.from(new Set(tables.map((t) => t.zone || 'Principal'))).sort();

  const filtered = tables.filter((t) => {
    const matchesSearch =
      t.name.toLowerCase().includes(search.toLowerCase()) ||
      t.zone.toLowerCase().includes(search.toLowerCase());
    const matchesZone = selectedZone === 'all' || t.zone === selectedZone;
    return matchesSearch && matchesZone;
  });

  const { paged: pagedMesas } = paginateSlice(filtered, mesasPage, mesasPageSize);
  const { paged: pagedBulkMesas } = paginateSlice(tables, bulkMesasPage, 9);

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-6">

        {/* ── Encabezado ── */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-slate-900 border border-slate-800 p-5 rounded-2xl">
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-100 flex items-center gap-2.5">
              <LayoutGrid className="w-6 h-6 text-amber-400" />
              Gestión de Mesas y Zonas
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              Crea y organiza las mesas fijas del bar. Las meseras solo podrán tomar pedidos en las mesas activas aquí registradas.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setBulkWaiterId(staffList.find((s) => s.role === 'toma_pedidos')?.id ?? '');
                setBulkSelectedTableIds([]);
                setBulkMesasPage(1);
                setBulkAssignOpen(true);
              }}
              className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-cyan-500/40 text-cyan-300 font-bold text-xs flex items-center gap-2 active:scale-95 transition-all"
            >
              <Users className="w-4 h-4" />
              Asignar Mesas (Opcional)
            </button>
            <button
              onClick={openCreate}
              className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-brand-500 hover:from-amber-400 hover:to-brand-400 text-slate-950 font-black text-xs flex items-center gap-2 shadow-lg shadow-amber-500/20 active:scale-95 transition-all"
            >
              <Plus className="w-4 h-4 stroke-[3]" />
              Nueva Mesa
            </button>
          </div>
        </div>

        {/* ── Notificaciones ── */}
        {notice && (
          <div className="bg-emerald-950/50 border border-emerald-500/40 text-emerald-300 px-4 py-3 rounded-xl text-xs font-semibold flex items-center gap-2 animate-in fade-in">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
            {notice}
          </div>
        )}
        {error && (
          <div className="bg-rose-950/50 border border-rose-500/40 text-rose-300 px-4 py-3 rounded-xl text-xs font-semibold flex items-center justify-between gap-2">
            <span>{error}</span>
            <button onClick={() => setError(null)} className="text-rose-400 hover:text-rose-200">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* ── Barra de Búsqueda y Filtros de Zona ── */}
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setMesasPage(1);
              }}
              placeholder="Buscar mesa o zona…"
              className="w-full bg-slate-900 border border-slate-700 rounded-xl pl-10 pr-4 py-2 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-amber-500"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 scrollbar-none">
            <button
              onClick={() => {
                setSelectedZone('all');
                setMesasPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                selectedZone === 'all'
                  ? 'bg-amber-500 text-slate-950 shadow-md'
                  : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              Todas ({tables.length})
            </button>
            {allZones.map((z) => (
              <button
                key={z}
                onClick={() => {
                  setSelectedZone(z);
                  setMesasPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                  selectedZone === z
                    ? 'bg-amber-500 text-slate-950 shadow-md'
                    : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {z} ({tables.filter((t) => t.zone === z).length})
              </button>
            ))}
          </div>
        </div>

        {/* ── Grid de Mesas ── */}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 text-slate-500 gap-2">
            <Loader2 className="w-8 h-8 animate-spin text-amber-500" />
            <span className="text-xs">Cargando mesas del bar…</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-12 text-center space-y-3">
            <UtensilsCrossed className="w-10 h-10 mx-auto text-slate-600" />
            <p className="text-sm font-bold text-slate-300">No se encontraron mesas</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              {tables.length === 0
                ? 'Aún no has registrado mesas. Haz clic en "Nueva Mesa" para empezar.'
                : 'No hay mesas que coincidan con la búsqueda.'}
            </p>
            {tables.length === 0 && (
              <button
                onClick={openCreate}
                className="mt-2 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs"
              >
                Crear Primera Mesa
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
              {pagedMesas.map((t) => (
              <div
                key={t.id}
                className={`p-4 rounded-2xl border transition-all flex flex-col justify-between gap-3 ${
                  t.active
                    ? 'bg-slate-900 border-slate-800 hover:border-slate-700'
                    : 'bg-slate-950/60 border-slate-800/40 opacity-60'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="text-[10px] uppercase tracking-wider font-mono font-bold px-2 py-0.5 rounded-md bg-slate-800 text-slate-400">
                      {t.zone}
                    </span>
                    <h3 className="font-black text-base text-slate-100 mt-2 truncate">
                      {t.name}
                    </h3>
                    <p className="text-[11px] text-slate-500 font-mono mt-0.5">
                      Orden visual: #{t.display_order}
                    </p>
                  </div>

                  <span
                    className={`w-3 h-3 rounded-full shrink-0 ${
                      t.active ? 'bg-emerald-500 shadow-sm shadow-emerald-500/50' : 'bg-slate-600'
                    }`}
                    title={t.active ? 'Activa para pedidos' : 'Inactiva'}
                  />
                </div>

                <div className="space-y-1.5 pt-2 border-t border-slate-800/70">
                  <label className="text-[10px] font-bold text-slate-400 flex items-center gap-1 uppercase tracking-wider">
                    <UserCheck className="w-3 h-3 text-cyan-400" />
                    Tomador asignado (opcional)
                  </label>
                  <select
                    value={t.assigned_waiter_id || ''}
                    onChange={(e) => handleAssignTableWaiter(t.id, e.target.value || null)}
                    className={`w-full rounded-lg px-2.5 py-1.5 text-xs font-semibold border outline-none transition-colors ${
                      t.assigned_waiter_id
                        ? 'bg-cyan-950/30 border-cyan-500/40 text-cyan-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400'
                    }`}
                  >
                    <option value="">Sin asignar (libre / verbal)</option>
                    {staffList.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.full_name} ({s.role === 'toma_pedidos' ? 'Tomador' : s.role})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-800/80 gap-2">
                  <button
                    type="button"
                    onClick={() => handleToggleActive(t)}
                    className={`p-2 rounded-lg text-xs font-bold transition-all flex items-center gap-1 ${
                      t.active
                        ? 'text-emerald-400 hover:bg-emerald-950/40'
                        : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800'
                    }`}
                    title={t.active ? 'Desactivar mesa' : 'Activar mesa'}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span className="text-[10px]">{t.active ? 'Activa' : 'Inactiva'}</span>
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => openEdit(t)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
                      title="Editar mesa"
                    >
                      <Edit2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setDeleteTarget(t)}
                      className="p-1.5 rounded-lg text-rose-400 hover:text-rose-300 hover:bg-rose-950/40 transition-colors"
                      title="Eliminar mesa"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
              ))}
            </div>
            <PaginationBar
              page={mesasPage}
              pageSize={mesasPageSize}
              totalItems={filtered.length}
              onPageChange={setMesasPage}
              onPageSizeChange={(s) => {
                setMesasPageSize(s);
                setMesasPage(1);
              }}
              pageSizeOptions={[8, 12, 24]}
              className="rounded-2xl border border-slate-800"
            />
          </div>
        )}
      </div>

      {/* ── Modal Crear / Editar Mesa ── */}
      {modalMode && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                <LayoutGrid className="w-4 h-4 text-amber-400" />
                {modalMode === 'create' ? 'Nueva Mesa o Ubicación' : 'Editar Mesa'}
              </h3>
              <button
                onClick={() => setModalMode(null)}
                className="text-slate-400 hover:text-slate-100 p-1"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-5 space-y-4">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Nombre de la Mesa / Ubicación *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  placeholder="Ej: Mesa 7, Barra 4, VIP 2, Terraza B"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 outline-none focus:border-amber-500 font-semibold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">
                    Zona o Ambiente
                  </label>
                  <select
                    value={formZone}
                    onChange={(e) => setFormZone(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                  >
                    {DEFAULT_ZONES.map((z) => (
                      <option key={z} value={z}>{z}</option>
                    ))}
                    <option value="Otro">+ Otra Zona Personalizada</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">
                    Orden de Posición
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={formOrder}
                    onChange={(e) => setFormOrder(Number(e.target.value))}
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              {formZone === 'Otro' && (
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">
                    Nombre de la Nueva Zona *
                  </label>
                  <input
                    type="text"
                    required
                    value={formCustomZone}
                    onChange={(e) => setFormCustomZone(e.target.value)}
                    placeholder="Ej: Zona Fumadores, Terraza Alta"
                    className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                  />
                </div>
              )}

              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Tomador de pedidos asignado (opcional)
                </label>
                <select
                  value={formWaiterId}
                  onChange={(e) => setFormWaiterId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                >
                  <option value="">Sin asignar (cualquier mesera / verbal)</option>
                  {staffList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.full_name} ({s.role === 'toma_pedidos' ? 'Tomador' : s.role})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="formActive"
                  checked={formActive}
                  onChange={(e) => setFormActive(e.target.checked)}
                  className="rounded bg-slate-950 border-slate-700 text-amber-500 focus:ring-0 w-4 h-4"
                />
                <label htmlFor="formActive" className="text-xs font-semibold text-slate-300 cursor-pointer">
                  Mesa activa (disponible para comandas de meseras)
                </label>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold hover:bg-slate-800"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy || !formName.trim()}
                  className="px-5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-brand-500 hover:from-amber-400 hover:to-brand-400 text-slate-950 font-black text-xs flex items-center gap-1.5 disabled:opacity-50"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {modalMode === 'create' ? 'Crear Mesa' : 'Guardar Cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal Asignación Rápida Múltiple de Mesas ── */}
      {bulkAssignOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center shrink-0">
              <div>
                <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                  <Users className="w-4 h-4 text-cyan-400" />
                  Asignar Mesas a Tomador de Pedidos (Opcional)
                </h3>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Elige un tomador y marca una o varias mesas para asignárselas. También puedes liberar mesas.
                </p>
              </div>
              <button onClick={() => setBulkAssignOpen(false)} className="text-slate-400 hover:text-slate-100 p-1">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleBulkAssignSave} className="p-5 space-y-4 overflow-y-auto flex-1">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1.5">
                  Tomador de pedidos
                </label>
                <select
                  value={bulkWaiterId}
                  onChange={(e) => setBulkWaiterId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-xs font-bold text-slate-100 outline-none focus:border-cyan-500"
                >
                  <option value="">-- Liberar mesas (sin asignación fija) --</option>
                  {staffList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.full_name} ({s.role === 'toma_pedidos' ? 'Tomador' : s.role})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-xs font-bold text-slate-300">
                    Selecciona una o varias mesas ({bulkSelectedTableIds.length} elegidas)
                  </label>
                  <div className="flex gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setBulkSelectedTableIds(tables.map((t) => t.id))}
                      className="text-cyan-400 hover:underline font-semibold"
                    >
                      Todas
                    </button>
                    <button
                      type="button"
                      onClick={() => setBulkSelectedTableIds([])}
                      className="text-slate-400 hover:underline font-semibold"
                    >
                      Ninguna
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {pagedBulkMesas.map((t) => {
                    const checked = bulkSelectedTableIds.includes(t.id);
                    const curOwner = t.assigned_waiter_id
                      ? staffList.find((s) => s.id === t.assigned_waiter_id)?.full_name
                      : null;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() =>
                          setBulkSelectedTableIds((prev) =>
                            checked ? prev.filter((id) => id !== t.id) : [...prev, t.id]
                          )
                        }
                        className={`p-2.5 rounded-xl border text-left transition-all ${
                          checked
                            ? 'bg-cyan-500/20 border-cyan-400 text-cyan-100'
                            : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <p className="text-xs font-bold truncate">{t.name}</p>
                        <p className="text-[10px] text-slate-400 truncate mt-0.5">
                          {curOwner ? `Actual: ${curOwner}` : 'Libre'}
                        </p>
                      </button>
                    );
                  })}
                </div>
                <PaginationBar
                  page={bulkMesasPage}
                  pageSize={9}
                  totalItems={tables.length}
                  onPageChange={setBulkMesasPage}
                  compact
                  className="mt-2 rounded-xl border border-slate-800"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setBulkAssignOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy || bulkSelectedTableIds.length === 0}
                  className="px-5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-black text-xs flex items-center gap-1.5 disabled:opacity-40"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Guardar Asignación
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal Confirmar Eliminar Mesa ── */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl p-5 space-y-4">
            <h3 className="font-bold text-slate-100 text-sm">¿Eliminar mesa?</h3>
            <p className="text-xs text-slate-400">
              ¿Estás seguro de que deseas eliminar permanentemente la mesa <strong className="text-amber-300 font-bold">{deleteTarget.name}</strong>?
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
              <button
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-1.5 rounded-lg border border-slate-700 text-slate-300 text-xs font-bold"
              >
                Cancelar
              </button>
              <button
                onClick={handleDelete}
                disabled={busy}
                className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs flex items-center gap-1"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Eliminar
              </button>
            </div>
          </div>
        </div>
      )}
    </SidebarLayout>
  );
}
