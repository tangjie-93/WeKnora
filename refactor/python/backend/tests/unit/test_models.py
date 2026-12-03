"""Independent model contracts using only freshly initialized private v7 databases."""

import json
import socket
import sqlite3
from contextlib import contextmanager
from copy import deepcopy

import pytest
from test_auth import auth, bearer, error, register_login, sql  # noqa: F401

from app.repositories import models as repository
from app.services import models as service

PATH = "/api/v1/models"
SAVE_PATH = "/api/v1/models/save"
URL = "https://models.example.com/v1"
BODY = {"name": "independent-model", "type": "KnowledgeQA", "source": "remote",
        "parameters": {"base_url": URL}}


@pytest.fixture
def model(auth):  # noqa: F811
    login = register_login(auth)
    return (*auth, login, bearer(login["token"]))


def create(model, **changes):
    return model[0].post(SAVE_PATH, headers=model[4], json=deepcopy(BODY) | changes)


def listing(model):
    return model[0].get(PATH, headers=model[4])


def seed(model, count, *, tenant=None, builtin=0, deleted=None, prefix="seed"):
    """Insert only test-owned safe records; do not read or copy stored parameters."""
    tenant = tenant or model[3]["active_tenant"]["id"]
    with sqlite3.connect(model[2]) as connection:
        connection.executemany(
            "INSERT INTO models (id,tenant_id,name,type,source,parameters,is_builtin,deleted_at) "
            "VALUES (?,?,?,?,?,?,?,?)",
            [(f"{prefix}-{i:04}", tenant, "seed", "KnowledgeQA", "remote",
              json.dumps({"provider": "generic", "base_url": URL}), builtin, deleted) for i in range(count)],
        )


@pytest.mark.parametrize("kind", ["KnowledgeQA", "Embedding", "Rerank"])
def test_exact_dto_real_persistence_and_no_network(model, monkeypatch, kind):
    assert listing(model).json() == {"success": True, "data": []}

    def forbidden(*_args, **_kwargs):
        pytest.fail("model storage attempted an outbound socket/DNS operation")

    monkeypatch.setattr(socket.socket, "connect", forbidden)
    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(socket, "getaddrinfo", forbidden)
    result = create(model, type=kind)
    assert result.status_code == 201 and result.headers["cache-control"] == "no-store"
    item = result.json()["data"]
    assert item == {
        "id": item["id"], "tenant_id": model[3]["active_tenant"]["id"], "name": BODY["name"],
        "display_name": "", "description": "", "type": kind, "source": "remote", "status": "active",
        "is_default": False, "is_builtin": False, "created_at": item["created_at"],
        "updated_at": item["created_at"],
        "credentials": {"api_key": {"configured": False}, "app_secret": {"configured": False}},
        "parameters": {"base_url": URL, "provider": "generic", "interface_type": "", "parameter_size": "",
                       "supports_vision": False, "embedding_parameters": {
                           "dimension": 0, "truncate_prompt_tokens": 0, "supports_dimension_override": False}},
    }
    assert len(item["id"]) == 36 and item["created_at"].endswith("Z")
    response = listing(model)
    assert response.status_code == 200 and response.headers["cache-control"] == "no-store"
    assert response.json() == {"success": True, "data": [item]}
    assert sql(model[2], "SELECT name,type,status FROM models") == [(BODY["name"], kind, "active")]


@pytest.mark.parametrize("changes", [
    {"name": ""}, {"name": "a b"}, {"name": " x"}, {"name": "x\n"}, {"name": "中"},
    {"name": "x" * 256}, {"display_name": " x "}, {"display_name": "x\x00"},
    {"description": "x" * 4001}, {"description": None}, {"type": ["KnowledgeQA"]},
    {"type": "VLLM"}, {"source": "local"}, {"parameters": None}, {"tenant_id": 1},
    *[{key: ""} for key in ["api_key", "headers", "credentials", "app_secret", "model_name"]],
    *[{"parameters": {"base_url": URL, key: value}} for key, value in [
        ("api_key", {"nested": "fake-secret-sentinel"}), ("app_secret", None),
        ("headers", {}), ("extra_config", {}), ("provider", "unknown"), ("provider", None)]],
])
def test_strict_fields_never_write_or_echo(model, changes):
    result = create(model, **changes)
    error(result, 400, 1000)
    assert result.json()["error"]["message"] == "Invalid model request"
    assert "fake-secret-sentinel" not in result.text
    assert sql(model[2], "SELECT COUNT(*) FROM models") == [(0,)]


