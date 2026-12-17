-- Solo se almacena una reducción de privilegios. Una fila nunca puede otorgar el perfil desarrollador.
CREATE TABLE IF NOT EXISTS __SCHEMA__.consumer_mode (
  principal STRING NOT NULL,
  selected_at TIMESTAMP NOT NULL
) USING DELTA
COMMENT 'Ver como consumidor: una fila por desarrollador que eligió reducir sus permisos en Artifact Wizard'
-- @@
GRANT SELECT, MODIFY ON TABLE __SCHEMA__.consumer_mode
TO `__APP_SP__`
-- @@
CREATE OR REPLACE FUNCTION __SCHEMA__.wizard_role()
RETURNS STRING
COMMENT 'Perfil efectivo del invocador, resuelto en UC. El modo consumidor no cambia la identidad.'
RETURN CASE
  WHEN lower(session_user()) = lower('__OWNER__')
    OR (__TEAM__ AND is_account_group_member('artifact-wizard-developers'))
    THEN CASE WHEN EXISTS (
      SELECT 1 FROM __SCHEMA__.consumer_mode
      WHERE lower(principal) = lower(session_user())
    ) THEN 'consumer' ELSE 'developer' END
  WHEN __TEAM__ AND is_account_group_member('artifact-wizard-consumers')
    THEN 'consumer'
  ELSE 'none'
END
-- @@
CREATE OR REPLACE FUNCTION __SCHEMA__.hr_reader()
RETURNS BOOLEAN
RETURN session_user() <> '__APP_SP__'
   AND __SCHEMA__.wizard_role() IN ('developer', 'consumer')
-- @@
CREATE OR REPLACE FUNCTION __SCHEMA__.mask_salary(amount DECIMAL(12,2))
RETURNS DECIMAL(12,2)
RETURN CASE WHEN __SCHEMA__.wizard_role() = 'developer'
             AND session_user() <> '__APP_SP__'
            THEN amount ELSE CAST(NULL AS DECIMAL(12,2)) END
