-- ============================================================================
-- MIGRACIÓN 014:
--   1. Unificación automática continua de comandas abiertas por mesa (create_order)
--   2. Edición de nombre de cliente en mesa abierta (update_table_customer_name)
--   3. Asignación opcional de tomadores de pedidos por mesa (tables.assigned_waiter_id)
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

-- ── 1. Tabla de idempotencia para anexos en comandas unificadas ──────────────
CREATE TABLE IF NOT EXISTS public.order_idempotency_keys (
  idempotency_key UUID PRIMARY KEY,
  sale_id UUID REFERENCES public.sales(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now())
);

-- ── 2. Asignación opcional de tomador en mesas ──────────────────────────────
ALTER TABLE public.tables
  ADD COLUMN IF NOT EXISTS assigned_waiter_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Permitir a cajero también actualizar/asignar mesas (además de super_admin y admin)
DROP POLICY IF EXISTS "tables_cajero_assign" ON public.tables;
CREATE POLICY "tables_cajero_assign" ON public.tables
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero')
        AND active = true
    )
  );

-- RPC para asignar o quitar tomador de una mesa (opcional)
CREATE OR REPLACE FUNCTION public.assign_table_waiter(
    p_table_id UUID,
    p_waiter_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
BEGIN
    SELECT role::text INTO v_role
    FROM public.profiles
    WHERE id = auth.uid() AND active = true;

    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin', 'cajero') THEN
        RAISE EXCEPTION 'Solo Cajero, Admin o Super Admin pueden asignar tomadores a las mesas.';
    END IF;

    UPDATE public.tables
    SET assigned_waiter_id = p_waiter_id,
        updated_at = now()
    WHERE id = p_table_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Mesa no encontrada.';
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'table_id', p_table_id,
        'assigned_waiter_id', p_waiter_id
    );
END;
$$;

