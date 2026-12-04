'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Printer,
  X,
  CheckCircle2,
  Usb,
  Bluetooth,
  Smartphone,
  Globe,
  Server,
  Sparkles,
  AlertCircle,
  Loader2,
  QrCode,
} from 'lucide-react';
import {
  PaperWidth,
  PrintFontDensity,
  PrintTransportMode,
  PrinterSettings,
  loadPrinterSettings,
  savePrinterSettings,
} from '@/lib/printerSettings';
import {
  connectBluetoothPrinter,
  connectSerialPrinter,
  disconnectBluetoothPrinter,
  disconnectSerialPrinter,
  getBluetoothDeviceName,
  isBluetoothConnected,
  isBluetoothSupported,
  isSerialConnected,
  isSerialSupported,
} from '@/lib/escpos';
import { getPrintMethodLabel, printTestTicket } from '@/lib/printer';

interface Props {
  open: boolean;
  onClose: () => void;
}

const TRANSPORT_OPTIONS: {
  id: PrintTransportMode;
  label: string;
  desc: string;
  icon: typeof Printer;
}[] = [
  {
    id: 'auto',
    label: 'Automático (Recomendado)',
    desc: 'Usa USB/Bluetooth conectado, Agente local, Android nativo o impresora del sistema.',
    icon: Sparkles,
  },
  {
    id: 'browser',
    label: 'Impresora del Sistema / Driver',
    desc: 'Impresoras instaladas en Windows, Mac, Red WiFi/LAN o servicio Android Print.',
    icon: Globe,
  },
  {
    id: 'serial',
    label: 'USB / Cable Directo (ESC/POS)',
    desc: 'Conecta por puerto USB/COM en Chrome o Edge sin instalar drivers.',
    icon: Usb,
  },
  {
    id: 'bluetooth',
    label: 'Bluetooth Directo (BLE ESC/POS)',
    desc: 'Impresoras térmicas portátiles Bluetooth BLE (58mm / 80mm).',
    icon: Bluetooth,
  },
  {
    id: 'rawbt',
    label: 'Android App RawBT',
    desc: 'Envía directo por RawBT a cualquier impresora Bluetooth/USB desde celular o tablet Android.',
    icon: Smartphone,
  },
  {
    id: 'agent',
    label: 'Agente Local ESC/POS (HTTP)',
    desc: 'Servidor de impresión local/LAN (ej: http://localhost:9100).',
    icon: Server,
  },
];

