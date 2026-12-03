"""Independent basic-edit contracts using the existing per-test private SQLite fixture."""
import asyncio
import json
import sqlite3
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Barrier, Event

import pytest
from test_auth import auth, bearer, error, sql  # noqa: F401
from test_knowledge_base_detail import detail
from test_knowledge_bases import create, listing
from test_knowledge_bases import kb as kb_fixture

kb = kb_fixture

from app.core.knowledge_limits import KnowledgeBaseBodyLimitMiddleware
from app.repositories import knowledge_bases as repository
from app.services import knowledge_bases as service

PATH = '/api/v1/knowledge-bases'


def patch(kb, identifier, body=None, **kwargs):
    return kb[0].patch(f'{PATH}/{identifier}', headers=kwargs.pop('headers', kb[4]),
                       **({'json': body if body is not None else {}} if 'content' not in kwargs else {}), **kwargs)


def row(kb, identifier):
    with sqlite3.connect(kb[2]) as connection:
        connection.row_factory = sqlite3.Row
        return dict(connection.execute('SELECT * FROM knowledge_bases WHERE id = ?', (identifier,)).fetchone())


@pytest.mark.parametrize('body', [{'name': ' 改名😀 '}, {'description': '  第一行\n第二行  '},
                                  {'description': ''}, {}, {'name': '真实空知识库'}])
def test_patch_present_columns_time_audit_and_independent_read(kb, body):
    identifier = create(kb, description='原文').json()['data']['id']
    sql(kb[2], "UPDATE knowledge_bases SET updated_at = '2020-01-01T00:00:00Z', description = NULL")
    before = row(kb, identifier)
    response = patch(kb, identifier, body)
    assert response.status_code == 200 and response.headers['cache-control'] == 'no-store'
    after = row(kb, identifier)
    assert after['updated_at'] != before['updated_at']
    assert {k: v for k, v in after.items() if k not in {*body, 'updated_at'}} == {
        k: v for k, v in before.items() if k not in {*body, 'updated_at'}}
    assert after['name'] == body.get('name', before['name']).strip()
    assert after['description'] == body.get('description', None)
    assert response.json() == detail(kb, identifier).json()
    assert listing(kb).json()['data'][0] == response.json()['data']
    audits = sql(kb[2], "SELECT actor_user_id,actor_role,target_id,request_method,scope_id,details "
                 "FROM audit_logs WHERE action = 'kb.updated'")
    assert len(audits) == 1 and audits[0][:5] == (kb[3]['user']['id'], 'owner', identifier, 'PATCH', identifier)
    changed = [k for k in ('name', 'description') if k in body and (before[k] or '') != after[k]]
    assert json.loads(audits[0][5]) == {'name': after['name'], 'changed_fields': changed}


@pytest.mark.parametrize('role', ['owner', 'admin', 'contributor', 'viewer'])
@pytest.mark.parametrize('creator', ['self', 'other', '', None])
def test_trusted_member_creator_matrix(kb, role, creator):
    identifier = create(kb).json()['data']['id']
    creator = kb[3]['user']['id'] if creator == 'self' else creator
    sql(kb[2], 'UPDATE knowledge_bases SET creator_id = ?', (creator,))
    sql(kb[2], 'UPDATE tenant_members SET role = ?', (role,))
    before = row(kb, identifier)
    response = patch(kb, identifier, {'name': 'authorized'})
    allowed = role in ('owner', 'admin') or role == 'contributor' and creator == kb[3]['user']['id']
    if allowed:
        assert response.status_code == 200
    else:
        error(response, 403, 1002)
        assert response.json()['error']['message'] == 'Knowledge base update is not permitted'
        assert row(kb, identifier) == before


