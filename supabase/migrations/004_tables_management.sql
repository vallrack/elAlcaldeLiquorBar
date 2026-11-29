-- ==============================================================================
-- MIGRACIÓN 004: MÓDULO DE GESTIÓN DE MESAS, FOTOS Y PROPINAS
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ==============================================================================

-- ── 1. Columnas de fotos, propinas y corrección de constraints en sales ──────
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(12, 2) DEFAULT 0.00;

-- Quitar cualquier restricción NOT NULL que bloquee la creación de comandas
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'created_by'
  ) THEN
    ALTER TABLE public.sales ALTER COLUMN created_by DROP NOT NULL;
    ALTER TABLE public.sales ALTER COLUMN created_by SET DEFAULT auth.uid();
  ELSE
    ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS created_by UUID DEFAULT auth.uid();
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'waiter_id'
  ) THEN
    ALTER TABLE public.sales ALTER COLUMN waiter_id DROP NOT NULL;
    ALTER TABLE public.sales ALTER COLUMN waiter_id SET DEFAULT auth.uid();
  ELSE
    ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS waiter_id UUID DEFAULT auth.uid();
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'cashier_id'
  ) THEN
    ALTER TABLE public.sales ALTER COLUMN cashier_id DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'cash_session_id'
  ) THEN
    ALTER TABLE public.sales ALTER COLUMN cash_session_id DROP NOT NULL;
  END IF;
END $$;

-- ── 2. Tabla de Mesas / Zonas ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL,
  zone VARCHAR(100) DEFAULT 'Principal',
  display_order INT DEFAULT 0,
  active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now())
);

-- Constraint de nombre único para no duplicar mesas
DO $$ BEGIN
  ALTER TABLE public.tables ADD CONSTRAINT uq_tables_name UNIQUE (name);
EXCEPTION WHEN others THEN null; END $$;

-- ── 3. Sin semilla — las mesas se crean desde el módulo /mesas ───────────────
-- (La tabla arranca vacía; el admin crea las mesas desde la UI)

-- ── 4. Realtime y RLS para Mesas ─────────────────────────────────────────────
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.tables;
EXCEPTION WHEN duplicate_object THEN null; WHEN others THEN null; END $$;

ALTER TABLE public.tables ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tables_select_all" ON public.tables;
DROP POLICY IF EXISTS "tables_admin_all"  ON public.tables;

-- Lectura para cualquier usuario autenticado (meseras, cajeros, administradores)
CREATE POLICY "tables_select_all" ON public.tables
  FOR SELECT TO authenticated
  USING (true);

-- Gestión completa (crear, modificar, borrar) solo para Super Admin y Admin
CREATE POLICY "tables_admin_all" ON public.tables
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

-- ── 5. Actualización de funciones RPC para comandas y propinas ───────────────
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
AS $$
DECLARE
    v_existing_id UUID;
    v_sale_id UUID;
    v_item RECORD;
    v_prod RECORD;
    v_subtotal NUMERIC(12, 2) := 0;
    v_unit_price NUMERIC(12, 2);
    v_line_sub NUMERIC(12, 2);
    v_tip NUMERIC(12, 2) := GREATEST(0, COALESCE(p_tip, 0));
