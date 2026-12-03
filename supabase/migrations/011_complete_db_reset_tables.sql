-- ============================================================================
-- MIGRACIÓN 011: Cobertura completa de tablas en reinicio selectivo de BD
-- ============================================================================
-- 1. Lista dinámicamente todas las tablas del schema `public` con su conteo
--    para que nunca falte ninguna tabla en el panel de Super Admin.
-- 2. Permite reiniciar también `role_permissions` (restaurando valores por
--    defecto) y `profiles` (eliminando usuarios excepto `super_admin`), además
--    de cualquier tabla extra personalizada en `public`, corrigiendo `expenses.session_id`.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.admin_list_public_tables()
RETURNS TABLE (
    table_name TEXT,
    row_count BIGINT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_role TEXT;
    v_rec RECORD;
    v_cnt BIGINT;
BEGIN
    IF v_uid IS NOT NULL THEN
        SELECT role::text INTO v_role FROM public.profiles WHERE id = v_uid AND active = true;
        IF v_role IS NULL OR v_role <> 'super_admin' THEN
            RAISE EXCEPTION 'Acceso denegado: solo el Super Admin puede listar tablas.';
        END IF;
    END IF;

    FOR v_rec IN
        SELECT tablename
        FROM pg_tables
        WHERE schemaname = 'public'
        ORDER BY tablename
    LOOP
        EXECUTE format('SELECT count(*)::bigint FROM public.%I', v_rec.tablename) INTO v_cnt;
        table_name := v_rec.tablename;
        row_count := COALESCE(v_cnt, 0);
        RETURN NEXT;
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_tables(
    p_tables TEXT[],
    p_reset_invoice_seq BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_name TEXT;
    v_uid UUID := auth.uid();
    v_clean TEXT[];
    v_cleared TEXT[] := ARRAY[]::TEXT[];
    v_extra TEXT;
    v_non_super_ids UUID[];
BEGIN
    IF v_uid IS NOT NULL THEN
        SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = v_uid AND active = true;
        IF v_role IS NULL OR v_role <> 'super_admin' THEN
            RAISE EXCEPTION 'Acceso denegado: solo el Super Admin puede reiniciar la base de datos.';
        END IF;
    END IF;

    IF p_tables IS NULL OR array_length(p_tables, 1) IS NULL THEN
        RAISE EXCEPTION 'Selecciona al menos una tabla para reiniciar.';
    END IF;

    -- Validar contra tablas reales existentes en el schema `public`
    SELECT ARRAY(
        SELECT DISTINCT t
        FROM unnest(p_tables) AS t
        WHERE EXISTS (
            SELECT 1 FROM pg_tables pg
            WHERE pg.schemaname = 'public' AND pg.tablename = t
        )
    ) INTO v_clean;

    IF array_length(v_clean, 1) IS NULL THEN
        RAISE EXCEPTION 'Ninguna tabla válida seleccionada.';
    END IF;

    -- 1. Tablas operativas en orden seguro de dependencias FK
    IF 'audit_logs' = ANY(v_clean) THEN
        DELETE FROM public.audit_logs;
        v_cleared := array_append(v_cleared, 'audit_logs');
    END IF;

    IF 'stock_movements' = ANY(v_clean) OR 'products' = ANY(v_clean) THEN
        IF to_regclass('public.stock_movements') IS NOT NULL THEN
            DELETE FROM public.stock_movements;
            IF 'stock_movements' = ANY(v_clean) THEN
                v_cleared := array_append(v_cleared, 'stock_movements');
            END IF;
        END IF;
    END IF;

    IF 'fiado_transactions' = ANY(v_clean) OR 'fiados' = ANY(v_clean) THEN
        IF to_regclass('public.fiado_transactions') IS NOT NULL THEN
            DELETE FROM public.fiado_transactions;
            IF 'fiado_transactions' = ANY(v_clean) THEN
                v_cleared := array_append(v_cleared, 'fiado_transactions');
            END IF;
        END IF;
    END IF;

    IF 'sale_items' = ANY(v_clean) OR 'sales' = ANY(v_clean) OR 'products' = ANY(v_clean) THEN
        IF to_regclass('public.sale_items') IS NOT NULL THEN
            DELETE FROM public.sale_items;
            IF 'sale_items' = ANY(v_clean) THEN
                v_cleared := array_append(v_cleared, 'sale_items');
            END IF;
        END IF;
    END IF;

    IF 'sales' = ANY(v_clean) THEN
        IF to_regclass('public.fiado_transactions') IS NOT NULL THEN
            UPDATE public.fiado_transactions SET sale_id = NULL WHERE sale_id IS NOT NULL;
        END IF;
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'merged_into_sale_id'
        ) THEN
            EXECUTE 'UPDATE public.sales SET merged_into_sale_id = NULL WHERE merged_into_sale_id IS NOT NULL';
        END IF;
        DELETE FROM public.sales;
        v_cleared := array_append(v_cleared, 'sales');
    END IF;

    IF 'fiados' = ANY(v_clean) THEN
        IF to_regclass('public.fiados') IS NOT NULL THEN
            DELETE FROM public.fiados;
            v_cleared := array_append(v_cleared, 'fiados');
        END IF;
    END IF;

    IF 'expenses' = ANY(v_clean) THEN
        IF to_regclass('public.expenses') IS NOT NULL THEN
            DELETE FROM public.expenses;
            v_cleared := array_append(v_cleared, 'expenses');
        END IF;
    END IF;

    IF 'cash_sessions' = ANY(v_clean) THEN
        IF to_regclass('public.sales') IS NOT NULL AND NOT ('sales' = ANY(v_clean)) THEN
            UPDATE public.sales SET cash_session_id = NULL WHERE cash_session_id IS NOT NULL;
        END IF;
        IF to_regclass('public.expenses') IS NOT NULL AND NOT ('expenses' = ANY(v_clean)) THEN
            IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'session_id'
            ) THEN
                EXECUTE 'UPDATE public.expenses SET session_id = NULL WHERE session_id IS NOT NULL';
            END IF;
            IF EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'cash_session_id'
            ) THEN
                EXECUTE 'UPDATE public.expenses SET cash_session_id = NULL WHERE cash_session_id IS NOT NULL';
            END IF;
        END IF;
        DELETE FROM public.cash_sessions;
        v_cleared := array_append(v_cleared, 'cash_sessions');
    END IF;

    -- 2. Catálogo y mesas
    IF 'combo_items' = ANY(v_clean) OR 'products' = ANY(v_clean) THEN
        IF to_regclass('public.combo_items') IS NOT NULL THEN
            DELETE FROM public.combo_items;
            IF 'combo_items' = ANY(v_clean) THEN
                v_cleared := array_append(v_cleared, 'combo_items');
            END IF;
        END IF;
    END IF;

    IF 'products' = ANY(v_clean) THEN
        DELETE FROM public.products;
        v_cleared := array_append(v_cleared, 'products');
    END IF;

    IF 'categories' = ANY(v_clean) THEN
        IF NOT ('products' = ANY(v_clean)) THEN
            UPDATE public.products SET category_id = NULL WHERE category_id IS NOT NULL;
        END IF;
        DELETE FROM public.categories;
        v_cleared := array_append(v_cleared, 'categories');
    END IF;

    IF 'tables' = ANY(v_clean) THEN
        IF to_regclass('public.tables') IS NOT NULL THEN
            DELETE FROM public.tables;
            v_cleared := array_append(v_cleared, 'tables');
        END IF;
    END IF;

    -- 3. Configuración, permisos y usuarios (preservando siempre super_admin)
    IF 'cash_settings' = ANY(v_clean) THEN
        IF to_regclass('public.cash_settings') IS NOT NULL THEN
            DELETE FROM public.cash_settings;
            v_cleared := array_append(v_cleared, 'cash_settings');
        END IF;
    END IF;

    IF 'role_permissions' = ANY(v_clean) THEN
        IF to_regclass('public.role_permissions') IS NOT NULL THEN
            DELETE FROM public.role_permissions;
            INSERT INTO public.role_permissions (role, permission_key, enabled) VALUES
              ('admin', 'pos', true),
              ('admin', 'pedidos', true),
              ('admin', 'inventario', true),
              ('admin', 'mesas', true),
              ('admin', 'caja', true),
              ('admin', 'fiados', true),
              ('admin', 'reportes', true),
              ('admin', 'reportes_financieros', true),
              ('admin', 'anular_facturas', true),
              ('admin', 'eliminar_facturas', true),
              ('admin', 'usuarios', true),
              ('admin', 'ver_ventas_meseros', true),
              ('cajero', 'pos', true),
              ('cajero', 'pedidos', true),
              ('cajero', 'inventario', true),
              ('cajero', 'mesas', true),
              ('cajero', 'caja', true),
              ('cajero', 'fiados', true),
              ('cajero', 'reportes', true),
              ('cajero', 'reportes_financieros', false),
              ('cajero', 'anular_facturas', true),
              ('cajero', 'eliminar_facturas', false),
              ('cajero', 'usuarios', false),
              ('cajero', 'ver_ventas_meseros', true),
              ('toma_pedidos', 'pos', false),
              ('toma_pedidos', 'pedidos', true),
              ('toma_pedidos', 'inventario', false),
              ('toma_pedidos', 'mesas', false),
              ('toma_pedidos', 'caja', false),
              ('toma_pedidos', 'fiados', false),
              ('toma_pedidos', 'reportes', false),
              ('toma_pedidos', 'reportes_financieros', false),
              ('toma_pedidos', 'anular_facturas', false),
              ('toma_pedidos', 'eliminar_facturas', false),
              ('toma_pedidos', 'usuarios', false),
              ('toma_pedidos', 'ver_ventas_meseros', false)
            ON CONFLICT (role, permission_key) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();
            v_cleared := array_append(v_cleared, 'role_permissions');
        END IF;
    END IF;

    IF 'profiles' = ANY(v_clean) THEN
        SELECT ARRAY(
            SELECT id FROM public.profiles WHERE role::text <> 'super_admin'
        ) INTO v_non_super_ids;

        IF v_non_super_ids IS NOT NULL AND array_length(v_non_super_ids, 1) > 0 THEN
            IF to_regclass('public.sale_items') IS NOT NULL AND EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'sale_items' AND column_name = 'waiter_id'
            ) THEN
                UPDATE public.sale_items SET waiter_id = NULL WHERE waiter_id = ANY(v_non_super_ids);
            END IF;
            IF to_regclass('public.sales') IS NOT NULL THEN
                UPDATE public.sales SET cashier_id = NULL WHERE cashier_id = ANY(v_non_super_ids);
                UPDATE public.sales SET waiter_id = NULL WHERE waiter_id = ANY(v_non_super_ids);
                UPDATE public.sales SET created_by = NULL WHERE created_by = ANY(v_non_super_ids);
            END IF;
            IF to_regclass('public.cash_sessions') IS NOT NULL THEN
                UPDATE public.cash_sessions SET cashier_id = NULL WHERE cashier_id = ANY(v_non_super_ids);
                UPDATE public.cash_sessions SET user_id = NULL WHERE user_id = ANY(v_non_super_ids);
            END IF;
            IF to_regclass('public.expenses') IS NOT NULL THEN
                UPDATE public.expenses SET cashier_id = NULL WHERE cashier_id = ANY(v_non_super_ids);
                IF EXISTS (
                    SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'expenses' AND column_name = 'user_id'
                ) THEN
                    EXECUTE 'UPDATE public.expenses SET user_id = NULL WHERE user_id = ANY($1)' USING v_non_super_ids;
                END IF;
            END IF;
            IF to_regclass('public.fiados') IS NOT NULL THEN
                UPDATE public.fiados SET created_by = NULL WHERE created_by = ANY(v_non_super_ids);
            END IF;
            IF to_regclass('public.fiado_transactions') IS NOT NULL THEN
                UPDATE public.fiado_transactions SET created_by = NULL WHERE created_by = ANY(v_non_super_ids);
            END IF;
            IF to_regclass('public.stock_movements') IS NOT NULL THEN
                UPDATE public.stock_movements SET user_id = NULL WHERE user_id = ANY(v_non_super_ids);
            END IF;
            IF to_regclass('public.audit_logs') IS NOT NULL THEN
                UPDATE public.audit_logs SET user_id = NULL WHERE user_id = ANY(v_non_super_ids);
            END IF;

            DELETE FROM public.profiles WHERE role::text <> 'super_admin';
        END IF;
        v_cleared := array_append(v_cleared, 'profiles');
    END IF;

    -- 4. Cualquier tabla adicional personalizada presente en `public`
    FOREACH v_extra IN ARRAY v_clean LOOP
        IF NOT (v_extra = ANY(ARRAY[
            'audit_logs', 'stock_movements', 'fiado_transactions', 'sale_items',
            'sales', 'fiados', 'expenses', 'cash_sessions', 'combo_items',
            'products', 'categories', 'tables', 'cash_settings', 'role_permissions', 'profiles'
        ])) THEN
            EXECUTE format('DELETE FROM public.%I', v_extra);
            v_cleared := array_append(v_cleared, v_extra);
        END IF;
    END LOOP;

    -- Reiniciar secuencias de factura si se limpió sales y se pidió reiniciar
    IF p_reset_invoice_seq AND 'sales' = ANY(v_clean) THEN
        IF EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'invoice_seq') THEN
            ALTER SEQUENCE public.invoice_seq RESTART WITH 1;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'sales_invoice_number_seq') THEN
            ALTER SEQUENCE public.sales_invoice_number_seq RESTART WITH 1;
        END IF;
    END IF;

    IF NOT ('audit_logs' = ANY(v_clean) AND array_length(v_clean, 1) = 1) THEN
        INSERT INTO public.audit_logs (user_id, action, entity, target_entity, details, reason)
        VALUES (
            v_uid,
            'DB_SELECTIVE_RESET',
            'system',
            'system',
            jsonb_build_object('tables', v_cleared, 'actor_name', COALESCE(v_name, 'Super Admin')),
            'Reinicio selectivo de tablas desde panel Super Admin'
        );
    END IF;

    RETURN jsonb_build_object('ok', true, 'cleared', v_cleared);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_list_public_tables() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_tables(TEXT[], BOOLEAN) TO authenticated;

NOTIFY pgrst, 'reload schema';
