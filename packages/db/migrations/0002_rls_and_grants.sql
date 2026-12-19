-- Up Migration
-- Migration 0002: Row Level Security, least-privilege grants, and narrow
-- SECURITY DEFINER worker lookup helpers (BACKEND_SCHEMA.md section 4).

-- Schema and table grants for runtime app_user role
GRANT USAGE ON SCHEMA public TO app_user;

GRANT SELECT, INSERT, UPDATE, DELETE ON
  users,
  organizations,
  memberships,
  invitations,
  sessions,
  email_tokens,
  sites,
  site_verifications,
  site_credentials,
  journeys,
  journey_versions,
  runs,
  run_steps,
  artifacts,
  findings,
  finding_occurrences,
  ai_analyses,
  integrations,
  github_links,
  alert_rules,
  notifications
TO app_user;

-- audit_logs is strictly append only for app_user
GRANT SELECT, INSERT ON audit_logs TO app_user;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM app_user;
GRANT USAGE, SELECT ON SEQUENCE audit_logs_id_seq TO app_user;

-- Deny-by-default tenant isolation on every table carrying org_id
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'invitations',
    'sites',
    'site_verifications',
    'site_credentials',
    'journeys',
    'journey_versions',
    'runs',
    'run_steps',
    'artifacts',
    'findings',
    'finding_occurrences',
    'ai_analyses',
    'integrations',
    'github_links',
    'alert_rules',
    'notifications',
    'audit_logs'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I ' ||
      'USING (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid) ' ||
      'WITH CHECK (org_id = NULLIF(current_setting(''app.current_org_id'', true), '''')::uuid)',
      tbl
    );
  END LOOP;
END $$;

-- Narrow helper owned by app_owner (BYPASSRLS) so memberships_insert cannot be
-- fooled by RLS hiding existing members of another organization.
CREATE FUNCTION org_has_members(p_org_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM memberships WHERE org_id = p_org_id);
$$;

REVOKE ALL ON FUNCTION org_has_members(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION org_has_members(uuid) TO app_user;

-- memberships: readable by authenticated user (own memberships) or scoped org
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

CREATE POLICY memberships_select ON memberships
  FOR SELECT
  USING (
    org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
    OR user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
  );

-- Allow adding members within the scoped org, or inserting yourself as owner
-- when bootstrapping a brand-new organization with no existing members.
CREATE POLICY memberships_insert ON memberships
  FOR INSERT
  WITH CHECK (
    org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
    OR (
      user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
      AND role = 'owner'
      AND NOT org_has_members(org_id)
    )
  );

CREATE POLICY memberships_update ON memberships
  FOR UPDATE
  USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

CREATE POLICY memberships_delete ON memberships
  FOR DELETE
  USING (org_id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

-- organizations: visible only when scoped org matches or user is a member
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;

CREATE POLICY organizations_select ON organizations
  FOR SELECT
  USING (
    id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
    OR EXISTS (
      SELECT 1 FROM memberships m
      WHERE m.org_id = organizations.id
        AND m.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
    )
  );

CREATE POLICY organizations_insert ON organizations
  FOR INSERT
  WITH CHECK (
    id = NULLIF(current_setting('app.current_org_id', true), '')::uuid
    OR NULLIF(current_setting('app.current_user_id', true), '')::uuid IS NOT NULL
  );

CREATE POLICY organizations_update ON organizations
  FOR UPDATE
  USING (id = NULLIF(current_setting('app.current_org_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

CREATE POLICY organizations_delete ON organizations
  FOR DELETE
  USING (id = NULLIF(current_setting('app.current_org_id', true), '')::uuid);

-- Narrow read-only SECURITY DEFINER helpers returning org_id only.
-- Workers and API routes call these to resolve tenant org_id before opening
-- an org-scoped transaction (so cross-tenant checks return 404).
CREATE FUNCTION lookup_site_org_id(p_site_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM sites WHERE id = p_site_id;
$$;

CREATE FUNCTION lookup_journey_org_id(p_journey_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM journeys WHERE id = p_journey_id;
$$;

CREATE FUNCTION lookup_journey_version_org_id(p_version_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM journey_versions WHERE id = p_version_id;
$$;

CREATE FUNCTION lookup_run_org_id(p_run_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM runs WHERE id = p_run_id;
$$;

CREATE FUNCTION lookup_artifact_org_id(p_artifact_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM artifacts WHERE id = p_artifact_id;
$$;

CREATE FUNCTION lookup_finding_org_id(p_finding_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM findings WHERE id = p_finding_id;
$$;

CREATE FUNCTION lookup_invitation_org_id_by_hash(p_token_hash bytea)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT org_id FROM invitations WHERE token_hash = p_token_hash;
$$;

REVOKE ALL ON FUNCTION
  lookup_site_org_id(uuid),
  lookup_journey_org_id(uuid),
  lookup_journey_version_org_id(uuid),
  lookup_run_org_id(uuid),
  lookup_artifact_org_id(uuid),
  lookup_finding_org_id(uuid),
  lookup_invitation_org_id_by_hash(bytea)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  lookup_site_org_id(uuid),
  lookup_journey_org_id(uuid),
  lookup_journey_version_org_id(uuid),
  lookup_run_org_id(uuid),
  lookup_artifact_org_id(uuid),
  lookup_finding_org_id(uuid),
  lookup_invitation_org_id_by_hash(bytea)
TO app_user;