def test_supported_provider_and_empty_api_key(model):
    result = create(model, parameters={"base_url": URL, "provider": "openai", "api_key": ""})
    assert result.status_code == 201
    assert result.json()["data"]["parameters"]["provider"] == "openai"
    assert result.json()["data"]["credentials"]["api_key"]["configured"] is False
    assert listing(model).json()["data"] == [result.json()["data"]]


def test_historical_plaintext_api_key_is_not_exposed(model):
    seed(model, 1)
    sql(model[2], "UPDATE models SET parameters=?", (
        json.dumps({"provider": "generic", "base_url": URL, "api_key": "fake-secret-sentinel"}),))
    result = listing(model)
    assert result.status_code == 200
    assert result.json()["data"][0]["credentials"]["api_key"]["configured"] is False
    assert "fake-secret-sentinel" not in result.text


@pytest.mark.parametrize("address", [
    "https://user:fake-secret-sentinel@example.com/v1", "https://example.com?", "https://example.com#",
    "https://example.com?key=fake-secret-sentinel", "https://example.com/%61", "//example.com",
    "HTTPS://example.com", "https://example.com:", "https://example.com:0", "https://example.com:65536",
    "https://example.com:1:2", "https://example.com/../v1", "https://example.com/./v1",
    "https://example.com//v1", "https://example.com/with space", "https://example.com\\v1",
    "https://999.1.1.1", "https://01.2.3.4", "https://[not-ip]", "https://é.example.com",
    "https://-bad.example.com", "https://bad_.example.com", "https://example.com.",
])
def test_url_frozen_rejection(model, address):
    result = create(model, parameters={"base_url": address})
    error(result, 400, 1000)
    assert "fake-secret-sentinel" not in result.text


@pytest.mark.parametrize("address", ["http://localhost", "http://internal:1/v1/", "https://127.0.0.1:65535",
                                      "http://[::1]/v1", "https://example.com/_a-b.~9", URL])
def test_url_syntax_only_accepts_local_addresses_without_connecting(model, address, monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *_: pytest.fail("unexpected DNS"))
    result = create(model, parameters={"base_url": address})
    assert result.status_code == 201 and result.json()["data"]["parameters"]["base_url"] == address


@pytest.mark.parametrize("raw", [b'null', b'[]', b'1', b'{"name":"a","name":"b"}',
                                  b'{"parameters":{"base_url":"a","base_url":"b"}}', b'{"name":NaN}',
                                  b'{"name":"\\ud800"}', b'{"name":"\xff"}', b'{}{}'])
def test_raw_json_strictness(model, raw):
    error(model[0].post(SAVE_PATH, headers=model[4] | {"Content-Type": "application/json"}, content=raw), 400, 1000)


def test_exact_body_limit_and_queries_content_type(model):
    raw = json.dumps(BODY, separators=(",", ":")).encode()
    assert model[0].post(SAVE_PATH, headers=model[4] | {"Content-Type": "application/json"},
                         content=raw + b" " * (16384 - len(raw))).status_code == 201
    result = model[0].post(SAVE_PATH, headers=model[4] | {"Content-Type": "application/json"},
                           content=raw + b" " * (16385 - len(raw)))
    error(result, 400, 1000)
    assert result.json()["error"]["message"] == "Model request body exceeds 16 KiB"
    for method in ("GET", "POST"):
        path = SAVE_PATH if method == "POST" else PATH
        error(model[0].request(method, path + "?limit=1", headers=model[4],
                               **({"json": BODY} if method == "POST" else {})), 400, 1000)
    error(model[0].post(SAVE_PATH, headers=model[4] | {"Content-Type": "text/plain"}, content=raw), 400, 1000)