@pytest.mark.parametrize('mutation', ['foreign', 'deleted', 'temporary', 'missing'])
def test_hidden_resources_same_response(kb, mutation):
    identifier = create(kb).json()['data']['id']
    if mutation == 'foreign':
        sql(kb[2], 'UPDATE knowledge_bases SET tenant_id = tenant_id + 1')
    elif mutation == 'deleted':
        sql(kb[2], "UPDATE knowledge_bases SET deleted_at = '2020-01-01'")
    elif mutation == 'temporary':
        sql(kb[2], 'UPDATE knowledge_bases SET is_temporary = 1')
    else:
        identifier = str(uuid.uuid4())
    response = patch(kb, identifier)
    error(response, 404, 1003)
    assert response.json()['error']['message'] == 'knowledge base not found'
    assert sql(kb[2], "SELECT COUNT(*) FROM audit_logs WHERE action = 'kb.updated'") == [(0,)]


@pytest.mark.parametrize('mutation,status,code', [
    ('invalid', 401, 1001), ('missing', 401, 1001), ('revoked', 401, 1001), ('expired', 401, 1001),
    ('DELETE FROM users', 401, 1001), ('UPDATE users SET is_active = 0', 401, 1001),
    ('DELETE FROM tenant_members', 403, 1002), ('DELETE FROM tenants', 403, 1002),
    ("UPDATE tenant_members SET status = 'inactive'", 403, 1002),
    ("UPDATE tenants SET status = 'inactive'", 403, 1002),
])
def test_auth_rechecked_before_resource(kb, monkeypatch, mutation, status, code):
    identifier = create(kb).json()['data']['id']
    headers = kb[4]
    if mutation == 'invalid':
        headers = bearer('invalid')
    elif mutation == 'missing':
        headers = {}
    elif mutation == 'revoked':
        sql(kb[2], 'UPDATE auth_tokens SET is_revoked = 1')
    elif mutation == 'expired':
        sql(kb[2], "UPDATE auth_tokens SET expires_at = '2000-01-01'")
    else:
        sql(kb[2], mutation)
    monkeypatch.setattr(repository, 'find_visible_knowledge_base', lambda *a: pytest.fail('resource probed'))
    error(patch(kb, identifier, headers=headers), status, code)


@pytest.mark.parametrize('body', [{'name': None}, {'description': None}, {'name': 1}, {'name': True},
    {'name': []}, {'tenant_id': None}, {'unknown': ''}, {'name': ' \u0085　 '},
    {'name': '😀' * 256}, {'description': '😀' * 4001}])
def test_invalid_fields_never_write(kb, body):
    identifier = create(kb).json()['data']['id']
    before = row(kb, identifier)
    error(patch(kb, identifier, body), 400, 1000)
    assert row(kb, identifier) == before


@pytest.mark.parametrize('raw', [b'', b'null', b'[]', b'1', b'{"name":"a","name":"b"}',
    b'{"name":"x"}{}', b'{"name":NaN}', b'{"name":Infinity}', b'{"name":"\\ud800"}',
    b'{"name":"\xff"}', b'{"description":{"x":1,"x":2}}', b'x' * (1048576 + 1)])
def test_strict_wire_encoding(kb, raw):
    identifier = create(kb).json()['data']['id']
    before = row(kb, identifier)
    error(patch(kb, identifier, content=raw, headers={**kb[4], 'Content-Type': 'application/json'}), 400, 1000)
    assert row(kb, identifier) == before


@pytest.mark.parametrize('name', ['😀' * 255, '\u0085　名称 ', '﻿', '\x1c'])
def test_unicode_codepoint_and_go_space(kb, name):
    identifier = create(kb).json()['data']['id']
    response = patch(kb, identifier, {'name': name, 'description': '😀' * 4000})
    assert response.status_code == 200
    assert response.json()['data']['name'] == ('名称' if name.startswith('\u0085') else name)
    assert response.json()['data']['description'] == '😀' * 4000


