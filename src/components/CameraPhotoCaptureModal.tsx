'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  X,
  RotateCcw,
  Check,
  Flashlight,
  RefreshCw,
  AlertCircle,
  Upload,
} from 'lucide-react';

interface CameraPhotoCaptureModalProps {
  open: boolean;
  onClose: () => void;
  onCapture: (compressedDataUrl: string) => void;
  title?: string;
}

/**
 * Captura directa de fotografía desde cámara web (PC) o cámara del celular/APK
 * usando MediaDevices.getUserMedia + canvas (comprimida a máx 400px JPEG).
 * Incluye respaldo de archivo si el equipo no tiene cámara o falla el permiso.
 */
export function CameraPhotoCaptureModal({
  open,
  onClose,
  onCapture,
  title = 'Tomar Foto del Producto',
}: CameraPhotoCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [camError, setCamError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPreviewUrl(null);
    setCamError(null);
    setTorchSupported(false);
    setTorchOn(false);

    function stopStream() {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {
            // noop
          }
        });
        streamRef.current = null;
      }
    }

    (async () => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCamError('Tu navegador no permite abrir la cámara directamente aquí. Puedes subir una imagen desde archivo.');
        return;
      }

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
            audio: false,
          });
        } catch {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }

        const track = stream.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined;
        if (caps && 'torch' in caps && caps.torch) {
          setTorchSupported(true);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'Permiso denegado o sin cámara';
          setCamError(`No se pudo activar la cámara (${msg}). Puedes seleccionar una foto desde tu PC o celular.`);
        }
      }
    })();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [open, facingMode]);

  async function handleToggleTorch() {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // noop
    }
  }

  function handleTakeSnapshot() {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const maxSide = 400;
    const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, w, h);
    setPreviewUrl(canvas.toDataURL('image/jpeg', 0.8));
  }

  function handleFallbackFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 400;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          onCapture(String(reader.result));
          onClose();
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        onCapture(canvas.toDataURL('image/jpeg', 0.8));
        onClose();
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[90] bg-black/90 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden max-h-[94dvh] flex flex-col">
        <div className="px-4 py-3 bg-slate-950 border-b border-slate-800 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-xs sm:text-sm text-amber-400 flex items-center gap-2">
            <Camera className="w-4 h-4" />
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-100 p-1 rounded-lg"
            aria-label="Cerrar cámara"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3.5 sm:p-4 space-y-3 overflow-y-auto flex-1">
          <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-800 min-h-[240px] flex items-center justify-center">
            {camError ? (
              <div className="p-5 text-center space-y-3">
                <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
                <p className="text-xs text-slate-300 leading-relaxed">{camError}</p>
                <label className="inline-flex cursor-pointer items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-100">
                  <Upload className="w-3.5 h-3.5 text-amber-400" />
                  Subir archivo
                  <input type="file" accept="image/*" onChange={handleFallbackFile} className="hidden" />
                </label>
              </div>
            ) : (
              <>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className={previewUrl ? 'hidden' : 'w-full max-h-[320px] object-cover bg-black'}
                />
                {previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={previewUrl}
                    alt="Foto capturada"
                    className="w-full max-h-[320px] object-contain bg-black"
                  />
                ) : (
                  <div className="absolute bottom-2.5 right-2.5 flex gap-1.5">
                  {torchSupported && (
                    <button
                      type="button"
                      onClick={handleToggleTorch}
                      className={`px-2.5 py-1.5 rounded-full text-[11px] font-bold flex items-center gap-1 border shadow-lg ${
                        torchOn
                          ? 'bg-amber-400 text-slate-950 border-amber-300'
                          : 'bg-slate-950/85 text-amber-300 border-slate-700'
                      }`}
                    >
                      <Flashlight className="w-3.5 h-3.5" />
                      {torchOn ? 'Flash ON' : 'Flash'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                    className="px-2.5 py-1.5 rounded-full bg-slate-950/85 text-slate-200 border border-slate-700 text-[11px] font-bold flex items-center gap-1 shadow-lg"
                    title="Cambiar cámara"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Girar
                  </button>
                  </div>
                )}
              </>
            )}
          </div>

          {!camError && (
            <div className="flex items-center justify-end gap-2 pt-1">
              {previewUrl ? (
                <>
                  <button
                    type="button"
                    onClick={() => setPreviewUrl(null)}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Repetir foto
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCapture(previewUrl);
                      onClose();
                    }}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 text-xs font-black flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-500/20"
                  >
                    <Check className="w-4 h-4 stroke-[2.5]" />
                    Usar esta foto
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2.5 rounded-xl border border-slate-700 text-slate-300 text-xs font-bold hover:bg-slate-800"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleTakeSnapshot}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 hover:to-amber-500 text-slate-950 text-xs font-black flex items-center justify-center gap-2 shadow-lg shadow-amber-500/20"
                  >
                    <Camera className="w-4 h-4 stroke-[2.5]" />
                    Capturar Foto
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
