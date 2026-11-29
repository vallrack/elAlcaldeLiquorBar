-- ==============================================================================
-- SISTEMA POS ALCALDELIQUORBAR - SCRIPT SQL MAESTRO PARA SUPABASE (POSTGRESQL)
-- 100% Idempotente y con migración automática de columnas previas
-- ==============================================================================

-- 1. EXTENSIONES
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 2. MIGRACIÓN Y ASEGURAMIENTO DE COLUMNAS (Evita error 42703 column does not exist)
-- Si la base de datos ya tenía tablas previas, garantizamos que todas las columnas existan
-- antes de que las funciones se compilen.

-- Tabla sales
CREATE TABLE IF NOT EXISTS public.sales (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS invoice_number BIGINT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS idempotency_key UUID;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS table_or_reference VARCHAR(120) DEFAULT 'Mostrador';
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS waiter_id UUID;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS cashier_id UUID;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS cash_session_id UUID;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'pendiente';
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS discount NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS total NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50);
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS cash_received NUMERIC(12, 2);
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS change_given NUMERIC(12, 2);
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS created_by UUID DEFAULT auth.uid();
DO $$ BEGIN
  ALTER TABLE public.sales ALTER COLUMN created_by DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN waiter_id DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN cashier_id DROP NOT NULL;
  ALTER TABLE public.sales ALTER COLUMN cash_session_id DROP NOT NULL;
EXCEPTION WHEN others THEN null; END $$;

-- Tabla sale_items
CREATE TABLE IF NOT EXISTS public.sale_items (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS sale_id UUID;
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS product_id UUID;
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS quantity NUMERIC(12, 2) DEFAULT 1;
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS unit_price NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.sale_items ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12, 2) DEFAULT 0.00;

