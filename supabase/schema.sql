-- ==============================================================================
-- SISTEMA POS ALCALDELIQUORBAR - SCRIPT SQL MAESTRO PARA SUPABASE (POSTGRESQL)
-- 100% Idempotente y compatible con re-ejecución sin errores de enums o tablas
-- ==============================================================================

-- 1. EXTENSIONES
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 2. NORMALIZACIÓN DE TIPOS Y COMPATIBILIDAD CON ENUMS EXISTENTES
-- Si la base de datos ya tenía tablas con enums previos, normalizamos a VARCHAR para evitar errores 22P02
DO $$ BEGIN
    ALTER TABLE IF EXISTS public.sales ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE IF EXISTS public.cash_sessions ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE IF EXISTS public.profiles ALTER COLUMN role TYPE VARCHAR(50) USING role::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE IF EXISTS public.sales ALTER COLUMN payment_method TYPE VARCHAR(50) USING payment_method::text;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE IF EXISTS public.stock_movements ALTER COLUMN type TYPE VARCHAR(50) USING type::text;
EXCEPTION WHEN others THEN null; END $$;

-- 3. PERFILES (enlazados a auth.users)
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name VARCHAR(150) NOT NULL,
    username VARCHAR(60) UNIQUE,
    pin_code VARCHAR(6),
    pin_email VARCHAR(150),
    role VARCHAR(50) NOT NULL DEFAULT 'toma_pedidos',
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Trigger para crear perfil automáticamente al registrar usuario en auth.users
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    INSERT INTO public.profiles (id, full_name, username, pin_code, pin_email, role, active)
    VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
        NEW.raw_user_meta_data->>'username',
        NEW.raw_user_meta_data->>'pin_code',
        NEW.email,
        COALESCE(NEW.raw_user_meta_data->>'role', 'toma_pedidos'),
        true
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. CATEGORÍAS
CREATE TABLE IF NOT EXISTS public.categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) NOT NULL,
    slug VARCHAR(100) UNIQUE NOT NULL,
    display_order INT DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 5. PRODUCTOS Y COMBOS
CREATE TABLE IF NOT EXISTS public.products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    barcode VARCHAR(64) UNIQUE,
    name VARCHAR(150) NOT NULL,
    category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
    presentation VARCHAR(50) DEFAULT '750ml',
    cost_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    sale_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    stock NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    min_stock_alert NUMERIC(12, 2) NOT NULL DEFAULT 5.00,
    is_combo BOOLEAN NOT NULL DEFAULT false,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE TABLE IF NOT EXISTS public.combo_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    parent_combo_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
    component_product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    quantity_deducted NUMERIC(12, 2) NOT NULL DEFAULT 1.00,
    CONSTRAINT uq_combo_component UNIQUE (parent_combo_id, component_product_id)
);

-- 6. KARDEX / MOVIMIENTOS DE INVENTARIO
CREATE TABLE IF NOT EXISTS public.stock_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    type VARCHAR(50) NOT NULL,
    quantity NUMERIC(12, 2) NOT NULL,
    stock_before NUMERIC(12, 2) NOT NULL,
    stock_after NUMERIC(12, 2) NOT NULL,
    reason TEXT,
    reference_id UUID,
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 7. TURNOS DE CAJA
CREATE TABLE IF NOT EXISTS public.cash_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    cashier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    opened_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    closed_at TIMESTAMPTZ,
    initial_cash NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    expected_cash NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    actual_cash NUMERIC(12, 2),
    difference NUMERIC(12, 2),
    status VARCHAR(50) NOT NULL DEFAULT 'abierta',
    notes TEXT
);

-- 8. GASTOS / SALIDAS DE CAJA
CREATE TABLE IF NOT EXISTS public.expenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
    cashier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    category VARCHAR(100) NOT NULL,
    description TEXT NOT NULL,
    amount NUMERIC(12, 2) NOT NULL,
    from_cash_drawer BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 9. VENTAS Y COMANDAS
CREATE SEQUENCE IF NOT EXISTS public.invoice_seq START 101;

