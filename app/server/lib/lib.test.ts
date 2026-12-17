import { describe, expect, test } from 'vitest';
import { FRAME_HEADERS, injectData, lintHtml, parseAgentOutput, safeJson } from './artifact.js';
import { extractTableNames } from './context.js';
import { keywords, parseSelection, selectionMessage } from './discover.js';
import { lastAssistantText } from './agent-client.js';
import { validateReadOnlySql } from './validate-sql.js';

describe('validateReadOnlySql', () => {
  test.each([
    'SELECT 1',
    'select pais, sum(monto_usd) from demo.artifact_wizard.demo_ventas group by pais;',
    'WITH t AS (SELECT 1 AS a) SELECT * FROM t',
    "SELECT 'a;b' AS x, '-- no es comentario' AS y",
    'SELECT * FROM t -- comentario con DROP TABLE x',
    'SELECT `set` FROM t',
  ])('acepta: %s', (sql) => {
    expect(validateReadOnlySql(sql).ok).toBe(true);
  });

  test.each([
    ['DROP TABLE t', 'SELECT o WITH'],
    ['SELECT 1; DROP TABLE t', 'una sentencia'],
    ['INSERT INTO t VALUES (1)', 'SELECT o WITH'],
    ['WITH x AS (SELECT 1) DELETE FROM t', 'DELETE'],
    ['SELECT * FROM read_files("s3://x")', 'read_files'],
    ["SELECT http_request(conn => 'x', method => 'GET', path => '/')", 'http_request'],
    ["SELECT ai_query('modelo', 'hola')", 'ai_query'],
    ['SELECT * FROM t; SELECT 2', 'una sentencia'],
    ['SELECT 1 /* x */; GRANT SELECT ON t TO u', 'una sentencia'],
    ['', 'vacia'],
  ])('rechaza: %s', (sql, fragment) => {
    const r = validateReadOnlySql(sql);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.toLowerCase()).toContain(fragment.toLowerCase());
  });

  test('no se deja engañar por palabras prohibidas dentro de literales', () => {
    expect(validateReadOnlySql("SELECT 'DROP TABLE x; DELETE FROM y' AS msg").ok).toBe(true);
  });
});

describe('parseAgentOutput', () => {
  const ok = `Aqui tienes el tablero.
<title>Ventas por pais</title>
<description>Monto por pais</description>
<query name="ventas_pais">SELECT pais, sum(monto_usd) AS monto FROM c.s.t GROUP BY pais</query>
<html>
<!doctype html><html><body><script>console.log(window.ARTIFACT_DATA.ventas_pais)</script></body></html>
</html>`;

  test('extrae mensaje, metadatos, consultas y html', () => {
    const p = parseAgentOutput(ok);
    expect(p.problems).toEqual([]);
    expect(p.message).toBe('Aqui tienes el tablero.');
    expect(p.artifact?.title).toBe('Ventas por pais');
    expect(p.artifact?.queries).toHaveLength(1);
    expect(p.artifact?.html).toContain('ARTIFACT_DATA');
    expect(p.artifact?.html.startsWith('<!doctype html>')).toBe(true);
  });

  test('un texto sin etiquetas es solo mensaje (rechazo del guardrail o pregunta)', () => {
    const p = parseAgentOutput('Solo puedo ayudarte con artefactos.');
    expect(p.artifact).toBeUndefined();
    expect(p.problems).toEqual([]);
  });

  test('HTML truncado no produce artefacto', () => {
    const p = parseAgentOutput('<title>x</title><html><body>sin cerrar');
    expect(p.artifact).toBeUndefined();
    expect(p.problems[0]).toContain('incompleta');
  });

  test('reporta consultas peligrosas y nombres invalidos', () => {
    const p = parseAgentOutput(
      '<title>x</title><query name="Bad Name">SELECT 1</query><query name="borra">DROP TABLE t</query><html><body></body></html>'
    );
    expect(p.problems.join(' ')).toContain('Nombre de consulta invalido');
    expect(p.problems.join(' ')).toContain('borra');
  });

  test('quita cercas de codigo dentro del bloque html', () => {
    const p = parseAgentOutput('<title>x</title><html>\n```html\n<html><body>hola</body></html>\n```\n</html>');
    expect(p.artifact?.html.startsWith('<html>')).toBe(true);
    expect(p.artifact?.html.includes('```')).toBe(false);
  });
});