BEGIN
    SELECT id INTO v_existing_id FROM public.sales WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

    INSERT INTO public.sales (
        idempotency_key,
        table_or_reference,
        waiter_id,
        created_by,
        status,
        tip_amount
    )
    VALUES (
        p_idempotency_key,
        COALESCE(p_table_or_reference, 'Mostrador'),
        COALESCE(auth.uid(), (SELECT id FROM public.profiles WHERE role::text IN ('mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)),
        COALESCE(auth.uid(), (SELECT id FROM public.profiles WHERE role::text IN ('mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)),
        'pendiente',
        v_tip
    )
    RETURNING id INTO v_sale_id;

    FOR v_item IN SELECT * FROM jsonb_to_recordset(p_items) AS (product_id UUID, quantity NUMERIC, unit_price NUMERIC) LOOP
        SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id AND active = true;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Producto no encontrado o inactivo: %', v_item.product_id;
        END IF;

        v_unit_price := CASE WHEN v_item.unit_price IS NOT NULL AND v_item.unit_price >= 0 THEN v_item.unit_price ELSE v_prod.sale_price END;
        v_line_sub := v_unit_price * v_item.quantity;
        v_subtotal := v_subtotal + v_line_sub;

        INSERT INTO public.sale_items (sale_id, product_id, quantity, unit_cost, unit_price, subtotal)
        VALUES (v_sale_id, v_prod.id, v_item.quantity, v_prod.cost_price, v_unit_price, v_line_sub);
    END LOOP;

    UPDATE public.sales SET subtotal = v_subtotal, tip_amount = v_tip, total = v_subtotal + v_tip WHERE id = v_sale_id;

    RETURN jsonb_build_object('sale_id', v_sale_id, 'subtotal', v_subtotal, 'tip_amount', v_tip);
END;
$$;

DROP FUNCTION IF EXISTS public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC);
CREATE OR REPLACE FUNCTION public.complete_sale(
    p_sale_id UUID,
    p_cash_session_id UUID,
    p_payment_method TEXT,
    p_cash_received NUMERIC DEFAULT NULL,
    p_discount NUMERIC DEFAULT 0,
    p_tip NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_sale RECORD;
    v_item RECORD;
    v_comp RECORD;
    v_tip NUMERIC(12, 2);
    v_total NUMERIC(12, 2);
    v_change NUMERIC(12, 2) := 0;
    v_before NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
BEGIN
    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Venta no encontrada'; END IF;
    IF v_sale.status::text IN ('completada', 'paid') THEN RAISE EXCEPTION 'La orden ya fue cobrada previamente'; END IF;

    v_tip := GREATEST(0, COALESCE(p_tip, v_sale.tip_amount, 0));
    v_total := GREATEST(0, v_sale.subtotal - COALESCE(p_discount, 0)) + v_tip;

    IF p_payment_method = 'efectivo' AND p_cash_received IS NOT NULL THEN
        IF p_cash_received < v_total THEN
            RAISE EXCEPTION 'Efectivo recibido insuficiente';
        END IF;
        v_change := p_cash_received - v_total;
    END IF;

    FOR v_item IN
        SELECT si.*, p.is_combo, p.name AS product_name
        FROM public.sale_items si
        JOIN public.products p ON p.id = si.product_id
        WHERE si.sale_id = p_sale_id
    LOOP
        IF v_item.is_combo THEN
            FOR v_comp IN
                SELECT ci.component_product_id, ci.quantity_deducted, p2.stock
                FROM public.combo_items ci
                JOIN public.products p2 ON p2.id = ci.component_product_id
                WHERE ci.parent_combo_id = v_item.product_id
                FOR UPDATE OF p2
            LOOP
                v_before := v_comp.stock;
                v_after := v_before - (v_item.quantity * v_comp.quantity_deducted);
                UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_comp.component_product_id;

                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_comp.component_product_id, 'sale', -(v_item.quantity * v_comp.quantity_deducted), v_before, v_after,
                        format('Combo %s (Factura #%s)', v_item.product_name, v_sale.invoice_number), p_sale_id, auth.uid());
            END LOOP;
        ELSE
            SELECT stock INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
            v_after := v_before - v_item.quantity;
            UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_item.product_id;

            INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
            VALUES (v_item.product_id, 'sale', -v_item.quantity, v_before, v_after,
                    format('Venta directa (Factura #%s)', v_sale.invoice_number), p_sale_id, auth.uid());
        END IF;
    END LOOP;

    UPDATE public.sales
    SET status = 'completada',
        cashier_id = auth.uid(),
        cash_session_id = p_cash_session_id,
        discount = COALESCE(p_discount, 0),
        tip_amount = v_tip,
        total = v_total,
        payment_method = p_payment_method,
        cash_received = p_cash_received,
        change_given = v_change,
        completed_at = now()
    WHERE id = p_sale_id;

    IF p_payment_method = 'efectivo' AND p_cash_session_id IS NOT NULL THEN
        UPDATE public.cash_sessions
        SET expected_cash = expected_cash + v_total
        WHERE id = p_cash_session_id;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details)
    VALUES (auth.uid(), 'COMPLETE_SALE', 'sales', p_sale_id,
            jsonb_build_object('invoice', v_sale.invoice_number, 'total', v_total, 'tip', v_tip, 'method', p_payment_method));

    RETURN jsonb_build_object(
        'invoice_number', v_sale.invoice_number,
        'total', v_total,
        'tip_amount', v_tip,
        'change_given', v_change
    );
END;
$$;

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
    SELECT COALESCE(tip_amount, 0) INTO v_sum_tips FROM public.sales WHERE id = v_primary_id;

    IF array_length(p_sale_ids, 1) > 1 THEN
        FOREACH v_other_id IN ARRAY p_sale_ids[2:] LOOP
            IF NOT EXISTS (SELECT 1 FROM public.sales WHERE id = v_other_id AND status::text = 'pendiente') THEN
                RAISE EXCEPTION 'Una de las comandas ya fue cobrada o anulada';
            END IF;
            SELECT v_sum_tips + COALESCE(tip_amount, 0) INTO v_sum_tips FROM public.sales WHERE id = v_other_id;
            UPDATE public.sale_items SET sale_id = v_primary_id WHERE sale_id = v_other_id;
            UPDATE public.sales SET status = 'anulada', total = 0, subtotal = 0, tip_amount = 0 WHERE id = v_other_id;
        END LOOP;

        SELECT COALESCE(SUM(subtotal), 0) INTO v_new_subtotal FROM public.sale_items WHERE sale_id = v_primary_id;
        UPDATE public.sales SET subtotal = v_new_subtotal, tip_amount = v_sum_tips, total = v_new_subtotal + v_sum_tips WHERE id = v_primary_id;
    END IF;

    RETURN public.complete_sale(v_primary_id, p_cash_session_id, p_payment_method, p_cash_received, p_discount, COALESCE(p_tip, v_sum_tips));
END;
$$;
