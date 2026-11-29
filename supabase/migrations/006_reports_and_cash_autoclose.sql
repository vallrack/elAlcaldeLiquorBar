-- ==============================================================================
-- MIGRACIÓN 006: REPORTES, ANULADOS/ELIMINADOS Y CIERRE AUTOMÁTICO DE CAJA
-- Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ==============================================================================

-- ── 0. Normalizar tipos ENUM -> VARCHAR(50) en sales y cash_sessions ──────────
-- Si sales.status o cash_sessions.status seguían como ENUM (sale_status),
-- eliminamos temporalmente sus políticas RLS para convertirlas a VARCHAR(50)
-- sin error 0A000 ni 22P02 ("invalid input value for enum sale_status: completada").
DO $$
DECLARE
    pol RECORD;
BEGIN
    FOR pol IN (
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN ('sales', 'cash_sessions', 'sale_items', 'expenses', 'stock_movements')
    ) LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
    END LOOP;
END $$;

DO $$ BEGIN
    ALTER TABLE public.sales ALTER COLUMN status DROP DEFAULT;
    ALTER TABLE public.sales ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
    ALTER TABLE public.sales ALTER COLUMN status SET DEFAULT 'pendiente';
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.sales ALTER COLUMN payment_method DROP DEFAULT;
    ALTER TABLE public.sales ALTER COLUMN payment_method TYPE VARCHAR(50) USING payment_method::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.cash_sessions ALTER COLUMN status DROP DEFAULT;
    ALTER TABLE public.cash_sessions ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
    ALTER TABLE public.cash_sessions ALTER COLUMN status SET DEFAULT 'abierta';
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ALTER COLUMN type DROP DEFAULT;
    ALTER TABLE public.stock_movements ALTER COLUMN type TYPE VARCHAR(50) USING type::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ALTER COLUMN user_id DROP NOT NULL;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ALTER COLUMN created_by DROP NOT NULL;
EXCEPTION WHEN others THEN null; END $$;

-- Asegurar que enum sale_status también acepte todos los valores si alguna columna/vista aún lo usa
DO $$ BEGIN
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'completada';
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'anulada';
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'pendiente';
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'paid';
EXCEPTION WHEN others THEN null; END $$;

-- Recrear políticas RLS limpias en sales, sale_items, cash_sessions, expenses y stock_movements
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated read sales" ON public.sales FOR SELECT TO authenticated USING (true);
CREATE POLICY "Operatives insert sales" ON public.sales FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "Operatives update sales" ON public.sales FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Admin delete sales" ON public.sales FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true
    )
  );

CREATE POLICY "Authenticated read sale_items" ON public.sale_items FOR SELECT TO authenticated USING (true);
CREATE POLICY "Operatives insert sale_items" ON public.sale_items FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "Operatives update sale_items" ON public.sale_items FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Operatives delete sale_items" ON public.sale_items FOR DELETE TO authenticated USING (true);

CREATE POLICY "Cashier manage sessions" ON public.cash_sessions FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Cashier manage expenses" ON public.expenses FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated manage stock_movements" ON public.stock_movements FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ── 0. Normalizar tipos ENUM -> VARCHAR(50) en sales y cash_sessions ──────────
-- Si sales.status o cash_sessions.status seguían como ENUM (sale_status),
-- eliminamos temporalmente sus políticas RLS para convertirlas a VARCHAR(50)
-- sin error 0A000 ni 22P02 ("invalid input value for enum sale_status: completada").
DO $$
DECLARE
    pol RECORD;
BEGIN
    FOR pol IN (
        SELECT tablename, policyname
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename IN ('sales', 'cash_sessions', 'sale_items', 'expenses', 'stock_movements')
    ) LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
    END LOOP;
END $$;

