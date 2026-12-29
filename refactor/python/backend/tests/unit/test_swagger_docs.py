"""Isolated docs transport, configuration and business-schema compatibility contracts."""

import json
import subprocess
from copy import deepcopy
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


def test_docs_and_registered_operations_never_access_database_or_secrets(tmp_path, monkeypatch):
    application = create_app(AuthSettings(tmp_path / "never.sqlite3"))

    def forbidden(*args, **kwargs):
        pytest.fail("Documentation must not access storage, services, or secrets")

    monkeypatch.setattr("sqlite3.connect", forbidden)
    monkeypatch.setattr("jwt.encode", forbidden)
    monkeypatch.setattr("app.main.load_secret", forbidden)
    for service in (application.state.auth_service, application.state.knowledge_base_service,
                    application.state.model_service, application.state.knowledge_service):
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
        ("/api/v1/knowledge-bases/create", "post"), ("/api/v1/knowledge-bases/{id}", "get"),
        ("/api/v1/knowledge-bases/{id}", "patch"), ("/api/v1/knowledge-bases/{id}", "delete"),
        ("/api/v1/knowledge-bases/{id}/knowledge/file", "post"),
        ("/api/v1/knowledge-bases/{id}/knowledge", "get"),
        ("/api/v1/knowledge/{id}/download", "get"),
        ("/api/v1/models", "get"),
        ("/api/v1/models/save", "post"), ("/api/v1/models", "post"),
        ("/api/v1/models/providers", "get"), ("/api/v1/models/providers/{provider}", "get"),
        ("/api/v1/models/{model_id}/credentials", "put"),
        ("/api/v1/models/{model_id}/credentials/{field}", "delete"),
        ("/api/v1/initialization/remote/check", "post"),
        ("/api/v1/initialization/embedding/test", "post"),
        ("/api/v1/initialization/rerank/check", "post"), ("/health", "get")}
    assert schema["components"]["securitySchemes"]["BearerAuth"]["type"] == "http"
    assert schema["components"]["securitySchemes"]["BearerAuth"]["scheme"] == "bearer"
    assert not list(tmp_path.iterdir())


def test_schema_detail_addition_preserves_every_previous_operation_and_component(docs_app):
    """Generate the trusted committed baseline on identical routes, clearing instance caches."""
    from app.api.model_openapi import install_model_openapi

    root = Path(__file__).resolve().parents[4]
    source = subprocess.check_output(
        ["git", "show", "07e7326:refactor/python/backend/app/api/openapi.py"], cwd=root, text=True)
    namespace = {"__name__": "committed_openapi_baseline"}
    exec(compile(source, "committed_openapi_baseline", "exec"), namespace)  # noqa: S102 - pinned trusted Git source
    current = deepcopy(docs_app.openapi())
    docs_app.openapi_schema = None
    namespace["install_openapi"](docs_app)
    install_model_openapi(docs_app)
    baseline = docs_app.openapi()
    for path, operations in baseline["paths"].items():
        for method, operation in operations.items():
            if path in {"/api/v1/knowledge-bases/{id}", "/api/v1/knowledge-bases", "/api/v1/knowledge-bases/create"}:
                continue
            assert current["paths"][path][method] == operation
    changed_contracts = {"CreateKnowledgeBaseRequest", "PatchKnowledgeBaseRequest", "KnowledgeBaseCreated",
                         "KnowledgeBaseListed", "KnowledgeBaseDetail", "Error"}
    for name, component in baseline["components"]["schemas"].items():
        if name not in changed_contracts:
            assert current["components"]["schemas"][name] == component
    assert len(current["components"]["schemas"]) > len(baseline["components"]["schemas"])
    assert "Authorize" in current["info"]["description"]
    assert "登录" in current["info"]["description"]


def test_patch_metadata_preserves_head_operations_and_optional_nonnull_schema(docs_app):
    from app.api.model_openapi import install_model_openapi
    root = Path(__file__).resolve().parents[4]
    source = subprocess.check_output(
        ["git", "show", "d556ffb:refactor/python/backend/app/api/openapi.py"], cwd=root, text=True)
    namespace = {"__name__": "head_openapi_baseline"}
    exec(compile(source, "head_openapi_baseline", "exec"), namespace)
    current = deepcopy(docs_app.openapi())
    docs_app.openapi_schema = None
    namespace["install_openapi"](docs_app)
    install_model_openapi(docs_app)
    baseline = docs_app.openapi()
    resource = "/api/v1/knowledge-bases/{id}"
    for path, operations in baseline["paths"].items():
        for method, operation in operations.items():
            if path in {resource, "/api/v1/knowledge-bases", "/api/v1/knowledge-bases/create"}:
                continue
            observed = deepcopy(current["paths"][path][method])
            if path == resource and method == "get":
                observed["description"] = operation["description"]
                observed["responses"]["405"]["description"] = operation["responses"]["405"]["description"]
                observed["responses"]["405"]["headers"]["Allow"] = operation["responses"]["405"]["headers"]["Allow"]
            assert observed == operation
    changed_contracts = {"CreateKnowledgeBaseRequest", "PatchKnowledgeBaseRequest", "KnowledgeBaseCreated",
                         "KnowledgeBaseListed", "KnowledgeBaseDetail", "Error"}
    for name, component in baseline["components"]["schemas"].items():
        if name not in changed_contracts:
            assert current["components"]["schemas"][name] == component
    patch = current["paths"][resource]["patch"]
    assert set(patch["responses"]) == {"200", "400", "401", "403", "404", "405", "500", "503"}
    schema = current["components"]["schemas"]["PatchKnowledgeBaseRequest"]
    assert schema.get("required", []) == [] and schema["additionalProperties"] is False
    assert set(schema["properties"]) == {"name", "description", "embedding_model_id", "summary_model_id"}
    assert all(v["type"] == "string" and "default" not in v for v in schema["properties"].values())
    assert current["paths"][resource]["get"]["responses"]["405"]["headers"]["Allow"]["schema"]["const"] == "GET, PATCH, DELETE"