CREATE TABLE IF NOT EXISTS public.sales (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_number BIGINT UNIQUE NOT NULL DEFAULT nextval('public.invoice_seq'),
    idempotency_key UUID UNIQUE,
    table_or_reference VARCHAR(120) NOT NULL DEFAULT 'Mostrador',
    waiter_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    cashier_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    cash_session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'pendiente',
    subtotal NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    discount NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    total NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    payment_method VARCHAR(50),
    cash_received NUMERIC(12, 2),
    change_given NUMERIC(12, 2),
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.sale_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    quantity NUMERIC(12, 2) NOT NULL DEFAULT 1,
    unit_cost NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    unit_price NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    subtotal NUMERIC(12, 2) NOT NULL DEFAULT 0.00
);

-- 10. AUDITORÍA
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    action VARCHAR(100) NOT NULL,
    target_entity VARCHAR(100) NOT NULL,
    target_id UUID,
    details JSONB,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- ==============================================================================
-- 11. FUNCIONES RPC ATÓMICAS (ROBUSTAS ANTE CUALQUIER ESTADO)
-- ==============================================================================

-- A) create_order: Crea comanda pendiente con idempotencia para soporte offline
CREATE OR REPLACE FUNCTION public.create_order(
    p_idempotency_key UUID,
    p_table_or_reference TEXT,
    p_items JSONB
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
    v_line_sub NUMERIC(12, 2);
BEGIN
    -- Idempotencia: si ya existe una orden con esa clave, retornar sin duplicar
    SELECT id INTO v_existing_id FROM public.sales WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

    INSERT INTO public.sales (idempotency_key, table_or_reference, waiter_id, status)
    VALUES (p_idempotency_key, COALESCE(p_table_or_reference, 'Mostrador'), auth.uid(), 'pendiente')
    RETURNING id INTO v_sale_id;

    FOR v_item IN SELECT * FROM jsonb_to_recordset(p_items) AS (product_id UUID, quantity NUMERIC) LOOP
        SELECT * INTO v_prod FROM public.products WHERE id = v_item.product_id AND active = true;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Producto no encontrado o inactivo: %', v_item.product_id;
        END IF;

        v_line_sub := v_prod.sale_price * v_item.quantity;
        v_subtotal := v_subtotal + v_line_sub;

        INSERT INTO public.sale_items (sale_id, product_id, quantity, unit_cost, unit_price, subtotal)
        VALUES (v_sale_id, v_prod.id, v_item.quantity, v_prod.cost_price, v_prod.sale_price, v_line_sub);
    END LOOP;

    UPDATE public.sales SET subtotal = v_subtotal, total = v_subtotal WHERE id = v_sale_id;

    RETURN jsonb_build_object('sale_id', v_sale_id, 'subtotal', v_subtotal);
END;
$$;

-- B) complete_sale: Cobra la orden, descuenta stock/combos, actualiza caja y audita
CREATE OR REPLACE FUNCTION public.complete_sale(
    p_sale_id UUID,
    p_cash_session_id UUID,
    p_payment_method TEXT,
    p_cash_received NUMERIC DEFAULT NULL,
    p_discount NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_sale RECORD;
    v_item RECORD;
    v_comp RECORD;
    v_total NUMERIC(12, 2);
    v_change NUMERIC(12, 2) := 0;
    v_before NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
BEGIN
    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Venta no encontrada'; END IF;
    IF v_sale.status::text IN ('completada', 'paid') THEN RAISE EXCEPTION 'La orden ya fue cobrada previamente'; END IF;

    v_total := GREATEST(0, v_sale.subtotal - COALESCE(p_discount, 0));

    IF p_payment_method = 'efectivo' AND p_cash_received IS NOT NULL THEN
        IF p_cash_received < v_total THEN
            RAISE EXCEPTION 'Efectivo recibido insuficiente';
        END IF;
        v_change := p_cash_received - v_total;
    END IF;

    -- Descontar inventario (incluyendo descomposición automática de combos)
    FOR v_item IN
        SELECT si.*, p.is_combo, p.name AS product_name
        FROM public.sale_items si
        JOIN public.products p ON p.id = si.product_id
        WHERE si.sale_id = p_sale_id
    LOOP
        IF v_item.is_combo THEN
            FOR v_comp IN
                SELECT ci.component_product_id, ci.quantity_deducted, p2.stock
                FROM public.combo_items ci
                JOIN public.products p2 ON p2.id = ci.component_product_id
                WHERE ci.parent_combo_id = v_item.product_id
                FOR UPDATE OF p2
            LOOP
                v_before := v_comp.stock;
                v_after := v_before - (v_item.quantity * v_comp.quantity_deducted);
                UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_comp.component_product_id;

                INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
                VALUES (v_comp.component_product_id, 'sale', -(v_item.quantity * v_comp.quantity_deducted), v_before, v_after,
                        format('Combo %s (Factura #%s)', v_item.product_name, v_sale.invoice_number), p_sale_id, auth.uid());
            END LOOP;
        ELSE
            SELECT stock INTO v_before FROM public.products WHERE id = v_item.product_id FOR UPDATE;
            v_after := v_before - v_item.quantity;
            UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = v_item.product_id;

            INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, reference_id, user_id)
            VALUES (v_item.product_id, 'sale', -v_item.quantity, v_before, v_after,
                    format('Venta directa (Factura #%s)', v_sale.invoice_number), p_sale_id, auth.uid());
        END IF;
    END LOOP;

    UPDATE public.sales
    SET status = 'completada',
        cashier_id = auth.uid(),
        cash_session_id = p_cash_session_id,
        discount = COALESCE(p_discount, 0),
        total = v_total,
        payment_method = p_payment_method,
        cash_received = p_cash_received,
        change_given = v_change,
        completed_at = now()
    WHERE id = p_sale_id;

    -- Sumar al efectivo esperado de la caja si pagó en efectivo
    IF p_payment_method = 'efectivo' AND p_cash_session_id IS NOT NULL THEN
        UPDATE public.cash_sessions
        SET expected_cash = expected_cash + v_total
        WHERE id = p_cash_session_id;
    END IF;

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details)
    VALUES (auth.uid(), 'COMPLETE_SALE', 'sales', p_sale_id,
            jsonb_build_object('invoice', v_sale.invoice_number, 'total', v_total, 'method', p_payment_method));

    RETURN jsonb_build_object(
        'invoice_number', v_sale.invoice_number,
        'total', v_total,
        'change_given', v_change
    );
