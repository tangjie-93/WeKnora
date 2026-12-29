"""The three protected document routes; no automatic multipart body binding."""

import logging
import re

import anyio
from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from starlette.requests import ClientDisconnect

from app.api.knowledge_multipart import finish_worker, read_text_upload
from app.api.routes.auth import bearer, requested_tenant_id
from app.domain.auth import AuthFailure
from app.domain.knowledge import (
    DOWNLOAD_PATH,
    ERRORS,
    LIBRARY_PATH,
    UPLOAD_PATH,
    KnowledgeFailure,
    failure,
    validate_document_id,
)
from app.services.knowledge import Duplicate, KnowledgeService

router = APIRouter()
logger = logging.getLogger(__name__)
NO_STORE = {"Cache-Control": "no-store"}
DECIMAL = re.compile(r"[0-9]+")


def knowledge_failure_response(exc: KnowledgeFailure) -> JSONResponse:
    return JSONResponse(
        {"success": False, "error": {"code": exc.code, "message": exc.message, "details": None}},
        status_code=exc.status,
        headers=NO_STORE,
    )


def _auth_failure(exc: AuthFailure) -> KnowledgeFailure:
    triple = exc.status, exc.code, exc.message
    if triple in (
        ERRORS[key] for key in ("token_length", "tenant_header", "token", "tenant_match", "membership")
    ):
        return KnowledgeFailure(*triple)
    return failure("unavailable" if exc.code == 1008 else "storage")


async def handle_knowledge_failure(request: Request, exc: KnowledgeFailure) -> JSONResponse:
    return knowledge_failure_response(exc)


async def handle_knowledge_auth_failure(request: Request, exc: AuthFailure) -> JSONResponse:
    return knowledge_failure_response(_auth_failure(exc))


async def handle_knowledge_internal_failure(request: Request, exc: Exception) -> JSONResponse:
    logger.error("knowledge_route outcome=internal_failure")
    return knowledge_failure_response(failure("storage"))


def _context(request: Request, id: str) -> tuple[KnowledgeService, str, int | None]:
    raw = bearer(request)
    if len(request.headers.getlist("x-tenant-id")) > 1:
        raise failure("tenant_header")
    tenant_id = requested_tenant_id(request)
    validate_document_id(id)
    return request.app.state.knowledge_service, raw, tenant_id


def _no_query(request: Request) -> None:
    if request.scope.get("query_string"):
        raise failure("request")


def parse_page(request: Request) -> tuple[int, int]:
    values = {"page": 1, "page_size": 20}
    limits = {"page": 10001, "page_size": 100}
    seen: set[str] = set()
    for key, raw in request.query_params.multi_items():
        if key not in limits or key in seen or not DECIMAL.fullmatch(raw):
            raise failure("request")
        digits = raw.lstrip("0")
        if not digits or len(digits) > len(str(limits[key])) or int(digits) > limits[key]:
            raise failure("request")
        seen.add(key)
        values[key] = int(digits)
    page, size = values["page"], values["page_size"]
    if (page - 1) * size > 10000:
        raise failure("request")
    return page, size


class _DisconnectedResponse(Response):
    async def __call__(self, scope, receive, send):
        """The peer already disconnected; do not emit response events."""


@router.post(UPLOAD_PATH, include_in_schema=False)
async def upload_knowledge(request: Request, id: str) -> Response:
    try:
        service, raw, tenant = _context(request, id)
        _no_query(request)
        await anyio.to_thread.run_sync(service.preflight_upload, raw, tenant, id)
        staged = await read_text_upload(request, service.originals)
        # Ownership transfers to the worker before cancellation is observed again.
        result = await finish_worker(lambda: service.commit_upload(raw, tenant, id, staged))
        data = result.document.model_dump(mode="json")
        if isinstance(result, Duplicate):
            return JSONResponse(
                {"success": False, "message": "Duplicate file", "data": data, "code": "duplicate_file"},
                status_code=409,
                headers=NO_STORE,
            )
        return JSONResponse({"success": True, "data": data}, headers=NO_STORE)
    except (KnowledgeFailure, AuthFailure):
        raise
    except ClientDisconnect:
        return _DisconnectedResponse()
    except Exception as exc:  # noqa: BLE001 — redact at the HTTP boundary
        return await handle_knowledge_internal_failure(request, exc)


@router.get(LIBRARY_PATH, include_in_schema=False)
def list_knowledge(request: Request, id: str) -> Response:
    try:
        service, raw, tenant = _context(request, id)
        page, size = parse_page(request)
        result = service.list(raw, tenant, id, page, size)
        return JSONResponse(
            {
                "success": True,
                "data": [row.model_dump(mode="json") for row in result.items],
                "total": result.total,
                "page": result.page,
                "page_size": result.page_size,
            },
            headers={**NO_STORE, "X-WeKnora-Can-Upload": str(result.can_upload).lower()},
        )
    except (KnowledgeFailure, AuthFailure):
        raise
    except Exception:  # noqa: BLE001 — redact at the HTTP boundary
        raise failure("storage") from None


@router.get(DOWNLOAD_PATH, include_in_schema=False)
def download_knowledge(request: Request, id: str) -> Response:
    try:
        service, raw, tenant = _context(request, id)
        _no_query(request)
        attachment = service.download(raw, tenant, id)
        return Response(attachment.content, headers=attachment.headers)
    except (KnowledgeFailure, AuthFailure):
        raise
    except Exception:  # noqa: BLE001 — redact at the HTTP boundary
        raise failure("storage") from None
