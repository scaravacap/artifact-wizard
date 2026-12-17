"""Agente de Artifact Wizard: guardrail de alcance + disenador de artefactos HTML.

Grafo LangGraph de dos nodos:

    START -> guardrail --(allowed)--> designer -> END
                       \\--(denied)---> refuse   -> END
    START -> select (mensaje con <seleccion_tablas>) -> END

- guardrail: un modelo pequeno clasifica si la peticion trata de crear o ajustar un artefacto HTML.
  Si no puede validar, falla cerrado.
- designer: el modelo grande, con el system prompt de Web UI designer, devuelve el artefacto en un
  formato con etiquetas (<title>, <query>, <html>) que la app sabe parsear.
- refuse: respuesta fija, sin llamar al modelo grande.
- select: elige, de una lista de tablas candidatas (ya filtradas por los permisos del usuario), las que
  hacen falta para lo que la persona describio. Responde solo un JSON; la app valida que los nombres
  esten entre las candidatas.

En modo <descubrimiento> el guardrail decide si pedir genie_ask. La app ejecuta esa herramienta
con la identidad del usuario. El agente no recibe credenciales ni resultados de las consultas.
"""

import json
import os
import re
from collections.abc import AsyncGenerator, Callable
from functools import lru_cache
from typing import Any

from databricks.sdk import WorkspaceClient
from databricks_langchain import ChatDatabricks
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langgraph.graph import END, START, MessagesState, StateGraph

from agent.prompts import (
    DISCOVERY_INSTRUCTIONS,
    GUARDRAIL_FAILED_MESSAGE,
    GUARDRAIL_PROMPT,
    REFUSAL_MESSAGE,
    SELECTOR_PROMPT,
    SYSTEM_PROMPT,
)
from databricks_agentkit import workspace_client, workspace_headers
from databricks_agentkit.langgraph import (
    checkpointer,
    configure_tracing,
    start_trace,
    thread_config,
)
from databricks_agentkit.langgraph.messages import gateway_messages
from databricks_agentkit.langgraph.session_store import (
    invocation_id_from_metadata,
    invocation_metadata,
)
from databricks_agentkit.runtime.tool_manifest import resolve_model_service

# Modelos servidos por el AI Gateway de Unity Catalog (esquema system.ai).
# DESIGNER_MODEL puede cambiarse sin tocar codigo con `agentbricks experimental models bind`.
# El disenador es GPT Astra 6.3 (acepta imagenes adjuntas). El guardrail y el selector de tablas son
# clasificadores cortos: se quedan en un modelo pequeno (GUARDRAIL_MODEL).
DESIGNER_MODEL = resolve_model_service() or os.getenv("DESIGNER_MODEL", "system.ai.gpt-6-3-astra")
GUARDRAIL_MODEL = os.getenv("GUARDRAIL_MODEL", "system.ai.claude-haiku-5-5")
# Alias que lee la UI de chat de la plantilla.
MODEL = DESIGNER_MODEL

_PETICION = re.compile(r"<peticion>(.*?)</peticion>", re.DOTALL)
SELECTION_TAG = "<seleccion_tablas>"


class WizardState(MessagesState):
    allowed: bool
    refusal: str
    discovery: str | None


class _RoutedChatDatabricks(ChatDatabricks):
    """Forward account-host workspace routing to the underlying OpenAI clients."""

    def _get_client_kwargs(self) -> dict[str, Any]:
        kwargs = super()._get_client_kwargs()
        if headers := workspace_headers():
            kwargs["default_headers"] = headers
        return kwargs

    def _prepare_inputs(self, messages: list[Any], *args: Any, **kwargs: Any) -> dict[str, Any]:
        # Send Claude 5.x reasoning (and its signature) back to the model on the next turn.
        return super()._prepare_inputs(gateway_messages(messages), *args, **kwargs)


@lru_cache(maxsize=1)
def _app_workspace_client() -> WorkspaceClient:
    """The App's own client, shared across turns (auth resolution blocks on the network)."""
    return workspace_client()


def configure() -> None:
    """Wire up global state; call once at server startup (not at import)."""
    _check_databricks_auth()
    configure_tracing()


