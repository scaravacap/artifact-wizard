-- Registro, versiones, auditoría y ventas sintéticas. Ejecutar mediante install.py.
-- Registro: una fila por artefacto, con su version vigente y los grupos que lo pueden abrir.
CREATE TABLE IF NOT EXISTS __SCHEMA__.artifact_registry (
  artifact_id     STRING    NOT NULL COMMENT 'Identificador estable (slug) del artefacto',
  title           STRING    NOT NULL,
  description     STRING,
  current_version INT       NOT NULL COMMENT 'Version publicada; el contenido vive en artifact_versions',
  allowed_groups  ARRAY<STRING> NOT NULL COMMENT 'Grupos que pueden abrir el artefacto (ademas de los desarrolladores)',
  created_by      STRING,
  created_at      TIMESTAMP,
  updated_by      STRING,
  updated_at      TIMESTAMP
)
COMMENT 'Registro de artefactos. Row filter por grupo: es la unica puerta de entrada de los consumidores';

-- @@
ALTER TABLE __SCHEMA__.artifact_registry SET ROW FILTER __SCHEMA__.fn_artifact_access ON (allowed_groups);

-- @@
-- Versiones: solo se agregan filas, nunca se editan. Aqui vive el HTML y las consultas SQL.
CREATE TABLE IF NOT EXISTS __SCHEMA__.artifact_versions (
  artifact_id    STRING    NOT NULL,
  version        INT       NOT NULL,
  html           STRING    NOT NULL COMMENT 'HTML autocontenido; lee sus datos de window.ARTIFACT_DATA',
  queries_json   STRING    NOT NULL COMMENT 'Arreglo JSON [{name, sql}] que el servidor ejecuta con la identidad de quien abre el artefacto',
  prompt         STRING    COMMENT 'Ultimo prompt del desarrollador que produjo esta version',
  content_sha256 STRING    NOT NULL COMMENT 'Hash de html + queries_json',
  created_by     STRING,
  created_at     TIMESTAMP,
  change_note    STRING
)
COMMENT 'Historial inmutable de versiones. Solo la service principal de la app lo lee y lo escribe; los consumidores nunca lo consultan directo'
TBLPROPERTIES (delta.appendOnly = true);

-- @@
-- Auditoria de la app: la persona real que abrio, genero o publico. Las consultas de datos
-- ya quedan en system.query.history con la identidad del usuario porque corren con su token.
CREATE TABLE IF NOT EXISTS __SCHEMA__.audit_log (
  event_ts    TIMESTAMP NOT NULL,
  user_email  STRING    NOT NULL,
  role        STRING,
  action      STRING    NOT NULL COMMENT 'generate | publish | view | share | denied',
  artifact_id STRING,
  version     INT,
  detail      STRING
)
COMMENT 'Bitacora de la app con la persona real (el servicio principal solo escribe aqui)'
TBLPROPERTIES (delta.appendOnly = true);

-- @@
CREATE TABLE IF NOT EXISTS __SCHEMA__.demo_ventas
COMMENT 'Ventas sinteticas para probar Artifact Wizard (3,000 filas, 2025-2026)'
AS
SELECT
  date_add(DATE'2025-01-01', CAST(floor(rand(1) * 700) AS INT))                        AS fecha,
  element_at(array('Colombia','Costa Rica','Guatemala','Mexico','Panama'), CAST(floor(rand(2) * 5) AS INT) + 1)  AS pais,
  element_at(array('Tienda','E-commerce','Distribuidor'), CAST(floor(rand(3) * 3) AS INT) + 1)                    AS canal,
  element_at(array('Bebidas','Lacteos','Snacks','Hogar'), CAST(floor(rand(4) * 4) AS INT) + 1)                    AS categoria,
  concat('SKU-', lpad(CAST(floor(rand(5) * 40) AS STRING), 3, '0'))                    AS producto,
  CAST(floor(rand(6) * 50) + 1 AS INT)                                                 AS unidades,
  round((rand(7) * 480 + 20), 2)                                                       AS monto_usd,
  concat('persona', CAST(floor(rand(8) * 300) AS STRING), '@example.org')             AS cliente_email
FROM range(3000);

-- @@
ALTER TABLE __SCHEMA__.demo_ventas
ALTER COLUMN cliente_email SET MASK __SCHEMA__.fn_mask_email;

-- @@
COMMENT ON COLUMN __SCHEMA__.demo_ventas.monto_usd IS 'Monto de la venta en dolares';

-- @@
COMMENT ON COLUMN __SCHEMA__.demo_ventas.cliente_email IS 'Correo del cliente (PII, enmascarado para quien no es desarrollador)';

-- @@
CREATE TABLE IF NOT EXISTS __SCHEMA__.hr_dataset USING DELTA AS
WITH personas AS (
  SELECT id, element_at(array('Operaciones','Comercial','Tecnología','Finanzas','Talento','Legal'),
         int(rand(21)*6)+1) AS area, int(rand(22)*5)+1 AS grado
  FROM range(1200)
)
SELECT format_string('RH-%04d', id+1) AS empleado_id,
       concat('Persona ', cast(id+1 as string)) AS nombre,
       element_at(array('Colombia','México','Costa Rica','Guatemala','Panamá'),int(rand(23)*5)+1) AS pais,
       area, element_at(array('Inicial','Intermedio','Senior','Gerencia','Dirección'),grado) AS nivel,
       concat(element_at(array('Asistente','Analista','Especialista','Gerente','Director'),grado),' de ',area) AS cargo,
       date_sub(DATE '2026-12-01', int(rand(24)*3650)) AS fecha_ingreso,
       cast((800+rand(25)*400)*pow(1.65,grado-1) AS DECIMAL(12,2)) AS salario
FROM personas;

-- @@
ALTER TABLE __SCHEMA__.hr_dataset SET ROW FILTER __SCHEMA__.hr_reader ON ()