export function PrinterSettingsModal({ open, onClose }: Props) {
  const [settings, setSettings] = useState<PrinterSettings>(loadPrinterSettings);
  const [serialConnected, setSerialConnected] = useState(false);
  const [btConnected, setBtConnected] = useState(false);
  const [btName, setBtName] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSettings(loadPrinterSettings());
    setSerialConnected(isSerialConnected());
    setBtConnected(isBluetoothConnected());
    setBtName(getBluetoothDeviceName());
    setStatusMsg(null);
  }, [open]);

  if (!open) return null;

  function updateField<K extends keyof PrinterSettings>(key: K, value: PrinterSettings[K]) {
    const next = { ...settings, [key]: value };
    setSettings(next);
    savePrinterSettings(next);
  }

  async function handleConnectSerial() {
    setStatusMsg(null);
    try {
      await connectSerialPrinter(settings.serialBaudRate);
      setSerialConnected(true);
      updateField('transport', 'serial');
      setStatusMsg({ type: 'ok', text: '✓ Impresora USB/Serial conectada y lista.' });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo conectar por USB/Serial.',
      });
    }
  }

  async function handleDisconnectSerial() {
    await disconnectSerialPrinter();
    setSerialConnected(false);
    setStatusMsg({ type: 'ok', text: 'Puerto USB/Serial desconectado.' });
  }

  async function handleConnectBluetooth() {
    setStatusMsg(null);
    try {
      const name = await connectBluetoothPrinter();
      setBtConnected(true);
      setBtName(name);
      updateField('transport', 'bluetooth');
      setStatusMsg({ type: 'ok', text: `✓ Bluetooth conectado: ${name}` });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'No se pudo vincular la impresora Bluetooth.',
      });
    }
  }

  function handleDisconnectBluetooth() {
    disconnectBluetoothPrinter();
    setBtConnected(false);
    setBtName(null);
    setStatusMsg({ type: 'ok', text: 'Impresora Bluetooth desconectada.' });
  }

  async function handlePrintTest() {
    setTesting(true);
    setStatusMsg(null);
    try {
      savePrinterSettings(settings);
      const res = await printTestTicket();
      setStatusMsg({
        type: 'ok',
        text: `✓ Ticket de prueba (${settings.paperWidth}) enviado vía ${getPrintMethodLabel(res.method)}.`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error enviando ticket de prueba.',
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[90] bg-black/80 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-xl rounded-2xl shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3.5 bg-slate-950 border-b border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Printer className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="font-bold text-sm text-slate-100">Configurar Impresora Térmica</h3>
              <p className="text-[11px] text-slate-400">
                Compatible con impresoras térmicas de 58mm y 80mm (USB, Bluetooth, Red, Android)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-100 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 sm:p-5 space-y-5 overflow-y-auto flex-1">
          {statusMsg && (
            <div
              className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2 border ${
                statusMsg.type === 'ok'
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
              }`}
            >
              {statusMsg.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{statusMsg.text}</span>
            </div>
          )}

          {/* 1. Ancho de papel */}
          <div className="space-y-2">
            <label className="text-xs font-extrabold uppercase tracking-wider text-slate-300 block">
              1. Ancho del Rollo de Papel
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(
                [
                  {
                    w: '58mm' as PaperWidth,
                    title: '58 mm (Compacta / Portátil)',
                    sub: '48 mm útiles · 32 columnas · Bluetooth / POS pequeña',
                  },
                  {
                    w: '80mm' as PaperWidth,
                    title: '80 mm (Mostrador Estándar)',
                    sub: '72 mm útiles · 48 columnas · Epson / Xprinter / SAT',
                  },
                ]
              ).map((opt) => {
                const active = settings.paperWidth === opt.w;
                return (
                  <button
                    key={opt.w}
                    type="button"
                    onClick={() => updateField('paperWidth', opt.w)}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      active
                        ? 'bg-amber-500/15 border-amber-500 text-amber-200 shadow-lg shadow-amber-500/10'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-black text-sm">{opt.title}</span>
                      {active && <CheckCircle2 className="w-4 h-4 text-amber-400 shrink-0" />}
                    </div>
                    <p className="text-[11px] opacity-80 mt-0.5">{opt.sub}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Método de conexión */}
          <div className="space-y-2">
            <label className="text-xs font-extrabold uppercase tracking-wider text-slate-300 block">
              2. Tipo de Conexión / Impresora
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {TRANSPORT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = settings.transport === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => updateField('transport', opt.id)}
                    className={`p-2.5 rounded-xl border text-left transition-all flex items-start gap-2.5 ${
                      active
                        ? 'bg-cyan-500/15 border-cyan-500 text-cyan-200'
                        : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${active ? 'text-cyan-400' : 'text-slate-500'}`} />
                    <div className="min-w-0">
                      <p className="text-xs font-bold leading-tight">{opt.label}</p>
                      <p className="text-[10px] opacity-80 mt-0.5 leading-snug">{opt.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Controles rápidos USB / Bluetooth / Agente */}
          <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-3">
            <p className="text-[11px] font-bold text-slate-300 uppercase tracking-wider">
              Conexión Directa ESC/POS (Opcional)
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {isSerialSupported() && (
                <>
                  {serialConnected ? (
                    <button
                      type="button"
                      onClick={handleDisconnectSerial}
                      className="px-3 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5"
                    >
                      <Usb className="w-3.5 h-3.5" />
                      USB Conectada (Desconectar)
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleConnectSerial}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5"
                    >
                      <Usb className="w-3.5 h-3.5 text-amber-400" />
                      Emparejar USB / COM
                    </button>
                  )}
                  <select
                    value={settings.serialBaudRate}
                    onChange={(e) => updateField('serialBaudRate', Number(e.target.value))}
                    className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-slate-200 outline-none"
                    title="Velocidad en baudios USB/Serial"
                  >
                    {[9600, 19200, 38400, 57600, 115200].map((b) => (
                      <option key={b} value={b}>
                        {b} bps
                      </option>
                    ))}
                  </select>
                </>
              )}

              {isBluetoothSupported() && (
                btConnected ? (
                  <button
                    type="button"
                    onClick={handleDisconnectBluetooth}
                    className="px-3 py-1.5 rounded-lg bg-emerald-950/60 border border-emerald-500/40 text-emerald-300 text-xs font-bold flex items-center gap-1.5"
                  >
                    <Bluetooth className="w-3.5 h-3.5" />
                    {btName || 'Bluetooth Conectado'} (Desconectar)
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleConnectBluetooth}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5"
                  >
                    <Bluetooth className="w-3.5 h-3.5 text-sky-400" />
                    Vincular Bluetooth
                  </button>
                )
              )}
            </div>

            {settings.transport === 'agent' && (
              <div>
                <label className="text-[11px] text-slate-400 block mb-1">URL del Agente Local</label>
                <input
                  type="text"
                  value={settings.agentUrl}
                  onChange={(e) => updateField('agentUrl', e.target.value)}
                  placeholder="http://localhost:9100"
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
            )}
          </div>

          {/* 3. Formato y opciones */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">Densidad de Texto</label>
              <select
                value={settings.fontDensity}
                onChange={(e) => updateField('fontDensity', e.target.value as PrintFontDensity)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none"
              >
                <option value="normal">Normal (legible)</option>
                <option value="compact">Compacta (más texto / ahorro papel)</option>
              </select>
            </div>
            <div className="flex flex-col justify-center gap-2 pt-1">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.cutPaper}
                  onChange={(e) => updateField('cutPaper', e.target.checked)}
                  className="w-4 h-4 accent-amber-500 rounded"
                />
                Corte automático de papel (ESC/POS)
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.openDrawerOnCash}
                  onChange={(e) => updateField('openDrawerOnCash', e.target.checked)}
                  className="w-4 h-4 accent-amber-500 rounded"
                />
                Abrir cajón monedero al cobrar efectivo
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">Nombre Negocio en Ticket</label>
              <input
                type="text"
                value={settings.businessName}
                onChange={(e) => updateField('businessName', e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-400 block mb-1">Subtítulo / Dirección</label>
              <input
                type="text"
                value={settings.businessSubtitle}
                onChange={(e) => updateField('businessSubtitle', e.target.value)}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-amber-500"
              />
            </div>
          </div>
          <div className="bg-cyan-950/25 border border-cyan-500/30 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-cyan-200 flex items-center gap-1.5 font-semibold">
              <QrCode className="w-4 h-4 text-cyan-400 shrink-0" />
              Logo, dirección, teléfonos y código QR del recibo se gestionan desde Recibos / QR.
            </span>
            <Link
              href="/recibos"
              onClick={onClose}
              className="px-3 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-bold text-[11px]"
            >
              Ir a Recibos / QR
            </Link>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-5 py-3 bg-slate-950 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            disabled={testing}
            onClick={handlePrintTest}
            className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-amber-300 text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
            Imprimir Prueba ({settings.paperWidth})
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black"
          >
            Listo
          </button>
        </div>
      </div>
    </div>
  );
}
