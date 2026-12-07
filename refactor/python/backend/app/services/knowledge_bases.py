"""Single-connection knowledge-base authorization, snapshots and durable creation."""

import logging
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime

from app.api.schemas.knowledge_bases import project_knowledge_base, project_knowledge_base_detail
from app.api.schemas.models import metadata_outside_scope
from app.core.database import connect_auth_database
from app.core.security import decode_token, timestamp
from app.domain.auth import AuthFailure
from app.domain.knowledge_bases import (
    GO_WHITESPACE,
    MAX_KNOWLEDGE_BASES,
    SUPPORTED_STORAGE,
    KnowledgeBaseFailure,
    invalid,
    not_found,
    storage_failure,
    unsupported_configuration,
)
from app.domain.models import MAX_MODELS, ModelFailure
from app.repositories import knowledge_bases as repository
from app.repositories import models as model_repository

logger = logging.getLogger(__name__)


def allowed_storage_providers():
    raw = os.environ.get("STORAGE_ALLOW_LIST", "").strip(GO_WHITESPACE)
    if not raw:
        return set(SUPPORTED_STORAGE)
    return {part.strip(GO_WHITESPACE).lower() for part in re.split(r"[,;|\n\t ]+", raw)} & set(SUPPORTED_STORAGE)


def resolve_storage_binding(connection, tenant_id):
    metadata = repository.load_storage_metadata(connection, tenant_id)
    allowed = allowed_storage_providers()
    default_provider = (metadata["default_provider"] or "").strip(GO_WHITESPACE).lower()
    provider = (default_provider if default_provider in allowed else
                next((item for item in SUPPORTED_STORAGE if item in allowed), ""))
    backend_id = metadata["default_storage_backend_id"]
    backend = None
    if backend_id:
        backend = repository.find_storage_backend(connection, tenant_id, backend_id=backend_id)
        if backend is None:
            raise invalid("storage backend is unavailable")
    elif provider:
        backend = repository.find_storage_backend(connection, tenant_id, provider=provider)
    if backend is not None:
        if (backend["status"] != "active" or backend["deleted_at"] is not None or
                backend["provider"] not in allowed or backend["tenant_id"] != tenant_id):
            raise invalid("storage backend is unavailable")
        provider, backend_id = backend["provider"], backend["id"]
    return provider, backend_id or None


def record_activity_best_effort(connection, identity, kb):
    """The business transaction has committed; an audit failure must never reverse success."""
    try:
        repository.insert_activity(connection, identity, kb)
    except Exception:  # noqa: BLE001 - post-commit audit must never turn a committed write into failure.
        # No exception text, SQL, body or identity data in logs. Never retry the creation.
        logger.warning("knowledge_base_audit_failure category=storage")


def record_update_activity_best_effort(settings, identity, kb, changed_fields):
    """Audit independently after commit; never reverse or retry a successful update."""
    try:
        with connect_auth_database(settings) as connection:
            repository.insert_update_activity(connection, identity, kb, changed_fields)
    except Exception:  # noqa: BLE001 - a post-commit audit must never reverse business success.
        logger.warning("knowledge_base_update_audit_failure category=storage")


def record_delete_activity_best_effort(settings, identity, kb, now):
    """Use a separate post-commit connection; never reverse or retry a successful deletion."""
    try:
        with connect_auth_database(settings) as connection:
            repository.insert_delete_activity(connection, identity, kb, now)
    except Exception:  # noqa: BLE001 - a post-commit audit must never reverse business success.
        logger.warning("knowledge_base_delete_audit_failure category=storage")


def classify_binding_model(row, flags):
    """Classify metadata and in-database flags without projecting parameters or addresses."""
    outside = metadata_outside_scope(row)
    if flags is None or not flags["parameters_valid"]:
        raise storage_failure()
    return not outside and bool(flags["parameters_supported"])


def validate_model_bindings(connection, tenant_id, payload):
    """Reauthorize only explicitly supplied nonempty bindings inside the caller's write lock."""
    try:
        for field, purpose in (("embedding_model_id", "Embedding"), ("summary_model_id", "KnowledgeQA")):
            if field not in payload.model_fields_set or not getattr(payload, field):
                continue
            model_id = getattr(payload, field)
            row = model_repository.read_authorized_model(connection, tenant_id, model_id)
            flags = model_repository.load_safe_parameters(connection, tenant_id, [model_id], can_manage=False)
            supported = classify_binding_model(row, flags.get(model_id))
            if row["type"] != purpose:
                raise invalid("Knowledge base model type does not match purpose")
            if not supported:
                raise KnowledgeBaseFailure(503, 1008,
                                           "Knowledge base model configuration is outside supported scope")
    except ModelFailure as exc:
        if exc.status == 404:
            raise KnowledgeBaseFailure(404, 1003, "Knowledge base model not found") from None
        raise storage_failure() from None


