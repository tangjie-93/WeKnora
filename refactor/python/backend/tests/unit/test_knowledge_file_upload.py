"""Real document HTTP contracts against per-test SQLite and private originals."""

import asyncio
import hashlib
import json
import os
import sqlite3
import stat
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from urllib.parse import quote

import httpx
import pytest
from fastapi.testclient import TestClient
from test_auth import bearer, error, register_login, sql
from test_knowledge_base_delete import delete
from test_knowledge_base_detail import detail
from test_knowledge_bases import create

from app.core.config import AuthSettings
from app.core.knowledge_originals import load_original_store
from app.core.migrations import initialize_auth_database
from app.domain.knowledge import KnowledgeFailure
from app.main import create_app
from app.services import knowledge as service

CONTENT = b"\xef\xbb\xbf" + "采购规则\r\n保留原文\t\n".encode()
FILE_LIMIT = 1048576
REQUEST_LIMIT = 1064960
BOUNDARY = "OwnedTextBoundary"
DOCUMENT_KEYS = {"id", "knowledge_base_id", "type", "title", "file_name", "file_type", "file_size",
                 "parse_status", "enable_status", "created_at", "can_download"}


@pytest.fixture
def library(tmp_path, monkeypatch):
    private = tmp_path.resolve() / "originals"
    private.mkdir(mode=0o700)
    public = tmp_path.resolve() / "public"
    public.mkdir()
    db = tmp_path.resolve() / "database" / "auth.sqlite3"
    db.parent.mkdir(mode=0o700)
    monkeypatch.setenv("WEKNORA_KNOWLEDGE_ORIGINALS_ROOT", str(private))
    monkeypatch.setenv("WEKNORA_KNOWLEDGE_PUBLIC_ROOTS", json.dumps([str(public)]))
    monkeypatch.setenv("STORAGE_ALLOW_LIST", "local")
    initialize_auth_database(db)
    app = create_app(AuthSettings(db))
    with TestClient(app, raise_server_exceptions=False) as client:
        login = register_login((client, app, db))
        kb = client, app, db, login, bearer(login["token"])
        identifier = create(kb).json()["data"]["id"]
        yield kb, identifier, private


def list_path(identifier):
    return f"/api/v1/knowledge-bases/{identifier}/knowledge"


def download_path(document):
    return f"/api/v1/knowledge/{document['id']}/download"


def upload(kb, identifier, data=CONTENT, filename="采购规则.md"):
    return kb[0].post(list_path(identifier) + "/file", headers=kb[4], data={"fileName": filename},
                      files={"file": ("upload.txt", data, "text/plain")})


def files_in(root):
    return {entry.name: entry.read_bytes() for entry in root.iterdir()}


def test_real_upload_list_and_fresh_app_download_preserve_bytes_statistics_and_strict_delete(library):
    kb, identifier, root = library
    before = detail(kb, identifier).json()["data"]
    assert (before["knowledge_count"], before["processing_count"], before["chunk_count"]) == (0, 0, 0)
    assert kb[0].get(list_path(identifier), headers=kb[4]).json()["data"] == []
    name = '采购"规则%22.md'
    response = upload(kb, identifier, filename=name)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert set(response.json()) == {"success", "data"} and response.json()["success"] is True
    document = response.json()["data"]
    assert set(document) == DOCUMENT_KEYS
    assert document["knowledge_base_id"] == identifier
    assert document["title"] == document["file_name"] == name
    assert (document["type"], document["file_type"], document["file_size"]) == ("file", "md", len(CONTENT))
    assert (document["parse_status"], document["enable_status"], document["can_download"]) == (
        "unprocessed", "disabled", True)
    assert sql(kb[2], "SELECT file_hash,storage_size FROM knowledges") == [(hashlib.sha256(CONTENT).hexdigest(), 0)]
    assert sql(kb[2], "SELECT count(*) FROM task_pending_ops") == [(0,)]
    assert stat.S_IMODE(next(root.iterdir()).stat().st_mode) == 0o600
    stats = detail(kb, identifier).json()["data"]
    assert (stats["knowledge_count"], stats["processing_count"], stats["chunk_count"]) == (1, 0, 0)
    assert stats["is_processing"] is False
    error(delete(kb, identifier), 409, 1005)

    with TestClient(create_app(AuthSettings(kb[2]))) as restarted:
        listing = restarted.get(list_path(identifier), headers=kb[4])
        assert listing.headers["X-WeKnora-Can-Upload"] == "true"
        assert listing.json() == {"success": True, "data": [document], "total": 1, "page": 1, "page_size": 20}
        listed = restarted.get(list_path(identifier) + "?page=2&page_size=1", headers=kb[4])
        assert listed.json() == {"success": True, "data": [], "total": 1, "page": 2, "page_size": 1}
        attachment = restarted.get(download_path(document), headers={**kb[4], "Range": "bytes=0-1"})
    assert attachment.status_code == 200 and attachment.content == CONTENT
    assert attachment.headers["content-type"] == "application/octet-stream"
    assert attachment.headers["content-length"] == str(len(CONTENT))
    assert attachment.headers["cache-control"] == "private, no-store"
    assert attachment.headers["x-content-type-options"] == "nosniff"
    assert attachment.headers["content-disposition"] == f'attachment; filename="download.md"; filename*=UTF-8\'\'{quote(name)}'


