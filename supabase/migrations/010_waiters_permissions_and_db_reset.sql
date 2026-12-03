-- ==============================================================================
-- MIGRACIÓN 010: ATRIBUCIÓN DE MESEROS POR ÍTEM, PERMISOS CONFIGURABLES Y REINICIO SELECTIVO DE BD
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ==============================================================================

-- ── 1. Atribución de mesero por ítem (para mesas atendidas por 2 o 3 meseros) ─
ALTER TABLE public.sale_items
  ADD COLUMN IF NOT EXISTS waiter_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS merged_into_sale_id UUID REFERENCES public.sales(id) ON DELETE SET NULL;

-- Backfill de waiter_id en ítems existentes usando la orden padre
UPDATE public.sale_items si
SET waiter_id = COALESCE(s.waiter_id, s.created_by)
FROM public.sales s
WHERE si.sale_id = s.id
  AND si.waiter_id IS NULL
  AND COALESCE(s.waiter_id, s.created_by) IS NOT NULL;

-- ── 2. Actualizar create_order para guardar waiter_id también en sale_items ────
DROP FUNCTION IF EXISTS public.create_order(UUID, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.create_order(UUID, TEXT, JSONB, NUMERIC);

CREATE OR REPLACE FUNCTION public.create_order(
    p_idempotency_key UUID,
    p_table_or_reference TEXT,
    p_items JSONB,
    p_tip NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_existing_id UUID;
    v_sale_id UUID;
    v_invoice_num INT;
    v_item RECORD;
    v_comp RECORD;
    v_prod RECORD;
    v_subtotal NUMERIC(12, 2) := 0;
    v_unit_price NUMERIC(12, 2);
    v_line_sub NUMERIC(12, 2);
    v_tip NUMERIC(12, 2) := GREATEST(0, COALESCE(p_tip, 0));
    v_before NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
    v_actor_id UUID := auth.uid();
    v_waiter_id UUID;
BEGIN
    SELECT id INTO v_existing_id FROM public.sales WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

    v_waiter_id := COALESCE(
        v_actor_id,
        (SELECT id FROM public.profiles WHERE role::text IN ('toma_pedidos', 'mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)
    );

    INSERT INTO public.sales (
        idempotency_key,
        table_or_reference,
        waiter_id,
        created_by,
        status,
        tip_amount,
        stock_deducted
    )
    VALUES (
        p_idempotency_key,
        COALESCE(p_table_or_reference, 'Mostrador'),
        v_waiter_id,
        v_waiter_id,
        'pendiente',
        v_tip,
        true
    )
    RETURNING id, invoice_number INTO v_sale_id, v_invoice_num;

    FOR v_item IN SELECT * FROM jsonb_to_recordset(p_items) AS (product_id UUID, quantity NUMERIC, unit_price NUMERIC) LOOP
        SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id AND active = true;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Producto no encontrado o inactivo: %', v_item.product_id;
        END IF;

        v_unit_price := CASE WHEN v_item.unit_price IS NOT NULL AND v_item.unit_price >= 0 THEN v_item.unit_price ELSE v_prod.sale_price END;
        v_line_sub := v_unit_price * v_item.quantity;
        v_subtotal := v_subtotal + v_line_sub;

        INSERT INTO public.sale_items (sale_id, product_id, quantity, unit_cost, unit_price, subtotal, waiter_id)
        VALUES (v_sale_id, v_prod.id, v_item.quantity, v_prod.cost_price, v_unit_price, v_line_sub, v_waiter_id);

        IF COALESCE(v_prod.is_combo, false) THEN
            FOR v_comp IN
                SELECT ci.component_product_id, ci.quantity_deducted, p2.stock
                FROM public.combo_items ci
                JOIN public.products p2 ON p2.id = ci.component_product_id
                WHERE ci.parent_combo_id = v_prod.id
                FOR UPDATE OF p2
            LOOP
                v_before := COALESCE(v_comp.stock, 0);
                v_after := v_before - (v_item.quantity * v_comp.quantity_deducted);
                UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_comp.component_product_id;

                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_comp.component_product_id, 'sale', -(v_item.quantity * v_comp.quantity_deducted), v_before, v_after,
                        format('Comanda #%s - Combo %s', v_invoice_num, v_prod.name), v_sale_id, v_actor_id);
            END LOOP;
        ELSE
            SELECT COALESCE(stock, 0) INTO v_before FROM public.products WHERE id = v_prod.id FOR UPDATE;
            v_after := v_before - v_item.quantity;
            UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_prod.id;

            INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
            VALUES (v_prod.id, 'sale', -v_item.quantity, v_before, v_after,
                    format('Comanda #%s - %s', v_invoice_num, v_prod.name), v_sale_id, v_actor_id);
        END IF;
    END LOOP;

    UPDATE public.sales
    SET subtotal = v_subtotal,
        tip_amount = v_tip,
        total = v_subtotal + v_tip
    WHERE id = v_sale_id;

    RETURN jsonb_build_object(
        'sale_id', v_sale_id,
        'invoice_number', v_invoice_num,
        'subtotal', v_subtotal,
        'tip_amount', v_tip
    );
END;
$$;

-- ── 3. Actualizar merge_and_complete_sales conservando waiter_id por ítem ────
DROP FUNCTION IF EXISTS public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC, NUMERIC);

CREATE OR REPLACE FUNCTION public.merge_and_complete_sales(
    p_sale_ids UUID[],
    p_cash_session_id UUID,
    p_payment_method TEXT,
    p_cash_received NUMERIC DEFAULT NULL,
    p_discount NUMERIC DEFAULT 0,
    p_tip NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_primary_id UUID;
    v_other_id UUID;
    v_new_subtotal NUMERIC(12, 2);
    v_sum_tips NUMERIC(12, 2) := 0;
BEGIN
    IF array_length(p_sale_ids, 1) IS NULL OR array_length(p_sale_ids, 1) = 0 THEN
        RAISE EXCEPTION 'No hay comandas para cobrar';
    END IF;

    v_primary_id := p_sale_ids[1];

    -- Asegurar que los ítems de la orden primaria tengan waiter_id
    UPDATE public.sale_items si
    SET waiter_id = COALESCE(si.waiter_id, s.waiter_id, s.created_by)
    FROM public.sales s
    WHERE si.sale_id = v_primary_id AND s.id = v_primary_id AND si.waiter_id IS NULL;

    SELECT COALESCE(tip_amount, 0) INTO v_sum_tips FROM public.sales WHERE id = v_primary_id;

    IF array_length(p_sale_ids, 1) > 1 THEN
        FOREACH v_other_id IN ARRAY p_sale_ids[2:] LOOP
            IF NOT EXISTS (SELECT 1 FROM public.sales WHERE id = v_other_id AND status::text = 'pendiente') THEN
                RAISE EXCEPTION 'Una de las comandas ya fue cobrada o anulada';
            END IF;

            -- Asegurar waiter_id en ítems de la otra comanda antes de moverlos
            UPDATE public.sale_items si
            SET waiter_id = COALESCE(si.waiter_id, s.waiter_id, s.created_by)
            FROM public.sales s
            WHERE si.sale_id = v_other_id AND s.id = v_other_id AND si.waiter_id IS NULL;

            SELECT v_sum_tips + COALESCE(tip_amount, 0) INTO v_sum_tips FROM public.sales WHERE id = v_other_id;

            -- Mover ítems conservando el waiter_id individual de cada mesero
            UPDATE public.sale_items SET sale_id = v_primary_id WHERE sale_id = v_other_id;

            -- Marcar comanda absorbida con referencia a la factura unificada
            UPDATE public.sales
            SET status = 'anulada',
                total = 0,
                subtotal = 0,
                tip_amount = 0,
                merged_into_sale_id = v_primary_id
            WHERE id = v_other_id;
        END LOOP;

        SELECT COALESCE(SUM(subtotal), 0) INTO v_new_subtotal FROM public.sale_items WHERE sale_id = v_primary_id;
        UPDATE public.sales
        SET subtotal = v_new_subtotal,
            tip_amount = v_sum_tips,
            total = v_new_subtotal + v_sum_tips,
            stock_deducted = true
        WHERE id = v_primary_id;
    END IF;

    RETURN public.complete_sale(v_primary_id, p_cash_session_id, p_payment_method, p_cash_received, p_discount, COALESCE(p_tip, v_sum_tips));
END;
$$;

-- ── 4. Tabla de Permisos Configurables por Rol (Super Admin) ───────────────────
CREATE TABLE IF NOT EXISTS public.role_permissions (
    role TEXT NOT NULL,
    permission_key TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT true,
    updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()),
    PRIMARY KEY (role, permission_key)
);

ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "role_permissions_read_all" ON public.role_permissions;
CREATE POLICY "role_permissions_read_all" ON public.role_permissions
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "role_permissions_super_admin_write" ON public.role_permissions;
CREATE POLICY "role_permissions_super_admin_write" ON public.role_permissions
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text = 'super_admin' AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text = 'super_admin' AND active = true
    )
  );

