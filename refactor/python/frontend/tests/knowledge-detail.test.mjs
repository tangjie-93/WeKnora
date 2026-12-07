// Native node:test + existing TS transpilation and Vue renderer; no DOM/framework dependency.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, beforeEach, afterEach } from 'node:test';
import ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';
import { computed, ref, createRenderer, nextTick } from 'vue';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';

const directory = await mkdtemp(join(tmpdir(), 'weknora-kb-unit-'));
const modules = ['api/client', 'api/auth', 'api/model-write-state', 'api/knowledge-base-write-state', 'api/knowledge-bases', 'stores/session', 'hooks/useSession', 'hooks/useKnowledgeBaseDetail'];
for (const name of modules) {
    const source = await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
    let output = ts.transpileModule(source, { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
    } }).outputText;
    output = output.replace(/from ['"]([^'"]+)['"]/g, (all, specifier) => {
        const local = modules.find(candidate => specifier === `../${candidate}` ||
            specifier === `./${candidate.split('/').at(-1)}`);
        return `from '${local ? pathToFileURL(join(directory, local.replace('/', '-') + '.mjs')).href : import.meta.resolve(specifier)}'`;
    });
    await writeFile(join(directory, name.replace('/', '-') + '.mjs'), output);
}
const client = await import(pathToFileURL(join(directory, 'api-client.mjs')));
const api = await import(pathToFileURL(join(directory, 'api-knowledge-bases.mjs')));
const { useSessionStore } = await import(pathToFileURL(join(directory, 'stores-session.mjs')));
const session = await import(pathToFileURL(join(directory, 'hooks-useSession.mjs')));
const { useKnowledgeBaseDetail } = await import(pathToFileURL(join(directory, 'hooks-useKnowledgeBaseDetail.mjs')));
const originalFetch = globalThis.fetch;
let queryClient, store, pinia, application, storage;
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
// Query notifications use the timer queue; drain it as well as Vue's microtasks.
const settle = async () => { for (let i = 0; i < 5; i++) { await nextTick(); await new Promise(resolve => setTimeout(resolve, 0)); } };
const account = (user = 'user-a', tenant = 1) => ({
    user: { id: user, username: 'Isolated', email: 'isolated@example.com', avatar: null, created_at: null, updated_at: null,
        tenant_id: tenant, is_active: true, can_access_all_tenants: false, is_system_admin: false, preferences: {} },
    tenant: { id: tenant, name: 'Isolated space', status: 'active', business: '', description: null, created_at: null,
        updated_at: null, deleted_at: null, retriever_engines: [], storage_quota: 1000, storage_used: 0 },
    memberships: [{ tenant_id: tenant, tenant_name: 'Isolated space', role: 'owner' }],
});
const loginResponse = () => ({ success: true, token: 'new', refresh_token: 'new-refresh',
    user: account().user, active_tenant: account().tenant, memberships: account().memberships });
const item = (overrides = {}) => ({
    id: '11111111-1111-4111-8111-111111111111', name: '真实空知识库', description: '', type: 'document',
    tenant_id: 1, creator_id: 'user-a', is_temporary: false, deleted_at: null,
    created_at: '2026-11-24T00:00:00Z', updated_at: '2026-11-24T00:00:00Z', embedding_model_id: '', summary_model_id: '',
    model_bindings: { embedding: { configured: false, status: 'unconfigured', model: null }, summary: { configured: false, status: 'unconfigured', model: null } },
    chunking_config: { chunk_size: 0, chunk_overlap: 0, separators: null }, image_processing_config: { model_id: '' },
    vlm_config: { enabled: false, model_id: '', model_name: '', base_url: '', api_key: '', interface_type: '' },
    asr_config: { enabled: false, model_id: '', language: '' }, storage_provider_config: { provider: 'local' },
    storage_config: { secret_id: '', secret_key: '', region: '', bucket_name: '', app_id: '', path_prefix: '', provider: '' },
    indexing_strategy: { vector_enabled: true, keyword_enabled: true, wiki_enabled: false, graph_enabled: false },
    capabilities: { vector: true, keyword: true, wiki: false, graph: false, faq: false },
    extract_config: null, faq_config: null, question_generation_config: null, auto_tag_config: null, wiki_config: null, profile_config: null,
    knowledge_count: 0, chunk_count: 0, processing_count: 0, share_count: 0, is_processing: false, is_pinned: false, pinned_at: null,
    vector_store_source: 'unavailable', vector_store_status: 'unavailable', ...overrides,
});
const renderer = createRenderer({
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {},
    setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null, patchProp() {},
});
function mount(resource = ref(A)) {
    let hook;
    application = renderer.createApp({ setup() {
        hook = useKnowledgeBaseDetail({ resourceID: computed(() => resource.value) });
        return () => { void hook.status.value; void hook.detail.value; void hook.error.value; return null; };
    } });
    application.use(pinia); application.use(VueQueryPlugin, { queryClient }); application.mount({});
    return { hook, resource };
}
function install(user = 'user-a', tenant = 1) {
    store.installTokens({ accessToken: `isolated-${user}`, refreshToken: `refresh-${user}` }, store.epoch);
    queryClient.setQueryData(['auth', 'me', store.epoch], account(user, tenant));
}
beforeEach(() => {
    pinia = createPinia(); setActivePinia(pinia); storage = new Map();
    globalThis.sessionStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
    queryClient = new QueryClient(); store = useSessionStore();
    session.configureSessionRuntime({ queryClient, router: { replace: async () => {} } });
    install(); globalThis.fetch = async () => response({ success: true, data: [] });
});
afterEach(() => { application?.unmount(); application = undefined; queryClient.clear(); globalThis.fetch = originalFetch; });
after(async () => { delete globalThis.sessionStorage; await rm(directory, { recursive: true }); });


