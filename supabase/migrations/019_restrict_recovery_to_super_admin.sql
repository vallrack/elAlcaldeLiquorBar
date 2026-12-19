-- ============================================================================
-- MIGRACIÓN 019:
--   1. Restringe recuperación de turnos/cuentas por cobrar EXCLUSIVAMENTE a
--      `super_admin` (bloquea llamadas directas desde cajero, admin o mesero).
--   2. Permite a `cajero` consultar todos los cierres de caja de todos los días,
--      pero bloquea modificar cualquier sesión de caja que ya esté cerrada
--      (solo `super_admin` o `service_role` pueden reabrir/modificar un cierre).
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

-- ── 1. Helper de verificación de super_admin (permite service_role/SQL Editor)
CREATE OR REPLACE FUNCTION public.is_super_admin_or_service()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NULL
    OR EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text = 'super_admin'
        AND active = true
    );
$$;

-- ── 2. Resumen recuperable: solo super_admin o service_role ──────────────────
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
    IF NOT public.is_super_admin_or_service() THEN
        RETURN jsonb_build_object(
            'count', 0,
            'total', 0,
            'has_open_session', false,
            'last_closed_session_id', NULL,
            'last_closed_at', NULL,
            'last_auto_closed', false
        );
    END IF;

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

-- ── 3. Recuperar turno cerrado y cuentas por cobrar: EXCLUSIVO super_admin ───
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
    IF NOT public.is_super_admin_or_service() THEN
        RAISE EXCEPTION 'Solo el Super Admin puede recuperar turnos y cuentas por cobrar';
    END IF;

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

-- ── 4. Impedir modificar cierres de caja históricos salvo super_admin ────────
CREATE OR REPLACE FUNCTION public.trg_fn_protect_closed_cash_sessions()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF OLD.status::text IN ('cerrada', 'closed') AND NOT public.is_super_admin_or_service() THEN
        RAISE EXCEPTION 'Los cierres de caja son de solo lectura. Solo el Super Admin puede modificarlos.';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_closed_cash_sessions ON public.cash_sessions;
CREATE TRIGGER trg_protect_closed_cash_sessions
    BEFORE UPDATE ON public.cash_sessions
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_fn_protect_closed_cash_sessions();

-- ── 5. Asegurar lectura global de cierres para usuarios autenticados ─────────
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Authenticated read cash_sessions" ON public.cash_sessions;
CREATE POLICY "Authenticated read cash_sessions" ON public.cash_sessions
  FOR SELECT TO authenticated
  USING (true);

NOTIFY pgrst, 'reload schema';
