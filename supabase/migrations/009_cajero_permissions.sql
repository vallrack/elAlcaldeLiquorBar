-- ==============================================================================
-- MIGRACIÓN 009: PERMISOS OPERATIVOS PARA CAJERO
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
--
-- Habilita para el rol `cajero`:
--   1. Anular facturas cobradas (public.void_sale) con reintegro de stock y auditoría
--   2. Gestionar mesas y zonas (public.tables)
--   3. Gestionar inventario completo (products, categories, combo_items, stock_movements)
-- Nota: Eliminar registros permanentemente (`delete_order`) sigue siendo exclusivo de admin/super_admin.
-- ==============================================================================

-- ── 1. void_sale: Permitir también a cajero anular facturas cobradas ──────────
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
BEGIN
    SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = v_uid AND active = true;
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin', 'cajero', 'cashier') THEN
        RAISE EXCEPTION 'Solo Super Admin, Admin o Cajero pueden anular facturas';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND OR v_sale.status::text IN ('anulada', 'cancelled') THEN
        RAISE EXCEPTION 'Venta no válida para anular';
    END IF;

    -- Reintegrar inventario si ya había sido descontado o completada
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
            'actor_name', COALESCE(v_name, 'Cajero')
        ),
        p_reason
    );

    RETURN jsonb_build_object('ok', true);
END;
$$;

-- ── 2. adjust_inventory: asegurar compatibilidad audit_logs (entity nullable) ─
CREATE OR REPLACE FUNCTION public.adjust_inventory(
    p_product_id UUID,
    p_type TEXT,
    p_quantity NUMERIC,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_name TEXT;
    v_before NUMERIC(12, 2);
    v_delta NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
    v_uid UUID := auth.uid();
BEGIN
    SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = v_uid AND active = true;
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin', 'cajero', 'cashier') THEN
        RAISE EXCEPTION 'Sin permiso para ajustar inventario';
    END IF;

    SELECT COALESCE(stock, 0) INTO v_before FROM public.products WHERE id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Producto no encontrado'; END IF;

    v_delta := CASE WHEN p_type IN ('waste', 'breakage', 'internal_consumption', 'sale') THEN -ABS(p_quantity) ELSE ABS(p_quantity) END;
    v_after := GREATEST(0, v_before + v_delta);

    UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = p_product_id;

    INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, user_id)
    VALUES (p_product_id, p_type, v_delta, v_before, v_after, p_reason, v_uid);

    INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
    VALUES (
        v_uid,
        'ADJUST_INVENTORY',
        'products',
        'products',
        p_product_id,
        jsonb_build_object('type', p_type, 'delta', v_delta, 'before', v_before, 'after', v_after, 'role', v_role, 'actor_name', COALESCE(v_name, 'Usuario')),
        p_reason
    );

    RETURN jsonb_build_object('stock_after', v_after);
END;
$$;

-- ── 3. Políticas RLS para Mesas (tables): permitir a super_admin, admin, cajero ─
ALTER TABLE public.tables ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "tables_admin_all" ON public.tables;
DROP POLICY IF EXISTS "tables_staff_manage" ON public.tables;
CREATE POLICY "tables_staff_manage" ON public.tables
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  );

-- ── 4. Políticas RLS para Inventario (products, categories, combo_items, stock_movements) ─
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin manage products" ON public.products;
DROP POLICY IF EXISTS "products_all_admin" ON public.products;
DROP POLICY IF EXISTS "products_staff_manage" ON public.products;
CREATE POLICY "products_staff_manage" ON public.products
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  );

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin manage categories" ON public.categories;
DROP POLICY IF EXISTS "categories_staff_manage" ON public.categories;
CREATE POLICY "categories_staff_manage" ON public.categories
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  );

ALTER TABLE public.combo_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admin manage combos" ON public.combo_items;
DROP POLICY IF EXISTS "combos_staff_manage" ON public.combo_items;
CREATE POLICY "combos_staff_manage" ON public.combo_items
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  );

ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Authenticated insert movements" ON public.stock_movements;
CREATE POLICY "Authenticated insert movements" ON public.stock_movements
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier')
        AND active = true
    )
  );

GRANT EXECUTE ON FUNCTION public.void_sale(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_inventory(UUID, TEXT, NUMERIC, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
