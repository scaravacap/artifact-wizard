/**
 * Juez de render: ejecuta el artefacto con sus datos reales en un jsdom aislado y decide si se ve y
 * funciona como tablero, antes de mostrarselo al desarrollador.
 *
 * Que revisa:
 *  - el JavaScript corre sin errores;
 *  - se dibujaron graficos (SVG con formas o canvas con operaciones);
 *  - no quedaron textos de carga ("Cargando...") ni valores rotos (NaN, undefined);
 *  - hay controles (filtros, selectores, chips) y al usarlos el tablero cambia;
 *  - las consultas devolvieron filas.
 *
 * Que NO revisa: la estetica ni el layout real (jsdom no calcula estilos ni geometria). Es un juez de
 * "funciona", no de "se ve bien".
 *
 * Aislamiento: el HTML lo escribio un modelo a partir de texto que puede no ser confiable (comentarios
 * de columnas, imagenes adjuntas), y jsdom no es un sandbox de seguridad. Por eso corre en un proceso
 * hijo sin variables de entorno, con el modelo de permisos de Node (sin escritura ni procesos) y con
 * un tiempo limite; la red del artefacto se bloquea dentro del propio jsdom.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { injectData } from './artifact.js';

export interface RenderReport {
  errors: string[];
  consoleErrors: string[];
  textLength: number;
  textSample: string;
  charts: Array<{ shapes: number; labels: number }>;
  canvases: number;
  canvasOps: number;
  loading: string[];
  bad: string[];
  /** Textos visibles que avisan que el resultado se corto por el limite de filas. */
  truncNotices?: string[];
  controlsFound: number;
  tested: Array<{ kind: string; label: string; changed: boolean }>;
  stable: boolean;
  fatal?: string;
}

export interface RenderInput {
  /** Filas por consulta, como las recibiria el artefacto. */
  data: Record<string, unknown[]>;
  /** Consultas que fallaron al ejecutarse, con su mensaje. */
  errors: Record<string, string>;
  /** Consultas cuyo resultado se corto en el limite de filas. */
  truncated?: string[];
  title: string;
}

export interface RenderVerdict {
  ok: boolean;
  /** Motivos concretos, redactados para que el disenador los corrija. */
  problems: string[];
  /** El juez no pudo correr (tiempo, proceso); no bloquea al artefacto. */
  skipped?: string;
  stats: {
    charts: number;
    controls: number;
    controlsThatChange: number;
    rows: number;
  };
}

const MIN_TEXT = 150;
const MIN_CHARTS = 2;
const MIN_SHAPES = 3;

