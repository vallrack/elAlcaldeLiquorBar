-- ============================================================================
-- MIGRACIÓN 018:
--   1. Protege todas las cuentas por cobrar (`sales.status = 'pendiente'`):
--      `auto_close_expired_cash_sessions()` NUNCA cerrará ni anulará un turno
--      automáticamente si existen comandas abiertas pendientes por cobrar.
--   2. Agrega `get_recoverable_pending_summary()` y
--      `recover_closed_shift_pending_accounts(p_session_id, p_actor_id)` para
--      reabrir el turno cerrado (o enlazar al turno actual) y restaurar en 1 clic
--      las cuentas por cobrar anuladas por un cierre automático o accidental.
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

-- ── 1. Proteger cuentas por cobrar en el cierre automático ────────────────────
CREATE OR REPLACE FUNCTION public.auto_close_expired_cash_sessions()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_settings RECORD;
    v_now_utc TIMESTAMPTZ := now();
    v_sess RECORD;
    v_opened_bogota TIMESTAMP;
    v_sess_end_bogota TIMESTAMP;
    v_sess_end_utc TIMESTAMPTZ;
    v_end_time TIME;
    v_closed_count INT := 0;
    v_expected NUMERIC(12, 2);
    v_tz TEXT := 'America/Bogota';
    v_has_other_open BOOLEAN := false;
    v_pending_count INT := 0;
    v_pending_total NUMERIC(12, 2) := 0;
    v_expired_ids UUID[] := ARRAY[]::UUID[];
    v_reset JSONB := jsonb_build_object('cancelled_pending_count', 0, 'released_tables_count', 0);
BEGIN
    SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    IF NOT FOUND THEN
        INSERT INTO public.cash_settings (id, auto_close_enabled, shift_start_time, auto_close_time, timezone)
        VALUES (1, true, '18:00:00', '03:00:00', 'America/Bogota')
        ON CONFLICT (id) DO NOTHING;
        SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    END IF;

    v_end_time := COALESCE(v_settings.auto_close_time, '03:00:00'::time);

    IF NOT COALESCE(v_settings.auto_close_enabled, false) THEN
        RETURN jsonb_build_object(
            'closed_count', 0,
            'enabled', false,
            'blocked_by_pending', false,
            'pending_count', 0,
            'shift_start_time', to_char(COALESCE(v_settings.shift_start_time, '18:00:00'::time), 'HH24:MI'),
            'auto_close_time', to_char(v_end_time, 'HH24:MI')
        );
    END IF;

    -- Evaluar sesión por sesión su hora exacta de cierre (respetando turnos que terminan en la madrugada del día siguiente)
    FOR v_sess IN
        SELECT * FROM public.cash_sessions
        WHERE status::text IN ('abierta', 'open')
          AND COALESCE(notes, '') NOT LIKE '%Reabierto para recuperar%'
        FOR UPDATE
    LOOP
        v_opened_bogota := timezone(v_tz, v_sess.opened_at);
        IF v_opened_bogota::time >= v_end_time THEN
            v_sess_end_bogota := date_trunc('day', v_opened_bogota) + interval '1 day' + v_end_time;
        ELSE
            v_sess_end_bogota := date_trunc('day', v_opened_bogota) + v_end_time;
        END IF;
        v_sess_end_utc := v_sess_end_bogota AT TIME ZONE v_tz;

        IF v_now_utc >= v_sess_end_utc THEN
            v_expired_ids := array_append(v_expired_ids, v_sess.id);
        END IF;
    END LOOP;

    IF COALESCE(array_length(v_expired_ids, 1), 0) > 0 THEN
        -- NUNCA cerrar automáticamente ni reiniciar si hay cuentas pendientes por cobrar en mesas
        SELECT COUNT(*), COALESCE(SUM(COALESCE(subtotal, 0) + COALESCE(tip_amount, 0)), 0)
        INTO v_pending_count, v_pending_total
        FROM public.sales
        WHERE status::text = 'pendiente';

        IF v_pending_count > 0 THEN
            RETURN jsonb_build_object(
                'closed_count', 0,
                'enabled', true,
                'blocked_by_pending', true,
                'pending_count', v_pending_count,
                'pending_total', v_pending_total,
                'shift_start_time', to_char(COALESCE(v_settings.shift_start_time, '18:00:00'::time), 'HH24:MI'),
                'auto_close_time', to_char(v_end_time, 'HH24:MI')
            );
        END IF;
    END IF;

    FOR v_sess IN
        SELECT * FROM public.cash_sessions
        WHERE id = ANY(v_expired_ids)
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
                to_char(v_end_time, 'HH24:MI')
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
                    'expected', v_expected,
                    'auto_closed', true,
                    'shift_start_time', to_char(COALESCE(v_settings.shift_start_time, '18:00:00'::time), 'HH24:MI'),
                    'auto_close_time', to_char(v_end_time, 'HH24:MI')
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

        IF NOT v_has_other_open AND to_regprocedure('public.reset_shift_operational_state(text,uuid)') IS NOT NULL THEN
            v_reset := public.reset_shift_operational_state(
                format(
                    'Cierre automático programado (%s hora Colombia)',
                    to_char(v_end_time, 'HH24:MI')
                ),
                NULL
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'closed_count', v_closed_count,
        'enabled', true,
        'blocked_by_pending', false,
        'pending_count', 0,
        'pending_total', 0,
        'shift_start_time', to_char(COALESCE(v_settings.shift_start_time, '18:00:00'::time), 'HH24:MI'),
        'auto_close_time', to_char(v_end_time, 'HH24:MI'),
        'reset_result', v_reset
    );
