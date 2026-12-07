"""Documentation-only contracts; reuse isolated API fixtures, never contact live services."""

import inspect
import re
from copy import deepcopy

import pytest
from fastapi import FastAPI
from fastapi.openapi.utils import get_openapi
from fastapi.testclient import TestClient
from pydantic import ValidationError
from test_auth import FIELDS, auth, bearer, error  # noqa: F401 - shared fixture/helpers
from test_knowledge_bases import kb  # noqa: F401 - shared fixture

from app.api.openapi import install_openapi
from app.api.routes.auth import router as auth_router
from app.api.routes.knowledge_bases import router as knowledge_router
from app.api.schemas.auth import LoginRequest, RefreshRequest, RegisterRequest
from app.api.schemas.knowledge_bases import CreateKnowledgeBaseRequest
from app.core.config import AuthSettings
from app.domain.knowledge_bases import KNOWLEDGE_BASE_CREATE_PATH
from app.main import create_app, health

AUTH = "/api/v1/auth"
KNOWLEDGE = "/api/v1/knowledge-bases"
OPERATIONS = [
    (f"{AUTH}/register", "post", "账户与认证", "201", False),
    (f"{AUTH}/login", "post", "账户与认证", "200", False),
    (f"{AUTH}/refresh", "post", "账户与认证", "200", False),
    (f"{AUTH}/me", "get", "账户与认证", "200", True),
    (f"{AUTH}/logout", "post", "账户与认证", "200", True),
    (KNOWLEDGE, "get", "知识库管理", "200", True),
    (KNOWLEDGE_BASE_CREATE_PATH, "post", "知识库管理", "201", True),
    ("/health", "get", "服务健康", "200", False),
]


@pytest.fixture
def schema(tmp_path):
    return create_app(AuthSettings(tmp_path / "absent.sqlite3")).openapi()


def resolve(document, spec):
    if "$ref" in spec:
        target = document
        for part in spec["$ref"].removeprefix("#/").split("/"):
            target = target[part.replace("~1", "/").replace("~0", "~")]
        return {**target, **{key: value for key, value in spec.items() if key != "$ref"}}
    return spec


def assert_shape(document, spec, value):
    """Check emitted JSON structure/constraints, not a replacement JSON Schema implementation."""
    spec = resolve(document, spec)
    for union in ("oneOf", "anyOf"):
        if union in spec:
            matches = 0
            for branch in spec[union]:
                try:
                    assert_shape(document, branch, value)
                except AssertionError:
                    continue
                matches += 1
            assert matches == 1 if union == "oneOf" else matches >= 1
            return
    types = {"object": dict, "array": list, "string": str, "integer": int,
             "boolean": bool, "null": type(None)}
    if "type" in spec:
        kinds = spec["type"] if isinstance(spec["type"], list) else [spec["type"]]
        assert type(value) in tuple(types[kind] for kind in kinds), (spec, value)
    if "const" in spec:
        assert value == spec["const"]
    if "enum" in spec:
        assert value in spec["enum"]
    if isinstance(value, dict):
        properties = spec.get("properties", {})
        assert set(spec.get("required", ())) <= value.keys()
        if spec.get("additionalProperties") is False:
            assert value.keys() <= properties.keys()
        for key in value.keys() & properties.keys():
            assert_shape(document, properties[key], value[key])
    elif isinstance(value, list):
        assert len(value) <= spec.get("maxItems", len(value))
        for item in value:
            assert_shape(document, spec.get("items", {}), item)
    elif isinstance(value, str):
        assert spec.get("minLength", 0) <= len(value) <= spec.get("maxLength", len(value))
        if "pattern" in spec:
            assert re.search(spec["pattern"], value)


def assert_described_fields(document, spec, seen=None):
    seen = set() if seen is None else seen
    if "$ref" in spec:
        if spec["$ref"] in seen:
            return
        seen.add(spec["$ref"])
    spec = resolve(document, spec)
    for field in spec.get("properties", {}).values():
        assert re.search("[一-鿿]", field.get("description", "")), field
        assert_described_fields(document, field, seen)
    for key in ("items",):
        if key in spec:
            assert_described_fields(document, spec[key], seen)
    for key in ("anyOf", "oneOf", "allOf"):
        for branch in spec.get(key, []):
            assert_described_fields(document, branch, seen)


def response_content(document, path, method, status):
    return document["paths"][path][method]["responses"][str(status)]["content"]["application/json"]


