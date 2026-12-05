-- ============================================================================
-- MIGRACIÓN 013:
--   1. Corrección definitiva de cierre automático de caja (auto_close_expired_cash_sessions)
--   2. Pagos mixtos (payment_breakdown JSONB + arqueo de efectivo exacto)
--   3. Permisos granulares: imprimir_tickets (toma_pedidos=false), configurar_impresora (cajero=false)
--      y permiso a Admin para gestionar permisos de cajero y toma_pedidos
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

-- ── 1. Columna payment_breakdown en sales y soporte 'mixto' + columnas de meseros ──
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS payment_breakdown JSONB DEFAULT NULL;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS waiter_id UUID DEFAULT auth.uid();
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS created_by UUID DEFAULT auth.uid();
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS merged_into_sale_id UUID REFERENCES public.sales(id) ON DELETE SET NULL;
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS waiter_id UUID DEFAULT NULL;

DO $$
BEGIN
  ALTER TABLE public.sales ALTER COLUMN payment_method DROP DEFAULT;
  ALTER TABLE public.sales ALTER COLUMN payment_method TYPE VARCHAR(50) USING payment_method::text;
EXCEPTION WHEN others THEN
  NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE public.sales ALTER COLUMN status DROP DEFAULT;
  ALTER TABLE public.sales ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
  ALTER TABLE public.sales ALTER COLUMN status SET DEFAULT 'pendiente';
EXCEPTION WHEN others THEN
  NULL;
END $$;

-- ── 2. Corregir auto_close_expired_cash_sessions (incluye entity y protege logging) ─
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS auto_closed BOOLEAN DEFAULT false;

CREATE OR REPLACE FUNCTION public.auto_close_expired_cash_sessions()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_settings RECORD;
    v_now_bogota TIMESTAMP;
    v_cutoff_bogota TIMESTAMP;
    v_cutoff_utc TIMESTAMPTZ;
    v_sess RECORD;
    v_closed_count INT := 0;
    v_expected NUMERIC(12, 2);
    v_tz TEXT;
BEGIN
    SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    IF NOT FOUND THEN
        INSERT INTO public.cash_settings (id, auto_close_enabled, auto_close_time, timezone)
        VALUES (1, true, '03:00:00', 'America/Bogota')
        ON CONFLICT (id) DO NOTHING;
        SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    END IF;

    IF NOT COALESCE(v_settings.auto_close_enabled, false) THEN
        RETURN jsonb_build_object(
            'closed_count', 0,
            'enabled', false,
            'auto_close_time', to_char(COALESCE(v_settings.auto_close_time, '03:00:00'::time), 'HH24:MI')
        );
    END IF;

    v_tz := COALESCE(NULLIF(v_settings.timezone, ''), 'America/Bogota');
    v_now_bogota := timezone(v_tz, now());
    v_cutoff_bogota := date_trunc('day', v_now_bogota) + v_settings.auto_close_time;

    IF v_now_bogota::time < v_settings.auto_close_time THEN
        v_cutoff_bogota := v_cutoff_bogota - interval '1 day';
    END IF;

    v_cutoff_utc := v_cutoff_bogota AT TIME ZONE v_tz;

    FOR v_sess IN
        SELECT * FROM public.cash_sessions
        WHERE status::text IN ('abierta', 'open')
          AND opened_at < v_cutoff_utc
        FOR UPDATE
    LOOP
        v_expected := COALESCE(v_sess.expected_cash, v_sess.initial_cash, 0);

        UPDATE public.cash_sessions
        SET status = 'cerrada',
            closed_at = now(),
            actual_cash = v_expected,
            difference = 0,
            auto_closed = true,
            notes = format(
                'Cierre automático programado (%s hora Colombia) — sin cierre manual',
                to_char(v_settings.auto_close_time, 'HH24:MI')
            )
        WHERE id = v_sess.id;

        BEGIN
            INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
            VALUES (
                COALESCE(v_sess.cashier_id, v_sess.user_id),
                'AUTO_CLOSE_CASH_SESSION',
                'cash_sessions',
                'cash_sessions',
                v_sess.id,
                jsonb_build_object(
                    'opened_at', v_sess.opened_at,
                    'cutoff_utc', v_cutoff_utc,
                    'expected', v_expected,
                    'auto_closed', true,
                    'auto_close_time', to_char(v_settings.auto_close_time, 'HH24:MI')
                ),
                'Cierre automático por horario cumplido'
            );
        EXCEPTION WHEN others THEN
            -- Nunca revertir el cierre por un fallo de auditoría
            NULL;
        END;

        v_closed_count := v_closed_count + 1;
    END LOOP;

    RETURN jsonb_build_object(
        'closed_count', v_closed_count,
        'enabled', true,
        'auto_close_time', to_char(v_settings.auto_close_time, 'HH24:MI'),
        'cutoff_utc', v_cutoff_utc
    );