@pytest.mark.parametrize("role,created,can_upload,can_download", [
    ("owner", False, True, True), ("admin", False, True, True), ("contributor", True, True, True),
    ("contributor", False, False, True), ("viewer", True, False, False),
])
def test_current_membership_and_creator_control_different_operations(library, role, created, can_upload, can_download):
    kb, identifier, root = library
    document = upload(kb, identifier).json()["data"]
    sql(kb[2], "UPDATE tenant_members SET role=?", (role,))
    if not created:
        sql(kb[2], "UPDATE knowledge_bases SET creator_id=? WHERE id=?", (None, identifier))
    listing = kb[0].get(list_path(identifier), headers=kb[4])
    assert listing.status_code == 200 and listing.headers["X-WeKnora-Can-Upload"] == str(can_upload).lower()
    assert listing.json()["data"] == [{**document, "can_download": can_download}]
    attachment = kb[0].get(download_path(document), headers=kb[4])
    if can_download:
        assert attachment.status_code == 200 and attachment.content == CONTENT
    else:
        error(attachment, 403, 1002)
    result = upload(kb, identifier, b"another document\n")
    if can_upload:
        assert result.status_code == 200 and len(files_in(root)) == 2
    else:
        error(result, 403, 1002)
        assert list(files_in(root).values()) == [CONTENT]


@pytest.mark.parametrize("mutation,status,code", [
    ("UPDATE knowledge_bases SET tenant_id=tenant_id+1", 404, 1003),
    ("UPDATE knowledge_bases SET is_temporary=1", 404, 1003),
    ("UPDATE knowledge_bases SET type='faq'", 404, 1003),
    ("UPDATE knowledge_bases SET deleted_at='2026-01-01'", 404, 1003),
    ("UPDATE auth_tokens SET is_revoked=1", 401, 1001),
])
def test_invisible_library_or_revoked_token_denies_each_route(library, mutation, status, code):
    kb, identifier, root = library
    document = upload(kb, identifier).json()["data"]
    sql(kb[2], mutation)
    error(upload(kb, identifier, b"should not save"), status, code)
    error(kb[0].get(list_path(identifier), headers=kb[4]), status, code)
    error(kb[0].get(download_path(document), headers=kb[4]), status, code)
    assert list(files_in(root).values()) == [CONTENT]


def multipart(data):
    return (f'--{BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="input.txt"\r\n\r\n'.encode()
            + data + f"\r\n--{BOUNDARY}--\r\n".encode())


async def stream_upload(kb, identifier, chunks, *, length=None, authorized=True):
    headers = {**(kb[4] if authorized else {}), "Content-Type": f"multipart/form-data; boundary={BOUNDARY}"}
    if length is not None:
        headers["Content-Length"] = str(length)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=kb[1]), base_url="http://testserver") as client:
        return await client.post(list_path(identifier) + "/file", headers=headers, content=chunks)


