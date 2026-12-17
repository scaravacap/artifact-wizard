import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
} from '@databricks/appkit-ui/react';
import {
  api,
  attachmentUrl,
  frameUrl,
  groupList,
  type ConversationSummary,
  type DraftSummary,
  type GenerationResult,
  type RenderSummary,
  type StoredMessage,
} from '../lib/api';
import { ArtifactFrame } from '../lib/ArtifactFrame';
import { Audience } from '../lib/Audience';
import { MAX_IMAGES, prepareImage, type PendingImage } from '../lib/images';
import { useMe } from '../lib/useMe';

interface ChatItem {
  key: string;
  role: 'user' | 'assistant';
  text: string;
  result?: GenerationResult;
  images: Array<{ src: string; name: string }>;
}

const LAST_KEY = 'artifact-wizard:last-conversation';

const EXAMPLES = [
  'Un tablero de demo_ventas por país y categoría con evolución mensual.',
  'Quiero comparar los canales de demo_ventas con filtros por país y categoría.',
];

function fromStored(m: StoredMessage): ChatItem {
  return {
    key: `m${m.id}`,
    role: m.role,
    text: m.text,
    result: m.result,
    images: m.attachments.map((a) => ({ src: attachmentUrl(a.id), name: a.name })),
  };
}

function RenderBadge({ render }: { render?: RenderSummary }) {
  if (!render) return null;
  if (render.skipped)
    return (
      <Badge variant="outline" title={render.skipped}>
        render: sin verificar
      </Badge>
    );
  const s = render.stats;
  const detail = `${s.charts} graficos, ${s.controlsThatChange} de ${s.controls} controles cambian el tablero, ${s.rows} filas`;
  return render.ok ? (
    <Badge variant="secondary" title={detail}>
      render: ok
    </Badge>
  ) : (
    <Badge variant="destructive" title={render.problems.join('\n')}>
      render: {render.problems.length} {render.problems.length === 1 ? 'problema' : 'problemas'}
    </Badge>
  );
}

function Steps({ steps }: { steps: string[] }) {
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">Ver pasos ({steps.length})</summary>
      <ol className="mt-1 list-decimal space-y-1 pl-5">
        {steps.map((step, i) => (
          <li key={steps.slice(0, i + 1).join('|')}>{step}</li>
        ))}
      </ol>
    </details>
  );
}

