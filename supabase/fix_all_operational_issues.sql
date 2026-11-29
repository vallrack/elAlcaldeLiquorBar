-- ==============================================================================
-- CORRECCIÓN DEFINITIVA DE CONTROL DE CAJA, ANULACIÓN Y ELIMINACIÓN DE PEDIDOS
-- Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ==============================================================================

-- ── 1. Corregir columnas y constraints en cash_sessions ───────────────────────
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS cashier_id UUID DEFAULT auth.uid();
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS user_id UUID DEFAULT auth.uid();

DO $$ BEGIN
  ALTER TABLE public.cash_sessions ALTER COLUMN cashier_id DROP NOT NULL;
  ALTER TABLE public.cash_sessions ALTER COLUMN user_id DROP NOT NULL;
  ALTER TABLE public.cash_sessions ALTER COLUMN cashier_id SET DEFAULT auth.uid();
  ALTER TABLE public.cash_sessions ALTER COLUMN user_id SET DEFAULT auth.uid();
EXCEPTION WHEN others THEN null; END $$;

-- ── 2. Corregir columnas y constraints en expenses ───────────────────────────
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS cashier_id UUID DEFAULT auth.uid();
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS user_id UUID DEFAULT auth.uid();

DO $$ BEGIN
  ALTER TABLE public.expenses ALTER COLUMN cashier_id DROP NOT NULL;
  ALTER TABLE public.expenses ALTER COLUMN user_id DROP NOT NULL;
  ALTER TABLE public.expenses ALTER COLUMN cashier_id SET DEFAULT auth.uid();
  ALTER TABLE public.expenses ALTER COLUMN user_id SET DEFAULT auth.uid();
EXCEPTION WHEN others THEN null; END $$;

-- ── 3. Corregir constraints en sales y sale_items ────────────────────────────
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS created_by UUID DEFAULT auth.uid();
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS waiter_id UUID DEFAULT auth.uid();
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(12, 2) DEFAULT 0.00;

DO $$ BEGIN
  ALTER TABLE public.sales ALTER COLUMN created_by DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN waiter_id DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN cashier_id DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN cash_session_id DROP NOT NULL;
EXCEPTION WHEN others THEN null; END $$;

-- ── 4. Políticas RLS para cajeros y meseros ──────────────────────────────────
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;

-- cash_sessions
DROP POLICY IF EXISTS "Cashier manage sessions" ON public.cash_sessions;
CREATE POLICY "Cashier manage sessions" ON public.cash_sessions FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- expenses
DROP POLICY IF EXISTS "Cashier manage expenses" ON public.expenses;
CREATE POLICY "Cashier manage expenses" ON public.expenses FOR ALL TO authenticated
  USING (true)
  WITH CHECK (true);

-- sales
DROP POLICY IF EXISTS "Authenticated read sales" ON public.sales;
CREATE POLICY "Authenticated read sales" ON public.sales FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Operatives insert sales" ON public.sales;
CREATE POLICY "Operatives insert sales" ON public.sales FOR INSERT TO authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "Operatives update sales" ON public.sales;
CREATE POLICY "Operatives update sales" ON public.sales FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Admin delete sales" ON public.sales;
CREATE POLICY "Admin delete sales" ON public.sales FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true
    )
  );

-- sale_items
DROP POLICY IF EXISTS "Authenticated read sale_items" ON public.sale_items;
CREATE POLICY "Authenticated read sale_items" ON public.sale_items FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Operatives insert sale_items" ON public.sale_items;
CREATE POLICY "Operatives insert sale_items" ON public.sale_items FOR INSERT TO authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "Operatives update sale_items" ON public.sale_items;
CREATE POLICY "Operatives update sale_items" ON public.sale_items FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Admin delete sale_items" ON public.sale_items;
CREATE POLICY "Admin delete sale_items" ON public.sale_items FOR DELETE TO authenticated
  USING (true);

-- ── 5. RPC create_order (segura para mesero con o sin tip) ────────────────────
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

-- ── 6. RPC cancel_pending_order (super_admin, admin, cajero, mesero) ──────────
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
    v_role TEXT;
    v_uid UUID := auth.uid();
BEGIN
    IF v_uid IS NOT NULL THEN
        SELECT role::text INTO v_role FROM public.profiles WHERE id = v_uid;
        IF v_role IS NOT NULL AND v_role NOT IN ('super_admin', 'admin', 'cajero', 'mesero') THEN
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

    UPDATE public.sales
    SET status = 'anulada'
    WHERE id = p_sale_id;

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details, reason)
    VALUES (
        v_uid,
        'CANCEL_PENDING_ORDER',
        'sales',
        p_sale_id,
        jsonb_build_object(
            'invoice', v_sale.invoice_number,
            'table', v_sale.table_or_reference,
            'subtotal', v_sale.subtotal,
            'role', COALESCE(v_role, 'authenticated')
        ),
        COALESCE(p_reason, 'Anulada desde el sistema')
    );

    RETURN jsonb_build_object('ok', true, 'id', p_sale_id, 'status', 'anulada');
END;
$$;

-- ── 7. RPC delete_order (ÚNICAMENTE super_admin y admin) ──────────────────────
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
    v_uid UUID := auth.uid();
    v_item RECORD;
    v_comp RECORD;
    v_before NUMERIC(12, 2);
BEGIN
    IF v_uid IS NOT NULL THEN
        SELECT role::text INTO v_role FROM public.profiles WHERE id = v_uid;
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

    -- Si ya había sido cobrado, reintegrar stock antes de borrar
    IF v_sale.status::text IN ('completada', 'paid') THEN
        FOR v_item IN
            SELECT si.*, p.is_combo FROM public.sale_items si
            JOIN public.products p ON p.id = si.product_id WHERE si.sale_id = p_sale_id
        LOOP
            IF v_item.is_combo THEN
                FOR v_comp IN SELECT * FROM public.combo_items WHERE parent_combo_id = v_item.product_id LOOP
                    SELECT stock INTO v_before FROM public.products WHERE id = v_comp.component_product_id FOR UPDATE;
                    UPDATE public.products SET stock = v_before + (v_item.quantity * v_comp.quantity_deducted) WHERE id = v_comp.component_product_id;
                END LOOP;
            ELSE
                SELECT stock INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
                UPDATE public.products SET stock = v_before + v_item.quantity WHERE id = v_item.product_id;
            END IF;
        END LOOP;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details, reason)
    VALUES (
        v_uid,
        'DELETE_ORDER',
        'sales',
        p_sale_id,
        jsonb_build_object(
            'invoice', v_sale.invoice_number,
            'table', v_sale.table_or_reference,
            'subtotal', v_sale.subtotal,
            'total', v_sale.total,
            'status_before_delete', v_sale.status,
            'role', v_role
        ),
        COALESCE(p_reason, 'Eliminado definitivamente por Administrador')
    );

    DELETE FROM public.sale_items WHERE sale_id = p_sale_id;
    DELETE FROM public.sales WHERE id = p_sale_id;

    RETURN jsonb_build_object('ok', true, 'deleted_id', p_sale_id);
END;
$$;

NOTIFY pgrst, 'reload schema';
