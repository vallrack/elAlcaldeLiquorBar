import { supabase } from './supabaseClient';

export interface ReceiptBrandingSettings {
  business_name: string;
  business_subtitle: string;
  nit: string;
  address: string;
  phones: string;
  footer_message: string;
  legal_note: string;
  logo_url: string;
  show_qr: boolean;
  qr_base_url: string;
}

const STORAGE_KEY = 'alb_receipt_settings_v1';

export const DEFAULT_RECEIPT_SETTINGS: ReceiptBrandingSettings = {
  business_name: 'ALCALDE LIQUOR BAR',
  business_subtitle: 'Licorera y Barra — Sede Principal',
  nit: '',
  address: '',
  phones: '',
  footer_message: '¡Gracias por su compra!',
  legal_note: 'Prohibido el expendio de bebidas embriagantes a menores de edad — Ley 124 de 1994',
  logo_url: '',
  show_qr: true,
  qr_base_url: '',
};

export function loadCachedReceiptSettings(): ReceiptBrandingSettings {
  if (typeof window === 'undefined') return DEFAULT_RECEIPT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_RECEIPT_SETTINGS;
    return {
      ...DEFAULT_RECEIPT_SETTINGS,
      ...(JSON.parse(raw) as Partial<ReceiptBrandingSettings>),
    };
  } catch {
    return DEFAULT_RECEIPT_SETTINGS;
  }
}

export function saveCachedReceiptSettings(settings: ReceiptBrandingSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent('alb-receipt-settings-changed', { detail: settings }));
  } catch {
    // noop
  }
}

export async function fetchReceiptSettings(): Promise<{
  settings: ReceiptBrandingSettings;
  tableExists: boolean;
}> {
  const cached = loadCachedReceiptSettings();
  try {
    const { data, error } = await supabase
      .from('receipt_settings')
      .select(
        'business_name, business_subtitle, nit, address, phones, footer_message, legal_note, logo_url, show_qr, qr_base_url'
      )
      .eq('id', 1)
      .maybeSingle();

    if (error) {
      return { settings: cached, tableExists: false };
    }

    const merged: ReceiptBrandingSettings = {
      ...DEFAULT_RECEIPT_SETTINGS,
      ...(data ?? {}),
    };
    saveCachedReceiptSettings(merged);
    return { settings: merged, tableExists: true };
  } catch {
    return { settings: cached, tableExists: false };
  }
}

export async function saveReceiptSettingsToDb(
  settings: ReceiptBrandingSettings,
  userId?: string | null
): Promise<{ ok: boolean; error?: string }> {
  saveCachedReceiptSettings(settings);
  try {
    const { error } = await supabase.from('receipt_settings').upsert(
      {
        id: 1,
        business_name: settings.business_name.trim() || DEFAULT_RECEIPT_SETTINGS.business_name,
        business_subtitle: settings.business_subtitle.trim(),
        nit: settings.nit.trim(),
        address: settings.address.trim(),
        phones: settings.phones.trim(),
        footer_message: settings.footer_message.trim() || DEFAULT_RECEIPT_SETTINGS.footer_message,
        legal_note: settings.legal_note.trim(),
        logo_url: settings.logo_url.trim(),
        show_qr: Boolean(settings.show_qr),
        qr_base_url: settings.qr_base_url.trim(),
        updated_at: new Date().toISOString(),
        updated_by: userId ?? null,
      },
      { onConflict: 'id' }
    );
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Error guardando configuración' };
  }
}

export function buildReceiptVerifyUrl(
  saleId: string,
  settings: ReceiptBrandingSettings
): string {
  const customBase = settings.qr_base_url.trim().replace(/\/$/, '');
  const origin =
    customBase ||
    (typeof window !== 'undefined' && window.location.origin.startsWith('http')
      ? window.location.origin
      : 'https://el-alcalde-liquor-bar.vercel.app');
  return `${origin}/validar/${encodeURIComponent(saleId)}`;
}
