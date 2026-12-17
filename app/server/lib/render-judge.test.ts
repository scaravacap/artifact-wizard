import { describe, expect, it } from 'vitest';
import { evaluateReport, judgeRender, type RenderInput, type RenderReport } from './render-judge.js';

const DATA: RenderInput = {
  title: 'Prueba',
  errors: {},
  data: {
    ventas: [
      { mes: '2026-01', pais: 'CR', monto: 120 },
      { mes: '2026-02', pais: 'CR', monto: 150 },
      { mes: '2026-01', pais: 'CO', monto: 90 },
      { mes: '2026-02', pais: 'CO', monto: 200 },
    ],
  },
};

/** Tablero minimo que cumple todo: KPIs, dos graficos SVG, selector y chips que repintan. */
const GOOD = `<!doctype html><html><body>
<h1 id="hero"></h1><div id="kpi"></div>
<select id="pais"><option value="">Todos</option><option value="CR">CR</option><option value="CO">CO</option></select>
<button class="chip" data-m="monto">Monto</button><button class="chip" data-m="n">Filas</button>
<svg id="bars" width="400" height="200"></svg><svg id="line" width="400" height="200"></svg>
<p id="insight"></p>
<script>
  var rows = window.ARTIFACT_DATA.ventas, pais = '', metric = 'monto';
  var NS = 'http://www.w3.org/2000/svg';
  function sum(list) { return list.reduce(function (a, r) { return a + (metric === 'monto' ? r.monto : 1); }, 0); }
  function render() {
    var f = rows.filter(function (r) { return !pais || r.pais === pais; });
    document.getElementById('hero').textContent = 'Vendimos ' + sum(f).toLocaleString('es') + ' en el periodo analizado por pais';
    document.getElementById('kpi').textContent = 'Total ' + sum(f) + ' en ' + f.length + ' registros de ventas mensuales por pais y categoria';
    document.getElementById('insight').textContent = 'Lo que dice el dato: el mayor mes concentra ' + Math.max.apply(null, f.map(function (r) { return r.monto; })) + ' de ventas y el resto se reparte entre los demas meses del periodo.';
    ['bars', 'line'].forEach(function (id) {
      var svg = document.getElementById(id); svg.innerHTML = '';
      f.forEach(function (r, i) {
        var el = document.createElementNS(NS, id === 'bars' ? 'rect' : 'circle');
        if (id === 'bars') { el.setAttribute('x', i * 20); el.setAttribute('height', r.monto / (metric === 'monto' ? 1 : 100)); el.setAttribute('width', 10); }
        else { el.setAttribute('cx', i * 20); el.setAttribute('cy', 100 - r.monto / 5); el.setAttribute('r', 4); }
        svg.appendChild(el);
      });
    });
  }
  document.getElementById('pais').addEventListener('change', function (e) { pais = e.target.value; render(); });
  document.querySelectorAll('.chip').forEach(function (b) { b.addEventListener('click', function () { metric = b.dataset.m; render(); }); });
  render();
</script></body></html>`;