const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const success = overrides => response({ success: true, data: item(overrides) });

for (const [documents, processing, allowed] of [[0,1,false],[1,2,false],[0,0,true],[2,1,true],[2,2,true]]) {
    test(`CR001 real detail adapter ${documents}/${processing} ${allowed ? 'accepts' : 'rejects'}`, async () => {
        globalThis.fetch = async () => success({ knowledge_count: documents, processing_count: processing,
            is_processing: processing > 0, chunk_count: 999 });
        if (allowed) assert.equal((await api.fetchKnowledgeBaseDetail(A)).knowledge_count, documents);
        else await assert.rejects(api.fetchKnowledgeBaseDetail(A), error => error.kind === 'contract');
    });
}
for (const [label, body, status] of [
    ['201', { success: true, data: item() }, 201], ['array', { success: true, data: [item()] }, 200],
    ['wrong-id', { success: true, data: item({ id: B }) }, 200],
    ...Object.entries({ chunking_config: {}, vlm_config: { ...item().vlm_config, api_key: 'synthetic-secret' },
        storage_config: { ...item().storage_config, secret_id: 'synthetic-secret' }, processing_count: -1,
        knowledge_count: Number.MAX_SAFE_INTEGER + 1, is_processing: true, profile_config: {} })
        .map(([label, value]) => [label, { success: true, data: item({ [label]: value }) }, 200]),
]) test(`detail rejects ${label}`, async () => {
    globalThis.fetch = async () => response(body, status);
    await assert.rejects(api.fetchKnowledgeBaseDetail(A), error => error.kind === 'contract' && !error.message.includes('synthetic-secret'));
});

test('detail GET exact path signal and current identity headers, no body/query', async () => {
    globalThis.fetch = async (url, options) => {
        assert.equal(url, `/api/v1/knowledge-bases/${A}`); assert.equal(options.method, 'GET');
        assert.equal(options.body, undefined); assert.ok(options.signal); return success();
    };
    await api.fetchKnowledgeBaseDetail(A);
});
for (const status of [400,403,404,500,503]) test(`detail ${status} safe read error retains status/code`, async () => {
    globalThis.fetch = async () => response({ success: false, error: { code: status === 404 ? 1003 : 1007, message: 'private-sentinel' } }, status);
    await assert.rejects(api.fetchKnowledgeBaseDetail(A), error => error.status === status && error.code === (status === 404 ? 1003 : 1007)
        && !/private-sentinel|创建|容量/.test(error.message));
});

for (const reason of ['network','cancelled','timeout']) test(`detail ${reason} preserves safe kind`, async context => {
    const controller = new AbortController();
    globalThis.fetch = async () => { throw new TypeError('private-network'); };
    if(reason === 'cancelled') controller.abort();
    if(reason === 'timeout') {
        context.mock.timers.enable({ apis:['setTimeout'] });
        globalThis.fetch = async (_url,options) => new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason)));
    }
    const pending = api.fetchKnowledgeBaseDetail(A,controller.signal);
    if(reason === 'timeout') context.mock.timers.tick(30000);
    await assert.rejects(pending,error=>error.kind === reason && !error.message.includes('private-network'));
});

test('actual Vue lifecycle current data and complete query options; tenant mismatch rejected', async () => {
    globalThis.fetch = async () => success(); const { hook } = mount(); await settle();
    assert.equal(hook.status.value, 'success'); assert.equal(hook.detail.value.id, A);
    const key = ['knowledge-bases','detail',store.epoch,'user-a',1,A];
    const options = queryClient.getQueryCache().find({ queryKey: key }).options;
    for (const name of ['retry','refetchOnWindowFocus','refetchOnReconnect']) assert.equal(options[name], false);
    assert.equal(options.gcTime, 0); assert.equal(options.staleTime, 0);
    globalThis.fetch = async () => success({ tenant_id: 2 }); await hook.retry(); await settle();
    assert.equal(hook.detail.value, undefined); assert.equal(hook.error.value.kind, 'contract');
});

