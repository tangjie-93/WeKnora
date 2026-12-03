// Independent node:test contracts with actual TS modules, Vue renderer, Pinia and Query.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after, beforeEach, afterEach } from 'node:test';
import ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';
import { createRenderer, nextTick } from 'vue';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';

const directory = await mkdtemp(join(tmpdir(), 'weknora-model-independent-'));
const modules = ['api/client', 'api/auth', 'api/models', 'api/model-write-state', 'api/knowledge-base-write-state', 'stores/session', 'hooks/useSession', 'hooks/useModels'];
for (const name of modules) {
    const source = await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
    let output = ts.transpileModule(source, { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
    } }).outputText;
    output = output.replace(/from ['"]([^'"]+)['"]/g, (_all, specifier) => {
        const local = modules.find(candidate => specifier === `../${candidate}` || specifier === `./${candidate.split('/').at(-1)}`);
        return `from '${local ? pathToFileURL(join(directory, local.replace('/', '-') + '.mjs')).href : import.meta.resolve(specifier)}'`;
    });
    await writeFile(join(directory, name.replace('/', '-') + '.mjs'), output);
}
const load = name => import(pathToFileURL(join(directory, name.replace('/', '-') + '.mjs')));
const client = await load('api/client'), api = await load('api/models'), session = await load('hooks/useSession');
const uncertain = await load('api/model-write-state');
const { useSessionStore } = await load('stores/session');
const { useModels } = await load('hooks/useModels');
const originalFetch = globalThis.fetch;
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const settle = async () => { for (let i = 0; i < 6; i++) { await nextTick(); await new Promise(resolve => setImmediate(resolve)); } };
const input = { name: 'independent-model', type: 'KnowledgeQA', source: 'remote', parameters: { base_url: 'https://models.example.com/v1' } };
const item = (changes = {}) => ({ id: 'independent-id', tenant_id: 1, name: input.name, display_name: '', type: 'KnowledgeQA',
    source: 'remote', description: '', parameters: { base_url: input.parameters.base_url, interface_type: '',
        embedding_parameters: { dimension: 0, truncate_prompt_tokens: 0, supports_dimension_override: false },
        parameter_size: '', provider: 'generic', supports_vision: false }, is_default: false, is_builtin: false, status: 'active',
    created_at: '2026-11-25T00:00:00Z', updated_at: '2026-11-25T00:00:00Z',
    credentials: { api_key: { configured: false }, app_secret: { configured: false } }, ...changes });
const account = (user = 'user-a', tenant = 1, role = 'owner') => ({
    user: { id: user, username: 'Independent', email: 'model-test@example.com', avatar: null, created_at: null, updated_at: null,
        tenant_id: tenant, is_active: true, can_access_all_tenants: false, is_system_admin: false, preferences: {} },
    tenant: { id: tenant, name: 'Independent space', status: 'active', business: '', description: null, created_at: null,
        updated_at: null, deleted_at: null, retriever_engines: [], storage_quota: 1000, storage_used: 0 },
    memberships: [{ tenant_id: tenant, tenant_name: 'Independent space', role }],
});
const renderer = createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null, patchProp() {} });
let pinia, store, queryClient, application;
function install(user = 'user-a', tenant = 1, role = 'owner') {
    store.installTokens({ accessToken: `isolated-${user}`, refreshToken: `refresh-${user}` }, store.epoch);
    queryClient.setQueryData(['auth', 'me', store.epoch], account(user, tenant, role));
}
function mount() {
    let hook;
    application = renderer.createApp({ setup() { hook = useModels(); return () => null; } });
    application.use(pinia); application.use(VueQueryPlugin, { queryClient }); application.mount({}); return hook;
}
beforeEach(() => {
    pinia = createPinia(); setActivePinia(pinia);
    const storage = new Map();
    globalThis.sessionStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
    queryClient = new QueryClient(); store = useSessionStore();
    session.configureSessionRuntime({ queryClient, router: { replace: async () => {} } });
    uncertain.clearModelWriteState(); install(); globalThis.fetch = async () => response({ success: true, data: [] });
});
afterEach(() => { application?.unmount(); application = undefined; queryClient.clear(); globalThis.fetch = originalFetch; uncertain.clearModelWriteState(); });
after(async () => { delete globalThis.sessionStorage; await rm(directory, { recursive: true }); });

