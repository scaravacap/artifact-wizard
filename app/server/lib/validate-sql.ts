/**
 * Validacion de las consultas SQL que trae un artefacto.
 *
 * Las consultas las escribe un LLM y se ejecutan cada vez que alguien abre el artefacto, con la
 * identidad de esa persona. Unity Catalog ya limita lo que cada persona puede leer; esta capa
 * agrega una segunda puerta: una sola sentencia de lectura, sin DDL ni DML ni funciones que salgan
 * del warehouse.
 */

export type SqlCheck = { ok: true; sql: string } | { ok: false; error: string };

const MAX_SQL_LENGTH = 8000;

const FORBIDDEN_KEYWORDS = [
  'insert',
  'update',
  'delete',
  'merge',
  'drop',
  'create',
  'alter',
  'truncate',
  'grant',
  'revoke',
  'call',
  'copy',
  'optimize',
  'vacuum',
  'refresh',
  'set',
  'use',
  'declare',
  'execute',
  'explain',
  'describe',
  'show',
  'into',
];

// Funciones de tabla o escalares que leen fuera de Unity Catalog, llaman a la red o cuestan mas de lo previsto.
const FORBIDDEN_FUNCTIONS = [
  'read_files',
  'http_request',
  'remote_query',
  'ai_query',
  'ai_gen',
  'ai_classify',
  'ai_extract',
  'ai_summarize',
  'ai_translate',
  'ai_forecast',
  'ai_parse_document',
  'vector_search',
  'python_udf',
  'reflect',
  'java_method',
  'try_reflect',
];

/** Quita literales de texto, identificadores entre comillas y comentarios; deja solo la estructura. */
export function stripLiteralsAndComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === '-' && n === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      i++;
      while (i < sql.length) {
        if (sql[i] === '\\' && quote !== '`') {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          break;
        }
        i++;
      }
      i++;
      out += quote === '`' ? ' _ident_ ' : " '' ";
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export function validateReadOnlySql(input: string): SqlCheck {
  let sql = (input ?? '').trim();
  while (sql.endsWith(';')) sql = sql.slice(0, -1).trimEnd();
  if (!sql) return { ok: false, error: 'La consulta esta vacia.' };
  if (sql.length > MAX_SQL_LENGTH) return { ok: false, error: 'La consulta supera 8,000 caracteres.' };

  const skeleton = stripLiteralsAndComments(sql).toLowerCase();
  if (skeleton.includes(';')) return { ok: false, error: 'Solo se permite una sentencia por consulta.' };
  if (!/^\s*\(*\s*(select|with)\b/.test(skeleton)) {
    return { ok: false, error: 'La consulta debe empezar con SELECT o WITH.' };
  }
  for (const kw of FORBIDDEN_KEYWORDS) {
    if (new RegExp(`\\b${kw}\\b`).test(skeleton)) {
      return { ok: false, error: `La palabra ${kw.toUpperCase()} no esta permitida en una consulta de lectura.` };
    }
  }
  for (const fn of FORBIDDEN_FUNCTIONS) {
    if (new RegExp(`\\b${fn}\\s*\\(`).test(skeleton)) {
      return { ok: false, error: `La funcion ${fn} no esta permitida.` };
    }
  }
  return { ok: true, sql };
}
