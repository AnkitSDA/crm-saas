BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS lead_routing jsonb;
COMMIT;