@pytest.mark.parametrize("path,method,tag,status,protected", OPERATIONS)
def test_original_operation_metadata_references_and_examples(schema, path, method, tag, status, protected):
    operation = schema["paths"][path][method]
    assert operation["tags"] == [tag]
    for field in ("summary", "description"):
        assert re.search("[一-鿿]", operation[field])
    assert operation["security"] == ([{"BearerAuth": []}] if protected else [])
    assert "422" not in operation["responses"]
    for response in operation["responses"].values():
        content = response["content"]["application/json"]
        assert_described_fields(schema, content["schema"])
        assert content["examples"]
        for example in content["examples"].values():
            assert_shape(schema, content["schema"], example["value"])
    success = response_content(schema, path, method, status)
    assert resolve(schema, success["schema"])["type"] == "object"


def test_request_contracts_preserve_strict_defaults_and_processed_name_limit(schema):
    spec = schema["components"]["schemas"]["CreateKnowledgeBaseRequest"]
    assert set(spec["properties"]) == {
        "name", "description", "type", "embedding_model_id", "summary_model_id"}
    assert spec["required"] == ["name"] and spec["additionalProperties"] is False
    for key, field in spec["properties"].items():
        assert field["type"] == "string" and field["description"]
        if key != "name":
            assert field["default"] == ("document" if key == "type" else "")
    name = spec["properties"]["name"]
    assert "maxLength" not in name
    assert name["x-max-length-after-go-whitespace-trim"] == 255
    padded = "\u0085" * 300 + "界" * 255 + "　" * 300
    assert_shape(schema, spec, {"name": padded})
    assert CreateKnowledgeBaseRequest(name=padded).name == "界" * 255
    assert spec["properties"]["description"]["maxLength"] == 4000
    assert spec["properties"]["type"]["enum"] == ["", "document"]
    for field in ("embedding_model_id", "summary_model_id"):
        assert "enum" not in spec["properties"][field]
        assert re.fullmatch(spec["properties"][field]["pattern"], "legal-model")
        assert not re.fullmatch(spec["properties"][field]["pattern"], "a\n")
    with pytest.raises(ValidationError):
        CreateKnowledgeBaseRequest(name=1)
    with pytest.raises(ValidationError):
        CreateKnowledgeBaseRequest(name="valid", unexpected="no")
    body = schema["paths"][KNOWLEDGE_BASE_CREATE_PATH]["post"]["requestBody"]
    assert body["required"] is True
    content = body["content"]["application/json"]
    assert resolve(schema, content["schema"]) == spec
    for example in content["examples"].values():
        assert_shape(schema, spec, example["value"])


def test_auth_character_byte_limits_refresh_alias_and_cr001_multiline_password(schema):
    schemas = schema["components"]["schemas"]
    for name in ("RegisterRequest", "LoginRequest", "RefreshRequest"):
        assert schemas[name]["additionalProperties"] is False
    register = schemas["RegisterRequest"]["properties"]
    login = schemas["LoginRequest"]["properties"]
    assert (register["username"]["minLength"], register["username"]["maxLength"]) == (2, 50)
    assert register["email"]["maxLength"] == login["email"]["maxLength"] == 255
    assert (register["password"]["minLength"], register["password"]["maxLength"]) == (8, 32)
    assert login["password"]["minLength"] == 6 and "maxLength" not in login["password"]
    assert register["password"]["x-max-utf8-bytes"] == login["password"]["x-max-utf8-bytes"] == 72
    for password in ("Abcd\n1234", "1234\r\nAbcd", "Ab1" + "界" * 23):
        body = {**FIELDS, "password": password}
        assert RegisterRequest(**body).password == password
        assert_shape(schema, schemas["RegisterRequest"], body)
    with pytest.raises(ValidationError):
        RegisterRequest(**{**FIELDS, "password": "Ab1" + "界" * 24})
    assert LoginRequest(email=FIELDS["email"], password="123456").password == "123456"
    refresh = schemas["RefreshRequest"]
    assert refresh["required"] == ["refreshToken"] and set(refresh["properties"]) == {"refreshToken"}
    token = refresh["properties"]["refreshToken"]
    assert token["minLength"] == 1 and token["x-max-utf8-bytes"] == 4096
    assert "maxLength" not in token
    assert RefreshRequest(refreshToken="界" * 1365).refreshToken
    with pytest.raises(ValidationError):
        RefreshRequest(refreshToken="界" * 1366)


def test_optional_nullable_and_projection_differences(schema):
    schemas = schema["components"]["schemas"]
    assert "deleted_at" not in schemas["CurrentUser"]["properties"]
    assert "deleted_at" in schemas["User"]["required"]
    created, listed = schemas["KnowledgeBaseCreated"], schemas["KnowledgeBaseListed"]
    assert "creator_name" not in created["properties"]
    assert "creator_name" in listed["properties"] and "creator_name" not in listed["required"]
    assert listed["properties"]["creator_name"]["type"] == "string"
    for field in ("storage_backend_id", "vector_store_id"):
        assert field not in created["required"] and field not in listed["required"]
    for field in ("extract_config", "faq_config", "question_generation_config", "auto_tag_config",
                  "wiki_config", "profile_config", "deleted_at"):
        assert field in created["required"] and created["properties"][field]["type"] == "null"
    assert schemas["CurrentUser"]["properties"]["avatar"]["type"] == ["string", "null"]
    creator = next(p for p in schema["paths"][KNOWLEDGE]["get"]["parameters"] if p["name"] == "creator")
    assert "enum" not in creator["schema"] and "未知值" in creator["description"]


