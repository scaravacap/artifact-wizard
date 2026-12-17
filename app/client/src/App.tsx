import { useEffect, useState } from 'react';
import { createBrowserRouter, Navigate, NavLink, Outlet, RouterProvider } from 'react-router';
import { Alert, AlertDescription, Badge, Skeleton } from '@databricks/appkit-ui/react';
import { api } from './lib/api';
import { GalleryPage } from './pages/Gallery';
import { PermissionsPage } from './pages/Permissions';
import { StudioPage } from './pages/Studio';
import { ViewerPage } from './pages/Viewer';
import { MeProvider, useMe } from './lib/useMe';

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
    isActive ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground'
  }`;

function Layout() {
  const { me, error } = useMe();
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState('');
  useEffect(() => {
    const refresh = () => window.location.replace(window.location.pathname === '/studio' ? '/' : window.location.href);
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'wizard-profile-changed') refresh();
    };
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onShow);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onShow);
    };
  }, []);
  const changeProfile = async (role: string) => {
    if (!me?.canSwitch || (role !== 'developer' && role !== 'consumer') || role === me.role) return;
    setSwitching(true);
    setSwitchError('');
    try {
      await api.profile(role);
      try {
        localStorage.setItem('wizard-profile-changed', String(Date.now()));
      } catch {
        /* La recarga local funciona aunque el navegador bloquee el almacenamiento. */
      }
      window.location.replace(window.location.pathname === '/studio' ? '/' : window.location.href);
    } catch (e) {
      setSwitchError((e as Error).message);
      setSwitching(false);
    }
  };
  return (
    <div className="min-h-screen bg-background flex flex-col">
      <header className="border-b px-4 md:px-6 py-3 flex flex-wrap items-center gap-4">
        <h1 className="text-lg font-semibold text-foreground">Artifact Wizard</h1>
        {me?.canSwitch && (
          <label className="flex items-center gap-2 rounded-lg border bg-muted px-3 py-1.5 text-sm">
            <span className="text-muted-foreground">Ver como</span>
            <select
              className="bg-transparent font-medium"
              aria-label="Ver como"
              disabled={switching}
              value={me.role}
              onChange={(e) => void changeProfile(e.target.value)}
            >
              <option value="developer">Desarrollador</option>
              <option value="consumer">Consumidor</option>
            </select>
          </label>
        )}
        <nav className="flex gap-1">
          <NavLink to="/" end className={linkClass}>
            Artefactos
          </NavLink>
          {me?.role === 'developer' && (
            <NavLink to="/studio" className={linkClass}>
              Estudio
            </NavLink>
          )}
          {me && me.role !== 'none' && (
            <NavLink to="/permissions" className={linkClass}>
              Permisos
            </NavLink>
          )}
        </nav>
        {me && (
          <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            <span>{me.email}</span>
            <Badge variant="secondary">
              {me.role === 'developer' ? 'Desarrollador' : me.role === 'consumer' ? 'Consumidor' : 'Sin rol'}
            </Badge>
          </div>
        )}
      </header>
      <main className="flex-1 p-4 md:p-6">
        {error && (
          <Alert variant="destructive" className="max-w-xl mx-auto">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!me && !error && <Skeleton className="h-40 w-full max-w-3xl mx-auto" />}
        {me?.role === 'none' && (
          <Alert className="max-w-xl mx-auto">
            <AlertDescription>
              Tu usuario no pertenece a ningun perfil. Pide que te agreguen al grupo {me.consumerGroup} (consumidor) o{' '}
              {me.developerGroup} (desarrollador).
            </AlertDescription>
          </Alert>
        )}
        {switchError && (
          <Alert variant="destructive">
            <AlertDescription>
              {switchError}{' '}
              <a href="/" className="underline">
                Recargar perfil
              </a>
            </AlertDescription>
          </Alert>
        )}
        {switching && (
          <p role="status" className="text-center">
            Verificando el perfil en Unity Catalog…
          </p>
        )}
        {me?.canSwitch && me.role === 'consumer' && !switching && (
          <div className="mb-4 rounded-md bg-muted px-4 py-2 text-sm">
            Perfil consumidor activo para tu usuario de Databricks. También aplica en otras pestañas y consultas a estas
            tablas.
            <button className="ml-2 underline" onClick={() => void changeProfile('developer')}>
              Volver a mi perfil
            </button>
          </div>
        )}
        {me && me.role !== 'none' && !switching && !switchError && <Outlet />}
      </main>
    </div>
  );
}

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <GalleryPage /> },
      { path: '/a/:id', element: <ViewerPage /> },
      { path: '/studio', element: <StudioPage /> },
      { path: '/permissions', element: <PermissionsPage /> },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

export default function App() {
  return (
    <MeProvider>
      <RouterProvider router={router} />
    </MeProvider>
  );
}
