'use client';

import { useEffect, useState, useCallback } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import {
  CreditCard,
  Plus,
  X,
  AlertCircle,
  Loader2,
  Phone,
  Clock,
  TrendingDown,
  TrendingUp,
  History,
  Users,
  Copy,
  Search,
  Edit2,
  Trash2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { hasPermission, loadRolePermissionsMap } from '@/lib/permissions';
import { PaginationBar, paginateSlice } from '@/components/Pagination';

// ─── Types ───────────────────────────────────────────────────────────────────

interface Profile {
  id: string;
  full_name: string;
  role: string;
}

interface Fiado {
  id: string;
  customer_name: string;
  phone: string | null;
  notes: string | null;
  total_debt: number;
  active: boolean;
  created_at: string;
  updated_at: string;
  created_by: string | null;
}

interface FiadoTransaction {
  id: string;
  fiado_id: string;
  type: 'cargo' | 'abono';
  amount: number;
  description: string | null;
  created_at: string;
  created_by: string | null;
  profiles?: { full_name: string } | null;
}

type ModalType = 'nuevo' | 'editar' | 'cargo' | 'abono' | 'historial' | null;

// ─── Helpers ─────────────────────────────────────────────────────────────────

const fmt = (n: number) => `$${(n ?? 0).toLocaleString('es-CO')}`;
const fmtDate = (s: string) => new Date(s).toLocaleString('es-CO');

function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse bg-slate-800 rounded-xl ${className}`} />;
}

const TABLE_MISSING_CODE = '42P01';

const SQL_SETUP = `-- Ejecutar en Supabase SQL Editor:
CREATE TABLE IF NOT EXISTS public.fiados (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  customer_name TEXT NOT NULL,
  phone TEXT,
  notes TEXT,
  total_debt NUMERIC(12,2) DEFAULT 0,
  active BOOLEAN DEFAULT true,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.fiado_transactions (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  fiado_id UUID NOT NULL REFERENCES public.fiados(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('cargo', 'abono')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  description TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.update_fiado_debt()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE v_fiado_id UUID;
BEGIN
  v_fiado_id := COALESCE(NEW.fiado_id, OLD.fiado_id);
  UPDATE public.fiados SET
    total_debt = (
      SELECT COALESCE(SUM(CASE WHEN type = 'cargo' THEN amount ELSE -amount END), 0)
      FROM public.fiado_transactions WHERE fiado_id = v_fiado_id
    ),
    updated_at = now()
  WHERE id = v_fiado_id;
  RETURN COALESCE(NEW, OLD);
END; $$;

DROP TRIGGER IF EXISTS trg_fiado_debt ON public.fiado_transactions;
CREATE TRIGGER trg_fiado_debt
  AFTER INSERT OR UPDATE OR DELETE ON public.fiado_transactions
  FOR EACH ROW EXECUTE FUNCTION public.update_fiado_debt();

ALTER TABLE public.fiados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiado_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Manage fiados" ON public.fiados;
CREATE POLICY "Manage fiados" ON public.fiados FOR ALL TO authenticated
  USING (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true))
  WITH CHECK (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true));

DROP POLICY IF EXISTS "Manage fiado_transactions" ON public.fiado_transactions;
CREATE POLICY "Manage fiado_transactions" ON public.fiado_transactions FOR ALL TO authenticated
  USING (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true))
  WITH CHECK (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true));`;

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function FiadosPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Data
  const [fiados, setFiados] = useState<Fiado[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [tablesMissing, setTablesMissing] = useState(false);
  const [sqlCopied, setSqlCopied] = useState(false);

  // Edit customer form
  const [editForm, setEditForm] = useState({ customer_name: '', phone: '', notes: '' });

  // Modal state
  const [modal, setModal] = useState<ModalType>(null);
  const [selectedFiado, setSelectedFiado] = useState<Fiado | null>(null);
  const [transactions, setTransactions] = useState<FiadoTransaction[]>([]);
  const [loadingTx, setLoadingTx] = useState(false);

  // Forms
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Nuevo fiado form
  const [nuevoForm, setNuevoForm] = useState({
    customer_name: '',
    phone: '',
    notes: '',
    initial_amount: '',
    initial_desc: '',
  });

  // Cargo / Abono form
  const [txForm, setTxForm] = useState({ amount: '', description: '' });

  // Paginación
  const [fiadosPage, setFiadosPage] = useState(1);
  const [fiadosPageSize, setFiadosPageSize] = useState(8);
  const [txPage, setTxPage] = useState(1);

  // ─── Auth ─────────────────────────────────────────────────────────────────

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        router.replace('/login');
        return;
      }
      const { data } = await supabase
        .from('profiles')
        .select('id, full_name, role')
        .eq('id', user.id)
        .single();
      if (!data) return;
      const { map: permMap } = await loadRolePermissionsMap();
      if (!hasPermission(permMap, data.role, 'fiados')) {
        router.replace('/pedidos');
        return;
      }
      setProfile(data);
      setAuthLoading(false);
    })();
  }, [router]);

  // ─── Load fiados ──────────────────────────────────────────────────────────

  const loadFiados = useCallback(async () => {
    setLoading(true);
    setTablesMissing(false);
    try {
      const { data, error } = await supabase
        .from('fiados')
        .select('*')
        .eq('active', true)
        .order('total_debt', { ascending: false });
      if (error) {
        // Check if table doesn't exist
        if ((error as { code?: string }).code === TABLE_MISSING_CODE || error.message?.includes('does not exist')) {
          setTablesMissing(true);
        }
        return;
      }
      setFiados(data ?? []);
    } catch {
      setTablesMissing(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authLoading && profile) void loadFiados();
  }, [authLoading, profile, loadFiados]);

  // ─── Load transactions ────────────────────────────────────────────────────

  const loadTransactions = useCallback(async (fiadoId: string) => {
    setLoadingTx(true);
    try {
      const { data } = await supabase
        .from('fiado_transactions')
        .select('*, profiles(full_name)')
        .eq('fiado_id', fiadoId)
        .order('created_at', { ascending: false });
      setTransactions(data ?? []);
    } catch {
      setTransactions([]);
    } finally {
      setLoadingTx(false);
    }
  }, []);

  // ─── Open modal helpers ───────────────────────────────────────────────────

  function openModal(type: ModalType, fiado?: Fiado) {
    setModal(type);
    setSelectedFiado(fiado ?? null);
    setFormError(null);
    setTxForm({ amount: '', description: '' });
    if (type === 'editar' && fiado) {
      setEditForm({
        customer_name: fiado.customer_name,
        phone: fiado.phone ?? '',
        notes: fiado.notes ?? '',
      });
    }
    if (type === 'historial' && fiado) {
      setTxPage(1);
      void loadTransactions(fiado.id);
    }
  }

  function closeModal() {
    setModal(null);
    setSelectedFiado(null);
    setTransactions([]);
    setFormError(null);
  }

  // ─── Create fiado ─────────────────────────────────────────────────────────

  async function handleNuevoFiado(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setBusy(true);
    setFormError(null);

    try {
      // Create fiado record
      const { data: newFiado, error: fiadoErr } = await supabase
        .from('fiados')
        .insert({
          customer_name: nuevoForm.customer_name.trim(),
          phone: nuevoForm.phone.trim() || null,
          notes: nuevoForm.notes.trim() || null,
          created_by: profile.id,
        })
        .select()
        .single();
      if (fiadoErr) throw fiadoErr;

      // If initial amount provided, create a cargo transaction
      if (nuevoForm.initial_amount && Number(nuevoForm.initial_amount) > 0) {
        const { error: txErr } = await supabase.from('fiado_transactions').insert({
          fiado_id: newFiado.id,
          type: 'cargo',
          amount: Number(nuevoForm.initial_amount),
          description: nuevoForm.initial_desc.trim() || 'Deuda inicial',
          created_by: profile.id,
        });
        if (txErr) throw txErr;
      }

      setNuevoForm({ customer_name: '', phone: '', notes: '', initial_amount: '', initial_desc: '' });
      closeModal();
      await loadFiados();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Error creando fiado');
    } finally {
      setBusy(false);
    }
  }

  // ─── Create transaction (cargo / abono) ───────────────────────────────────

  async function handleTransaction(type: 'cargo' | 'abono') {
    if (!selectedFiado || !profile) return;
    setBusy(true);
    setFormError(null);

    try {
      const { error } = await supabase.from('fiado_transactions').insert({
        fiado_id: selectedFiado.id,
        type,
        amount: Number(txForm.amount),
        description: txForm.description.trim() || null,
        created_by: profile.id,
      });
      if (error) throw error;
      closeModal();
      await loadFiados();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Error registrando transacción');
    } finally {
      setBusy(false);
    }
  }

  async function handleEditFiado(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFiado) return;
    setBusy(true);
    setFormError(null);
    try {
      const { error } = await supabase
        .from('fiados')
        .update({
          customer_name: editForm.customer_name.trim(),
          phone: editForm.phone.trim() || null,
          notes: editForm.notes.trim() || null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', selectedFiado.id);
      if (error) throw error;
      closeModal();
      await loadFiados();
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Error actualizando cliente');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteFiado(fiado: Fiado) {
    const msg =
      fiado.total_debt > 0
        ? `¿Eliminar a "${fiado.customer_name}"? Aún tiene una deuda de ${fmt(fiado.total_debt)}.`
        : `¿Eliminar la cuenta fiada de "${fiado.customer_name}"?`;
    if (!confirm(msg)) return;
    const { error } = await supabase.from('fiados').delete().eq('id', fiado.id);
    if (error) {
      alert(error.message);
      return;
    }
    await loadFiados();
  }

  // ─── Summary stats ────────────────────────────────────────────────────────

  const totalDeuda = fiados.reduce((s, f) => s + (f.total_debt ?? 0), 0);
  const conDeuda = fiados.filter((f) => f.total_debt > 0).length;
  const filteredFiados = fiados.filter(
    (f) =>
      f.customer_name.toLowerCase().includes(search.toLowerCase()) ||
      (f.phone && f.phone.includes(search))
  );
  const { paged: pagedFiados } = paginateSlice(filteredFiados, fiadosPage, fiadosPageSize);
  const { paged: pagedTx } = paginateSlice(transactions, txPage, 10);

  // ─── Copy SQL ─────────────────────────────────────────────────────────────

  async function copySql() {
    await navigator.clipboard.writeText(SQL_SETUP);
    setSqlCopied(true);
    setTimeout(() => setSqlCopied(false), 2000);
  }

  // ─── Auth loading ─────────────────────────────────────────────────────────

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-rose-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  // ─── Tables missing notice ────────────────────────────────────────────────

  if (tablesMissing) {
    return (
      <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
        <div className="p-6 max-w-2xl mx-auto space-y-4">
          <h1 className="text-xl font-extrabold text-rose-400 flex items-center gap-2">
            <CreditCard className="w-6 h-6" />
            Fiados — Setup Pendiente
          </h1>
          <div className="bg-orange-950/20 border border-orange-700/50 rounded-2xl p-5 space-y-3">
            <p className="text-sm text-orange-300 font-semibold">
              Las tablas de fiados aún no existen en la base de datos. Ejecuta el siguiente SQL en
              el <strong>SQL Editor de Supabase</strong>:
            </p>
            <div className="relative">
              <pre className="bg-slate-950 text-emerald-300 text-xs rounded-xl p-4 overflow-x-auto font-mono leading-relaxed">
                {SQL_SETUP}
              </pre>
              <button
                onClick={copySql}
                className="absolute top-3 right-3 flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-100 text-[10px] font-bold transition-all"
              >
                <Copy className="w-3 h-3" />
                {sqlCopied ? '¡Copiado!' : 'Copiar'}
              </button>
            </div>
            <p className="text-xs text-slate-400">
              También puedes encontrar este SQL en{' '}
              <code className="text-amber-400">supabase/migrations/002_fiados.sql</code>
            </p>
          </div>
          <button
            onClick={() => void loadFiados()}
            className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-sm font-black"
          >
            Reintentar
          </button>
        </div>
      </SidebarLayout>
    );
  }

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-4 md:p-6 space-y-5 max-w-5xl w-full mx-auto">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h1 className="text-lg sm:text-xl font-extrabold text-rose-400 flex items-center gap-2">
            <CreditCard className="w-6 h-6 shrink-0" />
            Fiados — Cuentas Corrientes
          </h1>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setFiadosPage(1);
                }}
                placeholder="Buscar cliente o teléfono…"
                className="bg-slate-900 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-100 outline-none focus:border-rose-500 w-full sm:w-56"
              />
            </div>
            <button
              onClick={() => {
                setNuevoForm({ customer_name: '', phone: '', notes: '', initial_amount: '', initial_desc: '' });
                openModal('nuevo');
              }}
              className="w-full sm:w-auto justify-center flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs sm:text-sm font-black shadow-lg shadow-rose-700/20"
            >
              <Plus className="w-4 h-4" />
              Nuevo Fiado
            </button>
          </div>
        </div>

        {/* Summary bar */}
        <div className="grid grid-cols-2 gap-3">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <p className="text-xs text-slate-400 mb-1">Deuda total acumulada</p>
            <p className="text-2xl font-black text-rose-400 font-mono">{fmt(totalDeuda)}</p>
          </div>
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
            <p className="text-xs text-slate-400 mb-1">Clientes con deuda activa</p>
            <div className="flex items-end gap-2">
              <p className="text-2xl font-black text-amber-400">{conDeuda}</p>
              <p className="text-xs text-slate-500 mb-1">de {fiados.length} registrados</p>
            </div>
          </div>
        </div>

        {/* Customer list */}
        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="h-24" />
            ))}
          </div>
        ) : fiados.length === 0 ? (
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-10 text-center">
            <Users className="w-10 h-10 text-slate-600 mx-auto mb-3" />
            <p className="text-slate-400 font-semibold">No hay fiados registrados</p>
            <p className="text-xs text-slate-500 mt-1">
              Haz clic en &quot;Nuevo Fiado&quot; para crear el primero.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {pagedFiados.map((fiado) => (
                <div
                  key={fiado.id}
                  className="bg-slate-900 border border-slate-800 rounded-2xl p-4 hover:border-slate-700 transition-colors"
                >
                  {/* Customer info */}
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="min-w-0">
                      <p className="font-black text-slate-100 truncate">{fiado.customer_name}</p>
                      {fiado.phone && (
                        <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                          <Phone className="w-3 h-3" />
                          {fiado.phone}
                        </p>
                      )}
                    </div>
                    <div className="text-right shrink-0">
                      <p
                        className={`text-xl font-black font-mono ${fiado.total_debt > 0 ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                      >
                        {fmt(fiado.total_debt)}
                      </p>
                      <p className="text-[10px] text-slate-500 mt-0.5">
                        {fiado.total_debt > 0 ? 'debe' : 'al día'}
                      </p>
                    </div>
                  </div>

                  {fiado.notes && (
                    <p className="text-xs text-slate-500 italic mb-3 truncate">{fiado.notes}</p>
                  )}

                  <div className="flex items-center gap-1 text-[10px] text-slate-600 mb-3">
                    <Clock className="w-3 h-3" />
                    <span>Actualizado: {fmtDate(fiado.updated_at)}</span>
                  </div>

                  {/* Actions */}
                  <div className="flex gap-2">
                    <button
                      onClick={() => openModal('cargo', fiado)}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 text-rose-400 text-xs font-bold border border-rose-800/40 transition-colors"
                    >
                      <TrendingDown className="w-3.5 h-3.5" />
                      Cargo
                    </button>
                    <button
                      onClick={() => openModal('abono', fiado)}
                      className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 text-xs font-bold border border-emerald-800/40 transition-colors"
                    >
                      <TrendingUp className="w-3.5 h-3.5" />
                      Abonar
                    </button>
                    <button
                      onClick={() => openModal('historial', fiado)}
                      className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 text-xs font-bold transition-colors"
                      title="Ver historial"
                    >
                      <History className="w-3.5 h-3.5" />
                    </button>
                    {profile && ['super_admin', 'admin'].includes(profile.role) && (
                      <>
                        <button
                          onClick={() => openModal('editar', fiado)}
                          className="flex items-center justify-center px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold transition-colors"
                          title="Editar cliente"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteFiado(fiado)}
                          className="flex items-center justify-center px-2.5 py-2 rounded-xl bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-800/40 text-xs font-bold transition-colors"
                          title="Eliminar cliente"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <PaginationBar
              page={fiadosPage}
              pageSize={fiadosPageSize}
              totalItems={filteredFiados.length}
              onPageChange={setFiadosPage}
              onPageSizeChange={(s) => {
                setFiadosPageSize(s);
                setFiadosPage(1);
              }}
              pageSizeOptions={[8, 16, 32]}
              className="rounded-2xl border border-slate-800"
            />
          </div>
        )}
      </div>

      {/* ── Modal: Editar Fiado ───────────────────────────────────────────── */}
      {modal === 'editar' && selectedFiado && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm">Editar Cliente Fiado</h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleEditFiado} className="p-5 space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Nombre *</label>
                <input
                  required
                  type="text"
                  value={editForm.customer_name}
                  onChange={(e) => setEditForm((f) => ({ ...f, customer_name: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Teléfono</label>
                <input
                  type="tel"
                  value={editForm.phone}
                  onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Notas</label>
                <textarea
                  rows={2}
                  value={editForm.notes}
                  onChange={(e) => setEditForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              {formError && <p className="text-xs text-rose-400">{formError}</p>}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button type="button" onClick={closeModal} className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold">
                  Cancelar
                </button>
                <button type="submit" disabled={busy} className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black">
                  Guardar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Nuevo Fiado ────────────────────────────────────────────── */}
      {modal === 'nuevo' && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-rose-400" />
                Nuevo Fiado
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleNuevoFiado} className="p-5 space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Nombre del cliente <span className="text-rose-400">*</span>
                </label>
                <input
                  required
                  type="text"
                  value={nuevoForm.customer_name}
                  onChange={(e) => setNuevoForm((f) => ({ ...f, customer_name: e.target.value }))}
                  placeholder="Ej: Juan Pérez"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-rose-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Teléfono</label>
                <input
                  type="tel"
                  value={nuevoForm.phone}
                  onChange={(e) => setNuevoForm((f) => ({ ...f, phone: e.target.value }))}
                  placeholder="300 123 4567"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-rose-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Deuda inicial (COP)
                </label>
                <input
                  type="number"
                  min="0"
                  value={nuevoForm.initial_amount}
                  onChange={(e) => setNuevoForm((f) => ({ ...f, initial_amount: e.target.value }))}
                  placeholder="Opcional — ej: 50000"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-slate-100 outline-none focus:border-rose-500"
                />
              </div>
              {nuevoForm.initial_amount && Number(nuevoForm.initial_amount) > 0 && (
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">
                    Concepto deuda inicial
                  </label>
                  <input
                    type="text"
                    value={nuevoForm.initial_desc}
                    onChange={(e) => setNuevoForm((f) => ({ ...f, initial_desc: e.target.value }))}
                    placeholder="Ej: Consumo noche del viernes"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-rose-500"
                  />
                </div>
              )}
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Notas</label>
                <textarea
                  rows={2}
                  value={nuevoForm.notes}
                  onChange={(e) => setNuevoForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Observaciones adicionales..."
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-rose-500"
                />
              </div>
              {formError && (
                <p className="text-xs text-rose-400 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  {formError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={closeModal}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black disabled:opacity-50 flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Crear Fiado
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Cargo ──────────────────────────────────────────────────── */}
      {modal === 'cargo' && selectedFiado && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-rose-950/30 border-b border-rose-800/40 flex justify-between items-center">
              <h3 className="font-bold text-rose-300 text-sm flex items-center gap-2">
                <TrendingDown className="w-4 h-4" />
                Registrar Cargo — {selectedFiado.customer_name}
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="bg-slate-950/50 rounded-xl px-4 py-2.5 flex items-center justify-between">
                <span className="text-xs text-slate-400">Deuda actual</span>
                <span className="font-black font-mono text-rose-400">
                  {fmt(selectedFiado.total_debt)}
                </span>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Monto del cargo (COP) <span className="text-rose-400">*</span>
                </label>
                <input
                  required
                  type="number"
                  min="1"
                  value={txForm.amount}
                  onChange={(e) => setTxForm((f) => ({ ...f, amount: e.target.value }))}
                  placeholder="Ej: 35000"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-slate-100 outline-none focus:border-rose-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Descripción <span className="text-rose-400">*</span>
                </label>
                <input
                  required
                  type="text"
                  value={txForm.description}
                  onChange={(e) => setTxForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Ej: 2 cervezas + papas"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-rose-500"
                />
              </div>
              {formError && (
                <p className="text-xs text-rose-400 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  {formError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  onClick={closeModal}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  onClick={() => {
                    if (!txForm.amount || !txForm.description) {
                      setFormError('Completa monto y descripción');
                      return;
                    }
                    void handleTransaction('cargo');
                  }}
                  disabled={busy}
                  className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black disabled:opacity-50 flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Registrar Cargo
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Abono ──────────────────────────────────────────────────── */}
      {modal === 'abono' && selectedFiado && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-emerald-950/30 border-b border-emerald-800/40 flex justify-between items-center">
              <h3 className="font-bold text-emerald-300 text-sm flex items-center gap-2">
                <TrendingUp className="w-4 h-4" />
                Registrar Abono — {selectedFiado.customer_name}
              </h3>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="bg-slate-950/50 rounded-xl px-4 py-2.5 flex items-center justify-between">
                <span className="text-xs text-slate-400">Deuda actual</span>
                <span className="font-black font-mono text-rose-400">
                  {fmt(selectedFiado.total_debt)}
                </span>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  Monto del abono (COP) <span className="text-rose-400">*</span>
                </label>
                <input
                  required
                  type="number"
                  min="1"
                  value={txForm.amount}
                  onChange={(e) => setTxForm((f) => ({ ...f, amount: e.target.value }))}
                  placeholder="Ej: 20000"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-slate-100 outline-none focus:border-emerald-500"
                />
                {txForm.amount && (
                  <p className="text-xs mt-1 text-slate-500">
                    Saldo restante:{' '}
                    <span
                      className={
                        selectedFiado.total_debt - Number(txForm.amount) <= 0
                          ? 'text-emerald-400 font-bold'
                          : 'text-slate-300'
                      }
                    >
                      {fmt(Math.max(0, selectedFiado.total_debt - Number(txForm.amount)))}
                    </span>
                  </p>
                )}
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Descripción</label>
                <input
                  type="text"
                  value={txForm.description}
                  onChange={(e) => setTxForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Ej: Pago en efectivo"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-emerald-500"
                />
              </div>
              {formError && (
                <p className="text-xs text-rose-400 flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  {formError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  onClick={closeModal}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  onClick={() => {
                    if (!txForm.amount) {
                      setFormError('Ingresa el monto');
                      return;
                    }
                    void handleTransaction('abono');
                  }}
                  disabled={busy}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black disabled:opacity-50 flex items-center gap-1.5"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Registrar Abono
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Historial ──────────────────────────────────────────────── */}
      {modal === 'historial' && selectedFiado && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden max-h-[85vh] flex flex-col">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center shrink-0">
              <div>
                <h3 className="font-bold text-slate-100 text-sm flex items-center gap-2">
                  <History className="w-4 h-4 text-amber-400" />
                  Historial — {selectedFiado.customer_name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Deuda actual:{' '}
                  <span
                    className={`font-bold ${selectedFiado.total_debt > 0 ? 'text-rose-400' : 'text-emerald-400'
                      }`}
                  >
                    {fmt(selectedFiado.total_debt)}
                  </span>
                </p>
              </div>
              <button onClick={closeModal} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="overflow-y-auto flex-1 p-4">
              {loadingTx ? (
                <div className="space-y-2">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <div key={i} className="animate-pulse bg-slate-800 h-14 rounded-xl" />
                  ))}
                </div>
              ) : transactions.length === 0 ? (
                <p className="text-sm text-slate-500 text-center py-8">
                  Sin movimientos registrados.
                </p>
              ) : (
                <div className="space-y-2">
                  {pagedTx.map((tx) => (
                    <div
                      key={tx.id}
                      className={`flex items-start gap-3 rounded-xl px-4 py-3 ${tx.type === 'cargo'
                        ? 'bg-rose-950/15 border border-rose-900/30'
                        : 'bg-emerald-950/15 border border-emerald-900/30'
                        }`}
                    >
                      <span
                        className={`text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 mt-0.5 ${tx.type === 'cargo'
                          ? 'bg-rose-500/20 text-rose-400'
                          : 'bg-emerald-500/20 text-emerald-400'
                          }`}
                      >
                        {tx.type === 'cargo' ? 'CARGO' : 'ABONO'}
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-slate-300 truncate">
                          {tx.description ?? '—'}
                        </p>
                        <p className="text-[10px] text-slate-500 mt-0.5">
                          {fmtDate(tx.created_at)}
                          {tx.profiles?.full_name ? ` · ${tx.profiles.full_name}` : ''}
                        </p>
                      </div>
                      <span
                        className={`font-black font-mono text-sm shrink-0 ${tx.type === 'cargo' ? 'text-rose-400' : 'text-emerald-400'
                          }`}
                      >
                        {tx.type === 'cargo' ? '+' : '-'}
                        {fmt(tx.amount)}
                      </span>
                    </div>
                  ))}
                  <PaginationBar
                    page={txPage}
                    pageSize={10}
                    totalItems={transactions.length}
                    onPageChange={setTxPage}
                    compact
                    className="mt-2 rounded-xl border border-slate-800"
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </SidebarLayout>
  );
}