def test_security_error_variants_and_headers(schema):
    assert not schema.get("security")
    scheme = schema["components"]["securitySchemes"]["BearerAuth"]
    assert (scheme["type"], scheme["scheme"], scheme["bearerFormat"]) == ("http", "bearer", "JWT")
    login_401 = response_content(schema, f"{AUTH}/login", "post", 401)
    assert {item["$ref"].rsplit("/", 1)[-1] for item in login_401["schema"]["oneOf"]} == {
        "Error", "LoginCredentialsError"}
    for path, method, _, _, _ in OPERATIONS:
        operation = schema["paths"][path][method]
        parameters = operation.get("parameters", [])
        assert all(p["name"].lower() != "authorization" for p in parameters)
        tenant = [p for p in parameters if p["name"] == "X-Tenant-ID"]
        assert bool(tenant) == (path in (f"{AUTH}/me", KNOWLEDGE, KNOWLEDGE_BASE_CREATE_PATH))
        if tenant:
            assert tenant[0]["required"] is False and tenant[0]["schema"]["type"] == "string"
            assert tenant[0]["schema"]["maxLength"] == 19
            assert "前导零" in tenant[0]["description"]
        for status, response in operation["responses"].items():
            headers = response.get("headers", {})
            assert "WWW-Authenticate" not in headers
            assert ("Retry-After" in headers) == (status == "429")
            if status == "429":
                assert headers["Retry-After"]["schema"]["const"] == "60"
            if path != "/health":
                assert headers["Cache-Control"]["schema"]["const"] == "no-store"
        for path, method in ((KNOWLEDGE, "get"), (KNOWLEDGE_BASE_CREATE_PATH, "post")):
            responses = schema["paths"][path][method]["responses"]
            assert not {"413", "429", "422"} & responses.keys()
            bad = response_content(schema, path, method, 400)
            assert {case["value"]["error"]["code"] for case in bad["examples"].values()} == {1000, 1010}
    health_response = schema["paths"]["/health"]["get"]["responses"]["200"]
    assert health_response["headers"]["X-WeKnora-Implementation"]["schema"]["const"] == "python-fastapi"


def test_lazy_generation_is_database_secret_free_and_instance_isolated(tmp_path, monkeypatch):
    settings = AuthSettings(tmp_path / "never-created.sqlite3")
    application, other = create_app(settings), create_app(settings)
    assert application.openapi_schema is other.openapi_schema is None

    def forbidden(*args, **kwargs):
        pytest.fail("OpenAPI generation must not access services, storage, or token signing")

    monkeypatch.setattr("sqlite3.connect", forbidden)
    monkeypatch.setattr("jwt.encode", forbidden)
    monkeypatch.setattr("app.main.load_secret", forbidden)
    for app in (application, other):
        for service in (app.state.auth_service, app.state.knowledge_base_service, app.state.model_service):
            for name in dir(type(service)):
                if not name.startswith("_") and callable(getattr(service, name)):
                    monkeypatch.setattr(service, name, forbidden)
    first = application.openapi()
    original = deepcopy(first)
    assert application.openapi() is first
    first["components"]["schemas"]["CurrentUser"]["properties"]["email"]["description"] = "mutated"
    assert other.openapi() == original
    assert not settings.db_path.exists() and not list(tmp_path.iterdir())
    with TestClient(other) as client:
        response = client.get("/openapi.json")
        assert response.status_code == 200 and response.json() == original
        docs = client.get("/docs")
        assert docs.status_code == 200 and "SwaggerUIBundle" in docs.text and "/openapi.json" in docs.text


def test_compact_swagger_keeps_schema_and_redirect_urls_behind_proxy(tmp_path):
    application = create_app(AuthSettings(tmp_path / "absent.sqlite3"))
    with TestClient(application, root_path="/weknora") as client:
        docs = client.get("/weknora/docs")
        assert docs.status_code == 200
        assert ".swagger-ui .info" in docs.text and ".swagger-ui .scheme-container" in docs.text
        assert '"url": "/weknora/openapi.json"' in docs.text
        assert 'window.location.origin + "/weknora/docs/oauth2-redirect"' in docs.text
        assert client.get("/weknora/docs/oauth2-redirect").status_code == 200
        assert client.get("/weknora/redoc").status_code == 200
        schema = client.get("/weknora/openapi.json").json()
    assert schema["info"]["description"] == (
        "受保护的接口请先点击 Authorize，使用邮箱密码登录并自动授权；手动令牌入口为折叠备选。"
        "授权仅存当前页面内存，刷新页面后清除，不保存或自动刷新令牌。"
        "撤销文档授权只清除当前文档授权，不会注销服务器会话。"
    )
    assert "不手写 Bearer 前缀" in schema["components"]["securitySchemes"]["BearerAuth"]["description"]


