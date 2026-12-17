/**
 * Memoria de conversaciones del Estudio en Lakebase (Postgres).
 *
 * Guarda conversaciones, mensajes, imagenes adjuntas y borradores, para que un refresco de la pagina
 * (o volver otro dia) retome donde se quedo la persona. Corre como el service principal de la app y
 * TODA consulta filtra por `owner` (el correo del desarrollador): nadie lee las conversaciones de otro.
 *
 * El esquema lo crea el service principal al arrancar (por eso tambien es su dueno).
 */

export interface Db {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export interface ChatImage {
  name: string;
  mime: string;
  bytes: Buffer;
}

export interface StoredMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  result?: unknown;
  attachments: Array<{ id: string; name: string; mime: string }>;
  createdAt: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface StoredDraft {
  id: string;
  conversationId: string;
  owner: string;
  title: string;
  description: string;
  queries: Array<{ name: string; sql: string }>;
  html: string;
  warnings: string[];
  prompt: string;
  base?: { artifactId: string; version: number };
  render?: unknown;
  createdAt: string;
}

export const SCHEMA = 'wizard';

const DDL = [
  `CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.conversations (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     owner text NOT NULL,
     title text NOT NULL,
     current_draft_id uuid,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS conversations_owner_updated ON ${SCHEMA}.conversations (owner, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.messages (
     id bigserial PRIMARY KEY,
     conversation_id uuid NOT NULL REFERENCES ${SCHEMA}.conversations(id) ON DELETE CASCADE,
     role text NOT NULL CHECK (role IN ('user','assistant')),
     text text NOT NULL,
     result jsonb,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS messages_conversation ON ${SCHEMA}.messages (conversation_id, id)`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.attachments (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     message_id bigint NOT NULL REFERENCES ${SCHEMA}.messages(id) ON DELETE CASCADE,
     owner text NOT NULL,
     name text NOT NULL,
     mime text NOT NULL,
     bytes bytea NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS attachments_message ON ${SCHEMA}.attachments (message_id)`,
  `CREATE TABLE IF NOT EXISTS ${SCHEMA}.drafts (
     id uuid PRIMARY KEY,
     conversation_id uuid NOT NULL REFERENCES ${SCHEMA}.conversations(id) ON DELETE CASCADE,
     owner text NOT NULL,
     title text NOT NULL,
     description text NOT NULL DEFAULT '',
     queries jsonb NOT NULL DEFAULT '[]',
     html text NOT NULL,
     warnings jsonb NOT NULL DEFAULT '[]',
     prompt text NOT NULL DEFAULT '',
     base jsonb,
     render jsonb,
     created_at timestamptz NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS drafts_conversation ON ${SCHEMA}.drafts (conversation_id, created_at DESC)`,
];

export async function initSchema(db: Db): Promise<void> {
  for (const stmt of DDL) await db.query(stmt);
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v as string | number));
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : str(v));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

export function titleFrom(prompt: string): string {
  const t = prompt.replace(/\s+/g, ' ').trim();
  return t.length > 70 ? `${t.slice(0, 67)}...` : t || 'Conversacion nueva';
}

export async function createConversation(db: Db, owner: string, title: string): Promise<string> {
  const r = await db.query(`INSERT INTO ${SCHEMA}.conversations (owner, title) VALUES ($1, $2) RETURNING id`, [
    owner,
    title,
  ]);
  return str(r.rows[0].id);
}

export async function listConversations(db: Db, owner: string, limit = 50): Promise<ConversationSummary[]> {
  const r = await db.query(
    `SELECT id, title, updated_at FROM ${SCHEMA}.conversations WHERE owner = $1 ORDER BY updated_at DESC LIMIT $2`,
    [owner, limit]
  );
  return r.rows.map((x) => ({ id: str(x.id), title: str(x.title), updatedAt: iso(x.updated_at) }));
}

export async function getConversation(
  db: Db,
  owner: string,
  id: string
): Promise<{ id: string; title: string; currentDraftId?: string } | undefined> {
  if (!isUuid(id)) return undefined;
  const r = await db.query(
    `SELECT id, title, current_draft_id FROM ${SCHEMA}.conversations WHERE id = $1 AND owner = $2`,
    [id, owner]
  );
  if (r.rows.length === 0) return undefined;
  const x = r.rows[0];
  return { id: str(x.id), title: str(x.title), currentDraftId: x.current_draft_id ? str(x.current_draft_id) : undefined };
}

export async function deleteConversation(db: Db, owner: string, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const r = await db.query(`DELETE FROM ${SCHEMA}.conversations WHERE id = $1 AND owner = $2 RETURNING id`, [id, owner]);
  return r.rows.length > 0;
}

export async function touch(db: Db, id: string): Promise<void> {
  await db.query(`UPDATE ${SCHEMA}.conversations SET updated_at = now() WHERE id = $1`, [id]);
}

export async function appendMessage(
  db: Db,
  owner: string,
  conversationId: string,
  m: { role: 'user' | 'assistant'; text: string; result?: unknown; images?: ChatImage[] }
): Promise<number> {
  const r = await db.query(
    `INSERT INTO ${SCHEMA}.messages (conversation_id, role, text, result) VALUES ($1, $2, $3, $4) RETURNING id`,
    [conversationId, m.role, m.text, m.result === undefined ? null : JSON.stringify(m.result)]
  );
  const id = Number(r.rows[0].id);
  for (const img of m.images ?? []) {
    await db.query(
      `INSERT INTO ${SCHEMA}.attachments (message_id, owner, name, mime, bytes) VALUES ($1, $2, $3, $4, $5)`,
      [id, owner, img.name, img.mime, img.bytes]
    );
  }
  await touch(db, conversationId);
  return id;
}

export async function listMessages(db: Db, conversationId: string): Promise<StoredMessage[]> {
  const msgs = await db.query(
    `SELECT id, role, text, result, created_at FROM ${SCHEMA}.messages WHERE conversation_id = $1 ORDER BY id`,
    [conversationId]
  );
  const atts = await db.query(
    `SELECT a.id, a.message_id, a.name, a.mime FROM ${SCHEMA}.attachments a
       JOIN ${SCHEMA}.messages m ON m.id = a.message_id WHERE m.conversation_id = $1 ORDER BY a.created_at`,
    [conversationId]
  );
  const byMessage = new Map<number, StoredMessage['attachments']>();
  for (const a of atts.rows) {
    const k = Number(a.message_id);
    const list = byMessage.get(k) ?? [];
    list.push({ id: str(a.id), name: str(a.name), mime: str(a.mime) });
    byMessage.set(k, list);
  }
  return msgs.rows.map((x) => ({
    id: Number(x.id),
    role: x.role === 'assistant' ? 'assistant' : 'user',
    text: str(x.text),
    result: x.result ?? undefined,
    attachments: byMessage.get(Number(x.id)) ?? [],
    createdAt: iso(x.created_at),
  }));
}

/** Bytes de una imagen adjunta; solo si pertenece a `owner`. */
export async function getAttachment(
  db: Db,
  owner: string,
  id: string
): Promise<{ mime: string; name: string; bytes: Buffer } | undefined> {
  if (!isUuid(id)) return undefined;
  const r = await db.query(`SELECT mime, name, bytes FROM ${SCHEMA}.attachments WHERE id = $1 AND owner = $2`, [
    id,
    owner,
  ]);
  if (r.rows.length === 0) return undefined;
  return { mime: str(r.rows[0].mime), name: str(r.rows[0].name), bytes: r.rows[0].bytes as Buffer };
}

/** Bytes de las imagenes de una conversacion, de las mas recientes a las mas viejas. */
export async function recentImages(
  db: Db,
  conversationId: string,
  limit: number
): Promise<Array<{ messageId: number; name: string; mime: string; bytes: Buffer }>> {
  const r = await db.query(
    `SELECT a.message_id, a.name, a.mime, a.bytes FROM ${SCHEMA}.attachments a
       JOIN ${SCHEMA}.messages m ON m.id = a.message_id
      WHERE m.conversation_id = $1 ORDER BY a.created_at DESC LIMIT $2`,
    [conversationId, limit]
  );
  return r.rows.map((x) => ({
    messageId: Number(x.message_id),
    name: str(x.name),
    mime: str(x.mime),
    bytes: x.bytes as Buffer,
  }));
}

export async function saveDraft(db: Db, d: Omit<StoredDraft, 'createdAt'>): Promise<void> {
  await db.query(
    `INSERT INTO ${SCHEMA}.drafts (id, conversation_id, owner, title, description, queries, html, warnings, prompt, base, render)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      d.id,
      d.conversationId,
      d.owner,
      d.title,
      d.description,
      JSON.stringify(d.queries),
      d.html,
      JSON.stringify(d.warnings),
      d.prompt,
      d.base ? JSON.stringify(d.base) : null,
      d.render === undefined ? null : JSON.stringify(d.render),
    ]
  );
  await db.query(`UPDATE ${SCHEMA}.conversations SET current_draft_id = $1, updated_at = now() WHERE id = $2`, [
    d.id,
    d.conversationId,
  ]);
}

export async function getDraft(db: Db, owner: string, id: string): Promise<StoredDraft | undefined> {
  if (!isUuid(id)) return undefined;
  const r = await db.query(`SELECT * FROM ${SCHEMA}.drafts WHERE id = $1 AND owner = $2`, [id, owner]);
  if (r.rows.length === 0) return undefined;
  const x = r.rows[0];
  return {
    id: str(x.id),
    conversationId: str(x.conversation_id),
    owner: str(x.owner),
    title: str(x.title),
    description: str(x.description),
    queries: (x.queries as StoredDraft['queries']) ?? [],
    html: str(x.html),
    warnings: (x.warnings as string[]) ?? [],
    prompt: str(x.prompt),
    base: (x.base as StoredDraft['base']) ?? undefined,
    render: x.render ?? undefined,
    createdAt: iso(x.created_at),
  };
}

/** Despues de publicar, el borrador pasa a ser una nueva version de ese artefacto. */
export async function setDraftBase(db: Db, id: string, base: { artifactId: string; version: number }): Promise<void> {
  await db.query(`UPDATE ${SCHEMA}.drafts SET base = $2 WHERE id = $1`, [id, JSON.stringify(base)]);
}

// ----- Imagenes recibidas del cliente -----

export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 3_000_000;
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/** Valida y decodifica las imagenes que llegan en base64. Devuelve un error legible si algo no cuadra. */
export function parseImages(raw: unknown): { images: ChatImage[]; error?: string } {
  if (raw === undefined || raw === null) return { images: [] };
  if (!Array.isArray(raw)) return { images: [], error: 'Las imagenes deben venir como una lista.' };
  if (raw.length > MAX_IMAGES) return { images: [], error: `Maximo ${MAX_IMAGES} imagenes por mensaje.` };
  const images: ChatImage[] = [];
  for (const item of raw as Array<Record<string, unknown> | null>) {
    const mime = typeof item?.mime === 'string' ? item.mime : '';
    const data = typeof item?.data === 'string' ? item.data : '';
    if (!IMAGE_MIMES.has(mime)) return { images: [], error: 'Solo se aceptan imagenes PNG, JPEG, WebP o GIF.' };
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return { images: [], error: 'Una imagen no tiene un formato valido.' };
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0) return { images: [], error: 'Una imagen llego vacia.' };
    if (bytes.length > MAX_IMAGE_BYTES)
      return { images: [], error: `Una imagen supera ${Math.round(MAX_IMAGE_BYTES / 1e6)} MB despues de comprimirla.` };
    const name = (typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : 'imagen').slice(0, 80);
    images.push({ name, mime, bytes });
  }
  return { images };
}

export function dataUrl(img: { mime: string; bytes: Buffer }): string {
  return `data:${img.mime};base64,${img.bytes.toString('base64')}`;
}
