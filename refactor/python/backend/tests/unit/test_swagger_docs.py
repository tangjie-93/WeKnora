"""Isolated docs transport, configuration and business-schema compatibility contracts."""

import ast
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.api import swagger_docs
from app.core.config import AuthSettings
from app.main import SWAGGER_OPERATION_LABELS, SWAGGER_STYLES, create_app


@pytest.fixture
def docs_app(tmp_path):
    return create_app(AuthSettings(tmp_path / "absent.sqlite3"))


@pytest.mark.parametrize("prefix", ["", "/sandbox"])
def test_page_and_fixed_asset_transport_contract(docs_app, prefix):
    with TestClient(docs_app, root_path=prefix) as client:
        response = client.get(prefix + "/docs")
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/html")
        assert response.headers["cache-control"] == "no-store"
        html = response.text
        assert SWAGGER_STYLES in html and SWAGGER_OPERATION_LABELS in html
        assert '<meta name="viewport" content="width=device-width, initial-scale=1">' in html
        cdn = "https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0"
        assert html.count(cdn) == 2
        assert cdn + "/swagger-ui.css" in html
        assert html.index(cdn + "/swagger-ui-bundle.js") < html.index(
            f'src="{prefix}/docs/swagger-auth.js"') < html.index("const ui = SwaggerUIBundle")
        assert f'"url": "{prefix}/openapi.json"' in html
        assert f'window.location.origin + "{prefix}/docs/oauth2-redirect"' in html
        assert f'WeKnoraSwaggerAuthPlugin({{"loginUrl": "{prefix}/api/v1/auth/login"}})' in html
        assert '"persistAuthorization": false' in html
        assert '"requestSnippetsEnabled": false' in html
        assert client.head(prefix + "/docs").content == b""
        assert client.get(prefix + "/docs/oauth2-redirect").status_code == 200
        assert client.get(prefix + "/redoc").status_code == 200
        script = client.get(prefix + "/docs/swagger-auth.js")
        head = client.head(prefix + "/docs/swagger-auth.js")
        assert script.content == swagger_docs.AUTH_ASSET.read_bytes()
        for result in (script, head):
            assert result.status_code == 200
            assert result.headers["content-type"].startswith("application/javascript")
            assert result.headers["cache-control"] == "no-store"
            assert result.headers["x-content-type-options"] == "nosniff"
        assert head.content == b""
        assert head.headers["content-length"] == script.headers["content-length"]
        for path, methods in (("/docs", {"GET", "HEAD"}),
                              ("/docs/swagger-auth.js", {"GET", "HEAD"})):
            denied = client.post(prefix + path)
            assert denied.status_code == 405
            assert set(denied.headers["allow"].split(", ")) == methods
        for path in ("/docs/", "/docs/no.js", "/docs/swagger-auth.js/extra"):
            assert client.get(prefix + path).status_code == 404


def test_missing_fixed_asset_is_safe_server_failure(docs_app, tmp_path, monkeypatch):
    monkeypatch.setattr(swagger_docs, "AUTH_ASSET", tmp_path / "absent.js")
    with TestClient(docs_app, raise_server_exceptions=False) as client:
        result = client.get("/docs/swagger-auth.js")
        assert result.status_code == 500
        assert result.headers["cache-control"] == "no-store"
        assert result.json() == {"success": False, "error": {
            "code": 1007, "message": "Internal authentication failure", "details": None}}
        assert str(tmp_path) not in result.text


def test_script_context_and_html_escaping(docs_app):
    docs_app.title = '</title><script>alert("title")</script>&'
    with TestClient(docs_app) as client:
        html = client.get("/docs").text
        assert "</title><script>alert" not in html
        assert "&lt;/title&gt;&lt;script&gt;" in html
    unsafe = '</script><script>alert("config")</script>&'
    encoded = swagger_docs._script_json({"url": unsafe})
    assert "<" not in encoded and ">" not in encoded and "&" not in encoded
    assert json.loads(encoded) == {"url": unsafe}


def test_docs_and_ten_operations_never_access_database_or_secrets(tmp_path, monkeypatch):
    application = create_app(AuthSettings(tmp_path / "never.sqlite3"))

    def forbidden(*args, **kwargs):
        pytest.fail("Documentation must not access storage, services, or secrets")

    monkeypatch.setattr("sqlite3.connect", forbidden)
    monkeypatch.setattr("jwt.encode", forbidden)
    monkeypatch.setattr("app.main.load_secret", forbidden)
    for service in (application.state.auth_service, application.state.knowledge_base_service,
                    application.state.model_service):
        for name in dir(type(service)):
            if not name.startswith("_") and callable(getattr(service, name)):
                monkeypatch.setattr(service, name, forbidden)
    with TestClient(application) as client:
        for path in ("/docs", "/docs/swagger-auth.js", "/openapi.json"):
            assert client.get(path).status_code == 200
    schema = application.openapi()
    assert application.openapi() is schema
    operations = {(path, method) for path, methods in schema["paths"].items()
                  for method in methods if method in {"get", "post", "put", "patch", "delete", "head"}}
    assert operations == {
        ("/api/v1/auth/register", "post"), ("/api/v1/auth/login", "post"),
        ("/api/v1/auth/refresh", "post"), ("/api/v1/auth/me", "get"),
        ("/api/v1/auth/logout", "post"), ("/api/v1/knowledge-bases", "get"),
        ("/api/v1/knowledge-bases/create", "post"), ("/api/v1/models", "get"),
        ("/api/v1/models/save", "post"), ("/health", "get")}
    assert schema["components"]["securitySchemes"]["BearerAuth"]["type"] == "http"
    assert schema["components"]["securitySchemes"]["BearerAuth"]["scheme"] == "bearer"
    assert not list(tmp_path.iterdir())


def test_schema_installers_change_only_two_text_constants_against_preserved_baseline():
    """Compare ASTs without executing archived source or weakening live schema assertions."""
    root = Path(__file__).resolve().parents[4]
    state_path = root / "artifacts/weknora-swagger-login/workflow-state.json"
    if not state_path.is_file():
        pytest.skip("Task-specific archived baseline is local; live transport/schema contracts remain active")
    state = json.loads(state_path.read_text())
    baseline = state["stages"]["TASK-03"]["self_check"]["baseline"]["paths"]
    for relative in ("app/api/openapi.py", "app/api/model_openapi.py"):
        path = root / "python/backend" / relative
        before = ast.parse(baseline[str(path)]["content"])
        after = ast.parse(path.read_text())
        old = [node for node in ast.walk(before) if isinstance(node, ast.Constant)]
        new = [node for node in ast.walk(after) if isinstance(node, ast.Constant)]
        assert len(old) == len(new)
        changed = [(a, b) for a, b in zip(old, new, strict=True) if a.value != b.value]
        assert len(changed) == 1
        original, replacement = changed[0]
        assert isinstance(original.value, str) and isinstance(replacement.value, str)
        assert "Authorize" in replacement.value
        assert "登录" in replacement.value
        replacement.value = original.value
        assert ast.dump(before) == ast.dump(after)
