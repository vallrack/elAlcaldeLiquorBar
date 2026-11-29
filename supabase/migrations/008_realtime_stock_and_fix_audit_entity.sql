-- ==============================================================================
-- MIGRACIÓN 008 — STOCK EN TIEMPO REAL AL CREAR COMANDA + CORRECCIÓN AUDIT_LOGS
--
-- 1. Corrige el error: "null value in column 'entity' of relation 'audit_logs'"
--    haciendo que 'entity' sea nullable y tenga default 'sales'.
-- 2. Descuenta el inventario EN TIEMPO REAL tan pronto el mesero toma la comanda
--    en /pedidos (o en caja).
-- 3. Cuando el cajero cobra en /pos ("Confirmar e Imprimir"), la comanda ya tiene
--    el stock descontado y NO se descuenta doble.
-- 4. Si una comanda pendiente se anula o elimina, el stock se REINTEGRA
--    automáticamente al inventario.
-- ==============================================================================

-- ── 1. Corregir audit_logs: quitar NOT NULL en 'entity' y compatibilizar ─────
DO $$ BEGIN
    ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS target_entity VARCHAR(100);
    ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS entity VARCHAR(100);
    ALTER TABLE public.audit_logs ALTER COLUMN entity DROP NOT NULL;
    ALTER TABLE public.audit_logs ALTER COLUMN target_entity DROP NOT NULL;
    ALTER TABLE public.audit_logs ALTER COLUMN entity SET DEFAULT 'sales';
    ALTER TABLE public.audit_logs ALTER COLUMN target_entity SET DEFAULT 'sales';
EXCEPTION WHEN others THEN
    RAISE NOTICE 'audit_logs entity columns: %', SQLERRM;
END $$;

-- ── 2. Agregar columna stock_deducted a sales ─────────────────────────────────
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS stock_deducted BOOLEAN DEFAULT false;

-- Si existen ventas ya completadas previamente, marcarlas como con stock ya descontado
UPDATE public.sales
SET stock_deducted = true
WHERE status::text IN ('completada', 'paid', 'completed')
  AND (stock_deducted IS NULL OR stock_deducted = false);

