export type Role = 'developer' | 'consumer' | 'none';

export function groupList(text: string) {
  return [
    ...new Set(
      text
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean)
    ),
  ];
}

export interface Me {
  email: string;
  role: Role;
  canSwitch: boolean;
  developerGroup: string;
  consumerGroup: string;
}

export interface RegistryEntry {
  artifactId: string;
  title: string;
  description: string;
  currentVersion: number;
  allowedGroups: string[];
  createdBy: string;
  updatedBy: string;
  updatedAt: string;
}

export interface VersionSummary {
  version: number;
  createdBy: string;
  createdAt: string;
  changeNote: string;
  prompt: string;
  contentSha256: string;
}

export interface AccessReport {
  email: string;
  role: Role;
  demo: { principal: string; employee: string; salary: number | null; employees: number; visible: number } | null;
  artifacts: Pick<RegistryEntry, 'artifactId' | 'title' | 'allowedGroups'>[];
}

export interface RenderSummary {
  ok: boolean;
  problems: string[];
  skipped?: string;
  stats: { charts: number; controls: number; controlsThatChange: number; rows: number };
}

export interface GenerationResult {
  message: string;
  steps?: string[];
  draftId?: string;
  title?: string;
  description?: string;
  queries?: Array<{ name: string; sql: string }>;
  warnings: string[];
  problems: string[];
  queryChecks: Array<{ name: string; ok: boolean; error?: string }>;
  unresolvedTables: Array<{ name: string; reason: string }>;
  tablesUsed: string[];
  discovery?: 'genie' | 'reuse' | 'catalog';
  repaired: boolean;
  render?: RenderSummary;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface StoredMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  result?: GenerationResult;
  attachments: Array<{ id: string; name: string; mime: string }>;
  createdAt: string;
}

export interface DraftSummary {
  draftId: string;
  title: string;
  description: string;
  queries: Array<{ name: string; sql: string }>;
  warnings: string[];
  base?: { artifactId: string; version: number };
  render?: RenderSummary;
}

export interface ImageUpload {
  name: string;
  mime: string;
  /** Base64 sin el prefijo data:. */
  data: string;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) throw new ApiError(data.error ?? `Error ${res.status}`, res.status);
  return data;
}

export const api = {
  me: () => call<Me>('GET', '/api/wizard/me'),
  profile: (role: 'consumer' | 'developer') => call<{ role: Role }>('POST', '/api/wizard/profile', { role }),
  access: () => call<AccessReport>('GET', '/api/wizard/access'),
  list: () => call<{ artifacts: RegistryEntry[] }>('GET', '/api/wizard/artifacts'),
  get: (id: string) =>
    call<{ entry: RegistryEntry; versions?: VersionSummary[] }>(
      'GET',
      `/api/wizard/artifacts/${encodeURIComponent(id)}`
    ),
  conversations: () => call<{ conversations: ConversationSummary[] }>('GET', '/api/wizard/conversations'),
  conversation: (id: string) =>
    call<{
      conversation: { id: string; title: string };
      messages: StoredMessage[];
      draft?: DraftSummary;
      pendingJobId?: string;
    }>('GET', `/api/wizard/conversations/${encodeURIComponent(id)}`),
  deleteConversation: (id: string) =>
    call<{ deleted: string }>('DELETE', `/api/wizard/conversations/${encodeURIComponent(id)}`),
  generate: (b: { prompt: string; conversationId?: string; images?: ImageUpload[] }) =>
    call<{ jobId: string; conversationId: string }>('POST', '/api/wizard/generate', b),
  job: (id: string) =>
    call<{
      status: 'running' | 'done' | 'error';
      steps: string[];
      result?: GenerationResult;
      error?: string;
      conversationId?: string;
    }>('GET', `/api/wizard/jobs/${id}`),
  edit: (id: string, version?: number) =>
    call<{ conversationId: string }>('POST', `/api/wizard/artifacts/${encodeURIComponent(id)}/edit`, { version }),
  publish: (b: { draftId: string; changeNote: string; allowedGroups?: string[]; title?: string }) =>
    call<{ artifactId: string; version: number }>('POST', '/api/wizard/publish', b),
  rollback: (id: string, version: number) =>
    call<{ currentVersion: number }>('POST', `/api/wizard/artifacts/${encodeURIComponent(id)}/rollback`, { version }),
  share: (id: string, groups: string[]) =>
    call<{ allowedGroups: string[] }>('POST', `/api/wizard/artifacts/${encodeURIComponent(id)}/share`, { groups }),
};

export const attachmentUrl = (id: string) => `/api/wizard/attachments/${encodeURIComponent(id)}`;

export const frameUrl = {
  artifact: (id: string, version?: number) =>
    `/frame/artifact/${encodeURIComponent(id)}${version ? `?v=${version}` : ''}`,
  draft: (id: string) => `/frame/draft/${encodeURIComponent(id)}`,
  download: (id: string, version?: number) =>
    `/api/wizard/artifacts/${encodeURIComponent(id)}/download${version ? `?v=${version}` : ''}`,
};
