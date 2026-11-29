"""Frozen model routes and exact-path exception dispatch to existing handlers."""

import logging
import math
import re

from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from app.api.routes import auth, knowledge_bases
from app.api.schemas.knowledge_bases import strict_json
from app.api.schemas.models import (
    CheckResponse,
    CreateModelRequest,
    CredentialsPutRequest,
    CredentialsResponse,
    EmbeddingCheckResponse,
    ModelListSuccess,
    ModelSuccess,
    ProviderListResponse,
    ProviderResponse,
    TestModelRequest,
)
from app.domain.models import (
    MODEL_CHECK_PATHS,
    MODEL_ID_PATTERN,
    MODEL_PATH,
    MODEL_PROVIDERS_PATH,
    MODEL_SAVE_PATH,
    MODEL_TYPES,
    ModelFailure,
    invalid,
    is_model_operation_path,
)
from app.integrations.model_providers import provider_catalog, provider_detail

router = APIRouter()
logger = logging.getLogger(__name__)


def failure_response(exc):
    return JSONResponse({"success": False, "error": {
        "code": exc.code, "message": exc.message, "details": None}},
        status_code=exc.status, headers={"Cache-Control": "no-store"})


async def handle_model_failure(request, exc):
    logger.warning("model_failure status=%s category=%s", exc.status, exc.code)
    return failure_response(exc)


async def handle_auth_failure(request, exc):
    if is_model_operation_path(request.url.path):
        if exc.code in (1007, 1008):
            exc = ModelFailure(500 if exc.code == 1007 else 503, exc.code,
                               "Model storage failure" if exc.code == 1007 else "Model service unavailable")
        return await handle_model_failure(request, exc)
    return await knowledge_bases.handle_auth_failure(request, exc)


async def handle_validation_failure(request, exc):
    if is_model_operation_path(request.url.path):
        return failure_response(invalid())
    return await knowledge_bases.handle_validation_failure(request, exc)


async def handle_http_failure(request, exc):
    if is_model_operation_path(request.url.path):
        if exc.status_code == 405:
            headers = {"Cache-Control": "no-store"}
            if exc.headers and "Allow" in exc.headers:
                headers["Allow"] = exc.headers["Allow"]
            return JSONResponse({"detail": "Method Not Allowed"}, status_code=405, headers=headers)
        if exc.status_code == 404:
            return failure_response(ModelFailure(404, 1003, "Model resource not found"))
        return failure_response(invalid())
    return await knowledge_bases.handle_http_failure(request, exc)


async def handle_internal_failure(request, exc):
    if is_model_operation_path(request.url.path):
        return await handle_model_failure(request, ModelFailure(500, 1007, "Internal model failure"))
    return await knowledge_bases.handle_internal_failure(request, exc)


def reject_query(request):
    if request.scope.get("query_string", b""):
        raise invalid("Unsupported model query parameters")


def finite_json(value):
    """json.loads also accepts exponent overflow; reject it at every depth."""
    if isinstance(value, float) and not math.isfinite(value):
        raise invalid()
    if isinstance(value, dict):
        for item in value.values():
            finite_json(item)
    elif isinstance(value, list):
        for item in value:
            finite_json(item)


async def read_payload(request, schema):
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise invalid("Content-Type must be application/json")
    try:
        body = strict_json((await request.body()).decode("utf-8"))
        if type(body) is not dict:
            raise invalid()
        finite_json(body)
        return schema.model_validate(body)
    except (ValueError, TypeError, UnicodeError, RecursionError, OverflowError):
        # Never serialize ValidationError.errors(): input/ctx can contain a secret.
        raise invalid() from None


def success_response(data, schema, status=200):
    try:
        payload = schema.model_validate({"success": True, "data": data}).model_dump(exclude_unset=True)
    except (ValidationError, ValueError, TypeError):
        raise ModelFailure(500, 1007, "Internal model failure") from None
    return JSONResponse(payload, status_code=status, headers={"Cache-Control": "no-store"})


def require_model_id(model_id):
    if not re.fullmatch(MODEL_ID_PATTERN, model_id):
        raise ModelFailure(404, 1003, "Model resource not found")


def provider_query(request, detail=False):
    pairs = request.query_params.multi_items()
    allowed = {"model_type", "keyword"} if detail else {"model_type"}
    if len({key for key, _ in pairs}) != len(pairs) or any(key not in allowed for key, _ in pairs):
        raise invalid("Unsupported model query parameters")
    values = dict(pairs)
    model_type = values.get("model_type")
    if model_type is not None and model_type not in MODEL_TYPES:
        raise invalid()
    keyword = values.get("keyword", "")
    if len(keyword) > 200 or any(ord(char) < 32 or ord(char) == 127 for char in keyword):
        raise invalid()
    return model_type, keyword


