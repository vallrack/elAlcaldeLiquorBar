-- ==============================================================================
-- CORRECCIÓN: Error null value in column "created_by" of relation "sales"
-- Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ==============================================================================

-- 1. Asegurar columna created_by y quitar cualquier NOT NULL en columnas de usuario de sales
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS created_by UUID DEFAULT auth.uid();
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS waiter_id UUID DEFAULT auth.uid();

DO $$ BEGIN
  ALTER TABLE public.sales ALTER COLUMN created_by DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN waiter_id DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN cashier_id DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN cash_session_id DROP NOT NULL;
EXCEPTION WHEN others THEN null; END $$;

-- 2. Actualizar función RPC create_order con soporte seguro de created_by y waiter_id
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
    v_actor_id UUID;
BEGIN
    SELECT id INTO v_existing_id FROM public.sales WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

    -- Obtener el ID del mesero/usuario autenticado o primer perfil válido
    v_actor_id := COALESCE(
        auth.uid(),
        (SELECT id FROM public.profiles WHERE active = true ORDER BY created_at ASC LIMIT 1)
    );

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
        v_actor_id,
        v_actor_id,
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

    UPDATE public.sales
    SET subtotal = v_subtotal,
        tip_amount = v_tip,
        total = v_subtotal + v_tip
    WHERE id = v_sale_id;

    RETURN jsonb_build_object('sale_id', v_sale_id, 'subtotal', v_subtotal, 'tip_amount', v_tip);
END;
$$;

-- Notificar a Supabase que recargue la caché de esquema
NOTIFY pgrst, 'reload schema';
