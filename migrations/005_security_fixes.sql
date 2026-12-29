-- Run in Supabase SQL Editor BEFORE deploying the new backend.
BEGIN;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS monthly_rate double precision DEFAULT 0;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS enabled_sources varchar(100) DEFAULT 'google_ads,meta_ads,website';
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

-- Lowercase emails, skipping any that would collide
UPDATE users u SET email = lower(u.email)
WHERE u.email <> lower(u.email)
  AND NOT EXISTS (SELECT 1 FROM users o WHERE o.id <> u.id AND lower(o.email) = lower(u.email));

-- RLS with no policy blocks the anon/authenticated API keys.
-- The backend must connect as the table owner (Supabase "postgres" user).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenants','users','leads','lead_activities','ad_spends',
                           'campaigns','payments','intake_forms','meta_deliveries'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;
COMMIT;

-- Duplicate emails that differ only by case (fix by hand, should return 0 rows):
SELECT lower(email), count(*) FROM users GROUP BY 1 HAVING count(*) > 1;