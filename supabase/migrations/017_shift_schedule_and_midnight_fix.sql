-- ============================================================================
-- MIGRACIÓN 017:
--   1. Agrega `shift_start_time` a `cash_settings` para definir inicio y fin de turno
--      (ej. 18:00 → 03:00 cruzando medianoche sin cortar ventas a las 12:00 AM).
--   2. Permite que `super_admin`, `admin` y `cajero` configuren el horario del turno.
--   3. Mantiene `auto_close_expired_cash_sessions` respetando la hora de fin del turno
--      y ejecutando el reinicio operativo (`reset_shift_operational_state`) al cerrar.
-- 100% Idempotente. Ejecutar en Supabase Dashboard → SQL Editor → Run
-- ============================================================================

ALTER TABLE public.cash_settings
  ADD COLUMN IF NOT EXISTS shift_start_time TIME NOT NULL DEFAULT '18:00:00';

UPDATE public.cash_settings
SET shift_start_time = COALESCE(shift_start_time, '18:00:00'::time)
WHERE id = 1;

-- Permitir a super_admin, admin y cajero gestionar la configuración de horario del turno
ALTER TABLE public.cash_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin manage cash_settings" ON public.cash_settings;
DROP POLICY IF EXISTS "Staff manage cash_settings" ON public.cash_settings;
CREATE POLICY "Staff manage cash_settings" ON public.cash_settings
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero')
        AND active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.profiles
      WHERE id = auth.uid()
        AND role::text IN ('super_admin', 'admin', 'cajero')
        AND active = true
    )
  );

-- Actualizar auto_close_expired_cash_sessions devolviendo también shift_start_time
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
    v_tz TEXT;
    v_has_other_open BOOLEAN := false;
    v_reset JSONB := jsonb_build_object('cancelled_pending_count', 0, 'released_tables_count', 0);
BEGIN
    SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    IF NOT FOUND THEN
        INSERT INTO public.cash_settings (id, auto_close_enabled, shift_start_time, auto_close_time, timezone)
        VALUES (1, true, '18:00:00', '03:00:00', 'America/Bogota')
        ON CONFLICT (id) DO NOTHING;
        SELECT * INTO v_settings FROM public.cash_settings WHERE id = 1;
    END IF;

    IF NOT COALESCE(v_settings.auto_close_enabled, false) THEN
        RETURN jsonb_build_object(
            'closed_count', 0,
            'enabled', false,
            'shift_start_time', to_char(COALESCE(v_settings.shift_start_time, '18:00:00'::time), 'HH24:MI'),
            'auto_close_time', to_char(COALESCE(v_settings.auto_close_time, '03:00:00'::time), 'HH24:MI')
        );
    END IF;

    v_tz := COALESCE(NULLIF(v_settings.timezone, ''), 'America/Bogota');
    v_now_bogota := timezone(v_tz, now());
    v_cutoff_bogota := date_trunc('day', v_now_bogota) + v_settings.auto_close_time;

    -- Si aún no llegamos a la hora de fin de hoy (ej. 00:30 AM cuando el fin es 03:00 AM),
    -- el último cierre programado fue el de ayer; nunca corta a medianoche.
    IF v_now_bogota::time < v_settings.auto_close_time THEN
        v_cutoff_bogota := v_cutoff_bogota - interval '1 day';
    END IF;

    v_cutoff_utc := v_cutoff_bogota AT TIME ZONE v_tz;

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

        BEGIN
            INSERT INTO public.audit_logs (user_id, action, entity, target_entity, target_id, details, reason)
            VALUES (
                COALESCE(v_sess.cashier_id, v_sess.user_id),
                'AUTO_CLOSE_CASH_SESSION',
                'cash_sessions',
                'cash_sessions',
                v_sess.id,
                jsonb_build_object(
                    'opened_at', v_sess.opened_at,
                    'cutoff_utc', v_cutoff_utc,
                    'expected', v_expected,
                    'auto_closed', true,
                    'shift_start_time', to_char(COALESCE(v_settings.shift_start_time, '18:00:00'::time), 'HH24:MI'),
                    'auto_close_time', to_char(v_settings.auto_close_time, 'HH24:MI')
                ),
                'Cierre automático por horario cumplido'
            );
        EXCEPTION WHEN others THEN
            NULL;
        END;

        v_closed_count := v_closed_count + 1;
    END LOOP;

    IF v_closed_count > 0 THEN
        SELECT EXISTS (
            SELECT 1 FROM public.cash_sessions
            WHERE status::text IN ('abierta', 'open')
        ) INTO v_has_other_open;

        IF NOT v_has_other_open AND to_regprocedure('public.reset_shift_operational_state(text,uuid)') IS NOT NULL THEN
            v_reset := public.reset_shift_operational_state(
                format(
                    'Cierre automático programado (%s hora Colombia)',
                    to_char(v_settings.auto_close_time, 'HH24:MI')
                ),
                NULL
            );
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'closed_count', v_closed_count,
        'enabled', true,
        'shift_start_time', to_char(COALESCE(v_settings.shift_start_time, '18:00:00'::time), 'HH24:MI'),
        'auto_close_time', to_char(v_settings.auto_close_time, 'HH24:MI'),
        'cutoff_utc', v_cutoff_utc,
        'reset_result', v_reset
    );
END;
$$;

NOTIFY pgrst, 'reload schema';
