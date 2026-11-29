export interface ScannableProduct {
  id: string;
  barcode: string | null;
  name: string;
  presentation: string | null;
  sale_price: number;
  stock: number;
  is_combo: boolean;
  image_url?: string | null;
  category_name?: string;
}

export interface ParsedScanResult {
  raw: string;
  product: ScannableProduct | null;
  qrPrice?: number;
  qrName?: string;
  qrPresentation?: string;
}

/**
 * Construye el payload QR compacto para etiquetas de producto.
 */
export function buildProductQrValue(p: {
  id: string;
  barcode?: string | null;
  name: string;
  sale_price: number;
}): string {
  return JSON.stringify({
    id: p.id,
    b: p.barcode ?? undefined,
    n: p.name,
    p: p.sale_price,
  });
}

/**
 * Interpreta un código de barras o QR escaneado (texto plano, URL o JSON con info del producto)
 * y lo empareja con el catálogo activo.
 */
export function parseScannedCode<T extends ScannableProduct>(
  rawText: string,
  products: T[]
): {
  raw: string;
  product: T | null;
  qrPrice?: number;
  qrName?: string;
  qrPresentation?: string;
} {
  const raw = rawText.trim();
  if (!raw) return { raw, product: null };

  // 1. Intentar JSON en QR
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const idVal = typeof obj.id === 'string' ? obj.id : undefined;
      const barVal =
        typeof obj.barcode === 'string'
          ? obj.barcode
          : typeof obj.b === 'string'
          ? obj.b
          : typeof obj.code === 'string'
          ? obj.code
          : undefined;
      const priceVal =
        typeof obj.price === 'number'
          ? obj.price
          : typeof obj.p === 'number'
          ? obj.p
          : typeof obj.sale_price === 'number'
          ? obj.sale_price
          : undefined;
      const nameVal =
        typeof obj.name === 'string'
          ? obj.name
          : typeof obj.n === 'string'
          ? obj.n
          : undefined;
      const presVal =
        typeof obj.presentation === 'string' ? obj.presentation : undefined;

      const hit =
        (idVal && products.find((p) => p.id === idVal)) ||
        (barVal && products.find((p) => p.barcode === barVal)) ||
        (nameVal && products.find((p) => p.name.toLowerCase() === nameVal.toLowerCase())) ||
        null;

      return {
        raw,
        product: hit,
        qrPrice: priceVal,
        qrName: nameVal,
        qrPresentation: presVal,
      };
    } catch {
      // Continuar con parseo plano
    }
  }

  // 2. URL / Deep link (ej: https://.../producto/7702004001)
  let lookup = raw;
  if (raw.includes('://')) {
    const parts = raw.split('/').filter(Boolean);
    lookup = parts[parts.length - 1] ?? raw;
  }

  const found =
    products.find((p) => p.barcode === lookup || p.id === lookup) ??
    products.find((p) => p.barcode === raw || p.id === raw) ??
    null;

  return { raw, product: found };
}
