/**
 * Descubrimiento de tablas a partir de lo que el desarrollador describe con sus palabras.
 *
 * La busqueda corre con el token del desarrollador sobre `system.information_schema.tables`, que solo
 * lista lo que esa persona tiene permiso de ver. Primero se acota por palabras clave; despues el agente
 * (modo de seleccion) elige las tablas que hacen falta entre las candidatas, y la app valida que lo
 * elegido este entre ellas.
 */

import type { WorkspaceClient } from '@databricks/appkit';
import { asStr, runStatement } from './warehouse.js';

export interface Candidate {
  name: string;
  type: string;
  comment: string;
  score: number;
}

const STOPWORDS = new Set(
  (
    'un una unos unas el la los las de del al en con por para que como quiero quisiera necesito crear crea genera ' +
    'generar hazme haz dame muestra mostrar muestrame ver tablero tableros dashboard dashboards reporte reportes ' +
    'informe informes grafico graficos grafica graficas visualizacion visualizaciones tabla tablas datos dato ' +
    'usar usa utiliza utilizar sobre entre desde hasta mas menos cada todo todos todas esta este esto estos estas ' +
    'sus tus mis nuestro nuestra evolucion mensual diario diaria anual semanal top ranking indicadores indicador ' +
    'kpi kpis filtros filtro interactivo interactiva dinamico dinamica ejecutivo ejecutiva general resumen detalle ' +
    'comparar comparacion comparativo tendencia tendencias analisis analizar incluye incluir agrega agregar ' +
    'quiero tener donde cuando cual cuales cuanto cuantos que tambien ademas segun'
  ).split(/\s+/)
);

export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Palabras clave utiles para buscar en catalogos, esquemas, nombres y comentarios. */
export function keywords(texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) {
    for (const raw of normalize(t).split(/[^a-z0-9]+/)) {
      if (raw.length < 3 || STOPWORDS.has(raw) || /^\d+$/.test(raw)) continue;
      // Singular aproximado: ventas -> venta, paises -> pais, clientes -> client.
      const stem =
        raw.length > 4 && raw.endsWith('es')
          ? raw.slice(0, -2)
          : raw.length > 4 && raw.endsWith('s')
            ? raw.slice(0, -1)
            : raw;
      if (stem.length >= 3 && !out.includes(stem)) out.push(stem);
    }
  }
  return out.slice(0, 12);
}

const MAX_CANDIDATES = 60;

export async function findCandidates(userClient: WorkspaceClient, texts: string[]): Promise<Candidate[]> {
  const words = keywords(texts);
  if (words.length === 0) return [];

  const params: Record<string, { value: string }> = {};
  const likes = words.map((w, i) => {
    params[`k${i}`] = { value: `%${w}%` };
    return `haystack LIKE :k${i}`;
  });

  const { rows } = await runStatement(
    userClient,
    `WITH t AS (
       SELECT table_catalog, table_schema, table_name, table_type, comment,
              translate(lower(concat_ws(' ', table_catalog, table_schema, table_name, comment)),
                        'áéíóúüñ', 'aeiouun') AS haystack
         FROM system.information_schema.tables
        WHERE table_catalog NOT IN ('system', 'samples', '__databricks_internal', 'hive_metastore')
          AND table_schema <> 'information_schema'
          AND table_name NOT LIKE 'event\\_log\\_%'
          AND table_name NOT LIKE '\\_\\_materialization%'
     )
     SELECT table_catalog, table_schema, table_name, table_type, comment FROM t
      WHERE ${likes.join(' OR ')}
      LIMIT 600`,
    { params, rowLimit: 600, timeoutMs: 90_000 }
  );

  const scored = rows.map((r): Candidate => {
    const name = `${asStr(r.table_catalog)}.${asStr(r.table_schema)}.${asStr(r.table_name)}`;
    const comment = asStr(r.comment);
    const path = normalize(name);
    const doc = normalize(comment);
    let score = 0;
    for (const w of words) {
      if (path.includes(w)) score += 2;
      else if (doc.includes(w)) score += 1;
    }
    return { name, type: asStr(r.table_type), comment, score };
  });
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return scored.slice(0, MAX_CANDIDATES);
}

/** Mensaje de seleccion para el agente. Todo el texto de la persona va dentro de <peticion>. */
export function selectionMessage(request: string, inUse: string[], candidates: Candidate[]): string {
  const lines = candidates.map(
    (c) => `- ${c.name} [${c.type}]${c.comment ? ` -- ${c.comment.slice(0, 220).replace(/\s+/g, ' ')}` : ''}`
  );
  return [
    '<seleccion_tablas>',
    `<peticion>${request}</peticion>`,
    `<en_uso>${inUse.join(', ') || '(ninguna)'}</en_uso>`,
    `<candidatas>\n${lines.join('\n')}\n</candidatas>`,
    '</seleccion_tablas>',
  ].join('\n');
}

/** Nombres elegidos por el agente, limitados a las candidatas (el texto del agente no es de confianza). */
export function parseSelection(raw: string, allowed: string[], max = 5): string[] {
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return [];
  try {
    const data = JSON.parse(m[0]) as { tablas?: unknown };
    if (!Array.isArray(data.tablas)) return [];
    const ok = new Set(allowed);
    const picked: string[] = [];
    for (const t of data.tablas as unknown[]) {
      if (typeof t === 'string' && ok.has(t) && !picked.includes(t)) picked.push(t);
    }
    return picked.slice(0, max);
  } catch {
    return [];
  }
}
