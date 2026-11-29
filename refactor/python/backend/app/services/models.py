"""Single-connection authorization, atomic credentials and transient check snapshots."""

import sqlite3
import uuid
from contextlib import contextmanager
from datetime import datetime
from urllib.parse import urlsplit

from pydantic import ValidationError

from app.api.schemas.models import (
    CreateModelRequest,
    TestModelRequest,
    metadata_outside_scope,
    project_model,
    validate_base_url,
)
from app.core.database import connect_auth_database
from app.core.model_credentials import decrypt_api_key, encrypt_api_key, validate_api_key
from app.core.model_settings import load_model_settings
from app.core.security import decode_token, timestamp
from app.domain.auth import AuthFailure
from app.domain.models import (
    MAX_DATABASE_MODELS,
    MAX_MODELS,
    ModelFailure,
    invalid,
    storage_failure,
    unsupported_configuration,
)
from app.integrations.model_providers import validate_combination
from app.repositories import models as repository


def project_rows(connection, rows, tenant_id, can_manage):
    # Evaluate types across the entire batch before raising any scope failure.
    outside = {row["id"]: metadata_outside_scope(row) for row in rows}
    flags = repository.load_safe_parameters(connection, tenant_id, [row["id"] for row in rows],
                                            can_manage=can_manage,
                                            supported_ids=[key for key, value in outside.items() if not value])
    if len(flags) != len(rows) or any(not value["parameters_valid"] for value in flags.values()):
        raise storage_failure()
    if any(outside.values()) or any(not value["parameters_supported"] for value in flags.values()):
        raise unsupported_configuration()
    return [project_model({**row, **flags[row["id"]]}, can_manage) for row in rows]