-- Tabla products
CREATE TABLE IF NOT EXISTS public.products (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS barcode VARCHAR(64);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS name VARCHAR(150);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS category_id UUID;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS presentation VARCHAR(50) DEFAULT '750ml';
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS sale_price NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS stock NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS stock_current NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS min_stock_alert NUMERIC(12, 2) DEFAULT 5.00;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_combo BOOLEAN DEFAULT false;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT true;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

-- Tabla profiles
CREATE TABLE IF NOT EXISTS public.profiles (id UUID PRIMARY KEY);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS full_name VARCHAR(150);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS username VARCHAR(60);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS pin_code VARCHAR(6);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS pin_email VARCHAR(150);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS role VARCHAR(50) DEFAULT 'toma_pedidos';
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

-- Tabla cash_sessions
CREATE TABLE IF NOT EXISTS public.cash_sessions (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS cashier_id UUID;
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS initial_cash NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS expected_cash NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS actual_cash NUMERIC(12, 2);
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS difference NUMERIC(12, 2);
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS status VARCHAR(50) DEFAULT 'abierta';
ALTER TABLE public.cash_sessions ADD COLUMN IF NOT EXISTS notes TEXT;

-- Tabla expenses
CREATE TABLE IF NOT EXISTS public.expenses (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS session_id UUID;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS cashier_id UUID;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS category VARCHAR(100);
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS amount NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS from_cash_drawer BOOLEAN DEFAULT true;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

-- Tabla categories
CREATE TABLE IF NOT EXISTS public.categories (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS name VARCHAR(100);
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS slug VARCHAR(100);
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS display_order INT DEFAULT 0;
ALTER TABLE public.categories ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

-- Tabla combo_items
CREATE TABLE IF NOT EXISTS public.combo_items (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.combo_items ADD COLUMN IF NOT EXISTS parent_combo_id UUID;
ALTER TABLE public.combo_items ADD COLUMN IF NOT EXISTS component_product_id UUID;
ALTER TABLE public.combo_items ADD COLUMN IF NOT EXISTS quantity_deducted NUMERIC(12, 2) DEFAULT 1.00;

-- Tabla stock_movements
CREATE TABLE IF NOT EXISTS public.stock_movements (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS product_id UUID;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS type VARCHAR(50);
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS quantity NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS stock_before NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS stock_after NUMERIC(12, 2) DEFAULT 0.00;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS reference_id UUID;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE public.stock_movements ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

-- Tabla audit_logs
CREATE TABLE IF NOT EXISTS public.audit_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS user_id UUID;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS action VARCHAR(100);
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS target_entity VARCHAR(100);
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS target_id UUID;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now());

-- Normalización de tipos para evitar errores 22P02 de enums previos
DO $$ BEGIN
    ALTER TABLE public.sales ALTER COLUMN status DROP DEFAULT;
    ALTER TABLE public.sales ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
    ALTER TABLE public.sales ALTER COLUMN status SET DEFAULT 'pendiente';
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.cash_sessions ALTER COLUMN status DROP DEFAULT;
    ALTER TABLE public.cash_sessions ALTER COLUMN status TYPE VARCHAR(50) USING status::text;
    ALTER TABLE public.cash_sessions ALTER COLUMN status SET DEFAULT 'abierta';
EXCEPTION WHEN others THEN null; END $$;



DO $$ BEGIN
    ALTER TABLE public.sales ALTER COLUMN payment_method DROP DEFAULT;
    ALTER TABLE public.sales ALTER COLUMN payment_method TYPE VARCHAR(50) USING payment_method::text;
EXCEPTION WHEN others THEN null; END $$;

-- Sincronizar datos si venían de versiones con otros nombres de columna
UPDATE public.products SET stock = stock_current WHERE (stock IS NULL OR stock = 0) AND stock_current > 0;
UPDATE public.products SET active = is_active WHERE active IS NULL;
UPDATE public.sales SET completed_at = COALESCE(paid_at, created_at) WHERE completed_at IS NULL;
UPDATE public.cash_sessions SET cashier_id = user_id WHERE cashier_id IS NULL AND user_id IS NOT NULL;
UPDATE public.categories SET slug = lower(regexp_replace(COALESCE(name, 'cat'), '[^a-zA-Z0-9]+', '-', 'g')) WHERE slug IS NULL;

-- 3. SECUENCIA PARA FACTURACIÓN
CREATE SEQUENCE IF NOT EXISTS public.invoice_seq START 101;
ALTER TABLE public.sales ALTER COLUMN invoice_number SET DEFAULT nextval('public.invoice_seq');

-- 4. CATEGORÍAS, LLAVES FORÁNEAS & CONSTRAINTS IDEMPOTENTES
DO $$ BEGIN
    ALTER TABLE public.categories ADD CONSTRAINT uq_categories_slug UNIQUE (slug);
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.categories ADD CONSTRAINT uq_categories_name UNIQUE (name);
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.combo_items ADD CONSTRAINT uq_combo_component UNIQUE (parent_combo_id, component_product_id);
EXCEPTION WHEN others THEN null; END $$;

-- Llaves foráneas para que PostgREST (Supabase) resuelva los joins automáticamente
DO $$ BEGIN
    ALTER TABLE public.products ADD CONSTRAINT fk_products_category FOREIGN KEY (category_id) REFERENCES public.categories(id) ON DELETE SET NULL;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.combo_items ADD CONSTRAINT fk_combo_parent FOREIGN KEY (parent_combo_id) REFERENCES public.products(id) ON DELETE CASCADE;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.combo_items ADD CONSTRAINT fk_combo_component FOREIGN KEY (component_product_id) REFERENCES public.products(id) ON DELETE CASCADE;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.sale_items ADD CONSTRAINT fk_sale_items_sale FOREIGN KEY (sale_id) REFERENCES public.sales(id) ON DELETE CASCADE;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.sale_items ADD CONSTRAINT fk_sale_items_product FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.cash_sessions ADD CONSTRAINT fk_cash_sessions_cashier FOREIGN KEY (cashier_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.expenses ADD CONSTRAINT fk_expenses_session FOREIGN KEY (session_id) REFERENCES public.cash_sessions(id) ON DELETE CASCADE;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.expenses ADD CONSTRAINT fk_expenses_cashier FOREIGN KEY (cashier_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ADD CONSTRAINT fk_stock_movements_product FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.stock_movements ADD CONSTRAINT fk_stock_movements_user FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN others THEN null; END $$;

DO $$ BEGIN
    ALTER TABLE public.audit_logs ADD CONSTRAINT fk_audit_logs_user FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN others THEN null; END $$;

-- 8. TRIGGER DE AUTENTICACIÓN PARA PERFILES
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role_text TEXT;
BEGIN
    v_role_text := COALESCE(NEW.raw_user_meta_data->>'role', 'toma_pedidos');

    BEGIN
        INSERT INTO public.profiles (id, full_name, username, pin_code, pin_email, role, active)
        VALUES (
            NEW.id,
            COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
            COALESCE(NEW.raw_user_meta_data->>'username', split_part(NEW.email, '@', 1)),
            COALESCE(NEW.raw_user_meta_data->>'pin_code', '1234'),
            NEW.email,
            v_role_text::public.user_role,
            true
        )
        ON CONFLICT (id) DO UPDATE SET
            full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
            pin_code = COALESCE(EXCLUDED.pin_code, public.profiles.pin_code),
            pin_email = EXCLUDED.pin_email,
            role = EXCLUDED.role;
    EXCEPTION WHEN others THEN
        INSERT INTO public.profiles (id, full_name, username, pin_code, pin_email, active)
        VALUES (
            NEW.id,
            COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
            COALESCE(NEW.raw_user_meta_data->>'username', split_part(NEW.email, '@', 1)),
            COALESCE(NEW.raw_user_meta_data->>'pin_code', '1234'),
            NEW.email,
            true
        )
        ON CONFLICT (id) DO NOTHING;
    END;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ==============================================================================
-- 9. FUNCIONES RPC ATÓMICAS
-- ==============================================================================

-- A) create_order: Crea comanda pendiente con precio manual opcional, propina voluntaria e idempotencia
DROP FUNCTION IF EXISTS public.create_order(UUID, TEXT, JSONB);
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
BEGIN
    SELECT id INTO v_existing_id FROM public.sales WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('sale_id', v_existing_id, 'idempotent', true);
    END IF;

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
        COALESCE(auth.uid(), (SELECT id FROM public.profiles WHERE role::text IN ('mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)),
        COALESCE(auth.uid(), (SELECT id FROM public.profiles WHERE role::text IN ('mesero', 'super_admin', 'admin', 'cajero') LIMIT 1)),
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

    UPDATE public.sales SET subtotal = v_subtotal, tip_amount = v_tip, total = v_subtotal + v_tip WHERE id = v_sale_id;

    RETURN jsonb_build_object('sale_id', v_sale_id, 'subtotal', v_subtotal, 'tip_amount', v_tip);
END;
$$;

-- B) complete_sale: Cobra la orden, descuenta stock/combos, incluye propina voluntaria, actualiza caja y audita
DROP FUNCTION IF EXISTS public.complete_sale(UUID, UUID, TEXT, NUMERIC, NUMERIC);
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
BEGIN
    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Venta no encontrada'; END IF;
    IF v_sale.status::text IN ('completada', 'paid') THEN RAISE EXCEPTION 'La orden ya fue cobrada previamente'; END IF;

    v_tip := GREATEST(0, COALESCE(p_tip, v_sale.tip_amount, 0));
    v_total := GREATEST(0, v_sale.subtotal - COALESCE(p_discount, 0)) + v_tip;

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
        tip_amount = v_tip,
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
            jsonb_build_object('invoice', v_sale.invoice_number, 'total', v_total, 'tip', v_tip, 'method', p_payment_method));

    RETURN jsonb_build_object(
        'invoice_number', v_sale.invoice_number,
        'total', v_total,
        'tip_amount', v_tip,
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

        IF v_sale.payment_method::text = 'efectivo' AND v_sale.cash_session_id IS NOT NULL THEN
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

-- F) Reportes en tiempo real (RF-18) con zona horaria Colombia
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
      AND (COALESCE(completed_at, created_at) AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

    SELECT COALESCE(SUM(si.quantity * si.unit_cost), 0)
    INTO v_total_cost
    FROM public.sale_items si
    JOIN public.sales s ON s.id = si.sale_id
    WHERE s.status::text IN ('completada', 'paid')
      AND (COALESCE(s.completed_at, s.created_at) AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

    SELECT COALESCE(SUM(amount), 0)
    INTO v_total_expenses
    FROM public.expenses
    WHERE (created_at AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to;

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
      AND (COALESCE(s.completed_at, s.created_at) AT TIME ZONE 'America/Bogota')::date BETWEEN p_date_from AND p_date_to
    GROUP BY p.id, p.name
    ORDER BY SUM(si.quantity) DESC
    LIMIT p_limit;
$$;

-- G) cancel_pending_order: Permite anular una comanda pendiente (super_admin, admin, cajero, mesero)
CREATE OR REPLACE FUNCTION public.cancel_pending_order(p_sale_id UUID, p_reason TEXT DEFAULT 'Anulada por usuario')
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_sale RECORD;
    v_role TEXT;
    v_uid UUID := auth.uid();
BEGIN
    SELECT role::text INTO v_role FROM public.profiles WHERE id = v_uid AND active = true;
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin', 'cajero', 'mesero') THEN
        RAISE EXCEPTION 'Sin permiso para anular comandas';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Comanda no encontrada'; END IF;
    IF v_sale.status::text <> 'pendiente' THEN
        RAISE EXCEPTION 'Solo se pueden anular comandas en estado pendiente';
    END IF;

    UPDATE public.sales SET status = 'anulada' WHERE id = p_sale_id;
    INSERT INTO public.audit_logs (user_id, action, target_entity, target_id, details, reason)
    VALUES (v_uid, 'CANCEL_PENDING_ORDER', 'sales', p_sale_id,
            jsonb_build_object('invoice', v_sale.invoice_number, 'table', v_sale.table_or_reference, 'role', v_role),
            COALESCE(p_reason, 'Anulada desde el sistema'));

    RETURN jsonb_build_object('ok', true, 'id', p_sale_id, 'status', 'anulada');
END;
$$;

-- G2) delete_order: Permite eliminar definitivamente un pedido (SOLO super_admin y admin)
CREATE OR REPLACE FUNCTION public.delete_order(p_sale_id UUID, p_reason TEXT DEFAULT 'Eliminado por administración')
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
    SELECT role::text INTO v_role FROM public.profiles WHERE id = v_uid AND active = true;
    IF v_role IS NULL OR v_role NOT IN ('super_admin', 'admin') THEN
        RAISE EXCEPTION 'Acceso denegado: solo Super Admin y Admin pueden eliminar pedidos permanentemente.';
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
    VALUES (v_uid, 'DELETE_ORDER', 'sales', p_sale_id,
            jsonb_build_object('invoice', v_sale.invoice_number, 'table', v_sale.table_or_reference, 'subtotal', v_sale.subtotal, 'total', v_sale.total, 'status_before_delete', v_sale.status, 'role', v_role),
            COALESCE(p_reason, 'Eliminado definitivamente por Administrador'));

    DELETE FROM public.sale_items WHERE sale_id = p_sale_id;
    DELETE FROM public.sales WHERE id = p_sale_id;

    RETURN jsonb_build_object('ok', true, 'deleted_id', p_sale_id);
END;
$$;

-- H) merge_and_complete_sales: Consolida y cobra todas las comandas de una mesa en una sola factura
DROP FUNCTION IF EXISTS public.merge_and_complete_sales(UUID[], UUID, TEXT, NUMERIC, NUMERIC);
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

-- ==============================================================================
-- 10. FIADOS (CUENTAS CORRIENTES)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.fiados (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  customer_name TEXT NOT NULL,
  phone TEXT,
  notes TEXT,
  total_debt NUMERIC(12,2) DEFAULT 0,
  active BOOLEAN DEFAULT true,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.fiado_transactions (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  fiado_id UUID NOT NULL REFERENCES public.fiados(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('cargo', 'abono')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  description TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.update_fiado_debt()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_fiado_id UUID;
BEGIN
  v_fiado_id := COALESCE(NEW.fiado_id, OLD.fiado_id);
  UPDATE public.fiados SET
    total_debt = (
      SELECT COALESCE(SUM(CASE WHEN type = 'cargo' THEN amount ELSE -amount END), 0)
      FROM public.fiado_transactions
      WHERE fiado_id = v_fiado_id
    ),
    updated_at = now()
  WHERE id = v_fiado_id;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_fiado_debt ON public.fiado_transactions;
CREATE TRIGGER trg_fiado_debt
  AFTER INSERT OR UPDATE OR DELETE ON public.fiado_transactions
  FOR EACH ROW EXECUTE FUNCTION public.update_fiado_debt();

-- ==============================================================================
-- 11. REALTIME & RLS (RF-19)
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

DO $$ BEGIN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.fiados;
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
ALTER TABLE public.fiados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiado_transactions ENABLE ROW LEVEL SECURITY;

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
DROP POLICY IF EXISTS "Admin manage profiles" ON public.profiles;
CREATE POLICY "Admin manage profiles" ON public.profiles FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role::text IN ('super_admin', 'admin') AND p.active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role::text IN ('super_admin', 'admin') AND p.active = true));

DROP POLICY IF EXISTS "Admin manage categories" ON public.categories;
CREATE POLICY "Admin manage categories" ON public.categories FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true));

DROP POLICY IF EXISTS "Admin manage products" ON public.products;
CREATE POLICY "Admin manage products" ON public.products FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true));

DROP POLICY IF EXISTS "Admin manage combos" ON public.combo_items;
CREATE POLICY "Admin manage combos" ON public.combo_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin') AND active = true));

DROP POLICY IF EXISTS "Cashier manage sessions" ON public.cash_sessions;
CREATE POLICY "Cashier manage sessions" ON public.cash_sessions FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier') AND active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier') AND active = true));

DROP POLICY IF EXISTS "Cashier manage expenses" ON public.expenses;
CREATE POLICY "Cashier manage expenses" ON public.expenses FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier') AND active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero', 'cashier') AND active = true));

DROP POLICY IF EXISTS "Manage fiados" ON public.fiados;
CREATE POLICY "Manage fiados" ON public.fiados FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero') AND active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero') AND active = true));

DROP POLICY IF EXISTS "Manage fiado_transactions" ON public.fiado_transactions;
CREATE POLICY "Manage fiado_transactions" ON public.fiado_transactions FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero') AND active = true))
    WITH CHECK (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role::text IN ('super_admin', 'admin', 'cajero') AND active = true));


