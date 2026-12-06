"""Independent DELETE contracts: private prefix-v7 databases; no network services."""
import socket
import sqlite3
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from threading import Event

import pytest
from test_auth import auth, bearer, error, sql  # noqa: F401
from test_knowledge_base_detail import detail
from test_knowledge_base_patch import row
from test_knowledge_bases import create, listing
from test_knowledge_bases import kb as kb_fixture

from app.repositories import knowledge_bases as repository
from app.services import knowledge_bases as service

kb = kb_fixture
PATH = '/api/v1/knowledge-bases'
# Independent contract manifest, intentionally not generated from production guard lists.
DIRECT = [
    ('knowledges', 'idx_knowledges_base_id', 'knowledge_base_id'),
    ('chunks', 'idx_chunks_kb_tenant', 'knowledge_base_id,tenant_id'),
    ('data_sources', 'idx_data_sources_knowledge_base_id', 'knowledge_base_id'),
    ('kb_shares', 'idx_kb_shares_kb_id', 'knowledge_base_id'),
    ('wiki_pages', 'idx_wiki_pages_kb_id', 'knowledge_base_id'),
    ('wiki_folders', 'idx_wiki_folders_parent', 'knowledge_base_id,parent_id'),
    ('wiki_page_issues', 'idx_wiki_page_issues_knowledge_base_id', 'knowledge_base_id'),
    ('wiki_page_revisions', 'idx_wiki_page_revisions_kb_slug', 'knowledge_base_id,slug'),
]
BOUNDED = [('chunk_revisions', 'knowledge_base_id'), ('knowledge_tags', 'knowledge_base_id'),
           ('user_kb_pins', 'kb_id'), ('user_resource_favorites', 'resource_id'),
           ('memory_doc_affinity', 'knowledge_base_id')]
COLD = ['task_pending_ops', 'task_dead_letters', 'sessions', 'messages', 'custom_agents',
        'tenant_api_keys', 'im_channels', 'embed_channels', 'im_channel_sessions', 'resources',
        'resource_bindings', 'resource_access_grants', 'temporary_documents']


def delete(kb, identifier, **kwargs):
    return kb[0].request('DELETE', f'{PATH}/{identifier}', headers=kwargs.pop('headers', kb[4]), **kwargs)


def seed_record(path, table, number=0, **overrides):
    """Fill required synthetic fields from real schema, not production safety projections."""
    with sqlite3.connect(path) as connection:
        fields = connection.execute(f'PRAGMA table_info({table})').fetchall()
        values = {}
        for _, name, kind, required, default, primary in fields:
            if (required and default is None) or primary:
                values[name] = number + 1000 if 'INT' in kind.upper() else f'synthetic-{name}-{number}'
        values.update(overrides)
        connection.execute(f'INSERT INTO {table} ({",".join(values)}) VALUES ({",".join("?" for _ in values)})',
                           tuple(values.values()))


def assert_unchanged(kb, identifier, before, status, code):
    response = delete(kb, identifier)
    error(response, status, code)
    assert row(kb, identifier) == before
    assert sql(kb[2], "SELECT COUNT(*) FROM audit_logs WHERE action='kb.deleted'") == [(0,)]
    return response


def test_success_only_deleted_at_fixed_dto_audit_and_fresh_visibility(kb, monkeypatch):
    identifier = create(kb, name="SQL '); DROP TABLE chunks;--", description='preserved').json()['data']['id']
    before = row(kb, identifier)
    monkeypatch.setattr(socket, 'create_connection', lambda *a, **kw: pytest.fail('network outbound'))
    response = delete(kb, identifier, content=b'not-json' * 160000,
                      headers={**kb[4], 'Content-Type': 'text/plain'})
    assert response.status_code == 200
    assert response.headers['cache-control'] == 'no-store'
    assert response.json() == {'success': True, 'message': 'Knowledge base deleted successfully'}
    after = row(kb, identifier)
    assert after['deleted_at'] is not None
    assert {k: v for k, v in after.items() if k != 'deleted_at'} == {
        k: v for k, v in before.items() if k != 'deleted_at'}
    assert listing(kb).json() == {'success': True, 'data': []}
    error(detail(kb, identifier), 404, 1003)
    error(delete(kb, identifier), 404, 1003)
    assert sql(kb[2], "SELECT actor_user_id,actor_role,target_id,request_method,outcome FROM audit_logs "
               "WHERE action='kb.deleted'") == [(kb[3]['user']['id'], 'owner', identifier, 'DELETE', 'success')]