-- Semilla idempotente de permisos iniciales (no sobreescribe cambios ya guardados)
INSERT INTO public.role_permissions (role, permission_key, enabled) VALUES
  -- admin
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
  -- cajero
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
  -- toma_pedidos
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
ON CONFLICT (role, permission_key) DO NOTHING;

-- Helper SQL para validar permiso desde RPCs (super_admin siempre autorizado)
CREATE OR REPLACE FUNCTION public.has_role_permission(p_role TEXT, p_key TEXT, p_default BOOLEAN DEFAULT false)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_enabled BOOLEAN;
BEGIN
    IF p_role = 'super_admin' THEN
        RETURN true;
    END IF;
    SELECT enabled INTO v_enabled
    FROM public.role_permissions
    WHERE role = p_role AND permission_key = p_key;
    IF FOUND THEN
        RETURN v_enabled;
    END IF;
    RETURN p_default;
END;
$$;

-- Actualizar void_sale para validar permiso configurable `anular_facturas`
CREATE OR REPLACE FUNCTION public.void_sale(p_sale_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_name TEXT;
    v_sale RECORD;
    v_item RECORD;
    v_comp RECORD;
    v_before NUMERIC(12, 2);
    v_uid UUID := auth.uid();
    v_allowed BOOLEAN;
BEGIN
    SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = v_uid AND active = true;
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'Usuario no autenticado o inactivo';
    END IF;

    v_allowed := public.has_role_permission(
        v_role,
        'anular_facturas',
        v_role IN ('super_admin', 'admin', 'cajero', 'cashier')
    );
    IF NOT v_allowed THEN
        RAISE EXCEPTION 'Tu rol no tiene permiso para anular facturas';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND OR v_sale.status::text IN ('anulada', 'cancelled') THEN
        RAISE EXCEPTION 'Venta no válida para anular';
    END IF;

    IF COALESCE(v_sale.stock_deducted, false) OR v_sale.status::text IN ('completada', 'paid', 'completed') THEN
        FOR v_item IN
            SELECT si.*, p.is_combo FROM public.sale_items si
            JOIN public.products p ON p.id = si.product_id WHERE si.sale_id = p_sale_id
        LOOP
            IF COALESCE(v_item.is_combo, false) THEN
                FOR v_comp IN SELECT * FROM public.combo_items WHERE parent_combo_id = v_item.product_id LOOP
                    SELECT COALESCE(stock, 0) INTO v_before FROM public.products WHERE id = v_comp.component_product_id FOR UPDATE;
                    UPDATE public.products SET stock = v_before + (v_item.quantity * v_comp.quantity_deducted), updated_at = now()
                    WHERE id = v_comp.component_product_id;

                    INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                    VALUES (v_comp.component_product_id, 'cancellation', (v_item.quantity * v_comp.quantity_deducted), v_before,
                            v_before + (v_item.quantity * v_comp.quantity_deducted),
                            format('Reintegro factura anulada #%s', v_sale.invoice_number), p_sale_id, v_uid);
                END LOOP;
            ELSE
                SELECT COALESCE(stock, 0) INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
                UPDATE public.products SET stock = v_before + v_item.quantity, updated_at = now()
                WHERE id = v_item.product_id;

                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_item.product_id, 'cancellation', v_item.quantity, v_before, v_before + v_item.quantity,
                        format('Reintegro factura anulada #%s', v_sale.invoice_number), p_sale_id, v_uid);
            END IF;
        END LOOP;

        IF v_sale.payment_method::text = 'efectivo' AND v_sale.cash_session_id IS NOT NULL THEN
            UPDATE public.cash_sessions
            SET expected_cash = GREATEST(0, COALESCE(expected_cash, 0) - COALESCE(v_sale.total, 0))
            WHERE id = v_sale.cash_session_id;
        END IF;
    END IF;

    UPDATE public.sales SET status = 'anulada', stock_deducted = false WHERE id = p_sale_id;

    INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
    VALUES (
        v_uid,
        'VOID_SALE',
        'sales',
        'sales',
        p_sale_id,
        jsonb_build_object(
            'invoice', v_sale.invoice_number,
            'table', v_sale.table_or_reference,
            'subtotal', v_sale.subtotal,
            'total', COALESCE(v_sale.total, v_sale.subtotal, 0),
            'payment_method', v_sale.payment_method,
            'role', v_role,
            'actor_name', COALESCE(v_name, 'Usuario')
        ),
        p_reason
    );

    RETURN jsonb_build_object('ok', true);
