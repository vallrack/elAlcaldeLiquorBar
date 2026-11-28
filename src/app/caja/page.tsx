'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { AppNav } from '@/components/AppNav';
import { Coins, Plus, X, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';

interface CashSession {
  id: string; opened_at: string; closed_at?: string;
  initial_cash: number; expected_cash?: number;
  actual_cash?: number; difference?: number; status: string;
  profiles?: { full_name: string };
}
interface Expense {
  id: string; category: string; description: string;
  amount: number; from_cash_drawer: boolean; created_at: string;
  profiles?: { full_name: string };
}

const EXPENSE_CATEGORIES = [
  'Hielo', 'Domicilio', 'Proveedor menor', 'Aseo / Insumos',
  'Publicidad', 'Gastos Bancarios', 'Otros',
];

export default function CajaPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ id: string; full_name: string; role: string } | null>(null);
  const [session, setSession] = useState<CashSession | null>(null);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [loading, setLoading] = useState(true);

  // Apertura
  const [initialCash, setInitialCash] = useState('');
  // Cierre
  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [closedResult, setClosedResult] = useState<CashSession | null>(null);
  // Gasto
  const [expModal, setExpModal] = useState(false);
  const [expForm, setExpForm] = useState({ category: 'Hielo', description: '', amount: '', from_cash_drawer: true });

  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.replace('/login'); return; }
      const { data } = await supabase.from('profiles').select('id, full_name, role').eq('id', user.id).single();
      if (!data) return;
      if (!['super_admin', 'admin', 'cajero'].includes(data.role)) { router.replace('/pedidos'); return; }
      setProfile(data);
      await fetchSession();
      setLoading(false);
    })();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchSession() {
    const { data } = await supabase
      .from('cash_sessions')
      .select('*, profiles(full_name)')
      .eq('status', 'abierta')
      .order('opened_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    setSession(data ?? null);

    if (data) {
      const { data: exps } = await supabase
        .from('expenses')
        .select('*, profiles(full_name)')
        .eq('session_id', data.id)
        .order('created_at', { ascending: false });
      setExpenses(exps ?? []);
    }
  }

  async function handleOpen(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.from('cash_sessions').insert({
      cashier_id: profile!.id,
      initial_cash: Number(initialCash),
      expected_cash: Number(initialCash),
      status: 'abierta',
    });
    if (!error) { setInitialCash(''); await fetchSession(); }
    else alert(error.message);
    setBusy(false);
  }

  async function handleClose(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setBusy(true);
    const actual = Number(actualCash);
    const difference = actual - (session.expected_cash ?? 0);
    const { data, error } = await supabase.rpc('close_cash_session', {
      p_session_id: session.id,
      p_actual_cash: actual,
      p_notes: closeNotes,
    });
    if (error) { alert(error.message); setBusy(false); return; }
    setClosedResult({ ...session, actual_cash: actual, difference, closed_at: new Date().toISOString(), status: 'cerrada' });
    setSession(null);
    setExpenses([]);
    setActualCash('');
    setCloseNotes('');
    setBusy(false);
  }

  async function handleAddExpense(e: React.FormEvent) {
    e.preventDefault();
    if (!session) return;
    setBusy(true);
    const amount = Number(expForm.amount);
    const { error } = await supabase.from('expenses').insert({
      session_id: session.id,
      cashier_id: profile!.id,
      category: expForm.category,
      description: expForm.description,
      amount,
      from_cash_drawer: expForm.from_cash_drawer,
    });
    if (!error) {
      if (expForm.from_cash_drawer) {
        await supabase.from('cash_sessions').update({
          expected_cash: (session.expected_cash ?? 0) - amount,
        }).eq('id', session.id);
      }
      setExpModal(false);
      setExpForm({ category: 'Hielo', description: '', amount: '', from_cash_drawer: true });
      await fetchSession();
    } else alert(error.message);
    setBusy(false);
  }

  if (loading) return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center">
      <div className="w-10 h-10 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <AppNav role={profile?.role} fullName={profile?.full_name} />
      <div className="p-4 max-w-3xl w-full mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <Coins className="w-7 h-7 text-brand-400" />
        <h1 className="text-xl font-extrabold tracking-tight text-amber-400">Control de Caja</h1>
        <span className="text-xs text-slate-400">— {profile?.full_name}</span>
      </div>

      {/* ── RESULTADO DE CIERRE ── */}
      {closedResult && (
        <div className={`rounded-2xl border p-5 space-y-2 ${closedResult.difference! >= 0 ? 'bg-emerald-950/30 border-emerald-700/40' : 'bg-rose-950/30 border-rose-700/40'}`}>
          <h2 className="font-bold text-base flex items-center gap-2 text-slate-100">
            <CheckCircle2 className="w-5 h-5 text-emerald-400" /> Arqueo de Caja Cerrado
          </h2>
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div><span className="text-slate-400">Efectivo esperado:</span><div className="font-bold font-mono text-slate-100">${(closedResult.expected_cash ?? 0).toLocaleString('es-CO')}</div></div>
            <div><span className="text-slate-400">Efectivo contado:</span><div className="font-bold font-mono text-slate-100">${(closedResult.actual_cash ?? 0).toLocaleString('es-CO')}</div></div>
            <div className="col-span-2">
              <span className="text-slate-400">Diferencia:</span>
              <div className={`font-black font-mono text-xl ${closedResult.difference! >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {closedResult.difference! >= 0 ? '+' : ''}{closedResult.difference!.toLocaleString('es-CO')} COP
              </div>
            </div>
          </div>
          <button onClick={() => setClosedResult(null)} className="text-xs text-slate-400 hover:text-slate-200 mt-2">Cerrar resumen</button>
        </div>
      )}

      {/* ── SIN TURNO: APERTURA ── */}
      {!session && !closedResult && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
          <h2 className="font-bold text-base text-slate-100">Apertura de Turno / Caja</h2>
          <p className="text-sm text-slate-400">No hay un turno abierto actualmente. Ingresa el monto base en efectivo para iniciar.</p>
          <form onSubmit={handleOpen} className="flex gap-3 items-end">
            <div className="flex-1">
              <label className="text-xs font-bold text-slate-300 block mb-1">Base Inicial en Efectivo (COP)</label>
              <input
                required type="number" min="0"
                value={initialCash}
                onChange={e => setInitialCash(e.target.value)}
                placeholder="Ej: 150000"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm font-mono text-slate-100 outline-none focus:border-brand-500"
              />
            </div>
            <button
              type="submit" disabled={busy}
              className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 text-slate-950 font-black text-sm flex items-center gap-2 disabled:opacity-50 shadow-lg shadow-brand-500/20"
            >
              {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Coins className="w-4 h-4" />}
              Abrir Turno
            </button>
          </form>
        </div>
      )}

      {/* ── CON TURNO ACTIVO ── */}
      {session && (
        <>
          {/* Info del turno */}
          <div className="bg-slate-900 border border-emerald-700/30 rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-sm flex items-center gap-2 text-emerald-300">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                Turno Activo desde {new Date(session.opened_at).toLocaleString('es-CO')}
              </h2>
              <span className="text-xs text-slate-400">{session.profiles?.full_name}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div><span className="text-slate-400 text-xs">Base apertura:</span><div className="font-bold font-mono text-slate-100">${session.initial_cash.toLocaleString('es-CO')}</div></div>
              <div><span className="text-slate-400 text-xs">Efectivo esperado:</span><div className="font-bold font-mono text-amber-400">${(session.expected_cash ?? 0).toLocaleString('es-CO')}</div></div>
            </div>
          </div>

          {/* Gastos / Egresos */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-100">Gastos y Salidas de Caja</h3>
              <button
                onClick={() => setExpModal(true)}
                className="px-3 py-1.5 rounded-lg bg-brand-500/10 hover:bg-brand-500/20 border border-brand-500/30 text-brand-300 text-xs font-bold flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" /> Registrar Gasto
              </button>
            </div>
            <div className="max-h-48 overflow-y-auto">
              {expenses.length === 0 ? (
                <p className="text-xs text-slate-500 text-center py-6">Sin gastos registrados en este turno.</p>
              ) : (
                <table className="w-full text-xs">
                  <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider">
                    <tr>
                      <th className="py-2 px-4 text-left">Hora</th>
                      <th className="py-2 px-4 text-left">Categoría</th>
                      <th className="py-2 px-4 text-left">Descripción</th>
                      <th className="py-2 px-4 text-right">Monto</th>
                      <th className="py-2 px-4 text-center">Desde Caja</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {expenses.map(exp => (
                      <tr key={exp.id} className="hover:bg-slate-800/50">
                        <td className="py-2 px-4 font-mono text-slate-500">{new Date(exp.created_at).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}</td>
                        <td className="py-2 px-4 text-slate-300">{exp.category}</td>
                        <td className="py-2 px-4 text-slate-400 max-w-xs truncate">{exp.description}</td>
                        <td className="py-2 px-4 text-right font-mono font-bold text-rose-400">${exp.amount.toLocaleString('es-CO')}</td>
                        <td className="py-2 px-4 text-center">{exp.from_cash_drawer ? '✓' : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          {/* Cierre / Arqueo */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
            <h3 className="font-bold text-sm text-slate-100">Cierre de Turno — Arqueo de Caja</h3>
            <form onSubmit={handleClose} className="space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Efectivo Contado Físicamente (COP)</label>
                <input
                  required type="number" min="0"
                  value={actualCash}
                  onChange={e => setActualCash(e.target.value)}
                  placeholder="Ingresa el dinero contado en caja"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm font-mono text-slate-100 outline-none focus:border-brand-500"
                />
                {actualCash && (
                  <p className={`text-xs mt-1 font-bold ${Number(actualCash) >= (session.expected_cash ?? 0) ? 'text-emerald-400' : 'text-rose-400'}`}>
                    Diferencia: {(Number(actualCash) - (session.expected_cash ?? 0)).toLocaleString('es-CO')} COP
                  </p>
                )}
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Notas del Arqueo</label>
                <textarea
                  rows={2}
                  value={closeNotes}
                  onChange={e => setCloseNotes(e.target.value)}
                  placeholder="Observaciones del turno (opcional)"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-xs text-slate-100 outline-none focus:border-brand-500"
                />
              </div>
              <button
                type="submit" disabled={busy}
                className="w-full py-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-black text-sm flex items-center justify-center gap-2 disabled:opacity-50 shadow-lg shadow-rose-700/20"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <AlertCircle className="w-4 h-4" />}
                Cerrar Turno y Arquear Caja
              </button>
            </form>
          </div>
        </>
      )}

      {/* Modal Gasto */}
      {expModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-sm rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100 text-sm">Registrar Gasto / Egreso</h3>
              <button onClick={() => setExpModal(false)} className="text-slate-400 hover:text-slate-100"><X className="w-5 h-5" /></button>
            </div>
            <form onSubmit={handleAddExpense} className="p-5 space-y-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Categoría</label>
                <select value={expForm.category} onChange={e => setExpForm(f => ({ ...f, category: e.target.value }))} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none">
                  {EXPENSE_CATEGORIES.map(c => <option key={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Descripción</label>
                <input required type="text" value={expForm.description} onChange={e => setExpForm(f => ({ ...f, description: e.target.value }))} placeholder="Ej: Hielo para barra" className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500" />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Monto (COP)</label>
                <input required type="number" min="1" value={expForm.amount} onChange={e => setExpForm(f => ({ ...f, amount: e.target.value }))} placeholder="15000" className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono font-bold text-slate-100 outline-none focus:border-brand-500" />
              </div>
              <div className="flex items-center gap-2">
                <input type="checkbox" id="from_drawer" checked={expForm.from_cash_drawer} onChange={e => setExpForm(f => ({ ...f, from_cash_drawer: e.target.checked }))} className="w-4 h-4 rounded border-slate-700" />
                <label htmlFor="from_drawer" className="text-xs text-slate-300 font-semibold">Salió del efectivo de la caja</label>
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button type="button" onClick={() => setExpModal(false)} className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold">Cancelar</button>
                <button type="submit" disabled={busy} className="px-5 py-2 rounded-xl bg-brand-500 hover:bg-brand-400 text-slate-950 text-xs font-black disabled:opacity-50">Registrar</button>
              </div>
            </form>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
