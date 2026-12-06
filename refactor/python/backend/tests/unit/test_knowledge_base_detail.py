"""Detail contracts against owned SQLite prefix databases, never user data."""

import asyncio
import json
import sqlite3
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event

import pytest
from test_auth import auth, bearer, error, sql  # noqa: F401
from test_knowledge_bases import create, listing, seed
from test_knowledge_bases import kb as kb_fixture

kb = kb_fixture  # pytest discovers the existing fixture; no duplicate resource ownership.

from app.core.knowledge_limits import KnowledgeBaseBodyLimitMiddleware
from app.repositories import knowledge_bases as repository
from app.services import knowledge_bases as service

PATH = "/api/v1/knowledge-bases"


def detail(kb, identifier, **kwargs):
    return kb[0].get(f"{PATH}/{identifier}", headers=kwargs.pop("headers", kb[4]), **kwargs)


def test_created_detail_persists_across_client_and_is_read_only(kb, monkeypatch):
    created = create(kb, name="真实持久化", description="原样\n描述").json()["data"]
    identifier = created["id"]
    before = sql(kb[2], "SELECT COUNT(*) FROM audit_logs")
    connections, traces = [], []
    original = service.connect_auth_database

    @contextmanager
    def spy(settings):
        with original(settings) as connection:
            connections.append(connection)
            connection.set_trace_callback(traces.append)
            yield connection

    monkeypatch.setattr(service, "connect_auth_database", spy)
    result = detail(kb, identifier)
    assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
    assert result.json() == {"success": True, "data": {
        **created, "creator_name": kb[3]["user"]["username"]}}
    assert len(connections) == 1 and traces.count("BEGIN") == 1 and "ROLLBACK" in traces
    assert next(i for i, statement in enumerate(traces) if "auth_tokens" in statement) > traces.index("BEGIN")
    assert not any(statement.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE", "COMMIT"))
                   for statement in traces)
    assert not any("profile_config" in statement or "FROM models" in statement or "LIMIT 101" in statement
                   for statement in traces)
    assert sql(kb[2], "SELECT COUNT(*) FROM audit_logs") == before
    assert sql(kb[2], "SELECT name, description FROM knowledge_bases WHERE id = ?", (identifier,)) == [
        ("真实持久化", "原样\n描述")]


@pytest.mark.parametrize("role", ["owner", "admin", "contributor", "viewer"])
def test_all_roles_read_non_creator(kb, role):
    identifier = create(kb).json()["data"]["id"]
    sql(kb[2], "UPDATE knowledge_bases SET creator_id = ?", ("another-creator",))
    sql(kb[2], "UPDATE tenant_members SET role = ?", (role,))
    assert detail(kb, identifier).status_code == 200
    assert detail(kb, identifier).json()["data"]["creator_id"] == "another-creator"


@pytest.mark.parametrize("hidden", ["foreign", "deleted", "temporary", "missing"])
def test_inaccessible_resources_have_identical_404(kb, hidden):
    identifier = create(kb).json()["data"]["id"]
    if hidden == "foreign":
        sql(kb[2], "UPDATE knowledge_bases SET tenant_id = tenant_id + 1")
    elif hidden == "deleted":
        sql(kb[2], "UPDATE knowledge_bases SET deleted_at = '2020-01-01'")
    elif hidden == "temporary":
        sql(kb[2], "UPDATE knowledge_bases SET is_temporary = 1")
    else:
        identifier = str(uuid.uuid4())
    response = detail(kb, identifier)
    error(response, 404, 1003)
    assert response.json()["error"]["message"] == "knowledge base not found"


