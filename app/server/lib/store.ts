/**
 * Registro de artefactos en Unity Catalog.
 *
 * - Lectura del registro: con el cliente del usuario. El row filter de la tabla decide que filas ve.
 * - Escritura (versiones, registro, auditoria) y lectura del HTML: con el service principal de la app,
 *   siempre despues de que la lectura del registro con el token del usuario haya confirmado el acceso.
 */

import type { WorkspaceClient } from '@databricks/appkit';
import { type ArtifactQuery, contentHash } from './artifact.js';
import { asStr, type Row, runStatement } from './warehouse.js';

const FQ = () => process.env.ARTIFACT_SCHEMA ?? 'demo.artifact_wizard';
const registry = () => `${FQ()}.artifact_registry`;
const versions = () => `${FQ()}.artifact_versions`;
const auditLog = () => `${FQ()}.audit_log`;

export async function activeRole(userClient: WorkspaceClient, email: string) {
  const { rows } = await runStatement(userClient, `SELECT session_user() AS principal, ${FQ()}.wizard_role() AS role`);
  const row = rows[0];
  if (!row || asStr(row.principal).toLowerCase() !== email.toLowerCase())
    throw new Error('La identidad de DBSQL no coincide con la sesión.');
  if (row.role === 'developer' || row.role === 'consumer') return row.role;
  return 'none';
}

/** El principal viene de currentUser.me(), nunca del formulario. La tabla no admite elevaciones. */
export async function restrictProfile(sp: WorkspaceClient, email: string, restrict: boolean) {
  const table = `${FQ()}.consumer_mode`;
  const sql = restrict
    ? `MERGE INTO ${table} t USING (SELECT lower(:email) AS principal) s ON t.principal = s.principal
       WHEN NOT MATCHED THEN INSERT (principal, selected_at) VALUES (s.principal, current_timestamp())`
    : `DELETE FROM ${table} WHERE principal = lower(:email)`;
  await runStatement(sp, sql, { params: { email: { value: email } } });
}

export const ARTIFACT_ID = /^[a-z0-9][a-z0-9-]{2,60}$/;

export interface RegistryEntry {
  artifactId: string;
  title: string;
  description: string;
  currentVersion: number;
  allowedGroups: string[];
  createdBy: string;
  updatedBy: string;
  updatedAt: string;
}

function toGroups(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'string' && value.startsWith('[')) {
    try {
      return (JSON.parse(value) as unknown[]).map(String);
    } catch {
      return [];
    }
  }
  return [];
}

function toEntry(r: Row): RegistryEntry {
  return {
    artifactId: asStr(r.artifact_id),
    title: asStr(r.title),
    description: asStr(r.description),
    currentVersion: Number(r.current_version),
    allowedGroups: toGroups(r.allowed_groups),
    createdBy: asStr(r.created_by),
    updatedBy: asStr(r.updated_by),
    updatedAt: asStr(r.updated_at),
  };
}

const REGISTRY_COLUMNS =
  'artifact_id, title, description, current_version, allowed_groups, created_by, updated_by, updated_at';

/** Lo que el usuario puede ver. El row filter de UC decide; esta consulta no filtra por grupo. */
export async function listArtifacts(userClient: WorkspaceClient): Promise<RegistryEntry[]> {
  const { rows } = await runStatement(
    userClient,
    `SELECT ${REGISTRY_COLUMNS} FROM ${registry()} ORDER BY updated_at DESC`,
    { rowLimit: 500 }
  );
  return rows.map(toEntry);
}

/** Prueba con datos sintéticos. La máscara es la de UC; no calculamos el valor a partir del rol. */
export async function demoAccess(userClient: WorkspaceClient) {
  const { rows } = await runStatement(
    userClient,
    `SELECT session_user() AS principal, count(*) AS employees, count(salario) AS visible,
            min_by(salario, empleado_id) AS salary, min(empleado_id) AS employee
       FROM ${FQ()}.hr_dataset`,
    { rowLimit: 1 }
  );
  if (!rows.length || !Number(rows[0].employees)) return null;
  const { principal, employees, visible, employee, salary } = rows[0];
  return {
    principal: asStr(principal),
    employees: Number(employees),
    visible: Number(visible),
    employee: asStr(employee),
    salary: salary == null ? null : Number(salary),
  };
}

export async function getEntry(userClient: WorkspaceClient, artifactId: string): Promise<RegistryEntry | null> {
  const { rows } = await runStatement(
    userClient,
    `SELECT ${REGISTRY_COLUMNS} FROM ${registry()} WHERE artifact_id = :id`,
    { params: { id: { value: artifactId } }, rowLimit: 1 }
  );
  return rows.length ? toEntry(rows[0]) : null;
}

export interface StoredVersion {
  version: number;
  html: string;
  queries: ArtifactQuery[];
  prompt: string;
  createdBy: string;
  createdAt: string;
  changeNote: string;
}

export async function getVersion(
  spClient: WorkspaceClient,
  artifactId: string,
  version: number
): Promise<StoredVersion | null> {
  const { rows } = await runStatement(
    spClient,
    `SELECT version, html, queries_json, prompt, created_by, created_at, change_note
       FROM ${versions()} WHERE artifact_id = :id AND version = :v`,
    { params: { id: { value: artifactId }, v: { value: String(version), type: 'INT' } }, rowLimit: 1 }
  );
  if (!rows.length) return null;
  const r = rows[0];
  let queries: ArtifactQuery[] = [];
  try {
    queries = JSON.parse(asStr(r.queries_json) || '[]') as ArtifactQuery[];
  } catch {
    queries = [];
  }
  return {
    version: Number(r.version),
    html: asStr(r.html),
    queries,
    prompt: asStr(r.prompt),
    createdBy: asStr(r.created_by),
    createdAt: asStr(r.created_at),
    changeNote: asStr(r.change_note),
  };
}