@pytest.mark.parametrize('column,value,status,code', [
    ('chunking_config', '{', 500, 1007), ('vlm_config', '{"api_key":3}', 500, 1007),
    ('vlm_config', '{"api_key":"synthetic-secret"}', 503, 1008),
    ('embedding_model_id', 'synthetic-model', 503, 1008),
])
def test_original_configuration_not_repaired_or_leaked(kb, column, value, status, code):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], f'UPDATE knowledge_bases SET {column} = ?', (value,))
    before = row(kb, identifier)
    response = patch(kb, identifier, {'name': 'must not write'})
    error(response, status, code)
    assert row(kb, identifier) == before
    assert 'synthetic-secret' not in response.text and 'synthetic-model' not in response.text


@pytest.mark.parametrize('fault', ['update', 'read', 'aggregate', 'projection', 'commit', 'audit'])
def test_precommit_rollback_and_postcommit_audit_independence(kb, monkeypatch, fault):
    identifier = create(kb).json()['data']['id']
    before = row(kb, identifier)

    def fail(*a, **kw):
        raise sqlite3.IntegrityError('private-fault-sentinel')

    if fault == 'projection':
        monkeypatch.setattr(service, 'project_knowledge_base_detail', fail)
    elif fault != 'commit':
        monkeypatch.setattr(repository, {'update': 'update_knowledge_base_basics', 'read': 'read_knowledge_base',
            'aggregate': 'load_list_metadata', 'audit': 'insert_update_activity'}[fault], fail)
    else:
        original = service.connect_auth_database

        class CommitFault:
            def __init__(self, connection):
                self.connection = connection

            def __getattr__(self, key):
                return getattr(self.connection, key)

            def commit(self):
                fail()

        @contextmanager
        def broken(settings):
            with original(settings) as connection:
                yield CommitFault(connection)
        monkeypatch.setattr(service, 'connect_auth_database', broken)
    response = patch(kb, identifier, {'name': 'new value'})
    if fault == 'audit':
        assert response.status_code == 200 and row(kb, identifier)['name'] == 'new value'
    else:
        error(response, 500, 1007)
        assert row(kb, identifier) == before
    assert 'private-fault-sentinel' not in response.text
    assert sql(kb[2], "SELECT COUNT(*) FROM audit_logs WHERE action = 'kb.updated'") == [(0,)]


def test_single_session_transaction_and_bounded_queries(kb, monkeypatch):
    identifier = create(kb).json()['data']['id']
    original = service.connect_auth_database
    traces = []

    @contextmanager
    def spy(settings):
        with original(settings) as connection:
            own = []
            traces.append(own)
            connection.set_trace_callback(own.append)
            yield connection
    monkeypatch.setattr(service, 'connect_auth_database', spy)
    assert patch(kb, identifier, {'name': "x'); DROP TABLE knowledge_bases;--"}).status_code == 200
    assert len(traces) == 2  # one business session, independent best-effort audit
    business = traces[0]
    assert business.count('BEGIN IMMEDIATE') == business.count('COMMIT') == 1
    assert sum(q.startswith('UPDATE knowledge_bases') for q in business) == 1
    assert next(i for i, q in enumerate(business) if 'auth_tokens' in q) > business.index('BEGIN IMMEDIATE')
    assert sum(q.startswith('SELECT') for q in business) <= 12
    assert not any('FROM models' in q or 'LIMIT 101' in q or 'SELECT *' in q for q in business)


def test_concurrent_disjoint_fields_preserve_transaction_current_value(kb):
    identifier = create(kb).json()['data']['id']
    barrier = Barrier(2)

    def write(body):
        barrier.wait(timeout=10)
        return patch(kb, identifier, body)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(write, [{'name': 'concurrent name'}, {'description': 'concurrent description'}]))
    assert all(r.status_code == 200 for r in responses)
    assert (row(kb, identifier)['name'], row(kb, identifier)['description']) == (
        'concurrent name', 'concurrent description')


