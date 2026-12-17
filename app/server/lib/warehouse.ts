/**
 * Ejecucion de SQL contra el SQL Warehouse con el cliente que se le pase:
 * el del usuario (OBO) para leer datos y registro, el del service principal para escribir.
 */

import type { WorkspaceClient } from '@databricks/appkit';

export type Row = Record<string, unknown>;

export interface RunOptions {
  rowLimit?: number;
  params?: Record<string, { value: string | null; type?: 'STRING' | 'INT' | 'BIGINT' }>;
  /** Tiempo maximo total, incluido el arranque del warehouse. */
  timeoutMs?: number;
}

export interface RunResult {
  rows: Row[];
  truncated: boolean;
}

const NUMERIC = new Set(['BYTE', 'SHORT', 'INT', 'LONG', 'FLOAT', 'DOUBLE', 'DECIMAL']);

/** Texto de un valor de fila sin pasar por '[object Object]'. */
export function asStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

export function warehouseId(): string {
  const id = process.env.DATABRICKS_WAREHOUSE_ID;
  if (!id) throw new Error('DATABRICKS_WAREHOUSE_ID no esta definido.');
  return id;
}

function castValue(value: unknown, type: string): unknown {
  if (value === null || value === undefined) return null;
  const s = asStr(value);
  if (NUMERIC.has(type)) {
    const n = Number(s);
    return Number.isFinite(n) ? n : s;
  }
  if (type === 'BOOLEAN') return s === 'true';
  return s;
}

/** Mensaje apto para mostrarse: sin trazas internas. */
export function cleanError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.split('\n')[0].slice(0, 400);
}

export async function runStatement(
  client: WorkspaceClient,
  statement: string,
  opts: RunOptions = {}
): Promise<RunResult> {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const parameters = Object.entries(opts.params ?? {}).map(([name, p]) => ({
    name,
    value: p.value ?? undefined,
    type: p.type ?? 'STRING',
  }));

  let res = await client.statementExecution.executeStatement({
    warehouse_id: warehouseId(),
    statement,
    wait_timeout: '30s',
    on_wait_timeout: 'CONTINUE',
    disposition: 'INLINE',
    format: 'JSON_ARRAY',
    row_limit: opts.rowLimit,
    parameters: parameters.length ? parameters : undefined,
  });

  const deadline = Date.now() + timeoutMs;
  while (res.status && (res.status.state === 'PENDING' || res.status.state === 'RUNNING')) {
    if (Date.now() > deadline) {
      if (res.statement_id)
        await client.statementExecution.cancelExecution({ statement_id: res.statement_id }).catch(() => {});
      throw new Error('La consulta supero el tiempo maximo.');
    }
    await new Promise((r) => setTimeout(r, 1500));
    res = await client.statementExecution.getStatement({ statement_id: res.statement_id as string });
  }

  if (res.status?.state !== 'SUCCEEDED') {
    throw new Error(res.status?.error?.message ?? `La consulta termino en estado ${res.status?.state}.`);
  }

  const columns = res.manifest?.schema?.columns ?? [];
  const data = res.result?.data_array ?? [];
  const rows = data.map((arr) => {
    const row: Row = {};
    columns.forEach((c, i) => {
      row[c.name as string] = castValue(arr[i], String(c.type_name ?? 'STRING'));
    });
    return row;
  });
  return { rows, truncated: Boolean(res.manifest?.truncated) };
}

/** GET a la API REST del workspace con las credenciales del cliente dado (para endpoints sin metodo tipado). */
export async function restGet<T>(client: WorkspaceClient, path: string): Promise<T> {
  const headers = new Headers({ Accept: 'application/json' });
  await client.config.authenticate(headers);
  const host = String(client.config.host ?? '').replace(/\/$/, '');
  const res = await fetch(`${host}${path}`, { headers });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `HTTP ${res.status} en ${path.split('?')[0]}`);
  }
  return (await res.json()) as T;
}
