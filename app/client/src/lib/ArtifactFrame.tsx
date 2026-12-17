/**
 * El artefacto se muestra en un iframe con sandbox sin allow-same-origin: el HTML generado
 * no puede leer cookies, almacenamiento ni llamar a las rutas de esta app con la sesion del usuario.
 * El servidor ademas lo entrega con un CSP que bloquea la red.
 */
export function ArtifactFrame({ src, title }: { src: string; title: string }) {
  return (
    <iframe
      key={src}
      title={title}
      src={src}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="w-full h-full min-h-[480px] rounded-md border bg-white"
    />
  );
}