@pytest.mark.parametrize('size,expected', [(1048576, 200), (1048577, 400)])
def test_stream_actual_chunks_ignore_content_length(size, expected):
    messages, received = [], []
    chunks = iter([{'type': 'http.request', 'body': b'x' * 524288, 'more_body': True},
                   {'type': 'http.request', 'body': b'x' * (size - 524288), 'more_body': False}])

    async def receive():
        received.append(1)
        return next(chunks)

    async def downstream(scope, replay, send):
        message = await replay()
        assert len(message['body']) == size
        await send({'type': 'http.response.start', 'status': 200, 'headers': []})

    async def send(message):
        messages.append(message)
    asyncio.run(KnowledgeBaseBodyLimitMiddleware(downstream)(
        {'type': 'http', 'path': PATH + '/not-a-uuid', 'method': 'PATCH',
         'headers': [(b'content-length', b'1')]}, receive, send))
    assert messages[0]['status'] == expected and len(received) == 2


@pytest.mark.parametrize('method,suffix', [('GET', '/x'), ('PUT', '/x'), ('PATCH', ''),
                                          ('PATCH', '/x/'), ('PATCH', '/x/nested')])
def test_unbounded_routes_never_buffer(method, suffix):
    calls = []

    async def forbidden():
        pytest.fail('unexpected body read')

    async def downstream(scope, receive, send):
        calls.append(1)
        assert receive is forbidden

    asyncio.run(KnowledgeBaseBodyLimitMiddleware(downstream)(
        {'type': 'http', 'method': method, 'path': PATH + suffix}, forbidden, forbidden))
    assert calls == [1]


def test_stream_disconnect_stops_downstream():
    async def receive():
        return {'type': 'http.disconnect'}

    async def forbidden(*a):
        pytest.fail('disconnect continued processing')
    asyncio.run(KnowledgeBaseBodyLimitMiddleware(forbidden)(
        {'type': 'http', 'method': 'PATCH', 'path': PATH + '/x'}, receive, forbidden))



def test_patch_real_busy_lock_503_then_recovers(kb):
    identifier = create(kb).json()['data']['id']
    before = row(kb, identifier)
    with sqlite3.connect(kb[2], isolation_level=None) as lock:
        lock.execute('BEGIN IMMEDIATE')
        try:
            error(patch(kb, identifier, {'name': 'locked'}), 503, 1008)
        finally:
            lock.rollback()
    assert row(kb, identifier) == before
    assert patch(kb, identifier, {'name': 'recovered'}).status_code == 200


def test_concurrent_revocation_serializes_after_authorized_write(kb, monkeypatch):
    identifier = create(kb).json()['data']['id']
    entered, release, revocation_started = Event(), Event(), Event()
    original = repository.find_visible_knowledge_base

    def pause(connection, tenant, resource):
        entered.set()
        assert release.wait(timeout=10)
        return original(connection, tenant, resource)

    def revoke():
        with sqlite3.connect(kb[2], timeout=10) as connection:
            revocation_started.set()
            connection.execute('UPDATE auth_tokens SET is_revoked = 1')

    monkeypatch.setattr(repository, 'find_visible_knowledge_base', pause)
    with ThreadPoolExecutor(max_workers=2) as pool:
        writer = pool.submit(patch, kb, identifier, {'name': 'authorized transaction'})
        assert entered.wait(timeout=10)
        revoker = pool.submit(revoke)
        assert revocation_started.wait(timeout=10)
        release.set()
        assert writer.result(timeout=10).status_code == 200
        revoker.result(timeout=10)
    monkeypatch.setattr(repository, 'find_visible_knowledge_base', original)
    assert row(kb, identifier)['name'] == 'authorized transaction'
    error(patch(kb, identifier, {'name': 'must reject'}), 401, 1001)


