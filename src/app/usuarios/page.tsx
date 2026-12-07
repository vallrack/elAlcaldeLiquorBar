'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import {
  Users,
  Plus,
  Edit2,
  Trash2,
  X,
  Loader2,
  Eye,
  EyeOff,
  ShieldCheck,
  UserCheck,
  UserX,
  Search,
  Lock,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { hasPermission, loadRolePermissionsMap } from '@/lib/permissions';
import { PaginationBar, paginateSlice } from '@/components/Pagination';

interface Profile {
  id: string;
  full_name: string;
  username: string | null;
  pin_code: string | null;
  pin_hidden?: boolean;
  pin_email: string | null;
  role: string;
  active: boolean;
  created_at?: string;
}

type UserRole = 'super_admin' | 'admin' | 'cajero' | 'toma_pedidos';

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Administrador',
  cajero: 'Cajero',
  toma_pedidos: 'Toma Pedidos',
};

const ROLE_COLORS: Record<UserRole, string> = {
  super_admin: 'bg-purple-950/50 text-purple-300 border-purple-500/30',
  admin: 'bg-brand-950/50 text-brand-300 border-brand-500/30',
  cajero: 'bg-amber-950/50 text-amber-300 border-amber-500/30',
  toma_pedidos: 'bg-sky-950/50 text-sky-300 border-sky-500/30',
};

type ModalMode = 'create' | 'edit' | null;

interface FormState {
  email: string;
  password: string;
  full_name: string;
  username: string;
  pin_code: string;
  role: UserRole;
  active: boolean;
}

const EMPTY_FORM: FormState = {
  email: '',
  password: '',
  full_name: '',
  username: '',
  pin_code: '',
  role: 'cajero',
  active: true,
};