@pytest.mark.parametrize("role", ["owner", "admin", "contributor", "viewer"])
def test_real_roles_and_hidden_address(model, role, monkeypatch):
    seed(model, 1)
    sql(model[2], "UPDATE tenant_members SET role=?", (role,))
    trace = []
    original = service.connect_auth_database

    @contextmanager
    def tracked(settings):
        with original(settings) as connection:
            connection.set_trace_callback(trace.append)
            yield connection

    monkeypatch.setattr(service, "connect_auth_database", tracked)
    response = listing(model)
    assert response.status_code == 200
    assert response.json()["data"][0]["parameters"]["base_url"] == (URL if role in ("owner", "admin") else "")
    projections = [statement for statement in trace if statement.startswith("WITH classified")]
    assert len(projections) == 1
    if role in ("contributor", "viewer"):
        assert "NULL AS base_url" in projections[0]
        assert "json_extract(m.parameters, '$.base_url')" not in projections[0]
        error(create(model), 403, 1002)
    else:
        assert create(model).status_code == 201


@pytest.mark.parametrize("mutation,status,code", [
    ("missing", 401, 1001), ("revoked", 401, 1001), ("expired", 401, 1001),
    ("member", 403, 1002), ("tenant", 403, 1002), ("header", 400, 1010), ("user", 401, 1001),
])
def test_auth_both_operations(model, mutation, status, code):
    headers = dict(model[4])
    if mutation == "missing":
        headers = {}
    elif mutation == "revoked":
        sql(model[2], "UPDATE auth_tokens SET is_revoked=1")
    elif mutation == "expired":
        sql(model[2], "UPDATE auth_tokens SET expires_at='2000-01-01 00:00:00'")
    elif mutation == "member":
        sql(model[2], "UPDATE tenant_members SET status='inactive'")
    elif mutation == "user":
        sql(model[2], "UPDATE users SET is_active=0")
    else:
        headers["X-Tenant-ID"] = "-1" if mutation == "header" else str(model[3]["active_tenant"]["id"] + 1)
    for method in ("GET", "POST"):
        path = SAVE_PATH if method == "POST" else PATH
        error(model[0].request(method, path, headers=headers, **({"json": BODY} if method == "POST" else {})), status, code)
    assert sql(model[2], "SELECT COUNT(*) FROM models") == [(0,)]


@pytest.mark.parametrize("value", [None, "", sqlite3.Binary(b"broken")])
@pytest.mark.parametrize("good_count", [0, 1, 99])
def test_cr001_real_original_nullable_pk_not_skipped_or_written(model, value, good_count):
    seed(model, good_count)
    seed(model, 1, prefix="broken")
    sql(model[2], "UPDATE models SET id=? WHERE id='broken-0000'", (value,))
    for response in (listing(model), create(model)):
        error(response, 500, 1007)
        assert response.json()["error"]["message"] == "Model storage failure"
    assert sql(model[2], "SELECT COUNT(*) FROM models") == [(good_count + 1,)]


def test_numeric_text_affinity_is_real_string(model):
    seed(model, 1)
    sql(model[2], "UPDATE models SET id=123")
    assert sql(model[2], "SELECT typeof(id) FROM models") == [("text",)]
    assert listing(model).json()["data"][0]["id"] == "123"


