# Artifact Wizard

Creen tableros HTML desde un chat y compártanlos en Databricks Apps. Cada vez que alguien abre un tablero, Databricks SQL ejecuta las consultas con la identidad de esa persona. Unity Catalog aplica sus filtros de filas y máscaras de columnas antes de devolver los datos al navegador.

> **Antes de instalar, les invito a probar [Genie One Artifacts](https://docs.databricks.com/aws/en/genie-one/artifacts).** Es posible que ya cubra varias de las funciones que buscan. Si quieren adaptar el agente, el flujo de publicación o la galería a su equipo, aquí pueden revisar y modificar el código de una aplicación de ejemplo.

## Instalación rápida

Para la primera prueba, les recomiendo usar un workspace de desarrollo y un catálogo dedicado, sin permisos de lectura o escritura heredados por grupos amplios. La instalación crea recursos que generan consumo. No necesitan datos propios para probarla.

### 1. Comprueben los requisitos

- En macOS o Linux: Git, Python 3.11 o posterior, [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install) 1.25 o posterior, [Node.js](https://nodejs.org/) 24 o posterior con npm y [uv](https://docs.astral.sh/uv/getting-started/installation/).
- En el workspace: Unity Catalog, un SQL warehouse serverless o Pro con `CAN_USE`, Databricks Apps con autorización de usuario, Lakebase Autoscaling y cómputo serverless para Jobs.
- Para generar tableros: Agent Bricks para agentes personalizados, AI Gateway y acceso a Genie One MCP (`system.ai.genie_one_mcp`). Comprueben que los modelos configurados estén disponibles en su región y que la identidad del agente pueda usarlos.
- Para instalar: permisos para crear dos apps, un job y un proyecto Lakebase, crear esquemas, tablas y funciones en el catálogo elegido y conceder los permisos del portal. Usen un perfil de usuario, no un token pegado en la terminal.

Instalen el CLI de Agent Bricks si aún no lo tienen y comprueben las herramientas:

```bash
uv tool install --python 3.12 'databricks-agentbricks==0.13.0'
databricks --version
agentbricks --version
python3 --version
node --version
npm --version
```

Si la terminal no encuentra `agentbricks`, ejecuten `uv tool update-shell` y abran una terminal nueva.

### 2. Conecten su workspace

```bash
git clone https://github.com/scaravacap/artifact-wizard.git
cd artifact-wizard
export WORKSPACE='https://<host-de-su-workspace>'
databricks auth login --host "$WORKSPACE" --profile wizard
databricks warehouses list --profile wizard
```

Copien el ID del warehouse de la lista y elijan un catálogo existente. Usen nombres de catálogo y esquema con letras, números y guiones bajos, sin comenzar por un número.

```bash
export WAREHOUSE_ID='<id-del-warehouse>'
export CATALOG='<catalogo-de-desarrollo>'
```

### 3. Ejecuten el instalador

```bash
python3 install.py --profile wizard --workspace "$WORKSPACE" \
  --warehouse-id "$WAREHOUSE_ID" --catalog "$CATALOG"
```

Para validar primero el perfil, el destino, los nombres disponibles y el bundle sin crear recursos, agreguen `--check`. Esta comprobación no prueba permisos de escritura, disponibilidad de los modelos ni el despliegue completo.

El instalador muestra la URL del portal al terminar. La primera instalación puede tardar varios minutos mientras Databricks prepara ambas apps. Al abrir el portal, acepten los permisos de usuario `sql` y `ai-gateway`. El instalador no modifica sus tablas de negocio ni crea grupos.

## Primera prueba

1. Abran **Artefactos → Recursos humanos**. El ejemplo incluye 1.200 empleados ficticios. Revisen el salario mensual de la primera fila.
2. En **Ver como**, elijan **Consumidor**. El mismo tablero muestra «Protegido». En **Permisos** pueden comprobar que el warehouse devuelve 1.200 empleados y cero salarios visibles.
3. Pulsen **Volver a mi perfil**. La restricción se aplica a su usuario en todas las sesiones de las tablas de esta demo hasta que la retiren. No cambia su identidad ni sus grupos.
4. En **Estudio**, usen el ejemplo que imprime el instalador. Con los nombres predeterminados, sustituyan `mi_catalogo` por el suyo:

   > Crea un tablero de ventas por país y categoría a partir de `mi_catalogo.artifact_wizard.demo_ventas`. Incluye la evolución mensual y un filtro por canal.

5. Revisen la vista previa y las consultas. Publiquen con **Solo desarrolladores** y vuelvan al perfil consumidor para comprobar que el nuevo artefacto no aparece.

## Opciones de instalación

- `--name mi-wizard`: nombre del portal y del proyecto Lakebase. El agente usará `agent-bricks-mi-wizard`. Elijan de 3 a 17 caracteres en minúscula, números o guiones. Por defecto: `artifact-wizard`.
- `--schema mi_esquema`: esquema nuevo dentro del catálogo. Por defecto usa el nombre del portal con guiones bajos.
- `--designer` y `--guardrail`: servicios de modelos de tres partes. Los valores iniciales son `system.ai.gpt-6-3-astra` y `system.ai.claude-haiku-5-5`. Si no están disponibles, indiquen los de su workspace. Para adjuntar capturas, el modelo de diseño debe aceptar imágenes.
- `--team`: habilita dos grupos **de cuenta** existentes y asignados al workspace, `artifact-wizard-developers` y `artifact-wizard-consumers`. El instalador les concede `CAN_USE` en el portal y lectura del registro filtrado y de las dos tablas sintéticas. Ustedes gestionan `CAN_USE` en el warehouse, los permisos de Genie One y los accesos a otras fuentes. Sin esta opción, solo quien instala tiene un rol en la aplicación.
- `--abac`: usa la política de control de acceso por atributos `wizard_salary` sobre la etiqueta gobernada `compensation=salary`. La etiqueta y el valor deben existir y necesitan permisos para asignarla y crear la política. Sin esta opción, Unity Catalog aplica directamente la misma función de máscara a `salario`. Ninguna modalidad oculta importes mediante JavaScript.
- `--resume`: reanuda una instalación parcial desde la misma copia y con el mismo destino. Conserven `.install/` localmente. El instalador no borra recursos si falla. Si la comprobación inicial detecta una instalación ajena, elijan otro `--name` y otro esquema.

## Qué despliegan y qué datos circulan

- **Portal y agente.** El portal usa React y AppKit. El agente usa LangGraph y Agent Bricks. Si el agente está apagado, el portal puede ejecutar un job de arranque sin horario y con destino fijo. El job corre como su propietario. El portal espera hasta cinco minutos antes de pedir un nuevo intento.
- **Descubrimiento.** Genie One propone fuentes. El portal comprueba con la identidad del usuario que pueda leerlas. El agente recibe la petición, los adjuntos, el contexto de la conversación y los metadatos seleccionados. No necesita filas de muestra para diseñar el tablero.
- **Almacenamiento.** Lakebase guarda conversaciones, imágenes y borradores. Unity Catalog guarda versiones, consultas, audiencias, auditoría y datos sintéticos. Revisen también la configuración de trazas del agente antes de introducir información sensible.
- **Lectura.** El registro tiene un filtro de filas por audiencia. Compartir un tablero no concede `SELECT` sobre sus fuentes. El portal inyecta los resultados autorizados en una vista aislada, sin acceso de red. Los filtros interactivos operan sobre esos resultados, con un máximo de 2.000 filas por consulta y seis consultas por tablero. Los cambios de permisos se reflejan al recargar. No revocan información ya recibida.

## Diagnóstico y retirada

Si la generación falla, revisen **Ver pasos** y los permisos del recurso que aparece en la última etapa. Si el portal inicia pero no descubre fuentes, revisen el consentimiento de `ai-gateway` y el acceso al servicio MCP. Si la galería funciona pero un tablero no carga, prueben sus consultas desde el warehouse con la identidad del lector.

Para retirar la instalación, identifiquen primero el nombre elegido y exporten lo que necesiten conservar. En el workspace, retiren el job `<nombre>-start-agent`, el portal, la app `agent-bricks-<nombre>` y el proyecto Lakebase `<nombre>`. Revisen el esquema creado, las trazas y el almacenamiento de Agent Bricks antes de eliminarlos. No borren el catálogo, el warehouse ni otros recursos compartidos.

## Desarrollo local

```bash
python3 -m unittest discover -s tests
(cd agent && uv run --locked --python 3.12 pytest -q)
(cd app && npm ci && npm test && npm run typecheck)
```

El código fuente está en `app/` y `agent/`. El instalador genera copias configuradas en `.install/`, que Git ignora. No publiquen ese directorio ni archivos de autenticación.
