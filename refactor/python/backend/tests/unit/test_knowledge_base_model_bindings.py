"""Model association API contracts against existing private per-test SQLite fixtures."""

import json
import re
import socket
import sqlite3
from contextlib import contextmanager

import pytest
from test_auth import auth, error, sql  # noqa: F401
from test_knowledge_base_delete import seed_record
from test_knowledge_base_detail import detail
from test_knowledge_base_patch import patch, row
from test_knowledge_bases import create, listing, seed
from test_knowledge_bases import kb as kb_fixture

from app.repositories import knowledge_bases as repository
from app.services import knowledge_bases as service

kb = kb_fixture


def model(kb, identifier="embed", purpose="Embedding", **changes):
    fields = {"id": identifier, "tenant_id": kb[3]["active_tenant"]["id"], "name": "safe-model",
              "display_name": "安全名称", "type": purpose, "source": "remote", "status": "active",
              "parameters": json.dumps({"provider": "generic", "base_url": "https://synthetic.example/v1",
                                        "api_key": "synthetic-binding-secret"}), **changes}
    with sqlite3.connect(kb[2]) as connection:
        connection.execute(f"INSERT INTO models ({','.join(fields)}) VALUES ({','.join('?' for _ in fields)})",
                           list(fields.values()))
    return identifier


def test_dual_binding_persistence_readback_replace_clear_omit_and_audit(kb, monkeypatch, caplog):
    model(kb)
    model(kb, "qa", "KnowledgeQA")
    model(kb, "embed-2")
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a: pytest.fail("outbound DNS"))
    monkeypatch.setattr(socket.socket, "connect", lambda *a: pytest.fail("outbound model connection"))
    response = create(kb, embedding_model_id="embed", summary_model_id="qa")
    assert response.status_code == 201
    item = response.json()["data"]
    identifier = item["id"]
    for key, purpose in (("embedding", "Embedding"), ("summary", "KnowledgeQA")):
        binding = item["model_bindings"][key]
        assert set(binding) == {"configured", "status", "model"}
        assert binding["configured"] is True and binding["status"] == "configured_unchecked"
        assert set(binding["model"]) == {"id", "name", "display_name", "type", "status"}
        assert binding["model"]["type"] == purpose
    assert detail(kb, identifier).json()["data"]["model_bindings"] == item["model_bindings"]
    assert listing(kb).json()["data"][0]["model_bindings"] == item["model_bindings"]
    assert sql(kb[2], "SELECT embedding_model_id,summary_model_id FROM knowledge_bases") == [("embed", "qa")]
    result = patch(kb, identifier, {"embedding_model_id": "embed-2", "name": "renamed"})
    assert result.status_code == 200 and result.json()["data"]["summary_model_id"] == "qa"
    sql(kb[2], "DELETE FROM models WHERE id = 'qa'")
    assert patch(kb, identifier, {"description": "only description"}).json()["data"]["summary_model_id"] == "qa"
    assert patch(kb, identifier, {"summary_model_id": ""}).json()["data"]["model_bindings"]["summary"] == {
        "configured": False, "status": "unconfigured", "model": None}
    # Rebuild the service and read via a new connection, rather than trusting response/cache.
    rebuilt = service.KnowledgeBaseService(kb[1].state.auth_service)
    persisted = rebuilt.get(kb[3]["token"], None, identifier)
    assert persisted["embedding_model_id"] == "embed-2" and persisted["summary_model_id"] == ""
    audits = sql(kb[2], "SELECT details FROM audit_logs WHERE action = 'kb.updated' ORDER BY rowid")
    assert json.loads(audits[0][0])["changed_fields"] == ["name", "embedding_model_id"]
    for text in [response.text, result.text, str(audits), caplog.text]:
        assert "synthetic-binding-secret" not in text and "synthetic.example" not in text


@pytest.mark.parametrize("field", ["embedding_model_id", "summary_model_id"])
@pytest.mark.parametrize("value", [None, True, 1, [], {}, " bad", "a\n", "a" * 65, "中", "_bad", "a/b"])
def test_id_types_and_boundaries_never_write(kb, field, value):
    identifier = create(kb).json()["data"]["id"]
    before = row(kb, identifier)
    for response in [create(kb, **{field: value}), patch(kb, identifier, {field: value})]:
        error(response, 400, 1000)
        assert row(kb, identifier) == before
    assert sql(kb[2], "SELECT COUNT(*) FROM knowledge_bases") == [(1,)]