DO $$ BEGIN
    ALTER TABLE public.sales ALTER COLUMN status DROP DEFAULT;
    ALTER TABLE public.sales ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
    ALTER TABLE public.sales ALTER COLUMN status SET DEFAULT 'pendiente';
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.sales ALTER COLUMN payment_method DROP DEFAULT;
    ALTER TABLE public.sales ALTER COLUMN payment_method TYPE VARCHAR(50) USING payment_method::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.cash_sessions ALTER COLUMN status DROP DEFAULT;
    ALTER TABLE public.cash_sessions ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
    ALTER TABLE public.cash_sessions ALTER COLUMN status SET DEFAULT 'abierta';
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ALTER COLUMN type DROP DEFAULT;
    ALTER TABLE public.stock_movements ALTER COLUMN type TYPE VARCHAR(50) USING type::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ALTER COLUMN user_id DROP NOT NULL;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ALTER COLUMN created_by DROP NOT NULL;
EXCEPTION WHEN others THEN null; END $$;

-- Asegurar que enum sale_status también acepte todos los valores si alguna columna/vista aún lo usa
DO $$ BEGIN
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'completada';
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'anulada';
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'pendiente';
    ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'paid';
EXCEPTION WHEN others THEN null; END $$;

-- Recrear políticas RLS limpias en sales, sale_items, cash_sessions, expenses y stock_movements
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Authenticated read sales" ON public.sales FOR SELECT TO authenticated USING (true);
CREATE POLICY "Operatives insert sales" ON public.sales FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "Operatives update sales" ON public.sales FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Admin delete sales" ON public.sales FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true
    )
  );

CREATE POLICY "Authenticated read sale_items" ON public.sale_items FOR SELECT TO authenticated USING (true);
CREATE POLICY "Operatives insert sale_items" ON public.sale_items FOR INSERT TO authenticated WITH CHECK (true);
CREATE POLICY "Operatives update sale_items" ON public.sale_items FOR UPDATE TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Operatives delete sale_items" ON public.sale_items FOR DELETE TO authenticated USING (true);

CREATE POLICY "Cashier manage sessions" ON public.cash_sessions FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Cashier manage expenses" ON public.expenses FOR ALL TO authenticated USING (true) WITH CHECK (true);
CREATE POLICY "Authenticated manage stock_movements" ON public.stock_movements FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- ── 1. Garantizar columnas y FK en audit_logs ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.audit_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS action VARCHAR(100);
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS target_entity VARCHAR(100);
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS target_id UUID;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

-- Limpiar user_id huérfanos para que la llave foránea nunca falle
UPDATE public.audit_logs
SET user_id = NULL
WHERE user_id IS NOT NULL
  AND user_id NOT IN (SELECT id FROM public.profiles);

DO $$ BEGIN
    ALTER TABLE public.audit_logs DROP CONSTRAINT IF EXISTS fk_audit_logs_user;
    ALTER TABLE public.audit_logs
      ADD CONSTRAINT fk_audit_logs_user
      FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN others THEN null; END $$;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated read audit" ON public.audit_logs;
CREATE POLICY "Authenticated read audit" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Authenticated insert audit" ON public.audit_logs;
CREATE POLICY "Authenticated insert audit" ON public.audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (true);

-- ── 2. Columnas y tabla para Cierre Automático de Caja ────────────────────────
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS auto_closed BOOLEAN DEFAULT false;

CREATE TABLE IF NOT EXISTS public.cash_settings (
    id INT PRIMARY KEY DEFAULT 1,
    auto_close_enabled BOOLEAN NOT NULL DEFAULT true,
    auto_close_time TIME NOT NULL DEFAULT '03:00:00',
    timezone TEXT NOT NULL DEFAULT 'America/Bogota',
    updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()),
    updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.cash_settings (id, auto_close_enabled, auto_close_time, timezone)
VALUES (1, true, '03:00:00', 'America/Bogota')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.cash_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated read cash_settings" ON public.cash_settings;
CREATE POLICY "Authenticated read cash_settings" ON public.cash_settings
  FOR SELECT TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Admin manage cash_settings" ON public.cash_settings;
