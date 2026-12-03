"""Streaming, safe SQL boundary and original documentation regression contracts."""

import asyncio

import pytest
from test_auth import auth  # noqa: F401 - imported pytest fixtures
from test_models import URL, create, listing, model, seed  # noqa: F401 - imported pytest fixtures

from app.core.model_limits import ModelBodyLimitMiddleware
from app.repositories import models as repository


@pytest.mark.parametrize("length,disconnect", [(16384, False), (16385, False), (1, True)])
def test_streaming_ignores_forged_content_length_and_disconnect(length, disconnect):
    called, sent = [], []

    async def app(scope, receive, send):
        called.append(True)
        message = await receive()
        assert len(message["body"]) == length
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"ok"})

    messages = [{"type": "http.disconnect"}] if disconnect else [
        {"type": "http.request", "body": b"x" * min(length, 8192), "more_body": length > 8192},
        {"type": "http.request", "body": b"x" * max(0, length - 8192), "more_body": False},
    ]

    async def receive():
        return messages.pop(0)

    async def send(message):
        sent.append(message)

    asyncio.run(ModelBodyLimitMiddleware(app)(
        {"type": "http", "path": "/api/v1/models/save", "method": "POST", "headers": [(b"content-length", b"1")]},
        receive, send))
    if disconnect:
        assert not called and not sent
    elif length > 16384:
        assert not called and sent[0]["status"] == 400
    else:
        assert called and sent[0]["status"] == 200
    if sent:
        assert (b"cache-control", b"no-store") in sent[0]["headers"]


def test_sql_only_flags_and_safe_url_cross_boundary(model, monkeypatch):  # noqa: F811
    seed(model, 1)
    calls = []
    original = repository.model_base_url_supported

    def callback(value):
        calls.append(value)
        assert value == URL
        return original(value)

    monkeypatch.setattr(repository, "model_base_url_supported", callback)
    assert listing(model).status_code == 200
    assert calls


def test_operation_paths_separate_reads_and_writes(auth):  # noqa: F811
    schema = auth[1].openapi()
    assert "/api/v1/knowledge-bases" in schema["paths"]
    assert "/api/v1/knowledge-bases/create" in schema["paths"]
    assert "get" in schema["paths"]["/api/v1/knowledge-bases"]
    assert "post" not in schema["paths"]["/api/v1/knowledge-bases"]
    assert "/api/v1/models" in schema["paths"]
    assert "/api/v1/models/save" in schema["paths"]
    assert "get" in schema["paths"]["/api/v1/models"]
    assert "post" in schema["paths"]["/api/v1/models"]
    assert "post" in schema["paths"]["/api/v1/models/save"]
