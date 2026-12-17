'use strict';
/**
 * Mide como se renderiza un artefacto: lo ejecuta en jsdom, con los datos ya inyectados, y reporta
 * errores de script, graficos dibujados, texto pendiente y si los controles cambian algo.
 *
 * Corre en un proceso hijo sin variables de entorno (ver render-judge.ts). Lee JSON por stdin
 * ({ html, jsdomPath }) y escribe un JSON por stdout. Aqui solo se MIDE; las conclusiones las saca
 * render-judge.ts, que es testeable sin jsdom.
 */

const fs = require('node:fs');

const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const { JSDOM, VirtualConsole } = require(input.jsdomPath);

const SETTLE_MS = 1800;
const ACTION_MS = 350;
const MAX_CONTROLS = 12;
const SHAPES = 'path,rect,circle,line,polyline,polygon,ellipse';

const errors = [];
const consoleErrors = [];

function note(list, text) {
  const line = String(text).split('\n')[0].slice(0, 300);
  if (line && !list.includes(line) && list.length < 10) list.push(line);
}

const vc = new VirtualConsole();
vc.on('jsdomError', (e) => {
  const msg = (e && (e.detail && e.detail.message ? e.detail.message : e.message)) || String(e);
  // jsdom avisa de APIs que no implementa (canvas, scrollTo, ...); no son fallos del artefacto.
  if (/^Not implemented/i.test(msg)) return;
  note(errors, msg);
});
vc.on('error', (...a) => note(consoleErrors, a.map(String).join(' ')));