def test_installer_preserves_route_signatures_models_dependencies_and_operation_ids():
    application = FastAPI(redirect_slashes=False)
    application.include_router(auth_router)
    application.include_router(knowledge_router)
    application.add_api_route("/health", health, methods=["GET"])
    routes = [*auth_router.routes, *knowledge_router.routes, application.routes[-1]]

    def snapshot():
        return [(route.path, route.methods.copy(), route.endpoint, inspect.signature(route.endpoint),
                 route.response_model, tuple(route.dependencies), route.dependant,
                 tuple(route.dependant.dependencies), route.status_code) for route in routes]

    before = snapshot()
    baseline = get_openapi(title=application.title, version=application.version, routes=application.routes)
    install_openapi(application)
    documented = application.openapi()
    assert snapshot() == before
    assert documented["info"]["title"] == baseline["info"]["title"]
    assert documented["info"]["version"] == baseline["info"]["version"]
    assert documented["openapi"] == baseline["openapi"]
    for path, method, *_ in OPERATIONS:
        assert documented["paths"][path][method]["operationId"] == baseline["paths"][path][method]["operationId"]


def test_real_success_payloads_match_documentation(kb):  # noqa: F811 - imported pytest fixture
    client, application, _, login, headers = kb
    document = application.openapi()
    assert_shape(document, response_content(document, f"{AUTH}/login", "post", 200)["schema"], login)
    requests = [
        ("get", f"{AUTH}/me", {}, 200),
        ("get", KNOWLEDGE, {}, 200),
        ("post", KNOWLEDGE_BASE_CREATE_PATH, {"json": {"name": "\u0085" * 300 + "界" * 255 + "　" * 300}}, 201),
        ("get", KNOWLEDGE + "?creator=unknown", {}, 200),
        ("post", f"{AUTH}/refresh", {"json": {"refreshToken": login["refresh_token"]}}, 200),
        ("post", f"{AUTH}/logout", {}, 200),
        ("get", "/health", {}, 200),
    ]
    for method, path, kwargs, status in requests:
        response = client.request(method, path, headers=headers, **kwargs)
        assert response.status_code == status, response.text
        content = response_content(document, path.split("?", 1)[0], method, status)
        assert_shape(document, content["schema"], response.json())
    registered = client.post(f"{AUTH}/register", json={
        **FIELDS, "username": "Other docs user", "email": "other-docs@example.com", "password": "Abcd\n1234"})
    assert registered.status_code == 201
    assert_shape(document, response_content(document, f"{AUTH}/register", "post", 201)["schema"], registered.json())


def test_document_generation_does_not_change_failure_priority_or_error_payloads(auth):  # noqa: F811
    client, application, _ = auth
    cases = [
            (KNOWLEDGE_BASE_CREATE_PATH, {}, b"{", 401, 1001),
            (KNOWLEDGE_BASE_CREATE_PATH, bearer("invalid"), b"{", 400, 1000),
            (KNOWLEDGE_BASE_CREATE_PATH + "?unknown=x", {**bearer("invalid"), "X-Tenant-ID": "0"}, b"{", 400, 1010),
            (KNOWLEDGE_BASE_CREATE_PATH + "?unknown=x", {**bearer("invalid"), "Content-Type": "text/plain"}, b"{", 400, 1000),
            (KNOWLEDGE_BASE_CREATE_PATH, {}, b"x" * (1024 * 1024 + 1), 400, 1000),
    ]
    before = []
    for path, headers, body, status, code in cases:
        response = client.post(path, headers={"Content-Type": "application/json", **headers}, content=body)
        error(response, status, code)
        before.append(response.json())
    document = application.openapi()
    for case, expected in zip(cases, before, strict=True):
        path, headers, body, status, code = case
        response = client.post(path, headers={"Content-Type": "application/json", **headers}, content=body)
        error(response, status, code)
        assert response.json() == expected
        content = response_content(document, KNOWLEDGE_BASE_CREATE_PATH, "post", status)
        assert_shape(document, content["schema"], response.json())
        assert response.json() in [item["value"] for item in content["examples"].values()]
    credentials = client.post(f"{AUTH}/login", json={"email": "missing@example.com", "password": "123456"})
    assert credentials.status_code == 401 and credentials.headers["cache-control"] == "no-store"
    assert_shape(document, response_content(document, f"{AUTH}/login", "post", 401)["schema"], credentials.json())
