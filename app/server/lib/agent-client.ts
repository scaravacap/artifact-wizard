/**
 * Cliente del agente desplegado con Agent Bricks (un Databricks App con /api/invocations).
 *
 * El proxy de Apps corta las peticiones a los 120 s y una generacion larga puede acercarse,
 * por eso se invoca en modo background y se consulta el estado hasta que termine.
 */

import { randomUUID } from 'node:crypto';
import type { WorkspaceClient as AppClient } from '@databricks/appkit';

type WorkspaceClient = { config: Pick<AppClient['config'], 'host' | 'authenticate'> };

export type ContentBlock = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface AgentMessage {
  role: 'user' | 'assistant';
  /** Texto, o bloques de texto e imagen (data URL) para modelos con vision. */
  content: string | ContentBlock[];
}

export function agentAppName(): string {
  return process.env.ARTIFACT_AGENT_APP ?? 'agent-bricks-artifact-agent';
}

interface AgentApp {
  url?: string;
  compute_status?: { state?: string };
  app_status?: { state?: string };
}

type Progress = (step: string) => void;
const unavailable = 'El agente no está disponible. Vuelve a intentarlo en unos minutos.';

async function workspace<T>(client: WorkspaceClient, path: string, body?: object): Promise<T> {
  const res = await fetch(new URL(path, client.config.host), {
    method: body ? 'POST' : 'GET',
    headers: await authHeaders(client),
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403)
      throw new Error(
        'Artifact Wizard no tiene permiso para consultar o iniciar el agente. Contacta al administrador.'
      );
    throw new Error(unavailable);
  }
  return (await res.json()) as T;
}

const readAgent = (client: WorkspaceClient) =>
  workspace<AgentApp>(client, `/api/2.0/apps/${encodeURIComponent(agentAppName())}`);

function ready(app: AgentApp) {
  return app.compute_status?.state === 'ACTIVE' && app.app_status?.state === 'RUNNING';
}

// Un solo arranque compartido entre generaciones concurrentes, sin compartir mensajes ni sesiones.
let starting: Promise<void> | undefined;

async function waitUntilReady(client: WorkspaceClient, app: AgentApp) {
  const deadline = Date.now() + 5 * 60_000;
  let runId: number | undefined;
  while (Date.now() < deadline) {
    if (ready(app)) return;
    const compute = app.compute_status?.state;
    if (compute === 'STOPPED') {
      if (!runId) {
        const jobId = Number(process.env.ARTIFACT_START_JOB_ID);
        if (!Number.isSafeInteger(jobId) || jobId <= 0)
          throw new Error('El agente está apagado y falta configurar su arranque. Contacta al administrador.');
        const run = await workspace<{ run_id: number }>(client, '/api/2.1/jobs/run-now', { job_id: jobId });
        if (!run.run_id) throw new Error(unavailable);
        runId = run.run_id;
      } else {
        const run = await workspace<{ state?: { result_state?: string } }>(
          client,
          `/api/2.1/jobs/runs/get?run_id=${runId}`
        );
        if (['FAILED', 'CANCELED', 'TIMEDOUT'].includes(run.state?.result_state ?? ''))
          throw new Error('No pude encender el agente. Pide al administrador que revise la tarea de arranque.');
      }
    } else if (
      !['STARTING', 'STOPPING', 'UPDATING', 'ACTIVE'].includes(compute ?? '') ||
      app.app_status?.state === 'CRASHED'
    ) {
      throw new Error(unavailable);
    }
    await new Promise((r) => setTimeout(r, 5000));
    app = await readAgent(client);
  }
  throw new Error('El agente aún no está listo. Vuelve a enviar tu solicitud en unos minutos.');
}

async function ensureReady(client: WorkspaceClient, app: AgentApp, progress?: Progress) {
  if (ready(app)) return;
  if (app.compute_status?.state === 'STOPPED' || app.compute_status?.state === 'STARTING') {
    progress?.('El agente se está encendiendo. Puede tardar unos minutos. Continuaré automáticamente.');
  } else {
    progress?.('Esperando a que el agente esté disponible');
  }
  starting ??= waitUntilReady(client, app).finally(() => {
    starting = undefined;
  });
  await starting;
}

async function authHeaders(client: WorkspaceClient): Promise<Headers> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  await client.config.authenticate(headers);
  return headers;
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return (content as unknown[])
      .map((b) => {
        if (typeof b === 'string') return b;
        const text = (b as { text?: unknown } | null)?.text;
        return typeof text === 'string' ? text : '';
      })
      .join('');
  }
  return '';
}

interface InvocationState {
  status?: string;
  error?: unknown;
  output?: { output?: Array<{ type?: string; role?: string; content?: unknown }>; status?: string };
}

export function lastAssistantText(state: InvocationState): string {
  const msgs = state.output?.output ?? [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.type === 'ai' || m.role === 'assistant') {
      const t = contentToText(m.content).trim();
      if (t) return t;
    }
  }
  return '';
}

/**
 * @param client  Cliente del service principal de la app (tiene CAN_USE sobre el agente).
 * @param sessionId  Identificador estable de la conversacion.
 */
export async function invokeAgent(
  client: WorkspaceClient,
  messages: AgentMessage[],
  sessionId: string,
  timeoutMs = 6 * 60_000,
  progress?: Progress,
  step = 'Consultando al agente'
): Promise<string> {
  const override = process.env.ARTIFACT_AGENT_URL;
  const app = override ? undefined : await readAgent(client);
  const base = (override || app?.url)?.replace(/\/$/, '');
  if (!base) throw new Error(unavailable);
  if (app) await ensureReady(client, app, progress);
  const id = randomUUID();

  const submit = async () => {
    progress?.(step);
    return fetch(`${base}/api/invocations`, {
      method: 'POST',
      headers: await authHeaders(client),
      body: JSON.stringify({ id, session_id: sessionId, background: true, input: messages }),
      signal: AbortSignal.timeout(60_000),
    });
  };
  let start = await submit();
  // Si se apagó entre la lectura y el POST, reintentar una sola vez con el mismo id.
  if (start.status === 503 && app) {
    const current = await readAgent(client);
    if (!ready(current)) {
      await ensureReady(client, current, progress);
      start = await submit();
    }
  }
  if (start.status === 503) throw new Error(unavailable);
  if (!start.ok) throw new Error(`El agente respondio ${start.status} al iniciar la generacion.`);
  const started = (await start.json()) as { id?: string; status_url?: string };
  const statusUrl = started.status_url ?? `/api/invocations/${started.id ?? id}`;

  const deadline = Date.now() + timeoutMs;
  let delay = 1500;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay + 500, 4000);
    const res = await fetch(`${base}${statusUrl}`, {
      headers: await authHeaders(client),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status === 503)
      throw new Error('Perdí la conexión con el agente. Revisa la conversación antes de volver a intentarlo.');
    if (!res.ok) throw new Error(`El agente respondio ${res.status} al consultar el estado.`);
    const state = (await res.json()) as InvocationState;
    const status = state.status ?? state.output?.status;
    if (status === 'completed') {
      const text = lastAssistantText(state);
      if (!text) throw new Error('El agente termino sin texto.');
      return text;
    }
    if (status === 'failed' || status === 'cancelled' || status === 'incomplete') {
      throw new Error(`El agente termino con estado ${status}.`);
    }
  }
  throw new Error('El agente tardo mas de lo previsto.');
}
