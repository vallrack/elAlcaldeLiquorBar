'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  Camera,
  X,
  Keyboard,
  AlertCircle,
  Flashlight,
  ImagePlus,
  Loader2,
  PackagePlus,
} from 'lucide-react';

interface QrBarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onScan: (decodedText: string, capturedPhoto?: string) => void;
  onSkipToManual?: (capturedPhoto?: string) => void;
  skipLabel?: string;
  title?: string;
}

/** Carga un Blob o File en un HTMLImageElement usando ObjectURL */
function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('No se pudo cargar la imagen'));
    };
    img.src = objectUrl;
  });
}

/** Comprime a thumbnail de producto (máx 400px JPEG) */
function createProductThumbnail(img: HTMLImageElement): string | undefined {
  try {
    const maxSide = 400;
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
    const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.8);
  } catch {
    return undefined;
  }
}

/** Renderiza imagen reescalada (y opcionalmente rotada 90°) como File JPEG para Html5Qrcode.scanFile */
function createResizedScanFile(img: HTMLImageElement, maxSide = 1280, rotate90 = false): Promise<File | null> {
  return new Promise((resolve) => {
    try {
      const iw = img.naturalWidth || img.width;
      const ih = img.naturalHeight || img.height;
      const scale = Math.min(1, maxSide / Math.max(iw, ih));
      const w = Math.max(1, Math.round(iw * scale));
      const h = Math.max(1, Math.round(ih * scale));
      const canvas = document.createElement('canvas');
      canvas.width = rotate90 ? h : w;
      canvas.height = rotate90 ? w : h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(null);
        return;
      }
      if (rotate90) {
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
      } else {
        ctx.drawImage(img, 0, 0, w, h);
      }
      canvas.toBlob(
        (blob) => {
          resolve(blob ? new File([blob], 'scan.jpg', { type: 'image/jpeg' }) : null);
        },
        'image/jpeg',
        0.92
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * Escáner universal de QR y Código de Barras (EAN-13, EAN-8, Code-128, UPC, QR).
 * Incluye soporte nocturno:
 * - Linterna / Flash en cámara en vivo
 * - Detección de demora (>7s) con sugerencias
 * - Respaldo mediante cámara nativa (foto con flash) o imagen subida desde PC/celular
 * - Ingreso manual de código y salto directo a registro manual
 */
export function QrBarcodeScannerModal({
  open,
  onClose,
  onScan,
  onSkipToManual,
  skipLabel = '¿Sin código o falla la cámara? Registrar producto manualmente',
  title = 'Escanear Código QR o de Barras',
}: QrBarcodeScannerModalProps) {
  const stableId = useId();
  const cleanId = stableId.replace(/:/g, '');
  const regionId = `qr-reader-${cleanId}`;
  const fileRegionId = `qr-file-reader-${cleanId}`;

  const [camError, setCamError] = useState<string | null>(null);
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [slowHint, setSlowHint] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [scanningFile, setScanningFile] = useState(false);
  const [manualCode, setManualCode] = useState('');

  const scannedRef = useRef(false);
  const scannerRef = useRef<{
    isScanning: boolean;
    stop: () => Promise<void>;
    clear: () => void;
  } | null>(null);
  const videoTrackRef = useRef<MediaStreamTrack | null>(null);

  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const onSkipToManualRef = useRef(onSkipToManual);
  useEffect(() => {
    onSkipToManualRef.current = onSkipToManual;
  }, [onSkipToManual]);

  useEffect(() => {
    if (!open) return;
    scannedRef.current = false;
    setCamError(null);
    setScanNotice(null);
    setSlowHint(false);
    setTorchSupported(false);
    setTorchOn(false);
    setScanningFile(false);
    setManualCode('');
    videoTrackRef.current = null;

    let cancelled = false;

    // Si pasan 7s sin detectar código (típico en poca luz), resaltar alternativas
    const slowTimer = setTimeout(() => {
      if (!cancelled && !scannedRef.current) {
        setSlowHint(true);
      }
    }, 7000);

    (async () => {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        if (cancelled) return;

        // Limpiar instancia previa huérfana
        try {
          const orphan = new Html5Qrcode(regionId, { verbose: false });
          if ((orphan as unknown as { _isScanning?: boolean })._isScanning) {
            await orphan.stop().catch(() => undefined);
          }
          orphan.clear();
        } catch {
          // noop
        }
        if (cancelled) return;

        const scanner = new Html5Qrcode(regionId, {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
          ],
          verbose: false,
        });
        scannerRef.current = scanner;

        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 12,
            qrbox: (viewfinderWidth, viewfinderHeight) => {
              const w = Math.min(280, Math.max(180, Math.floor(viewfinderWidth * 0.82)));
              const h = Math.min(180, Math.max(120, Math.floor(viewfinderHeight * 0.55)));
              return { width: w, height: h };
            },
            aspectRatio: 1.333,
          },
          (decodedText) => {
            if (scannedRef.current) return;
            scannedRef.current = true;
            scanner
              .stop()
              .catch(() => undefined)
              .finally(() => {
                onScanRef.current(decodedText);
              });
          },
          () => {
            // Ignorar frames sin lectura
          }
        );

        // Detectar soporte de linterna (torch) en el track de video activo
        if (!cancelled) {
          setTimeout(() => {
            try {
              const container = document.getElementById(regionId);
              const video = container?.querySelector('video');
              const stream = video?.srcObject as MediaStream | null;
              const track = stream?.getVideoTracks?.()[0] ?? null;
              if (track) {
                videoTrackRef.current = track;
                const caps = track.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
                if (caps && 'torch' in caps && caps.torch) {
                  setTorchSupported(true);
                }
              }
            } catch {
              // noop
            }
          }, 500);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'No se pudo abrir la cámara';
          setCamError(
            `No se pudo iniciar la cámara en vivo (${msg}). Usa la foto con cámara o escribe el código abajo.`
          );
          setSlowHint(true);
        }
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(slowTimer);
      videoTrackRef.current = null;
      const inst = scannerRef.current;
      scannerRef.current = null;
      if (inst) {
        try {
          if (inst.isScanning) {
            inst.stop().catch(() => undefined);
          }
          inst.clear();
        } catch {
          // noop
        }
      }
    };
  }, [open, regionId]);

  async function toggleTorch() {
    const track = videoTrackRef.current;
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setScanNotice('Este dispositivo no permite controlar el flash desde el visor en vivo. Prueba con "Foto con Flash".');
    }
  }

  async function processImageBlobOrFile(blobOrFile: Blob) {
    setScanningFile(true);
    setScanNotice(null);

    let capturedThumb: string | undefined;

    try {
      const img = await loadImageElement(blobOrFile);
      capturedThumb = createProductThumbnail(img);

      // 1. Intentar BarcodeDetector nativo del navegador/Android WebView (muy preciso en fotos de celular)
      let decodedText: string | null = null;
      try {
        const win = window as unknown as {
          BarcodeDetector?: new (opts?: { formats?: string[] }) => {
            detect: (source: ImageBitmapSource) => Promise<Array<{ rawValue?: string }>>;
          };
        };
        if (typeof win.BarcodeDetector === 'function') {
          const detector = new win.BarcodeDetector({
            formats: ['qr_code', 'ean_13', 'ean_8', 'code_128', 'code_39', 'upc_a', 'upc_e'],
          });
          const detected = await detector.detect(img);
          const first = detected.find((d) => d.rawValue && d.rawValue.trim());
          if (first?.rawValue) {
            decodedText = first.rawValue.trim();
          }
        }
      } catch {
        // Fallback a ZXing
      }

      // 2. Fallback con Html5Qrcode.scanFile sobre imagen optimizada (normal y rotada 90°)
      if (!decodedText) {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        const fileScanner = new Html5Qrcode(fileRegionId, {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
          ],
          verbose: false,
        });

        const normalFile =
          (await createResizedScanFile(img, 1280, false)) ??
          (blobOrFile instanceof File
            ? blobOrFile
            : new File([blobOrFile], 'capture.jpg', { type: 'image/jpeg' }));
        try {
          decodedText = await fileScanner.scanFile(normalFile, false);
        } catch {
          const rotatedFile = await createResizedScanFile(img, 1280, true);
          if (rotatedFile) {
            try {
              decodedText = await fileScanner.scanFile(rotatedFile, false);
            } catch {
              decodedText = null;
            }
          }
        } finally {
          try {
            fileScanner.clear();
          } catch {
            // noop
          }
        }
      }

      if (decodedText && !scannedRef.current) {
        scannedRef.current = true;
        if (scannerRef.current?.isScanning) {
          await scannerRef.current.stop().catch(() => undefined);
        }
        onScanRef.current(decodedText, capturedThumb);
        return;
      }

      // 3. Si tomó la foto pero no se detectó código legible, abrir directamente el formulario de inventario con la foto lista
      if (onSkipToManualRef.current) {
        if (scannerRef.current?.isScanning) {
          await scannerRef.current.stop().catch(() => undefined);
        }
        onSkipToManualRef.current(capturedThumb);
        return;
      }

      setScanNotice(
        'No se detectó un código de barras/QR claro en esa foto. Acércate con buena luz o escribe los números manualmente abajo.'
      );
    } catch {
      if (onSkipToManualRef.current && capturedThumb) {
        if (scannerRef.current?.isScanning) {
          await scannerRef.current.stop().catch(() => undefined);
        }
        onSkipToManualRef.current(capturedThumb);
        return;
      }
      setScanNotice('No se pudo procesar la imagen seleccionada.');
    } finally {
      setScanningFile(false);
    }
  }

  /** Captura directa desde la cámara activa dentro de la app (sin salir al sistema ni perder la sesión) */
  async function handleCaptureFromLiveCamera() {
    setScanNotice(null);
    const track = videoTrackRef.current;

    // Intentar primero ImageCapture (resolución completa del sensor en Android/Chrome)
    if (track) {
      try {
        const win = window as unknown as {
          ImageCapture?: new (t: MediaStreamTrack) => { takePhoto: () => Promise<Blob> };
        };
        if (typeof win.ImageCapture === 'function') {
          const ic = new win.ImageCapture(track);
          const photoBlob = await ic.takePhoto();
          if (photoBlob && photoBlob.size > 0) {
            await processImageBlobOrFile(photoBlob);
            return;
          }
        }
      } catch {
        // Fallback a captura del elemento <video>
      }
    }

    const container = document.getElementById(regionId);
    const video = container?.querySelector('video');
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92)
        );
        if (blob) {
          await processImageBlobOrFile(blob);
          return;
        }
      }
    }

    setScanNotice('La cámara aún está iniciando o no está disponible. Puedes usar "Subir foto" o registrar manualmente.');
  }

  async function handleDecodeFromFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await processImageBlobOrFile(file);
    } finally {
      e.target.value = '';
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] bg-black/85 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden max-h-[94dvh] flex flex-col">
        {/* Cabecera */}
        <div className="px-4 sm:px-5 py-3 bg-slate-950 border-b border-slate-800 flex items-center justify-between shrink-0">
          <h3 className="font-bold text-xs sm:text-sm text-amber-400 flex items-center gap-2 min-w-0 truncate">
            <Camera className="w-4 h-4 shrink-0" />
            <span className="truncate">{title}</span>
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-100 p-1 rounded-lg shrink-0"
            aria-label="Cerrar escáner"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3.5 sm:p-4 space-y-3 overflow-y-auto flex-1">
          {/* Visor de cámara */}
          <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-800 min-h-[200px] sm:min-h-[230px] flex items-center justify-center">
            <div id={regionId} className="w-full" />
            <div id={fileRegionId} className="hidden" />

            {/* Botón flotante de Linterna en cámara en vivo */}
            {torchSupported && !camError && (
              <button
                type="button"
                onClick={toggleTorch}
                className={`absolute bottom-2.5 right-2.5 z-10 px-3 py-1.5 rounded-full text-[11px] font-black flex items-center gap-1.5 shadow-lg border transition-all ${
                  torchOn
                    ? 'bg-amber-400 text-slate-950 border-amber-300'
                    : 'bg-slate-950/85 text-amber-300 border-slate-700 hover:bg-slate-900'
                }`}
              >
                <Flashlight className="w-3.5 h-3.5" />
                {torchOn ? 'Linterna ON' : 'Linterna'}
              </button>
            )}

            {camError && (
              <div className="p-4 text-center space-y-2">
                <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
                <p className="text-xs text-slate-300 leading-relaxed">{camError}</p>
              </div>
            )}
          </div>

          <p className="text-[11px] text-slate-400 text-center leading-snug">
            Apunta al código de barras o QR. Si es de noche o hay poca luz, usa la cámara con flash o sube una foto:
          </p>

          {/* Respaldo cuando hay poca luz, tarda o falla */}
          {(slowHint || camError) && (
            <div className="bg-amber-950/30 border border-amber-500/30 rounded-xl p-2.5 text-[11px] text-amber-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                ¿Tarda en enfocar por poca luz? Toma una foto con el flash de tu cámara o registra el producto manualmente.
              </span>
            </div>
          )}

          {scanNotice && (
            <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl p-2.5 text-[11px] text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{scanNotice}</span>
            </div>
          )}

          {/* Alternativas por foto: Captura directa dentro de la app / Subir foto desde galería o PC */}
          <div className="grid grid-cols-2 gap-2">
            {!camError ? (
              <button
                type="button"
                disabled={scanningFile}
                onClick={handleCaptureFromLiveCamera}
                className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  scanningFile
                    ? 'opacity-60 bg-slate-800 border-slate-700 text-slate-400'
                    : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-300'
                }`}
              >
                {scanningFile ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Camera className="w-3.5 h-3.5" />
                )}
                <span>{scanningFile ? 'Procesando…' : 'Tomar foto'}</span>
              </button>
            ) : (
              <label
                className={`cursor-pointer px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  scanningFile
                    ? 'opacity-60 bg-slate-800 border-slate-700 text-slate-400'
                    : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-300'
                }`}
              >
                {scanningFile ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Camera className="w-3.5 h-3.5" />
                )}
                <span>Cámara móvil</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  disabled={scanningFile}
                  onChange={handleDecodeFromFile}
                  className="hidden"
                />
              </label>
            )}

            <label
              className={`cursor-pointer px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                scanningFile
                  ? 'opacity-60 bg-slate-800 border-slate-700 text-slate-400'
                  : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200'
              }`}
              title="Seleccionar foto desde PC o galería"
            >
              {scanningFile ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5 text-sky-400" />
              )}
              <span>Subir foto</span>
              <input
                type="file"
                accept="image/*"
                disabled={scanningFile}
                onChange={handleDecodeFromFile}
                className="hidden"
              />
            </label>
          </div>

          {/* Ingreso manual / lector USB */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (manualCode.trim()) {
                onScan(manualCode.trim());
              }
            }}
            className="flex gap-2 border-t border-slate-800 pt-3"
          >
            <div className="relative flex-1 min-w-0">
              <Keyboard className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="O escribe el código manualmente…"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-xs font-mono text-slate-100 outline-none focus:border-brand-500"
              />
            </div>
            <button
              type="submit"
              disabled={!manualCode.trim()}
              className="px-3.5 sm:px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-400 text-slate-950 text-xs font-black disabled:opacity-40 shrink-0"
            >
              Buscar
            </button>
          </form>

          {/* Opción directa para registrar manualmente sin esperar al escáner */}
          {onSkipToManual && (
            <button
              type="button"
              onClick={() => onSkipToManual()}
              className="w-full py-2.5 px-3 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-bold flex items-center justify-center gap-2 transition-all"
            >
              <PackagePlus className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="truncate">{skipLabel}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
