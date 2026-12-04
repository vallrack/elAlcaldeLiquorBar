export type PaperWidth = '58mm' | '80mm';

export type PrintTransportMode =
  | 'auto'
  | 'browser'
  | 'serial'
  | 'bluetooth'
  | 'rawbt'
  | 'agent';

export type PrintFontDensity = 'compact' | 'normal';

export interface PrinterSettings {
  paperWidth: PaperWidth;
  transport: PrintTransportMode;
  agentUrl: string;
  serialBaudRate: number;
  fontDensity: PrintFontDensity;
  cutPaper: boolean;
  openDrawerOnCash: boolean;
  businessName: string;
  businessSubtitle: string;
}

const STORAGE_KEY = 'alb_printer_settings_v1';

export const DEFAULT_PRINTER_SETTINGS: PrinterSettings = {
  paperWidth: '58mm',
  transport: 'auto',
  agentUrl: '',
  serialBaudRate: 9600,
  fontDensity: 'normal',
  cutPaper: true,
  openDrawerOnCash: true,
  businessName: 'ALCALDE LIQUOR BAR',
  businessSubtitle: 'Licorera y Barra — Sede Principal',
};

export interface PaperMetrics {
  paperWidth: PaperWidth;
  paperMm: number;
  printableMm: number;
  columns: number;
  bodyFontPx: number;
  titleFontPx: number;
  smallFontPx: number;
  totalFontPx: number;
  itemNameSlice: number;
}

export function getPaperMetrics(
  paperWidth: PaperWidth,
  fontDensity: PrintFontDensity = 'normal'
): PaperMetrics {
  const compactOffset = fontDensity === 'compact' ? -1 : 0;
  if (paperWidth === '58mm') {
    return {
      paperWidth: '58mm',
      paperMm: 58,
      printableMm: 48,
      columns: 32,
      bodyFontPx: 10.5 + compactOffset,
      titleFontPx: 13.5 + compactOffset,
      smallFontPx: 9 + compactOffset,
      totalFontPx: 13 + compactOffset,
      itemNameSlice: 18,
    };
  }
  return {
    paperWidth: '80mm',
    paperMm: 80,
    printableMm: 72,
    columns: 48,
    bodyFontPx: 11.5 + compactOffset,
    titleFontPx: 15.5 + compactOffset,
    smallFontPx: 10 + compactOffset,
    totalFontPx: 15 + compactOffset,
    itemNameSlice: 28,
  };
}

export function loadPrinterSettings(): PrinterSettings {
  if (typeof window === 'undefined') return DEFAULT_PRINTER_SETTINGS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PRINTER_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<PrinterSettings>;
    return {
      ...DEFAULT_PRINTER_SETTINGS,
      ...parsed,
      paperWidth: parsed.paperWidth === '80mm' ? '80mm' : '58mm',
      fontDensity: parsed.fontDensity === 'compact' ? 'compact' : 'normal',
      serialBaudRate: Number(parsed.serialBaudRate) || 9600,
    };
  } catch {
    return DEFAULT_PRINTER_SETTINGS;
  }
}

export function savePrinterSettings(settings: PrinterSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent('alb-printer-settings-changed', { detail: settings }));
  } catch {
    // noop
  }
}
