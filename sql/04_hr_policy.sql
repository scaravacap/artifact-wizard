COMMENT ON TABLE __SCHEMA__.hr_dataset IS
  'Plantilla de RR. HH. al 1 de diciembre de 2026. Una fila por empleado ficticio. Salario mensual en USD.'
-- @@
COMMENT ON COLUMN __SCHEMA__.hr_dataset.salario IS
  'Salario mensual bruto en USD. La política ABAC devuelve NULL para lectores sin acceso a remuneración.'
-- @@
ALTER TABLE __SCHEMA__.hr_dataset
ALTER COLUMN salario SET TAGS ('compensation' = 'salary')
-- @@
CREATE OR REPLACE POLICY wizard_salary
ON TABLE __SCHEMA__.hr_dataset
COLUMN MASK __SCHEMA__.mask_salary
TO `account users`
FOR TABLES
MATCH COLUMNS has_tag_value('compensation', 'salary') AS remuneracion
ON COLUMN remuneracion