@pytest.mark.parametrize("mutation,status,code", [
    ("missing", 401, 1001), ("invalid", 401, 1001), ("revoked", 401, 1001),
    ("expired", 401, 1001), ("user", 401, 1001), ("member", 403, 1002),
    ("workspace", 403, 1002), ("mismatch", 403, 1002), ("badheader", 400, 1010),
    ("longtoken", 400, 1010),
])
def test_authentication_before_resource_read(kb, monkeypatch, mutation, status, code):
    identifier = create(kb).json()["data"]["id"]
    headers = dict(kb[4])
    if mutation == "missing":
        headers = {}
    elif mutation == "invalid":
        headers = bearer("invalid")
    elif mutation == "revoked":
        sql(kb[2], "UPDATE auth_tokens SET is_revoked = 1")
    elif mutation == "expired":
        sql(kb[2], "UPDATE auth_tokens SET expires_at = '2000-01-01'")
    elif mutation == "user":
        sql(kb[2], "UPDATE users SET is_active = 0")
    elif mutation == "member":
        sql(kb[2], "UPDATE tenant_members SET status = 'inactive'")
    elif mutation == "workspace":
        sql(kb[2], "UPDATE tenants SET status = 'inactive'")
    elif mutation == "mismatch":
        headers["X-Tenant-ID"] = str(kb[3]["active_tenant"]["id"] + 1)
    elif mutation == "badheader":
        headers["X-Tenant-ID"] = "-1"
    else:
        headers = bearer("x" * 4097)
    monkeypatch.setattr(repository, "find_visible_knowledge_base", lambda *args: pytest.fail("resource probed"))
    error(detail(kb, identifier, headers=headers), status, code)


@pytest.mark.parametrize("identifier", ["not-a-uuid", "CREATE", "1" * 36, "11111111-1111-4111-8111-11111111111g"])
def test_invalid_ids_are_400_not_method_errors(kb, identifier):
    error(detail(kb, identifier), 400, 1000)
    error(detail(kb, identifier, headers={}), 401, 1001)


@pytest.mark.parametrize("query", ["?creator=", "?creator=all&creator=mine", "?agent_id=x", "?x", "?page=1"])
def test_detail_rejects_all_query_items(kb, query):
    identifier = create(kb).json()["data"]["id"]
    error(detail(kb, identifier + query), 400, 1000)
    assert detail(kb, identifier + "?").status_code == 200


@pytest.mark.parametrize("method", ["GET", "HEAD", "OPTIONS", "PUT", "PATCH", "DELETE", "TRACE", "CONNECT", "PROPFIND", "CUSTOM"])
def test_exact_create_barrier_never_calls_receive_or_downstream(kb, method):
    messages = []

    async def forbidden(*args):
        pytest.fail("create barrier called receive/downstream")

    async def send(message):
        messages.append(message)

    scope = {"type": "http", "path": PATH + "/create", "method": method,
             "query_string": b"creator=invalid", "headers": [(b"x-tenant-id", b"invalid"),
             (b"content-length", b"99999999")]}
    asyncio.run(KnowledgeBaseBodyLimitMiddleware(forbidden)(scope, forbidden, send))
    assert messages[0]["status"] == 405
    headers = dict(messages[0]["headers"])
    assert headers[b"allow"] == b"POST" and headers[b"cache-control"] == b"no-store"
    assert json.loads(messages[1]["body"]) == {"detail": "Method Not Allowed"}
    response = kb[0].request(method, PATH + "/create?x=bad", headers={"X-Tenant-ID": "invalid"}, content=b"x")
    assert response.status_code == 405 and response.headers["allow"] == "POST"
    assert response.headers["cache-control"] == "no-store"
    assert response.content == b"" if method == "HEAD" else response.json() == {"detail": "Method Not Allowed"}


@pytest.mark.parametrize("method", ["HEAD", "OPTIONS", "POST", "PROPFIND"])
def test_ordinary_detail_method_allow_get_patch_delete(kb, method):
    response = kb[0].request(method, f"{PATH}/{uuid.uuid4()}")
    assert response.status_code == 405 and response.headers["allow"] == "GET, PATCH, DELETE"
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("suffix", ["/create/", "/create/x", "/not-a-uuid/nested", f"/{uuid.uuid4()}/"])
def test_unknown_nested_and_trailing_paths_remain_framework_404(kb, suffix):
    response = kb[0].get(PATH + suffix)
    assert response.status_code == 404 and response.json() == {"detail": "Not Found"}


def test_detail_has_no_list_capacity_probe(kb):
    identifier = seed(kb, 101)
    error(listing(kb), 503, 1008)
    assert detail(kb, identifier).status_code == 200