for (const type of ['KnowledgeQA', 'Embedding', 'Rerank']) {
    test(`CR002 actual string ${type} accepted by GET200/POST201`, async () => {
        globalThis.fetch = async (_url, options) => response({ success: true, data: options.method === 'POST' ? item({ type }) : [item({ type })] }, options.method === 'POST' ? 201 : 200);
        assert.equal((await api.fetchModels())[0].type, type); assert.equal((await api.createModel(input)).type, type);
    });
    for (const typeValue of [[type], [[type]], { nested: type }, null, 1, true]) {
        test(`CR002 ${type} rejects ${JSON.stringify(typeValue)} in GET200/POST201`, async () => {
            let count = 0;
            globalThis.fetch = async (_url, options) => { count++; return response({ success: true, data: options.method === 'POST' ? item({ type: typeValue }) : [item({ type: typeValue })] }, options.method === 'POST' ? 201 : 200); };
            await assert.rejects(api.fetchModels(), error => error.kind === 'contract');
            await assert.rejects(api.createModel(input), error => error.kind === 'contract'); assert.equal(count, 2);
        });
    }
}
for (const [method, status] of [['GET', 200], ['GET', 201], ['GET', 202], ['POST', 200], ['POST', 201], ['POST', 202]]) {
    test(`model ${method} accepts only exact expected HTTP status: actual ${status}`, async () => {
        let count = 0;
        globalThis.fetch = async (_url, options) => { count++; assert.equal(options.method, method); return response({ success: true, data: method === 'POST' ? item() : [item()] }, status); };
        const call = method === 'POST' ? api.createModel(input) : api.fetchModels();
        if (status === (method === 'POST' ? 201 : 200)) await call;
        else await assert.rejects(call, error => error.kind === 'contract' && error.status === status);
        assert.equal(count, 1);
    });
}
for (const status of [200, 201, 202]) {
    test(`expectedStatus survives authenticated GET refresh: ${status}`, async () => {
        let current = { accessToken: 'old', refreshToken: 'refresh', epoch: 1, signal: new AbortController().signal }, calls = 0, refreshes = 0;
        client.configureSessionAccess({ snapshot: () => current, install: tokens => { current = { ...current, ...tokens }; return true; },
            refresh: async () => { refreshes++; return { accessToken: 'new', refreshToken: 'next' }; }, expire() {} });
        globalThis.fetch = async () => { calls++; return response({ same: true }, calls === 1 ? 401 : status); };
        const call = client.requestJson('/api/v1/models', { authenticated: true }, 200);
        if (status === 200) assert.deepEqual(await call, { same: true });
        else await assert.rejects(call, error => error.kind === 'contract' && error.status === status);
        assert.equal(calls, 2); assert.equal(refreshes, 1);
    });
}
for (const status of [400, 401, 403, 500, 503]) {
    test(`non-2xx ${status} retains HTTP application code; POST never refreshes/resends`, async () => {
        let count = 0;
        globalThis.fetch = async (_url, options) => { count++; assert.equal(options.method, 'POST'); return response({ success: false, error: { code: 1007, message: 'fake-private-sentinel' } }, status); };
        await assert.rejects(api.createModel(input), error => error.status === status && error.code === 1007 && error.kind === 'http' && !error.message.includes('fake-private'));
        assert.equal(count, 1);
    });
}
test('optional expectedStatus preserves old no-argument behavior for other successful 2xx', async () => {
    for (const status of [200, 201, 202]) {
        globalThis.fetch = async () => response({ legacy: true }, status);
        assert.deepEqual(await client.requestJson('/legacy'), { legacy: true });
    }
});
for (const changes of [{ tenant_id: Number.MAX_SAFE_INTEGER + 1 }, { created_at: '2026-02-30T00:00:00Z' },
    { credentials: { api_key: { configured: true }, app_secret: { configured: false } } },
    { parameters: { ...item().parameters, api_key: 'fake-private-sentinel' } }, { status: 'downloading' }, { id: '' }]) {
    test(`strict DTO rejects ${Object.keys(changes)[0]} without fake empty result`, async () => {
        globalThis.fetch = async () => response({ success: true, data: [item(changes)] });
        await assert.rejects(api.fetchModels(), error => error.kind === 'contract' && !error.message.includes('fake-private'));
    });
}
for (const data of [null, [item(), item()], Array.from({ length: 101 }, (_, i) => item({ id: String(i) }))]) {
    test(`strict list rejects ${data === null ? 'null' : data.length + ' entries/duplicates'}`, async () => {
        globalThis.fetch = async () => response({ success: true, data });
        await assert.rejects(api.fetchModels(), error => error.kind === 'contract');
    });
}
for (const role of ['owner', 'admin', 'contributor', 'viewer']) {
    test(`actual me/Query enables list and role ${role} determines create`, async () => {
        queryClient.setQueryData(['auth', 'me', store.epoch], account('user-a', 1, role));
        const hook = mount(); await settle();
        assert.equal(hook.canCreate.value, ['owner', 'admin'].includes(role));
        const query = queryClient.getQueryCache().find({ queryKey: ['models', store.epoch, 'user-a', 1] });
        for (const [key, value] of Object.entries({ retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false })) assert.equal(query.options[key], value);
    });
}
for (const outcome of ['malformed201', '202', 'network']) {
    test(`unknown ${outcome} survives close/unmount; only complete legal current GET200 releases`, async () => {
        let posts = 0, phase = 'initial';
        globalThis.fetch = async (_url, options) => {
            if (options.method === 'POST') { posts++; if (outcome === 'network') throw new TypeError('fake-private');
                return response({ success: true, data: item(outcome === 'malformed201' ? { type: ['KnowledgeQA'] } : {}) }, outcome === '202' ? 202 : 201); }
            if (phase === 'initial') return response({ success: true, data: [] });
            if (phase === '503') return response({}, 503);
            if (phase === '202') return response({ success: true, data: [] }, 202);
            if (phase === 'malformed') return response({ success: true, data: [item({ type: ['KnowledgeQA'] })] });
            if (phase === 'other-tenant') return response({ success: true, data: [item({ tenant_id: 2 })] });
            return response({ success: true, data: [item()] });
        };
        let hook = mount(); await settle();
        assert.equal(await hook.submit(input), false); assert.equal(hook.needsVerification.value, true);
        hook.clearDraftState(); assert.equal(await hook.submit(input), false);
        phase = '503'; application.unmount(); application = undefined; hook = mount(); await settle();
        assert.equal(hook.needsVerification.value, true);
        for (phase of ['503', '202', 'malformed', 'other-tenant']) { await hook.retryList(); assert.equal(hook.needsVerification.value, true); assert.equal(await hook.submit(input), false); }
        phase = 'valid'; await hook.retryList(); assert.equal(hook.needsVerification.value, false); assert.equal(hook.items.value.length, 1); assert.equal(posts, 1);
        assert.equal(hook.submitError.value, '');
    });
}
test('single synchronous submission; confirmed201 plus refresh503 is saved, not failed create', async () => {
    let posts = 0; const gate = deferred(); let created = false;
    globalThis.fetch = async (_url, options) => {
        if (options.method === 'POST') { posts++; await gate.promise; created = true; return response({ success: true, data: item() }, 201); }
        return created ? response({}, 503) : response({ success: true, data: [] });
    };
    const hook = mount(); await settle(); const pending = hook.submit(input);
    assert.equal(await hook.submit(input), false); assert.equal(hook.isSubmitting.value, true);
    gate.resolve(); assert.equal(await pending, true); assert.match(hook.submitError.value, /已保存.*列表刷新失败/);
    assert.equal(hook.needsVerification.value, true); assert.equal(hook.isSubmitting.value, false); assert.equal(posts, 1);
    globalThis.fetch = async () => response({ success: true, data: [item()] }); await hook.retryList();
    assert.equal(hook.needsVerification.value, false);
});
for (const operation of ['list', 'create']) for (const outcome of ['success', 'error']) for (const change of ['epoch', 'user', 'tenant', 'unmount', 'restore']) {
    test(`late ${operation} ${outcome} across ${change} never pollutes new owner/finally`, async () => {
        const gate = deferred(); let pendingList = operation === 'list', posted = false;
        globalThis.fetch = async (_url, options) => {
            if (options.method === 'POST') { posted = true; return gate.promise; }
            if (pendingList) { pendingList = false; return gate.promise; }
            return response({ success: true, data: [] });
        };
        let hook = mount(); await settle(); const oldHook = hook;
        const pending = operation === 'create' ? hook.submit(input) : undefined; await settle();
        if (change === 'epoch') { store.invalidateSession(); install('user-b', 2); }
        if (change === 'user') queryClient.setQueryData(['auth', 'me', store.epoch], account('user-b', 1));
        if (change === 'tenant') queryClient.setQueryData(['auth', 'me', store.epoch], account('user-a', 2));
        if (change === 'restore') { const waitMe = deferred(); globalThis.fetch = async url => url.endsWith('/me') ? waitMe.promise : response({ success: true, data: [] }); void hook.accountQuery.refetch(); await settle(); assert.equal(hook.canCreate.value, false); waitMe.resolve(response(account())); }
        if (change === 'unmount') { application.unmount(); application = undefined; hook = mount(); }
        await settle(); const before = hook.submitError.value;
        if (outcome === 'success') gate.resolve(response({ success: true, data: operation === 'create' ? item() : [item()] }, operation === 'create' ? 201 : 200));
        else gate.reject(new TypeError('fake-private-late'));
        if (pending) assert.equal(await pending, false);
        await settle(); assert.deepEqual(hook.items.value, []); assert.equal(hook.submitError.value, before);
        assert.equal(hook.isSubmitting.value, false); if (operation === 'create') assert.equal(posted, true);
        if (change !== 'unmount') assert.equal(oldHook, hook);
    });
}
for (const outcome of ['success', 'error']) {
    test(`old create ${outcome}/finally cannot clear a newer active submission`, async () => {
        const oldGate = deferred(), newGate = deferred(); let posts = 0;
        globalThis.fetch = async (_url, options) => {
            if (options.method === 'POST') { posts++; return posts === 1 ? oldGate.promise : newGate.promise; }
            return response({ success: true, data: [] });
        };
        const hook = mount(); await settle(); const oldPending = hook.submit(input);
        store.invalidateSession(); install('user-b', 2); await settle();
        const newPending = hook.submit(input); assert.equal(hook.isSubmitting.value, true);
        if (outcome === 'success') oldGate.resolve(response({ success: true, data: item() }, 201));
        else oldGate.reject(new TypeError('fake-private-late'));
        assert.equal(await oldPending, false); assert.equal(hook.isSubmitting.value, true); assert.equal(hook.submitError.value, '');
        newGate.resolve(response({ success: true, data: item({ tenant_id: 2 }) }, 201));
        assert.equal(await newPending, true); assert.equal(hook.isSubmitting.value, false); assert.equal(posts, 2);
    });
}
test('timeout/abort cleanup and non-JSON remain original transport semantics', async context => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    globalThis.fetch = async (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('fake-private-abort')), { once: true }));
    const timed = assert.rejects(api.createModel(input), error => error.kind === 'timeout' && !error.message.includes('fake-private'));
    context.mock.timers.tick(15000); await timed;
    const controller = new AbortController();
    const cancelled = assert.rejects(api.createModel(input, controller.signal), error => error.kind === 'cancelled');
    controller.abort(); await cancelled;
    context.mock.timers.reset();
    globalThis.fetch = async () => new Response('not JSON', { status: 201 });
    await assert.rejects(api.createModel(input), error => error.kind === 'contract' && error.status === 201);
});
test('models page removes redundant notices and space identity while preserving actions', async () => {
    const page = await readFile(new URL('../src/views/models/index.vue', import.meta.url), 'utf8');
    assert.equal(page.includes('所有配置均未检测：仅 remote / generic 元数据'), false);
    assert.equal(page.includes('本轮容量：models 全库最多 1000 行'), false);
    assert.equal(page.includes('当前空间：<strong>{{ account.tenant.name }}</strong>'), false);
    assert.equal(page.includes('空间 ID：{{ account.tenant.id }}'), false);
    assert.match(page, /刷新列表并核对结果/);
    assert.match(page, /创建模型配置/);
});

