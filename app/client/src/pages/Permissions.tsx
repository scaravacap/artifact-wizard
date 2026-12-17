import { useEffect, useState } from 'react';
import { Link } from 'react-router';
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
import { api, groupList, type AccessReport } from '../lib/api';
import { Audience } from '../lib/Audience';
import { useMe } from '../lib/useMe';

type Item = AccessReport['artifacts'][number];

function ChangeAccess({ item, saved }: { item: Item; saved: (groups: string[]) => void }) {
  const [value, setValue] = useState(item.allowedGroups.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const result = await api.share(item.artifactId, groupList(value));
      saved(result.allowedGroups);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <fieldset disabled={busy} className="mt-3 space-y-3 rounded-lg border p-4">
      <Audience value={value} onChange={setValue} />
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <Button size="sm" onClick={() => void save()}>
        {busy ? 'Guardando…' : 'Guardar permisos'}
      </Button>
    </fieldset>
  );
}

export function PermissionsPage() {
  const { me } = useMe();
  const [report, setReport] = useState<AccessReport>();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState('');
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let active = true;
    api
      .access()
      .then((data) => {
        if (active) setReport(data);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  const reload = () => {
    setError('');
    setNotice('');
    setEditing('');
    setReport(undefined);
    setRevision((v) => v + 1);
  };
  if (error)
    return (
      <Alert variant="destructive">
        <AlertDescription>
          {error}{' '}
          <button className="underline" onClick={reload}>
            Reintentar
          </button>
        </AlertDescription>
      </Alert>
    );
  if (!report || !me) return <Skeleton className="mx-auto h-72 max-w-5xl" />;
  const { demo, artifacts } = report;
  const developer = report.role === 'developer';
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold">Permisos</h2>
          <p className="text-sm text-muted-foreground">
            {report.email} · {developer ? 'Desarrollador' : 'Consumidor'}
          </p>
        </div>
        <Button variant="outline" onClick={reload}>
          Volver a consultar DBSQL
        </Button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Tu sesión en el warehouse</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {demo ? (
              <>
                <div className="break-all">Identidad SQL: {demo.principal}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <span>{demo.employee} · Salario mensual</span>
                  <Badge variant="secondary">
                    {demo.salary === null ? 'Protegido' : `USD ${demo.salary.toFixed(2)}`}
                  </Badge>
                </div>
                <p>
                  DBSQL devolvió {demo.employees} empleados y {demo.visible} salarios visibles.
                </p>
                <p className="text-xs text-muted-foreground">
                  Datos sintéticos de hr_dataset. Unity Catalog aplica la máscara antes de devolver los salarios.
                </p>
              </>
            ) : (
              <p role="status">No pude verificar los salarios. Revisa el acceso a hr_dataset y vuelve a consultar.</p>
            )}
            <p className="text-muted-foreground">
              Sin permiso de lectura, el tablero no carga datos. Con lectura, Unity Catalog aplica los filtros y
              máscaras de cada fuente.
            </p>
          </CardContent>
        </Card>
        {me.canSwitch && (
          <Card>
            <CardHeader>
              <CardTitle>Comparar perfiles</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p>Usa «Ver como» para comparar los artefactos y salarios que devuelve el warehouse con cada perfil.</p>
              <p>
                Como consumidor solo ves lo compartido con <code>{me.consumerGroup}</code>.
              </p>
              <p className="text-muted-foreground">
                La restricción aplica a tu usuario en todas las sesiones de estas tablas hasta que vuelvas al perfil
                desarrollador.
              </p>
            </CardContent>
          </Card>
        )}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Artefactos que puedes abrir ({artifacts.length})</CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          {notice && (
            <p className="pb-3 text-sm" role="status">
              {notice}
            </p>
          )}
          {!artifacts.length && <p className="text-sm">No hay artefactos compartidos con tu perfil.</p>}
          {artifacts.map((a) => (
            <div key={a.artifactId} className="py-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <Link to={`/a/${a.artifactId}`} className="font-medium hover:underline">
                    {a.title}
                  </Link>
                  {developer && (
                    <p className="break-words text-xs text-muted-foreground">
                      {a.allowedGroups.join(', ') || 'Solo desarrolladores'}
                    </p>
                  )}
                </div>
                {developer && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setNotice('');
                        setEditing(editing === a.artifactId ? '' : a.artifactId);
                      }}
                    >
                      {editing === a.artifactId ? 'Cancelar' : 'Cambiar permisos'}
                    </Button>
                  </>
                )}
              </div>
              {developer && editing === a.artifactId && (
                <ChangeAccess
                  item={a}
                  saved={(groups) => {
                    setReport({
                      ...report,
                      artifacts: artifacts.map((item) => (item === a ? { ...item, allowedGroups: groups } : item)),
                    });
                    setEditing('');
                    setNotice(`Permisos actualizados: ${a.title}`);
                  }}
                />
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
