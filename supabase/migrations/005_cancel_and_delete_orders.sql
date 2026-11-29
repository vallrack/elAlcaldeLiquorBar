-- ==============================================================================
-- MIGRACIÓN 005: ANULACIÓN Y ELIMINACIÓN DE PEDIDOS CON PERMISOS POR ROL
--
-- REGLAS DE SEGURIDAD:
-- 1. ANULAR pedido (cancel_pending_order):
--    - Permite cambiar el estado a 'anulada' sin borrar el historial.
--    - Roles permitidos: super_admin, admin, cajero, mesero.
--
-- 2. ELIMINAR pedido definitivamente (delete_order):
--    - Borra físicamente el pedido y sus ítems de la base de datos.
--    - Si el pedido ya había sido cobrado, reintegra automáticamente el stock.
--    - Roles permitidos: ÚNICAMENTE super_admin y admin.
--    - El cajero y el mesero NO tienen permiso de eliminación.
-- ==============================================================================

-- ── 1. RPC: cancel_pending_order ──────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.cancel_pending_order(UUID);
DROP FUNCTION IF EXISTS public.cancel_pending_order(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.cancel_pending_order(
    p_sale_id UUID,
    p_reason TEXT DEFAULT 'Anulada por usuario'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_sale RECORD;
    v_role TEXT;
    v_uid UUID := auth.uid();
BEGIN
    -- Verificar rol del usuario: super_admin, admin, cajero y mesero pueden anular
    SELECT role::text INTO v_role FROM public.profiles WHERE id = v_uid AND active = true;
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin', 'cajero', 'mesero') THEN
        RAISE EXCEPTION 'Sin permiso para anular comandas';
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
            'role', v_role
        ),
        COALESCE(p_reason, 'Anulada desde el sistema')
    );

    RETURN jsonb_build_object('ok', true, 'id', p_sale_id, 'status', 'anulada');
END;
$$;

-- ── 2. RPC: delete_order ──────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.delete_order(UUID);
DROP FUNCTION IF EXISTS public.delete_order(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.delete_order(
    p_sale_id UUID,
    p_reason TEXT DEFAULT 'Eliminado por administración'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_sale RECORD;
    v_role TEXT;
    v_uid UUID := auth.uid();
    v_item RECORD;
    v_comp RECORD;
    v_before NUMERIC(12, 2);
BEGIN
    -- ÚNICAMENTE super_admin y admin pueden eliminar
    SELECT role::text INTO v_role FROM public.profiles WHERE id = v_uid AND active = true;
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin') THEN
        RAISE EXCEPTION 'Acceso denegado: solo Super Admin y Admin pueden eliminar pedidos permanentemente.';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'El pedido no existe o ya fue eliminado.';
    END IF;

    -- Si el pedido ya había sido completado y descontado stock, reintegrar antes de borrar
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

    -- Registrar auditoría antes del DELETE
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

    -- Borrar ítems y venta físicamente
    DELETE FROM public.sale_items WHERE sale_id = p_sale_id;
    DELETE FROM public.sales WHERE id = p_sale_id;

    RETURN jsonb_build_object('ok', true, 'deleted_id', p_sale_id);
END;
$$;

-- ── 3. Políticas RLS para actualización y eliminación en sales y sale_items ──
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;

-- Permitir actualizar ventas (ej. anular comanda) a cualquier usuario autenticado
DROP POLICY IF EXISTS "Operatives update sales" ON public.sales;
CREATE POLICY "Operatives update sales" ON public.sales
  FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (true);

-- Permitir eliminar ventas físicamente SOLO a super_admin y admin
DROP POLICY IF EXISTS "Admin delete sales" ON public.sales;
CREATE POLICY "Admin delete sales" ON public.sales
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin')
        AND active = true
    )
  );

-- Políticas en sale_items
DROP POLICY IF EXISTS "Operatives update sale_items" ON public.sale_items;
CREATE POLICY "Operatives update sale_items" ON public.sale_items
  FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Operatives delete sale_items" ON public.sale_items;
CREATE POLICY "Operatives delete sale_items" ON public.sale_items
  FOR DELETE TO authenticated
  USING (true);

NOTIFY pgrst, 'reload schema';
