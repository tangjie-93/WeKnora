"""Strict model inputs and projections that never return credential values."""

import ipaddress
import re
import unicodedata
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.domain.models import MODEL_TYPES, ModelFailure, invalid, storage_failure, unsupported_configuration

ProviderID = Literal["openai", "deepseek", "aliyun", "siliconflow", "generic"]
ModelType = Literal["KnowledgeQA", "Embedding", "Rerank"]
CheckReason = Literal[
    "ok", "auth_failed", "permission_denied", "model_or_protocol_unsupported",
    "timeout", "rate_limited", "upstream_unavailable", "invalid_response",
]

NAME_PATTERN = r"[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}"
ZERO_EMBEDDING = {"dimension": 0, "truncate_prompt_tokens": 0, "supports_dimension_override": False}


def validate_base_url(value):
    """Validate syntax locally; never resolve or contact the supplied host."""
    if (type(value) is not str or not 1 <= len(value) <= 2048 or not value.isascii() or
            any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value) or
            any(char in value for char in "\\%@?#")):
        raise invalid()
    match = re.fullmatch(r"https?://(\[[^\]]+\]|[^/:]+)(?::([0-9]+))?(/.*)?", value)
    if not match:
        raise invalid()
    host, port, path = match.groups()
    if port is not None and not 1 <= int(port) <= 65535:
        raise invalid()
    try:
        if host.startswith("["):
            ipaddress.IPv6Address(host[1:-1])
        elif re.fullmatch(r"[0-9.]+", host):
            ipaddress.IPv4Address(host)
        elif (len(host) > 253 or any(not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part)
                                     for part in host.split("."))):
            raise ValueError
    except ValueError:
        raise invalid() from None
    if path and (not re.fullmatch(r"/[A-Za-z0-9_./~\-]*", path) or "//" in path or
                 any(part in (".", "..") for part in path.split("/"))):
        raise invalid()
    return value


def validate_api_key(value):
    """Allow empty clearing values, never ciphertext, masks or header control bytes."""
    if (type(value) is not str or len(value) > 4096 or
            any(not 33 <= ord(char) <= 126 for char in value) or
            value.lower().startswith("enc:") or "*" in value or
            value.lower() in ("[redacted]", "<redacted>", "redacted")):
        raise invalid()
    return value


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class ModelParametersRequest(StrictModel):
    base_url: str = Field(min_length=1, max_length=2048)
    provider: ProviderID = "generic"
    api_key: str = Field(default="", max_length=4096, repr=False)

    @field_validator("api_key")
    @classmethod
    def check_api_key(cls, value):
        return validate_api_key(value)

    @field_validator("base_url")
    @classmethod
    def check_url(cls, value):
        return validate_base_url(value)


class CreateModelRequest(StrictModel):
    name: str = Field(min_length=1, max_length=255, pattern=f"^{NAME_PATTERN}$")
    display_name: str = Field(default="", max_length=255)
    description: str = Field(default="", max_length=4000)
    type: Literal["KnowledgeQA", "Embedding", "Rerank"]
    source: Literal["remote"]
    parameters: ModelParametersRequest

    @field_validator("name")
    @classmethod
    def check_name(cls, value):
        if not re.fullmatch(NAME_PATTERN, value):
            raise invalid()
        return value

    @field_validator("display_name", "description")
    @classmethod
    def check_text(cls, value, info):
        if ((info.field_name == "display_name" and value != value.strip()) or
                any(unicodedata.category(char).startswith("C") and
                    not (info.field_name == "description" and char in "\n\t") for char in value)):
            raise invalid()
        return value


class ModelEmbeddingResponse(StrictModel):
    dimension: Literal[0]
    truncate_prompt_tokens: Literal[0]
    supports_dimension_override: Literal[False]


class ModelParametersResponse(StrictModel):
    base_url: str = Field(max_length=2048)
    interface_type: Literal[""]
    embedding_parameters: ModelEmbeddingResponse
    parameter_size: Literal[""]
    provider: ProviderID
    supports_vision: Literal[False]


class ModelCredentialResponse(StrictModel):
    configured: bool


class UnsupportedCredentialResponse(StrictModel):
    configured: Literal[False]


class ModelCredentialsResponse(StrictModel):
    api_key: ModelCredentialResponse
    app_secret: UnsupportedCredentialResponse


class CredentialsPutRequest(StrictModel):
    api_key: str = Field(default="", max_length=4096, repr=False)
    app_secret: Literal[""] = Field(default="", repr=False)

    @field_validator("api_key")
    @classmethod
    def check_api_key(cls, value):
        return validate_api_key(value)


class CredentialsData(StrictModel):
    fields: ModelCredentialsResponse


class CredentialsResponse(StrictModel):
    success: Literal[True]
    data: CredentialsData


class TestModelRequest(StrictModel):
    source: Literal["remote"] = "remote"
    modelName: str = Field(min_length=1, max_length=255, pattern=f"^{NAME_PATTERN}$")
    baseUrl: str = Field(min_length=1, max_length=2048)
    apiKey: str = Field(default="", max_length=4096, repr=False)
    provider: ProviderID = "generic"
    modelId: str = Field(default="", max_length=64)
    interfaceType: Literal[""] = ""
    dimension: Literal[0] = 0
    supportsDimensionOverride: Literal[False] = False
    customHeaders: dict[str, str] = Field(default_factory=dict, max_length=0, repr=False)
    extraConfig: dict[str, str] = Field(default_factory=dict, max_length=0, repr=False)
    appSecret: Literal[""] = Field(default="", repr=False)
    spec: None = None

    @field_validator("baseUrl")
    @classmethod
    def check_url(cls, value):
        return validate_base_url(value)

    @field_validator("modelName")
    @classmethod
    def check_name(cls, value):
        if not re.fullmatch(NAME_PATTERN, value):
            raise invalid()
        return value

    @field_validator("apiKey")
    @classmethod
    def check_api_key(cls, value):
        return validate_api_key(value)

    @field_validator("modelId")
    @classmethod
    def check_model_id(cls, value):
        from app.domain.models import MODEL_ID_PATTERN

        if value and not re.fullmatch(MODEL_ID_PATTERN, value):
            raise invalid()
        return value

    @model_validator(mode="before")
    @classmethod
    def check_legacy_defaults(cls, value):
        # Literal[0]/Literal[False] otherwise accept Python's bool/int equality.
        if isinstance(value, dict) and (
                ("dimension" in value and type(value["dimension"]) is not int) or
                ("supportsDimensionOverride" in value and type(value["supportsDimensionOverride"]) is not bool)):
            raise invalid()
        return value


