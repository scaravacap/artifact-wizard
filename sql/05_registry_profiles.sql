-- Los consumidores reales conservan sus grupos adicionales. Un desarrollador que se restringe
-- solo recibe la audiencia base de consumidor; nunca se le atribuyen los demás grupos de otra persona.
CREATE OR REPLACE FUNCTION __SCHEMA__.fn_artifact_access(allowed_groups ARRAY<STRING>)
RETURNS BOOLEAN
RETURN session_user() = '__APP_SP__' OR CASE __SCHEMA__.wizard_role()
  WHEN 'developer' THEN true
  WHEN 'consumer' THEN coalesce(array_contains(allowed_groups, 'artifact-wizard-consumers'), false)
    OR (__TEAM__ AND lower(session_user()) <> lower('__OWNER__') AND NOT is_account_group_member('artifact-wizard-developers')
        AND coalesce(exists(allowed_groups, g -> is_member(g) OR is_account_group_member(g)), false))
  ELSE false
END
-- @@
CREATE OR REPLACE FUNCTION __SCHEMA__.fn_mask_email(email STRING)
RETURNS STRING
RETURN CASE WHEN __SCHEMA__.wizard_role() = 'developer'
            THEN email ELSE '***@***' END
