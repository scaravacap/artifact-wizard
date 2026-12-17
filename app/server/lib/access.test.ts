import { once } from 'node:events';
import express from 'express';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { registerWizard } from '../wizard.js';
import { templateIssue } from './artifact.js';
import { buildTableContext } from './context.js';
import { discoveryPlan } from './genie.js';
import { runStatement } from './warehouse.js';

const { user, service, context } = vi.hoisted(() => {
  const user = { currentUser: { me: vi.fn() } };
  const service = { name: 'app' };
  return { user, service, context: vi.fn() };
});
vi.mock('@databricks/appkit', () => ({ getExecutionContext: context }));
vi.mock('./warehouse.js', async (original) => ({
  ...(await original<typeof import('./warehouse.js')>()),
  runStatement: vi.fn(),
}));

const sql = vi.mocked(runStatement);
const app = express();
const server = app.listen(0, '127.0.0.1');
let url: string;
const headers = { 'x-forwarded-access-token': 'test-only', 'Content-Type': 'application/json' };
const query = [{ name: 'ventas', sql: 'SELECT cliente_email FROM catalogo.demo.ventas' }];
const html = '<script>const rows = window.ARTIFACT_DATA.ventas;</script>';
const entry = { artifact_id: 'demo', current_version: 1, title: 'Ventas', allowed_groups: ['finanzas'] };
const version = { version: 1, html, queries_json: JSON.stringify(query) };
const rows = (...values: Record<string, unknown>[]) => ({ rows: values, truncated: false });

beforeAll(async () => {
  registerWizard(
    app,
    {
      asUser: () => ({
        run: async (fn) => {
          context.mockReturnValueOnce({ client: user });
          return await fn();
        },
      }),
    },
    { query: vi.fn() }
  );
  if (!server.listening) await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Missing local address');
  url = `http://127.0.0.1:${addr.port}`;
});
afterAll(() => {
  server.close();
});
beforeEach(() => {
  context.mockReset().mockReturnValue({ client: service });
  sql.mockReset().mockResolvedValue(rows());
  user.currentUser.me.mockResolvedValue({ userName: 'viewer', groups: [{ display: 'artifact-wizard-consumers' }] });
});

test('una sesión sin identidad no consulta el warehouse', async () => {
  expect((await fetch(`${url}/api/wizard/access`)).status).toBe(401);
  expect(sql).not.toHaveBeenCalled();
});

test('el consumidor ve solo el registro filtrado y la muestra de DBSQL, no la audiencia', async () => {
  const demo = { principal: 'viewer', employees: 1200, visible: 0, employee: 'RH-0001', salary: null };
  sql.mockResolvedValueOnce(rows(entry)).mockResolvedValueOnce(rows(demo));
  const res = await fetch(`${url}/api/wizard/access`, { headers });
  expect(await res.json()).toEqual({
    email: 'viewer',
    role: 'consumer',
    demo,
    artifacts: [{ artifactId: 'demo', title: 'Ventas', allowedGroups: [] }],
  });
  expect(sql.mock.calls.every(([client]) => Object.is(client, user))).toBe(true);
});

test('una fila oculta tampoco permite cargar el HTML con un enlace directo', async () => {
  const res = await fetch(`${url}/frame/artifact/demo`, { headers });
  expect(res.status).toBe(404);
  expect(sql).toHaveBeenCalledTimes(1);
  expect(sql.mock.calls[0][0]).toBe(user);
});

test('la misma plantilla recibe valores distintos en cada apertura y no se guarda en caché', async () => {
  for (const sample of ['cliente@ejemplo.com', '***@***']) {
    sql
      .mockResolvedValueOnce(rows(entry))
      .mockResolvedValueOnce(rows(version))
      .mockResolvedValueOnce(rows())
      .mockResolvedValueOnce(rows({ cliente_email: sample }));
    const res = await fetch(`${url}/frame/artifact/demo`, { headers });
    const body = await res.text();
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(body).toContain(sample);
    if (sample === '***@***') expect(body).not.toContain('cliente@ejemplo.com');
    const [client, statement] = sql.mock.calls[sql.mock.calls.length - 1];
    expect(client).toBe(user);
    expect(statement).toBe(query[0].sql);
  }
});

test('una denegación de SELECT no entrega ni la plantilla ni el error de la tabla', async () => {
  sql
    .mockResolvedValueOnce(rows(entry))
    .mockResolvedValueOnce(rows(version))
    .mockResolvedValueOnce(rows())
    .mockRejectedValueOnce(new Error('PERMISSION_DENIED tabla_privada'));
  const res = await fetch(`${url}/frame/artifact/demo`, { headers });
  expect(res.status).toBe(403);
  expect(await res.text()).not.toMatch(/ARTIFACT_DATA|tabla_privada/);
});

