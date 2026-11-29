'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Camera, X, Keyboard, AlertCircle } from 'lucide-react';

interface QrBarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onScan: (decodedText: string) => void;
  title?: string;
}

/**
 * Escáner universal de QR y Código de Barras (EAN-13, EAN-8, Code-128, UPC, QR)
 * usando cámara trasera del celular o webcam. Incluye campo manual de respaldo.
 */
export function QrBarcodeScannerModal({
  open,
  onClose,
  onScan,
  title = 'Escanear Código QR o de Barras',
}: QrBarcodeScannerModalProps) {
  // ID estable para el div del scanner — generado una sola vez por instancia
  const stableId = useId();
  const regionId = `qr-reader-${stableId.replace(/:/g, '')}`;

  const [camError, setCamError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const scannedRef = useRef(false);
  // Ref que siempre apunta a la última versión de onScan sin entrar en deps del effect
  const onScanRef = useRef(onScan);
  useEffect(() => { onScanRef.current = onScan; }, [onScan]);

  // Solo se monta/desmonta al cambiar `open`. regionId es estable => nunca recrea
  useEffect(() => {
    if (!open) return;
    scannedRef.current = false;
    setCamError(null);
    setManualCode('');

    let scannerInstance: {
      isScanning: boolean;
      stop: () => Promise<void>;
      clear: () => void;
    } | null = null;
    let cancelled = false;

    (async () => {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        if (cancelled) return;

        // Limpiar cualquier instancia huérfana que haya quedado en el DOM
        try {
          const orphan = new Html5Qrcode(regionId, { verbose: false });
          if ((orphan as unknown as { _isScanning?: boolean })._isScanning) {
            await orphan.stop().catch(() => undefined);
          }
          orphan.clear();
        } catch {
          // noop — solo limpieza preventiva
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
        scannerInstance = scanner;

        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 10,
            qrbox: { width: 250, height: 180 },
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
      } catch (err: unknown) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'No se pudo abrir la cámara';
          setCamError(
            `No se pudo iniciar la cámara (${msg}). Revisa permisos o ingresa el código manualmente abajo.`
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      if (scannerInstance) {
        try {
          if (scannerInstance.isScanning) {
            scannerInstance.stop().catch(() => undefined);
          }
          scannerInstance.clear();
        } catch {
          // noop
        }
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, regionId]); // onScan intencionalmente excluido — se lee via onScanRef

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-md rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
          <h3 className="font-bold text-sm text-amber-400 flex items-center gap-2">
            <Camera className="w-4 h-4" />
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-100 p-1"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Visor de cámara */}
          <div className="relative rounded-xl overflow-hidden bg-slate-950 border border-slate-800 min-h-[240px] flex items-center justify-center">
            <div id={regionId} className="w-full" />
            {camError && (
              <div className="p-4 text-center space-y-2">
                <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
                <p className="text-xs text-slate-300">{camError}</p>
              </div>
            )}
          </div>

          <p className="text-[11px] text-slate-400 text-center">
            Apunta la cámara al código de barras de la botella o al código QR.
          </p>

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
            <div className="relative flex-1">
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
              className="px-4 py-2 rounded-xl bg-brand-500 hover:bg-brand-400 text-slate-950 text-xs font-black disabled:opacity-40"
            >
              Buscar
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