def test_detail_real_statistics_current_user_pin_and_nullable_creator(kb):
    identifier = create(kb).json()["data"]["id"]
    tenant, user = kb[3]["active_tenant"]["id"], kb[3]["user"]["id"]
    for number, (status, deleted, foreign) in enumerate([
        ("pending", None, 0), ("processing", None, 0), ("processed", None, 0),
        ("pending", "2020-01-01", 0), ("pending", None, 1),
    ]):
        sql(kb[2], "INSERT INTO knowledges (id,tenant_id,knowledge_base_id,type,title,source,parse_status,deleted_at) "
            "VALUES (?,?,?,?,?,?,?,?)", (f"doc-{number}", tenant + foreign, identifier, "file", "test", "test", status, deleted))
        sql(kb[2], "INSERT INTO chunks (id,tenant_id,knowledge_base_id,knowledge_id,content,chunk_index,start_at,end_at,"
            "deleted_at) VALUES (?,?,?,?,?,?,?,?,?)", (f"chunk-{number}", tenant + foreign, identifier,
            f"doc-{number}", "test", 0, 0, 4, deleted))
        sql(kb[2], "INSERT INTO kb_shares (id,knowledge_base_id,organization_id,shared_by_user_id,source_tenant_id,"
            "deleted_at) VALUES (?,?,?,?,?,?)", (f"share-{number}", identifier, "owned-org", user, tenant + foreign, deleted))
    sql(kb[2], "INSERT INTO user_kb_pins (tenant_id,user_id,kb_id,pinned_at) VALUES (?,?,?,?)",
        (tenant, "other", identifier, "2030-01-01T00:00:00Z"))
    row = detail(kb, identifier).json()["data"]
    assert [row[key] for key in ("knowledge_count", "chunk_count", "processing_count", "share_count")] == [3, 3, 2, 3]
    assert row["is_processing"] is True and row["is_pinned"] is False and row["pinned_at"] is None
    assert row["creator_name"] == kb[3]["user"]["username"]
    sql(kb[2], "INSERT INTO user_kb_pins (tenant_id,user_id,kb_id,pinned_at) VALUES (?,?,?,?)",
        (tenant, user, identifier, "2020-01-01T00:00:00Z"))
    sql(kb[2], "UPDATE knowledge_bases SET creator_id = NULL, description = NULL")
    row = detail(kb, identifier).json()["data"]
    assert row["is_pinned"] is True and row["pinned_at"] == "2020-01-01T00:00:00Z"
    assert row["creator_id"] == row["description"] == "" and "creator_name" not in row
    assert sql(kb[2], "SELECT creator_id, description FROM knowledge_bases") == [(None, None)]


@pytest.mark.parametrize("column,value,status,code", [
    ("vlm_config", '{"api_key":"synthetic-secret"}', 503, 1008),
    ("cos_config", '{"secret_key":"synthetic-secret"}', 503, 1008),
    ("vlm_config", '{"api_key":3}', 500, 1007), ("chunking_config", "{", 500, 1007),
    ("embedding_model_id", "synthetic-model", 503, 1008), ("updated_at", "not-time", 500, 1007),
])
def test_detail_corruption_and_supported_scope_do_not_leak(kb, column, value, status, code):
    identifier = create(kb).json()["data"]["id"]
    sql(kb[2], f"UPDATE knowledge_bases SET {column} = ?", (value,))
    response = detail(kb, identifier)
    error(response, status, code)
    assert "synthetic-secret" not in response.text and "synthetic-model" not in response.text


def test_detail_unexpected_and_aggregation_errors_are_safe(kb, monkeypatch):
    identifier = create(kb).json()["data"]["id"]
    for exception in (sqlite3.IntegrityError("private-detail"), RuntimeError("private-detail")):
        def fail(*args, failure=exception):
            raise failure
        monkeypatch.setattr(repository, "load_list_metadata", fail)
        response = detail(kb, identifier)
        error(response, 500, 1007)
        assert "private-detail" not in response.text


@pytest.mark.parametrize("value", ["", "0", "-1", "+1", "1.0", "1 ", "1" * 20, "１２"])
def test_detail_space_header_boundaries(kb, value):
    error(detail(kb, str(uuid.uuid4()), headers={**kb[4], "X-Tenant-ID": value.encode("utf-8")}), 400, 1010)


