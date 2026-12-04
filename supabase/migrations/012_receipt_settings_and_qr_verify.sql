-- ============================================================================
-- MIGRACIÓN 012: Gestión de Recibos (Logo, Dirección, Teléfonos, QR) + Validación Pública
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.receipt_settings (
    id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    business_name TEXT NOT NULL DEFAULT 'ALCALDE LIQUOR BAR',
    business_subtitle TEXT NOT NULL DEFAULT 'Licorera y Barra — Sede Principal',
    nit TEXT DEFAULT '',
    address TEXT DEFAULT '',
    phones TEXT DEFAULT '',
    footer_message TEXT DEFAULT '¡Gracias por su compra!',
    legal_note TEXT DEFAULT 'Prohibido el expendio de bebidas embriagantes a menores de edad — Ley 124 de 1994',
    logo_url TEXT DEFAULT '',
    show_qr BOOLEAN NOT NULL DEFAULT true,
    qr_base_url TEXT DEFAULT '',
    updated_at TIMESTAMPTZ DEFAULT timezone('utc'::text, now()),
    updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.receipt_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.receipt_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "receipt_settings_read_all" ON public.receipt_settings;
CREATE POLICY "receipt_settings_read_all" ON public.receipt_settings
  FOR SELECT TO anon, authenticated USING (true);

DROP POLICY IF EXISTS "receipt_settings_admin_write" ON public.receipt_settings;
CREATE POLICY "receipt_settings_admin_write" ON public.receipt_settings
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin')
        AND active = true
    )
  );

-- RPC pública para validar estado de factura al escanear el QR impreso en el recibo
CREATE OR REPLACE FUNCTION public.verify_invoice_public(p_sale_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_sale RECORD;
    v_target_id UUID := p_sale_id;
    v_merged_id UUID;
    v_items JSONB := '[]'::JSONB;
    v_biz RECORD;
    v_paid BOOLEAN;
BEGIN
    IF p_sale_id IS NULL THEN
        RETURN jsonb_build_object('found', false);
    END IF;

    -- Si la comanda fue absorbida en cobro consolidado de mesa, redirigir a la factura principal
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'sales' AND column_name = 'merged_into_sale_id'
    ) THEN
        EXECUTE 'SELECT merged_into_sale_id FROM public.sales WHERE id = $1' INTO v_merged_id USING p_sale_id;
        IF v_merged_id IS NOT NULL THEN
            v_target_id := v_merged_id;
        END IF;
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = v_target_id;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('found', false);
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'name', COALESCE(p.name, 'Producto'),
                'quantity', si.quantity,
                'subtotal', si.subtotal
            )
            ORDER BY si.id
        ),
        '[]'::JSONB
    )
    INTO v_items
    FROM public.sale_items si
    LEFT JOIN public.products p ON p.id = si.product_id
    WHERE si.sale_id = v_target_id;

    SELECT business_name, business_subtitle, nit, address, phones, logo_url
    INTO v_biz
    FROM public.receipt_settings
    WHERE id = 1;

    v_paid := v_sale.status::text IN ('completada', 'paid', 'completed');

    RETURN jsonb_build_object(
        'found', true,
        'id', v_sale.id,
        'invoice_number', v_sale.invoice_number,
        'status', v_sale.status::text,
        'paid', v_paid,
        'table_or_reference', v_sale.table_or_reference,
        'payment_method', v_sale.payment_method::text,
        'subtotal', COALESCE(v_sale.subtotal, 0),
        'discount', COALESCE(v_sale.discount, 0),
        'tip_amount', COALESCE(v_sale.tip_amount, 0),
        'total', COALESCE(v_sale.total, v_sale.subtotal, 0),
        'created_at', v_sale.created_at,
        'completed_at', COALESCE(v_sale.completed_at, v_sale.paid_at),
        'items', v_items,
        'business', jsonb_build_object(
            'name', COALESCE(v_biz.business_name, 'ALCALDE LIQUOR BAR'),
            'subtitle', COALESCE(v_biz.business_subtitle, ''),
            'nit', COALESCE(v_biz.nit, ''),
            'address', COALESCE(v_biz.address, ''),
            'phones', COALESCE(v_biz.phones, ''),
            'logo_url', COALESCE(v_biz.logo_url, '')
        )
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_invoice_public(UUID) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
