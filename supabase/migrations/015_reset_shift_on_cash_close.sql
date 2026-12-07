-- ============================================================================
-- MIGRACIÓN 015:
--   Reinicio operativo completo del turno al cerrar la caja (manual o automático):
--   1. Helper `reset_shift_operational_state`:
--      - Anula comandas pendientes (`status = 'pendiente'`) que quedaron abiertas,
--        reintegrando automáticamente su inventario (incluyendo combos) y
--        registrando los movimientos en `stock_movements` y `audit_logs`.
--      - Libera todas las asignaciones fijas de mesas (`tables.assigned_waiter_id = NULL`)
--        para que el nuevo turno inicie limpio y desde cero.
--   2. Actualiza `close_cash_session` (cierre manual) para ejecutar este reinicio
--      atómico cuando ya no quedan sesiones de caja abiertas.
--   3. Actualiza `auto_close_expired_cash_sessions` (cierre automático) para
--      ejecutar el mismo reinicio atómico tras cerrar los turnos vencidos.
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

CREATE OR REPLACE FUNCTION public.reset_shift_operational_state(
    p_reason TEXT DEFAULT 'Reinicio de turno al cerrar caja',
    p_actor_id UUID DEFAULT NULL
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
    v_after NUMERIC(12, 2);
    v_cancelled_count INT := 0;
    v_released_tables INT := 0;
    v_uid UUID := COALESCE(p_actor_id, auth.uid());
    v_reason TEXT := COALESCE(NULLIF(trim(p_reason), ''), 'Reinicio de turno al cerrar caja');
BEGIN
    -- 1. Cerrar/anular comandas pendientes abiertas y reintegrar inventario descontado
    FOR v_sale IN
        SELECT * FROM public.sales
        WHERE status::text = 'pendiente'
        FOR UPDATE
    LOOP
        IF COALESCE(v_sale.stock_deducted, false) THEN
            FOR v_item IN
                SELECT si.*, p.is_combo
                FROM public.sale_items si
                JOIN public.products p ON p.id = si.product_id
                WHERE si.sale_id = v_sale.id
            LOOP
                IF COALESCE(v_item.is_combo, false) THEN
                    FOR v_comp IN
                        SELECT * FROM public.combo_items
                        WHERE parent_combo_id = v_item.product_id
                    LOOP
                        SELECT COALESCE(stock, 0) INTO v_before
                        FROM public.products
                        WHERE id = v_comp.component_product_id
                        FOR UPDATE;

                        v_after := v_before + (v_item.quantity * v_comp.quantity_deducted);
                        UPDATE public.products
                        SET stock = v_after, updated_at = now()
                        WHERE id = v_comp.component_product_id;

                        INSERT INTO public.stock_movements (
                            product_id, type, quantity, stock_before, stock_after,
                            reason, reference_id, user_id
                        )
                        VALUES (
                            v_comp.component_product_id,
                            'cancellation',
                            (v_item.quantity * v_comp.quantity_deducted),
                            v_before,
                            v_after,
                            format('Reintegro por cierre de turno (Comanda #%s)', v_sale.invoice_number),
                            v_sale.id,
                            v_uid
                        );
                    END LOOP;
                ELSE
                    SELECT COALESCE(stock, 0) INTO v_before
                    FROM public.products
                    WHERE id = v_item.product_id
                    FOR UPDATE;

                    v_after := v_before + v_item.quantity;
                    UPDATE public.products
                    SET stock = v_after, updated_at = now()
                    WHERE id = v_item.product_id;

                    INSERT INTO public.stock_movements (
                        product_id, type, quantity, stock_before, stock_after,
                        reason, reference_id, user_id
                    )
                    VALUES (
                        v_item.product_id,
                        'cancellation',
                        v_item.quantity,
                        v_before,
                        v_after,
                        format('Reintegro por cierre de turno (Comanda #%s)', v_sale.invoice_number),
                        v_sale.id,
                        v_uid
                    );
                END IF;
            END LOOP;
        END IF;

        UPDATE public.sales
        SET status = 'anulada',
            stock_deducted = false
        WHERE id = v_sale.id;

        BEGIN
            INSERT INTO public.audit_logs (
                user_id, action, entity, target_entity, target_id, details, reason
            )
            VALUES (
                v_uid,
                'CANCEL_PENDING_ON_CASH_CLOSE',
                'sales',
                'sales',
                v_sale.id,
                jsonb_build_object(
                    'invoice', v_sale.invoice_number,
                    'table', v_sale.table_or_reference,
                    'subtotal', v_sale.subtotal
                ),
                v_reason
            );
        EXCEPTION WHEN others THEN
            NULL;
        END;

        v_cancelled_count := v_cancelled_count + 1;
    END LOOP;

    -- 2. Liberar todas las asignaciones fijas de mesas para iniciar el nuevo turno libre
    BEGIN
        UPDATE public.tables
        SET assigned_waiter_id = NULL,
            updated_at = now()
        WHERE assigned_waiter_id IS NOT NULL;
        GET DIAGNOSTICS v_released_tables = ROW_COUNT;
    EXCEPTION WHEN undefined_column OR undefined_table THEN
        v_released_tables := 0;
    END;

    RETURN jsonb_build_object(
        'cancelled_pending_count', v_cancelled_count,
        'released_tables_count', v_released_tables
    );
END;
$$;

-- ── 2. Actualizar cierre manual de caja (`close_cash_session`) ──────────────
CREATE OR REPLACE FUNCTION public.close_cash_session(
    p_session_id UUID,
    p_actual_cash NUMERIC,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_session RECORD;
    v_diff NUMERIC(12, 2);
    v_has_other_open BOOLEAN := false;
    v_reset JSONB := jsonb_build_object('cancelled_pending_count', 0, 'released_tables_count', 0);
BEGIN
    SELECT * INTO v_session FROM public.cash_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND OR v_session.status::text IN ('cerrada', 'closed') THEN
        RAISE EXCEPTION 'Turno no encontrado o ya cerrado';
    END IF;

    v_diff := p_actual_cash - COALESCE(v_session.expected_cash, 0);

    UPDATE public.cash_sessions
    SET status = 'cerrada',
        closed_at = now(),
        actual_cash = p_actual_cash,
        difference = v_diff,
        notes = p_notes,
        auto_closed = false
    WHERE id = p_session_id;

    BEGIN
        INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
        VALUES (
            auth.uid(),
            'CLOSE_CASH_SESSION',
            'cash_sessions',
            'cash_sessions',
            p_session_id,
            jsonb_build_object(
                'expected', v_session.expected_cash,
                'actual', p_actual_cash,
                'diff', v_diff,
                'auto_closed', false
            ),
            COALESCE(NULLIF(p_notes, ''), 'Cierre manual de caja')
        );
    EXCEPTION WHEN others THEN
        NULL;
    END;

    SELECT EXISTS (
        SELECT 1 FROM public.cash_sessions
        WHERE status::text IN ('abierta', 'open')
          AND id <> p_session_id
    ) INTO v_has_other_open;

    IF NOT v_has_other_open THEN
        v_reset := public.reset_shift_operational_state('Cierre manual de caja', auth.uid());
    END IF;

    RETURN jsonb_build_object(
        'expected_cash', v_session.expected_cash,
        'actual_cash', p_actual_cash,
        'difference', v_diff,
        'reset_result', v_reset
    );
END;
$$;

-- ── 3. Actualizar cierre automático de caja (`auto_close_expired_cash_sessions`)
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
    v_has_other_open BOOLEAN := false;
    v_reset JSONB := jsonb_build_object('cancelled_pending_count', 0, 'released_tables_count', 0);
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
            NULL;
        END;

        v_closed_count := v_closed_count + 1;
    END LOOP;

    IF v_closed_count > 0 THEN
        SELECT EXISTS (
            SELECT 1 FROM public.cash_sessions
            WHERE status::text IN ('abierta', 'open')
        ) INTO v_has_other_open;

        IF NOT v_has_other_open THEN
            v_reset := public.reset_shift_operational_state(
                format(
                    'Cierre automático programado (%s hora Colombia)',
                    to_char(v_settings.auto_close_time, 'HH24:MI')
                ),
                NULL
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'closed_count', v_closed_count,
        'enabled', true,
        'auto_close_time', to_char(v_settings.auto_close_time, 'HH24:MI'),
        'cutoff_utc', v_cutoff_utc,
        'reset_result', v_reset
    );
END;
$$;

NOTIFY pgrst, 'reload schema';
