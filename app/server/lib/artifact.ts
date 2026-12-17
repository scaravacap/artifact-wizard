/**
 * Formato del artefacto: parseo de la salida del agente, lint del HTML e inyeccion de datos.
 */

import { createHash } from 'node:crypto';
import { validateReadOnlySql } from './validate-sql.js';

export interface ArtifactQuery {
  name: string;
  sql: string;
}

export interface ParsedAgentOutput {
  /** Texto que el agente dirige al desarrollador (fuera de las etiquetas). */
  message: string;
  artifact?: {
    title: string;
    description: string;
    queries: ArtifactQuery[];
    html: string;
  };
  /** Motivos por los que la salida con etiquetas no es utilizable (por ejemplo, truncada). */
  problems: string[];
}

export const MAX_HTML_BYTES = 1_500_000;
export const MAX_QUERIES = 6;
const QUERY_NAME = /^[a-z][a-z0-9_]{0,39}$/;

function tag(text: string, name: string): string | undefined {
  const m = text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? m[1].trim() : undefined;
}

function stripFence(html: string): string {
  return html
    .replace(/^\s*```(?:html)?\s*\n/i, '')
    .replace(/\n\s*```\s*$/, '')
    .trim();
}

export function parseAgentOutput(raw: string): ParsedAgentOutput {
  const problems: string[] = [];
  const firstTag = raw.search(/<(title|description|query\b|html)/);
  const message = (firstTag === -1 ? raw : raw.slice(0, firstTag)).trim();

  if (!/<html>/.test(raw) && !/<query\b/.test(raw) && !/<title>/.test(raw)) {
    return { message, problems };
  }

  const htmlOpen = raw.indexOf('<html>');
  const htmlClose = raw.lastIndexOf('</html>');
  if (htmlOpen === -1 || htmlClose === -1 || htmlClose < htmlOpen) {
    return {
      message,
      problems: ['La respuesta del agente quedo incompleta (el HTML no se cerro). Pide el artefacto de nuevo.'],
    };
  }
  const html = stripFence(raw.slice(htmlOpen + '<html>'.length, htmlClose));
  // Las etiquetas de metadatos se buscan fuera del bloque HTML.
  const outside = raw.slice(0, htmlOpen) + raw.slice(htmlClose + '</html>'.length);

  const title = tag(outside, 'title') ?? 'Artefacto sin titulo';
  const description = tag(outside, 'description') ?? '';

  const queries: ArtifactQuery[] = [];
  const seen = new Set<string>();
  for (const m of outside.matchAll(/<query\s+name="([^"]*)">([\s\S]*?)<\/query>/g)) {
    const name = m[1].trim();
    if (!QUERY_NAME.test(name)) {
      problems.push(`Nombre de consulta invalido: "${name}". Usa snake_case.`);
      continue;
    }
    if (seen.has(name)) {
      problems.push(`Nombre de consulta repetido: "${name}".`);
      continue;
    }
    seen.add(name);
    queries.push({ name, sql: m[2].trim() });
  }
  if (queries.length > MAX_QUERIES)
    problems.push(`El artefacto trae ${queries.length} consultas; el maximo es ${MAX_QUERIES}.`);
  for (const q of queries) {
    const check = validateReadOnlySql(q.sql);
    if (!check.ok) problems.push(`Consulta "${q.name}": ${check.error}`);
    else q.sql = check.sql;
  }
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) problems.push('El HTML supera 1.5 MB.');
  if (!html) problems.push('El HTML esta vacio.');
  const issue = templateIssue(html, queries);
  if (issue) problems.push(issue);

  return { message, artifact: { title, description, queries, html }, problems };
}

/** Comprobación del contrato de plantilla, no una clasificación exhaustiva de contenido sensible. */
export function templateIssue(html: string, queries: ArtifactQuery[]): string | undefined {
  if (!queries.length || !/\bARTIFACT_DATA\b/.test(html))
    return 'El tablero debe consultar DBSQL y leer window.ARTIFACT_DATA.';
  if (/\bARTIFACT_DATA\s*=(?!=)/.test(html) || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(html))
    return 'La plantilla no puede incluir datos precargados ni correos literales. Usa solo window.ARTIFACT_DATA.';
  return undefined;
}

/** Advertencias para el desarrollador. Lo que de verdad protege es el sandbox y el CSP del frame. */
export function lintHtml(html: string, queries: ArtifactQuery[]): string[] {
  const warnings: string[] = [];
  const checks: Array<[RegExp, string]> = [
    [/<script[^>]+src\s*=/i, 'Carga un script externo: el sandbox lo bloquea.'],
    [/<link[^>]+href\s*=\s*["']?https?:/i, 'Carga una hoja de estilo o fuente externa: el sandbox la bloquea.'],
    [/\b(?:src|href)\s*=\s*["']https?:\/\//i, 'Referencia un recurso externo: el sandbox lo bloquea.'],
    [/url\(\s*["']?https?:/i, 'Usa una imagen o fuente externa en CSS: el sandbox la bloquea.'],
    [/@import/i, 'Usa @import: el sandbox lo bloquea.'],
    [/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/i, 'Intenta hacer llamadas de red: el sandbox las bloquea.'],
    [/\beval\s*\(|new\s+Function\s*\(/i, 'Usa eval o new Function.'],
    [/<iframe/i, 'Incluye un iframe.'],
    [/<form[^>]+action\s*=/i, 'Incluye un formulario que envia datos.'],
  ];
  for (const [re, msg] of checks) if (re.test(html)) warnings.push(msg);
  if (queries.length > 0 && !/ARTIFACT_DATA/.test(html)) {
    warnings.push('Tiene consultas pero el HTML no lee window.ARTIFACT_DATA.');
  }
  if (queries.length === 0 && /ARTIFACT_DATA/.test(html)) {
    warnings.push('El HTML lee window.ARTIFACT_DATA pero no hay consultas.');
  }
  return warnings;
}

export function contentHash(html: string, queries: ArtifactQuery[]): string {
  return createHash('sha256').update(html).update('\u0000').update(JSON.stringify(queries)).digest('hex');
}

/** JSON seguro para incrustarlo dentro de un <script>. */
export function safeJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface FrameData {
  data: Record<string, unknown[]>;
  errors: Record<string, string>;
  title: string;
  /** Consultas cuyo resultado se corto en el limite de filas. */
  truncated?: string[];
}

/** Inserta los datos de la consulta antes de cualquier script del artefacto. */
export function injectData(html: string, frame: FrameData): string {
  const script =
    `<script>window.ARTIFACT_DATA=${safeJson(frame.data)};` +
    `window.ARTIFACT_ERRORS=${safeJson(frame.errors)};` +
    `window.ARTIFACT_META=${safeJson({ title: frame.title, truncated: frame.truncated ?? [] })};</script>`;
  const head = html.match(/<head[^>]*>/i);
  if (head && head.index !== undefined) {
    const at = head.index + head[0].length;
    return html.slice(0, at) + script + html.slice(at);
  }
  const doctype = html.match(/^\s*<!doctype[^>]*>/i);
  if (doctype) return doctype[0] + script + html.slice(doctype[0].length);
  return script + html;
}

/** Cabeceras del frame: sin red, sin recursos externos, sin acceso al origen de la app. */
export const FRAME_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': [
    'sandbox allow-scripts',
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};