END;
$$;

-- ── 2. Resumen de cuentas por cobrar recuperables tras cierre reciente ─────────
CREATE OR REPLACE FUNCTION public.get_recoverable_pending_summary()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_last_closed RECORD;
    v_count INT := 0;
    v_total NUMERIC(12, 2) := 0;
    v_has_open BOOLEAN := false;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM public.cash_sessions WHERE status::text IN ('abierta', 'open')
    ) INTO v_has_open;

    SELECT id, opened_at, closed_at, auto_closed
    INTO v_last_closed
    FROM public.cash_sessions
    WHERE status::text IN ('cerrada', 'closed')
    ORDER BY closed_at DESC NULLS LAST, opened_at DESC
    LIMIT 1;

    SELECT COUNT(*), COALESCE(SUM(COALESCE(s.subtotal, 0) + COALESCE(s.tip_amount, 0)), 0)
    INTO v_count, v_total
    FROM public.sales s
    WHERE s.status::text = 'anulada'
      AND s.created_at >= '2026-12-18T00:00:00-05:00'::timestamptz
      AND (
        EXISTS (
            SELECT 1 FROM public.audit_logs a
            WHERE a.target_id = s.id
              AND a.action = 'CANCEL_PENDING_ON_CASH_CLOSE'
              AND a.created_at >= now() - interval '72 hours'
        )
        OR EXISTS (
            SELECT 1 FROM public.stock_movements sm
            WHERE sm.reference_id = s.id
              AND sm.type::text = 'cancellation'
              AND (sm.reason LIKE 'Reintegro por cierre%' OR sm.reason LIKE 'Reintegro por inicio de nuevo turno%')
              AND sm.created_at >= now() - interval '72 hours'
        )
        OR (
            s.completed_at IS NULL
            AND s.paid_at IS NULL
            AND s.payment_method IS NULL
            AND s.created_at >= now() - interval '48 hours'
            AND NOT EXISTS (
                SELECT 1 FROM public.audit_logs a2
                WHERE a2.target_id = s.id
                  AND a2.action IN ('CANCEL_PENDING_ORDER', 'VOID_SALE', 'DELETE_ORDER')
            )
        )
      );

    RETURN jsonb_build_object(
        'count', v_count,
        'total', v_total,
        'has_open_session', v_has_open,
        'last_closed_session_id', v_last_closed.id,
        'last_closed_at', v_last_closed.closed_at,
        'last_auto_closed', COALESCE(v_last_closed.auto_closed, false)
    );