@pytest.mark.parametrize('role,system', [('owner', 0), ('admin', 0), ('contributor', 0),
                                       ('viewer', 0), ('contributor', 1), ('viewer', 1)])
def test_real_member_creator_and_system_admin_never_bypass(kb, role, system):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], 'UPDATE tenant_members SET role=?', (role,))
    sql(kb[2], 'UPDATE users SET is_system_admin=?', (system,))
    if role in ('owner', 'admin'):
        assert delete(kb, identifier).status_code == 200
    else:
        response = assert_unchanged(kb, identifier, row(kb, identifier), 403, 1002)
        assert response.json()['error']['message'] == 'Knowledge base deletion is not permitted'


@pytest.mark.parametrize('mutation', ['missing', 'foreign', 'temporary', 'deleted', 'uppercase'])
def test_invisible_and_raw_uuid_case_404(kb, mutation):
    identifier = create(kb).json()['data']['id']
    if mutation == 'missing':
        identifier = str(uuid.uuid4())
    elif mutation == 'uppercase':
        identifier = identifier.upper()
    else:
        sql(kb[2], {'foreign': 'UPDATE knowledge_bases SET tenant_id=tenant_id+1',
                    'temporary': 'UPDATE knowledge_bases SET is_temporary=1',
                    'deleted': "UPDATE knowledge_bases SET deleted_at='2020-01-01'"}[mutation])
    sql(kb[2], "UPDATE tenant_members SET role='viewer'")
    response = delete(kb, identifier)
    error(response, 404, 1003)
    assert response.json()['error']['message'] == 'knowledge base not found'


@pytest.mark.parametrize('suffix,status,code', [('bad', 400, 1000), ('{id}?force=true', 400, 1000),
    ('{id}?x=&x=2', 400, 1000), ('{id}?creator=all', 400, 1000), (' {id}', 400, 1000)])
def test_invalid_path_and_any_query(kb, suffix, status, code):
    identifier = create(kb).json()['data']['id']
    error(delete(kb, suffix.replace('{id}', identifier)), status, code)
    assert row(kb, identifier)['deleted_at'] is None


@pytest.mark.parametrize('headers,status,code', [({}, 401, 1001), ({'Authorization': 'Bearer invalid'}, 401, 1001),
    ({'X-Tenant-ID': '0'}, 400, 1010), ({'X-Tenant-ID': '2'}, 403, 1002)])
def test_auth_and_tenant_headers(kb, headers, status, code):
    identifier = create(kb).json()['data']['id']
    actual = headers if 'X-Tenant-ID' not in headers else {**kb[4], **headers}
    error(delete(kb, identifier, headers=actual), status, code)
    assert row(kb, identifier)['deleted_at'] is None


@pytest.mark.parametrize('mutation,status,code', [
    ('UPDATE auth_tokens SET is_revoked=1', 401, 1001), ('UPDATE users SET is_active=0', 401, 1001),
    ("UPDATE tenant_members SET status='inactive'", 403, 1002), ('DELETE FROM tenant_members', 403, 1002)])
def test_auth_rechecked_before_first_target(kb, monkeypatch, mutation, status, code):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], mutation)
    monkeypatch.setattr(repository, 'check_delete_subject_key', lambda *a: pytest.fail('target probed before auth'))
    assert_unchanged(kb, identifier, row(kb, identifier), status, code)