-- ── 3. create_order: DESCUENTA STOCK EN TIEMPO REAL AL TOMAR LA COMANDA ───────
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
BEGIN
    -- Idempotencia
    SELECT id INTO v_existing_id FROM public.sales WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

    -- Crear cabecera de la venta con stock_deducted = true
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
        COALESCE(v_actor_id, (SELECT id FROM public.profiles WHERE role::text IN ('mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)),
        COALESCE(v_actor_id, (SELECT id FROM public.profiles WHERE role::text IN ('mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)),
        'pendiente',
        v_tip,
        true
    )
    RETURNING id, invoice_number INTO v_sale_id, v_invoice_num;

    -- Procesar cada ítem: guardar línea y DESCONTAR INVENTARIO inmediatamente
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

        -- Descuento en inventario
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

    -- Actualizar totales en sales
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

-- ── 4. complete_sale: COBRA Y NO DESCUENTA DOBLE SI YA FUE DESCONTADO ─────────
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
SET search_path = public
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
    v_actor_id UUID := auth.uid();
BEGIN
    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Venta no encontrada'; END IF;

    IF v_sale.status::text IN ('completada', 'paid', 'completed') THEN
        RAISE EXCEPTION 'La orden ya fue cobrada previamente';
    END IF;

    v_tip := GREATEST(0, COALESCE(p_tip, v_sale.tip_amount, 0));
    v_total := GREATEST(0, COALESCE(v_sale.subtotal, 0) - COALESCE(p_discount, 0)) + v_tip;

    IF p_payment_method = 'efectivo' AND p_cash_received IS NOT NULL THEN
        IF p_cash_received < v_total THEN
            RAISE EXCEPTION 'Efectivo recibido insuficiente';
        END IF;
        v_change := p_cash_received - v_total;
    END IF;

    -- Si por alguna razón el stock NO fue descontado al crear la orden (ej. ventas viejas), descontarlo ahora
    IF NOT COALESCE(v_sale.stock_deducted, false) THEN
        FOR v_item IN
            SELECT si.*, p.is_combo, p.name AS product_name
            FROM public.sale_items si
            JOIN public.products p ON p.id = si.product_id
            WHERE si.sale_id = p_sale_id
        LOOP
            IF COALESCE(v_item.is_combo, false) THEN
                FOR v_comp IN
                    SELECT ci.component_product_id, ci.quantity_deducted, p2.stock
                    FROM public.combo_items ci
                    JOIN public.products p2 ON p2.id = ci.component_product_id
                    WHERE ci.parent_combo_id = v_item.product_id
                    FOR UPDATE OF p2
                LOOP
                    v_before := COALESCE(v_comp.stock, 0);
                    v_after := v_before - (v_item.quantity * v_comp.quantity_deducted);
                    UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_comp.component_product_id;

                    INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                    VALUES (v_comp.component_product_id, 'sale', -(v_item.quantity * v_comp.quantity_deducted), v_before, v_after,
                            format('Combo %s (Factura #%s)', v_item.product_name, v_sale.invoice_number), p_sale_id, v_actor_id);
                END LOOP;
            ELSE
                SELECT COALESCE(stock, 0) INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
                v_after := v_before - v_item.quantity;
                UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_item.product_id;

                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_item.product_id, 'sale', -v_item.quantity, v_before, v_after,
                        format('Venta directa (Factura #%s)', v_sale.invoice_number), p_sale_id, v_actor_id);
            END IF;
        END LOOP;
    END IF;

    -- Actualizar comanda a completada
    UPDATE public.sales
    SET status = 'completada',
        stock_deducted = true,
        cashier_id = COALESCE(v_actor_id, cashier_id),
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
        SET expected_cash = COALESCE(expected_cash, initial_cash, 0) + v_total
        WHERE id = p_cash_session_id;
    END IF;

    -- Auditoría (con 'entity' y 'target_entity' para que nunca falle el constraint)
    INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details)
    VALUES (
        v_actor_id,
        'COMPLETE_SALE',
        'sales',
        'sales',
        p_sale_id,
        jsonb_build_object(
            'invoice', v_sale.invoice_number,
            'table', v_sale.table_or_reference,
            'total', v_total,
            'tip', v_tip,
            'method', p_payment_method
        )
    );

    RETURN jsonb_build_object(
        'invoice_number', v_sale.invoice_number,
        'total', v_total,
        'tip_amount', v_tip,
        'change_given', v_change
    );
END;
$$;

-- ── 5. merge_and_complete_sales ──────────────────────────────────────────────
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
        UPDATE public.sales SET subtotal = v_new_subtotal, tip_amount = v_sum_tips, total = v_new_subtotal + v_sum_tips, stock_deducted = true WHERE id = v_primary_id;
    END IF;

    RETURN public.complete_sale(v_primary_id, p_cash_session_id, p_payment_method, p_cash_received, p_discount, COALESCE(p_tip, v_sum_tips));
END;
$$;

-- ── 6. cancel_pending_order: REINTEGRA STOCK AL ANULAR COMANDA PENDIENTE ──────
DROP FUNCTION IF EXISTS public.cancel_pending_order(UUID);
DROP FUNCTION IF EXISTS public.cancel_pending_order(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.cancel_pending_order(
    p_sale_id UUID,
    p_reason TEXT DEFAULT 'Anulada por usuario'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sale RECORD;
    v_item RECORD;
    v_comp RECORD;
    v_before NUMERIC(12, 2);
    v_role TEXT;
    v_name TEXT;
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NOT NULL THEN
        SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = v_uid;
        IF v_role IS NOT NULL AND v_role NOT IN ('super_admin', 'admin', 'cajero', 'mesero', 'toma_pedidos') THEN
            RAISE EXCEPTION 'Sin permiso para anular comandas';
        END IF;
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Comanda no encontrada';
    END IF;

    IF v_sale.status::text <> 'pendiente' THEN
        RAISE EXCEPTION 'Solo se pueden anular comandas en estado pendiente';
    END IF;

    -- Si la orden tenía stock descontado, REINTEGRARLO al inventario
    IF COALESCE(v_sale.stock_deducted, false) THEN
        FOR v_item IN
            SELECT si.*, p.is_combo, p.name AS product_name
            FROM public.sale_items si
            JOIN public.products p ON p.id = si.product_id
            WHERE si.sale_id = p_sale_id
        LOOP
            IF COALESCE(v_item.is_combo, false) THEN
                FOR v_comp IN
                    SELECT ci.component_product_id, ci.quantity_deducted, p2.stock
                    FROM public.combo_items ci
                    JOIN public.products p2 ON p2.id = ci.component_product_id
                    WHERE ci.parent_combo_id = v_item.product_id
                    FOR UPDATE OF p2
                LOOP
                    v_before := COALESCE(v_comp.stock, 0);
                    UPDATE public.products SET stock = v_before + (v_item.quantity * v_comp.quantity_deducted), updated_at = now() WHERE id = v_comp.component_product_id;

                    INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                    VALUES (v_comp.component_product_id, 'cancellation', (v_item.quantity * v_comp.quantity_deducted), v_before, v_before + (v_item.quantity * v_comp.quantity_deducted),
                            format('Reintegro por anulación comanda #%s', v_sale.invoice_number), p_sale_id, v_uid);
                END LOOP;
            ELSE
                SELECT COALESCE(stock, 0) INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
                UPDATE public.products SET stock = v_before + v_item.quantity, updated_at = now() WHERE id = v_item.product_id;

                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_item.product_id, 'cancellation', v_item.quantity, v_before, v_before + v_item.quantity,
                        format('Reintegro por anulación comanda #%s', v_sale.invoice_number), p_sale_id, v_uid);
            END IF;
        END LOOP;
    END IF;

    UPDATE public.sales
    SET status = 'anulada',
        stock_deducted = false
    WHERE id = p_sale_id;

    INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
    VALUES (
        v_uid,
        'CANCEL_PENDING_ORDER',
        'sales',
        'sales',
        p_sale_id,
        jsonb_build_object(
            'invoice', v_sale.invoice_number,
            'table', v_sale.table_or_reference,
            'subtotal', v_sale.subtotal,
            'total', COALESCE(v_sale.total, v_sale.subtotal, 0),
            'role', COALESCE(v_role, 'authenticated'),
            'actor_name', COALESCE(v_name, 'Usuario')
        ),
        COALESCE(p_reason, 'Anulada desde el sistema')
    );

    RETURN jsonb_build_object('ok', true, 'id', p_sale_id, 'status', 'anulada');
END;
$$;

-- ── 7. void_sale: REINTEGRA STOCK AL ANULAR FACTURA COBRADA ──────────────────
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
    SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = v_uid;
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin') THEN
        RAISE EXCEPTION 'Solo Super Admin o Admin pueden anular facturas';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND OR v_sale.status::text IN ('anulada', 'cancelled') THEN
        RAISE EXCEPTION 'Venta no válida para anular';
    END IF;

    -- Si tenía stock descontado, reintegrarlo
    IF COALESCE(v_sale.stock_deducted, false) OR v_sale.status::text IN ('completada', 'paid') THEN
        FOR v_item IN
            SELECT si.*, p.is_combo FROM public.sale_items si
            JOIN public.products p ON p.id = si.product_id WHERE si.sale_id = p_sale_id
        LOOP
            IF v_item.is_combo THEN
                FOR v_comp IN SELECT * FROM public.combo_items WHERE parent_combo_id = v_item.product_id LOOP
                    SELECT stock INTO v_before FROM public.products WHERE id = v_comp.component_product_id FOR UPDATE;
                    UPDATE public.products SET stock = v_before + (v_item.quantity * v_comp.quantity_deducted) WHERE id = v_comp.component_product_id;
                    INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                    VALUES (v_comp.component_product_id, 'cancellation', (v_item.quantity * v_comp.quantity_deducted), v_before, v_before + (v_item.quantity * v_comp.quantity_deducted),
                            format('Reintegro factura anulada #%s', v_sale.invoice_number), p_sale_id, v_uid);
                END LOOP;
            ELSE
                SELECT stock INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
                UPDATE public.products SET stock = v_before + v_item.quantity WHERE id = v_item.product_id;
                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_item.product_id, 'cancellation', v_item.quantity, v_before, v_before + v_item.quantity,
                        format('Reintegro factura anulada #%s', v_sale.invoice_number), p_sale_id, v_uid);
            END IF;
        END LOOP;

        IF v_sale.payment_method::text = 'efectivo' AND v_sale.cash_session_id IS NOT NULL THEN
            UPDATE public.cash_sessions SET expected_cash = GREATEST(0, expected_cash - v_sale.total) WHERE id = v_sale.cash_session_id;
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
            'actor_name', COALESCE(v_name, 'Admin')
        ),
        p_reason
    );

    RETURN jsonb_build_object('ok', true);
END;
$$;

-- ── 8. delete_order: REINTEGRA STOCK AL ELIMINAR PEDIDO PERMANENTEMENTE ───────
DROP FUNCTION IF EXISTS public.delete_order(UUID);
DROP FUNCTION IF EXISTS public.delete_order(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.delete_order(
    p_sale_id UUID,
    p_reason TEXT DEFAULT 'Eliminado por administración'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sale RECORD;
    v_role TEXT;
    v_name TEXT;
    v_uid UUID := auth.uid();
    v_item RECORD;
    v_comp RECORD;
    v_before NUMERIC(12, 2);
BEGIN
    IF v_uid IS NOT NULL THEN
        SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = v_uid;
        IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin') THEN
            RAISE EXCEPTION 'Acceso denegado: solo Super Admin y Admin pueden eliminar pedidos permanentemente.';
        END IF;
    ELSE
        RAISE EXCEPTION 'Sesión no autenticada para eliminar pedidos';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El pedido no existe o ya fue eliminado.';
    END IF;

    -- Si tenía stock descontado, reintegrarlo
    IF COALESCE(v_sale.stock_deducted, false) OR v_sale.status::text IN ('completada', 'paid') THEN
        FOR v_item IN
            SELECT si.*, p.is_combo FROM public.sale_items si
            JOIN public.products p ON p.id = si.product_id WHERE si.sale_id = p_sale_id
        LOOP
            IF v_item.is_combo THEN
                FOR v_comp IN SELECT * FROM public.combo_items WHERE parent_combo_id = v_item.product_id LOOP
                    SELECT stock INTO v_before FROM public.products WHERE id = v_comp.component_product_id FOR UPDATE;
                    UPDATE public.products SET stock = v_before + (v_item.quantity * v_comp.quantity_deducted) WHERE id = v_comp.component_product_id;
                    INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                    VALUES (v_comp.component_product_id, 'cancellation', (v_item.quantity * v_comp.quantity_deducted), v_before, v_before + (v_item.quantity * v_comp.quantity_deducted),
                            format('Reintegro comanda eliminada #%s', v_sale.invoice_number), p_sale_id, v_uid);
                END LOOP;
            ELSE
                SELECT stock INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
                UPDATE public.products SET stock = v_before + v_item.quantity WHERE id = v_item.product_id;
                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_item.product_id, 'cancellation', v_item.quantity, v_before, v_before + v_item.quantity,
                        format('Reintegro comanda eliminada #%s', v_sale.invoice_number), p_sale_id, v_uid);
            END IF;
        END LOOP;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
    VALUES (
        v_uid,
        'DELETE_ORDER',
        'sales',
        'sales',
        p_sale_id,
        jsonb_build_object(
            'invoice', v_sale.invoice_number,
            'table', v_sale.table_or_reference,
            'subtotal', v_sale.subtotal,
            'total', COALESCE(v_sale.total, v_sale.subtotal, 0),
            'status_before_delete', v_sale.status,
            'role', v_role,
            'actor_name', COALESCE(v_name, 'Admin')
        ),
        COALESCE(p_reason, 'Eliminado definitivamente por Administrador')
    );

    DELETE FROM public.sale_items WHERE sale_id = p_sale_id;
    DELETE FROM public.sales WHERE id = p_sale_id;

    RETURN jsonb_build_object('ok', true, 'deleted_id', p_sale_id);
END;
$$;

-- ── 9. Permisos explícitos ────────────────────────────────────────────────────
GRANT EXECUTE ON FUNCTION public.create_order(UUID, TEXT, JSONB, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_order(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_sale(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_order(UUID, TEXT) TO authenticated;

-- Recargar schema de PostgREST
NOTIFY pgrst, 'reload schema';
