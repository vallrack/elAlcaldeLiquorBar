-- ==============================================================================
-- LIMPIEZA DE DATOS DE PRUEBA — elAlcaldeLiquorBar
-- Borra todos los datos de prueba EXCEPTO:
--   • public.profiles  (usuarios del sistema)
--   • auth.users       (cuentas de autenticación)
-- Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ==============================================================================

-- Desactivar temporalmente triggers para evitar errores de auditoría en cascada
SET session_replication_role = replica;

-- ── 1. Logs de auditoría ──────────────────────────────────────────────────────
TRUNCATE TABLE public.audit_logs RESTART IDENTITY CASCADE;

-- ── 2. Movimientos de stock ───────────────────────────────────────────────────
TRUNCATE TABLE public.stock_movements RESTART IDENTITY CASCADE;

-- ── 3. Ítems de venta ─────────────────────────────────────────────────────────
TRUNCATE TABLE public.sale_items RESTART IDENTITY CASCADE;

-- ── 4. Ventas / Comandas ──────────────────────────────────────────────────────
TRUNCATE TABLE public.sales RESTART IDENTITY CASCADE;

-- ── 5. Gastos ─────────────────────────────────────────────────────────────────
TRUNCATE TABLE public.expenses RESTART IDENTITY CASCADE;

-- ── 6. Turnos de caja (cash sessions) ────────────────────────────────────────
TRUNCATE TABLE public.cash_sessions RESTART IDENTITY CASCADE;

-- ── 7. Transacciones de fiado ─────────────────────────────────────────────────
TRUNCATE TABLE public.fiado_transactions RESTART IDENTITY CASCADE;

-- ── 8. Fiados ─────────────────────────────────────────────────────────────────
TRUNCATE TABLE public.fiados RESTART IDENTITY CASCADE;

-- ── 9. Componentes de combos ──────────────────────────────────────────────────
TRUNCATE TABLE public.combo_items RESTART IDENTITY CASCADE;

-- ── 10. Productos ─────────────────────────────────────────────────────────────
TRUNCATE TABLE public.products RESTART IDENTITY CASCADE;

-- ── 11. Categorías ────────────────────────────────────────────────────────────
TRUNCATE TABLE public.categories RESTART IDENTITY CASCADE;

-- ── 12. Mesas ─────────────────────────────────────────────────────────────────
TRUNCATE TABLE public.tables RESTART IDENTITY CASCADE;

-- ── 13. Restaurar secuencia de facturas ───────────────────────────────────────
ALTER SEQUENCE IF EXISTS public.invoice_seq RESTART WITH 1;

-- Reactivar triggers
SET session_replication_role = DEFAULT;

-- ── Verificación final ────────────────────────────────────────────────────────
SELECT
  'profiles'          AS tabla, COUNT(*) AS registros FROM public.profiles
UNION ALL SELECT 'categories',    COUNT(*) FROM public.categories
UNION ALL SELECT 'products',      COUNT(*) FROM public.products
UNION ALL SELECT 'tables',        COUNT(*) FROM public.tables
UNION ALL SELECT 'sales',         COUNT(*) FROM public.sales
UNION ALL SELECT 'sale_items',    COUNT(*) FROM public.sale_items
UNION ALL SELECT 'cash_sessions', COUNT(*) FROM public.cash_sessions
UNION ALL SELECT 'fiados',        COUNT(*) FROM public.fiados
UNION ALL SELECT 'expenses',      COUNT(*) FROM public.expenses
UNION ALL SELECT 'audit_logs',    COUNT(*) FROM public.audit_logs
ORDER BY tabla;
