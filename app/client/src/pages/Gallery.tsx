import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Alert,
  AlertDescription,
  Skeleton,
} from '@databricks/appkit-ui/react';
import { api, type RegistryEntry } from '../lib/api';
import { useMe } from '../lib/useMe';

export function GalleryPage() {
  const { me } = useMe();
  const [items, setItems] = useState<RegistryEntry[] | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    api
      .list()
      .then((r) => setItems(r.artifacts))
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <div className="max-w-6xl mx-auto space-y-4">
      <div>
        <h2 className="text-2xl font-semibold">Artefactos</h2>
        <p className="text-sm text-muted-foreground">
          Ves los artefactos que Unity Catalog te permite ver. Los datos de cada uno se consultan con tu identidad.
        </p>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!items && !error && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-32 w-full" />
          ))}
        </div>
      )}

      {items && items.length === 0 && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>Todavia no hay artefactos para ti</EmptyTitle>
            <EmptyDescription>
              {me?.role === 'developer'
                ? 'Crea el primero en el Estudio.'
                : 'Cuando un desarrollador publique uno y lo comparta con tu grupo, aparece aqui.'}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}

      {items && items.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {items.map((a) => (
            <Link key={a.artifactId} to={`/a/${a.artifactId}`} className="block">
              <Card className="h-full transition-shadow hover:shadow-md">
                <CardHeader>
                  <CardTitle className="text-base">{a.title}</CardTitle>
                  <CardDescription className="line-clamp-2">{a.description || 'Sin descripcion'}</CardDescription>
                </CardHeader>
                <CardContent className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="secondary">v{a.currentVersion}</Badge>
                  <span>{a.updatedBy}</span>
                  <span className="ml-auto">{a.updatedAt.slice(0, 10)}</span>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
