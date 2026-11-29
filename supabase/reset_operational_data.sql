-- ==============================================================================
-- REINICIO DE DATOS OPERACIONALES — ALCALDE LIQUOR BAR (LISTO PARA PRODUCCIÓN)
-- ==============================================================================
-- CONSERVA INTACTOS:
--   ✓ public.profiles        (usuarios y roles existentes)
--   ✓ public.products        (catálogo de productos ya configurados)
--   ✓ public.combo_items     (recetas y componentes de combos)
--   ✓ public.categories      (categorías de productos)
--   ✓ public.tables          (mesas configuradas)
--   ✓ public.cash_settings   (configuración de caja)
--
-- BORRA Y REINICIA A CERO:
--   ✗ public.sales & sale_items (ventas, comandas y facturas)
--   ✗ public.cash_sessions      (turnos y arqueos de caja)
--   ✗ public.expenses           (gastos y egresos)
--   ✗ public.fiados & fiado_transactions (deudas y abonos)
--   ✗ public.stock_movements    (historial de movimientos de inventario)
--   ✗ public.audit_logs         (registros de auditoría)
--   ✗ Reinicia la numeración de facturas a 1 (invoice_seq)
-- ==============================================================================

CREATE TEMP TABLE IF NOT EXISTS temp_reset_counts (
  tabla TEXT,
  registros BIGINT
);
TRUNCATE TABLE temp_reset_counts;

DO $$
DECLARE
  t TEXT;
  cnt BIGINT;
  tables_to_clean TEXT[] := ARRAY[
    'public.audit_logs',
    'public.stock_movements',
    'public.sale_items',
    'public.sales',
    'public.expenses',
    'public.cash_sessions',
    'public.fiado_transactions',
    'public.fiados'
  ];
  tables_to_verify TEXT[] := ARRAY[
    'public.profiles',
    'public.categories',
    'public.products',
    'public.combo_items',
    'public.tables',
    'public.sales',
    'public.sale_items',
    'public.cash_sessions',
    'public.fiados',
    'public.expenses',
    'public.stock_movements',
    'public.audit_logs'
  ];
BEGIN
  -- Desactivar triggers y FK temporalmente
  SET session_replication_role = replica;

  -- Truncar únicamente tablas operativas
  FOREACH t IN ARRAY tables_to_clean LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = split_part(t, '.', 1)
        AND table_name   = split_part(t, '.', 2)
    ) THEN
      EXECUTE format('TRUNCATE TABLE %s RESTART IDENTITY CASCADE', t);
      RAISE NOTICE 'Tabla limpia: %', t;
    END IF;
  END LOOP;

  -- Reiniciar secuencias de facturas a 1
  IF EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'invoice_seq') THEN
    ALTER SEQUENCE public.invoice_seq RESTART WITH 1;
    RAISE NOTICE 'Secuencia invoice_seq reiniciada a 1';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'sales_invoice_number_seq') THEN
    ALTER SEQUENCE public.sales_invoice_number_seq RESTART WITH 1;
    RAISE NOTICE 'Secuencia sales_invoice_number_seq reiniciada a 1';
  END IF;

  -- Reactivar triggers y FK
  SET session_replication_role = DEFAULT;

  -- Conteo de verificación
  FOREACH t IN ARRAY tables_to_verify LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = split_part(t, '.', 1)
        AND table_name   = split_part(t, '.', 2)
    ) THEN
      EXECUTE format('SELECT COUNT(*) FROM %s', t) INTO cnt;
      INSERT INTO temp_reset_counts VALUES (split_part(t, '.', 2), cnt);
    END IF;
  END LOOP;

  RAISE NOTICE '✅ Base de datos reiniciada para producción con éxito.';
END $$;

-- Mostrar el estado actual de cada tabla
SELECT 
  tabla, 
  registros,
  CASE 
    WHEN tabla IN ('profiles', 'categories', 'products', 'combo_items', 'tables') THEN 'PRESERVADA (Catálogo/Usuarios)'
    ELSE 'LIMPIA (Listo para estrenar en 0)'
  END AS estado
FROM temp_reset_counts 
ORDER BY 
  CASE 
    WHEN tabla IN ('profiles', 'categories', 'products', 'combo_items', 'tables') THEN 1 
    ELSE 2 
  END, 
  tabla;