def test_authorization_precedes_body_and_write_rechecks_live_revocation(library):
    kb, identifier, root = library
    received = []

    async def body():
        received.append(True)
        yield multipart(CONTENT)

    error(asyncio.run(stream_upload(kb, identifier, body(), authorized=False)), 401, 1001)
    assert not received

    async def revoked_during_stream():
        wire = multipart(CONTENT)
        yield wire[:-8]
        sql(kb[2], "UPDATE auth_tokens SET is_revoked=1")
        yield wire[-8:]

    error(asyncio.run(stream_upload(kb, identifier, revoked_during_stream())), 401, 1001)
    assert files_in(root) == {} and sql(kb[2], "SELECT count(*) FROM knowledges") == [(0,)]


def test_stream_preserves_split_utf8_and_accepts_exact_file_limit(library):
    kb, identifier, root = library
    original = CONTENT + b"a" * (FILE_LIMIT - len(CONTENT))
    wire = multipart(original)
    timing = wire.index(CONTENT)

    async def fragmented():
        for index in range(timing + len(CONTENT)):
            yield wire[index:index + 1]
        for index in range(timing + len(CONTENT), len(wire), 65536):
            yield wire[index:index + 65536]

    accepted = asyncio.run(stream_upload(kb, identifier, fragmented()))
    assert accepted.status_code == 200 and accepted.json()["data"]["file_size"] == FILE_LIMIT
    assert list(files_in(root).values()) == [original]


@pytest.mark.parametrize("case,message", [
    ("file-limit", "Upload file exceeds limit"), ("request-limit", "Upload request exceeds limit"),
    ("request-limit-declared", "Upload request exceeds limit"), ("truncated", "Invalid multipart upload"),
])
def test_stream_limits_and_truncation_never_persist(library, case, message):
    kb, identifier, root = library
    wire, declared = {
        "file-limit": (multipart(b"a" * (FILE_LIMIT + 1)), None),
        "request-limit": (b"a" * (REQUEST_LIMIT + 1), 1),
        "request-limit-declared": (b"", REQUEST_LIMIT + 1),
        "truncated": (multipart(CONTENT)[:-5], None),
    }[case]

    async def chunks():
        if case == "request-limit-declared":
            pytest.fail("a declared oversized body was read")
        yield wire

    response = asyncio.run(stream_upload(kb, identifier, chunks(), length=declared))
    error(response, 400, 1000)
    assert response.json()["error"]["message"] == message
    assert files_in(root) == {} and sql(kb[2], "SELECT count(*) FROM knowledges") == [(0,)]


@pytest.mark.parametrize("name,data,message", [
    ("rules.pdf", CONTENT, "Invalid text file name"),
    (" rules.txt", CONTENT, "Invalid text file name"),
    ("rules.txt", b"\xef\xbb\xbf \t\r\n", "Invalid UTF-8 text file"),
    ("rules.txt", b"text\xe4\xb8", "Invalid UTF-8 text file"),
])
def test_text_boundary_rejections_never_leave_originals(library, name, data, message):
    kb, identifier, root = library
    rejected = upload(kb, identifier, data, name)
    error(rejected, 400, 1000)
    assert rejected.json()["error"]["message"] == message
    assert files_in(root) == {} and sql(kb[2], "SELECT count(*) FROM knowledges") == [(0,)]


@pytest.mark.parametrize("condition", ["duplicate", "quota"])
def test_concurrent_upload_has_one_winner_and_no_overwrite(library, condition):
    kb, identifier, root = library
    if condition == "quota":
        sql(kb[2], "UPDATE tenants SET storage_quota=?", (len(CONTENT),))
    other = CONTENT if condition == "duplicate" else b"x" * len(CONTENT)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [pool.submit(upload, kb, identifier, data, name) for data, name in (
            (CONTENT, "first.txt"), (other, "second.txt"))]
        accepted, rejected = sorted((job.result(timeout=15) for job in results), key=lambda r: r.status_code)
    assert (accepted.status_code, rejected.status_code) == (200, 409)
    document = accepted.json()["data"]
    expected = CONTENT if document["file_name"] == "first.txt" else other
    if condition == "duplicate":
        assert rejected.json() == {"success": False, "message": "Duplicate file", "data": document,
                                   "code": "duplicate_file"}
    else:
        error(rejected, 409, 1005)
        assert rejected.json()["error"]["message"] == "Knowledge storage quota exceeded"
    assert list(files_in(root).values()) == [expected]
    assert sql(kb[2], "SELECT id FROM knowledges") == [(document["id"],)]
    assert sql(kb[2], "SELECT storage_used FROM tenants") == [(0,)]