-- ── 3. Unificación automática continua de comandas abiertas por mesa ────────
DROP FUNCTION IF EXISTS public.create_order(UUID, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.create_order(UUID, TEXT, JSONB, NUMERIC);
DROP FUNCTION IF EXISTS public.create_order(UUID, TEXT, JSONB, NUMERIC, BOOLEAN);

CREATE OR REPLACE FUNCTION public.create_order(
    p_idempotency_key UUID,
    p_table_or_reference TEXT,
    p_items JSONB,
    p_tip NUMERIC DEFAULT 0,
    p_allow_merge BOOLEAN DEFAULT true
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_existing_id UUID;
    v_sale_id UUID;
    v_invoice_num BIGINT;
    v_existing_ref TEXT;
    v_is_merged BOOLEAN := false;
    v_item RECORD;
    v_prod RECORD;
    v_comp RECORD;
    v_added_subtotal NUMERIC(12, 2) := 0;
    v_final_subtotal NUMERIC(12, 2) := 0;
    v_final_tip NUMERIC(12, 2) := 0;
    v_unit_price NUMERIC(12, 2);
    v_line_sub NUMERIC(12, 2);
    v_tip NUMERIC(12, 2) := GREATEST(0, COALESCE(p_tip, 0));
    v_before NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
    v_actor_id UUID := auth.uid();
    v_waiter_id UUID;
    v_raw_ref TEXT := COALESCE(NULLIF(trim(p_table_or_reference), ''), 'Mostrador');
    v_base_table TEXT;
    v_customer_part TEXT;
    v_new_ref TEXT;
    v_actor_role TEXT;
    v_table_rec RECORD;
    v_assigned_name TEXT;
BEGIN
    -- Idempotencia previa (tanto en sales como en anexos a comandas existentes)
    SELECT id INTO v_existing_id FROM public.sales WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

    SELECT sale_id INTO v_existing_id FROM public.order_idempotency_keys WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

    v_waiter_id := COALESCE(
        v_actor_id,
        (SELECT id FROM public.profiles WHERE role::text IN ('toma_pedidos', 'mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)
    );

    -- Separar mesa base y cliente ("Mesa 1 — Juan" -> base "Mesa 1", cliente "Juan")
    v_base_table := trim(split_part(v_raw_ref, '—', 1));
    IF position('—' in v_raw_ref) > 0 THEN
        v_customer_part := trim(substr(v_raw_ref, position('—' in v_raw_ref) + 1));
    ELSE
        v_customer_part := '';
    END IF;

    -- Validar regla de asignación opcional:
    -- Si la mesa NO tiene tomador asignado, cualquiera puede atenderla.
    -- Si la mesa SÍ tiene tomador asignado, otros toma_pedidos quedan bloqueados (solo el asignado, cajero o admin pueden).
    IF v_actor_id IS NOT NULL AND lower(v_base_table) NOT IN ('', 'mostrador') THEN
        SELECT role::text INTO v_actor_role
        FROM public.profiles
        WHERE id = v_actor_id;

        IF v_actor_role = 'toma_pedidos' THEN
            SELECT t.id, t.name, t.assigned_waiter_id
            INTO v_table_rec
            FROM public.tables t
            WHERE t.active = true
              AND lower(trim(t.name)) = lower(v_base_table)
            LIMIT 1;

            IF FOUND AND v_table_rec.assigned_waiter_id IS NOT NULL AND v_table_rec.assigned_waiter_id <> v_actor_id THEN
                SELECT full_name INTO v_assigned_name
                FROM public.profiles
                WHERE id = v_table_rec.assigned_waiter_id;

                RAISE EXCEPTION 'La mesa % está asignada a %. No tienes permiso para atenderla.',
                    v_table_rec.name,
                    COALESCE(v_assigned_name, 'otro tomador de pedidos');
            END IF;
        END IF;
    END IF;

    -- Si p_allow_merge = true y la mesa (no "Mostrador") ya tiene una comanda abierta ('pendiente'), UNIFICAR
    IF COALESCE(p_allow_merge, true) AND lower(v_base_table) NOT IN ('', 'mostrador') THEN
        SELECT id, invoice_number, table_or_reference
        INTO v_sale_id, v_invoice_num, v_existing_ref
        FROM public.sales
        WHERE status::text = 'pendiente'
          AND lower(trim(split_part(table_or_reference, '—', 1))) = lower(v_base_table)
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE;
    END IF;

    IF v_sale_id IS NOT NULL THEN
        v_is_merged := true;

        -- Si ahora viene nombre de cliente y la comanda abierta aún no tenía cliente, actualizarlo
        IF v_customer_part <> '' AND position('—' in COALESCE(v_existing_ref, '')) = 0 THEN
            v_new_ref := v_base_table || ' — ' || v_customer_part;
            UPDATE public.sales
            SET table_or_reference = v_new_ref
            WHERE id = v_sale_id;
        END IF;
    ELSE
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
            v_raw_ref,
            v_waiter_id,
            v_waiter_id,
            'pendiente',
            v_tip,
            true
        )
        RETURNING id, invoice_number INTO v_sale_id, v_invoice_num;
    END IF;

    -- Registrar llave de idempotencia del envío actual
    INSERT INTO public.order_idempotency_keys (idempotency_key, sale_id)
    VALUES (p_idempotency_key, v_sale_id)
    ON CONFLICT (idempotency_key) DO NOTHING;

    -- Procesar ítems conservando waiter_id del tomador que agrega esta ronda
    FOR v_item IN SELECT * FROM jsonb_to_recordset(p_items) AS (product_id UUID, quantity NUMERIC, unit_price NUMERIC) LOOP
        SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id AND active = true;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Producto no encontrado o inactivo: %', v_item.product_id;
        END IF;

        v_unit_price := CASE WHEN v_item.unit_price IS NOT NULL AND v_item.unit_price >= 0 THEN v_item.unit_price ELSE v_prod.sale_price END;
        v_line_sub := v_unit_price * v_item.quantity;
        v_added_subtotal := v_added_subtotal + v_line_sub;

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

    -- Recalcular totales unificados de la comanda
    IF v_is_merged THEN
        UPDATE public.sales
        SET subtotal = COALESCE(subtotal, 0) + v_added_subtotal,
            tip_amount = COALESCE(tip_amount, 0) + v_tip,
            total = COALESCE(subtotal, 0) + v_added_subtotal + COALESCE(tip_amount, 0) + v_tip
        WHERE id = v_sale_id
        RETURNING subtotal, tip_amount INTO v_final_subtotal, v_final_tip;
    ELSE
        UPDATE public.sales
        SET subtotal = v_added_subtotal,
            tip_amount = v_tip,
            total = v_added_subtotal + v_tip
        WHERE id = v_sale_id
        RETURNING subtotal, tip_amount INTO v_final_subtotal, v_final_tip;
    END IF;

    RETURN jsonb_build_object(
        'sale_id', v_sale_id,
        'invoice_number', v_invoice_num,
        'subtotal', v_final_subtotal,
        'tip_amount', v_final_tip,
        'merged', v_is_merged
    );
END;
$$;

-- ── 4. Editar el nombre del cliente en comandas abiertas de una mesa ────────
CREATE OR REPLACE FUNCTION public.update_table_customer_name(
    p_base_table TEXT,
    p_customer_name TEXT DEFAULT ''
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_base TEXT := trim(COALESCE(p_base_table, ''));
    v_customer TEXT := trim(COALESCE(p_customer_name, ''));
    v_new_ref TEXT;
    v_updated INT := 0;
BEGIN
    IF v_base = '' THEN
        RAISE EXCEPTION 'Mesa requerida.';
    END IF;

    v_new_ref := CASE
        WHEN v_customer <> '' THEN v_base || ' — ' || v_customer
        ELSE v_base
    END;

    UPDATE public.sales
    SET table_or_reference = v_new_ref
    WHERE status::text = 'pendiente'
      AND lower(trim(split_part(table_or_reference, '—', 1))) = lower(v_base);

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    RETURN jsonb_build_object(
        'ok', true,
        'updated_count', v_updated,
        'table_or_reference', v_new_ref
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.assign_table_waiter(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_order(UUID, TEXT, JSONB, NUMERIC, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_table_customer_name(TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