class ProviderThinking(StrictModel):
    format: Literal[""]
    levels: list[str] = Field(max_length=0)


class ProviderView(StrictModel):
    value: ProviderID
    label: str
    description: str
    api: Literal["openai-completions"]
    auth: Literal["bearer"]
    requiresAuth: bool
    defaultUrls: dict[ModelType, str] | None
    modelTypes: list[ModelType]
    thinking: ProviderThinking
    order: int
    labels: dict[str, str] | None = None
    descriptions: dict[str, str] | None = None
    website: str | None = None
    extraFields: list[dict] = Field(max_length=0)
    credentialLabels: list[dict] = Field(max_length=0)
    models: list[dict] = Field(max_length=0)


class ProviderResponse(StrictModel):
    success: Literal[True]
    data: ProviderView


class ProviderListResponse(StrictModel):
    success: Literal[True]
    data: list[ProviderView] = Field(max_length=5)


class CheckResult(StrictModel):
    available: bool
    message: str
    reason: CheckReason


class EmbeddingCheckResult(CheckResult):
    dimension: int = Field(ge=0, le=65536)


class CheckResponse(StrictModel):
    success: Literal[True]
    data: CheckResult


class EmbeddingCheckResponse(StrictModel):
    success: Literal[True]
    data: EmbeddingCheckResult


class ModelResponse(StrictModel):
    id: str = Field(min_length=1, max_length=64)
    tenant_id: int = Field(ge=1, le=9007199254740991)
    name: str = Field(min_length=1, max_length=255)
    display_name: str = Field(max_length=255)
    type: Literal["KnowledgeQA", "Embedding", "Rerank"]
    source: Literal["remote"]
    description: str = Field(max_length=4000)
    parameters: ModelParametersResponse
    is_default: Literal[False]
    is_builtin: Literal[False]
    status: Literal["active"]
    created_at: str
    updated_at: str
    credentials: ModelCredentialsResponse


class ModelSuccess(StrictModel):
    success: Literal[True]
    data: ModelResponse


class ModelListSuccess(StrictModel):
    success: Literal[True]
    data: list[ModelResponse] = Field(max_length=100)


class ModelErrorDetail(StrictModel):
    code: int
    message: str
    details: None


class ModelErrorResponse(StrictModel):
    success: Literal[False]
    error: ModelErrorDetail


def model_time(raw):
    if raw is None:
        return "0001-01-01T00:00:00Z"
    try:
        if type(raw) is not str or not re.match(r"^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}", raw):
            raise ValueError
        parsed = datetime.fromisoformat(raw)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=UTC)
        return parsed.astimezone(UTC).isoformat().replace("+00:00", "Z")
    except (ValueError, TypeError, OverflowError):
        raise storage_failure() from None


def metadata_outside_scope(row):
    """Check original entity types before deciding whether its values are supported."""
    for key in ("id", "name", "display_name", "type", "source", "managed_by", "status"):
        if type(row[key]) is not str:
            raise storage_failure()
        try:
            row[key].encode("utf-8")
        except UnicodeError:
            raise storage_failure() from None
    if row["description"] is not None:
        if type(row["description"]) is not str:
            raise storage_failure()
        try:
            row["description"].encode("utf-8")
        except UnicodeError:
            raise storage_failure() from None
    if (type(row["tenant_id"]) is not int or not 1 <= row["tenant_id"] <= 9007199254740991 or
            any(type(row[key]) is not int or row[key] not in (0, 1) for key in ("is_default", "is_builtin"))):
        raise storage_failure()
    model_time(row["created_at"])
    model_time(row["updated_at"])
    outside = (not 1 <= len(row["id"]) <= 64 or row["type"] not in MODEL_TYPES or row["source"] != "remote" or
               row["status"] != "active" or bool(row["managed_by"]) or bool(row["is_default"]) or
               bool(row["is_builtin"]))
    try:
        CreateModelRequest.model_validate({key: row[key] or "" for key in (
            "name", "display_name", "description", "type", "source")} | {
                "parameters": {"base_url": "https://models.example.com"}})
    except (ValueError, TypeError, ModelFailure):
        outside = True
    return outside


def project_model(row, can_manage):
    if metadata_outside_scope(row) or not row["parameters_supported"]:
        raise unsupported_configuration()
    result = {key: row[key] for key in ("id", "tenant_id", "name", "display_name", "type", "source", "status")}
    result.update(description=row["description"] or "", is_default=False, is_builtin=False,
                  created_at=model_time(row["created_at"]), updated_at=model_time(row["updated_at"]),
                  credentials={"api_key": {"configured": bool(row["api_key_configured"])},
                               "app_secret": {"configured": False}},
                  parameters={"base_url": row["base_url"] if can_manage else "", "provider": row["provider"],
                              "interface_type": "", "embedding_parameters": dict(ZERO_EMBEDDING),
                              "parameter_size": "", "supports_vision": False})
    return result
