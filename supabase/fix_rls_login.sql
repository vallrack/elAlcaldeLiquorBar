-- =============================================================================
-- FIX DEFINITIVO: Sin modificar tipos de columna (evita error 0A000)
-- Limpia auth.users, elimina políticas circulares en profiles y repara el trigger
-- EJECUTAR EN: Supabase Dashboard → SQL Editor → New Query → Run
-- =============================================================================

-- ── 1. Limpiar valores NULL en auth.users (Causa de "Database error finding users") ──
UPDATE auth.users
SET confirmation_token         = COALESCE(confirmation_token, ''),
    recovery_token             = COALESCE(recovery_token, ''),
    email_change_token_new     = COALESCE(email_change_token_new, ''),
    email_change               = COALESCE(email_change, ''),
    phone_change               = COALESCE(phone_change, ''),
    phone_change_token         = COALESCE(phone_change_token, ''),
    email_change_token_current = COALESCE(email_change_token_current, ''),
    reauthentication_token     = COALESCE(reauthentication_token, '')
WHERE confirmation_token IS NULL
   OR recovery_token IS NULL
   OR email_change_token_new IS NULL;

-- ── 2. Eliminar dinámicamente TODAS las políticas existentes en profiles ─────
-- Esto elimina "Admin gestiona operativos", "Admin manage profiles" y cualquier otra
-- sin importar con qué nombre fue creada previamente.
DO $$ 
DECLARE 
    pol RECORD;
BEGIN
    FOR pol IN (SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles') LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', pol.policyname);
    END LOOP;
END $$;

-- ── 3. Crear nuevas políticas RLS limpias y SIN recursión en profiles ────────
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Lectura: todos los usuarios autenticados pueden ver perfiles
CREATE POLICY "profiles_select_all"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (true);

-- Inserción: el propio usuario o mediante Service Role
CREATE POLICY "profiles_insert_own"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

-- Actualización: el propio usuario o admins
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id OR role::text IN ('super_admin', 'admin'))
  WITH CHECK (true);

-- Eliminación: solo admins
CREATE POLICY "profiles_delete_admin"
  ON public.profiles FOR DELETE
  TO authenticated
  USING (role::text IN ('super_admin', 'admin'));

-- ── 4. Reemplazar trigger handle_new_user a prueba de fallos ─────────────────
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  BEGIN
    -- Intento 1: inserción completa con role
    INSERT INTO public.profiles (id, full_name, username, pin_code, pin_email, role, active)
    VALUES (
      NEW.id,
      COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
      COALESCE(NEW.raw_user_meta_data->>'username',  split_part(NEW.email, '@', 1)),
      COALESCE(NEW.raw_user_meta_data->>'pin_code',  '1234'),
      NEW.email,
      COALESCE(NEW.raw_user_meta_data->>'role',      'toma_pedidos'),
      true
    )
    ON CONFLICT (id) DO UPDATE SET
      full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
      pin_code  = COALESCE(EXCLUDED.pin_code,  public.profiles.pin_code),
      pin_email = EXCLUDED.pin_email,
      active    = true;
  EXCEPTION WHEN others THEN
    -- Intento 2: si role tiene alguna restricción de tipo, insertar sin campo role
    BEGIN
      INSERT INTO public.profiles (id, full_name, username, pin_code, pin_email, active)
      VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
        COALESCE(NEW.raw_user_meta_data->>'username',  split_part(NEW.email, '@', 1)),
        COALESCE(NEW.raw_user_meta_data->>'pin_code',  '1234'),
        NEW.email,
        true
      )
      ON CONFLICT (id) DO UPDATE SET
        pin_email = EXCLUDED.pin_email,
        active    = true;
    EXCEPTION WHEN others THEN
      -- No bloquear la creación de Auth bajo ninguna circunstancia
      NULL;
    END;
  END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ── 5. Asegurar rol super_admin para vallrack67@gmail.com ─────────────────────
DO $$ BEGIN
  UPDATE public.profiles SET role = 'super_admin', active = true WHERE pin_email = 'vallrack67@gmail.com';
EXCEPTION WHEN others THEN
  BEGIN
    UPDATE public.profiles SET role = 'super_admin'::public.user_role, active = true WHERE pin_email = 'vallrack67@gmail.com';
  EXCEPTION WHEN others THEN
    UPDATE public.profiles SET active = true WHERE pin_email = 'vallrack67@gmail.com';
  END;
END $$;

-- ── 6. Verificación final ────────────────────────────────────────────────────
SELECT id, full_name, pin_email, role, active, pin_code
FROM public.profiles
WHERE pin_email = 'vallrack67@gmail.com';