export interface VersionSummary {
  version: number;
  createdBy: string;
  createdAt: string;
  changeNote: string;
  prompt: string;
  contentSha256: string;
}

export async function listVersions(spClient: WorkspaceClient, artifactId: string): Promise<VersionSummary[]> {
  const { rows } = await runStatement(
    spClient,
    `SELECT version, created_by, created_at, change_note, prompt, content_sha256
       FROM ${versions()} WHERE artifact_id = :id ORDER BY version DESC`,
    { params: { id: { value: artifactId } }, rowLimit: 200 }
  );
  return rows.map((r) => ({
    version: Number(r.version),
    createdBy: asStr(r.created_by),
    createdAt: asStr(r.created_at),
    changeNote: asStr(r.change_note),
    prompt: asStr(r.prompt),
    contentSha256: asStr(r.content_sha256),
  }));
}

export interface PublishInput {
  artifactId: string;
  isNew: boolean;
  title: string;
  description: string;
  html: string;
  queries: ArtifactQuery[];
  prompt: string;
  user: string;
  changeNote: string;
  allowedGroups: string[];
}

/** Agrega una version (nunca modifica una existente) y mueve el puntero del registro. */
export async function publishVersion(spClient: WorkspaceClient, input: PublishInput): Promise<number> {
  let version = 1;
  if (!input.isNew) {
    const { rows } = await runStatement(
      spClient,
      `SELECT coalesce(max(version), 0) AS v FROM ${versions()} WHERE artifact_id = :id`,
      { params: { id: { value: input.artifactId } }, rowLimit: 1 }
    );
    version = Number(rows[0]?.v ?? 0) + 1;
  }

  await runStatement(
    spClient,
    `INSERT INTO ${versions()}
       (artifact_id, version, html, queries_json, prompt, content_sha256, created_by, created_at, change_note)
     VALUES (:id, :v, :html, :queries, :prompt, :sha, :user, current_timestamp(), :note)`,
    {
      params: {
        id: { value: input.artifactId },
        v: { value: String(version), type: 'INT' },
        html: { value: input.html },
        queries: { value: JSON.stringify(input.queries) },
        prompt: { value: input.prompt.slice(0, 8000) },
        sha: { value: contentHash(input.html, input.queries) },
        user: { value: input.user },
        note: { value: input.changeNote.slice(0, 500) },
      },
    }
  );

  if (input.isNew) {
    await runStatement(
      spClient,
      `INSERT INTO ${registry()}
         (artifact_id, title, description, current_version, allowed_groups, created_by, created_at, updated_by, updated_at)
       VALUES (:id, :title, :description, :v, from_json(:groups, 'array<string>'), :user, current_timestamp(), :user, current_timestamp())`,
      {
        params: {
          id: { value: input.artifactId },
          title: { value: input.title.slice(0, 200) },
          description: { value: input.description.slice(0, 1000) },
          v: { value: String(version), type: 'INT' },
          groups: { value: JSON.stringify(input.allowedGroups) },
          user: { value: input.user },
        },
      }
    );
  } else {
    await runStatement(
      spClient,
      `UPDATE ${registry()}
          SET title = :title, description = :description, current_version = :v,
              updated_by = :user, updated_at = current_timestamp()
        WHERE artifact_id = :id`,
      {
        params: {
          id: { value: input.artifactId },
          title: { value: input.title.slice(0, 200) },
          description: { value: input.description.slice(0, 1000) },
          v: { value: String(version), type: 'INT' },
          user: { value: input.user },
        },
      }
    );
  }
  return version;
}

export async function setCurrentVersion(
  spClient: WorkspaceClient,
  artifactId: string,
  version: number,
  user: string
): Promise<void> {
  await runStatement(
    spClient,
    `UPDATE ${registry()} SET current_version = :v, updated_by = :user, updated_at = current_timestamp()
      WHERE artifact_id = :id`,
    { params: { id: { value: artifactId }, v: { value: String(version), type: 'INT' }, user: { value: user } } }
  );
}

export async function setAllowedGroups(
  spClient: WorkspaceClient,
  artifactId: string,
  groups: string[],
  user: string
): Promise<void> {
  await runStatement(
    spClient,
    `UPDATE ${registry()}
        SET allowed_groups = from_json(:groups, 'array<string>'), updated_by = :user, updated_at = current_timestamp()
      WHERE artifact_id = :id`,
    { params: { id: { value: artifactId }, groups: { value: JSON.stringify(groups) }, user: { value: user } } }
  );
}

export async function audit(
  spClient: WorkspaceClient,
  e: { user: string; role: string; action: string; artifactId?: string; version?: number; detail?: string }
): Promise<void> {
  try {
    await runStatement(
      spClient,
      `INSERT INTO ${auditLog()} (event_ts, user_email, role, action, artifact_id, version, detail)
       VALUES (current_timestamp(), :user, :role, :action, :aid, :v, :detail)`,
      {
        params: {
          user: { value: e.user },
          role: { value: e.role },
          action: { value: e.action },
          aid: { value: e.artifactId ?? null },
          v: { value: e.version === undefined ? null : String(e.version), type: 'INT' },
          detail: { value: (e.detail ?? '').slice(0, 1000) },
        },
      }
    );
  } catch (err) {
    // La auditoria no debe tumbar la peticion, pero el fallo queda en el log del app.
    console.error('[audit] no se pudo escribir el evento', e.action, err instanceof Error ? err.message : err);
  }
}