def _check_databricks_auth() -> None:
    """Fail fast at startup with a clear message if Databricks auth isn't configured."""
    try:
        _app_workspace_client()
    except Exception as e:
        profile = os.getenv("DATABRICKS_CONFIG_PROFILE")
        target = (
            f"profile {profile!r}" if profile else "the DEFAULT profile / DATABRICKS_HOST+TOKEN"
        )
        raise RuntimeError(
            f"Databricks auth is not configured - the agent can't call the model. Tried {target}.\n"
            "Fix one of:\n"
            "  • set DATABRICKS_CONFIG_PROFILE in .env to a profile from `databricks auth profiles`, or\n"
            "  • run `databricks auth login --profile <name>` to create one, or\n"
            "  • set DATABRICKS_HOST and DATABRICKS_TOKEN in .env.\n"
            f"(underlying error: {e})"
        ) from e


# --------------------------------------------------------------------------------------------
# Helpers puros (se prueban sin modelo)
# --------------------------------------------------------------------------------------------


def _text(content: Any) -> str:
    """Texto plano de un contenido de mensaje (cadena o lista de bloques)."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("type") == "text":
                parts.append(block.get("text", ""))
        return "".join(parts)
    return ""


def user_requests(messages: list[BaseMessage], limit: int = 3) -> list[str]:
    """Las ultimas peticiones del usuario, sin los bloques de contexto que agrega la app.

    La app envuelve lo que escribio la persona en <peticion>...</peticion>; los bloques
    <contexto_datos> y <artefacto_actual> (que pueden traer texto no confiable, como comentarios de
    columnas) quedan fuera de lo que ve el guardrail.
    """
    out: list[str] = []
    for m in messages:
        if isinstance(m, HumanMessage) or getattr(m, "type", "") == "human":
            raw = _text(m.content)
            found = _PETICION.search(raw)
            out.append((found.group(1) if found else raw).strip())
    return out[-limit:]


def has_current_artifact(messages: list[BaseMessage]) -> bool:
    return any(
        "<artefacto_actual>" in _text(m.content)
        for m in messages
        if getattr(m, "type", "") == "human"
    )


def is_selection_request(messages: list[BaseMessage]) -> bool:
    """True si el ultimo mensaje del usuario pide elegir tablas (no disenar)."""
    for m in reversed(messages):
        if getattr(m, "type", "") == "human":
            return _text(m.content).startswith(SELECTION_TAG)
    return False


def _guardrail_json(raw: str) -> dict:
    match = re.search(r"\{.*\}", raw, flags=re.DOTALL)
    if not match:
        return {}
    try:
        return json.loads(match.group(0))
    except json.JSONDecodeError:
        return {}


def parse_verdict(raw: str) -> bool | None:
    """True/False si el guardrail respondio un JSON con allowed booleano; None si no se entiende."""
    allowed = _guardrail_json(raw).get("allowed")
    return allowed if isinstance(allowed, bool) else None


# --------------------------------------------------------------------------------------------
# Grafo
# --------------------------------------------------------------------------------------------


def build_graph(designer: Any, guardrail_llm: Any, saver: Any = None, selector_llm: Any = None):
    selector_llm = selector_llm or guardrail_llm

    async def guardrail(state: WizardState) -> dict:
        requests = user_requests(state["messages"])
        if not requests or not requests[-1]:
            return {"allowed": False, "refusal": REFUSAL_MESSAGE}
        discovery = _text(state["messages"][-1].content).startswith("<descubrimiento>")
        history = "\n".join(f"- {r[:1500]}" for r in requests[:-1]) or "(ninguna)"
        note = (
            "Ya existe un artefacto actual en la conversacion."
            if has_current_artifact(state["messages"])
            else "Todavia no hay artefacto en la conversacion."
        )
        prompt = (
            f"{note}\n\nPeticiones anteriores del usuario:\n{history}\n\n"
            f"ULTIMO mensaje del usuario:\n{requests[-1][:4000]}"
        )
        try:
            instructions = GUARDRAIL_PROMPT + (DISCOVERY_INSTRUCTIONS if discovery else "")
            resp = await guardrail_llm.ainvoke(
                [SystemMessage(content=instructions), HumanMessage(content=prompt)]
            )
            raw = _text(resp.content)
            verdict = parse_verdict(raw)
            if verdict and discovery:
                topic = _guardrail_json(raw)["tema"]
                if topic is not None and (not isinstance(topic, str) or not topic.strip()):
                    raise ValueError("Tema invalido")
                plan = {"tool": "genie_ask", "topic": topic[:180]} if topic else {"tool": "reuse"}
                return {"allowed": True, "discovery": json.dumps(plan, ensure_ascii=False)}
        except Exception:  # noqa: BLE001 - falla cerrado ante cualquier error del modelo
            verdict = None
        if verdict is True:
            return {"allowed": True, "refusal": "", "discovery": None}
        if verdict is False:
            return {"allowed": False, "refusal": REFUSAL_MESSAGE}
        return {"allowed": False, "refusal": GUARDRAIL_FAILED_MESSAGE}

    async def refuse(state: WizardState) -> dict:
        return {"messages": [AIMessage(content=state.get("refusal") or REFUSAL_MESSAGE)]}

    async def discovery_plan(state: WizardState) -> dict:
        return {"messages": [AIMessage(content=state["discovery"])]}

    def after_guardrail(state: WizardState) -> str:
        if not state.get("allowed"):
            return "refuse"
        return "discover" if state.get("discovery") else "design"

    async def design(state: WizardState) -> dict:
        resp = await designer.ainvoke([SystemMessage(content=SYSTEM_PROMPT), *state["messages"]])
        return {"messages": [resp]}

    async def select(state: WizardState) -> dict:
        last = next(m for m in reversed(state["messages"]) if getattr(m, "type", "") == "human")
        resp = await selector_llm.ainvoke(
            [SystemMessage(content=SELECTOR_PROMPT), HumanMessage(content=_text(last.content))]
        )
        return {"messages": [AIMessage(content=_text(resp.content))]}

    graph = StateGraph(WizardState)
    graph.add_node("select", select)
    graph.add_node("guardrail", guardrail)
    graph.add_node("discover", discovery_plan)
    graph.add_node("design", design)
    graph.add_node("refuse", refuse)
    graph.add_conditional_edges(
        START,
        lambda s: "select" if is_selection_request(s["messages"]) else "guardrail",
        ["select", "guardrail"],
    )
    graph.add_edge("select", END)
    graph.add_conditional_edges("guardrail", after_guardrail, ["design", "discover", "refuse"])
    graph.add_edge("discover", END)
    graph.add_edge("design", END)
    graph.add_edge("refuse", END)
    return graph.compile(checkpointer=saver)


async def create_agent_graph(
    actor: str,
    model: str | None = None,
    *,
    workspace_client_for: Callable[[str], WorkspaceClient] | None = None,
):
    """Construye el grafo. `actor` y `workspace_client_for` se conservan por el contrato del runtime."""
    client = _app_workspace_client()
    designer = _RoutedChatDatabricks(
        endpoint=model or DESIGNER_MODEL,
        workspace_client=client,
        use_ai_gateway=True,
        max_tokens=int(os.getenv("DESIGNER_MAX_TOKENS", "24000")),
    )
    guardrail_llm = _RoutedChatDatabricks(
        endpoint=GUARDRAIL_MODEL,
        workspace_client=client,
        use_ai_gateway=True,
        # Haiku cuenta razonamiento y salida en el mismo límite. Con 200 truncaba el JSON.
        max_tokens=1536,
        disable_streaming=True,  # que el JSON del clasificador no salga como deltas hacia el cliente
    )
    selector_llm = _RoutedChatDatabricks(
        endpoint=GUARDRAIL_MODEL,
        workspace_client=client,
        use_ai_gateway=True,
        max_tokens=600,
        disable_streaming=True,
    )
    return build_graph(designer, guardrail_llm, checkpointer(), selector_llm)


async def recovery_input(
    agent_input: Any,
    *,
    session_id: str,
    actor: str,
    invocation_id: str,
) -> Any:
    """Return the input that should be passed to ``run_agent`` after worker loss."""
    checkpoint = await checkpointer().aget_tuple(thread_config(session_id, actor))
    current_invocation_checkpointed = bool(
        checkpoint and invocation_id_from_metadata(checkpoint.metadata) == invocation_id
    )
    return None if current_invocation_checkpointed else agent_input


async def run_agent(
    agent_input: Any,
    *,
    session_id: str,
    actor: str | None = None,
    model: str | None = None,
    invocation_id: str | None = None,
    workspace_client_for: Callable[[str], WorkspaceClient] | None = None,
    graph: Any = None,
) -> AsyncGenerator[Any, None]:
    """Run the agent and yield native LangGraph stream events."""
    actor = actor or session_id
    if graph is None:
        graph = await create_agent_graph(actor, model, workspace_client_for=workspace_client_for)
    config = thread_config(session_id, actor)
    if invocation_id:
        config["metadata"] = invocation_metadata(invocation_id)

    last_update: Any = None
    with start_trace(name="invoke", inputs=agent_input, session_id=session_id) as span:
        async for event in graph.astream(
            input=agent_input,
            config=config,
            stream_mode=["updates", "messages"],
            durability="sync",
        ):
            if event[0] == "updates":
                last_update = event[1]
            yield event
        if span is not None and last_update is not None:
            span.set_outputs(last_update)
