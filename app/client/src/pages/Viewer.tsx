import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Skeleton,
} from '@databricks/appkit-ui/react';
import { api, frameUrl, groupList, type RegistryEntry, type VersionSummary } from '../lib/api';
import { ArtifactFrame } from '../lib/ArtifactFrame';
import { Audience } from '../lib/Audience';
import { useMe } from '../lib/useMe';

export function ViewerPage() {
  const { id = '' } = useParams();
  const { me } = useMe();
  const navigate = useNavigate();
  const [entry, setEntry] = useState<RegistryEntry | undefined>();
  const [versions, setVersions] = useState<VersionSummary[] | undefined>();
  const [shown, setShown] = useState<number | undefined>();
  const [groups, setGroups] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [info, setInfo] = useState<string | undefined>();
  const isDev = me?.role === 'developer';

  const load = useCallback(() => {
    api
      .get(id)
      .then((r) => {
        setEntry(r.entry);
        setVersions(r.versions);
        setGroups(r.entry.allowedGroups.join(', '));
      })
      .catch((e: Error) => setError(e.message));
  }, [id]);

  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setError(undefined);
    setInfo(undefined);
    try {
      await fn();
      setInfo(ok);
      setShown(undefined);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (error && !entry) {
    return (
      <div className="max-w-3xl mx-auto space-y-3">
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <Link to="/" className="text-sm underline">
          Volver
        </Link>
      </div>
    );
  }
  if (!entry) return <Skeleton className="h-96 w-full max-w-6xl mx-auto" />;

  const version = shown ?? entry.currentVersion;

  return (
    <div className={`max-w-7xl mx-auto grid gap-4 ${isDev ? 'lg:grid-cols-[1fr_320px]' : ''}`}>
      <div className="space-y-3 min-w-0">
        <div className="flex items-start gap-3">
          <div className="min-w-0">
            <Link to="/" className="text-xs text-muted-foreground underline">
              Artefactos
            </Link>
            <h2 className="text-2xl font-semibold truncate">{entry.title}</h2>
            <p className="text-sm text-muted-foreground">{entry.description}</p>
          </div>
          <Badge variant={version === entry.currentVersion ? 'default' : 'secondary'} className="ml-auto shrink-0">
            v{version}
            {version === entry.currentVersion ? ' vigente' : ''}
          </Badge>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {info && (
          <Alert>
            <AlertDescription>{info}</AlertDescription>
          </Alert>
        )}
        <p className="text-xs text-muted-foreground">
          DBSQL consulta los datos como {me?.email} al abrir el tablero.{' '}
          <Link className="underline" to="/permissions">
            Ver mis permisos
          </Link>
        </p>
        <div className="h-[calc(100vh-240px)] min-h-[480px]">
          <ArtifactFrame src={frameUrl.artifact(entry.artifactId, isDev ? version : undefined)} title={entry.title} />
        </div>
      </div>

      {isDev && (
        <aside className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Acciones</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              <Button
                size="sm"
                onClick={() => {
                  api
                    .edit(entry.artifactId, version)
                    .then((d) => navigate(`/studio?c=${d.conversationId}`))
                    .catch((e: Error) => setError(e.message));
                }}
              >
                Editar en el Estudio
              </Button>
              <Button size="sm" variant="outline" asChild>
                <a href={frameUrl.download(entry.artifactId, version)}>Descargar HTML</a>
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Permisos del artefacto</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Audience value={groups} onChange={setGroups} />
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void act(() => api.share(entry.artifactId, groupList(groups)), 'Grupos actualizados.');
                }}
              >
                Guardar grupos
              </Button>
              <Link className="block text-xs underline" to="/permissions">
                Comparar perfiles y ver la máscara
              </Link>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Versiones</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {(versions ?? []).map((v) => (
                <div key={v.version} className="text-sm border-b pb-2 last:border-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">v{v.version}</span>
                    {v.version === entry.currentVersion && <Badge>vigente</Badge>}
                    <span className="ml-auto text-xs text-muted-foreground">
                      {v.createdAt.slice(0, 16).replace('T', ' ')}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {v.createdBy}
                    {v.changeNote ? ` - ${v.changeNote}` : ''}
                  </div>
                  <div className="flex gap-2 mt-1">
                    <Button size="sm" variant="ghost" onClick={() => setShown(v.version)}>
                      Ver
                    </Button>
                    {v.version !== entry.currentVersion && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          void act(
                            () => api.rollback(entry.artifactId, v.version),
                            `La version vigente ahora es v${v.version}.`
                          );
                        }}
                      >
                        Dejar como vigente
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </aside>
      )}
    </div>
  );
}