export default function UsuariosPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ id: string; role: string; full_name: string } | null>(null);
  const [users, setUsers] = useState<Profile[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Modal
  const [modalMode, setModalMode] = useState<ModalMode>(null);
  const [editTarget, setEditTarget] = useState<Profile | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [showPassword, setShowPassword] = useState(false);

  // Confirm delete
  const [deleteTarget, setDeleteTarget] = useState<Profile | null>(null);

  // Paginación
  const [usersPage, setUsersPage] = useState(1);
  const [usersPageSize, setUsersPageSize] = useState(10);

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
      if (!data || !hasPermission(permMap, data.role, 'usuarios')) {
        router.replace('/pos'); return;
      }
      setProfile(data);
      await fetchUsers(data.role);
      setLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function fetchUsers(requesterRole?: string) {
    const activeRole = requesterRole ?? profile?.role;
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        const res = await fetch('/api/users', {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (res.ok) {
          const payload = await res.json();
          if (Array.isArray(payload.users)) {
            setUsers(payload.users);
            return;
          }
        }
      }
    } catch {
      // Fallback directo seguro si el endpoint no responde
    }

    // Fallback: nunca solicitar pin_code si no es admin/super_admin,
    // y si es admin ocultar el pin de super_admin en cliente.
    const canQueryPins = activeRole === 'super_admin' || activeRole === 'admin';
    const { data } = await supabase
      .from('profiles')
      .select(
        canQueryPins
          ? 'id, full_name, username, pin_code, pin_email, role, active, created_at'
          : 'id, full_name, username, pin_email, role, active, created_at'
      )
      .order('created_at', { ascending: true });

    if (data) {
      setUsers(
        (data as unknown as Profile[]).map((u) => {
          const canSee =
            activeRole === 'super_admin' ||
            (activeRole === 'admin' && u.role !== 'super_admin');
          return {
            ...u,
            pin_code: canSee ? (u.pin_code ?? null) : null,
            pin_hidden: !canSee,
          };
        })
      );
    }
  }

  function openCreate() {
    setForm(EMPTY_FORM);
    setEditTarget(null);
    setModalMode('create');
    setError('');
    setShowPassword(false);
  }

  function openEdit(u: Profile) {
    setForm({
      email: u.pin_email ?? '',
      password: '',
      full_name: u.full_name,
      username: u.username ?? '',
      pin_code: u.pin_code ?? '',
      role: u.role as UserRole,
      active: u.active,
    });
    setEditTarget(u);
    setModalMode('edit');
    setError('');
    setShowPassword(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token ?? ''}`,
      };

      if (modalMode === 'create') {
        if (profile?.role === 'admin' && form.role === 'super_admin') {
          setError('Solo el Super Admin puede crear otro Super Admin.');
          setBusy(false);
          return;
        }

        const res = await fetch('/api/users', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            email: form.email,
            password: form.password,
            full_name: form.full_name,
            username: form.username || form.email.split('@')[0],
            pin_code: form.pin_code,
            role: form.role,
          }),
        });
        const data = await res.json();
        if (!res.ok) { setError(data.error || 'Error al crear usuario'); setBusy(false); return; }
        setNotice(`Usuario "${form.full_name}" creado correctamente.`);
      } else if (modalMode === 'edit' && editTarget) {
        const res = await fetch('/api/users', {
          method: 'PATCH',
          headers,
          body: JSON.stringify({
            id: editTarget.id,
            email: form.email,
            password: form.password || undefined,
            full_name: form.full_name,
            username: form.username,
            pin_code: form.pin_code,
            role: form.role,
            active: form.active,
          }),
        });
        const data = await res.json();
        if (!res.ok) { setError(data.error || 'Error al actualizar usuario'); setBusy(false); return; }
        setNotice(`Usuario "${form.full_name}" actualizado.`);
      }

      await fetchUsers();
      setModalMode(null);
      setEditTarget(null);
      setTimeout(() => setNotice(''), 4000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error interno');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleActive(u: Profile) {
    if (u.id === profile?.id) return;
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch('/api/users', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session?.access_token ?? ''}`,
      },
      body: JSON.stringify({
        id: u.id,
        full_name: u.full_name,
        username: u.username,
        ...(u.pin_hidden ? {} : { pin_code: u.pin_code }),
        role: u.role,
        active: !u.active,
      }),
    });
    if (!res.ok) {
      const d = await res.json();
      alert(d.error || 'No se pudo cambiar el estado');
      return;
    }
    await fetchUsers();
  }

  async function handleDelete(mode: 'soft' | 'hard') {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`/api/users?id=${encodeURIComponent(deleteTarget.id)}&mode=${mode}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${session?.access_token ?? ''}`,
        },
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'No se pudo eliminar el usuario');
      } else {
        setNotice(data.message || (mode === 'hard' ? 'Usuario eliminado.' : 'Usuario desactivado.'));
        setTimeout(() => setNotice(''), 4500);
      }
      setDeleteTarget(null);
      await fetchUsers();
    } finally {
      setBusy(false);
    }
  }

  // Qué roles puede asignar este usuario
  const isAdminOrSuper = profile?.role === 'super_admin' || profile?.role === 'admin';
  const canViewPin = (u: Profile) => {
    if (u.pin_hidden) return false;
    if (profile?.role === 'super_admin') return true;
    if (profile?.role === 'admin') return u.role !== 'super_admin';
    return false;
  };
  const canManageUser = (u: Profile) =>
    profile?.role === 'super_admin' || (profile?.role === 'admin' && u.role !== 'super_admin');

  const allowedRoles: UserRole[] =
    profile?.role === 'super_admin'
      ? ['super_admin', 'admin', 'cajero', 'toma_pedidos']
      : ['admin', 'cajero', 'toma_pedidos'];

  const filteredUsers = users.filter((u) => {
    const q = search.toLowerCase();
    return (
      u.full_name.toLowerCase().includes(q) ||
      (u.pin_email && u.pin_email.toLowerCase().includes(q)) ||
      (u.username && u.username.toLowerCase().includes(q)) ||
      (ROLE_LABELS[u.role as UserRole] ?? u.role).toLowerCase().includes(q)
    );
  });
  const { paged: pagedUsers } = paginateSlice(filteredUsers, usersPage, usersPageSize);

  if (loading) return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center">
      <div className="w-10 h-10 border-4 border-brand-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-3 sm:p-4 md:p-6 space-y-5 max-w-6xl w-full mx-auto">
        {/* Cabecera */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Users className="w-7 h-7 text-purple-400 shrink-0" />
            <div>
              <h1 className="text-lg sm:text-xl font-extrabold text-amber-400">Gestión de Usuarios</h1>
              <p className="text-xs text-slate-500">{users.length} usuario(s) registrado(s)</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setUsersPage(1);
                }}
                placeholder="Buscar usuario, rol, correo…"
                className="bg-slate-900 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-100 outline-none focus:border-brand-500 w-full sm:w-52"
              />
            </div>
            {isAdminOrSuper && (
              <button
                onClick={openCreate}
                className="w-full sm:w-auto justify-center px-4 py-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 text-slate-950 text-xs font-black flex items-center gap-1.5 shadow-lg shadow-brand-500/20 hover:from-brand-400 hover:to-amber-400 transition-all"
              >
                <Plus className="w-4 h-4 stroke-[3]" />
                Nuevo Usuario
              </button>
            )}
          </div>
        </div>

        {notice && (
          <div className="bg-emerald-950/40 border border-emerald-700/50 text-emerald-300 text-xs font-semibold px-4 py-2.5 rounded-xl">
            {notice}
          </div>
        )}

        {/* Tarjetas en móvil */}
        <div className="md:hidden space-y-2.5">
          {pagedUsers.map((u) => {
            const canManageTarget = canManageUser(u);
            return (
              <div
                key={u.id}
                className={`bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3 ${!u.active ? 'opacity-55' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-bold text-sm text-slate-100 truncate">{u.full_name}</p>
                    <p className="text-[11px] font-mono text-slate-400 truncate">{u.pin_email ?? '—'}</p>
                    <p className="text-[10px] text-slate-500 mt-0.5">
                      Usuario: <span className="font-mono text-slate-300">{u.username ?? '—'}</span> · PIN:{' '}
                      {canViewPin(u) ? (
                        <span className="font-mono text-amber-300">{u.pin_code ?? '—'}</span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 font-mono text-slate-500">
                          <Lock className="w-2.5 h-2.5" />
                          {u.role === 'super_admin' ? 'Protegido' : 'Oculto'}
                        </span>
                      )}
                    </p>
                  </div>
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${ROLE_COLORS[u.role as UserRole] ?? 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                    <ShieldCheck className="w-3 h-3" />
                    {ROLE_LABELS[u.role as UserRole] ?? u.role}
                  </span>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-slate-800/80">
                  <button
                    disabled={!canManageTarget || u.id === profile?.id}
                    onClick={() => handleToggleActive(u)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold border transition-all disabled:cursor-not-allowed ${u.active
                      ? 'bg-emerald-950/50 text-emerald-300 border-emerald-500/30'
                      : 'bg-slate-800 text-slate-500 border-slate-700'
                      }`}
                  >
                    {u.active ? <UserCheck className="w-3 h-3" /> : <UserX className="w-3 h-3" />}
                    {u.active ? 'Activo' : 'Inactivo'}
                  </button>

                  <div className="flex items-center gap-1.5">
                    {canManageTarget && (
                      <button
                        onClick={() => openEdit(u)}
                        className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700"
                        title="Editar usuario"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {canManageTarget && u.id !== profile?.id && (
                      <button
                        onClick={() => setDeleteTarget(u)}
                        className="p-2 rounded-lg bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-500/30"
                        title="Eliminar o desactivar usuario"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {filteredUsers.length === 0 && (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-xs text-slate-500">
              No hay usuarios para mostrar.
            </div>
          )}
        </div>

        {/* Tabla escritorio */}
        <div className="hidden md:block bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="py-3 px-4">Nombre</th>
                  <th className="py-3 px-4">Correo / PIN</th>
                  <th className="py-3 px-4">Usuario</th>
                  <th className="py-3 px-4 text-center">Rol</th>
                  <th className="py-3 px-4 text-center">Estado</th>
                  <th className="py-3 px-4 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {pagedUsers.map((u) => {
                  const canManageTarget = canManageUser(u);
                  return (
                    <tr key={u.id} className={`hover:bg-slate-800/50 transition-colors ${!u.active ? 'opacity-50' : ''}`}>
                      <td className="py-3 px-4 font-bold text-slate-100">{u.full_name}</td>
                      <td className="py-3 px-4">
                        <div className="text-slate-300 text-[11px] font-mono">{u.pin_email ?? '—'}</div>
                        <div className="text-slate-500 text-[10px]">
                          PIN:{' '}
                          {canViewPin(u) ? (
                            <span className="font-mono text-amber-300">{u.pin_code ?? '—'}</span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1 text-slate-500"
                              title={
                                u.role === 'super_admin'
                                  ? 'Solo otro Super Admin puede ver este PIN'
                                  : 'Solo administradores pueden ver el PIN'
                              }
                            >
                              <Lock className="w-2.5 h-2.5" />
                              {u.role === 'super_admin' ? 'Protegido (Super Admin)' : 'Oculto'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-400 font-mono text-[11px]">{u.username ?? '—'}</td>
                      <td className="py-3 px-4 text-center">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${ROLE_COLORS[u.role as UserRole] ?? 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                          <ShieldCheck className="w-3 h-3" />
                          {ROLE_LABELS[u.role as UserRole] ?? u.role}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <button
                          disabled={!canManageTarget || u.id === profile?.id}
                          onClick={() => handleToggleActive(u)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border transition-all disabled:cursor-not-allowed ${u.active
                            ? 'bg-emerald-950/50 text-emerald-300 border-emerald-500/30 hover:bg-emerald-950'
                            : 'bg-slate-800 text-slate-500 border-slate-700 hover:bg-slate-700'
                            }`}
                          title={u.active ? 'Desactivar usuario' : 'Activar usuario'}
                        >
                          {u.active ? <UserCheck className="w-3 h-3" /> : <UserX className="w-3 h-3" />}
                          {u.active ? 'Activo' : 'Inactivo'}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                        {canManageTarget && (
                          <button
                            onClick={() => openEdit(u)}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-colors"
                            title="Editar usuario"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canManageTarget && u.id !== profile?.id && (
                          <button
                            onClick={() => setDeleteTarget(u)}
                            className="p-1.5 rounded-lg bg-rose-950/40 hover:bg-rose-950 text-rose-400 border border-rose-500/30 transition-colors"
                            title="Eliminar o desactivar usuario"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredUsers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500">
                      No hay usuarios para mostrar.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={usersPage}
            pageSize={usersPageSize}
            totalItems={filteredUsers.length}
            onPageChange={setUsersPage}
            onPageSizeChange={(s) => {
              setUsersPageSize(s);
              setUsersPage(1);
            }}
            pageSizeOptions={[10, 20, 50]}
          />
        </div>
        <PaginationBar
          page={usersPage}
          pageSize={usersPageSize}
          totalItems={filteredUsers.length}
          onPageChange={setUsersPage}
          onPageSizeChange={(s) => {
            setUsersPageSize(s);
            setUsersPage(1);
          }}
          pageSizeOptions={[10, 20, 50]}
          className="md:hidden rounded-2xl border border-slate-800"
        />
      </div>

      {/* ── Modal Crear / Editar ── */}
      {modalMode !== null && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-6 py-4 bg-slate-950 border-b border-slate-800 flex justify-between items-center">
              <h3 className="font-bold text-slate-100">
                {modalMode === 'create' ? 'Crear Nuevo Usuario' : `Editar: ${editTarget?.full_name}`}
              </h3>
              <button onClick={() => setModalMode(null)} className="text-slate-400 hover:text-slate-100">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} autoComplete="off" className="p-6 space-y-4">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Nombre Completo</label>
                <input
                  required
                  type="text"
                  name="staff_full_name"
                  autoComplete="off"
                  value={form.full_name}
                  onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))}
                  placeholder="Ej: Juan Pérez"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">Nombre de Usuario</label>
                  <input
                    type="text"
                    name="staff_username"
                    autoComplete="off"
                    value={form.username}
                    onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
                    placeholder="juanperez"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-slate-300 block mb-1">PIN (4–6 dígitos)</label>
                  <input
                    required
                    type="text"
                    name="staff_pin_code"
                    autoComplete="off"
                    inputMode="numeric"
                    pattern="[0-9]{4,6}"
                    maxLength={6}
                    value={form.pin_code}
                    onChange={(e) => setForm((f) => ({ ...f, pin_code: e.target.value.replace(/\D/g, '') }))}
                    placeholder="1234"
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono text-slate-100 outline-none focus:border-brand-500"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Correo Electrónico</label>
                <input
                  required
                  type="email"
                  name="staff_contact_email"
                  autoComplete="off"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="usuario@alcalde.com"
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
                />
              </div>

              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">
                  {modalMode === 'create' ? 'Contraseña Inicial' : 'Nueva Contraseña (dejar vacío para no cambiar)'}
                </label>
                <div className="relative">
                  <input
                    required={modalMode === 'create'}
                    type={showPassword ? 'text' : 'password'}
                    name="staff_new_secret"
                    autoComplete="new-password"
                    minLength={modalMode === 'create' ? 6 : undefined}
                    value={form.password}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                    placeholder={modalMode === 'create' ? 'Mínimo 6 caracteres' : '•••••••• (opcional)'}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 pr-10 text-sm text-slate-100 outline-none focus:border-brand-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Rol</label>
                <select
                  value={form.role}
                  onChange={(e) => setForm((f) => ({ ...f, role: e.target.value as UserRole }))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-100 outline-none focus:border-brand-500"
                >
                  {allowedRoles.map((r) => (
                    <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                  ))}
                </select>
              </div>

              {modalMode === 'edit' && (
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="active_check"
                    checked={form.active}
                    onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))}
                    className="w-4 h-4 rounded border-slate-700 accent-brand-500"
                  />
                  <label htmlFor="active_check" className="text-xs text-slate-300 font-semibold">
                    Usuario activo
                  </label>
                </div>
              )}

              {error && (
                <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg">
                  {error}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold hover:bg-slate-800 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-6 py-2 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 text-xs font-extrabold shadow-lg shadow-brand-500/20 disabled:opacity-50 flex items-center gap-2 transition-all"
                >
                  {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {modalMode === 'create' ? 'Crear Usuario' : 'Guardar Cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Confirm eliminar / desactivar ── */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-rose-700/40 w-full max-w-sm rounded-2xl shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-950/50 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-400" />
              </div>
              <div>
                <h3 className="font-bold text-slate-100">Eliminar o Desactivar</h3>
                <p className="text-xs text-slate-400 mt-1">
                  ¿Qué deseas hacer con <span className="font-bold text-rose-300">{deleteTarget.full_name}</span>?
                  Si ya tiene ventas o turnos registrados, se conservará inactivo para auditoría.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-2 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold hover:bg-slate-800 transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={() => handleDelete('soft')}
                disabled={busy}
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs font-bold border border-slate-700 disabled:opacity-50"
              >
                Solo Desactivar
              </button>
              <button
                onClick={() => handleDelete('hard')}
                disabled={busy}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black disabled:opacity-50 flex items-center gap-1.5 transition-colors"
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
