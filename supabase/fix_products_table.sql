-- =============================================================================
-- ASEGURAR COLUMNAS Y PERMISOS DE PRODUCTOS Y VENTAS EN SUPABASE
-- EJECUTAR EN: Supabase Dashboard → SQL Editor → New Query → Run
-- =============================================================================

-- 1. Agregar columna de imagen y propinas si no existen
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS barcode VARCHAR(64);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS presentation VARCHAR(50) DEFAULT '750ml';
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS sale_price NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS stock NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS stock_current NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS min_stock_alert NUMERIC(12, 2) DEFAULT 5.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_combo BOOLEAN DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT true;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;

ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(12, 2) DEFAULT 0.00;

-- 2. Asegurar políticas RLS para productos (lectura para todos, gestión para admin/super_admin)
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated read products" ON public.products;
DROP POLICY IF EXISTS "Admin manage products" ON public.products;
DROP POLICY IF EXISTS "products_select" ON public.products;
DROP POLICY IF EXISTS "products_all_admin" ON public.products;

-- Permitir a cualquier usuario autenticado ver el catálogo de productos
CREATE POLICY "products_select" ON public.products
  FOR SELECT TO authenticated
  USING (true);

-- Permitir a administradores y super_admin insertar, actualizar y borrar productos
CREATE POLICY "products_all_admin" ON public.products
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin')
        AND active = true
    )
  );

-- 3. Confirmar que la columna image_url existe
SELECT column_name, data_type 
FROM information_schema.columns 
WHERE table_name = 'products' AND column_name IN ('image_url', 'stock', 'stock_current');