@pytest.mark.parametrize("identifier", ["A", "a" * 64, "a-._:Z9"])
def test_valid_id_boundaries_not_uuid_only(kb, identifier):
    model(kb, identifier)
    assert create(kb, embedding_model_id=identifier).status_code == 201


@pytest.mark.parametrize("mutation,status,code", [
    ({"type": "KnowledgeQA"}, 400, 1000), ({"type": "Rerank"}, 400, 1000),
    ({"status": "inactive"}, 503, 1008), ({"tenant_id": 9999}, 404, 1003),
    ({"is_builtin": 1}, 404, 1003), ({"deleted_at": "2020-01-01"}, 404, 1003),
    ({"managed_by": "owned-manager"}, 404, 1003),
    ({"parameters": '{"base_url":"https://synthetic.example/v1","extra":1}'}, 503, 1008),
    ({"parameters": "{"}, 500, 1007),
])
def test_model_authorization_classification_and_second_model_failure_atomicity(kb, mutation, status, code):
    model(kb, "qa", "KnowledgeQA")
    model(kb, **mutation)
    # The valid first model cannot leave a partial row when the second model fails.
    response = create(kb, summary_model_id="qa", embedding_model_id="embed")
    error(response, status, code)
    assert sql(kb[2], "SELECT COUNT(*) FROM knowledge_bases") == [(0,)]
    identifier = create(kb).json()["data"]["id"]
    before = row(kb, identifier)
    response = patch(kb, identifier, {"name": "must rollback", "summary_model_id": "qa", "embedding_model_id": "embed"})
    error(response, status, code)
    assert row(kb, identifier) == before
    assert sql(kb[2], "SELECT COUNT(*) FROM audit_logs WHERE action = 'kb.updated'") == [(0,)]
    assert "synthetic" not in response.text


def test_second_summary_failure_rolls_back_first_embedding(kb):
    model(kb)
    response = create(kb, embedding_model_id="embed", summary_model_id="missing")
    error(response, 404, 1003)
    assert sql(kb[2], "SELECT COUNT(*) FROM knowledge_bases") == [(0,)]
    identifier = create(kb).json()["data"]["id"]
    before = row(kb, identifier)
    error(patch(kb, identifier, {"embedding_model_id": "embed", "summary_model_id": "missing"}), 404, 1003)
    assert row(kb, identifier) == before


@pytest.mark.parametrize("mutation", ["missing", "foreign", "builtin", "deleted", "managed", "inactive", "wrong-type", "outside", "corrupt"])
def test_read_side_unavailable_is_not_unconfigured_corruption_is_500(kb, mutation):
    model(kb)
    identifier = create(kb, embedding_model_id="embed").json()["data"]["id"]
    statements = {
        "missing": "DELETE FROM models", "foreign": "UPDATE models SET tenant_id=9999",
        "builtin": "UPDATE models SET is_builtin=1", "deleted": "UPDATE models SET deleted_at='2020-01-01'",
        "managed": "UPDATE models SET managed_by='owned-manager'", "inactive": "UPDATE models SET status='inactive'",
        "wrong-type": "UPDATE models SET type='Rerank'",
        "outside": "UPDATE models SET parameters='{\"base_url\":\"https://synthetic.example/v1\",\"extra\":true}'",
        "corrupt": "UPDATE models SET parameters='{'",
    }
    sql(kb[2], statements[mutation])
    for response in [detail(kb, identifier), listing(kb)]:
        if mutation == "corrupt":
            error(response, 500, 1007)
        else:
            assert response.status_code == 200
            data = response.json()["data"]
            item = data[0] if isinstance(data, list) else data
            assert item["embedding_model_id"] == "embed"
            assert item["model_bindings"]["embedding"] == {"configured": True, "status": "unavailable", "model": None}
            assert "safe-model" not in response.text and "synthetic" not in response.text
    # Explicit clear does not need the old model, even if its parameters are corrupt.
    assert patch(kb, identifier, {"embedding_model_id": ""}).status_code == 200


@pytest.mark.parametrize("role,creator,allowed", [("owner", "other", True), ("admin", "other", True),
    ("contributor", "self", True), ("contributor", "other", False), ("viewer", "self", False)])