@pytest.mark.parametrize("parameters,status", [
    ({"app_secret": "fake-secret-sentinel"}, 503),
    ({"api_key": 5}, 500), ({"api_key": []}, 500), ({"supports_vision": 1}, 500),
    ({"supports_vision": True}, 503), ({"context_window": 1.0}, 500),
    ({"context_window": 2**63}, 500), ({"context_window": True}, 500),
    ({"context_window": 1}, 503), ({"custom_headers": {"a": "fake-secret-sentinel"}}, 503),
    ({"custom_headers": {"a": 1}}, 500), ({"spec": {}}, 503), ({"spec": {"input": [1]}}, 500),
    ({"spec": {"reasoning": 1}}, 500), ({"extra_config": {"a": None}}, 503),
    ({"unknown": {"x": "fake-secret-sentinel"}}, 503), ({"provider": ""}, 503),
    ({"base_url": "https://user:fake-secret-sentinel@example.com"}, 503),
    ({"embedding_parameters": {"dimension": "0"}}, 500),
    ({"embedding_parameters": {"dimension": 10}}, 503),
])
def test_historical_types_before_subset_and_no_secret_echo(model, parameters, status):
    seed(model, 1)
    sql(model[2], "UPDATE models SET parameters=?", (json.dumps({"provider": "generic", "base_url": URL} | parameters),))
    result = listing(model)
    error(result, status, 1007 if status == 500 else 1008)
    assert "fake-secret-sentinel" not in result.text


@pytest.mark.parametrize("raw,status", [
    ('{"provider":"generic","base_url":"' + URL + '","api_key":null}', 200),
    ('{"provider":"generic","base_url":"' + URL + '","embedding_parameters":null,"spec":null}', 200),
    ('{"provider":"generic","base_url":"' + URL + '","context_window":null,"custom_headers":{}}', 200),
    ('{"provider":"generic","provider":"generic","base_url":"' + URL + '"}', 503),
    ('{"provider":"generic","base_url":"' + URL + '","api_key":"\\ud800"}', 500),
    ('{"padding":"' + 'x' * 16385 + '"}', 503), ('not json', 500), ('[]', 500), ('null', 503),
])
def test_go_nullable_duplicate_large_json_classification(model, raw, status):
    seed(model, 1)
    sql(model[2], "UPDATE models SET parameters=?, description=NULL,created_at=NULL,updated_at=NULL", (raw,))
    response = listing(model)
    assert response.status_code == status
    if status == 200:
        assert response.json()["data"][0]["created_at"] == "0001-01-01T00:00:00Z"
        assert response.json()["data"][0]["description"] == ""
    else:
        error(response, status, 1007 if status == 500 else 1008)


@pytest.mark.parametrize("field,value,status", [("type", "VLLM", 503), ("source", "local", 503),
    ("managed_by", "system", 503), ("status", "downloading", 503), ("is_default", 1, 503),
    ("is_default", 2, 500), ("created_at", "yesterday", 500), ("name", sqlite3.Binary(b"bad"), 500)])
def test_metadata_original_type_classification(model, field, value, status):
    seed(model, 1)
    # Identifiers come exclusively from the fixed test parameter list, never user input.
    sql(model[2], f"UPDATE models SET {field}=?", (value,))
    error(listing(model), status, 1007 if status == 500 else 1008)


def test_capacity_two_batches_no_omission_and_queryplan(model, monkeypatch):
    seed(model, 50, prefix="a")
    seed(model, 50, prefix="z")
    seed(model, 300, tenant=999, prefix="b-other")
    seed(model, 300, builtin=1, prefix="c-builtin")
    seed(model, 300, deleted="2026-01-01", prefix="d-deleted")
    original = service.connect_auth_database
    trace = []
    connections = []

    @contextmanager
    def tracked(settings):
        with original(settings) as connection:
            connections.append(connection)
            connection.set_trace_callback(trace.append)
            yield connection

    monkeypatch.setattr(service, "connect_auth_database", tracked)
    result = listing(model)
    assert result.status_code == 200
    assert {row["id"] for row in result.json()["data"]} == {f"{p}-{i:04}" for p in ("a", "z") for i in range(50)}
    assert len(connections) == 1
    assert len([s for s in trace if s.startswith("SELECT id FROM models")]) == 1
    assert len([s for s in trace if s.startswith("SELECT id, tenant_id")]) == 2
    assert len([s for s in trace if s.startswith("WITH classified")]) == 1
    assert all("SELECT *" not in s and "SELECT parameters" not in s for s in trace)
    plan = sql(model[2], "EXPLAIN QUERY PLAN SELECT id FROM models ORDER BY id LIMIT 1001")
    assert any("COVERING INDEX sqlite_autoindex_models" in row[3] for row in plan)
    assert all("TEMP B-TREE" not in row[3] for row in plan)
    error(create(model), 400, 1000)
    seed(model, 1, tenant=999, prefix="overflow")
    error(listing(model), 503, 1008)
    error(create(model), 503, 1008)
    assert sql(model[2], "SELECT COUNT(*) FROM models") == [(1001,)]