test('el consumidor no puede cambiar permisos; un desarrollador puede retirar todos los grupos', async () => {
  const share = () =>
    fetch(`${url}/api/wizard/artifacts/demo/share`, { method: 'POST', headers, body: '{"groups":[]}' });
  expect((await share()).status).toBe(403);
  user.currentUser.me.mockResolvedValue({ userName: 'author', groups: [{ display: 'artifact-wizard-developers' }] });
  sql.mockResolvedValueOnce(rows({ principal: 'author', role: 'developer' })).mockResolvedValueOnce(rows(entry));
  expect((await share()).status).toBe(200);
  expect(sql.mock.calls.find(([, text]) => text.includes('UPDATE'))?.[2]?.params?.groups.value).toBe('[]');
});

const profile = (role: string) =>
  fetch(`${url}/api/wizard/profile`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ role, email: 'someone-else' }),
  });

test('el consumidor no puede ascender ni escribir preferencias', async () => {
  expect((await profile('developer')).status).toBe(403);
  expect(sql).not.toHaveBeenCalled();
});

test('solo se cambia el perfil propio, con confirmación del warehouse y sin privilegios de edición al restringirse', async () => {
  user.currentUser.me.mockResolvedValue({ userName: 'author', groups: [{ display: 'artifact-wizard-developers' }] });
  const dev = rows({ principal: 'author', role: 'developer' });
  const limited = rows({ principal: 'author', role: 'consumer' });
  sql.mockResolvedValueOnce(dev);
  expect((await profile('admin')).status).toBe(400);
  sql.mockResolvedValueOnce(dev).mockResolvedValueOnce(rows()).mockResolvedValueOnce(limited);
  expect((await profile('consumer')).status).toBe(200);
  sql.mockResolvedValueOnce(limited);
  expect((await fetch(`${url}/api/wizard/conversations`, { headers })).status).toBe(403);
  sql.mockResolvedValueOnce(limited).mockResolvedValueOnce(rows()).mockResolvedValueOnce(dev);
  expect((await profile('developer')).status).toBe(200);
  const writes = sql.mock.calls.filter(([, text]) => text.includes('consumer_mode'));
  expect(writes).toHaveLength(2);
  for (const [client, , options] of writes) {
    expect(client).toBe(service);
    expect(options?.params).toEqual({ email: { value: 'author' } });
  }
});

test('una identidad SQL distinta bloquea la escritura', async () => {
  user.currentUser.me.mockResolvedValue({ userName: 'author', groups: [{ display: 'artifact-wizard-developers' }] });
  sql.mockResolvedValueOnce(rows({ principal: 'other', role: 'developer' }));
  expect((await profile('consumer')).status).toBe(401);
  expect(sql).toHaveBeenCalledTimes(1);
});

test('ver metadatos sin SELECT no basta para enviar el esquema al diseñador', async () => {
  sql
    .mockResolvedValueOnce(rows({ column_name: 'dato' }))
    .mockResolvedValueOnce(rows())
    .mockRejectedValueOnce(new Error('PERMISSION_DENIED'));
  const client = {} as Parameters<typeof buildTableContext>[0];
  const result = await buildTableContext(client, ['catalogo.demo.ventas']);
  expect(result.resolved).toEqual([]);
  expect(result.text).toBe('');
  expect(sql.mock.calls[2][1]).toBe('SELECT 1 FROM catalogo.demo.ventas LIMIT 1');
});

test('el plan acepta solo búsqueda acotada o reutilización', () => {
  expect(discoveryPlan('{"tool":"genie_ask","topic":"ventas"}')?.tool).toBe('genie_ask');
  expect(discoveryPlan('{"tool":"reuse"}')?.tool).toBe('reuse');
  expect(discoveryPlan('No puedo atender la petición')).toBeUndefined();
  expect(discoveryPlan('{"tool":"other"}')).toBeUndefined();
});

test('exige consultas y rechaza plantillas precargadas o con correos fijos', () => {
  expect(templateIssue(html, query)).toBeUndefined();
  expect(templateIssue(html, [])).toBeTruthy();
  expect(templateIssue('<script>window.ARTIFACT_DATA = {}</script>', query)).toBeTruthy();
  expect(templateIssue(html + 'cliente@ejemplo.com', query)).toBeTruthy();
});