@pytest.mark.parametrize('method', ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE', 'TRACE'])
def test_create_barrier_stays_post(kb, method):
    response = kb[0].request(method, PATH + '/create', content=b'invalid')
    assert response.status_code == 405 and response.headers['allow'] == 'POST'
    assert response.headers['cache-control'] == 'no-store'


@pytest.mark.parametrize('table,index,columns', DIRECT)
@pytest.mark.parametrize('residue', ['active', 'soft-deleted-foreign'])
def test_each_indexed_association_blocks_without_cleanup(kb, table, index, columns, residue):
    identifier = create(kb).json()['data']['id']
    overrides = {'knowledge_base_id': identifier}
    names = {r[1] for r in sql(kb[2], f'PRAGMA table_info({table})')}
    if residue == 'soft-deleted-foreign':
        if 'deleted_at' in names:
            overrides['deleted_at'] = '2020-01-01'
        if 'tenant_id' in names:
            overrides['tenant_id'] = kb[3]['active_tenant']['id'] + 99
    seed_record(kb[2], table, **overrides)
    before = sql(kb[2], f'SELECT * FROM {table}')
    assert_unchanged(kb, identifier, row(kb, identifier), 409, 1005)
    assert sql(kb[2], f'SELECT * FROM {table}') == before


@pytest.mark.parametrize('table,column', BOUNDED)
@pytest.mark.parametrize('count,target_at,status', [(100, None, 200), (101, None, 503),
    (101, 100, 409), (102, 101, 503)])
def test_each_bounded_set_capacity_and_target_tail(kb, table, column, count, target_at, status):
    identifier = create(kb).json()['data']['id']
    for i in range(count):
        values = {column: identifier if i == target_at else f'other-{i}'}
        if table == 'user_resource_favorites':
            values['resource_type'] = 'kb'
        seed_record(kb[2], table, i, **values)
    if status == 200:
        assert delete(kb, identifier).status_code == 200
    else:
        assert_unchanged(kb, identifier, row(kb, identifier), status, 1005 if status == 409 else 1008)


def test_favorite_other_resource_type_not_target_association(kb):
    identifier = create(kb).json()['data']['id']
    seed_record(kb[2], 'user_resource_favorites', resource_id=identifier, resource_type='knowledge')
    assert delete(kb, identifier).status_code == 200


@pytest.mark.parametrize('table', COLD)
def test_each_cold_table_is_capacity_not_target_conflict(kb, table):
    identifier = create(kb).json()['data']['id']
    values = {'scope_type': 'tenant', 'tenant_id': 999} if table == 'tenant_api_keys' else {}
    seed_record(kb[2], table, **values)
    response = assert_unchanged(kb, identifier, row(kb, identifier), 503, 1008)
    assert response.json()['error']['message'] == 'Knowledge base deletion safety cannot be established'


@pytest.mark.parametrize('field', ['agent_config', 'conversation_config', 'chat_history_config', 'retrieval_config'])
def test_tenant_configuration_rejected_without_reading_payload(kb, field):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], f'UPDATE tenants SET {field}=?', ('private-config-sentinel',))
    response = assert_unchanged(kb, identifier, row(kb, identifier), 503, 1008)
    assert 'private-config' not in response.text


@pytest.mark.parametrize('count,status', [(100, 200), (101, 503)])
def test_tenant_capacity(kb, count, status):
    identifier = create(kb).json()['data']['id']
    for i in range(count - 1):
        seed_record(kb[2], 'tenants', i)
    if status == 200:
        assert delete(kb, identifier).status_code == 200
    else:
        assert_unchanged(kb, identifier, row(kb, identifier), 503, 1008)


@pytest.mark.parametrize('field,value', [('is_pinned', 1), ('pinned_at', '2020-01-01')])
def test_legacy_pin_blocks(kb, field, value):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], f'UPDATE knowledge_bases SET {field}=?', (value,))
    assert_unchanged(kb, identifier, row(kb, identifier), 409, 1005)


