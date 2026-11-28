'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { Wine, Eye, EyeOff, Loader2, KeyRound } from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();

  const [mode, setMode] = useState<'password' | 'pin'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handlePasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError('');

    const { error: authError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (authError) {
      setError('Correo o contraseña incorrectos.');
      setLoading(false);
      return;
    }

    router.replace('/');
  }

  async function handlePinLogin(e: React.FormEvent) {
    e.preventDefault();
    if (pin.length < 4) return;
    setLoading(true);
    setError('');

    try {
      const res = await fetch('/api/auth/pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });

      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || 'PIN incorrecto o sin acceso');
        setLoading(false);
        return;
      }

      // Autenticar la sesión en el cliente con Supabase
      if (data.token_hash) {
        const { error: verifyError } = await supabase.auth.verifyOtp({
          token_hash: data.token_hash,
          type: 'magiclink',
        });

        if (verifyError) {
          setError(verifyError.message);
          setLoading(false);
          return;
        }
      }

      router.replace('/');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error al conectar');
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-6">

        {/* Logo */}
        <div className="text-center space-y-2">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 flex items-center justify-center mx-auto shadow-2xl shadow-brand-500/30">
            <Wine className="w-9 h-9 text-slate-950 stroke-[2.5]" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight bg-gradient-to-r from-amber-200 via-amber-400 to-brand-500 bg-clip-text text-transparent">
            AlcaldeLiquorBar
          </h1>
          <p className="text-slate-400 text-sm">Sistema POS — Licorera y Barra</p>
        </div>

        {/* Selector de modo */}
        <div className="flex bg-slate-900 p-1 rounded-xl border border-slate-800">
          <button
            onClick={() => setMode('password')}
            className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all ${
              mode === 'password'
                ? 'bg-brand-500 text-slate-950 shadow-md'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Correo / Contraseña
          </button>
          <button
            onClick={() => setMode('pin')}
            className={`flex-1 py-2 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              mode === 'pin'
                ? 'bg-brand-500 text-slate-950 shadow-md'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" /> PIN Rápido
          </button>
        </div>

        {/* Formulario con contraseña */}
        {mode === 'password' && (
          <form onSubmit={handlePasswordLogin} className="space-y-4">
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1.5">
                Correo electrónico
              </label>
              <input
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={e => setEmail(e.target.value)}
                placeholder="usuario@alcalde.com"
                className="w-full bg-slate-900 border border-slate-700 focus:border-brand-500 rounded-xl px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition-all"
              />
            </div>
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1.5">
                Contraseña
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-slate-900 border border-slate-700 focus:border-brand-500 rounded-xl px-4 py-2.5 pr-11 text-sm text-slate-100 placeholder-slate-500 outline-none transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(v => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            {error && (
              <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 font-extrabold text-sm shadow-lg shadow-brand-500/20 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              Iniciar Sesión
            </button>
          </form>
        )}

        {/* Formulario PIN rápido */}
        {mode === 'pin' && (
          <form onSubmit={handlePinLogin} className="space-y-5">
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1.5 text-center">
                Ingresa tu PIN de 4–6 dígitos
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                required
                autoFocus
                value={pin}
                onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full bg-slate-900 border border-slate-700 focus:border-brand-500 rounded-xl px-4 py-3 text-2xl tracking-widest text-center text-slate-100 placeholder-slate-600 outline-none transition-all font-mono"
              />
              {/* Teclado numérico táctil para dispositivos sin teclado */}
              <div className="grid grid-cols-3 gap-2 mt-3">
                {['1','2','3','4','5','6','7','8','9','','0','⌫'].map((k, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      if (k === '⌫') setPin(p => p.slice(0, -1));
                      else if (k && pin.length < 6) setPin(p => p + k);
                    }}
                    className={`py-3 rounded-xl text-lg font-bold transition-all ${
                      k === ''
                        ? 'invisible'
                        : k === '⌫'
                        ? 'bg-slate-800 hover:bg-slate-700 text-rose-400 border border-slate-700'
                        : 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700 active:scale-95'
                    }`}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
            {error && (
              <p className="text-xs text-rose-400 bg-rose-950/40 border border-rose-800/40 px-3 py-2 rounded-lg text-center">
                {error}
              </p>
            )}
            <button
              type="submit"
              disabled={loading || pin.length < 4}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-brand-500 to-amber-500 hover:from-brand-400 hover:to-amber-400 text-slate-950 font-extrabold text-sm shadow-lg shadow-brand-500/20 transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              Acceder
            </button>
          </form>
        )}

        <p className="text-center text-xs text-slate-500">
          Prohibido el expendio de bebidas alcohólicas a menores de edad.
        </p>
      </div>
    </div>
  );
}