describe('lintHtml', () => {
  test('avisa de recursos externos y red', () => {
    const w = lintHtml('<script src="https://cdn.x/y.js"></script><script>fetch("/x")</script>', []);
    expect(w.length).toBeGreaterThanOrEqual(2);
  });
  test('sin avisos en un artefacto limpio', () => {
    expect(
      lintHtml('<body><script>const d=window.ARTIFACT_DATA.q</script></body>', [{ name: 'q', sql: 'SELECT 1' }])
    ).toEqual([]);
  });
});

describe('injectData', () => {
  test('inserta los datos como primer script del head y escapa </script>', () => {
    const html = injectData('<html><head><title>t</title></head><body></body></html>', {
      data: { q: [{ a: '</script><img src=x onerror=alert(1)>' }] },
      errors: {},
      title: 'T',
    });
    expect(html.indexOf('window.ARTIFACT_DATA')).toBeLessThan(html.indexOf('<title>'));
    expect(html).not.toContain('</script><img');
    expect(html).toContain('\\u003c/script\\u003e');
  });
  test('funciona sin head', () => {
    expect(injectData('<!doctype html><body>x</body>', { data: {}, errors: {}, title: 't' })).toContain(
      'ARTIFACT_DATA'
    );
  });
  test('safeJson escapa separadores de linea', () => {
    expect(safeJson('\u2028')).toContain('\\u2028');
  });
});

describe('frame', () => {
  test('el CSP bloquea red y recursos externos', () => {
    const csp = FRAME_HEADERS['Content-Security-Policy'];
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
  });
});

describe('extractTableNames', () => {
  test('detecta nombres de tres partes en el texto y en la lista explicita', () => {
    const names = extractTableNames(
      ['usa `demo.artifact_wizard.demo_ventas` y main.x.y'],
      ['a.b.c', 'no-valida']
    );
    expect(names).toEqual(['a.b.c', 'demo.artifact_wizard.demo_ventas', 'main.x.y']);
  });
});

describe('lastAssistantText', () => {
  test('toma el ultimo mensaje del agente, en texto o en bloques', () => {
    expect(lastAssistantText({ output: { output: [{ type: 'ai', content: 'hola' }] } })).toBe('hola');
    expect(
      lastAssistantText({ output: { output: [{ type: 'ai', content: [{ type: 'text', text: 'a' }, { text: 'b' }] }] } })
    ).toBe('ab');
    expect(lastAssistantText({})).toBe('');
  });
});

describe('discover', () => {
  test('keywords quita acentos, palabras de relleno y plurales', () => {
    expect(keywords(['Un tablero de ventas por país y categoría por canal minorista'])).toEqual([
      'venta',
      'pais',
      'categoria',
      'canal',
      'minorista',
    ]);
  });

  test('parseSelection solo acepta nombres que estaban entre las candidatas', () => {
    const allowed = ['a.b.ventas', 'a.b.cuota'];
    expect(
      parseSelection('{"tablas": ["a.b.ventas", "x.y.inventada", "a.b.ventas", "a.b.cuota"], "motivo": "m"}', allowed)
    ).toEqual(['a.b.ventas', 'a.b.cuota']);
    expect(parseSelection('no es json', allowed)).toEqual([]);
    expect(parseSelection('{"tablas": "a.b.ventas"}', allowed)).toEqual([]);
  });

  test('selectionMessage lista las candidatas dentro del bloque', () => {
    const m = selectionMessage(
      'ventas',
      ['a.b.c'],
      [{ name: 'a.b.c', type: 'MANAGED', comment: 'Ventas\ndiarias', score: 3 }]
    );
    expect(m).toContain('<seleccion_tablas>');
    expect(m).toContain('- a.b.c [MANAGED] -- Ventas diarias');
    expect(m).toContain('<en_uso>a.b.c</en_uso>');
  });
});
