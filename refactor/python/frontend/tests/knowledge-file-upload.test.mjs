import assert from 'node:assert/strict';
import test, { after, afterEach, beforeEach } from 'node:test';
import { ref } from 'vue';
import {
    A, B, account, cleanup, deferred, documentsApi, fixture, item, path, refusal, response, settle,
    sourced, registry, useKnowledgeBaseDetail, useKnowledgeDocuments,
} from './knowledge-delete-support.mjs';

const list = `${path}/knowledge`;
const upload = `${list}/file`;
const filename = '采购"规则%22.md';
const original = new File(['内容\r\n'], filename);
const row = {
    id: B, knowledge_base_id: A, title: filename, file_name: filename, type: 'file', file_type: 'md',
    file_size: original.size, parse_status: 'unprocessed', enable_status: 'disabled',
    created_at: '2026-12-10T00:00:00Z', can_download: true,
};
let f;
const realFetch = globalThis.fetch;
beforeEach(() => { f = fixture(); });
afterEach(() => { f.close(); globalThis.fetch = realFetch; });
after(async () => { delete globalThis.sessionStorage; delete globalThis.location; await cleanup(); });

function wire(target, body, status = 200, headers = {}) {
    const transport = new Response(JSON.stringify(body), { status, headers: {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers,
    } });
    Object.defineProperties(transport, { url: { value: String(target) }, type: { value: 'basic' } });
    return transport;
}

function listing(target, rows = [], capability = 'true') {
    return wire(target, { success: true, data: rows, total: rows.length, page: 1, page_size: 20 }, 200,
        { 'X-WeKnora-Can-Upload': capability });
}

function mount(resourceID = ref(A)) {
    return f.mount(() => {
        const source = useKnowledgeBaseDetail({ resourceID });
        return useKnowledgeDocuments({ resourceID, source });
    });
}

test('browser-style FormData and synthetic fixed refusal require the same response, token and path', async () => {
    const token = Symbol('attempt');
    const events = [];
    let status = 400;
    globalThis.fetch = async (target, options) => {
        events.push('fetch');
        assert.equal(String(target), location.origin + upload);
        assert.equal(options.method, 'POST');
        const headers = new Headers(options.headers);
        assert.equal(headers.has('Content-Type'), false);
        assert.equal(headers.get('Authorization'), 'Bearer synthetic-access');
        assert.equal(headers.get('X-Tenant-ID'), '1');
        assert.equal(options.body.get('fileName'), filename);
        assert.equal(options.body.get('file').name, 'upload.txt');
        assert.equal(await options.body.get('file').text(), await original.text());
        return wire(target, refusal('Invalid UTF-8 text file', 1000), status);
    };
    const submit = () => documentsApi.uploadKnowledgeDocument(A, original, 1, new AbortController().signal, {
        requestToken: token, onDispatch: () => { events.push('dispatch'); return true; },
    });
    await assert.rejects(submit, error => {
        assert.equal(documentsApi.isProvenUploadRejection(error, token, upload), true);
        assert.equal(documentsApi.isProvenUploadRejection(error, Symbol(), upload), false);
        assert.equal(documentsApi.isProvenUploadRejection(error, token, list), false);
        assert.equal(documentsApi.isProvenUploadRejection({ ...error }, token, upload), false);
        return true;
    });
    status = 500;
    await assert.rejects(submit, error => !documentsApi.isProvenUploadRejection(error, token, upload));
    assert.deepEqual(events, ['dispatch', 'fetch', 'dispatch', 'fetch']);
});

for (const failing of ['list', 'stats']) {
    test(`confirmed upload keeps independent readback when ${failing} fails`, async () => {
        const calls = { write: 0, list: 0, stats: 0 };
        let stored = false;
        let fail = true;
        globalThis.fetch = async (target, options) => {
            const endpoint = new URL(String(target), location.origin).pathname;
            if (options.method === 'POST') {
                calls.write++;
                stored = true;
                return wire(target, { success: true, data: row });
            }
            if (endpoint === list) {
                calls.list++;
                if (stored && fail && failing === 'list') return wire(target, refusal('Knowledge storage failure', 1007), 500);
                return listing(target, stored ? [row] : []);
            }
            assert.equal(endpoint, path);
            calls.stats++;
            if (stored && fail && failing === 'stats') return response(refusal(), 500);
            return response({ success: true, data: item({ knowledge_count: Number(stored) }) });
        };
        const { result: panel, warnings } = mount();
        await settle();
        assert.equal(panel.canUpload.value, true);
        await Promise.all([panel.submit(original), panel.submit(original)]);
        assert.equal(panel.uploadFeedback.value, 'success');
        assert.equal(panel.visible.value, true);
        assert.equal(panel.canUpload.value, false);
        assert.deepEqual(registry.getKnowledgeBaseWrite(f.key).readback, {
            listRead: failing !== 'list', statsRead: failing !== 'stats', confirmedRole: 'owner',
        });
        assert.equal(failing === 'list' ? panel.listState.value : panel.statsState.value, 'error');
        const before = { ...calls };
        fail = false;
        if (failing === 'list') await panel.reload(); else await panel.retryStats();
        assert.deepEqual(calls, { ...before, [failing]: before[failing] + 1 });
        assert.equal(calls.write, 1);
        assert.equal(panel.documents.value.items[0].id, row.id);
        assert.equal(panel.stats.value.knowledge_count, 1);
        assert.equal(panel.canUpload.value, true);
        assert.equal(registry.getKnowledgeBaseWrite(f.key), undefined);
        assert.deepEqual(warnings, []);
    });
}

