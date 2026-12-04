'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { SidebarLayout } from '@/components/SidebarLayout';
import { PrinterSettingsModal } from '@/components/PrinterSettingsModal';
import {
  DEFAULT_RECEIPT_SETTINGS,
  ReceiptBrandingSettings,
  buildReceiptVerifyUrl,
  fetchReceiptSettings,
  saveReceiptSettingsToDb,
} from '@/lib/receiptSettings';
import {
  PaperWidth,
  loadPrinterSettings,
} from '@/lib/printerSettings';
import { printTestTicket } from '@/lib/printer';
import { QRCodeSVG } from 'qrcode.react';
import {
  Receipt,
  Save,
  Printer,
  Upload,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  QrCode,
  MapPin,
  Phone,
  Sliders,
} from 'lucide-react';

/** Comprime el logo a PNG/JPEG liviano y nítido para impresión térmica rápida */
async function compressLogoFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 280;
        const maxH = 140;
        const scale = Math.min(1, maxW / img.width, maxH / img.height);
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('No se pudo procesar la imagen del logo.'));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error('Error leyendo el archivo.'));
    reader.readAsDataURL(file);
  });
}

export default function RecibosConfigPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<{ id: string; role: string; full_name: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<ReceiptBrandingSettings>(DEFAULT_RECEIPT_SETTINGS);
  const [tableExists, setTableExists] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [previewWidth, setPreviewWidth] = useState<PaperWidth>('58mm');
  const [printerModalOpen, setPrinterModalOpen] = useState(false);

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        router.replace('/login');
        return;
      }

      const { data: prof } = await supabase
        .from('profiles')
        .select('id, role, full_name')
        .eq('id', user.id)
        .single();

      if (!prof || !['super_admin', 'admin'].includes(prof.role)) {
        router.replace('/pos');
        return;
      }

      setProfile(prof);
      setPreviewWidth(loadPrinterSettings().paperWidth);

      const { settings, tableExists: exists } = await fetchReceiptSettings();
      setForm(settings);
      setTableExists(exists);
      setLoading(false);
    })();
  }, [router]);

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setNotice(null);
    try {
      const compressed = await compressLogoFile(file);
      setForm((prev) => ({ ...prev, logo_url: compressed }));
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error cargando logo',
      });
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    const res = await saveReceiptSettingsToDb(form, profile?.id);
    setSaving(false);
    if (!res.ok) {
      setNotice({
        type: 'err',
        text: `Guardado en este dispositivo, pero faltó Supabase (${res.error}). Ejecuta la migración 012 en Supabase SQL Editor.`,
      });
      return;
    }
    setTableExists(true);
    setNotice({
      type: 'ok',
      text: '✓ Diseño de recibos guardado y sincronizado para todos los cajeros del sistema.',
    });
  }

  async function handleTestPrint() {
    setTesting(true);
    setNotice(null);
    try {
      await saveReceiptSettingsToDb(form, profile?.id);
      await printTestTicket();
      setNotice({
        type: 'ok',
        text: '✓ Ticket de prueba enviado a la impresora.',
      });
    } catch (err) {
      setNotice({
        type: 'err',
        text: err instanceof Error ? err.message : 'Error imprimiendo muestra.',
      });
    } finally {
      setTesting(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-amber-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const sampleVerifyUrl = buildReceiptVerifyUrl('00000000-0000-0000-0000-000000000001', form);

  return (
    <SidebarLayout role={profile?.role} fullName={profile?.full_name}>
      <div className="p-3 sm:p-4 md:p-6 space-y-5 max-w-6xl w-full mx-auto">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-extrabold text-amber-400 flex items-center gap-2">
              <Receipt className="w-6 h-6 text-amber-500" />
              Gestión de Recibos y Facturas
            </h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Personaliza logo, NIT, dirección, teléfonos y código QR de validación de pago en todos los tickets
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setPrinterModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-bold text-slate-200"
            >
              <Sliders className="w-3.5 h-3.5 text-cyan-400" />
              Configurar Impresora ({previewWidth})
            </button>
            <button
              type="button"
              disabled={testing}
              onClick={handleTestPrint}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-600 text-xs font-bold text-amber-300 disabled:opacity-50"
            >
              {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
              Imprimir Muestra
            </button>
          </div>
        </div>

        {!tableExists && (
          <div className="bg-amber-950/40 border border-amber-500/40 rounded-xl p-3.5 text-xs text-amber-200 flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              La tabla <code>receipt_settings</code> aún no existe en Supabase. Ejecuta{' '}
              <code>supabase/migrations/012_receipt_settings_and_qr_verify.sql</code> en el SQL Editor para sincronizar estos datos en todos los dispositivos.
            </div>
          </div>
        )}

        {notice && (
          <div
            className={`rounded-xl px-4 py-3 text-xs font-semibold flex items-center gap-2 border ${
              notice.type === 'ok'
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
            }`}
          >
            {notice.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Formulario de configuración */}
          <form
            onSubmit={handleSave}
            className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4 shadow-xl"
          >
            {/* Logo */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-slate-300 block">
                Logo del Establecimiento (para cabecera del ticket)
              </label>
              <div className="flex flex-wrap items-center gap-3 bg-slate-950 border border-slate-800 rounded-xl p-3">
                <div className="w-24 h-14 rounded-lg bg-white border border-slate-700 flex items-center justify-center overflow-hidden shrink-0">
                  {form.logo_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={form.logo_url}
                      alt="Logo"
                      className="max-w-full max-h-full object-contain grayscale contrast-125"
                    />
                  ) : (
                    <span className="text-[10px] text-slate-400 font-bold">Sin logo</span>
                  )}
                </div>

                <div className="flex-1 min-w-[180px] space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <label className="cursor-pointer px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5">
                      <Upload className="w-3.5 h-3.5" />
                      Subir Logo
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleLogoUpload}
                        className="hidden"
                      />
                    </label>
                    {form.logo_url && (
                      <button
                        type="button"
                        onClick={() => setForm((prev) => ({ ...prev, logo_url: '' }))}
                        className="px-2.5 py-1.5 rounded-lg bg-rose-950/50 hover:bg-rose-950 border border-rose-500/30 text-rose-300 text-xs font-bold inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Quitar
                      </button>
                    )}
                  </div>
                  <input
                    type="url"
                    value={form.logo_url.startsWith('data:') ? '' : form.logo_url}
                    onChange={(e) => setForm((prev) => ({ ...prev, logo_url: e.target.value }))}
                    placeholder="O pega la URL pública del logo (https://...)"
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-[11px] text-slate-200 outline-none focus:border-amber-500"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Nombre del Negocio</label>
                <input
                  required
                  type="text"
                  value={form.business_name}
                  onChange={(e) => setForm((prev) => ({ ...prev, business_name: e.target.value }))}
                  placeholder="ALCALDE LIQUOR BAR"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Subtítulo / Eslogan</label>
                <input
                  type="text"
                  value={form.business_subtitle}
                  onChange={(e) => setForm((prev) => ({ ...prev, business_subtitle: e.target.value }))}
                  placeholder="Licorera y Barra — Sede Principal"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">NIT / RUT / Documento</label>
                <input
                  type="text"
                  value={form.nit}
                  onChange={(e) => setForm((prev) => ({ ...prev, nit: e.target.value }))}
                  placeholder="Ej: 901.234.567-8"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1 flex items-center gap-1">
                  <Phone className="w-3 h-3 text-slate-400" />
                  Teléfonos / WhatsApp
                </label>
                <input
                  type="text"
                  value={form.phones}
                  onChange={(e) => setForm((prev) => ({ ...prev, phones: e.target.value }))}
                  placeholder="Ej: 300 123 4567 · 604 555 0000"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1 flex items-center gap-1">
                <MapPin className="w-3 h-3 text-slate-400" />
                Dirección del Local
              </label>
              <input
                type="text"
                value={form.address}
                onChange={(e) => setForm((prev) => ({ ...prev, address: e.target.value }))}
                placeholder="Ej: Calle 10 # 45-20, Centro"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Mensaje de Despedida</label>
                <input
                  type="text"
                  value={form.footer_message}
                  onChange={(e) => setForm((prev) => ({ ...prev, footer_message: e.target.value }))}
                  placeholder="¡Gracias por su compra!"
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-300 block mb-1">Nota Legal (Pie de Ticket)</label>
                <input
                  type="text"
                  value={form.legal_note}
                  onChange={(e) => setForm((prev) => ({ ...prev, legal_note: e.target.value }))}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-slate-100 outline-none focus:border-amber-500"
                />
              </div>
            </div>

            {/* Bloque Código QR de Validación */}
            <div className="bg-slate-950 border border-cyan-500/30 rounded-xl p-3.5 space-y-2.5">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.show_qr}
                  onChange={(e) => setForm((prev) => ({ ...prev, show_qr: e.target.checked }))}
                  className="mt-0.5 w-4 h-4 accent-cyan-500 rounded shrink-0"
                />
                <div>
                  <span className="text-xs font-bold text-cyan-300 flex items-center gap-1.5">
                    <QrCode className="w-3.5 h-3.5" />
                    Incluir Código QR para validar estado de pago de la factura
                  </span>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Al escanear el QR del recibo con cualquier celular, muestra al instante si la factura está <strong>Pagada</strong>, <strong>Pendiente</strong> o <strong>Anulada</strong> y su detalle.
                  </p>
                </div>
              </label>

              {form.show_qr && (
                <div>
                  <label className="text-[11px] font-bold text-slate-400 block mb-1">
                    Dominio base del QR (dejar vacío para usar automático)
                  </label>
                  <input
                    type="url"
                    value={form.qr_base_url}
                    onChange={(e) => setForm((prev) => ({ ...prev, qr_base_url: e.target.value }))}
                    placeholder="https://el-alcalde-liquor-bar.vercel.app"
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-200 outline-none focus:border-cyan-500"
                  />
                </div>
              )}
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 text-xs font-black flex items-center gap-2 shadow-lg shadow-amber-500/20"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                Guardar Diseño de Recibo
              </button>
            </div>
          </form>

          {/* Vista Previa Térmica en Vivo */}
          <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                Vista Previa Térmica
              </p>
              <div className="flex items-center gap-1 bg-slate-950 border border-slate-800 rounded-lg p-0.5">
                {(['58mm', '80mm'] as PaperWidth[]).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setPreviewWidth(w)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all ${
                      previewWidth === w
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 flex justify-center overflow-x-auto">
              <div
                style={{ width: previewWidth === '58mm' ? '48mm' : '72mm' }}
                className="bg-white text-black font-mono text-[10.5px] leading-tight p-2.5 shadow-xl rounded-sm shrink-0"
              >
                <div className="text-center border-b border-dashed border-black pb-2 mb-2 space-y-0.5">
                  {form.logo_url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={form.logo_url}
                      alt="Logo"
                      className="max-h-12 max-w-[34mm] mx-auto object-contain grayscale contrast-125 mb-1"
                    />
                  )}
                  <div className="font-bold text-xs uppercase">{form.business_name || 'ALCALDE LIQUOR BAR'}</div>
                  {form.business_subtitle && <div className="text-[9.5px]">{form.business_subtitle}</div>}
                  {form.nit && <div className="text-[9.5px]">NIT: {form.nit}</div>}
                  {form.address && <div className="text-[9.5px]">{form.address}</div>}
                  {form.phones && <div className="text-[9.5px]">Tel: {form.phones}</div>}
                  <div className="border-t border-dashed border-black my-1.5" />
                  <div className="font-bold">FACTURA N°: 1025</div>
                  <div className="text-[9.5px]">{new Date().toLocaleString('es-CO')}</div>
                  <div className="text-[9.5px]">Atendió: Caja | Mesa 4</div>
                </div>

                <div className="border-b border-dashed border-black pb-1.5 mb-1.5 space-y-0.5 text-[10px]">
                  <div className="flex justify-between gap-1">
                    <span>2× Cerveza Aguila Light</span>
                    <span className="font-bold shrink-0">$10.000</span>
                  </div>
                  <div className="flex justify-between gap-1">
                    <span>1× Aguardiente 750ml</span>
                    <span className="font-bold shrink-0">$60.000</span>
                  </div>
                </div>

                <div className="space-y-0.5 text-[10px]">
                  <div className="flex justify-between">
                    <span>Subtotal:</span>
                    <span>$70.000</span>
                  </div>
                  <div className="flex justify-between font-bold text-xs border-t border-black pt-1 mt-1">
                    <span>TOTAL:</span>
                    <span>$70.000</span>
                  </div>
                </div>

                <div className="border-t border-dashed border-black pt-1.5 mt-1.5 text-[10px] flex justify-between">
                  <span>Pago:</span>
                  <span className="font-bold">EFECTIVO</span>
                </div>

                {form.show_qr && (
                  <div className="border-t border-dashed border-black pt-2 mt-2 text-center space-y-1">
                    <div className="inline-block p-1 bg-white">
                      <QRCodeSVG value={sampleVerifyUrl} size={76} level="M" />
                    </div>
                    <div className="text-[8.5px] font-bold">Escanea para validar pago</div>
                  </div>
                )}

                <div className="border-t border-dashed border-black pt-1.5 mt-2 text-center text-[9px] space-y-0.5">
                  <div className="font-bold">{form.footer_message || '¡Gracias por su compra!'}</div>
                  {form.legal_note && <div className="text-[8px]">{form.legal_note}</div>}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <PrinterSettingsModal
        open={printerModalOpen}
        onClose={() => setPrinterModalOpen(false)}
      />
    </SidebarLayout>
  );
}