@pytest.mark.parametrize('table,index,columns', DIRECT)
def test_all_eight_indexes_required_no_fallback_or_repair(kb, table, index, columns):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], f'DROP INDEX {index}')
    assert_unchanged(kb, identifier, row(kb, identifier), 503, 1008)
    assert index not in {r[1] for r in sql(kb[2], f'PRAGMA index_list({table})')}


@pytest.mark.parametrize('keys,where', [('tenant_id,knowledge_base_id', ''),
    ('lower(knowledge_base_id),tenant_id', ''), ('knowledge_base_id COLLATE NOCASE,tenant_id', ''),
    ('knowledge_base_id DESC,tenant_id', ''), ('knowledge_base_id,tenant_id,id', ''),
    ('knowledge_base_id,tenant_id', ' WHERE deleted_at IS NULL')])
def test_same_name_incompatible_index_equivalence_classes(kb, keys, where):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], 'DROP INDEX idx_chunks_kb_tenant')
    sql(kb[2], f'CREATE INDEX idx_chunks_kb_tenant ON chunks ({keys}){where}')
    assert_unchanged(kb, identifier, row(kb, identifier), 503, 1008)


@pytest.mark.parametrize('ddl,status', [('DROP TABLE wiki_page_issues', 500),
    ('ALTER TABLE chunks RENAME COLUMN source_content TO unknown', 500),
    ('CREATE TABLE unexpected_business (id TEXT)', 503),
    ('ALTER TABLE chunks ADD COLUMN extra TEXT', 503),
    ("ALTER TABLE chunks ADD COLUMN extra TEXT GENERATED ALWAYS AS ('x') VIRTUAL", 503)])
def test_missing_and_extended_structure_classification(kb, ddl, status):
    identifier = create(kb).json()['data']['id']
    sql(kb[2], ddl)
    assert_unchanged(kb, identifier, row(kb, identifier), status, 1007 if status == 500 else 1008)


@pytest.mark.parametrize('key', ['', 'PRIMARY KEY (id,tenant_id)', 'PRIMARY KEY (id COLLATE NOCASE)',
                                'PRIMARY KEY (id DESC)'])
def test_subject_real_primary_key_required_before_target_query(kb, key):
    identifier = create(kb).json()['data']['id']
    with sqlite3.connect(kb[2]) as connection:
        fields = connection.execute('PRAGMA table_info(knowledge_bases)').fetchall()
        definition = ','.join(f'"{name}" {kind}' for _, name, kind, *_ in fields)
        connection.execute(f'CREATE TABLE rebuilt ({definition}{"," + key if key else ""})')
        connection.execute('INSERT INTO rebuilt SELECT * FROM knowledge_bases')
        connection.execute('DROP TABLE knowledge_bases')
        connection.execute('ALTER TABLE rebuilt RENAME TO knowledge_bases')
    assert_unchanged(kb, identifier, row(kb, identifier), 503, 1008)


@pytest.mark.parametrize('fault', ['metadata', 'check', 'updated-then-fail', 'rowcount', 'commit', 'audit'])
def test_fault_rollback_and_independent_audit(kb, monkeypatch, fault):
    identifier = create(kb).json()['data']['id']
    before = row(kb, identifier)
    original_connect = service.connect_auth_database
    original_update = repository.soft_delete_knowledge_base

    def fail(*a, **kw):
        raise sqlite3.IntegrityError('private-delete-fault')

    if fault in ('commit', 'metadata'):
        class FaultConnection:
            def __init__(self, connection):
                self.connection = connection

            def __getattr__(self, name):
                return getattr(self.connection, name)

            def execute(self, statement, *args):
                if fault == 'metadata' and 'pragma_index_xinfo' in statement:
                    fail()
                return self.connection.execute(statement, *args)

            def commit(self):
                fail()

        @contextmanager
        def broken(settings):
            with original_connect(settings) as connection:
                yield FaultConnection(connection)
        monkeypatch.setattr(service, 'connect_auth_database', broken)
    elif fault == 'updated-then-fail':
        def update(*args):
            original_update(*args)
            fail()
        monkeypatch.setattr(repository, 'soft_delete_knowledge_base', update)
    elif fault == 'rowcount':
        sql(kb[2], 'CREATE TRIGGER ignored_delete BEFORE UPDATE OF deleted_at ON knowledge_bases '
                   'BEGIN SELECT RAISE(IGNORE); END')
    else:
        monkeypatch.setattr(repository, 'insert_delete_activity' if fault == 'audit' else 'assert_deletable_empty', fail)
    response = delete(kb, identifier)
    if fault == 'audit':
        assert response.status_code == 200 and row(kb, identifier)['deleted_at'] is not None
    else:
        error(response, 500, 1007)
        assert row(kb, identifier) == before
    assert 'private-delete-fault' not in response.text
    assert sql(kb[2], "SELECT COUNT(*) FROM audit_logs WHERE action='kb.deleted'") == [(0,)]