@pytest.mark.parametrize("fault,expected_status,kept_files", [("publish", 500, 0), ("before", 500, 0),
                                                              ("after", 200, 1), ("uncertain", 500, 1)])
def test_compensation_keeps_unrelated_and_potentially_committed_bytes(library, monkeypatch, fault,
                                                                       expected_status, kept_files):
    kb, identifier, root = library
    unrelated = upload(kb, identifier, b"other document", "other.txt").json()["data"]
    baseline = files_in(root)
    real_connect = service.connect_auth_database

    class FaultyCommit:
        def __init__(self, conn):
            self.conn = conn
            self.writer = False

        def __getattr__(self, name):
            return getattr(self.conn, name)

        def execute(self, statement, *args):
            if statement == "BEGIN IMMEDIATE":
                self.writer = True
            return self.conn.execute(statement, *args)

        def commit(self):
            assert self.writer
            if fault == "after":
                self.conn.commit()
            if fault == "uncertain":
                # Emulate the driver ending the original transaction without an observable rollback result.
                self.conn.rollback()
            raise sqlite3.OperationalError("synthetic commit fault")

    @contextmanager
    def connect(settings):
        with real_connect(settings) as conn:
            yield FaultyCommit(conn)

    if fault == "publish":
        store = kb[1].state.knowledge_service.originals
        publish = store.publish

        def interrupted_publish(stage, binding):
            publish(stage, binding)
            raise OSError("synthetic publish fault")

        monkeypatch.setattr(store, "publish", interrupted_publish)
    else:
        monkeypatch.setattr(service, "connect_auth_database", connect)
    response = upload(kb, identifier)
    assert response.status_code == expected_status
    if expected_status == 500:
        error(response, 500, 1007)
    else:
        assert kb[0].get(download_path(response.json()["data"]), headers=kb[4]).content == CONTENT
    recorded = sql(kb[2], "SELECT count(*) FROM knowledges")
    assert recorded == [(2 if fault == "after" else 1,)]
    final = files_in(root)
    assert {name: final[name] for name in baseline} == baseline
    assert len(final) == 1 + kept_files
    assert all(name.startswith("o-") for name in final)
    assert kb[0].get(download_path(unrelated), headers=kb[4]).content == b"other document"


def test_directory_identity_fails_closed_with_controlled_alias_and_positive_control(tmp_path, monkeypatch):
    parent = tmp_path.resolve()
    private = parent / "OwnedOriginals"
    private.mkdir(mode=0o700)
    public = parent / "PublicAssets"
    public.mkdir()
    db = parent / "auth.sqlite3"
    monkeypatch.setenv("WEKNORA_KNOWLEDGE_ORIGINALS_ROOT", str(private))
    monkeypatch.setenv("WEKNORA_KNOWLEDGE_PUBLIC_ROOTS", json.dumps([str(public)]))
    store = load_original_store(db)
    descriptor = store.open_root()
    try:
        observed = os.fstat(descriptor)
        assert (observed.st_dev, observed.st_ino) == (private.stat().st_dev, private.stat().st_ino)
    finally:
        os.close(descriptor)
    alias = parent / "ownedoriginals"
    if not alias.exists():
        # On case-sensitive volumes use a controlled public alias for the same directory identity.
        alias.symlink_to(private, target_is_directory=True)
    assert alias.samefile(private)
    for unsafe in (alias, alias / "future-output", parent):
        monkeypatch.setenv("WEKNORA_KNOWLEDGE_PUBLIC_ROOTS", json.dumps([str(unsafe)]))
        with pytest.raises(KnowledgeFailure) as exc:
            load_original_store(db).open_root()
        assert exc.value.status == 503
    assert list(private.iterdir()) == []


def test_missing_original_is_controlled_failure_not_partial_success(library):
    kb, identifier, root = library
    document = upload(kb, identifier).json()["data"]
    next(root.iterdir()).unlink()
    response = kb[0].get(download_path(document), headers=kb[4])
    error(response, 500, 1007)
    assert "content-disposition" not in response.headers
    assert kb[0].get(list_path(identifier), headers=kb[4]).json()["data"] == [document]