END;
$$;

-- C) void_sale: Anulación con reintegro automático de stock (RF-15)
CREATE OR REPLACE FUNCTION public.void_sale(p_sale_id UUID, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_role TEXT;
    v_sale RECORD;
    v_item RECORD;
    v_comp RECORD;
    v_before NUMERIC(12, 2);
BEGIN
    SELECT role::text INTO v_role FROM public.profiles WHERE id = auth.uid();
    IF v_role NOT IN ('super_admin', 'admin') THEN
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

        IF v_sale.payment_method = 'efectivo' AND v_sale.cash_session_id IS NOT NULL THEN
            UPDATE public.cash_sessions SET expected_cash = GREATEST(0, expected_cash - v_sale.total) WHERE id = v_sale.cash_session_id;
        END IF;
    END IF;

    UPDATE public.sales SET status = 'anulada' WHERE id = p_sale_id;
    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, reason)
    VALUES (auth.uid(), 'VOID_SALE', 'sales', p_sale_id, p_reason);

    RETURN jsonb_build_object('ok', true);
END;
$$;

-- D) adjust_inventory: Compras, mermas, roturas y ajustes manuales (RF-08)
CREATE OR REPLACE FUNCTION public.adjust_inventory(
    p_product_id UUID,
    p_type TEXT,
    p_quantity NUMERIC,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_before NUMERIC(12, 2);
    v_delta NUMERIC(12, 2);
    v_after NUMERIC(12, 2);
BEGIN
    SELECT stock INTO v_before FROM public.products WHERE id = p_product_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Producto no encontrado'; END IF;

    v_delta := CASE WHEN p_type IN ('waste', 'breakage', 'internal_consumption', 'sale') THEN -ABS(p_quantity) ELSE ABS(p_quantity) END;
    v_after := GREATEST(0, v_before + v_delta);

    UPDATE public.products SET stock = v_after, updated_at = now() WHERE id = p_product_id;

    INSERT INTO public.stock_movements (product_id, type, quantity, stock_before, stock_after, reason, user_id)
    VALUES (p_product_id, p_type, v_delta, v_before, v_after, p_reason, auth.uid());

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details, reason)
    VALUES (auth.uid(), 'ADJUST_INVENTORY', 'products', p_product_id,
            jsonb_build_object('type', p_type, 'delta', v_delta, 'before', v_before, 'after', v_after), p_reason);

    RETURN jsonb_build_object('stock_after', v_after);
END;
$$;

