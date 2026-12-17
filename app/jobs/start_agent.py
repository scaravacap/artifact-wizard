# Databricks notebook source
"""Arranque bajo demanda. El destino es fijo y no admite parámetros de la aplicación."""
from databricks.sdk import WorkspaceClient
from databricks.sdk.service.apps import ComputeState

w = WorkspaceClient()
name = "agent-bricks-artifact-agent"
if w.apps.get(name).compute_status.state == ComputeState.STOPPED:
    w.apps.start(name).result()