def test_roles_checked_before_model_probe(kb, monkeypatch, role, creator, allowed):
    identifier = create(kb).json()["data"]["id"]
    model(kb)
    sql(kb[2], "UPDATE tenant_members SET role=?", (role,))
    sql(kb[2], "UPDATE knowledge_bases SET creator_id=?", (kb[3]["user"]["id"] if creator == "self" else "other",))
    if not allowed:
        monkeypatch.setattr(service.model_repository, "read_authorized_model", lambda *a: pytest.fail("probed before permission"))
    response = patch(kb, identifier, {"embedding_model_id": "embed"})
    assert response.status_code == (200 if allowed else 403)


@pytest.mark.parametrize("fault", ["projection", "commit"])
@pytest.mark.parametrize("operation", ["create", "patch"])
def test_binding_precommit_failure_rolls_back(kb, monkeypatch, fault, operation):
    model(kb)
    identifier = create(kb).json()["data"]["id"]
    before = row(kb, identifier)

    def fail(*args, **kwargs):
        raise sqlite3.IntegrityError("synthetic-private-failure")

    if fault == "projection":
        monkeypatch.setattr(service, "load_model_bindings", fail)
    else:
        original = service.connect_auth_database

        class CommitFault:
            def __init__(self, connection):
                self.connection = connection

            def __getattr__(self, name):
                return getattr(self.connection, name)

            def commit(self):
                fail()

        @contextmanager
        def broken(settings):
            with original(settings) as connection:
                yield CommitFault(connection)
        monkeypatch.setattr(service, "connect_auth_database", broken)
    response = create(kb, embedding_model_id="embed") if operation == "create" else patch(kb, identifier, {"embedding_model_id": "embed"})
    error(response, 500, 1007)
    assert row(kb, identifier) == before
    assert sql(kb[2], "SELECT COUNT(*) FROM knowledge_bases") == [(1,)]
    assert "synthetic-private-failure" not in response.text


@pytest.mark.parametrize("bound", [False, True])
def test_zero_or_200_unique_bindings_batched_without_n_plus_one(kb, monkeypatch, bound):
    seed(kb, 100)
    if bound:
        with sqlite3.connect(kb[2]) as connection:
            ids = [r[0] for r in connection.execute("SELECT id FROM knowledge_bases")]
            for i, identifier in enumerate(ids):
                for name, purpose in [(f"e{i}", "Embedding"), (f"q{i}", "KnowledgeQA")]:
                    connection.execute("INSERT INTO models (id,tenant_id,name,type,source,parameters) VALUES (?,?,?,?,?,?)",
                        (name, kb[3]["active_tenant"]["id"], "safe-model", purpose, "remote", '{"base_url":"https://synthetic.example/v1"}'))
                connection.execute("UPDATE knowledge_bases SET embedding_model_id=?,summary_model_id=? WHERE id=?", (f"e{i}", f"q{i}", identifier))
    original = service.connect_auth_database
    traces, batches = [], []
    load = repository.load_authorized_model_metadata

    def tracked_metadata(connection, tenant_id, identifiers):
        batches.append(list(identifiers))
        return load(connection, tenant_id, identifiers)

    @contextmanager
    def tracked(settings):
        with original(settings) as connection:
            connection.set_trace_callback(traces.append)
            yield connection
    monkeypatch.setattr(service, "connect_auth_database", tracked)
    monkeypatch.setattr(repository, "load_authorized_model_metadata", tracked_metadata)
    response = listing(kb)
    assert response.status_code == 200 and len(response.json()["data"]) == 100
    assert [len(batch) for batch in batches] == ([100, 100] if bound else [])
    queries = [q for q in traces if re.search(r"\bFROM models\b", q)]
    assert len(queries) == (4 if bound else 0)
    assert not any("SELECT *" in q for q in queries)
    assert not any(" AS base_url" in q and "NULL AS base_url" not in q for q in queries)


def test_clear_then_delete_still_requires_original_empty_physical_guards(kb):
    model(kb)
    identifier = create(kb, embedding_model_id="embed").json()["data"]["id"]
    remove = lambda: kb[0].delete(f"/api/v1/knowledge-bases/{identifier}", headers=kb[4])
    error(remove(), 503, 1008)
    assert patch(kb, identifier, {"embedding_model_id": ""}).status_code == 200
    seed_record(kb[2], "knowledges", id="owned-child", tenant_id=kb[3]["active_tenant"]["id"], knowledge_base_id=identifier)
    error(remove(), 409, 1005)
    sql(kb[2], "DELETE FROM knowledges")
    assert remove().status_code == 200