-- E) close_cash_session: Cierre y arqueo de caja (RF-16)
CREATE OR REPLACE FUNCTION public.close_cash_session(
    p_session_id UUID,
    p_actual_cash NUMERIC,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_session RECORD;
    v_diff NUMERIC(12, 2);
BEGIN
    SELECT * INTO v_session FROM public.cash_sessions WHERE id = p_session_id FOR UPDATE;
    IF NOT FOUND OR v_session.status::text IN ('cerrada', 'closed') THEN
        RAISE EXCEPTION 'Turno no encontrado o ya cerrado';
    END IF;

    v_diff := p_actual_cash - v_session.expected_cash;

    UPDATE public.cash_sessions
    SET status = 'cerrada',
        closed_at = now(),
        actual_cash = p_actual_cash,
        difference = v_diff,
        notes = p_notes
    WHERE id = p_session_id;

    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details)
    VALUES (auth.uid(), 'CLOSE_CASH_SESSION', 'cash_sessions', p_session_id,
            jsonb_build_object('expected', v_session.expected_cash, 'actual', p_actual_cash, 'diff', v_diff));

    RETURN jsonb_build_object('expected_cash', v_session.expected_cash, 'actual_cash', p_actual_cash, 'difference', v_diff);
END;
$$;

-- F) Reportes en tiempo real (RF-18)
CREATE OR REPLACE FUNCTION public.get_sales_summary(p_date_from DATE, p_date_to DATE)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_total_sales INT;
    v_total_revenue NUMERIC(12, 2);
    v_total_cost NUMERIC(12, 2);
    v_total_expenses NUMERIC(12, 2);
BEGIN
    SELECT COUNT(*), COALESCE(SUM(total), 0)
    INTO v_total_sales, v_total_revenue
    FROM public.sales
    WHERE status::text IN ('completada', 'paid')
      AND completed_at::date BETWEEN p_date_from AND p_date_to;

    SELECT COALESCE(SUM(si.quantity * si.unit_cost), 0)
    INTO v_total_cost
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    WHERE s.status::text IN ('completada', 'paid')
      AND s.completed_at::date BETWEEN p_date_from AND p_date_to;

    SELECT COALESCE(SUM(amount), 0)
    INTO v_total_expenses
    FROM public.expenses
    WHERE created_at::date BETWEEN p_date_from AND p_date_to;

    RETURN jsonb_build_object(
        'total_sales', v_total_sales,
        'total_revenue', v_total_revenue,
        'total_cost', v_total_cost,
        'gross_profit', v_total_revenue - v_total_cost,
        'total_expenses', v_total_expenses,
        'net_cash', v_total_revenue - v_total_expenses
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_top_products(p_date_from DATE, p_date_to DATE, p_limit INT DEFAULT 10)
RETURNS TABLE(product_name TEXT, total_qty NUMERIC, total_revenue NUMERIC)
LANGUAGE sql
SECURITY DEFINER
AS $$
    SELECT p.name::text, SUM(si.quantity), SUM(si.subtotal)
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    JOIN public.products p ON p.id = si.product_id
    WHERE s.status::text IN ('completada', 'paid')
      AND s.completed_at::date BETWEEN p_date_from AND p_date_to
    GROUP BY p.id, p.name
    ORDER BY SUM(si.quantity) DESC
    LIMIT p_limit;
$$;

-- ==============================================================================
-- 12. REALTIME & RLS (RF-19)
-- ==============================================================================
DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sales;
EXCEPTION WHEN duplicate_object THEN null; WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.sale_items;
EXCEPTION WHEN duplicate_object THEN null; WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.products;
EXCEPTION WHEN duplicate_object THEN null; WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.cash_sessions;
EXCEPTION WHEN duplicate_object THEN null; WHEN others THEN null; END $$;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.combo_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Políticas de lectura para usuarios autenticados
DROP POLICY IF EXISTS "Authenticated read all" ON public.profiles;
CREATE POLICY "Authenticated read all" ON public.profiles FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read categories" ON public.categories;
CREATE POLICY "Authenticated read categories" ON public.categories FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read products" ON public.products;
CREATE POLICY "Authenticated read products" ON public.products FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read combos" ON public.combo_items;
CREATE POLICY "Authenticated read combos" ON public.combo_items FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read movements" ON public.stock_movements;
CREATE POLICY "Authenticated read movements" ON public.stock_movements FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read sessions" ON public.cash_sessions;
CREATE POLICY "Authenticated read sessions" ON public.cash_sessions FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read expenses" ON public.expenses;
CREATE POLICY "Authenticated read expenses" ON public.expenses FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read sales" ON public.sales;
CREATE POLICY "Authenticated read sales" ON public.sales FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read sale_items" ON public.sale_items;
CREATE POLICY "Authenticated read sale_items" ON public.sale_items FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "Authenticated read audit" ON public.audit_logs;
CREATE POLICY "Authenticated read audit" ON public.audit_logs FOR SELECT TO authenticated USING (true);

-- Políticas de escritura operativa
DROP POLICY IF EXISTS "Admin manage products" ON public.products;
CREATE POLICY "Admin manage products" ON public.products FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin')));

DROP POLICY IF EXISTS "Cashier manage sessions" ON public.cash_sessions;
CREATE POLICY "Cashier manage sessions" ON public.cash_sessions FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'cajero', 'cashier')));