def test_patch_real_aggregates_and_associations_preserved(kb):
    identifier = create(kb).json()['data']['id']
    tenant, user = kb[3]['active_tenant']['id'], kb[3]['user']['id']
    for number, status in enumerate(['pending', 'processing', 'processed']):
        sql(kb[2], 'INSERT INTO knowledges (id,tenant_id,knowledge_base_id,type,title,source,parse_status) '
            'VALUES (?,?,?,?,?,?,?)', (f'owned-{number}', tenant, identifier, 'file', 'owned', 'test', status))
        sql(kb[2], 'INSERT INTO chunks (id,tenant_id,knowledge_base_id,knowledge_id,content,chunk_index,start_at,end_at) '
            'VALUES (?,?,?,?,?,?,?,?)', (f'chunk-{number}', tenant, identifier, f'owned-{number}', 'test', 0, 0, 4))
    sql(kb[2], 'INSERT INTO kb_shares (id,knowledge_base_id,organization_id,shared_by_user_id,source_tenant_id) '
        'VALUES (?,?,?,?,?)', ('owned-share', identifier, 'owned-org', user, tenant))
    sql(kb[2], 'INSERT INTO user_kb_pins (tenant_id,user_id,kb_id,pinned_at) VALUES (?,?,?,?)',
        (tenant, user, identifier, '2020-01-01T00:00:00Z'))
    tables = ['knowledges', 'chunks', 'kb_shares', 'user_kb_pins']
    before = {table: sql(kb[2], f'SELECT * FROM {table}') for table in tables}
    response = patch(kb, identifier, {'name': 'metadata preserved'})
    assert response.status_code == 200
    data = response.json()['data']
    assert [data[k] for k in ['knowledge_count', 'chunk_count', 'processing_count', 'share_count']] == [3, 3, 2, 1]
    assert data['is_processing'] is True and data['is_pinned'] is True
    assert data['pinned_at'] == '2020-01-01T00:00:00Z'
    assert {table: sql(kb[2], f'SELECT * FROM {table}') for table in tables} == before
    assert detail(kb, identifier).json() == response.json()


@pytest.mark.parametrize('method', ['PUT', 'DELETE', 'TRACE', 'CONNECT', 'CUSTOM'])
def test_patch_resource_wrong_methods_joint_allow(kb, method):
    response = kb[0].request(method, f'{PATH}/{uuid.uuid4()}', content=b'x' * 1048577)
    assert response.status_code == 405
    assert response.headers['allow'] == 'GET, PATCH'
    assert response.headers['cache-control'] == 'no-store'


@pytest.mark.parametrize('suffix', ['/create/', '/create/nested', '/not-a-uuid/nested'])
def test_patch_trailing_nested_not_redirected(kb, suffix):
    response = kb[0].patch(PATH + suffix, content=b'x' * 1048577, follow_redirects=False)
    assert response.status_code == 404 and response.json() == {'detail': 'Not Found'}


@pytest.mark.parametrize('query', ['?creator=', '?x=1&x=2', '?agent_id=x'])
def test_patch_all_query_items_rejected(kb, query):
    identifier = create(kb).json()['data']['id']
    error(patch(kb, identifier + query), 400, 1000)


def test_patch_media_bad_identifier_and_encoded_create_barrier(kb):
    identifier = create(kb).json()['data']['id']
    error(patch(kb, identifier, content=b'{}', headers={**kb[4], 'Content-Type': 'text/plain'}), 400, 1000)
    assert patch(kb, identifier, content=b'{}', headers={**kb[4], 'Content-Type': 'Application/JSON; charset=utf-8'}).status_code == 200
    error(patch(kb, 'not-a-uuid'), 400, 1000)
    response = kb[0].patch(PATH + '/%63reate', content=b'x' * 1048577)
    assert response.status_code == 405 and response.headers['allow'] == 'POST'