CREATE POLICY "Admin manage cash_settings" ON public.cash_settings
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true
    )
  );

-- ── 3. RPC close_cash_session (manual) y auto_close_expired_cash_sessions ─────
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

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details, reason)
    VALUES (
        auth.uid(),
        'CLOSE_CASH_SESSION',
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

    RETURN jsonb_build_object(
        'expected_cash', v_session.expected_cash,
        'actual_cash', p_actual_cash,
        'difference', v_diff
    );
END;
$$;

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
BEGIN
    SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    IF NOT FOUND THEN
        INSERT INTO public.cash_settings (id, auto_close_enabled, auto_close_time, timezone)
        VALUES (1, true, '03:00:00', 'America/Bogota')
        ON CONFLICT (id) DO NOTHING;
        SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    END IF;

    IF NOT COALESCE(v_settings.auto_close_enabled, false) THEN
        RETURN jsonb_build_object('closed_count', 0, 'enabled', false);
    END IF;

    -- Calcular el corte más reciente en horario Colombia
    v_now_bogota := timezone(COALESCE(v_settings.timezone, 'America/Bogota'), now());
    v_cutoff_bogota := date_trunc('day', v_now_bogota) + v_settings.auto_close_time;

    IF v_now_bogota::time < v_settings.auto_close_time THEN
        v_cutoff_bogota := v_cutoff_bogota - interval '1 day';
    END IF;

    v_cutoff_utc := v_cutoff_bogota AT TIME ZONE COALESCE(v_settings.timezone, 'America/Bogota');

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

        INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details, reason)
        VALUES (
            COALESCE(v_sess.cashier_id, v_sess.user_id),
            'AUTO_CLOSE_CASH_SESSION',
            'cash_sessions',
            v_sess.id,
            jsonb_build_object(
                'opened_at', v_sess.opened_at,
                'cutoff_utc', v_cutoff_utc,
                'expected', v_expected,
                'auto_close_time', to_char(v_settings.auto_close_time, 'HH24:MI')
            ),
            'Cierre automático por horario cumplido'
        );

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

-- Programar pg_cron si está disponible en la instancia Supabase (no falla si no existe)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule('auto-close-cash-sessions');
        PERFORM cron.schedule(
            'auto-close-cash-sessions',
            '*/10 * * * *',
            'SELECT public.auto_close_expired_cash_sessions();'
        );
    END IF;
EXCEPTION WHEN others THEN NULL;
END $$;