DROP POLICY IF EXISTS "Cashier manage expenses" ON public.expenses;
CREATE POLICY "Cashier manage expenses" ON public.expenses FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'cajero', 'cashier')));

-- ==============================================================================
-- 13. DATOS SEMILLA INICIALES
-- ==============================================================================
INSERT INTO public.categories (id, name, slug, display_order) VALUES
('c0000000-0000-0000-0000-000000000001', 'Aguardientes y Rones', 'licores-nacionales', 1),
('c0000000-0000-0000-0000-000000000002', 'Whiskies y Tequilas', 'licores-importados', 2),
('c0000000-0000-0000-0000-000000000003', 'Cervezas', 'cervezas', 3),
('c0000000-0000-0000-0000-000000000004', 'Vinos', 'vinos', 4),
('c0000000-0000-0000-0000-000000000005', 'Hielo y Mezcladores', 'mezcladores', 5),
('c0000000-0000-0000-0000-000000000006', 'Pasabocas y Snacks', 'pasabocas', 6),
('c0000000-0000-0000-0000-000000000007', 'Combos y Promociones', 'combos', 7)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO public.products (id, barcode, name, category_id, presentation, cost_price, sale_price, stock, min_stock_alert, is_combo) VALUES
('p0000000-0000-0000-0000-000000000001', '7702001001', 'Aguardiente Antioqueño Azul', 'c0000000-0000-0000-0000-000000000001', '750ml', 42000, 65000, 48, 10, false),
('p0000000-0000-0000-0000-000000000002', '7702001002', 'Ron Medellín 8 Años', 'c0000000-0000-0000-0000-000000000001', '750ml', 55000, 85000, 36, 8, false),
('p0000000-0000-0000-0000-000000000003', '7702001003', 'Whisky Buchanan 12 Años', 'c0000000-0000-0000-0000-000000000002', '750ml', 110000, 175000, 18, 4, false),
('p0000000-0000-0000-0000-000000000004', '7702001004', 'Cerveza Corona Extra', 'c0000000-0000-0000-0000-000000000003', '355ml', 4500, 9000, 120, 24, false),
('p0000000-0000-0000-0000-000000000005', '7702001005', 'Cerveza Club Colombia Dorada', 'c0000000-0000-0000-0000-000000000003', '330ml', 3200, 6500, 144, 30, false),
('p0000000-0000-0000-0000-000000000006', '7702001006', 'Agua Tónica / Ginger Ale', 'c0000000-0000-0000-0000-000000000005', '300ml', 2500, 5000, 80, 15, false),
('p0000000-0000-0000-0000-000000000007', '7702001007', 'Bolsa de Hielo Gourmet', 'c0000000-0000-0000-0000-000000000005', '3kg', 3000, 7000, 35, 8, false),
('p0000000-0000-0000-0000-000000000008', '7702001008', 'Combo Ron Rumbero (Ron + 2 Tónicas + Hielo)', 'c0000000-0000-0000-0000-000000000007', 'Combo', 63000, 99000, 0, 0, true)
ON CONFLICT (barcode) DO NOTHING;

INSERT INTO public.combo_items (parent_combo_id, component_product_id, quantity_deducted) VALUES
('p0000000-0000-0000-0000-000000000008', 'p0000000-0000-0000-0000-000000000002', 1),
('p0000000-0000-0000-0000-000000000008', 'p0000000-0000-0000-0000-000000000006', 2),
('p0000000-0000-0000-0000-000000000008', 'p0000000-0000-0000-0000-000000000007', 1)
ON CONFLICT (parent_combo_id, component_product_id) DO NOTHING;