END;
$$;

-- Reintentar programar pg_cron cada 15 min si está habilitado en Supabase
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule('auto-close-alcalde-caja')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'auto-close-alcalde-caja');

    PERFORM cron.schedule(
      'auto-close-alcalde-caja',
      '*/15 * * * *',
      'SELECT public.auto_close_expired_cash_sessions();'
    );
  END IF;
EXCEPTION WHEN others THEN
  NULL;
END $$;

-- ── 3. Actualizar complete_sale y merge_and_complete_sales con pagos mixtos ───
DROP FUNCTION IF EXISTS public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC, JSONB);

CREATE OR REPLACE FUNCTION public.complete_sale(
    p_sale_id UUID,
    p_cash_session_id UUID,
    p_payment_method TEXT,
    p_cash_received NUMERIC DEFAULT NULL,
    p_discount NUMERIC DEFAULT 0,
    p_tip NUMERIC DEFAULT NULL,
    p_payment_breakdown JSONB DEFAULT NULL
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
    v_cash_in NUMERIC(12, 2) := 0;
    v_before NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
    v_actor_id UUID := auth.uid();
    v_method TEXT := lower(COALESCE(NULLIF(trim(p_payment_method), ''), 'efectivo'));
    v_elem JSONB;
BEGIN
    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Venta no encontrada'; END IF;

    IF v_sale.status::text IN ('completada', 'paid', 'completed') THEN
        RAISE EXCEPTION 'La orden ya fue cobrada previamente';
    END IF;

    v_tip := GREATEST(0, COALESCE(p_tip, v_sale.tip_amount, 0));
    v_total := GREATEST(0, COALESCE(v_sale.subtotal, 0) - COALESCE(p_discount, 0)) + v_tip;

    -- Calcular porción exacta en efectivo físico
    IF v_method = 'efectivo' THEN
        v_cash_in := v_total;
    ELSIF v_method = 'mixto' AND p_payment_breakdown IS NOT NULL AND jsonb_typeof(p_payment_breakdown) = 'array' THEN
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payment_breakdown) LOOP
            IF lower(COALESCE(v_elem->>'method', '')) = 'efectivo' THEN
                v_cash_in := v_cash_in + GREATEST(0, COALESCE((v_elem->>'amount')::NUMERIC, 0));
            END IF;
        END LOOP;
    END IF;

    IF v_cash_in > 0 AND p_cash_received IS NOT NULL THEN
        IF p_cash_received < v_cash_in THEN
            RAISE EXCEPTION 'Efectivo recibido insuficiente para cubrir la parte en efectivo';
        END IF;
        v_change := p_cash_received - v_cash_in;
    END IF;

    -- Descontar inventario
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

    -- Marcar venta completada con desglose mixto si aplica
    UPDATE public.sales
    SET status = 'completada',
        stock_deducted = true,
        cashier_id = COALESCE(v_actor_id, cashier_id),
        cash_session_id = p_cash_session_id,
        discount = COALESCE(p_discount, 0),
        tip_amount = v_tip,
        total = v_total,
        payment_method = v_method,
        payment_breakdown = CASE WHEN v_method = 'mixto' THEN p_payment_breakdown ELSE NULL END,
        cash_received = p_cash_received,
        change_given = v_change,
        completed_at = now()
    WHERE id = p_sale_id;

    -- Sumar a expected_cash únicamente lo que entró en efectivo real
    IF v_cash_in > 0 AND p_cash_session_id IS NOT NULL THEN
        UPDATE public.cash_sessions
        SET expected_cash = COALESCE(expected_cash, initial_cash, 0) + v_cash_in
        WHERE id = p_cash_session_id;
    END IF;

    BEGIN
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
                'method', v_method,
                'payment_breakdown', p_payment_breakdown
            )
        );
    EXCEPTION WHEN others THEN
        NULL;
    END;

    RETURN jsonb_build_object(
        'sale_id', p_sale_id,
        'invoice_number', v_sale.invoice_number,
        'total', v_total,
        'tip_amount', v_tip,
        'change_given', v_change
    );