describe('render-judge (jsdom real)', () => {
  it('aprueba un tablero que renderiza, tiene graficos y filtros que cambian algo', async () => {
    const v = await judgeRender(GOOD, DATA);
    expect(v.skipped).toBeUndefined();
    expect(v.problems).toEqual([]);
    expect(v.ok).toBe(true);
    expect(v.stats.charts).toBe(2);
    expect(v.stats.controlsThatChange).toBeGreaterThan(0);
  }, 40_000);

  it('detecta el aviso "se corto" cuando truncated es []', async () => {
    const html = GOOD.replace('render();\n</script>', "if (window.ARTIFACT_META.truncated) { var n = document.createElement('div'); n.textContent = 'El resultado se cortó por el límite de filas.'; document.body.appendChild(n); }\n render();\n</script>");
    const v = await judgeRender(html, DATA);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toMatch(/truncated\.length/);
  }, 40_000);

  it('detecta un script que se rompe y deja el "Cargando..." puesto', async () => {
    const html = `<html><body><h1 id="h">Cargando hallazgos...</h1>
      <script>var x = window.ARTIFACT_DATA.no_existe.map(function(r){return r;}); document.getElementById('h').textContent = 'listo';</script></body></html>`;
    const v = await judgeRender(html, DATA);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toMatch(/lanza errores/);
    expect(v.problems.join(' ')).toMatch(/Cargando/);
  }, 40_000);

  it('detecta filtros que no estan conectados a nada', async () => {
    const html = GOOD.replace(/document\.getElementById\('pais'\)\.addEventListener[^\n]*\n/, '').replace(
      /document\.querySelectorAll\('\.chip'\)[^\n]*\n/,
      ''
    );
    const v = await judgeRender(html, DATA);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toMatch(/no cambian nada/);
  }, 40_000);

  it('detecta que no hay controles de filtro', async () => {
    const html = `<html><body><p>${'texto '.repeat(60)}</p><svg><rect/><rect/><rect/></svg><svg><circle/><circle/><circle/></svg></body></html>`;
    const v = await judgeRender(html, DATA);
    expect(v.problems.join(' ')).toMatch(/No hay controles de filtro/);
  }, 40_000);

  it('bloquea la red: fetch lanza error en el juez igual que en el sandbox', async () => {
    const html = GOOD.replace('render();\n</script>', "fetch('https://evil.example'); render();\n</script>");
    const v = await judgeRender(html, DATA);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toMatch(/bloqueado/);
  }, 40_000);

  it('el proceso hijo no recibe variables de entorno del servidor', async () => {
    process.env.SECRETO_DE_PRUEBA = 'no-debe-verse';
    const html = `<html><body><h1 id="h"></h1><script>
      var leaked = ''; try { leaked = this.constructor.constructor('return process.env.SECRETO_DE_PRUEBA')() || ''; } catch (e) {}
      document.getElementById('h').textContent = 'LEAK:' + leaked;</script></body></html>`;
    const { measureRender } = await import('./render-judge.js');
    const report = await measureRender(html, DATA);
    expect(report.textSample).not.toContain('no-debe-verse');
    delete process.env.SECRETO_DE_PRUEBA;
  }, 40_000);
});

describe('evaluateReport', () => {
  const base: RenderReport = {
    errors: [],
    consoleErrors: [],
    textLength: 500,
    textSample: '',
    charts: [
      { shapes: 10, labels: 3 },
      { shapes: 8, labels: 0 },
    ],
    canvases: 0,
    canvasOps: 0,
    loading: [],
    bad: [],
    controlsFound: 4,
    tested: [{ kind: 'select', label: 'Pais', changed: true }],
    stable: true,
  };

  it('aprueba un reporte sano', () => {
    expect(evaluateReport(base, DATA).ok).toBe(true);
  });

  it('reporta consultas que fallan con datos reales y no exige graficos en ese caso', () => {
    const v = evaluateReport({ ...base, charts: [] }, { ...DATA, errors: { ventas: 'DIVIDE_BY_ZERO' }, data: {} });
    expect(v.ok).toBe(false);
    expect(v.problems).toHaveLength(1);
    expect(v.problems[0]).toMatch(/DIVIDE_BY_ZERO/);
  });

  it('reporta resultados cortados por el limite de filas', () => {
    const v = evaluateReport(base, { ...DATA, truncated: ['ventas'] });
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toMatch(/se corto/);
  });

  it('detecta el aviso de resultado cortado cuando nada se corto (lista vacia tomada como verdadera)', () => {
    const v = evaluateReport({ ...base, truncNotices: ['El resultado se cortó por el límite de filas.'] }, DATA);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).toMatch(/truncated\.length/);
    const real = evaluateReport({ ...base, truncNotices: ['El resultado se cortó por el límite de filas.'] }, { ...DATA, truncated: ['ventas'] });
    expect(real.problems.join(' ')).not.toMatch(/truncated\.length/);
  });

  it('reporta consultas sin filas', () => {
    const v = evaluateReport(base, { ...DATA, data: { ventas: [] } });
    expect(v.problems.join(' ')).toMatch(/0 filas/);
  });

  it('no culpa a los controles si la pagina cambia sola (inestable)', () => {
    const v = evaluateReport({ ...base, stable: false, tested: [{ kind: 'button', label: 'x', changed: false }] }, DATA);
    expect(v.ok).toBe(true);
  });

  it('cuenta canvas solo si se dibujo algo', () => {
    const noOps = evaluateReport({ ...base, charts: [], canvases: 3, canvasOps: 0 }, DATA);
    expect(noOps.problems.join(' ')).toMatch(/graficos con contenido/);
    const withOps = evaluateReport({ ...base, charts: [], canvases: 3, canvasOps: 50 }, DATA);
    expect(withOps.ok).toBe(true);
  });
});
