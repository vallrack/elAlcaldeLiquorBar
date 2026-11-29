-- Tabla fiados (clientes con cuenta corriente)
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

-- Tabla fiado_transactions
CREATE TABLE IF NOT EXISTS public.fiado_transactions (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  fiado_id UUID NOT NULL REFERENCES public.fiados(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('cargo', 'abono')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  description TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- Función para recalcular total_debt automáticamente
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

-- RLS
ALTER TABLE public.fiados ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiado_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Manage fiados" ON public.fiados;
CREATE POLICY "Manage fiados" ON public.fiados
  FOR ALL TO authenticated
  USING (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true))
  WITH CHECK (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true));

DROP POLICY IF EXISTS "Manage fiado_transactions" ON public.fiado_transactions;
CREATE POLICY "Manage fiado_transactions" ON public.fiado_transactions
  FOR ALL TO authenticated
  USING (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true))
  WITH CHECK (auth.uid() IN (SELECT id FROM public.profiles WHERE role::text IN ('super_admin','admin','cajero') AND active = true));
