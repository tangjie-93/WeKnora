"""Exact-path streaming limits and no-store for model APIs only."""

from starlette.responses import JSONResponse

from app.domain.models import (
    BODY_LIMIT,
    MODEL_CHECK_PATHS,
    MODEL_PATH,
    MODEL_SAVE_PATH,
    is_model_operation_path,
)


class ModelBodyLimitMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not is_model_operation_path(scope["path"]):
            return await self.app(scope, receive, send)

        response_started = False

        async def no_store_send(message):
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
                message["headers"] = [(key, value) for key, value in message["headers"]
                                      if key.lower() != b"cache-control"]
                message["headers"].append((b"cache-control", b"no-store"))
            await send(message)

        async def dispatch(bounded_receive):
            try:
                await self.app(scope, bounded_receive, no_store_send)
            except Exception:  # noqa: BLE001 -- security boundary must sanitize every unexpected error
                # Handle unexpected failures inside ServerErrorMiddleware so it
                # cannot re-raise a secret-bearing exception to the server logger.
                if response_started:
                    raise RuntimeError("Model response delivery failed") from None
                response = JSONResponse({"success": False, "error": {
                    "code": 1007, "message": "Internal model failure", "details": None}},
                    status_code=500)
                await response(scope, bounded_receive, no_store_send)

        bounded = is_model_operation_path(scope["path"], scope["method"]) and (
            scope["method"] == "PUT" or
            scope["method"] == "POST" and scope["path"] in (MODEL_PATH, MODEL_SAVE_PATH, *MODEL_CHECK_PATHS))
        if not bounded:
            return await dispatch(receive)
        chunks = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            if len(chunks) + len(chunk) > BODY_LIMIT:
                response = JSONResponse({"success": False, "error": {
                    "code": 1000, "message": "Model request body exceeds 16 KiB", "details": None}},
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

        await dispatch(bounded_receive)
