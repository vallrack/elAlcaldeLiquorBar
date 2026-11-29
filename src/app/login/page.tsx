'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import {
  Wine,
  Eye,
  EyeOff,
  Loader2,
  KeyRound,
  Mail,
  Lock,
  Sparkles,
  ShieldCheck,
  Delete,
} from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();

  const [mode, setMode] = useState<'password' | 'pin'>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [shake, setShake] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // ─── Canvas de Partículas Doradas / Efecto Efervescencia de Bar ─────────────
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animationFrameId: number;
    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const handleResize = () => {
      if (!canvas) return;
      width = canvas.width = window.innerWidth;
      height = canvas.height = window.innerHeight;
    };
    window.addEventListener('resize', handleResize);

    // Generar partículas luminosas (burbujas/destellos ambar)
    const particleCount = Math.min(42, Math.floor((width * height) / 22000));
    const particles = Array.from({ length: particleCount }).map(() => ({
      x: Math.random() * width,
      y: Math.random() * height,
      radius: Math.random() * 2.2 + 0.8,
      speedY: Math.random() * 0.45 + 0.25,
      speedX: (Math.random() - 0.5) * 0.35,
      alpha: Math.random() * 0.6 + 0.2,
      pulseSpeed: Math.random() * 0.02 + 0.01,
      hue: Math.random() > 0.4 ? 38 + Math.random() * 8 : 48, // Tonos dorados y ambar
    }));

    let mouseX = width / 2;
    let mouseY = height / 2;
    const handleMouseMove = (e: MouseEvent) => {
      mouseX = e.clientX;
      mouseY = e.clientY;
    };
    window.addEventListener('mousemove', handleMouseMove);

    const render = () => {
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        // Movimiento ascendente suave
        p.y -= p.speedY;
        p.x += Math.sin(p.y * 0.015) * 0.35 + p.speedX;

        // Pulso de brillo
        p.alpha += Math.sin(Date.now() * 0.002 + i) * 0.004;
        const currentAlpha = Math.max(0.12, Math.min(0.85, p.alpha));

        // Reubicar cuando sale de la pantalla
        if (p.y < -10) {
          p.y = height + 10;
          p.x = Math.random() * width;
        }
        if (p.x < -10) p.x = width + 10;
        if (p.x > width + 10) p.x = -10;

        // Leve influencia del cursor
        const dx = mouseX - p.x;
        const dy = mouseY - p.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 120) {
          p.x -= (dx / dist) * 0.6;
          p.y -= (dy / dist) * 0.6;
        }

        // Dibujar halo y núcleo de la partícula
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${p.hue}, 95%, 55%, ${currentAlpha})`;
        ctx.shadowBlur = p.radius * 4;
        ctx.shadowColor = `hsla(${p.hue}, 100%, 50%, 0.8)`;
        ctx.fill();
        ctx.restore();
      }

      animationFrameId = requestAnimationFrame(render);
    };

    render();

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('mousemove', handleMouseMove);
    };
  }, []);

  function triggerErrorShake(msg: string) {
    setError(msg);
    setShake(true);
    setTimeout(() => setShake(false), 500);
  }

  async function handlePasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError('');

    const { error: authError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (authError) {
      triggerErrorShake('Correo o contraseña incorrectos.');
      setLoading(false);
      return;
    }

    router.replace('/');
  }

  async function handlePinLogin(e?: React.FormEvent) {
    if (e) e.preventDefault();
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
        triggerErrorShake(data.error || 'PIN incorrecto o sin acceso');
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
          triggerErrorShake(verifyError.message);
          setLoading(false);
          return;
        }
      }

      router.replace('/');
    } catch (err: unknown) {
      triggerErrorShake(err instanceof Error ? err.message : 'Error al conectar');
      setLoading(false);
    }
  }

  return (
    <div className="relative min-h-screen w-full bg-slate-950 flex items-center justify-center p-4 overflow-hidden select-none">
      {/* ── 1. Canvas interactivo de partículas / efervescencia ── */}
      <canvas
        ref={canvasRef}
        className="absolute inset-0 pointer-events-none z-0 opacity-70"
      />

      {/* ── 2. Orbes de luz atmosférica (Mesh Blobs) ── */}
      <div className="absolute -top-32 -right-32 w-96 h-96 bg-amber-500/15 rounded-full filter blur-[120px] pointer-events-none animate-blob-1" />
      <div className="absolute -bottom-32 -left-32 w-96 h-96 bg-rose-600/15 rounded-full filter blur-[130px] pointer-events-none animate-blob-2" />
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[34rem] h-[34rem] bg-brand-500/10 rounded-full filter blur-[150px] pointer-events-none animate-blob-3" />

      {/* ── 3. Patrón de cuadrícula digital sutil ── */}
      <div
        className="absolute inset-0 pointer-events-none opacity-40 z-0"
        style={{
          backgroundImage:
            'radial-gradient(rgba(245, 158, 11, 0.08) 1.2px, transparent 1.2px)',
          backgroundSize: '24px 24px',
        }}
      />

      {/* ── 4. Tarjeta Glassmorphism Central ── */}
      <div
        className={`relative z-10 w-full max-w-sm backdrop-blur-2xl bg-slate-900/75 border border-slate-700/60 rounded-3xl p-6 sm:p-7 shadow-2xl shadow-black/90 transition-transform duration-300 ${
          shake ? 'animate-shake' : ''
        }`}
      >
        {/* Haz de luz sutil en el borde superior */}
        <div className="absolute inset-x-8 top-0 h-[1.5px] bg-gradient-to-r from-transparent via-amber-400 to-transparent opacity-75" />

        {/* Encabezado y Logo */}
        <div className="text-center space-y-3 mb-6">
          <div className="relative w-16 h-16 mx-auto">
            {/* Halo de resplandor animado detrás del logo */}
            <div className="absolute inset-0 rounded-2xl bg-gradient-to-br from-amber-400 to-brand-600 filter blur-md opacity-60 animate-pulse" />
            <div className="relative w-16 h-16 rounded-2xl bg-gradient-to-br from-amber-400 via-brand-500 to-brand-600 flex items-center justify-center shadow-2xl shadow-brand-500/40 border border-amber-300/40">
              <Wine className="w-8 h-8 text-slate-950 stroke-[2.5]" />
            </div>
          </div>

          <div>
            <h1 className="text-2xl font-black tracking-tight bg-gradient-to-r from-amber-100 via-amber-300 to-amber-500 bg-clip-text text-transparent">
              AlcaldeLiquorBar
            </h1>
            <p className="text-slate-400 text-xs font-medium mt-0.5">
              Sistema POS — Licorera & Barra
            </p>
          </div>

          {/* Badge de estado en tiempo real */}
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold bg-slate-950/60 text-emerald-400 border border-emerald-500/25 shadow-inner">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>Conectado a la Nube (Tiempo Real)</span>
          </div>
        </div>

        {/* Selector de Modo (Píldora deslizante) */}
        <div className="flex bg-slate-950/70 p-1 rounded-2xl border border-slate-800 shadow-inner mb-5">
          <button
            type="button"
            onClick={() => {
              setMode('password');
              setError('');
            }}
            className={`flex-1 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              mode === 'password'
                ? 'bg-gradient-to-r from-amber-500 to-brand-500 text-slate-950 shadow-md font-extrabold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Contraseña</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('pin');
              setError('');
            }}
            className={`flex-1 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
              mode === 'pin'
                ? 'bg-gradient-to-r from-amber-500 to-brand-500 text-slate-950 shadow-md font-extrabold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>PIN Rápido</span>
          </button>
        </div>

        {/* ── MODO 1: Correo y Contraseña ── */}
        {mode === 'password' && (
          <form onSubmit={handlePasswordLogin} className="space-y-4">
            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1 flex items-center gap-1.5">
                <Mail className="w-3 h-3 text-amber-400" />
                <span>Correo electrónico</span>
              </label>
              <div className="relative">
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@alcalde.com"
                  className="w-full bg-slate-950/70 border border-slate-700/80 focus:border-amber-400 focus:ring-2 focus:ring-amber-500/20 rounded-xl px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 outline-none transition-all shadow-inner"
                />
              </div>
            </div>

            <div>
              <label className="text-[11px] font-bold text-slate-300 block mb-1 flex items-center gap-1.5">
                <Lock className="w-3 h-3 text-amber-400" />
                <span>Contraseña</span>
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full bg-slate-950/70 border border-slate-700/80 focus:border-amber-400 focus:ring-2 focus:ring-amber-500/20 rounded-xl px-3.5 py-2.5 pr-10 text-sm text-slate-100 placeholder-slate-500 outline-none transition-all shadow-inner"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {error && (
              <p className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/60 px-3 py-2 rounded-xl text-center font-medium shadow-sm">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 via-brand-500 to-amber-600 hover:from-amber-400 hover:to-brand-400 text-slate-950 font-black text-sm shadow-xl shadow-amber-500/20 active:scale-[0.98] transition-all disabled:opacity-50 flex items-center justify-center gap-2"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>Iniciar Sesión</span>
            </button>
          </form>
        )}

        {/* ── MODO 2: PIN Rápido ── */}
        {mode === 'pin' && (
          <form onSubmit={handlePinLogin} className="space-y-4">
            {/* Visualizador de dígitos del PIN */}
            <div className="text-center space-y-2">
              <label className="text-[11px] font-bold text-slate-300 block">
                Ingresa tu PIN de 4 a 6 dígitos
              </label>

              {/* Indicadores visuales de PIN */}
              <div className="flex items-center justify-center gap-3 py-1">
                {[0, 1, 2, 3, 4, 5].map((idx) => {
                  const isFilled = pin.length > idx;
                  return (
                    <div
                      key={idx}
                      className={`w-4 h-4 rounded-full transition-all duration-200 ${
                        isFilled
                          ? 'bg-amber-400 shadow-md shadow-amber-400/60 scale-110 border-2 border-amber-300'
                          : 'bg-slate-800/80 border border-slate-700'
                      }`}
                    />
                  );
                })}
              </div>

              {/* Campo oculto o de respaldo para entrada de teclado */}
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                className="sr-only"
                autoFocus
              />
            </div>

            {/* Teclado numérico táctil de alta respuesta */}
            <div className="grid grid-cols-3 gap-2">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map((k, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => {
                    if (k === '⌫') {
                      setPin((p) => p.slice(0, -1));
                      setError('');
                    } else if (k === 'C') {
                      setPin('');
                      setError('');
                    } else if (k && pin.length < 6) {
                      setPin((p) => p + k);
                      setError('');
                    }
                  }}
                  className={`py-3 rounded-2xl text-lg font-black transition-all active:scale-95 shadow-sm ${
                    k === '⌫'
                      ? 'bg-slate-800/60 hover:bg-rose-950/40 text-rose-300 border border-slate-700/80 hover:border-rose-700/50 flex items-center justify-center'
                      : k === 'C'
                      ? 'bg-slate-800/60 hover:bg-slate-700 text-slate-400 border border-slate-700/80 text-sm font-bold'
                      : 'bg-slate-800/80 hover:bg-amber-500/20 text-slate-100 hover:text-amber-200 border border-slate-700/80 hover:border-amber-500/50'
                  }`}
                >
                  {k === '⌫' ? <Delete className="w-5 h-5 text-rose-400" /> : k}
                </button>
              ))}
            </div>

            {error && (
              <p className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/60 px-3 py-2 rounded-xl text-center font-medium shadow-sm">
                {error}
              </p>
            )}

            <button
              type="button"
              disabled={loading || pin.length < 4}
              onClick={() => handlePinLogin()}
              className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 via-brand-500 to-amber-600 hover:from-amber-400 hover:to-brand-400 text-slate-950 font-black text-sm shadow-xl shadow-amber-500/20 active:scale-[0.98] transition-all disabled:opacity-40 flex items-center justify-center gap-2 mt-2"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              <span>Acceder con PIN</span>
            </button>
          </form>
        )}

        {/* Pie de página de cumplimiento */}
        <div className="mt-5 pt-4 border-t border-slate-800/80 text-center">
          <p className="text-[10px] text-slate-500 tracking-wide">
            Ley 124 de 1994 · El exceso de alcohol es perjudicial para la salud
          </p>
        </div>
      </div>
    </div>
  );
}