for (const outcome of ['success','error']) for (const change of ['user','tenant','resource','epoch','unmount','ABA']) {
    test(`actual lifecycle ignored AbortSignal late ${outcome} after ${change}`, async () => {
        const old = deferred(); let calls = 0;
        globalThis.fetch = async () => ++calls === 1 ? old.promise : success({
            id: change === 'resource' ? B : A, tenant_id: change === 'tenant' ? 2 : 1, name: 'current' });
        const { hook, resource } = mount(); await settle();
        if (change === 'user') queryClient.setQueryData(['auth','me',store.epoch], account('user-b',1));
        if (change === 'tenant') queryClient.setQueryData(['auth','me',store.epoch], account('user-a',2));
        if (change === 'resource') resource.value = B;
        if (change === 'epoch') { store.invalidateSession(); install(); }
        if (change === 'ABA') { resource.value = B; resource.value = A; }
        if (change === 'unmount') { application.unmount(); application = undefined; }
        assert.equal(hook.detail.value, undefined); assert.equal(hook.error.value, undefined);
        await settle();
        if (outcome === 'success') old.resolve(success({ name: 'OLD' })); else old.reject(new TypeError('OLD'));
        await settle(); assert.notEqual(hook.detail.value?.name, 'OLD'); assert.equal(hook.error.value, undefined);
        if (change !== 'unmount') {
            assert.equal(hook.status.value, 'success', JSON.stringify({ calls, queries: queryClient.getQueryCache().getAll().map(q => ({ key:q.queryKey, status:q.state.status, fetchStatus:q.state.fetchStatus, resource:q.state.data?.data?.id })) })); assert.equal(hook.detail.value.name, 'current');
        }
    });
}

test('current error belongs only to current observer and disappears synchronously on change', async () => {
    const gate = deferred();
    globalThis.fetch = async url => url.endsWith(A) ? response({ error: { code: 1003 } }, 404) : gate.promise;
    const { hook, resource } = mount(); await settle(); assert.equal(hook.status.value, 'not-found');
    resource.value = B; assert.equal(hook.error.value, undefined); assert.equal(hook.detail.value, undefined);
    await settle(); assert.equal(hook.status.value, 'loading'); gate.resolve(success({ id: B })); await settle();
    assert.equal(hook.status.value, 'success'); assert.equal(hook.detail.value.id, B);
});

test('retry waits cancellation, checks owner after await, and old finally cannot unlock new retry', async () => {
    globalThis.fetch = async () => success(); const { hook, resource } = mount(); await settle();
    const originalCancel = queryClient.cancelQueries.bind(queryClient), gate = deferred(), fresh = deferred();
    let cancellations = 0;
    queryClient.cancelQueries = (...args) => { const result = originalCancel(...args); return ++cancellations === 1 ? gate.promise : result; };
    const older = hook.retry(); assert.equal(hook.isRetrying.value, true); await hook.retry();
    resource.value = B; await settle();
    globalThis.fetch = async () => fresh.promise;
    const newer = hook.retry(); await settle(); assert.equal(hook.isRetrying.value, true);
    gate.resolve(); await older; assert.equal(hook.isRetrying.value, true);
    fresh.resolve(success({ id: B })); await newer; await settle();
    assert.equal(hook.isRetrying.value, false); assert.equal(hook.detail.value.id, B);
});

test('retry refetch late finally after new context leaves new retry locked', async () => {
    globalThis.fetch = async () => success(); const { hook, resource } = mount(); await settle();
    const old = deferred(), fresh = deferred(); globalThis.fetch = async () => old.promise;
    const older = hook.retry(); await settle(); resource.value = B; await settle();
    globalThis.fetch = async () => fresh.promise; const newer = hook.retry(); await settle();
    old.resolve(success({ name: 'OLD' })); await older; assert.equal(hook.isRetrying.value, true);
    fresh.resolve(success({ id: B, name: 'NEW' })); await newer; await settle();
    assert.equal(hook.detail.value.name, 'NEW'); assert.equal(hook.isRetrying.value, false);
});

test('unmount remount same key makes independent request; old success never fills new instance', async () => {
    const old = deferred(); let calls = 0; globalThis.fetch = async () => ++calls === 1 ? old.promise : success({ name: 'NEW' });
    const first = mount(); await settle(); application.unmount(); application = undefined;
    const second = mount(); await settle(); old.resolve(success({ name: 'OLD' })); await settle();
    assert.equal(first.hook.detail.value, undefined); assert.equal(second.hook.detail.value.name, 'NEW'); assert.equal(calls,2);
});

for (const reason of ['invalid-id','pending','failed-me']) test(`detail disabled for ${reason}`, async () => {
    let business = 0; globalThis.fetch = async url => { if(url.includes('knowledge-bases')) business++; return response({ error: { code: 1008 } }, 503); };
    if(reason === 'pending') store.beginLogout();
    if(reason === 'failed-me') queryClient.removeQueries({ queryKey: ['auth'] });
    const { hook } = mount(ref(reason === 'invalid-id' ? 'bad' : A)); await settle();
    assert.equal(business,0); assert.equal(hook.detail.value,undefined); assert.equal(hook.status.value,'idle');
});