def test_single_business_connection_auth_metadata_order_and_search_plans(kb, monkeypatch):
    identifier = create(kb).json()['data']['id']
    original, traces = service.connect_auth_database, []

    @contextmanager
    def spy(settings):
        with original(settings) as connection:
            own = []
            traces.append(own)
            connection.set_trace_callback(own.append)
            yield connection
    monkeypatch.setattr(service, 'connect_auth_database', spy)
    assert delete(kb, identifier).status_code == 200
    assert len(traces) == 2
    business = traces[0]
    pos = lambda fragment: next(i for i, q in enumerate(business) if fragment in q)
    assert business.count('BEGIN IMMEDIATE') == business.count('COMMIT') == 1
    assert pos('BEGIN IMMEDIATE') < pos('auth_tokens') < pos('pragma_table_info') < pos('FROM knowledge_bases')
    assert pos('pragma_index_xinfo') < pos('INDEXED BY') < pos('UPDATE knowledge_bases') < pos('COMMIT')
    assert len([q for q in business if q.startswith(('UPDATE ', 'DELETE ', 'INSERT '))]) == 1
    assert not any('SELECT *' in q or 'SELECT payload' in q or 'SELECT content' in q for q in business)
    with sqlite3.connect(kb[2]) as connection:
        for table, index, _ in DIRECT:
            plan = connection.execute(f'EXPLAIN QUERY PLAN SELECT 1 FROM {table} INDEXED BY {index} '
                                      'WHERE knowledge_base_id COLLATE BINARY = ? LIMIT 1', (identifier,)).fetchall()
            assert all('SEARCH' in r[3] and 'SCAN' not in r[3] for r in plan)


def test_delete_first_writer_blocks_revocation_and_next_request_rechecks(kb, monkeypatch):
    identifier = create(kb).json()['data']['id']
    entered, release, revoking, revoked = Event(), Event(), Event(), Event()
    original = repository.find_deletable_knowledge_base

    def pause(*args):
        entered.set()
        assert release.wait(10)
        return original(*args)

    def revoke():
        with sqlite3.connect(kb[2], timeout=10) as connection:
            revoking.set()
            connection.execute('UPDATE auth_tokens SET is_revoked=1')
        revoked.set()
    monkeypatch.setattr(repository, 'find_deletable_knowledge_base', pause)
    with ThreadPoolExecutor(max_workers=2) as pool:
        writer = pool.submit(delete, kb, identifier)
        try:
            assert entered.wait(10)
            revoker = pool.submit(revoke)
            assert revoking.wait(10)
            assert not revoked.wait(0.1), 'revocation must not pass the held write lock'
        finally:
            release.set()
        assert writer.result(10).status_code == 200
        revoker.result(10)
    error(delete(kb, identifier), 401, 1001)


def test_revocation_first_writer_prevents_delete(kb):
    identifier = create(kb).json()['data']['id']
    with sqlite3.connect(kb[2]) as connection:
        connection.execute('BEGIN IMMEDIATE')
        connection.execute('UPDATE auth_tokens SET is_revoked=1')
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(delete, kb, identifier)
            connection.commit()
            error(pending.result(10), 401, 1001)
    assert row(kb, identifier)['deleted_at'] is None
