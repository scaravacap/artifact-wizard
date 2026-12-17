// Ejecutar desde app/ con node --import tsx. Usa la sesión del propietario de las tablas.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { activeRole, audit, getEntry, listVersions, publishVersion } from '../app/server/lib/store.ts';
import { templateIssue, lintHtml } from '../app/server/lib/artifact.ts';
import { judgeRender } from '../app/server/lib/render-judge.ts';
import { runStatement } from '../app/server/lib/warehouse.ts';

const require = createRequire(new URL('../app/package.json', import.meta.url));
const { WorkspaceClient } = require('@databricks/sdk-experimental');
const client = new WorkspaceClient({ profile: process.env.DATABRICKS_CONFIG_PROFILE });
const user = (await client.currentUser.me()).userName;
assert.equal(await activeRole(client, user), 'developer');
const artifactId = 'hr-personal';
const title = 'Recursos humanos · Personal y remuneración';
const html = await readFile(new URL('../artifacts/hr.html', import.meta.url), 'utf8');
const table = `${process.env.ARTIFACT_SCHEMA}.hr_dataset`;
const queries = [{
  name: 'personal',
  sql: `SELECT empleado_id, nombre, pais, area, nivel, cargo, fecha_ingreso, salario FROM ${table} ORDER BY empleado_id`,
}];

assert.equal(templateIssue(html, queries), undefined);
assert.deepEqual(lintHtml(html, queries), []);
if (process.env.WIZARD_ABAC === 'true') {
  const policies = await runStatement(client, `SHOW POLICIES ON TABLE ${table}`);
  assert.ok(policies.rows.some(row => Object.values(row).includes('wizard_salary') && Object.values(row).includes('COLUMN_MASK')));
}
const { rows: personal, truncated } = await runStatement(client, queries[0].sql, { rowLimit: 2000 });
assert.ok(!truncated && personal.length === 1200 && personal.every(r => r.salario != null));
const verdict = await judgeRender(html, { title, errors: {}, data: { personal } });
console.log(verdict);
assert.ok(verdict.ok && !verdict.skipped);
if (await getEntry(client, artifactId)) {
  console.log('El tablero ya está publicado. Conservo sus versiones.');
  process.exit(0);
}
assert.equal((await listVersions(client, artifactId)).length, 0, 'Ya hay versiones guardadas');
const version = await publishVersion(client, {
  artifactId, title, html, queries, user, isNew: true,
  description: 'Explora la plantilla por área, país y nivel. Consulta el salario mensual según tus permisos en Unity Catalog.',
  allowedGroups: ['artifact-wizard-consumers'],
  changeNote: 'Versión inicial con datos sintéticos de RR. HH.',
  prompt: 'Mostrar empleados por área y país, con filtros y detalle salarial desde hr_dataset.',
});
await audit(client, { user, role: 'developer', action: 'publish', artifactId, version });
console.log({ artifactId, version });
