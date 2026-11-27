CREATE OR REPLACE FUNCTION public.guard_profile_privileged_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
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

CREATE OR REPLACE FUNCTION public.guard_site_privileged_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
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

REVOKE ALL ON FUNCTION public.guard_profile_privileged_fields() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_site_privileged_fields() FROM PUBLIC, anon, authenticated;