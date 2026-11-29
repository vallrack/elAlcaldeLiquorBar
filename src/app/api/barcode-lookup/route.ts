import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

interface OpenFoodFactsProduct {
  product_name_es?: string;
  product_name?: string;
  generic_name_es?: string;
  generic_name?: string;
  brands?: string;
  quantity?: string;
  serving_size?: string;
  product_quantity?: number | string;
  product_quantity_unit?: string;
  image_front_url?: string;
  image_url?: string;
  categories_tags?: string[];
  categories?: string;
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const barcode = searchParams.get('barcode')?.trim();

    if (!barcode) {
      return NextResponse.json({ error: 'Código de barras requerido' }, { status: 400 });
    }

    // Consulta con timeout de 3.5 segundos para no demorar la interfaz
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3500);

    try {
      const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'AlcaldeLiquorBar/1.0 (pos@alcaldeliquorbar.com)',
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        if (data.status === 1 && data.product) {
          const p: OpenFoodFactsProduct = data.product;

          // Extraer nombre comercial limpio
          let cleanName = p.product_name_es || p.product_name || p.generic_name_es || p.generic_name || '';
          if (p.brands && cleanName && !cleanName.toLowerCase().includes(p.brands.toLowerCase())) {
            cleanName = `${p.brands} ${cleanName}`.trim();
          } else if (!cleanName && p.brands) {
            cleanName = p.brands;
          }

          // Extraer presentación o mililitros
          let presentation = p.quantity || p.serving_size || '';
          if (!presentation && p.product_quantity) {
            presentation = `${p.product_quantity} ${p.product_quantity_unit || 'ml'}`.trim();
          }
          if (!presentation) {
            presentation = '750ml';
          }

          const brand = p.brands || null;
          const imageUrl = p.image_front_url || p.image_url || null;
          const categoryTag = p.categories_tags?.[0] || (typeof p.categories === 'string' ? p.categories.split(',')[0] : null);

          return NextResponse.json({
            found: true,
            barcode,
            name: cleanName || undefined,
            brand,
            presentation,
            imageUrl,
            category: categoryTag,
          });
        }
      }
    } catch {
      // Timeout o red fallida: se continúa devolviendo código limpio para llenado manual
    }

    return NextResponse.json({
      found: false,
      barcode,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error consultando código' },
      { status: 500 }
    );
  }
}
