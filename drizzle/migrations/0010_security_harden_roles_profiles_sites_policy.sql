-- 1. Harden handle_new_user() so public signup can never self-assign the 'admin' role
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_requested_role TEXT;
  v_role public.app_role;
  v_pub_id TEXT;
BEGIN
  v_requested_role := NEW.raw_user_meta_data->>'role';
  v_role := CASE
    WHEN v_requested_role = 'advertiser' THEN 'advertiser'::public.app_role
    ELSE 'publisher'::public.app_role
  END;
  v_pub_id := 'PUB-' || LPAD((100000 + (abs(hashtext(NEW.id::text)) % 900000))::text, 6, '0');

  INSERT INTO public.profiles (id, email, name, company, publisher_id)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'name', split_part(NEW.email, '@', 1)),
    NEW.raw_user_meta_data->>'company',
    v_pub_id
  );

  INSERT INTO public.user_roles (user_id, role) VALUES (NEW.id, v_role);

  IF v_role = 'publisher' THEN
    INSERT INTO public.notifications (user_id, title, body, kind) VALUES
      (NEW.id, 'Welcome to AdProfitly', 'Your publisher account is ready. Add your first website to start monetizing.', 'info');

    INSERT INTO public.activity_logs (user_id, action, detail) VALUES
      (NEW.id, 'Account created', 'Publisher ID ' || v_pub_id);
  END IF;

  RETURN NEW;
END;
$function$;

-- 2. Protect privileged columns on public.profiles from self-modification by non-admins
CREATE OR REPLACE FUNCTION public.guard_profile_privileged_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT private.has_role(auth.uid(), 'admin'::public.app_role) THEN
    IF NEW.revenue_share IS DISTINCT FROM OLD.revenue_share
       OR NEW.min_payout IS DISTINCT FROM OLD.min_payout
       OR NEW.kyc_status IS DISTINCT FROM OLD.kyc_status
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.admin_notes IS DISTINCT FROM OLD.admin_notes
       OR NEW.publisher_id IS DISTINCT FROM OLD.publisher_id
       OR NEW.email_verified IS DISTINCT FROM OLD.email_verified
       OR NEW.phone_verified IS DISTINCT FROM OLD.phone_verified
       OR NEW.payment_cycle IS DISTINCT FROM OLD.payment_cycle THEN
      RAISE EXCEPTION 'Only administrators can modify account privilege or payout settings';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_profile_privileged_fields ON public.profiles;
CREATE TRIGGER trg_guard_profile_privileged_fields
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_privileged_fields();

DROP POLICY IF EXISTS "Users update own profile" ON public.profiles;
CREATE POLICY "Users update own profile"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (
    auth.uid() = id
    AND revenue_share = (SELECT p.revenue_share FROM public.profiles p WHERE p.id = auth.uid())
    AND min_payout = (SELECT p.min_payout FROM public.profiles p WHERE p.id = auth.uid())
    AND kyc_status = (SELECT p.kyc_status FROM public.profiles p WHERE p.id = auth.uid())
    AND status = (SELECT p.status FROM public.profiles p WHERE p.id = auth.uid())
    AND admin_notes IS NOT DISTINCT FROM (SELECT p.admin_notes FROM public.profiles p WHERE p.id = auth.uid())
    AND publisher_id IS NOT DISTINCT FROM (SELECT p.publisher_id FROM public.profiles p WHERE p.id = auth.uid())
    AND email_verified = (SELECT p.email_verified FROM public.profiles p WHERE p.id = auth.uid())
    AND phone_verified = (SELECT p.phone_verified FROM public.profiles p WHERE p.id = auth.uid())
    AND payment_cycle IS NOT DISTINCT FROM (SELECT p.payment_cycle FROM public.profiles p WHERE p.id = auth.uid())
  );

-- 3. Prevent publishers from self-approving or altering admin fields on public.sites
CREATE OR REPLACE FUNCTION public.guard_site_privileged_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT private.has_role(auth.uid(), 'admin'::public.app_role) THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status <> 'pending'::public.site_status
         OR NEW.verification_status <> 'unverified'
         OR NEW.rev_share_override IS NOT NULL
         OR NEW.admin_notes IS NOT NULL THEN
        RAISE EXCEPTION 'New sites must start in pending review status';
      END IF;
    ELSIF TG_OP = 'UPDATE' THEN
      IF NEW.status IS DISTINCT FROM OLD.status
         OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
         OR NEW.rev_share_override IS DISTINCT FROM OLD.rev_share_override
         OR NEW.admin_notes IS DISTINCT FROM OLD.admin_notes THEN
        RAISE EXCEPTION 'Only administrators can change site approval or override fields';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_site_privileged_fields ON public.sites;
CREATE TRIGGER trg_guard_site_privileged_fields
  BEFORE INSERT OR UPDATE ON public.sites
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_site_privileged_fields();

DROP POLICY IF EXISTS "Users manage own sites" ON public.sites;
CREATE POLICY "Users view own sites"
  ON public.sites
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY "Users insert own pending sites"
  ON public.sites
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND status = 'pending'::public.site_status
    AND verification_status = 'unverified'
    AND rev_share_override IS NULL
    AND admin_notes IS NULL
  );

CREATE POLICY "Users update own sites"
  ON public.sites
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND status = (SELECT s.status FROM public.sites s WHERE s.id = sites.id)
    AND verification_status = (SELECT s.verification_status FROM public.sites s WHERE s.id = sites.id)
    AND rev_share_override IS NOT DISTINCT FROM (SELECT s.rev_share_override FROM public.sites s WHERE s.id = sites.id)
    AND admin_notes IS NOT DISTINCT FROM (SELECT s.admin_notes FROM public.sites s WHERE s.id = sites.id)
  );

CREATE POLICY "Users delete own sites"
  ON public.sites
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);

-- 4. Remove tautological USING (true) policy on public.publisher_payment_policy
REVOKE SELECT ON public.publisher_payment_policy FROM anon;
DROP POLICY IF EXISTS "payment_policy_read" ON public.publisher_payment_policy;
CREATE POLICY "Admins read payment policy"
  ON public.publisher_payment_policy
  FOR SELECT
  TO authenticated
  USING (private.has_role(auth.uid(), 'admin'::public.app_role));