def load_model_bindings(connection, tenant_id, rows):
    """Enrich at most 100 resources in batches of 100 unique authorized model identifiers."""
    if len(rows) > MAX_KNOWLEDGE_BASES:
        raise storage_failure()
    ids = list(dict.fromkeys(row[field] for row in rows
                            for field in ("embedding_model_id", "summary_model_id") if row[field]))
    models = {}
    try:
        for start in range(0, len(ids), MAX_MODELS):
            batch = ids[start:start + MAX_MODELS]
            metadata = repository.load_authorized_model_metadata(connection, tenant_id, batch)
            flags = model_repository.load_safe_parameters(
                connection, tenant_id, [row["id"] for row in metadata], can_manage=False)
            for row in metadata:
                if classify_binding_model(row, flags.get(row["id"])):
                    models[row["id"]] = {key: row[key] for key in ("id", "name", "display_name", "type", "status")}
    except ModelFailure:
        raise storage_failure() from None
    result = {}
    for row in rows:
        bindings = {}
        for key, field, purpose in (("embedding", "embedding_model_id", "Embedding"),
                                    ("summary", "summary_model_id", "KnowledgeQA")):
            model_id = row[field]
            model = models.get(model_id)
            if model is not None and model["type"] != purpose:
                model = None
            bindings[key] = {"configured": bool(model_id),
                             "status": ("unconfigured" if not model_id else
                                        "configured_unchecked" if model else "unavailable"), "model": model}
        result[row["id"]] = bindings
    return result