END;
$$;

-- ── 3. Recuperar turno cerrado y cuentas por cobrar anuladas en el cierre ─────
CREATE OR REPLACE FUNCTION public.recover_closed_shift_pending_accounts(
    p_session_id UUID DEFAULT NULL,
    p_actor_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_target_sess RECORD;
    v_open_sess RECORD;
    v_dest_session_id UUID;
    v_reopened BOOLEAN := false;
    v_ref_ts TIMESTAMPTZ;
    v_sale RECORD;
    v_item RECORD;
    v_comp RECORD;
    v_before NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
    v_recovered_count INT := 0;
    v_recovered_total NUMERIC(12, 2) := 0;
    v_uid UUID := COALESCE(p_actor_id, auth.uid());
BEGIN
    IF p_session_id IS NOT NULL THEN
        SELECT * INTO v_target_sess
        FROM public.cash_sessions
        WHERE id = p_session_id
        FOR UPDATE;
    ELSE
        SELECT * INTO v_target_sess
        FROM public.cash_sessions
        WHERE status::text IN ('cerrada', 'closed')
        ORDER BY closed_at DESC NULLS LAST, opened_at DESC
        LIMIT 1
        FOR UPDATE;
    END IF;

    SELECT * INTO v_open_sess
    FROM public.cash_sessions
    WHERE status::text IN ('abierta', 'open')
    ORDER BY opened_at DESC
    LIMIT 1
    FOR UPDATE;

    IF v_open_sess.id IS NOT NULL THEN
        v_dest_session_id := v_open_sess.id;
    ELSIF v_target_sess.id IS NOT NULL THEN
        UPDATE public.cash_sessions
        SET status = 'abierta',
            closed_at = NULL,
            actual_cash = NULL,
            difference = NULL,
            auto_closed = false,
            notes = COALESCE(NULLIF(trim(notes), '') || ' | ', '') || 'Reabierto para recuperar cuentas por cobrar'
        WHERE id = v_target_sess.id;
        v_dest_session_id := v_target_sess.id;
        v_reopened := true;
    END IF;

    v_ref_ts := COALESCE(v_target_sess.closed_at, now());

    FOR v_sale IN
        SELECT s.*
        FROM public.sales s
        WHERE s.status::text = 'anulada'
          AND s.created_at >= '2026-12-18T00:00:00-05:00'::timestamptz
          AND (
            EXISTS (
                SELECT 1 FROM public.audit_logs a
                WHERE a.target_id = s.id
                  AND a.action = 'CANCEL_PENDING_ON_CASH_CLOSE'
                  AND a.created_at BETWEEN v_ref_ts - interval '72 hours' AND v_ref_ts + interval '24 hours'
            )
            OR EXISTS (
                SELECT 1 FROM public.stock_movements sm
                WHERE sm.reference_id = s.id
                  AND sm.type::text = 'cancellation'
                  AND (sm.reason LIKE 'Reintegro por cierre%' OR sm.reason LIKE 'Reintegro por inicio de nuevo turno%')
                  AND sm.created_at BETWEEN v_ref_ts - interval '72 hours' AND v_ref_ts + interval '24 hours'
            )
            OR (
                s.completed_at IS NULL
                AND s.paid_at IS NULL
                AND s.payment_method IS NULL
                AND s.created_at >= now() - interval '48 hours'
                AND NOT EXISTS (
                    SELECT 1 FROM public.audit_logs a2
                    WHERE a2.target_id = s.id
                      AND a2.action IN ('CANCEL_PENDING_ORDER', 'VOID_SALE', 'DELETE_ORDER')
                )
            )
          )
        ORDER BY s.created_at ASC
        FOR UPDATE
    LOOP
        -- Re-descontar inventario si había sido reintegrado en el cierre
        IF NOT COALESCE(v_sale.stock_deducted, false) THEN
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

                        v_after := v_before - (v_item.quantity * v_comp.quantity_deducted);
                        UPDATE public.products
                        SET stock = v_after, updated_at = now()
                        WHERE id = v_comp.component_product_id;

                        INSERT INTO public.stock_movements (
                            product_id, type, quantity, stock_before, stock_after,
                            reason, reference_id, user_id
                        )
                        VALUES (
                            v_comp.component_product_id,
                            'sale',
                            -(v_item.quantity * v_comp.quantity_deducted),
                            v_before,
                            v_after,
                            format('Re-descuento al recuperar cuenta por cobrar (Comanda #%s)', v_sale.invoice_number),
                            v_sale.id,
                            v_uid
                        );
                    END LOOP;
                ELSE
                    SELECT COALESCE(stock, 0) INTO v_before
                    FROM public.products
                    WHERE id = v_item.product_id
                    FOR UPDATE;

                    v_after := v_before - v_item.quantity;
                    UPDATE public.products
                    SET stock = v_after, updated_at = now()
                    WHERE id = v_item.product_id;

                    INSERT INTO public.stock_movements (
                        product_id, type, quantity, stock_before, stock_after,
                        reason, reference_id, user_id
                    )
                    VALUES (
                        v_item.product_id,
                        'sale',
                        -v_item.quantity,
                        v_before,
                        v_after,
                        format('Re-descuento al recuperar cuenta por cobrar (Comanda #%s)', v_sale.invoice_number),
                        v_sale.id,
                        v_uid
                    );
                END IF;
            END LOOP;
        END IF;

        UPDATE public.sales
        SET status = 'pendiente',
            stock_deducted = true,
            cash_session_id = COALESCE(v_dest_session_id, cash_session_id)
        WHERE id = v_sale.id;

        v_recovered_count := v_recovered_count + 1;
        v_recovered_total := v_recovered_total + COALESCE(v_sale.subtotal, 0) + COALESCE(v_sale.tip_amount, 0);
    END LOOP;

    BEGIN
        INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
        VALUES (
            v_uid,
            'RECOVER_CLOSED_SHIFT_ACCOUNTS',
            'cash_sessions',
            'cash_sessions',
            v_dest_session_id,
            jsonb_build_object(
                'reopened_session', v_reopened,
                'recovered_sales_count', v_recovered_count,
                'recovered_total', v_recovered_total
            ),
            'Recuperación de turno y cuentas por cobrar tras cierre'
        );
    EXCEPTION WHEN others THEN
        NULL;
    END;

    RETURN jsonb_build_object(
        'recovered_session_id', v_dest_session_id,
        'reopened_session', v_reopened,
        'recovered_sales_count', v_recovered_count,
        'recovered_total', v_recovered_total
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.auto_close_expired_cash_sessions() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_recoverable_pending_summary() TO authenticated;
GRANT EXECUTE ON FUNCTION public.recover_closed_shift_pending_accounts(UUID, UUID) TO authenticated;

-- ── 4. Proteger comandas recientes (< 24h) al abrir caja en trigger 016 ───────
CREATE OR REPLACE FUNCTION public.trg_fn_reset_stale_before_new_shift()
RETURNS TRIGGER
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
    v_uid UUID := COALESCE(NEW.cashier_id, NEW.user_id);
BEGIN
    IF NEW.status::text NOT IN ('abierta', 'open') THEN
        RETURN NEW;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.cash_sessions
        WHERE status::text IN ('abierta', 'open')
          AND id <> NEW.id
    ) THEN
        RETURN NEW;
    END IF;

    -- Solo limpiar comandas realmente rezagadas (> 24 horas) para nunca borrar cuentas del turno reciente
    FOR v_sale IN
        SELECT * FROM public.sales
        WHERE status::text = 'pendiente'
          AND created_at < (NEW.opened_at - interval '24 hours')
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
                        FROM public.products WHERE id = v_comp.component_product_id FOR UPDATE;
                        v_after := v_before + (v_item.quantity * v_comp.quantity_deducted);
                        UPDATE public.products SET stock = v_after, updated_at = now()
                        WHERE id = v_comp.component_product_id;
                        INSERT INTO public.stock_movements (
                            product_id, type, quantity, stock_before, stock_after,
                            reason, reference_id, user_id
                        ) VALUES (
                            v_comp.component_product_id, 'cancellation',
                            (v_item.quantity * v_comp.quantity_deducted), v_before, v_after,
                            format('Reintegro por inicio de nuevo turno (Comanda #%s)', v_sale.invoice_number),
                            v_sale.id, v_uid
                        );
                    END LOOP;
                ELSE
                    SELECT COALESCE(stock, 0) INTO v_before
                    FROM public.products WHERE id = v_item.product_id FOR UPDATE;
                    v_after := v_before + v_item.quantity;
                    UPDATE public.products SET stock = v_after, updated_at = now()
                    WHERE id = v_item.product_id;
                    INSERT INTO public.stock_movements (
                        product_id, type, quantity, stock_before, stock_after,
                        reason, reference_id, user_id
                    ) VALUES (
                        v_item.product_id, 'cancellation',
                        v_item.quantity, v_before, v_after,
                        format('Reintegro por inicio de nuevo turno (Comanda #%s)', v_sale.invoice_number),
                        v_sale.id, v_uid
                    );
                END IF;
            END LOOP;
        END IF;

        UPDATE public.sales SET status = 'anulada', stock_deducted = false WHERE id = v_sale.id;
    END LOOP;

    RETURN NEW;
END;
$$;

-- ── 5. Recuperación automática e idempotente del incidente 18/12 -> 19/12 ─────
DO $$
DECLARE
    v_sess_id UUID;
    v_has_recoverable BOOLEAN := false;
BEGIN
    SELECT id INTO v_sess_id
    FROM public.cash_sessions
    WHERE status::text IN ('cerrada', 'closed')
      AND closed_at >= '2026-12-19T00:00:00-05:00'::timestamptz
      AND closed_at <= '2026-12-19T12:00:00-05:00'::timestamptz
    ORDER BY closed_at DESC
    LIMIT 1;

    SELECT EXISTS (
        SELECT 1 FROM public.sales s
        WHERE s.status::text = 'anulada'
          AND s.created_at >= '2026-12-18T00:00:00-05:00'::timestamptz
          AND (
            EXISTS (
                SELECT 1 FROM public.audit_logs a
                WHERE a.target_id = s.id
                  AND a.action = 'CANCEL_PENDING_ON_CASH_CLOSE'
                  AND a.created_at >= '2026-12-19T00:00:00-05:00'::timestamptz
            )
            OR EXISTS (
                SELECT 1 FROM public.stock_movements sm
                WHERE sm.reference_id = s.id
                  AND sm.type::text = 'cancellation'
                  AND (sm.reason LIKE 'Reintegro por cierre%' OR sm.reason LIKE 'Reintegro por inicio de nuevo turno%')
                  AND sm.created_at >= '2026-12-19T00:00:00-05:00'::timestamptz
            )
            OR (
                s.completed_at IS NULL
                AND s.paid_at IS NULL
                AND s.payment_method IS NULL
                AND NOT EXISTS (
                    SELECT 1 FROM public.audit_logs a2
                    WHERE a2.target_id = s.id
                      AND a2.action IN ('CANCEL_PENDING_ORDER', 'VOID_SALE', 'DELETE_ORDER')
                )
            )
          )
    ) INTO v_has_recoverable;

    IF v_sess_id IS NOT NULL OR v_has_recoverable THEN
        PERFORM public.recover_closed_shift_pending_accounts(v_sess_id, NULL);
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
