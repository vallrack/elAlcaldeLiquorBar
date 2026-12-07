-- ============================================================================
-- MIGRACIÓN 016:
--   Limpieza inmediata de comandas huérfanas de turnos ya cerrados +
--   Trigger automático al abrir un nuevo turno para garantizar inicio en cero.
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

-- 1. Si en este instante no hay caja abierta, limpiar cualquier comanda pendiente
--    y asignación de mesa rezagada de turnos cerrados previos a la migración 015.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM public.cash_sessions
        WHERE status::text IN ('abierta', 'open')
    ) THEN
        IF to_regprocedure('public.reset_shift_operational_state(text,uuid)') IS NOT NULL THEN
            PERFORM public.reset_shift_operational_state(
                'Limpieza automática de turno cerrado previo',
                NULL
            );
        END IF;
    END IF;
END $$;

-- 2. Trigger al abrir caja: si quedaba algún residuo anterior a NEW.opened_at,
--    reintegrar stock y anularlo automáticamente antes de operar el nuevo turno.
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

    -- Solo limpiar si no hay otra sesión abierta previa en curso
    IF EXISTS (
        SELECT 1 FROM public.cash_sessions
        WHERE status::text IN ('abierta', 'open')
          AND id <> NEW.id
    ) THEN
        RETURN NEW;
    END IF;

    FOR v_sale IN
        SELECT * FROM public.sales
        WHERE status::text = 'pendiente'
          AND created_at < NEW.opened_at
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

    BEGIN
        UPDATE public.tables
        SET assigned_waiter_id = NULL, updated_at = now()
        WHERE assigned_waiter_id IS NOT NULL;
    EXCEPTION WHEN undefined_column OR undefined_table THEN
        NULL;
    END;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reset_stale_before_new_shift ON public.cash_sessions;
CREATE TRIGGER trg_reset_stale_before_new_shift
    AFTER INSERT ON public.cash_sessions
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_fn_reset_stale_before_new_shift();

NOTIFY pgrst, 'reload schema';
