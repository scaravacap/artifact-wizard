/**
 * Solo metadatos. El permiso para descubrir una tabla no implica que se pueda leer.
 */

import type { WorkspaceClient } from '@databricks/appkit';
import { asStr, type Row, runStatement } from './warehouse.js';

const TABLE_NAME = /\b[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\b/g;
export const MAX_TABLES = 5;

export function extractTableNames(texts: string[], explicit: string[] = []): string[] {
  const found = new Set<string>();
  for (const t of explicit) {
    const n = t.trim().replace(/`/g, '');
    if (/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(n)) found.add(n);
  }
  for (const text of texts) for (const m of text.replace(/`/g, '').matchAll(TABLE_NAME)) found.add(m[0]);
  return [...found].slice(0, MAX_TABLES);
}

export interface TableContext {
  text: string;
  resolved: string[];
  unresolved: Array<{ name: string; reason: string }>;
}

export async function buildTableContext(userClient: WorkspaceClient, tables: string[]): Promise<TableContext> {
  const blocks: string[] = [];
  const resolved: string[] = [];
  const unresolved: Array<{ name: string; reason: string }> = [];

  for (const name of extractTableNames([], tables)) {
    try {
      const [catalog, schema, table] = name.split('.');
      // information_schema respeta los permisos del usuario y solo pide el scope sql del token.
      const params = { s: { value: schema }, t: { value: table } };
      const cols = await runStatement(
        userClient,
        `SELECT column_name, data_type, comment FROM ${catalog}.information_schema.columns
          WHERE table_schema = :s AND table_name = :t ORDER BY ordinal_position`,
        { params, rowLimit: 200, timeoutMs: 90_000 }
      );
      if (cols.rows.length === 0) throw new Error('No existe o no tienes acceso.');
      const meta = await runStatement(
        userClient,
        `SELECT comment FROM ${catalog}.information_schema.tables WHERE table_schema = :s AND table_name = :t`,
        { params, rowLimit: 1, timeoutMs: 60_000 }
      ).catch(() => ({ rows: [] as Row[] }));
      const tableComment = asStr(meta.rows[0]?.comment);

      await runStatement(userClient, `SELECT 1 FROM ${name} LIMIT 1`, { rowLimit: 1, timeoutMs: 60_000 });
      const colLines = cols.rows.map(
        (c) => `- ${asStr(c.column_name)} ${asStr(c.data_type)}${c.comment ? ` -- ${asStr(c.comment)}` : ''}`
      );
      blocks.push(`Tabla ${name}${tableComment ? ` -- ${tableComment}` : ''}\nColumnas:\n${colLines.join('\n')}`);
      resolved.push(name);
    } catch {
      unresolved.push({ name, reason: 'DBSQL no pudo confirmar la lectura con tu identidad.' });
    }
  }
  return { text: blocks.join('\n\n'), resolved, unresolved };
}