/** Conclusiones a partir de las mediciones. Pura: se prueba sin jsdom. */
export function evaluateReport(report: RenderReport, input: RenderInput): RenderVerdict {
  const problems: string[] = [];
  const rowCounts = Object.values(input.data).map((r) => r.length);
  const rows = rowCounts.reduce((a, b) => a + b, 0);
  const drawn = report.charts.filter((c) => c.shapes >= MIN_SHAPES).length + (report.canvasOps > 0 ? report.canvases : 0);
  const emptySvgs = report.charts.filter((c) => c.shapes === 0 && c.labels === 0).length;
  const effective = report.tested.filter((t) => t.changed).length;

  const stats = { charts: drawn, controls: report.controlsFound, controlsThatChange: effective, rows };

  for (const [name, msg] of Object.entries(input.errors)) {
    problems.push(`La consulta "${name}" fallo al ejecutarse con datos reales: ${msg}`);
  }
  if (Object.keys(input.errors).length === 0 && rowCounts.length > 0 && rows === 0) {
    problems.push(
      'Todas las consultas devolvieron 0 filas con los datos reales. Revisa los filtros del SQL (fechas, valores literales) para que traigan datos.'
    );
  }

  for (const name of input.truncated ?? []) {
    problems.push(
      `La consulta "${name}" devolvio el maximo de filas y el resultado se corto, asi que las cifras del tablero quedarian incompletas. ` +
        'Agrega mas el SQL (menor grano de fecha, top N mas una fila "Otros", o suma por las dimensiones que usan los filtros) para quedar bajo 2,000 filas.'
    );
  }

  if ((input.truncated ?? []).length === 0 && (report.truncNotices ?? []).length > 0) {
    problems.push(
      `Muestra el aviso "${(report.truncNotices ?? [])[0].slice(0, 90)}" aunque ningun resultado se corto. ` +
        'ARTIFACT_META.truncated es una lista con los nombres de las consultas cortadas: el aviso solo debe salir si `ARTIFACT_META.truncated.length > 0` (una lista vacia es verdadera en JavaScript).'
    );
  }

  if (report.fatal) {
    problems.push(`El documento no se pudo cargar: ${report.fatal.split('\n')[0]}`);
    return { ok: false, problems, stats };
  }

  const scriptErrors = [...report.errors, ...report.consoleErrors];
  if (scriptErrors.length > 0) {
    problems.push(
      `El JavaScript del artefacto lanza errores al ejecutarse: ${scriptErrors.slice(0, 4).join(' | ')}. ` +
        'Corrige el script para que no se rompa y deja que todo el render ocurra al cargar.'
    );
  }

  const hasDataIssue = Object.keys(input.errors).length > 0 || (rowCounts.length > 0 && rows === 0);
  if (!hasDataIssue) {
    if (report.textLength < MIN_TEXT) {
      problems.push(`El tablero quedo casi vacio: solo ${report.textLength} caracteres de texto visibles despues de cargar.`);
    }
    if (drawn < MIN_CHARTS) {
      problems.push(
        `Solo se dibujaron ${drawn} graficos con contenido (se esperan al menos ${MIN_CHARTS}). ` +
          'Revisa que cada grafico se pinte desde window.ARTIFACT_DATA al cargar.'
      );
    } else if (emptySvgs > 0) {
      problems.push(`${emptySvgs} graficos SVG quedaron vacios (sin formas ni etiquetas).`);
    }
    if (report.loading.length > 0) {
      problems.push(
        `Quedaron textos de carga visibles despues de renderizar: "${report.loading.slice(0, 3).join('", "')}". ` +
          'Reemplazalos con el dato calculado, o no los pongas: los datos ya estan en window.ARTIFACT_DATA al ejecutar el script.'
      );
    }
    if (report.bad.length > 0) {
      problems.push(
        `Hay valores rotos visibles (NaN, undefined, null): "${report.bad.slice(0, 3).join('", "')}". ` +
          'Protege los calculos contra columnas ausentes o divisiones entre cero.'
      );
    }
    if (report.controlsFound === 0) {
      problems.push(
        'No hay controles de filtro: ni selectores, ni chips, ni botones. El tablero debe permitir filtrar por periodo y por al menos una dimension.'
      );
    } else if (report.stable && report.tested.length > 0 && effective === 0) {
      const names = report.tested.slice(0, 5).map((t) => `"${t.label}"`);
      problems.push(
        `Los controles no cambian nada: se probaron ${report.tested.length} (${names.join(', ')}) y ninguno modifico el tablero. ` +
          'Conecta cada filtro con addEventListener y vuelve a pintar todos los graficos, KPIs y tablas con el conjunto filtrado.'
      );
    }
  }

  return { ok: problems.length === 0, problems, stats };
}

function jsdomPath(): string {
  return createRequire(import.meta.url).resolve('jsdom');
}

function workerPath(): string {
  return path.join(process.cwd(), 'server', 'lib', 'render-worker.cjs');
}

/** Banderas del modelo de permisos de Node: solo lectura. Si esta version no lo soporta, sigue sin el. */
function permissionFlags(): string[] {
  return process.allowedNodeEnvironmentFlags.has('--permission') ? ['--permission', '--allow-fs-read=*'] : [];
}

export async function measureRender(html: string, input: RenderInput, timeoutMs = 25_000): Promise<RenderReport> {
  const framed = injectData(html, {
    data: input.data,
    errors: input.errors,
    title: input.title,
    truncated: input.truncated,
  });
  return new Promise<RenderReport>((resolve, reject) => {
    const child = spawn(process.execPath, [...permissionFlags(), workerPath()], {
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('El juez de render excedio el tiempo limite.'));
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(out) as RenderReport);
      } catch {
        reject(new Error(`El juez de render no devolvio un reporte valido. ${err.slice(0, 300)}`));
      }
    });
    child.stdin.end(JSON.stringify({ html: framed, jsdomPath: jsdomPath() }));
  });
}

/** Juzga el artefacto. Si el juez no puede correr, devuelve `skipped` y no bloquea. */
export async function judgeRender(html: string, input: RenderInput): Promise<RenderVerdict> {
  try {
    const report = await measureRender(html, input);
    return evaluateReport(report, input);
  } catch (err) {
    const rows = Object.values(input.data).reduce((a, r) => a + r.length, 0);
    return {
      ok: true,
      problems: [],
      skipped: err instanceof Error ? err.message : String(err),
      stats: { charts: 0, controls: 0, controlsThatChange: 0, rows },
    };
  }
}