END;
$$;

DROP FUNCTION IF EXISTS public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC, NUMERIC);
DROP FUNCTION IF EXISTS public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC, NUMERIC, JSONB);

CREATE OR REPLACE FUNCTION public.merge_and_complete_sales(
    p_sale_ids UUID[],
    p_cash_session_id UUID,
    p_payment_method TEXT,
    p_cash_received NUMERIC DEFAULT NULL,
    p_discount NUMERIC DEFAULT 0,
    p_tip NUMERIC DEFAULT NULL,
    p_payment_breakdown JSONB DEFAULT NULL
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

            UPDATE public.sale_items si
            SET waiter_id = COALESCE(si.waiter_id, s.waiter_id, s.created_by)
            FROM public.sales s
            WHERE si.sale_id = v_other_id AND s.id = v_other_id AND si.waiter_id IS NULL;

            SELECT v_sum_tips + COALESCE(tip_amount, 0) INTO v_sum_tips FROM public.sales WHERE id = v_other_id;

            UPDATE public.sale_items SET sale_id = v_primary_id WHERE sale_id = v_other_id;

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

    RETURN public.complete_sale(
        v_primary_id,
        p_cash_session_id,
        p_payment_method,
        p_cash_received,
        p_discount,
        COALESCE(p_tip, v_sum_tips),
        p_payment_breakdown
    );
END;
$$;

-- Actualizar void_sale para descontar únicamente la porción en efectivo en ventas mixtas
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
    v_cash_out NUMERIC(12, 2) := 0;
    v_elem JSONB;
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

        IF lower(COALESCE(v_sale.payment_method::text, '')) = 'efectivo' THEN
            v_cash_out := COALESCE(v_sale.total, 0);
        ELSIF lower(COALESCE(v_sale.payment_method::text, '')) = 'mixto'
              AND v_sale.payment_breakdown IS NOT NULL
              AND jsonb_typeof(v_sale.payment_breakdown) = 'array' THEN
            FOR v_elem IN SELECT * FROM jsonb_array_elements(v_sale.payment_breakdown) LOOP
                IF lower(COALESCE(v_elem->>'method', '')) = 'efectivo' THEN
                    v_cash_out := v_cash_out + GREATEST(0, COALESCE((v_elem->>'amount')::NUMERIC, 0));
                END IF;
            END LOOP;
        END IF;

        IF v_cash_out > 0 AND v_sale.cash_session_id IS NOT NULL THEN
            UPDATE public.cash_sessions
            SET expected_cash = GREATEST(0, COALESCE(expected_cash, 0) - v_cash_out)
            WHERE id = v_sale.cash_session_id;
        END IF;
    END IF;

    UPDATE public.sales SET status = 'anulada', stock_deducted = false WHERE id = p_sale_id;

    BEGIN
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
                'payment_breakdown', v_sale.payment_breakdown,
                'role', v_role,
                'actor_name', COALESCE(v_name, 'Usuario')
            ),
            p_reason
        );
    EXCEPTION WHEN others THEN
        NULL;
    END;

    RETURN jsonb_build_object('ok', true);
END;
$$;