function prepare(window) {
  // Sin red: igual que el sandbox real. Un intento de red se reporta como error de script.
  const blocked = (name) =>
    function () {
      throw new Error(name + ' esta bloqueado en el sandbox del artefacto');
    };
  window.XMLHttpRequest = blocked('XMLHttpRequest');
  window.WebSocket = blocked('WebSocket');
  window.EventSource = blocked('EventSource');
  window.fetch = blocked('fetch');
  try {
    window.navigator.sendBeacon = blocked('sendBeacon');
  } catch {
    /* solo lectura */
  }

  // Lo que un navegador real tiene y jsdom no: se aproxima para no acusar al artefacto de un hueco de jsdom.
  window.matchMedia =
    window.matchMedia ||
    ((q) => ({
      matches: false,
      media: q,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    }));
  window.IntersectionObserver = class {
    constructor(cb) {
      this.cb = cb;
    }
    observe(el) {
      try {
        this.cb([{ isIntersecting: true, intersectionRatio: 1, target: el }], this);
      } catch (e) {
        note(errors, e && e.message);
      }
    }
    unobserve() {}
    disconnect() {}
  };
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.scrollTo = () => {};
  window.structuredClone = typeof structuredClone === 'function' ? structuredClone : (v) => JSON.parse(JSON.stringify(v));
  window.CSS = window.CSS || { supports: () => true, escape: (s) => String(s) };

  const proto = window.Element.prototype;
  proto.scrollIntoView = function () {};
  proto.animate = function () {
    return { finished: Promise.resolve(), cancel() {}, finish() {}, play() {}, pause() {}, onfinish: null };
  };
  proto.getBoundingClientRect = function () {
    return { x: 0, y: 0, left: 0, top: 0, width: 800, height: 400, right: 800, bottom: 400 };
  };
  for (const [prop, value] of [
    ['clientWidth', 800],
    ['offsetWidth', 800],
    ['clientHeight', 400],
    ['offsetHeight', 400],
  ]) {
    Object.defineProperty(window.HTMLElement.prototype, prop, { configurable: true, get: () => value });
  }
  const svgProto = window.SVGElement && window.SVGElement.prototype;
  if (svgProto) {
    svgProto.getBBox = () => ({ x: 0, y: 0, width: 100, height: 20 });
    svgProto.getTotalLength = () => 100;
    svgProto.getComputedTextLength = () => 40;
    svgProto.getPointAtLength = () => ({ x: 0, y: 0 });
  }

  // Canvas: jsdom no lo dibuja. Un contexto que cuenta las operaciones permite saber si se pinto algo.
  window.__canvasOps = 0;
  const ctx = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === 'measureText') return () => ({ width: 40 });
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => ({ addColorStop() {} });
        if (prop === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        if (prop === 'canvas') return undefined;
        return (...args) => {
          if (/^(fill|stroke|arc|lineTo|fillRect|strokeRect|fillText|strokeText|drawImage|rect|ellipse|bezierCurveTo|quadraticCurveTo)/.test(String(prop)))
            window.__canvasOps += 1;
          return args[0];
        };
      },
      set() {
        return true;
      },
    }
  );
  window.HTMLCanvasElement.prototype.getContext = function () {
    return ctx;
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function visibleText(document) {
  const clone = document.body.cloneNode(true);
  clone.querySelectorAll('script,style,noscript,template').forEach((n) => n.remove());
  return (clone.textContent || '').replace(/\s+/g, ' ').trim();
}

/** Firma barata del estado visible: texto mas la forma de los graficos. */
function signature(document) {
  const parts = [visibleText(document)];
  document.querySelectorAll('svg *').forEach((el) => {
    for (const a of ['d', 'width', 'height', 'x', 'y', 'cx', 'cy', 'r', 'points', 'fill', 'opacity', 'transform']) {
      const v = el.getAttribute(a);
      if (v) parts.push(v);
    }
  });
  document.querySelectorAll('[class],[style],[aria-pressed],[aria-selected],[hidden]').forEach((el) => {
    parts.push(el.getAttribute('class') || '', el.getAttribute('style') || '', el.getAttribute('aria-pressed') || '', el.hasAttribute('hidden') ? 'h' : '');
  });
  return parts.join('|');
}

function collectControls(document) {
  const out = [];
  const seen = new Set();
  const add = (el, kind) => {
    if (seen.has(el) || out.length >= 60) return;
    if (el.closest('svg') && kind !== 'svg') return;
    seen.add(el);
    out.push({ el, kind });
  };
  document.querySelectorAll('select').forEach((el) => {
    if (el.options && el.options.length >= 2 && !el.disabled) add(el, 'select');
  });
  document
    .querySelectorAll('input[type=range],input[type=checkbox],input[type=radio]')
    .forEach((el) => !el.disabled && add(el, 'input'));
  document
    .querySelectorAll('button,[role=button],[role=tab],[role=radio],[role=switch],[data-filter],[data-value],[data-key]')
    .forEach((el) => {
      if (el.disabled) return;
      if (el.tagName === 'BUTTON' && el.type === 'submit') return;
      add(el, 'button');
    });
  document
    .querySelectorAll('[class*=chip],[class*=pill],[class*=filter],[class*=toggle],[class*=segment]')
    .forEach((el) => {
      if (el.children.length > 3) return; // contenedores de chips, no el chip
      add(el, 'button');
    });
  // Selectores primero, luego chips y botones; asi se prueba la variedad antes de agotar el cupo.
  const rank = { select: 0, input: 1, button: 2, svg: 3 };
  out.sort((a, b) => rank[a.kind] - rank[b.kind]);
  return out;
}

function label(el) {
  const txt = (el.textContent || el.getAttribute('aria-label') || el.id || el.className || el.tagName).toString();
  return txt.replace(/\s+/g, ' ').trim().slice(0, 40);
}

function act(window, c) {
  const { el, kind } = c;
  const ev = (name) => el.dispatchEvent(new window.Event(name, { bubbles: true }));
  if (kind === 'select') {
    const next = el.selectedIndex === 0 ? 1 : 0;
    el.selectedIndex = next;
    ev('input');
    ev('change');
  } else if (el.tagName === 'INPUT' && el.type === 'range') {
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    el.value = String(el.value === String(min) ? max : min);
    ev('input');
    ev('change');
  } else {
    el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  }
}

async function main() {
  const dom = new JSDOM(input.html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    url: 'https://artifact.invalid/',
    beforeParse: prepare,
  });
  const { window } = dom;
  const { document } = window;

  await new Promise((resolve) => {
    if (document.readyState === 'complete') return resolve();
    window.addEventListener('load', () => resolve());
    setTimeout(resolve, 4000);
  });
  await sleep(SETTLE_MS);

  const text = visibleText(document);
  const charts = [];
  document.querySelectorAll('svg').forEach((svg) => {
    const shapes = svg.querySelectorAll(SHAPES).length;
    const labels = svg.querySelectorAll('text').length;
    charts.push({ shapes, labels });
  });
  const canvases = document.querySelectorAll('canvas').length;

  const loading = [];
  const bad = [];
  const truncNotices = [];
  const walker = document.createTreeWalker(document.body, window.NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement;
    if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) continue;
    const t = (n.nodeValue || '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (/\b(cargando|loading)\b/i.test(t)) note(loading, t);
    if (/\b(NaN|undefined|Infinity|null)\b|\[object Object\]/.test(t)) note(bad, t);
    if (/(se cort[oó]|se cortaron|l[ií]mite de filas)/i.test(t)) note(truncNotices, t);
  }

  // Sonda de interactividad.
  const controls = collectControls(document);
  const before = signature(document);
  await sleep(150);
  const stable = before === signature(document);
  const tested = [];
  for (const c of controls.slice(0, MAX_CONTROLS)) {
    const sig = signature(document);
    try {
      act(window, c);
    } catch (e) {
      note(errors, 'Al usar el control "' + label(c.el) + '": ' + (e && e.message));
    }
    await sleep(ACTION_MS);
    tested.push({ kind: c.kind, label: label(c.el), changed: signature(document) !== sig });
  }

  process.stdout.write(
    JSON.stringify({
      errors,
      consoleErrors,
      textLength: text.length,
      textSample: text.slice(0, 400),
      charts,
      canvases,
      canvasOps: window.__canvasOps || 0,
      loading,
      bad,
      truncNotices,
      controlsFound: controls.length,
      tested,
      stable,
    })
  );
  window.close();
}

main().then(
  () => process.exit(0),
  (e) => {
    process.stdout.write(JSON.stringify({ fatal: String((e && e.stack) || e) }));
    process.exit(0);
  }
);
