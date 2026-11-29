-- ==============================================================================
-- LIMPIEZA DE DATOS DE PRUEBA — elAlcaldeLiquorBar
-- Borra todos los datos de prueba EXCEPTO:
--   • public.profiles  (usuarios del sistema)
--   • auth.users       (cuentas de autenticación)
-- 100% seguro e idempotente: no falla si alguna tabla aún no ha sido creada.
-- Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ==============================================================================

CREATE TEMP TABLE IF NOT EXISTS temp_clean_counts (
  tabla TEXT,
  registros BIGINT
);
TRUNCATE TABLE temp_clean_counts;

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
    'public.fiados',
    'public.combo_items',
    'public.products',
    'public.categories',
    'public.tables'
  ];
  tables_to_check TEXT[] := ARRAY[
    'public.profiles',
    'public.categories',
    'public.products',
    'public.tables',
    'public.sales',
    'public.sale_items',
    'public.cash_sessions',
    'public.fiados',
    'public.expenses',
    'public.audit_logs'
  ];
BEGIN
  -- Desactivar triggers temporalmente para evitar ejecuciones en cascada
  SET session_replication_role = replica;

  FOREACH t IN ARRAY tables_to_clean LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = split_part(t, '.', 1)
        AND table_name   = split_part(t, '.', 2)
    ) THEN
      EXECUTE format('TRUNCATE TABLE %s RESTART IDENTITY CASCADE', t);
      RAISE NOTICE 'Limpiada: %', t;
    ELSE
      RAISE NOTICE 'Omitida (no existe aun): %', t;
    END IF;
  END LOOP;

  -- Restaurar secuencia de facturas si existe
  IF EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'invoice_seq') THEN
    ALTER SEQUENCE public.invoice_seq RESTART WITH 1;
    RAISE NOTICE 'Secuencia invoice_seq reiniciada a 1';
  END IF;

  -- Reactivar triggers
  SET session_replication_role = DEFAULT;

  -- Contar registros de las tablas para el reporte seguro
  FOREACH t IN ARRAY tables_to_check LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = split_part(t, '.', 1)
        AND table_name   = split_part(t, '.', 2)
    ) THEN
      EXECUTE format('SELECT COUNT(*) FROM %s', t) INTO cnt;
      INSERT INTO temp_clean_counts VALUES (split_part(t, '.', 2), cnt);
    ELSE
      INSERT INTO temp_clean_counts VALUES (split_part(t, '.', 2) || ' (no creada)', 0);
    END IF;
  END LOOP;

  RAISE NOTICE '✅ Limpieza completada';
END $$;

-- ── Verificación final ────────────────────────────────────────────────────────
SELECT tabla, registros FROM temp_clean_counts ORDER BY tabla;