export function StudioPage() {
  const { me } = useMe();
  const [params, setParams] = useSearchParams();
  const urlConversation = params.get('c');

  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [chat, setChat] = useState<ChatItem[]>([]);
  const [draft, setDraft] = useState<DraftSummary | undefined>();
  const [tables, setTables] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<PendingImage[]>([]);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>();
  const [note, setNote] = useState('');
  const [groups, setGroups] = useState('');
  const [published, setPublished] = useState<{ artifactId: string; version: number } | undefined>();
  const [previewKey, setPreviewKey] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    // Bloque con llaves: scrollIntoView no debe devolverse como funcion de limpieza del efecto.
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chat, busy, steps.length]);

  const refreshList = useCallback(async () => {
    try {
      const r = await api.conversations();
      if (alive.current) setConversations(r.conversations);
    } catch {
      /* la lista es un extra; el chat sigue funcionando */
    }
  }, []);

  /** Espera a que termine la generacion y recarga la conversacion desde Lakebase. */
  const waitJob = useCallback(
    async (jobId: string, cid: string) => {
      setBusy(true);
      setSteps([]);
      try {
        let failure: string | undefined;
        for (;;) {
          await new Promise((r) => setTimeout(r, 2000));
          if (!alive.current) return;
          const j = await api.job(jobId);
          if (j.status === 'running') {
            setSteps(j.steps ?? []);
            continue;
          }
          if (j.status === 'error') failure = j.error ?? 'No pude completar la generación.';
          break;
        }
        const c = await api.conversation(cid);
        if (!alive.current) return;
        setChat(c.messages.map(fromStored));
        if (failure && c.messages[c.messages.length - 1]?.text !== failure) setError(failure);
        const last = [...c.messages].reverse().find((m) => m.role === 'assistant' && m.result?.tablesUsed?.length);
        if (last?.result?.tablesUsed) setTables(last.result.tablesUsed);
        if (c.draft) {
          setDraft(c.draft);
          setPreviewKey((k) => k + 1);
        }
        void refreshList();
      } catch (e) {
        if (alive.current) setError((e as Error).message);
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [refreshList]
  );

  const loadConversation = useCallback(
    async (id: string): Promise<boolean> => {
      try {
        const c = await api.conversation(id);
        if (!alive.current) return false;
        setConversationId(id);
        setChat(c.messages.map(fromStored));
        setDraft(c.draft);
        setPublished(undefined);
        setGroups('');
        setError(undefined);
        const last = [...c.messages].reverse().find((m) => m.role === 'assistant' && m.result?.tablesUsed?.length);
        setTables(last?.result?.tablesUsed ?? []);
        setPreviewKey((k) => k + 1);
        try {
          localStorage.setItem(LAST_KEY, id);
        } catch {
          /* almacenamiento bloqueado: se pierde solo el atajo de "ultima conversacion" */
        }
        if (c.pendingJobId) void waitJob(c.pendingJobId, id);
        return true;
      } catch {
        return false;
      }
    },
    [waitJob]
  );

  // Al abrir o refrescar: la conversacion de la URL, o la ultima que se uso.
  useEffect(() => {
    if (me?.role !== 'developer') return;
    let remembered: string | null = null;
    try {
      remembered = localStorage.getItem(LAST_KEY);
    } catch {
      remembered = null;
    }
    const wanted = urlConversation ?? remembered;
    void (async () => {
      void refreshList();
      if (wanted && (await loadConversation(wanted))) {
        if (!urlConversation && alive.current) setParams({ c: wanted }, { replace: true });
      } else if (urlConversation && alive.current) {
        setError('No encontre esa conversacion.');
        setParams({}, { replace: true });
      }
      if (alive.current) setLoading(false);
    })();
    // Solo al montar: despues, la URL la cambia este mismo componente.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.role]);

  if (me && me.role !== 'developer') {
    return (
      <Alert variant="destructive" className="max-w-xl mx-auto">
        <AlertDescription>El Estudio es solo para el perfil Desarrollador.</AlertDescription>
      </Alert>
    );
  }

  const startNew = () => {
    if (busy) return;
    setConversationId(undefined);
    setChat([]);
    setDraft(undefined);
    setTables([]);
    setGroups('');
    setPending([]);
    setPublished(undefined);
    setError(undefined);
    setParams({}, { replace: true });
    try {
      localStorage.removeItem(LAST_KEY);
    } catch {
      /* nada que limpiar */
    }
  };

  const pick = async (id: string) => {
    if (!id || id === conversationId || busy) return;
    setParams({ c: id }, { replace: true });
    if (!(await loadConversation(id))) setError('No pude abrir esa conversacion.');
  };

  const removeCurrent = async () => {
    if (!conversationId || busy) return;
    if (!window.confirm('Se borra esta conversacion y sus borradores. Los artefactos publicados no se tocan.')) return;
    try {
      await api.deleteConversation(conversationId);
      startNew();
      void refreshList();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const addFiles = async (files: File[]) => {
    const images = files.filter((f) => f.type.startsWith('image/'));
    if (images.length === 0) return;
    setError(undefined);
    const room = MAX_IMAGES - pending.length;
    if (images.length > room) setError(`Maximo ${MAX_IMAGES} imagenes por mensaje.`);
    const prepared: PendingImage[] = [];
    for (const f of images.slice(0, Math.max(0, room))) {
      try {
        prepared.push(await prepareImage(f));
      } catch (e) {
        setError((e as Error).message);
      }
    }
    if (prepared.length) setPending((p) => [...p, ...prepared].slice(0, MAX_IMAGES));
  };

  const send = async () => {
    const prompt = input.trim();
    if ((!prompt && pending.length === 0) || busy) return;
    setError(undefined);
    setPublished(undefined);
    const images = pending;
    setChat((c) => [
      ...c,
      {
        key: `local-${Date.now()}`,
        role: 'user',
        text: prompt || 'Usa las imagenes adjuntas como referencia para el tablero.',
        images: images.map((i) => ({ src: i.preview, name: i.name })),
      },
    ]);
    setInput('');
    setPending([]);
    setSteps([]);
    setBusy(true);
    try {
      const { jobId, conversationId: cid } = await api.generate({
        prompt,
        conversationId,
        images: images.map(({ name, mime, data }) => ({ name, mime, data })),
      });
      if (cid !== conversationId) {
        setConversationId(cid);
        setParams({ c: cid }, { replace: true });
        try {
          localStorage.setItem(LAST_KEY, cid);
        } catch {
          /* ver arriba */
        }
      }
      await waitJob(jobId, cid);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const publish = async () => {
    if (!draft) return;
    setError(undefined);
    try {
      const r = await api.publish({
        draftId: draft.draftId,
        changeNote: note,
        allowedGroups: draft.base ? undefined : groupList(groups),
      });
      setPublished(r);
      setDraft({ ...draft, base: { artifactId: r.artifactId, version: r.version } });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const edit = draft?.base;

  return (
    <div className="max-w-[1500px] mx-auto grid gap-4 lg:grid-cols-[420px_1fr] h-[calc(100vh-110px)]">
      <Card
        className="flex flex-col min-h-0"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void addFiles([...e.dataTransfer.files]);
        }}
      >
        <CardHeader className="pb-2 space-y-2">
          <CardTitle className="text-base">Chat del Estudio</CardTitle>
          <div className="flex w-full min-w-0 items-center gap-2">
            <select
              aria-label="Conversaciones"
              className="w-0 flex-1 min-w-0 truncate border rounded-md text-sm px-2 py-1.5 bg-background"
              value={conversationId ?? ''}
              disabled={busy}
              onChange={(e) => void pick(e.target.value)}
            >
              <option value="">{conversations.length ? 'Conversacion nueva' : 'Sin conversaciones previas'}</option>
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <Button size="sm" variant="outline" onClick={startNew} disabled={busy}>
              Nueva
            </Button>
            {conversationId && (
              <Button size="sm" variant="ghost" onClick={() => void removeCurrent()} disabled={busy} title="Borrar">
                Borrar
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 min-h-0 flex-1">
          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {loading && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner /> Cargando tus conversaciones...
              </div>
            )}
            {!loading && chat.length === 0 && (
              <div className="text-sm text-muted-foreground space-y-2">
                <p>
                  Cuéntame qué quieres ver. Genie One busca fuentes con tu identidad y DBSQL comprueba el acceso.
                  También puedes adjuntar una captura como referencia de estilo. Por ejemplo:
                </p>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="block w-full text-left text-xs border rounded-md p-2 hover:bg-muted"
                    onClick={() => setInput(ex)}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            )}
            {chat.map((c) => (
              <div
                key={c.key}
                className={c.role === 'user' ? 'text-sm bg-muted rounded-md p-2 ml-6' : 'text-sm mr-6 space-y-1'}
              >
                {c.images.length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-1">
                    {c.images.map((img) => (
                      <a key={img.src.slice(-40) + img.name} href={img.src} target="_blank" rel="noreferrer">
                        <img src={img.src} alt={img.name} title={img.name} className="h-16 w-auto rounded border" />
                      </a>
                    ))}
                  </div>
                )}
                <div className="whitespace-pre-wrap">{c.text}</div>
                {c.result?.steps?.length ? <Steps steps={c.result.steps} /> : null}
                {c.result && (
                  <div className="flex flex-wrap gap-1">
                    {c.result.queryChecks.map((q) => (
                      <Badge key={q.name} variant={q.ok ? 'secondary' : 'destructive'} title={q.error}>
                        {q.name}: {q.ok ? 'valida' : 'error'}
                      </Badge>
                    ))}
                    <RenderBadge render={c.result.render} />
                    {c.result.repaired && <Badge variant="outline">autocorregido</Badge>}
                  </div>
                )}
                {c.result?.discovery && (
                  <div className="text-xs text-muted-foreground">
                    {c.result.discovery === 'genie'
                      ? 'Búsqueda: Genie One MCP'
                      : c.result.discovery === 'catalog'
                        ? 'Genie no devolvió fuentes. Búsqueda: catálogo'
                        : 'Fuentes reutilizadas'}
                    {' · '}
                    {me?.email}
                  </div>
                )}
                {c.result && c.result.tablesUsed.length > 0 && (
                  <div className="text-xs text-muted-foreground break-words">
                    {c.result.discovery ? 'Lectura verificada en DBSQL' : 'Fuentes'}: {c.result.tablesUsed.join(', ')}.
                    Revisa el SQL generado antes de publicar.
                  </div>
                )}
                {c.result?.unresolvedTables.map((t) => (
                  <div key={t.name} className="text-xs text-destructive">
                    No pude leer {t.name}: {t.reason}
                  </div>
                ))}
              </div>
            ))}
            {busy && (
              <div className="space-y-2 rounded-md border p-3">
                <div role="status" className="flex items-start gap-2 text-sm">
                  <span className="shrink-0">
                    <Spinner />
                  </span>
                  <span>{steps[steps.length - 1] ?? 'Preparando tu solicitud…'}</span>
                </div>
                {steps.length > 1 && <Steps steps={steps.slice(0, -1)} />}
              </div>
            )}
            <div ref={endRef} />
          </div>

          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {tables.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <span>Datos en uso:</span>
              {tables.map((t) => (
                <Badge key={t} variant="outline" title={t}>
                  {t.split('.').slice(1).join('.')}
                </Badge>
              ))}
            </div>
          )}

          {pending.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {pending.map((img) => (
                <div key={img.id} className="relative">
                  <img src={img.preview} alt={img.name} title={img.name} className="h-14 w-auto rounded border" />
                  <button
                    type="button"
                    aria-label={`Quitar ${img.name}`}
                    className="absolute -top-1.5 -right-1.5 h-5 w-5 rounded-full bg-foreground text-background text-xs leading-5"
                    onClick={() => setPending((p) => p.filter((x) => x.id !== img.id))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <Textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
            }}
            onPaste={(e) => {
              const files = [...e.clipboardData.files];
              if (files.some((f) => f.type.startsWith('image/'))) {
                e.preventDefault();
                void addFiles(files);
              }
            }}
            placeholder={
              draft
                ? 'Pide un cambio, o describe otros datos que quieras sumar...'
                : 'Que quieres ver y de que datos? Por ejemplo: ventas minoristas por pais y categoria'
            }
            rows={4}
          />
          <div className="flex gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => {
                void addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
            <Button
              variant="outline"
              onClick={() => fileRef.current?.click()}
              disabled={busy || pending.length >= MAX_IMAGES}
              title="Adjuntar imagenes (tambien puedes pegarlas o arrastrarlas)"
            >
              Adjuntar imagen
            </Button>
            <Button
              className="flex-1"
              onClick={() => void send()}
              disabled={busy || (!input.trim() && !pending.length)}
            >
              {busy ? 'Generando...' : draft ? 'Pedir cambio' : 'Generar'}
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-3 min-h-0">
        {!draft ? (
          <Card className="flex-1 flex items-center justify-center text-sm text-muted-foreground">
            La vista previa aparece aqui cuando el agente genere el primer borrador.
          </Card>
        ) : (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-semibold">{draft.title}</h3>
              {edit && <Badge variant="outline">edicion de {edit.artifactId}</Badge>}
              <RenderBadge render={draft.render} />
              <Button size="sm" variant="ghost" onClick={() => setPreviewKey((k) => k + 1)}>
                Recargar datos
              </Button>
            </div>
            {draft.render && !draft.render.ok && (
              <Alert variant="destructive">
                <AlertDescription>
                  <div className="text-xs font-medium mb-1">La prueba automatica de render encontro:</div>
                  <ul className="list-disc pl-4 text-xs">
                    {draft.render.problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            {draft.warnings.length > 0 && (
              <Alert>
                <AlertDescription>
                  <ul className="list-disc pl-4 text-xs">
                    {draft.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                </AlertDescription>
              </Alert>
            )}
            <Tabs defaultValue="preview" className="flex-1 flex flex-col min-h-0">
              <TabsList>
                <TabsTrigger value="preview">Vista previa</TabsTrigger>
                <TabsTrigger value="sql">Consultas ({draft.queries.length})</TabsTrigger>
                <TabsTrigger value="publish">Publicar</TabsTrigger>
              </TabsList>
              <TabsContent value="preview" className="flex-1 min-h-0">
                <ArtifactFrame
                  key={`${draft.draftId}-${previewKey}`}
                  src={`${frameUrl.draft(draft.draftId)}?k=${previewKey}`}
                  title={draft.title}
                />
              </TabsContent>
              <TabsContent value="sql" className="space-y-3 overflow-y-auto">
                {draft.queries.map((q) => (
                  <div key={q.name}>
                    <div className="text-xs font-medium mb-1">{q.name}</div>
                    <pre className="text-xs bg-muted rounded-md p-3 overflow-x-auto whitespace-pre-wrap">{q.sql}</pre>
                  </div>
                ))}
                {draft.queries.length === 0 && (
                  <p className="text-sm text-muted-foreground">Este artefacto no consulta datos.</p>
                )}
              </TabsContent>
              <TabsContent value="publish" className="space-y-3 max-w-xl">
                <p className="text-sm text-muted-foreground">
                  Unity Catalog guarda la plantilla y sus consultas. El warehouse carga los datos con los permisos de
                  quien abre el tablero. Revisa que el texto y el diseño no incluyan datos sensibles.
                  {edit ? ' Esta versión conserva los permisos actuales.' : ''}
                </p>
                <Input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Nota del cambio (opcional)"
                />
                {!edit && <Audience value={groups} onChange={setGroups} />}
                <Button onClick={() => void publish()}>Publicar</Button>
                {published && (
                  <Alert>
                    <AlertDescription>
                      Publicado como v{published.version}.{' '}
                      <Link className="underline" to={`/a/${published.artifactId}`}>
                        Abrir artefacto
                      </Link>
                    </AlertDescription>
                  </Alert>
                )}
              </TabsContent>
            </Tabs>
          </>
        )}
      </div>
    </div>
  );
}