test('unknown dispatch remains locked through document denial and read-only recovery', async () => {
    const events = [];
    let rejectList = false;
    let holdList;
    globalThis.fetch = async (target, options) => {
        const endpoint = new URL(String(target), location.origin).pathname;
        if (options.method === 'POST') { events.push('upload'); return wire(target, refusal('Knowledge storage failure', 1007), 500); }
        if (endpoint === list) {
            events.push('list');
            if (rejectList) return wire(target, refusal('Knowledge resource not found', 1003), 404);
            if (holdList) await holdList.promise;
            return listing(target, [row]);
        }
        if (endpoint === '/api/v1/auth/me') {
            events.push('me');
            return response({ success: true, data: {
                ...account(), preference_defaults: { browser_search_instructions: '' }, tenant_required: false,
                capabilities: { can_create_tenant: false, auto_accept_invitation: false },
            } });
        }
        assert.equal(endpoint, path);
        events.push('detail');
        return response({ success: true, data: item() });
    };
    const mounted = mount();
    const panel = mounted.result;
    await settle();
    assert.equal(panel.canUpload.value, true);
    await panel.submit(original);
    const originalWrite = registry.getKnowledgeBaseWrite(f.key);
    assert.equal(originalWrite.state, 'uncertain');
    rejectList = true;
    await panel.reload();
    assert.equal(panel.visible.value, false);
    assert.equal(panel.documents.value, undefined);
    assert.equal(panel.needsRecovery.value, true);
    const from = events.length;
    rejectList = false;
    holdList = deferred();
    const recovery = panel.recover();
    await settle();
    assert.equal(panel.needsRecovery.value, true);
    assert.equal(panel.documents.value, undefined);
    holdList.resolve();
    await recovery;
    await settle();
    assert.equal(events[from], 'me');
    assert.ok(events.slice(from).includes('detail'));
    assert.equal(events.slice(from).filter(value => value === 'list').length, 1);
    assert.equal(panel.needsRecovery.value, false);
    assert.equal(panel.documents.value.items[0].id, row.id);
    assert.equal(panel.uploadFeedback.value, 'uncertain');
    assert.equal(panel.canUpload.value, false);
    assert.equal(registry.clearKnowledgeBaseWrite(f.key, originalWrite.token, 'patch'), false);
    assert.equal(registry.clearKnowledgeBaseWrite(f.key, originalWrite.token, 'delete'), false);
    await panel.submit(original);
    assert.equal(events.filter(value => value === 'upload').length, 1);
    assert.equal(registry.getKnowledgeBaseWrite(f.key).token, originalWrite.token);
    assert.deepEqual(mounted.warnings, []);
});

test('late response after leaving and returning to the same library cannot confirm an unknown write', async () => {
    const pending = deferred();
    const resource = ref(A);
    let dispatched = 0;
    globalThis.fetch = async (target, options) => {
        if (options.method === 'POST') { dispatched++; return pending.promise; }
        const endpoint = new URL(String(target), location.origin).pathname;
        if (endpoint.endsWith('/knowledge')) return listing(target);
        return response({ success: true, data: item({ id: endpoint.split('/').at(-1) }) });
    };
    const { result: panel } = mount(resource);
    await settle();
    const attempt = panel.submit(original);
    await settle();
    assert.equal(dispatched, 1);
    resource.value = B;
    await settle();
    resource.value = A;
    await settle();
    pending.resolve(sourced({ success: true, data: row }, 200, { url: location.origin + upload }));
    await attempt;
    assert.equal(panel.uploadFeedback.value, 'uncertain');
    assert.deepEqual(panel.documents.value.items, []);
    assert.equal(registry.getKnowledgeBaseWrite(f.key).state, 'uncertain');
});
