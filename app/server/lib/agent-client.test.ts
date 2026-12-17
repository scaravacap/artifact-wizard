import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { invokeAgent } from './agent-client.js';

const client = {
  config: { host: 'https://workspace.example', authenticate: vi.fn() },
};
const app = (compute: string, state = 'UNAVAILABLE') =>
  Response.json({ url: 'https://agent.example', compute_status: { state: compute }, app_status: { state } });
const active = () => app('ACTIVE', 'RUNNING');
const fetchMock = vi.fn<typeof fetch>();
const progress = vi.fn();
const invoke = () => invokeAgent(client, [], 'sid', 90000, progress, 'Revisando tu solicitud');
const success = () =>
  fetchMock
    .mockResolvedValueOnce(Response.json({ id: 'abc' }))
    .mockResolvedValueOnce(
      Response.json({ status: 'completed', output: { output: [{ type: 'ai', content: 'listo' }] } })
    );
const starts = () => fetchMock.mock.calls.filter(([url]) => url instanceof URL && url.pathname.endsWith('/jobs/run-now'));
const posts = () => fetchMock.mock.calls.filter(([url]) => typeof url === 'string' && url.endsWith('/api/invocations'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('ARTIFACT_START_JOB_ID', '123');
  vi.stubEnv('ARTIFACT_AGENT_URL', '');
  vi.stubGlobal('fetch', fetchMock.mockReset());
  progress.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test('arranca una vez, espera al servidor y continúa con la misma solicitud', async () => {
  fetchMock
    .mockResolvedValueOnce(app('STOPPED'))
    .mockResolvedValueOnce(Response.json({ run_id: 42 }))
    .mockResolvedValueOnce(app('STARTING'))
    .mockResolvedValueOnce(app('ACTIVE', 'DEPLOYING'))
    .mockResolvedValueOnce(active());
  success();
  const result = invoke();
  await vi.advanceTimersByTimeAsync(11000);
  expect(starts()).toHaveLength(1);
  expect(starts()[0][1]?.body).toBe('{"job_id":123}');
  expect(posts()).toHaveLength(0);
  expect(progress).toHaveBeenCalledWith(expect.stringContaining('encendiendo'));
  await vi.advanceTimersByTimeAsync(6000);
  expect(await result).toBe('listo');
  expect(posts()).toHaveLength(1);
  expect(progress).toHaveBeenLastCalledWith('Revisando tu solicitud');
});

test('no repite un encendido ya en curso', async () => {
  fetchMock.mockResolvedValueOnce(app('STARTING')).mockResolvedValueOnce(active());
  success();
  const result = invoke();
  await vi.advanceTimersByTimeAsync(7000);
  expect(await result).toBe('listo');
  expect(starts()).toHaveLength(0);
});

test('un 503 con el agente activo no provoca arranque ni duplica el envío', async () => {
  fetchMock
    .mockResolvedValueOnce(active())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(active());
  await expect(invoke()).rejects.toThrow('no está disponible');
  expect(starts()).toHaveLength(0);
  expect(posts()).toHaveLength(1);
  expect(progress).not.toHaveBeenCalledWith(expect.stringContaining('encendiendo'));
});

test('si se apagó entre la comprobación y el POST, reutiliza el ID después del arranque', async () => {
  fetchMock
    .mockResolvedValueOnce(active())
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(app('STOPPED'))
    .mockResolvedValueOnce(Response.json({ run_id: 42 }))
    .mockResolvedValueOnce(active());
  success();
  const result = invoke();
  await vi.advanceTimersByTimeAsync(7000);
  expect(await result).toBe('listo');
  expect(posts()).toHaveLength(2);
  expect(posts()[1][1]?.body).toBe(posts()[0][1]?.body);
});

test('un permiso denegado al iniciar no envía datos al agente', async () => {
  fetchMock.mockResolvedValueOnce(app('STOPPED')).mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(invoke()).rejects.toThrow('no tiene permiso');
  expect(posts()).toHaveLength(0);
});

test('si el arranque se prolonga, acaba con un aviso y no envía la solicitud', async () => {
  fetchMock.mockImplementation(() => Promise.resolve(app('STARTING')));
  const check = expect(invoke()).rejects.toThrow('en unos minutos');
  await vi.advanceTimersByTimeAsync(300000);
  await check;
  expect(posts()).toHaveLength(0);
});
