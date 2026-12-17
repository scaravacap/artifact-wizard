#!/usr/bin/env python3
"""Instala Artifact Wizard con un perfil de Databricks CLI. No requiere paquetes Python locales."""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
GROUPS = ["artifact-wizard-developers", "artifact-wizard-consumers"]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def options():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--profile", required=True, help="Perfil de databricks auth login")
    p.add_argument("--workspace", help="URL esperada. Si se omite, se usa el host del perfil.")
    p.add_argument("--warehouse-id", required=True, help="ID del SQL warehouse")
    p.add_argument("--catalog", required=True, help="Catálogo existente, preferiblemente dedicado")
    p.add_argument("--name", default="artifact-wizard", help="Nombre único de 3 a 17 caracteres")
    p.add_argument("--schema", help="Esquema nuevo. Por defecto deriva del nombre de la app.")
    p.add_argument("--team", action="store_true", help="Compartir con los dos grupos de cuenta documentados")
    p.add_argument("--abac", action="store_true", help="Usar la etiqueta gobernada compensation=salary")
    p.add_argument("--designer", default="system.ai.gpt-6-3-astra")
    p.add_argument("--guardrail", default="system.ai.claude-haiku-5-5")
    p.add_argument("--check", action="store_true", help="Comprobar la configuración sin desplegar")
    p.add_argument("--resume", action="store_true", help="Reanudar una instalación local con idénticos parámetros")
    args = p.parse_args()
    args.schema = args.schema or args.name.replace("-", "_")
    require(re.fullmatch(r"[a-z][a-z0-9-]{1,15}[a-z0-9]", args.name), "Nombre inválido: usen 3-17 caracteres a-z, 0-9 o guion.")
    for name in (args.catalog, args.schema):
        require(re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", name), "Usen identificadores de catálogo y esquema simples.")
    for model in (args.designer, args.guardrail):
        require(re.fullmatch(r"[\w-]+\.[\w-]+\.[\w-]+", model), "El modelo debe ser catalogo.esquema.servicio.")
    require(re.fullmatch(r"[0-9a-fA-F]{16}", args.warehouse_id), "ID del SQL warehouse inválido.")
    return args


def render(text, values):
    for key, value in values.items():
        text = text.replace(f"__{key}__", value)
    require(not re.search(r"__[A-Z_]+__", text), "Quedó un parámetro sin resolver.")
    return text


def prepare(folder, args, values):
    # Solo los directorios de despliegue reciben identificadores de este workspace.
    ignore = shutil.ignore_patterns(".env*", ".git", ".databricks", ".agentbricks", ".venv",
                                    "__pycache__", ".pytest_cache", "node_modules", "dist", "build", "*.log")
    for directory in ("app", "agent", "artifacts", "scripts"):
        shutil.copytree(ROOT / directory, folder / directory, ignore=ignore, dirs_exist_ok=True)
    for rel in ("app/app.yaml", "app/jobs/start_agent.py", "agent/app.yaml", "agent/agent.toml"):
        file = folder / rel
        text = render(file.read_text(), values).replace("artifact-agent", args.name)
        text = text.replace("system.ai.gpt-6-3-astra", args.designer).replace("system.ai.claude-haiku-5-5", args.guardrail)
        file.write_text(text)


def main():
    a = options()
    for tool in ("databricks", "node", "npm", "uv", "agentbricks"):
        require(shutil.which(tool), f"Falta {tool}. Consulten los prerrequisitos del README.")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("BUNDLE_VAR_", "DATABRICKS_"))}
    env.update(DATABRICKS_CONFIG_PROFILE=a.profile, AGENTBRICKS_DISABLE_AGENT_HINT="1")
    if os.getenv("DATABRICKS_CONFIG_FILE"):
        env["DATABRICKS_CONFIG_FILE"] = os.environ["DATABRICKS_CONFIG_FILE"]

    def run(*cmd, cwd=ROOT, capture=False):
        return subprocess.run(cmd, cwd=cwd, env=env, check=True, text=True,
                              stdout=subprocess.PIPE if capture else None).stdout

    def db(*cmd, cwd=ROOT):
        return json.loads(run("databricks", *cmd, "--profile", a.profile, "-o", "json", cwd=cwd, capture=True) or "{}")

    version = run("databricks", "--version", capture=True)
    match = re.search(r"(\d+)\.(\d+)\.", version)
    require(match and tuple(map(int, match.groups())) >= (1, 25), "Usen Databricks CLI 1.25 o posterior.")
    require(int(run("node", "-p", "process.versions.node.split('.')[0]", capture=True)) >= 24, "Usen Node.js 24 o posterior.")
    run("agentbricks", "--version")
    host = db("auth", "describe")["details"]["host"].rstrip("/")
    require(not a.workspace or host == a.workspace.rstrip("/"), "El workspace no coincide con el perfil. No hice cambios.")
    owner = db("current-user", "me")["userName"]
    require(re.fullmatch(r"[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+", owner), "Instalen con un perfil de usuario.")
    schema = f"{a.catalog}.{a.schema}"
    agent = f"agent-bricks-{a.name}"
    project = f"projects/{a.name}"
    branch = f"{project}/branches/production"
    folder = ROOT / ".install" / a.name
    app = folder / "app"
    values = dict(SCHEMA=schema, OWNER=owner, TEAM=str(a.team).lower())
    env.update(BUNDLE_VAR_app_name=a.name, BUNDLE_VAR_sql_warehouse_id=a.warehouse_id,
               BUNDLE_VAR_lakebase_branch=branch, BUNDLE_VAR_lakebase_database=f"{branch}/databases/databricks-postgres",
               DATABRICKS_WAREHOUSE_ID=a.warehouse_id, ARTIFACT_SCHEMA=schema, WIZARD_ABAC=str(a.abac).lower())
    print(f"Destino: {host} | {owner} | {schema} | {a.name} + {agent}", flush=True)
    db("warehouses", "get", a.warehouse_id)
    db("catalogs", "get", a.catalog)
    if a.abac:
        db("tag-policies", "get-tag-policy", "compensation")
    if a.team:
        for group in GROUPS:
            require(db("groups", "list", "--filter", f'displayName eq "{group}"'), f"Falta el grupo {group}.")
    state = folder / "target.json"
    target = {**values, "host": host, "warehouse": a.warehouse_id, "abac": a.abac}
    projects = {p["name"] for p in db("postgres", "list-projects")}
    if a.resume:
        require(state.exists() and json.loads(state.read_text()) == target, "No hay una instalación local compatible.")
    else:
        require(not state.exists(), "Ya existe una instalación local. Usen --resume para continuar.")
        names = {x["name"] for x in db("apps", "list")}
        require(not names.intersection([a.name, agent]) and project not in projects,
                "Ya existe una app o un proyecto con ese nombre. Elijan otro --name.")
        require(not any(x["name"].lower() == a.schema.lower() for x in db("schemas", "list", a.catalog)),
                "El esquema ya existe. Elijan otro --schema para no modificarlo.")
    config = db("bundle", "validate", "--strict", "-t", "prod", cwd=ROOT / "app")
    require(config["resources"]["apps"]["app"]["name"] == a.name, "El bundle apunta a otra aplicación.")
    if a.check:
        print("Configuración válida. No creé recursos. Los permisos de escritura se comprueban al instalar.")
        return

    def sql(statement):
        request = dict(warehouse_id=a.warehouse_id, statement=statement, wait_timeout="45s")
        result = db("api", "post", "/api/2.0/sql/statements", "--json", json.dumps(request))
        deadline = time.monotonic() + 300
        while result["status"]["state"] in ("PENDING", "RUNNING"):
            require(time.monotonic() < deadline, "Consulta pendiente: " + result["statement_id"])
            time.sleep(3)
            result = db("api", "get", "/api/2.0/sql/statements/" + result["statement_id"])
        require(result["status"]["state"] == "SUCCEEDED", str(result["status"]))
        return result.get("result", {}).get("data_array", [])

    def script(name):
        for part in (ROOT / "sql" / name).read_text().split("-- @@"):
            sql(render(part.strip(), values))

    print("1/5 Validando el portal y sus dependencias", flush=True)
    prepare(folder, a, values)
    run("npm", "ci", "--no-audit", "--no-fund", cwd=app)
    run("databricks", "apps", "validate", "-p", a.profile, cwd=app)
    require(sql("SELECT session_user()") == [[owner]], "La identidad del warehouse no coincide.")
    state.write_text(json.dumps(target))
    print("2/5 Preparando almacenamiento y agente", flush=True)
    sql(f"CREATE SCHEMA {'IF NOT EXISTS ' if a.resume else ''}{schema}")
    if project not in projects:
        db("postgres", "create-project", a.name, "--json", json.dumps({"spec": {"display_name": a.name}}))
    branches = db("postgres", "list-branches", project)
    branch = next(b["name"] for b in branches if b["status"].get("default") or b["name"] == branch)
    databases = db("postgres", "list-databases", branch)
    database = next(d["name"] for d in databases if d["status"]["postgres_database"] == "databricks_postgres")
    env.update(BUNDLE_VAR_lakebase_branch=branch, BUNDLE_VAR_lakebase_database=database)
    run("agentbricks", "--profile", a.profile, "deploy", a.name, cwd=folder / "agent")
    db("apps", "get", agent)
    print("3/5 Desplegando el bundle y obteniendo la identidad de la app", flush=True)
    run("databricks", "bundle", "deploy", "-t", "prod", "-p", a.profile, cwd=app)
    sp = db("apps", "get", a.name)["service_principal_client_id"]
    require(re.fullmatch("[a-fA-F0-9-]{36}", sp), "Identificador inesperado de la app.")
    values["APP_SP"] = sp
    print("4/5 Instalando el registro, los filtros y los datos sintéticos", flush=True)
    sql(f"GRANT USE CATALOG ON CATALOG {a.catalog} TO `{sp}`")
    sql(f"GRANT USE SCHEMA ON SCHEMA {schema} TO `{sp}`")
    script("03_profiles.sql")
    script("05_registry_profiles.sql")
    script("01_setup.sql")
    if a.abac:
        script("04_hr_policy.sql")
    else:
        sql(f"ALTER TABLE {schema}.hr_dataset ALTER COLUMN salario SET MASK {schema}.mask_salary")
    for table in ("artifact_registry", "artifact_versions", "audit_log"):
        sql(f"GRANT SELECT, MODIFY ON TABLE {schema}.{table} TO `{sp}`")
    sql(f"GRANT EXECUTE ON FUNCTION {schema}.wizard_role TO `{sp}`")
    run("node", "--import", "tsx", "../scripts/publish_hr.mjs", cwd=app)
    print("5/5 Iniciando el portal", flush=True)
    run("databricks", "bundle", "run", "app", "-t", "prod", "-p", a.profile, cwd=app)
    if a.team:
        for group in GROUPS:
            sql(f"GRANT USE CATALOG ON CATALOG {a.catalog} TO `{group}`")
            sql(f"GRANT USE SCHEMA ON SCHEMA {schema} TO `{group}`")
            sql(f"GRANT EXECUTE ON FUNCTION {schema}.wizard_role TO `{group}`")
            for table in ("artifact_registry", "hr_dataset", "demo_ventas"):
                sql(f"GRANT SELECT ON TABLE {schema}.{table} TO `{group}`")
        permissions = {"access_control_list": [{"group_name": g, "permission_level": "CAN_USE"} for g in GROUPS]}
        db("apps", "update-permissions", a.name, "--json", json.dumps(permissions))
    print("Portal:", db("apps", "get", a.name)["url"])
    print(f"Prueba: crea un tablero con ventas por país y categoría desde {schema}.demo_ventas.")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.CalledProcessError, StopIteration, KeyError, OSError) as error:
        sys.exit(f"Instalación detenida: {error}. Revisen el README antes de reanudar.")
