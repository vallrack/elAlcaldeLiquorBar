import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';

// ─── Catálogo local de licores y bebidas colombianas más comunes ─────────────
// Incluye los principales productos que NO están en bases de datos abiertas
const COLOMBIAN_PRODUCTS: Record<string, { name: string; presentation: string; brand: string; category: string }> = {
  // Aguardiente Antioqueño
  '7702049001675': { name: 'Aguardiente Antioqueño Verde', presentation: '1050ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001682': { name: 'Aguardiente Antioqueño Verde', presentation: '375ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001699': { name: 'Aguardiente Antioqueño Verde', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001637': { name: 'Aguardiente Antioqueño Tapa Roja', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001644': { name: 'Aguardiente Antioqueño Tapa Roja', presentation: '375ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001651': { name: 'Aguardiente Antioqueño Tapa Azul', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001668': { name: 'Aguardiente Antioqueño Tapa Azul', presentation: '375ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001613': { name: 'Aguardiente Antioqueño Sin Azúcar', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  '7702049001620': { name: 'Aguardiente Antioqueño Sin Azúcar', presentation: '375ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  // Ron Medellín
  '7702049002801': { name: 'Ron Medellín Extra Añejo', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Ron' },
  '7702049002818': { name: 'Ron Medellín 8 Años', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Ron' },
  '7702049002825': { name: 'Ron Medellín 3 Años', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Ron' },
  // Club Colombia
  '7702003800107': { name: 'Cerveza Club Colombia Dorada', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  '7702003800114': { name: 'Cerveza Club Colombia Roja', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  '7702003800121': { name: 'Cerveza Club Colombia Negra', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  // Águila
  '7702003200103': { name: 'Cerveza Águila', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  '7702003200110': { name: 'Cerveza Águila Light', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  '7702003200127': { name: 'Cerveza Águila', presentation: '750ml', brand: 'Bavaria', category: 'Cerveza' },
  // Poker
  '7702003600107': { name: 'Cerveza Poker', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  '7702003600114': { name: 'Cerveza Poker', presentation: '750ml', brand: 'Bavaria', category: 'Cerveza' },
  // Costeña
  '7702003400105': { name: 'Cerveza Costeña', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  // Costeñita
  '7702003400112': { name: 'Cerveza Costeña', presentation: '250ml', brand: 'Bavaria', category: 'Cerveza' },
  // Costena botella
  '7702003400150': { name: 'Cerveza Costeña', presentation: '750ml', brand: 'Bavaria', category: 'Cerveza' },
  // Pilsen
  '7702003500109': { name: 'Cerveza Pilsen', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  // Redd's
  '7702003700103': { name: "Cerveza Redd's Manzana", presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' },
  // Sol
  '7501022293706': { name: 'Cerveza Sol', presentation: '330ml', brand: 'Heineken', category: 'Cerveza' },
  // Whisky Buchanan's
  '5000281037898': { name: "Whisky Buchanan's Deluxe 12 Años", presentation: '750ml', brand: "Buchanan's", category: 'Whisky' },
  '5000281037904': { name: "Whisky Buchanan's Red Seal", presentation: '750ml', brand: "Buchanan's", category: 'Whisky' },
  // Old Parr
  '5000281022009': { name: 'Whisky Old Parr 12 Años', presentation: '750ml', brand: 'Old Parr', category: 'Whisky' },
  // Old Parr 18
  '5000281022016': { name: 'Whisky Old Parr 18 Años', presentation: '750ml', brand: 'Old Parr', category: 'Whisky' },
  // Jack Daniels
  '5099873003480': { name: "Jack Daniel's Tennessee Whiskey", presentation: '750ml', brand: "Jack Daniel's", category: 'Whisky' },
  // Tres Esquinas
  '7702049003808': { name: 'Aguardiente Tres Esquinas', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' },
  // Nectar
  '7702049005109': { name: 'Aguardiente Néctar Rojo', presentation: '750ml', brand: 'Industria Licorera de Caldas', category: 'Aguardiente' },
  '7702049005116': { name: 'Aguardiente Néctar Azul', presentation: '750ml', brand: 'Industria Licorera de Caldas', category: 'Aguardiente' },
  // Aguardiente Cristal
  '7702049004102': { name: 'Aguardiente Cristal', presentation: '750ml', brand: 'Industria de Licores del Valle', category: 'Aguardiente' },
  // Vuelta Criollo
  '7702049006106': { name: 'Aguardiente Vuelta Criollo', presentation: '750ml', brand: 'Destilería Colombiana', category: 'Aguardiente' },
  // Pony Malta
  '7702003900108': { name: 'Pony Malta', presentation: '330ml', brand: 'Bavaria', category: 'Malta' },
  // Coca-Cola comunes
  '7421120015001': { name: 'Coca-Cola', presentation: '400ml', brand: 'Coca-Cola', category: 'Gaseosa' },
  '7421120015002': { name: 'Coca-Cola', presentation: '1500ml', brand: 'Coca-Cola', category: 'Gaseosa' },
  // Red Bull
  '9002490100070': { name: 'Red Bull Energy Drink', presentation: '250ml', brand: 'Red Bull', category: 'Energizante' },
  '9002490100087': { name: 'Red Bull Sugar Free', presentation: '250ml', brand: 'Red Bull', category: 'Energizante' },
  // Monster
  '5099873004432': { name: 'Monster Energy Original', presentation: '473ml', brand: 'Monster', category: 'Energizante' },
  // Aguardiente Antioqueño prefijos genéricos (detectar por prefijo)
};

// Detectar por prefijo del código para marcas colombianas comunes
function detectByPrefix(barcode: string): { name: string; presentation: string; brand: string; category: string } | null {
  // Aguardiente Antioqueño - prefijo 770204900
  if (barcode.startsWith('770204900')) {
    return { name: 'Aguardiente Antioqueño', presentation: '750ml', brand: 'Fábrica de Licores de Antioquia', category: 'Aguardiente' };
  }
  // Bavaria cervezas - prefijo 7702003
  if (barcode.startsWith('77020032')) return { name: 'Cerveza Águila', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' };
  if (barcode.startsWith('77020034')) return { name: 'Cerveza Costeña', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' };
  if (barcode.startsWith('77020035')) return { name: 'Cerveza Pilsen', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' };
  if (barcode.startsWith('77020036')) return { name: 'Cerveza Poker', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' };
  if (barcode.startsWith('77020038')) return { name: 'Cerveza Club Colombia', presentation: '330ml', brand: 'Bavaria', category: 'Cerveza' };
  return null;
}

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

    // 1. Buscar primero en el catálogo local colombiano (sin latencia)
    const localHit = COLOMBIAN_PRODUCTS[barcode] ?? detectByPrefix(barcode);
    if (localHit) {
      return NextResponse.json({
        found: true,
        barcode,
        name: localHit.name,
        brand: localHit.brand,
        presentation: localHit.presentation,
        imageUrl: null,
        category: localHit.category,
        source: 'local',
      });
    }

    // 2. Consultar Open Food Facts (timeout 4s)
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 4000);

    try {
      const res = await fetch(
        `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`,
        {
          headers: {
            'User-Agent': 'AlcaldeLiquorBar/1.0 (soporte@alcaldeliquorbar.com)',
            Accept: 'application/json',
          },
          signal: controller.signal,
        }
      );

      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json();
        if (data.status === 1 && data.product) {
          const p: OpenFoodFactsProduct = data.product;

          let cleanName =
            p.product_name_es || p.product_name || p.generic_name_es || p.generic_name || '';
          if (p.brands && cleanName && !cleanName.toLowerCase().includes(p.brands.toLowerCase())) {
            cleanName = `${p.brands} ${cleanName}`.trim();
          } else if (!cleanName && p.brands) {
            cleanName = p.brands;
          }

          let presentation = p.quantity || p.serving_size || '';
          if (!presentation && p.product_quantity) {
            presentation = `${p.product_quantity} ${p.product_quantity_unit || 'ml'}`.trim();
          }
          if (!presentation) presentation = '750ml';

          const brand = p.brands || null;
          const imageUrl = p.image_front_url || p.image_url || null;
          const categoryTag =
            p.categories_tags?.[0] ||
            (typeof p.categories === 'string' ? p.categories.split(',')[0] : null);

          return NextResponse.json({
            found: true,
            barcode,
            name: cleanName || undefined,
            brand,
            presentation,
            imageUrl,
            category: categoryTag,
            source: 'openfoodfacts',
          });
        }
      }
    } catch {
      // Timeout o red fallida
    }

    // 3. Intentar Open Beauty Facts (cosméticos/bebidas alternativas)
    const controller2 = new AbortController();
    const timeoutId2 = setTimeout(() => controller2.abort(), 3000);
    try {
      const res2 = await fetch(
        `https://world.openbeautyfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json`,
        {
          headers: { 'User-Agent': 'AlcaldeLiquorBar/1.0', Accept: 'application/json' },
          signal: controller2.signal,
        }
      );
      clearTimeout(timeoutId2);

      if (res2.ok) {
        const data2 = await res2.json();
        if (data2.status === 1 && data2.product?.product_name) {
          const p2 = data2.product;
          return NextResponse.json({
            found: true,
            barcode,
            name: p2.product_name_es || p2.product_name || '',
            brand: p2.brands || null,
            presentation: p2.quantity || '750ml',
            imageUrl: p2.image_front_url || null,
            category: null,
            source: 'openbeautyfacts',
          });
        }
      }
    } catch {
      // noop
    }

    // 4. No encontrado en ninguna fuente - devolver el código para llenado manual
    return NextResponse.json({ found: false, barcode });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Error consultando código' },
      { status: 500 }
    );
  }
}