-- Actualizar verify_invoice_public para incluir payment_breakdown en la validación QR
CREATE OR REPLACE FUNCTION public.verify_invoice_public(p_sale_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sale RECORD;
    v_target_id UUID := p_sale_id;
    v_merged_id UUID;
    v_items JSONB := '[]'::JSONB;
    v_biz RECORD;
    v_paid BOOLEAN;
BEGIN
    IF p_sale_id IS NULL THEN
        RETURN jsonb_build_object('found', false);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'merged_into_sale_id'
    ) THEN
        EXECUTE 'SELECT merged_into_sale_id FROM public.sales WHERE id = $1' INTO v_merged_id USING p_sale_id;
        IF v_merged_id IS NOT NULL THEN
            v_target_id := v_merged_id;
        END IF;
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = v_target_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('found', false);
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'name', COALESCE(p.name, 'Producto'),
                'quantity', si.quantity,
                'subtotal', si.subtotal
            )
            ORDER BY si.id
        ),
        '[]'::JSONB
    )
    INTO v_items
    FROM public.sale_items si
    LEFT JOIN public.products p ON p.id = si.product_id
    WHERE si.sale_id = v_target_id;

    SELECT business_name, business_subtitle, nit, address, phones, logo_url
    INTO v_biz
    FROM public.receipt_settings
    WHERE id = 1;

    v_paid := v_sale.status::text IN ('completada', 'paid', 'completed');

    RETURN jsonb_build_object(
        'found', true,
        'id', v_sale.id,
        'invoice_number', v_sale.invoice_number,
        'status', v_sale.status::text,
        'paid', v_paid,
        'table_or_reference', v_sale.table_or_reference,
        'payment_method', v_sale.payment_method::text,
        'payment_breakdown', v_sale.payment_breakdown,
        'subtotal', COALESCE(v_sale.subtotal, 0),
        'discount', COALESCE(v_sale.discount, 0),
        'tip_amount', COALESCE(v_sale.tip_amount, 0),
        'total', COALESCE(v_sale.total, v_sale.subtotal, 0),
        'created_at', v_sale.created_at,
        'completed_at', COALESCE(v_sale.completed_at, v_sale.paid_at),
        'items', v_items,
        'business', jsonb_build_object(
            'name', COALESCE(v_biz.business_name, 'ALCALDE LIQUOR BAR'),
            'subtitle', COALESCE(v_biz.business_subtitle, ''),
            'nit', COALESCE(v_biz.nit, ''),
            'address', COALESCE(v_biz.address, ''),
            'phones', COALESCE(v_biz.phones, ''),
            'logo_url', COALESCE(v_biz.logo_url, '')
        )
    );
END;
$$;

-- ── 4. Nuevos permisos + acceso de Admin a gestionar cajero y toma_pedidos ────
INSERT INTO public.role_permissions (role, permission_key, enabled) VALUES
  ('admin', 'imprimir_tickets', true),
  ('admin', 'configurar_impresora', true),
  ('cajero', 'imprimir_tickets', true),
  ('cajero', 'configurar_impresora', false),
  ('toma_pedidos', 'imprimir_tickets', false),
  ('toma_pedidos', 'configurar_impresora', false)
ON CONFLICT (role, permission_key) DO NOTHING;

-- Asegurar que cajero no configure impresora y toma_pedidos no imprima inicialmente
UPDATE public.role_permissions SET enabled = false WHERE role = 'cajero' AND permission_key = 'configurar_impresora';

DROP POLICY IF EXISTS "role_permissions_admin_manage_staff" ON public.role_permissions;
CREATE POLICY "role_permissions_admin_manage_staff" ON public.role_permissions
  FOR ALL TO authenticated
  USING (
    role IN ('cajero', 'toma_pedidos')
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text = 'admin' AND active = true
    )
  )
  WITH CHECK (
    role IN ('cajero', 'toma_pedidos')
    AND permission_key <> 'configurar_impresora'
    AND EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text = 'admin' AND active = true
    )
  );

GRANT EXECUTE ON FUNCTION public.auto_close_expired_cash_sessions() TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC, NUMERIC, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_sale(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_invoice_public(UUID) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