test('GET snapshot begun before uncertain write cannot release its guard', async () => {
    const gate = deferred(); let first = true;
    globalThis.fetch = async (_url, options) => {
        if (options.method === 'POST') return response({ success: true, data: item() }, 202);
        if (first) { first = false; return gate.promise; }
        return response({ success: true, data: [item()] });
    };
    const hook = mount(); await settle(); assert.equal(await hook.submit(input), false);
    gate.resolve(response({ success: true, data: [] })); await settle();
    assert.equal(hook.needsVerification.value, true);
    await hook.retryList(); assert.equal(hook.needsVerification.value, false);
});
for (const change of ['logout', 'expire', 'pending', 'persistence-failure']) {
    test(`${change} clears auth/KB/models/uncertain writes while preserving health`, async () => {
        queryClient.setQueryData(['models', store.epoch, 'user-a', 1], [item()]);
        queryClient.setQueryData(['knowledge-bases'], ['old']); queryClient.setQueryData(['health'], { status: 'ok' });
        uncertain.markModelWriteUncertain(`${store.epoch}:user-a:1`); const key = `${store.epoch}:user-a:1`;
        if (change === 'logout') await session.useSession().signOut();
        if (change === 'expire') store.invalidateSession();
        if (change === 'pending') store.beginLogout();
        if (change === 'persistence-failure') {
            store.invalidateSession(); globalThis.sessionStorage.setItem = () => { throw new Error('fake-private-storage'); };
            globalThis.fetch = async () => response({ success: true, token: 'new', refresh_token: 'new-refresh', user: account().user, active_tenant: account().tenant, memberships: account().memberships });
            await assert.rejects(session.useSession().signIn({ email: 'model-test@example.com', password: 'test-only' }));
        }
        for (const prefix of ['models', 'knowledge-bases', 'auth']) assert.equal(queryClient.getQueriesData({ queryKey: [prefix] }).length, 0);
        assert.equal(uncertain.hasModelWriteUncertainty(key), false); assert.deepEqual(queryClient.getQueryData(['health']), { status: 'ok' });
    });
}