@router.post(MODEL_SAVE_PATH, status_code=201)
@router.post(MODEL_PATH, status_code=201)
async def create_model(request: Request):
    raw, tenant_id = auth.bearer(request), auth.requested_tenant_id(request)
    reject_query(request)
    payload = await read_payload(request, CreateModelRequest)
    data = await run_in_threadpool(request.app.state.model_service.create, payload.model_dump(), raw, tenant_id)
    return success_response(data, ModelSuccess, 201)


@router.get(MODEL_PATH)
def list_models(request: Request):
    raw, tenant_id = auth.bearer(request), auth.requested_tenant_id(request)
    reject_query(request)
    data = request.app.state.model_service.list(raw, tenant_id)
    return success_response(data, ModelListSuccess)


# Register static provider routes before any model-id subresources.
@router.get(MODEL_PROVIDERS_PATH)
def list_providers(request: Request):
    raw, tenant_id = auth.bearer(request), auth.requested_tenant_id(request)
    identity = request.app.state.auth_service.current_identity(raw, tenant_id)
    model_type, _ = provider_query(request)
    data = provider_catalog(model_type=model_type, can_manage=identity.memberships[0]["role"] in ("owner", "admin"))
    return success_response(data, ProviderListResponse)


@router.get(MODEL_PROVIDERS_PATH + "/{provider}")
def get_provider(provider: str, request: Request):
    raw, tenant_id = auth.bearer(request), auth.requested_tenant_id(request)
    identity = request.app.state.auth_service.current_identity(raw, tenant_id)
    model_type, keyword = provider_query(request, detail=True)
    data = provider_detail(provider, model_type=model_type, keyword=keyword,
                           can_manage=identity.memberships[0]["role"] in ("owner", "admin"))
    return success_response(data, ProviderResponse)


@router.put(MODEL_PATH + "/{model_id}/credentials")
async def put_credentials(model_id: str, request: Request):
    raw, tenant_id = auth.bearer(request), auth.requested_tenant_id(request)
    await run_in_threadpool(request.app.state.model_service.authorize_check, raw, tenant_id)
    require_model_id(model_id)
    reject_query(request)
    payload = await read_payload(request, CredentialsPutRequest)
    data = await run_in_threadpool(request.app.state.model_service.put_credentials, model_id,
                                   payload.model_dump(exclude_unset=True), raw, tenant_id)
    return success_response(data, CredentialsResponse)


@router.delete(MODEL_PATH + "/{model_id}/credentials/{field}", status_code=204)
async def delete_credential(model_id: str, field: str, request: Request):
    raw, tenant_id = auth.bearer(request), auth.requested_tenant_id(request)
    await run_in_threadpool(request.app.state.model_service.authorize_check, raw, tenant_id)
    require_model_id(model_id)
    reject_query(request)
    if field not in ("api_key", "app_secret"):
        raise invalid()
    # This operation has no body. Reject on the first byte without buffering it.
    async for chunk in request.stream():
        if chunk:
            raise invalid()
    await run_in_threadpool(request.app.state.model_service.clear_credential, model_id, field, raw, tenant_id)
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


async def check_model(request, model_type):
    raw, tenant_id = auth.bearer(request), auth.requested_tenant_id(request)
    # Defense in depth: authenticate before parsing secrets; the check service must
    # independently authorize before limits, snapshot/decryption and DNS/HTTP.
    await run_in_threadpool(request.app.state.model_service.authorize_check, raw, tenant_id)
    reject_query(request)
    payload = await read_payload(request, TestModelRequest)
    data = await run_in_threadpool(request.app.state.model_check_service.check, model_type,
                                   payload.model_dump(exclude_unset=True), raw, tenant_id)
    return success_response(data, EmbeddingCheckResponse if model_type == "Embedding" else CheckResponse)


@router.post("/api/v1/initialization/remote/check")
async def check_chat(request: Request):
    return await check_model(request, MODEL_CHECK_PATHS[request.url.path])


@router.post("/api/v1/initialization/embedding/test")
async def check_embedding(request: Request):
    return await check_model(request, MODEL_CHECK_PATHS[request.url.path])


@router.post("/api/v1/initialization/rerank/check")
async def check_rerank(request: Request):
    return await check_model(request, MODEL_CHECK_PATHS[request.url.path])
