-- Up Migration
-- Migration 0001: initial schema matching docs/BACKEND_SCHEMA.md section 3.
-- Assumes roles app_owner and app_user already exist from the bootstrap step.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;

CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Identity and tenancy
CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             citext NOT NULL UNIQUE,
  password_hash     text,
  github_user_id    bigint UNIQUE,
  display_name      text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 100),
  email_verified_at timestamptz,
  disabled_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (password_hash IS NOT NULL OR github_user_id IS NOT NULL)
);

CREATE TABLE organizations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE memberships (
  org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX memberships_user_idx ON memberships (user_id);

CREATE TABLE invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email       citext NOT NULL,
  role        text NOT NULL CHECK (role IN ('admin', 'member', 'viewer')),
  token_hash  bytea NOT NULL UNIQUE,
  invited_by  uuid NOT NULL REFERENCES users(id),
  expires_at  timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX invitations_pending_uidx
  ON invitations (org_id, email) WHERE accepted_at IS NULL;

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  ip           inet,
  user_agent   text
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE email_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Sites
CREATE TABLE sites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  base_url    text NOT NULL CHECK (base_url ~ '^https://'),
  hostname    text NOT NULL,
  status      text NOT NULL DEFAULT 'pending_verification'
              CHECK (status IN ('pending_verification', 'verified', 'paused')),
  verified_at timestamptz,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, hostname),
  CHECK (status = 'pending_verification' OR verified_at IS NOT NULL)
);
CREATE INDEX sites_org_idx ON sites (org_id);

CREATE TABLE site_verifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id         uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  method          text NOT NULL CHECK (method IN ('dns_txt', 'http_file')),
  token           text NOT NULL,
  expires_at      timestamptz NOT NULL,
  last_checked_at timestamptz,
  verified_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX site_verifications_site_idx ON site_verifications (site_id);

CREATE TABLE site_credentials (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id     uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  label       text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
  ciphertext  bytea NOT NULL,
  nonce       bytea NOT NULL,
  wrapped_key bytea NOT NULL,
  key_version int NOT NULL,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, label)
);

-- Journeys
CREATE TABLE journeys (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  description        text,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  current_version_id uuid,
  schedule_minutes   int CHECK (schedule_minutes IS NULL OR schedule_minutes IN (5, 15, 30, 60, 1440)),
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, name)
);
CREATE INDEX journeys_site_idx ON journeys (site_id);

CREATE TABLE journey_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  journey_id  uuid NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  version     int NOT NULL CHECK (version > 0),
  steps       jsonb NOT NULL,
  source      text NOT NULL CHECK (source IN ('ai_generated', 'manual')),
  created_by  uuid NOT NULL REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (journey_id, version),
  CHECK ((approved_by IS NULL) = (approved_at IS NULL))
);
ALTER TABLE journeys
  ADD CONSTRAINT journeys_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES journey_versions(id);

CREATE FUNCTION forbid_approved_version_update() RETURNS trigger AS $$
BEGIN
  IF OLD.approved_at IS NOT NULL AND (NEW.steps IS DISTINCT FROM OLD.steps) THEN
    RAISE EXCEPTION 'approved journey versions are immutable';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER journey_versions_immutable
  BEFORE UPDATE ON journey_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_approved_version_update();

-- Runs
CREATE TABLE runs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id             uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id            uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  journey_id         uuid NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
  journey_version_id uuid NOT NULL REFERENCES journey_versions(id),
  trigger            text NOT NULL CHECK (trigger IN ('manual', 'schedule')),
  triggered_by       uuid REFERENCES users(id),
  status             text NOT NULL DEFAULT 'queued'
                     CHECK (status IN ('queued', 'running', 'passed', 'failed', 'errored', 'canceled')),
  attempt            int NOT NULL DEFAULT 1,
  flaky              boolean NOT NULL DEFAULT false,
  error_message      text,
  idempotency_key    text,
  queued_at          timestamptz NOT NULL DEFAULT now(),
  started_at         timestamptz,
  finished_at        timestamptz,
  duration_ms        int CHECK (duration_ms IS NULL OR duration_ms >= 0),
  UNIQUE (org_id, idempotency_key)
);
CREATE INDEX runs_site_time_idx ON runs (site_id, queued_at DESC);
CREATE INDEX runs_journey_time_idx ON runs (journey_id, queued_at DESC);
CREATE INDEX runs_active_idx ON runs (status) WHERE status IN ('queued', 'running');

CREATE TABLE run_steps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id      uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  step_index  int NOT NULL CHECK (step_index >= 0),
  action      text NOT NULL CHECK (action IN ('goto', 'click', 'fill', 'assert_text', 'assert_url', 'wait_for')),
  description text NOT NULL,
  status      text NOT NULL CHECK (status IN ('passed', 'failed', 'skipped')),
  started_at  timestamptz,
  duration_ms int CHECK (duration_ms IS NULL OR duration_ms >= 0),
  detail      jsonb NOT NULL DEFAULT '{}',
  UNIQUE (run_id, step_index)
);