@pytest.mark.parametrize('statement,status,code', [
    ("UPDATE users SET deleted_at='2020-01-01'", 401, 1001),
    ("UPDATE tenant_members SET deleted_at='2020-01-01'", 403, 1002),
    ("UPDATE tenants SET deleted_at='2020-01-01'", 403, 1002),
    ("UPDATE tenant_members SET role='invalid'", 403, 1002),
])
def test_attempt2_deleted_identity_and_invalid_role(kb, monkeypatch, statement, status, code):
    identifier = create(kb).json()['data']['id']
    before = row(kb, identifier)
    sql(kb[2], statement)
    monkeypatch.setattr(repository, 'find_visible_knowledge_base', lambda *a: pytest.fail('identity bypass'))
    error(patch(kb, identifier, {'name': 'forbidden'}), status, code)
    assert row(kb, identifier) == before


def test_attempt2_both_fields_same_and_changed_audit_order(kb):
    identifier = create(kb, description='old description').json()['data']['id']
    assert patch(kb, identifier, {'description': 'old description', 'name': '真实空知识库'}).status_code == 200
    assert patch(kb, identifier, {'description': 'new description', 'name': 'new name'}).status_code == 200
    audits = sql(kb[2], "SELECT details FROM audit_logs WHERE action='kb.updated' ORDER BY id")
    assert [json.loads(x[0])['changed_fields'] for x in audits] == [[], ['name', 'description']]


def test_attempt2_rowcount_zero_rolls_back_actual_update(kb, monkeypatch):
    identifier = create(kb).json()['data']['id']
    before = row(kb, identifier)
    original = service.connect_auth_database

    class WrongRowCount:
        rowcount = 0

    class ConnectionProxy:
        def __init__(self, connection):
            self.connection = connection

        def __getattr__(self, key):
            return getattr(self.connection, key)

        def execute(self, statement, parameters=()):
            result = self.connection.execute(statement, parameters)
            return WrongRowCount() if statement.startswith('UPDATE knowledge_bases') else result

    @contextmanager
    def wrong_count(settings):
        with original(settings) as connection:
            yield ConnectionProxy(connection)
    monkeypatch.setattr(service, 'connect_auth_database', wrong_count)
    error(patch(kb, identifier, {'name': 'must rollback'}), 500, 1007)
    assert row(kb, identifier) == before
    assert sql(kb[2], "SELECT COUNT(*) FROM audit_logs WHERE action='kb.updated'") == [(0,)]


def test_attempt2_same_field_last_serialized_writer(kb, monkeypatch):
    identifier = create(kb).json()['data']['id']
    first_entered, release, second_started = Event(), Event(), Event()
    original = repository.update_knowledge_base_basics

    def paused(connection, tenant, resource, payload, now):
        if payload.name == 'first':
            first_entered.set()
            assert release.wait(timeout=10)
        return original(connection, tenant, resource, payload, now)

    def second():
        second_started.set()
        return patch(kb, identifier, {'name': 'second'})
    monkeypatch.setattr(repository, 'update_knowledge_base_basics', paused)
    with ThreadPoolExecutor(max_workers=2) as pool:
        one = pool.submit(patch, kb, identifier, {'name': 'first'})
        assert first_entered.wait(timeout=10)
        two = pool.submit(second)
        assert second_started.wait(timeout=10)
        release.set()
        assert one.result(timeout=10).status_code == two.result(timeout=10).status_code == 200
    assert row(kb, identifier)['name'] == 'second'


def test_attempt2_patch_never_opens_network(kb, monkeypatch):
    import socket

    import httpx

    identifier = create(kb).json()['data']['id']

    def forbidden(*a, **kw):
        pytest.fail('PATCH attempted outbound network')
    monkeypatch.setattr(socket, 'create_connection', forbidden)
    monkeypatch.setattr(socket.socket, 'connect', forbidden)
    monkeypatch.setattr(httpx.HTTPTransport, 'handle_request', forbidden)
    assert patch(kb, identifier, {'name': 'no outbound'}).status_code == 200
