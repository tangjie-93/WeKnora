"""Exact-path streaming bounds and no-store responses for knowledge-base APIs."""

from starlette.responses import JSONResponse

from app.domain.knowledge_bases import (
    BODY_LIMIT,
    KNOWLEDGE_BASE_CREATE_PATH,
    is_knowledge_operation_path,
    is_knowledge_resource_path,
)


class KnowledgeBaseBodyLimitMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not is_knowledge_operation_path(scope["path"]):
            return await self.app(scope, receive, send)

        async def no_store_send(message):
            if message["type"] == "http.response.start":
                message["headers"] = [(key, value) for key, value in message["headers"]
                                      if key.lower() != b"cache-control"]
                message["headers"].append((b"cache-control", b"no-store"))
            await send(message)

        if scope["path"] == KNOWLEDGE_BASE_CREATE_PATH and scope["method"] != "POST":
            response = JSONResponse({"detail": "Method Not Allowed"}, status_code=405,
                                    headers={"Allow": "POST"})
            return await response(scope, receive, no_store_send)
        bounded_create = scope["path"] == KNOWLEDGE_BASE_CREATE_PATH and scope["method"] == "POST"
        bounded_patch = scope["method"] == "PATCH" and is_knowledge_resource_path(scope["path"])
        if not (bounded_create or bounded_patch):
            return await self.app(scope, receive, no_store_send)
        chunks = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(chunks) + len(chunk) > BODY_LIMIT:
                response = JSONResponse({"success": False, "error": {
                    "code": 1000, "message": "Knowledge base request body exceeds 1 MiB", "details": None}},
                    status_code=400)
                return await response(scope, receive, no_store_send)
            chunks.extend(chunk)
            if not message.get("more_body", False):
                break
        delivered = False

        async def bounded_receive():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": bytes(chunks), "more_body": False}
            return await receive()

        await self.app(scope, bounded_receive, no_store_send)