class ModelService:
    def __init__(self, auth_service, model_settings=None):
        self.auth = auth_service
        self.model_settings = model_settings if model_settings is not None else load_model_settings()

    @staticmethod
    def require_manager(identity):
        if identity.memberships[0]["role"] not in ("owner", "admin"):
            raise ModelFailure(403, 1002, "Model operation is not permitted")

    @staticmethod
    def actor(identity):
        return {"actor_id": identity.user["id"], "tenant_id": identity.tenant["id"]}

    @staticmethod
    def authorized_row(connection, tenant_id, model_id):
        if type(model_id) is not str or not 1 <= len(model_id) <= 64:
            raise ModelFailure(404, 1003, "Model not found")
        row = repository.read_authorized_model(connection, tenant_id, model_id)
        return project_rows(connection, [row], tenant_id, True)[0]

    @contextmanager
    def operation(self, raw, tenant_id, write=False):
        try:
            self.auth.require_available()
            decode_token(raw, self.auth.secret, "access")
            with connect_auth_database(self.auth.settings) as connection:
                connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                try:
                    identity = self.auth.current_identity_in_connection(connection, raw, tenant_id)
                    yield connection, identity
                finally:
                    if connection.in_transaction:
                        connection.rollback()
        except AuthFailure as exc:
            if exc.code in (1007, 1008):
                raise ModelFailure(500 if exc.code == 1007 else 503, exc.code,
                                   "Model storage failure" if exc.code == 1007 else
                                   "Model service unavailable") from None
            raise
        except sqlite3.Error as exc:
            if getattr(exc, "sqlite_errorcode", None) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED,
                                                         sqlite3.SQLITE_CANTOPEN):
                raise ModelFailure(503, 1008, "Model service unavailable") from None
            raise storage_failure() from None

    def create(self, payload, raw, tenant_id=None):
        with self.operation(raw, tenant_id, write=True) as (connection, identity):
            self.require_manager(identity)
            # Direct callers share route validation without exposing Pydantic input/ctx.
            try:
                payload = CreateModelRequest.model_validate(
                    payload.model_dump() if isinstance(payload, CreateModelRequest) else payload)
            except ValidationError:
                raise invalid() from None
            validate_combination(payload.parameters.provider, payload.type)
            current_tenant = identity.tenant["id"]
            ids = repository.probe_database_capacity(connection)
            rows = repository.list_model_metadata(connection, ids, current_tenant)
            if len(rows) > MAX_MODELS:
                raise ModelFailure(503, 1008, "Model list exceeds supported capacity")
            if len(ids) >= MAX_DATABASE_MODELS:
                raise invalid("Model database capacity reached")
            if len(rows) >= MAX_MODELS:
                raise invalid("Model limit reached")
            model_id, now = str(uuid.uuid4()), timestamp()
            api_key = payload.parameters.api_key
            encrypted = encrypt_api_key(api_key, self.model_settings) if api_key else ""
            repository.insert_model(connection, payload, current_tenant, model_id, now, encrypted)
            row = repository.read_model(connection, current_tenant, model_id)
            data = project_rows(connection, [row], current_tenant, True)[0]
            connection.commit()
            return data

    def list(self, raw, tenant_id=None):
        with self.operation(raw, tenant_id) as (connection, identity):
            current_tenant = identity.tenant["id"]
            ids = repository.probe_database_capacity(connection)
            rows = repository.list_model_metadata(connection, ids, current_tenant)
            if len(rows) > MAX_MODELS:
                raise ModelFailure(503, 1008, "Model list exceeds supported capacity")
            items = project_rows(connection, rows, current_tenant,
                                 identity.memberships[0]["role"] in ("owner", "admin"))
            items.sort(key=lambda item: (datetime.fromisoformat(item["created_at"]), item["id"]), reverse=True)
            return items

    def authorize_check(self, raw, tenant_id=None):
        with self.operation(raw, tenant_id) as (_, identity):
            self.require_manager(identity)
            return self.actor(identity)

    def credential_status(self, model_id, raw, tenant_id=None):
        with self.operation(raw, tenant_id) as (connection, identity):
            self.require_manager(identity)
            model = self.authorized_row(connection, identity.tenant["id"], model_id)
            return {"fields": model["credentials"]}

    def put_credentials(self, model_id, payload, raw, tenant_id=None):
        with self.operation(raw, tenant_id, write=True) as (connection, identity):
            self.require_manager(identity)
            current_tenant = identity.tenant["id"]
            model = self.authorized_row(connection, current_tenant, model_id)
            if (type(payload) is not dict or set(payload) - {"api_key", "app_secret"} or
                    any(type(value) is not str for value in payload.values()) or
                    payload.get("app_secret", "")):
                raise invalid()
            if not payload:
                return {"fields": model["credentials"]}
            now = timestamp()
            if "api_key" in payload:
                value = payload["api_key"]
                encrypted = encrypt_api_key(value, self.model_settings) if value else ""
                repository.patch_credential(connection, current_tenant, model_id, "api_key", encrypted, now)
            if "app_secret" in payload:
                repository.patch_credential(connection, current_tenant, model_id, "app_secret", "", now)
            model = self.authorized_row(connection, current_tenant, model_id)
            connection.commit()
            return {"fields": model["credentials"]}

    def clear_credential(self, model_id, field, raw, tenant_id=None):
        with self.operation(raw, tenant_id, write=True) as (connection, identity):
            self.require_manager(identity)
            current_tenant = identity.tenant["id"]
            self.authorized_row(connection, current_tenant, model_id)
            if field not in ("api_key", "app_secret"):
                raise invalid("Invalid credential field")
            repository.patch_credential(connection, current_tenant, model_id, field, "", timestamp())
            connection.commit()

    def load_check_snapshot(self, payload, raw, tenant_id=None, model_type="KnowledgeQA"):
        with self.operation(raw, tenant_id) as (connection, identity):
            self.require_manager(identity)
            try:
                payload = TestModelRequest.model_validate(payload).model_dump()
            except ValidationError:
                raise invalid() from None
            provider = payload["provider"]
            validate_combination(provider, model_type)
            model_id = payload.get("modelId") or None
            model = (self.authorized_row(connection, identity.tenant["id"], model_id)
                     if model_id is not None else None)
            api_key = payload.get("apiKey", "")
            if api_key:
                validate_api_key(api_key)
            elif model is not None:
                if (model["parameters"]["provider"] != provider or model["type"] != model_type or
                        model["name"] != payload["modelName"] or
                        canonical_base_url(model["parameters"]["base_url"]) !=
                        canonical_base_url(payload["baseUrl"])):
                    raise invalid("已存凭据仅可检测完全匹配的模型配置")
                stored = repository.load_credential_for_use(connection, identity.tenant["id"], model_id)
                api_key = decrypt_api_key(stored, self.model_settings)
            if not api_key and provider != "generic":
                raise invalid("请先配置检测所需的密钥")
            return {**self.actor(identity), "model_id": model_id, "provider": provider,
                    "model_type": model_type, "model_name": payload["modelName"],
                    "base_url": payload["baseUrl"], "api_key": api_key}


def canonical_base_url(value):
    """Allow only a trailing slash and default-port spelling to differ for stored key use."""
    validate_base_url(value)
    parts = urlsplit(value)
    port = parts.port or (443 if parts.scheme == "https" else 80)
    path = parts.path.removesuffix("/")
    return parts.scheme, parts.hostname, port, path