CREATE TABLE artifacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  run_id       uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  run_step_id  uuid REFERENCES run_steps(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('screenshot', 'trace', 'har')),
  storage_key  text NOT NULL UNIQUE,
  content_type text NOT NULL,
  size_bytes   bigint NOT NULL CHECK (size_bytes >= 0),
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX artifacts_run_idx ON artifacts (run_id);
CREATE INDEX artifacts_expiry_idx ON artifacts (expires_at);

-- Findings
CREATE TABLE findings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id          uuid NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  journey_id       uuid REFERENCES journeys(id) ON DELETE SET NULL,
  fingerprint      text NOT NULL,
  category         text NOT NULL CHECK (category IN (
                     'js_exception', 'console_error', 'network_failure', 'http_error',
                     'assertion_failure', 'performance', 'accessibility', 'broken_link'
                   )),
  severity         text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  status           text NOT NULL DEFAULT 'open'
                   CHECK (status IN ('open', 'acknowledged', 'resolved', 'ignored')),
  title            text NOT NULL CHECK (char_length(title) <= 300),
  regressed        boolean NOT NULL DEFAULT false,
  first_seen_at    timestamptz NOT NULL,
  last_seen_at     timestamptz NOT NULL,
  occurrence_count int NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  resolved_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, fingerprint)
);
CREATE INDEX findings_list_idx ON findings (site_id, status, severity, last_seen_at DESC);

CREATE TABLE finding_occurrences (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  finding_id  uuid NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  run_id      uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  run_step_id uuid REFERENCES run_steps(id) ON DELETE SET NULL,
  detail      jsonb NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX occurrences_finding_idx ON finding_occurrences (finding_id, occurred_at DESC);

CREATE TABLE ai_analyses (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  finding_id        uuid NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  model             text NOT NULL,
  prompt_version    text NOT NULL,
  summary           text NOT NULL,
  probable_cause    text NOT NULL,
  confidence        text NOT NULL CHECK (confidence IN ('low', 'medium', 'high')),
  suggested_actions jsonb NOT NULL,
  suggested_patch   text,
  evidence_refs     jsonb NOT NULL DEFAULT '[]',
  redaction_report  jsonb NOT NULL DEFAULT '{}',
  tokens_in         int,
  tokens_out        int,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_analyses_finding_idx ON ai_analyses (finding_id, created_at DESC);

-- Integrations and alerts
CREATE TABLE integrations (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider          text NOT NULL CHECK (provider IN ('github')),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_attention', 'revoked')),
  config            jsonb NOT NULL DEFAULT '{}',
  secret_ciphertext bytea,
  secret_nonce      bytea,
  wrapped_key       bytea,
  key_version       int,
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, provider)
);

CREATE TABLE github_links (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  finding_id     uuid NOT NULL UNIQUE REFERENCES findings(id) ON DELETE CASCADE,
  integration_id uuid NOT NULL REFERENCES integrations(id),
  repo_full_name text NOT NULL,
  issue_number   int NOT NULL,
  issue_url      text NOT NULL CHECK (issue_url ~ '^https://github\.com/'),
  created_by     uuid NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE alert_rules (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id            uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  site_id           uuid REFERENCES sites(id) ON DELETE CASCADE,
  min_severity      text NOT NULL CHECK (min_severity IN ('critical', 'high', 'medium', 'low')),
  channel           text NOT NULL CHECK (channel IN ('email', 'webhook')),
  target            text NOT NULL,
  secret_ciphertext bytea,
  secret_nonce      bytea,
  wrapped_key       bytea,
  key_version       int,
  enabled           boolean NOT NULL DEFAULT true,
  created_by        uuid NOT NULL REFERENCES users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (channel <> 'webhook' OR target ~ '^https://')
);

CREATE TABLE notifications (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  alert_rule_id uuid NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  finding_id    uuid NOT NULL REFERENCES findings(id) ON DELETE CASCADE,
  run_id        uuid REFERENCES runs(id) ON DELETE SET NULL,
  event         text NOT NULL CHECK (event IN ('opened', 'regressed', 'severity_increased', 'resolved')),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts      int NOT NULL DEFAULT 0,
  last_error    text,
  sent_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (alert_rule_id, finding_id, event, run_id)
);

-- Audit (append only)
CREATE TABLE audit_logs (
  id            bigserial PRIMARY KEY,
  org_id        uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  action        text NOT NULL,
  target_type   text,
  target_id     uuid,
  metadata      jsonb NOT NULL DEFAULT '{}',
  ip            inet,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_org_time_idx ON audit_logs (org_id, created_at DESC);
REVOKE UPDATE, DELETE ON audit_logs FROM app_user;

-- Shared updated_at triggers
CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER organizations_set_updated_at
  BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER sites_set_updated_at
  BEFORE UPDATE ON sites FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER journeys_set_updated_at
  BEFORE UPDATE ON journeys FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER findings_set_updated_at
  BEFORE UPDATE ON findings FOR EACH ROW EXECUTE FUNCTION set_updated_at();