class KnowledgeBaseService:
    def __init__(self, auth_service):
        self.auth = auth_service

    @contextmanager
    def operation(self, raw, tenant_id, *, write=False):
        try:
            self.auth.require_available()
            decode_token(raw, self.auth.secret, "access")
            with connect_auth_database(self.auth.settings) as connection:
                connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                try:
                    identity = self.auth.current_identity_in_connection(connection, raw, tenant_id)
                    yield connection, identity
                except BaseException:
                    connection.rollback()
                    raise
                finally:
                    if connection.in_transaction:
                        connection.rollback()
        except AuthFailure as exc:
            if exc.code in (1007, 1008):
                message = ("Knowledge base storage failure" if exc.code == 1007 else
                           "Knowledge base service unavailable")
                raise KnowledgeBaseFailure(exc.status, exc.code, message) from None
            raise
        except sqlite3.Error:
            # Normally normalized by connect_auth_database, retained for injected adapters.
            raise KnowledgeBaseFailure(500, 1007, "Knowledge base storage failure") from None

    def create(self, payload, raw, tenant_id=None):
        with self.operation(raw, tenant_id, write=True) as (connection, identity):
            if identity.memberships[0]["role"] not in ("owner", "admin", "contributor"):
                raise KnowledgeBaseFailure(403, 1002, "Knowledge base creation is not permitted")
            if len(repository.probe_capacity(connection, identity.tenant["id"])) >= MAX_KNOWLEDGE_BASES:
                raise invalid("Knowledge base limit reached")
            validate_model_bindings(connection, identity.tenant["id"], payload)
            provider, backend_id = resolve_storage_binding(connection, identity.tenant["id"])
            kb_id, now = str(uuid.uuid4()), timestamp()
            repository.insert_knowledge_base(connection, payload, identity, kb_id, now, provider, backend_id)
            row = repository.read_knowledge_base(connection, identity.tenant["id"], kb_id)
            projected = project_knowledge_base(row)
            projected["model_bindings"] = load_model_bindings(connection, identity.tenant["id"], [row])[row["id"]]
            connection.commit()
            record_activity_best_effort(connection, identity, row)
            return projected

    def get(self, raw: str, tenant_id: int | None, kb_id: str) -> dict:
        """Authorize, read and enrich one resource in the same read-only snapshot."""
        with self.operation(raw, tenant_id) as (connection, identity):
            row = repository.find_visible_knowledge_base(connection, identity.tenant["id"], kb_id)
            if row is None:
                raise not_found()
            metadata = repository.load_list_metadata(
                connection, identity.tenant["id"], identity.user["id"], [row])
            projected = project_knowledge_base_detail(row, metadata[row["id"]])
            projected["model_bindings"] = load_model_bindings(connection, identity.tenant["id"], [row])[row["id"]]
            return projected

    def patch(self, payload, raw: str, tenant_id: int | None, kb_id: str) -> dict:
        """Authorize and update basic fields, then project a real readback before commit."""
        with self.operation(raw, tenant_id, write=True) as (connection, identity):
            trusted_tenant = identity.tenant["id"]
            row = repository.find_visible_knowledge_base(connection, trusted_tenant, kb_id)
            if row is None:
                raise not_found()
            role = next((member["role"] for member in identity.memberships
                         if member["tenant_id"] == trusted_tenant), None)
            if not (role in ("owner", "admin") or
                    (role == "contributor" and row["creator_id"] and row["creator_id"] == identity.user["id"])):
                raise KnowledgeBaseFailure(403, 1002, "Knowledge base update is not permitted")
            # Classify persisted data before any write, without repairing/defaulting stored configs.
            previous = project_knowledge_base(row)
            validate_model_bindings(connection, trusted_tenant, payload)
            repository.update_knowledge_base_basics(connection, trusted_tenant, kb_id, payload, timestamp())
            updated = repository.read_knowledge_base(connection, trusted_tenant, kb_id)
            metadata = repository.load_list_metadata(connection, trusted_tenant, identity.user["id"], [updated])
            projected = project_knowledge_base_detail(updated, metadata[updated["id"]])
            projected["model_bindings"] = load_model_bindings(connection, trusted_tenant, [updated])[updated["id"]]
            changed_fields = [field for field in ("name", "description", "embedding_model_id", "summary_model_id")
                              if field in payload.model_fields_set and previous[field] != projected[field]]
            connection.commit()
        record_update_activity_best_effort(self.auth.settings, identity, updated, changed_fields)
        return projected

    def delete(self, raw: str, tenant_id: int | None, kb_id: str) -> None:
        """Prove safety under one write lock and change only the visible subject's deletion time."""
        with self.operation(raw, tenant_id, write=True) as (connection, identity):
            trusted_tenant = identity.tenant["id"]
            repository.check_delete_subject_key(connection)
            row = repository.find_deletable_knowledge_base(connection, trusted_tenant, kb_id)
            if row is None:
                raise not_found()
            role = next((member["role"] for member in identity.memberships
                         if member["tenant_id"] == trusted_tenant), None)
            if role not in ("owner", "admin"):
                raise KnowledgeBaseFailure(403, 1002, "Knowledge base deletion is not permitted")
            project_knowledge_base(row)
            if row["embedding_model_id"] or row["summary_model_id"]:
                raise unsupported_configuration()
            repository.check_delete_capability(connection)
            repository.assert_deletable_empty(connection, trusted_tenant, kb_id)
            now = timestamp()
            repository.soft_delete_knowledge_base(connection, trusted_tenant, kb_id, now)
            connection.commit()
        record_delete_activity_best_effort(self.auth.settings, identity, row, now)

    def list(self, raw, tenant_id=None, creator=""):
        with self.operation(raw, tenant_id) as (connection, identity):
            if len(repository.probe_capacity(connection, identity.tenant["id"])) > MAX_KNOWLEDGE_BASES:
                raise KnowledgeBaseFailure(503, 1008, "Knowledge base list exceeds supported capacity")
            rows = repository.list_knowledge_bases(connection, identity.tenant["id"], identity.user["id"], creator)
            metadata = repository.load_list_metadata(connection, identity.tenant["id"], identity.user["id"], rows)
            items = [project_knowledge_base(row, metadata[row["id"]]) for row in rows]
            bindings = load_model_bindings(connection, identity.tenant["id"], rows)
            for item in items:
                item["model_bindings"] = bindings[item["id"]]
            items.sort(key=lambda item: (item["is_pinned"],
                                         datetime.fromisoformat(item["pinned_at"]).timestamp()
                                         if item["pinned_at"] else float("-inf"),
                                         datetime.fromisoformat(item["created_at"]).timestamp(), item["id"]),
                       reverse=True)
            return items