END;
$$;

-- ── 5. RPC para reinicio selectivo de tablas (ÚNICAMENTE Super Admin) ─────────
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
    v_tbl TEXT;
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

    -- Filtrar contra whitelist estricta (NUNCA profiles, role_permissions ni auth.users)
    SELECT ARRAY(
        SELECT DISTINCT t
        FROM unnest(p_tables) AS t
        WHERE t IN (
            'audit_logs', 'stock_movements', 'sale_items', 'sales',
            'expenses', 'cash_sessions', 'fiado_transactions', 'fiados',
            'combo_items', 'products', 'categories', 'tables', 'cash_settings'
        )
    ) INTO v_clean;

    IF array_length(v_clean, 1) IS NULL THEN
        RAISE EXCEPTION 'Ninguna tabla válida seleccionada.';
    END IF;

    -- Orden seguro de eliminación respetando llaves foráneas sin requerir superuser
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
            UPDATE public.expenses SET cash_session_id = NULL WHERE cash_session_id IS NOT NULL;
        END IF;
        DELETE FROM public.cash_sessions;
        v_cleared := array_append(v_cleared, 'cash_sessions');
    END IF;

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

    IF 'cash_settings' = ANY(v_clean) THEN
        IF to_regclass('public.cash_settings') IS NOT NULL THEN
            DELETE FROM public.cash_settings;
            v_cleared := array_append(v_cleared, 'cash_settings');
        END IF;
    END IF;

    -- Reiniciar secuencias de factura si se limpió sales y se pidió reiniciar
    IF p_reset_invoice_seq AND 'sales' = ANY(v_clean) THEN
        IF EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'invoice_seq') THEN
            ALTER SEQUENCE public.invoice_seq RESTART WITH 1;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_sequences WHERE schemaname = 'public' AND sequencename = 'sales_invoice_number_seq') THEN
            ALTER SEQUENCE public.sales_invoice_number_seq RESTART WITH 1;
        END IF;
    END IF;

    -- Registrar evento si no fue únicamente limpieza de audit_logs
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

GRANT EXECUTE ON FUNCTION public.create_order(UUID, TEXT, JSONB, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_role_permission(TEXT, TEXT, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_sale(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_tables(TEXT[], BOOLEAN) TO authenticated;

NOTIFY pgrst, 'reload schema';