def test_detail_get_never_consumes_body(kb):
    identifier = create(kb).json()["data"]["id"]
    messages = []

    async def forbidden_receive():
        pytest.fail("detail GET must not consume request body")

    async def send(message):
        messages.append(message)

    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
             "method": "GET", "scheme": "http", "path": f"{PATH}/{identifier}", "root_path": "",
             "raw_path": f"{PATH}/{identifier}".encode(), "query_string": b"",
             "headers": [(b"authorization", kb[4]["Authorization"].encode()),
                         (b"content-length", b"999999999")],
             "client": ("127.0.0.1", 1), "server": ("testserver", 80)}
    asyncio.run(kb[1](scope, forbidden_receive, send))
    assert messages[0]["status"] == 200
    assert json.loads(messages[1]["body"])["data"]["id"] == identifier


def test_detail_openapi_complete_and_instance_cached(kb):
    schema = kb[1].openapi()
    assert kb[1].openapi() is schema
    operation = schema["paths"][PATH + "/{id}"]["get"]
    assert set(operation["responses"]) == {"200", "400", "401", "403", "404", "405", "500", "503"}
    assert "requestBody" not in operation
    assert not any(parameter["in"] == "query" for parameter in operation["parameters"])
    for response in operation["responses"].values():
        assert "Cache-Control" in response["headers"]
    assert "Allow" in operation["responses"]["405"]["headers"]
    fields = schema["components"]["schemas"]["KnowledgeBaseDetail"]["properties"]
    assert {"knowledge_count", "processing_count", "creator_name", "storage_config", "vlm_config"} <= fields.keys()
    assert set(schema["paths"][PATH + "/create"]) == {"post"}


@pytest.mark.parametrize("statement,status,code", [
    ("DELETE FROM users",401,1001),
    ("UPDATE users SET deleted_at = '2020-01-01'",401,1001),
    ("DELETE FROM tenant_members",403,1002),
    ("UPDATE tenant_members SET deleted_at = '2020-01-01'",403,1002),
    ("UPDATE tenant_members SET role = 'invalid'",403,1002),
    ("DELETE FROM tenants",403,1002),
    ("UPDATE tenants SET deleted_at = '2020-01-01'",403,1002),
])
def test_detail_removed_identity_member_workspace_never_probes_resource(kb, monkeypatch, statement, status, code):
    identifier=create(kb).json()["data"]["id"]
    sql(kb[2],statement)
    monkeypatch.setattr(repository,"find_visible_knowledge_base",lambda *args:pytest.fail("unauthorized resource probe"))
    error(detail(kb,identifier),status,code)


def test_detail_real_database_busy_lock_is_safe_503_and_recovers(kb):
    identifier=create(kb).json()["data"]["id"]
    with sqlite3.connect(kb[2],isolation_level=None) as lock:
        lock.execute("PRAGMA journal_mode=DELETE")
        lock.execute("BEGIN EXCLUSIVE")
        try:
            response=detail(kb,identifier)
            error(response,503,1008)
            assert response.json()["error"]["message"] == "Knowledge base service unavailable"
        finally:
            lock.rollback()
    assert detail(kb,identifier).status_code == 200


def test_detail_revocation_concurrent_with_authorized_read_uses_single_snapshot(kb, monkeypatch):
    identifier=create(kb).json()["data"]["id"]
    sql(kb[2],"PRAGMA journal_mode=WAL")
    entered,release=Event(),Event()
    original=repository.find_visible_knowledge_base

    def paused(connection,tenant,resource):
        entered.set()
        assert release.wait(timeout=10), "owned revocation writer did not release reader"
        return original(connection,tenant,resource)

    monkeypatch.setattr(repository,"find_visible_knowledge_base",paused)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending=pool.submit(detail,kb,identifier)
        try:
            assert entered.wait(timeout=10), "reader never reached authorized snapshot"
            sql(kb[2],"UPDATE auth_tokens SET is_revoked=1")
        finally:
            release.set()
        response=pending.result(timeout=10)
    assert response.status_code == 200
    monkeypatch.setattr(repository,"find_visible_knowledge_base",lambda *args:pytest.fail("revoked identity probed resource"))
    error(detail(kb,identifier),401,1001)