def test_global_capacity_includes_invisible_rows_and_precedes_bad_pk(model):
    seed(model, 400, tenant=999, prefix="other")
    seed(model, 300, builtin=1, prefix="builtin")
    seed(model, 300, deleted="2026-01-01", prefix="deleted")
    assert listing(model).json() == {"success": True, "data": []}
    response = create(model)
    error(response, 400, 1000)
    assert response.json()["error"]["message"] == "Model database capacity reached"
    seed(model, 1, prefix="overflow")
    sql(model[2], "UPDATE models SET id=NULL WHERE id='overflow-0000'")
    response = listing(model)
    error(response, 503, 1008)
    assert response.json()["error"]["message"] == "Model database exceeds supported capacity"


def test_tenant_100_101_limit_not_truncation(model):
    seed(model, 100)
    assert len(listing(model).json()["data"]) == 100
    error(create(model), 400, 1000)
    seed(model, 1, prefix="overflow")
    error(listing(model), 503, 1008)
    error(create(model), 503, 1008)
    assert sql(model[2], "SELECT COUNT(*) FROM models") == [(101,)]


@pytest.mark.parametrize("fault", ["readback", "commit"])
def test_single_connection_rollback_before_confirmation(model, monkeypatch, fault):
    original = service.connect_auth_database
    connections, events = [], []

    class Proxy:
        def __init__(self, connection):
            self.connection = connection

        def __getattr__(self, name):
            return getattr(self.connection, name)

        def commit(self):
            events.append("commit")
            if fault == "commit":
                raise sqlite3.OperationalError("fake-private-database-failure")
            self.connection.commit()

        def rollback(self):
            events.append("rollback")
            self.connection.rollback()

    @contextmanager
    def tracked(settings):
        with original(settings) as connection:
            connections.append(connection)
            yield Proxy(connection)

    monkeypatch.setattr(service, "connect_auth_database", tracked)
    if fault == "readback":
        def fail(*_args):
            raise sqlite3.OperationalError("fake-private-database-failure")
        monkeypatch.setattr(repository, "read_model", fail)
    result = create(model)
    error(result, 500, 1007)
    assert len(connections) == 1 and events[-1] == "rollback"
    assert "fake-private" not in result.text
    assert sql(model[2], "SELECT COUNT(*) FROM models") == [(0,)]


def test_other_real_user_space_and_revoked_token(model):
    assert create(model).status_code == 201
    fields = {"username": "Independent B", "email": "model-b@example.com", "password": "Isolated-test-8"}
    assert model[0].post("/api/v1/auth/register", json=fields).status_code == 201
    other = model[0].post("/api/v1/auth/login", json={k: fields[k] for k in ("email", "password")}).json()
    assert model[0].get(PATH, headers=bearer(other["token"])).json()["data"] == []
    error(model[0].get(PATH, headers=bearer(other["token"]) | {
        "X-Tenant-ID": str(model[3]["active_tenant"]["id"])}), 403, 1002)
    assert model[0].post("/api/v1/auth/logout", headers=bearer(model[3]["refresh_token"])).status_code == 200
    error(listing(model), 401, 1001)