-- ── 4. RPCs de Reportes (get_sales_summary, get_top_products) ─────────────────
CREATE OR REPLACE FUNCTION public.get_sales_summary(p_date_from DATE, p_date_to DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_total_sales INT := 0;
    v_total_revenue NUMERIC(12, 2) := 0;
    v_total_cost NUMERIC(12, 2) := 0;
    v_total_expenses NUMERIC(12, 2) := 0;
    v_cancelled_count INT := 0;
    v_cancelled_total NUMERIC(12, 2) := 0;
    v_deleted_count INT := 0;
BEGIN
    SELECT COUNT(*), COALESCE(SUM(COALESCE(total, subtotal, 0)), 0)
    INTO v_total_sales, v_total_revenue
    FROM public.sales
    WHERE status::text IN ('completada', 'paid')
      AND (COALESCE(completed_at, paid_at, created_at) AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

    SELECT COALESCE(SUM(si.quantity * COALESCE(si.unit_cost, 0)), 0)
    INTO v_total_cost
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    WHERE s.status::text IN ('completada', 'paid')
      AND (COALESCE(s.completed_at, s.paid_at, s.created_at) AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

    SELECT COALESCE(SUM(amount), 0)
    INTO v_total_expenses
    FROM public.expenses
    WHERE (created_at AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

    SELECT COUNT(*), COALESCE(SUM(COALESCE(total, subtotal, 0)), 0)
    INTO v_cancelled_count, v_cancelled_total
    FROM public.sales
    WHERE status::text IN ('anulada', 'cancelled')
      AND (COALESCE(completed_at, created_at) AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

    SELECT COUNT(*)
    INTO v_deleted_count
    FROM public.audit_logs
    WHERE action = 'DELETE_ORDER'
      AND (created_at AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

    RETURN jsonb_build_object(
        'total_sales', v_total_sales,
        'total_revenue', v_total_revenue,
        'total_cost', v_total_cost,
        'gross_profit', v_total_revenue - v_total_cost,
        'total_expenses', v_total_expenses,
        'net_cash', v_total_revenue - v_total_expenses,
        'cancelled_count', v_cancelled_count,
        'cancelled_total', v_cancelled_total,
        'deleted_count', v_deleted_count
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_top_products(p_date_from DATE, p_date_to DATE, p_limit INT DEFAULT 10)
RETURNS TABLE(product_name TEXT, total_qty NUMERIC, total_revenue NUMERIC)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT p.name::text, COALESCE(SUM(si.quantity), 0), COALESCE(SUM(si.subtotal), 0)
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    JOIN public.products p ON p.id = si.product_id
    WHERE s.status::text IN ('completada', 'paid')
      AND (COALESCE(s.completed_at, s.paid_at, s.created_at) AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to
    GROUP BY p.id, p.name
    ORDER BY SUM(si.quantity) DESC
    LIMIT p_limit;
$$;

-- ── 5. Actualizar cancel_pending_order, void_sale y delete_order con detalles completos ──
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
            'total', COALESCE(v_sale.total, v_sale.subtotal, 0),
            'role', COALESCE(v_role, 'authenticated'),
            'actor_name', COALESCE(v_name, 'Usuario')
        ),
        COALESCE(p_reason, 'Anulada desde el sistema')
    );

    RETURN jsonb_build_object('ok', true, 'id', p_sale_id, 'status', 'anulada');
END;
$$;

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
BEGIN
    SELECT role::text, full_name INTO v_role, v_name FROM public.profiles WHERE id = auth.uid();
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin') THEN
        RAISE EXCEPTION 'Solo Super Admin o Admin pueden anular facturas';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND OR v_sale.status::text IN ('anulada', 'cancelled') THEN
        RAISE EXCEPTION 'Venta no válida para anular';
    END IF;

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

        IF v_sale.payment_method::text = 'efectivo' AND v_sale.cash_session_id IS NOT NULL THEN
            UPDATE public.cash_sessions SET expected_cash = GREATEST(0, expected_cash - v_sale.total) WHERE id = v_sale.cash_session_id;
        END IF;
    END IF;

    UPDATE public.sales SET status = 'anulada' WHERE id = p_sale_id;
    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details, reason)
    VALUES (
        auth.uid(),
        'VOID_SALE',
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

-- ── 6. RPCs complete_sale y merge_and_complete_sales blindadas ────────────────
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

    UPDATE public.sales
    SET status = 'completada',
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

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details)
    VALUES (
        v_actor_id,
        'COMPLETE_SALE',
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
        UPDATE public.sales SET subtotal = v_new_subtotal, tip_amount = v_sum_tips, total = v_new_subtotal + v_sum_tips WHERE id = v_primary_id;
    END IF;

    RETURN public.complete_sale(v_primary_id, p_cash_session_id, p_payment_method, p_cash_received, p_discount, COALESCE(p_tip, v_sum_tips));
END;
$$;

-- Permisos de ejecución explícitos
GRANT EXECUTE ON FUNCTION public.get_sales_summary(DATE, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_top_products(DATE, DATE, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.close_cash_session(UUID, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.auto_close_expired_cash_sessions() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_pending_order(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.void_sale(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.delete_order(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC, NUMERIC) TO authenticated;

NOTIFY pgrst, 'reload schema';
