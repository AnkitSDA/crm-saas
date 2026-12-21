-- Apply to the existing CRM after 001–003. PostgreSQL / Supabase.
-- Idempotent. This leaves historical lead ownership and payment records untouched.
BEGIN;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS last_member_id varchar(36);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS access_mode varchar(20);
UPDATE tenants SET access_mode = CASE WHEN is_active THEN 'active' ELSE 'block_all' END
WHERE access_mode IS NULL;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS brand_name varchar(120);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS logo_url varchar(500);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS accent_color varchar(20) DEFAULT '#4f46e5';
ALTER TABLE leads ADD COLUMN IF NOT EXISTS assigned_to varchar(36);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS unsubscribed boolean DEFAULT false;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS intake_id varchar(36);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS form_label varchar(120);
ALTER TABLE leads ADD COLUMN IF NOT EXISTS answers json;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS event_key varchar(220);
CREATE INDEX IF NOT EXISTS ix_leads_intake_id ON leads(intake_id);
CREATE INDEX IF NOT EXISTS ix_leads_owner ON leads(tenant_id,assigned_to,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lead_event ON leads(tenant_id,event_key);
CREATE TABLE IF NOT EXISTS intake_forms (
  id varchar(36) PRIMARY KEY, tenant_id varchar(36) NOT NULL,
  label varchar(120) NOT NULL, kind varchar(12) NOT NULL,
  page_id varchar(40), meta_form_id varchar(40),
  field_map json NOT NULL DEFAULT '{}', active boolean NOT NULL DEFAULT true,
  created_at timestamp DEFAULT now(),
  CONSTRAINT uq_meta_route UNIQUE(page_id,meta_form_id)
);
CREATE INDEX IF NOT EXISTS ix_intake_forms_tenant_id ON intake_forms(tenant_id);
CREATE TABLE IF NOT EXISTS meta_deliveries (
  id varchar(40) PRIMARY KEY, tenant_id varchar(36) NOT NULL,
  form_id varchar(36) NOT NULL, ad_id varchar(40),
  state varchar(12) NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
  next_try timestamp NOT NULL, error varchar(160), created_at timestamp DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_meta_deliveries_tenant_id ON meta_deliveries(tenant_id);
CREATE INDEX IF NOT EXISTS ix_meta_deliveries_form_id ON meta_deliveries(form_id);
CREATE INDEX IF NOT EXISTS ix_meta_due ON meta_deliveries(state,next_try);
-- These two tables are for the server connection only (Supabase owner/service role).
ALTER TABLE intake_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE meta_deliveries ENABLE ROW LEVEL SECURITY;
COMMIT;
