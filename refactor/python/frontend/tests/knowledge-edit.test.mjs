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
const modules = ['types/knowledge-bases', 'api/client', 'api/auth', 'api/model-write-state', 'api/knowledge-base-write-state', 'api/knowledge-bases', 'stores/session', 'hooks/useSession', 'hooks/useKnowledgeBaseDetail', 'hooks/useKnowledgeBaseEdit'];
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
const { useKnowledgeBaseEdit } = await import(pathToFileURL(join(directory, 'hooks-useKnowledgeBaseEdit.mjs')));
const registry = await import(pathToFileURL(join(directory, 'api-knowledge-base-write-state.mjs')));
const originalFetch = globalThis.fetch;
let queryClient, store, pinia, application, storage;
const applications = [];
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
function mount(resource = ref(A), editOverrides = {}) {
    let hook, editor;
    application = renderer.createApp({ setup() {
        hook = useKnowledgeBaseDetail({ resourceID: computed(() => resource.value) });
        editor = useKnowledgeBaseEdit({ resourceID:computed(()=>resource.value), account:hook.account, accountQuery:hook.accountQuery, detail:hook.detail, detailStatus:hook.status, isDetailRetrying:hook.isRetrying, retryDetail:hook.retry, ...editOverrides });
        return () => { void editor.canEdit.value; void hook.status.value; void hook.detail.value; void hook.error.value; return null; };
    } });
    application.use(pinia); application.use(VueQueryPlugin, { queryClient }); application.mount({}); applications.push(application);
    return { hook, editor, resource };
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
    globalThis.location = { origin:'http://isolated.example' }; registry.clearKnowledgeBaseWriteState();
    install(); globalThis.fetch = async () => response({ success: true, data: [] });
});
afterEach(() => { for(const app of applications.splice(0)) if(app._instance) app.unmount(); application = undefined; queryClient.clear(); globalThis.fetch = originalFetch; });
after(async () => { delete globalThis.sessionStorage; await rm(directory, { recursive: true }); });


const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const success = overrides => response({ success: true, data: item(overrides) });


// Explicit source simulation, not evidence of real browser redirect handling.
function sourced(body, status = 200, properties = {}, media = 'application/json') {
    const value = new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers:{'Content-Type':media} });
    for (const [key, entry] of Object.entries({ url:`${location.origin}/api/v1/knowledge-bases/${A}`, type:'basic', redirected:false, ...properties }))
        Object.defineProperty(value,key,{value:entry});
    return value;
}
const refusal = (message='Invalid knowledge base request',code=1000)=>({success:false,error:{code,message,details:null}});
const patchError = async (transport, input={name:'changed'}, id=A, token=Symbol()) => {
    globalThis.fetch=transport;
    try { await api.patchKnowledgeBase(id,input,undefined,token,()=>true); assert.fail('expected rejection'); }
    catch(error) { return {error,token}; }
};
for(const [status,code,messages] of [
    [400,1000,['Invalid knowledge base ID','Unsupported knowledge base query parameters','Content-Type must be application/json',
        'Unsupported knowledge base fields','Invalid knowledge base request','name cannot be empty',
        'Knowledge base name exceeds 255 characters','Knowledge base description exceeds 4000 characters','Knowledge base request body exceeds 1 MiB']],
    [400,1010,['Authentication token is too long','X-Tenant-ID must be a positive integer']],
    [401,1001,['Invalid or expired authentication token']],
    [403,1002,['Current workspace or membership is unavailable','Current workspace does not match authentication','Knowledge base update is not permitted']],
    [404,1003,['knowledge base not found']],
]) for(const message of messages) test(`fixed refusal ${status}/${code}/${message}`,async()=>{
    let calls=0;
    const {error,token}=await patchError(async(_url,options)=>{calls++; assert.equal(options.redirect,'error'); assert.equal(options.method,'PATCH');return sourced(refusal(message,code),status);});
    assert.equal(calls,1);assert.equal(api.isKnowledgeBasePatchRejection(error,token),true);
    assert.match(error.message,/未保存/);assert.equal(api.isKnowledgeBasePatchRejection(error,Symbol()),false);
    assert.equal(api.isKnowledgeBasePatchRejection(new client.ApiError(error.message,error.status,error.code,error.kind),token),false);
    assert.equal(api.isKnowledgeBasePatchRejection({...error},token),false);
    error.message='tampered'; assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);
});
for(const [label,body,status,props,media] of [
    ['contradiction',{...refusal(),success:true},400],['missing-details',{success:false,error:{code:1000,message:'Invalid knowledge base request'}},400],
    ['extra-outer',{...refusal(),data:{}},400],['extra-inner',{success:false,error:{...refusal().error,extra:1}},400],
    ['details',{success:false,error:{...refusal().error,details:[]}},400],['wrong-code',refusal(undefined,1001),400],
    ['wrong-message',refusal('Invalid knowledge base request PRIVATE'),400],['wrong-status',refusal(),403],
    ['bad-json','{',400],['default-source',refusal(),400,{type:'default',url:''}],
    ['wrong-resource',refusal(),400,{url:`http://isolated.example/api/v1/knowledge-bases/${B}`}],
    ['query',refusal(),400,{url:`http://isolated.example/api/v1/knowledge-bases/${A}?x=1`}],
    ['cross-origin',refusal(),400,{url:`http://other.example/api/v1/knowledge-bases/${A}`}],
    ['redirected',refusal(),400,{redirected:true}],['opaque',refusal(),400,{type:'opaque'}],
    ['media',refusal(),400,{},'text/plain'],['500',refusal(),500],['503',refusal(),503],
    ['201',{success:true,data:item()},201],['bad-success',{success:true,data:item({processing_count:1})},200],
    ['success-other-resource',{success:true,data:item()},200,{url:`http://isolated.example/api/v1/knowledge-bases/${B}`}],
]) test(`unproven ${label} never issues refusal`,async()=>{
    let calls=0;const {error,token}=await patchError(async()=>{calls++;return sourced(body,status,props,media);});
    assert.equal(calls,1); assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);
    assert.equal(api.isKnowledgeBasePatchNotDispatched(error,token),false);assert.doesNotMatch(error.message,/未保存|PRIVATE/);
});
test('transport evidence binds original path and frozen copy',async()=>{
    const token=Symbol(),path=`/api/v1/knowledge-bases/${A}`;
    globalThis.fetch=async()=>sourced(refusal(),400);
    await assert.rejects(client.requestJson(path,{method:'PATCH',authenticated:true,body:{},knowledgeBasePatch:{requestToken:token,onDispatch:()=>true}},200),error=>{
        const evidence=client.getKnowledgeBasePatchFailureEvidence(error,token,path);
        assert.ok(Object.isFrozen(evidence));assert.equal(evidence.phase,'response');
        assert.equal(client.getKnowledgeBasePatchFailureEvidence(error,token,path+'?x'),undefined);
        assert.equal(client.getKnowledgeBasePatchFailureEvidence(error,Symbol(),path),undefined);return true;
    });
});
for(const reason of ['input','callback-false','callback-throw','no-origin','no-session','serialization']) test(`local ${reason} zero fetch`,async()=>{
    let calls=0, dispatched=0;globalThis.fetch=async()=>{calls++;return sourced({success:true,data:item()});};
    if(reason==='no-origin') delete globalThis.location;
    if(reason==='no-session') store.invalidateSession();
    const body=reason==='serialization'?{name:'new',toJSON(){throw Error('private');}}:{name:'new'};
    const token=Symbol();
    await assert.rejects(api.patchKnowledgeBase(reason==='input'?'bad':A,body,undefined,token,()=>{
        dispatched++;if(reason==='callback-throw')throw Error('private'); return reason!=='callback-false';
    }),error=>!api.isKnowledgeBasePatchRejection(error,token));
    assert.equal(calls,0); if(!reason.startsWith('callback'))assert.equal(dispatched,0);
});
test('onDispatch is synchronous immediately before only fetch; synchronous fetch throw remains unknown',async()=>{
    const events=[],token=Symbol();globalThis.fetch=()=>{events.push('fetch');throw Error('private');};
    await assert.rejects(api.patchKnowledgeBase(A,{name:'new'},undefined,token,()=>{events.push('dispatch');return true;}),error=>{
        assert.equal(api.isKnowledgeBasePatchNotDispatched(error,token),false);return true;
    });assert.deepEqual(events,['dispatch','fetch']);
});
for(const outcome of ['success','reject','unknown','read-failure']) test(`real VueQuery submit ${outcome}`,async()=>{
    let current=item(), writes=0,reads=0,body;
    globalThis.fetch=async(url,options)=>{
        if(options.method==='PATCH') {writes++;body=JSON.parse(options.body);
            if(outcome==='reject')return sourced(refusal(),400);
            if(outcome==='unknown')throw TypeError('private');
            current=item({...body}); return sourced({success:true,data:current});}
        reads++;if(writes&&outcome==='read-failure')return response(refusal(),503);
        return response({success:true,data:current});
    };
    const {editor,hook}=mount();await settle();assert.equal(hook.status.value,'success');await editor.open();
    editor.draft.value.name='new';const first=editor.submit();const second=editor.submit();await Promise.all([first,second]);await settle();
    assert.equal(writes,1);assert.deepEqual(body,{name:'new'});
    if(outcome==='success'){assert.equal(editor.isOpen.value,false);assert.equal(editor.phase.value,'verified');assert.equal(hook.detail.value.name,'new');assert.ok(reads>=2);}
    else {assert.equal(editor.draft.value.name,'new');assert.equal(editor.phase.value,{'reject':'rejected','unknown':'uncertain','read-failure':'saved-unread'}[outcome]);assert.equal(editor.canSubmit.value,outcome==='reject');}
});
for(const change of ['resource','ABA','close-reopen','epoch','user','tenant','temporary-me','role','unmount']) for(const outcome of ['success','error'])
 test(`edit stale ${outcome} after ${change}`,async()=>{
    const old=deferred();let writes=0;
    globalThis.fetch=async(url,options)=>options.method==='PATCH'?(writes++,old.promise):success({id:url.endsWith(B)?B:A});
    const {editor,hook,resource}=mount();await settle();await editor.open();editor.draft.value.name='OLD draft';
    const pending=editor.submit();await settle();assert.equal(writes,1);
    const key=JSON.stringify([store.epoch,'user-a',1,A]);
    if(change==='resource')resource.value=B;
    if(change==='ABA'){resource.value=B;resource.value=A;}
    if(change==='close-reopen'){editor.close();await editor.open();}
    if(change==='epoch'){store.invalidateSession();install();}
    if(change==='user')queryClient.setQueryData(['auth','me',store.epoch],account('user-b'));
    if(change==='tenant')queryClient.setQueryData(['auth','me',store.epoch],account('user-a',2));
    if(change==='temporary-me'){ globalThis.fetch=async()=>new Promise(()=>{}); void hook.accountQuery.refetch(); }
    if(change==='role'){const value=account();value.memberships[0].role='viewer';queryClient.setQueryData(['auth','me',store.epoch],value);}
    if(change==='unmount'){application.unmount();application=undefined;}
    if(['resource','ABA','epoch','user','tenant','role'].includes(change))assert.equal(editor.isOpen.value,false,'must synchronously hide old draft');
    await settle();assert.equal(registry.getKnowledgeBaseWrite(key)?.state,change==='epoch'?undefined:'uncertain');
    if(outcome==='success')old.resolve(sourced({success:true,data:item({name:'OLD saved'})}));else old.reject(Error('OLD error'));
    await pending;await settle();assert.notEqual(hook.detail.value?.name,'OLD saved');assert.equal(registry.getKnowledgeBaseWrite(key)?.state,change==='epoch'?undefined:'uncertain');
    assert.equal(writes,1);assert.equal(editor.isSubmitting.value,false);
});
test('unknown verifies only GET; explicit same-token acknowledgment required; failed GET retains lock',async()=>{
    let writes=0,failRead=false;
    globalThis.fetch=async(_url,options)=>{if(options.method==='PATCH'){writes++;throw TypeError('lost');}return failRead?response(refusal(),503):success();};
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name='draft';await editor.submit();
    assert.equal(editor.phase.value,'uncertain');editor.acknowledgeVerification();assert.equal(editor.canSubmit.value,false);
    failRead=true;await editor.verify();editor.acknowledgeVerification();assert.equal(editor.canSubmit.value,false);
    failRead=false;await editor.verify();assert.equal(editor.canSubmit.value,false);assert.equal(writes,1);
    editor.acknowledgeVerification();assert.equal(editor.canSubmit.value,true);assert.equal(editor.draft.value.name,'draft');assert.equal(writes,1);
});

test('multi-instance same resource synchronous registry exclusion; another resource independent',async()=>{
    const old=deferred();let writes=0;
    globalThis.fetch=async(url,options)=>options.method==='PATCH'?(writes++,old.promise):success({id:url.endsWith(B)?B:A});
    const first=mount(),second=mount(),other=mount(ref(B));await settle();
    await first.editor.open();await second.editor.open();await other.editor.open();
    first.editor.draft.value.name='one';second.editor.draft.value.name='two';other.editor.draft.value.name='other';
    const one=first.editor.submit(),two=second.editor.submit(),three=other.editor.submit();await settle();assert.equal(writes,2);
    first.editor.close();other.editor.close();old.reject(TypeError('lost'));await Promise.all([one,two,three]);
    assert.equal(registry.getKnowledgeBaseWrite(JSON.stringify([store.epoch,'user-a',1,A])).state,'uncertain');
    assert.equal(registry.getKnowledgeBaseWrite(JSON.stringify([store.epoch,'user-a',1,B])).state,'uncertain');
});
test('registry compare-token cleanup cannot clear replacement or other resource',()=>{
    const old=Symbol(),fresh=Symbol();assert.equal(registry.beginKnowledgeBaseWrite('a',old),true);
    assert.equal(registry.beginKnowledgeBaseWrite('a',fresh),false);registry.beginKnowledgeBaseWrite('b',fresh);
    registry.clearKnowledgeBaseWrite('a',old);registry.beginKnowledgeBaseWrite('a',fresh);
    registry.clearKnowledgeBaseWrite('a',old);registry.markKnowledgeBaseWrite('a',old,'uncertain');
    assert.equal(registry.getKnowledgeBaseWrite('a').token,fresh);assert.equal(registry.getKnowledgeBaseWrite('a').state,'pending');
    assert.equal(registry.getKnowledgeBaseWrite('b').token,fresh);
});
test('list invalidation exact owner all/mine/others excludes detail and other identities',async()=>{
    const keys=[...['all','mine','others'].map(f=>['knowledge-bases',store.epoch,'user-a',1,f]),
        ['knowledge-bases',store.epoch,'user-b',1,'all'],['knowledge-bases',store.epoch,'user-a',2,'all'],
        ['knowledge-bases',store.epoch+1,'user-a',1,'all']];
    for(const key of keys)queryClient.setQueryData(key,{safe:'sentinel'});
    globalThis.fetch=async(_url,options)=>options.method==='PATCH'?sourced(refusal(),400):success();
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name='new';await editor.submit();
    for(let index=0;index<keys.length;index++)assert.equal(queryClient.getQueryState(keys[index]).isInvalidated,index<3);
    assert.equal(queryClient.getQueryState(['knowledge-bases','detail',store.epoch,'user-a',1,A]).isInvalidated,false);
});
for(const role of ['owner','admin','contributor','viewer']) for(const creator of ['user-a','other',''])
 test(`edit current permission ${role}/${creator}`,async()=>{
    const value=account();value.memberships[0].role=role;queryClient.setQueryData(['auth','me',store.epoch],value);
    globalThis.fetch=async()=>success({creator_id:creator});const {editor}=mount();await settle();
    assert.equal(editor.canEdit.value,['owner','admin'].includes(role)||role==='contributor'&&creator==='user-a');
});
test('no-diff and Unicode validation never dispatch; draft never mutates detail',async()=>{
    let writes=0;globalThis.fetch=async(_url,options)=>{if(options.method==='PATCH')writes++;return success();};
    const {editor,hook}=mount();await settle();await editor.open();await editor.submit();assert.equal(writes,0);
    editor.draft.value.name='😀'.repeat(51);await editor.submit();assert.equal(writes,0);assert.ok(editor.nameError.value);
    editor.draft.value.name='😀'.repeat(50);assert.equal(editor.nameError.value,'');
    editor.draft.value.description='😀'.repeat(501);assert.ok(editor.descriptionError.value);await editor.submit();assert.equal(writes,0);
    assert.equal(hook.detail.value.name,'真实空知识库');editor.close();await editor.open();assert.equal(editor.draft.value.name,'真实空知识库');
});
test('before-dispatch close clears only pending and never fetches',async()=>{
    globalThis.fetch=async()=>success();const {editor}=mount();await settle();await editor.open();editor.draft.value.name='new';
    const original=queryClient.cancelQueries.bind(queryClient),gate=deferred();queryClient.cancelQueries=()=>gate.promise;
    let writes=0;globalThis.fetch=async()=>{writes++;return success();};const pending=editor.submit();editor.close();
    assert.equal(registry.getKnowledgeBaseWrite(JSON.stringify([store.epoch,'user-a',1,A])),undefined);
    gate.resolve();await pending;assert.equal(writes,0);queryClient.cancelQueries=original;
});

for(const reason of ['network','timeout','abort'])test(`dispatched ${reason} has no refusal or local evidence`,async context=>{
    const controller=new AbortController(),token=Symbol();let calls=0;
    if(reason==='timeout')context.mock.timers.enable({apis:['setTimeout']});
    globalThis.fetch=async(_url,options)=>{calls++;if(reason==='network')throw TypeError('private');return new Promise((_resolve,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason)));};
    const pending=api.patchKnowledgeBase(A,{name:'new'},controller.signal,token,()=>true);
    if(reason==='abort')controller.abort();if(reason==='timeout')context.mock.timers.tick(30000);
    await assert.rejects(pending,error=>{assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);assert.equal(api.isKnowledgeBasePatchNotDispatched(error,token),false);return true;});assert.equal(calls,1);
});
test('pre-aborted signal zero dispatch',async()=>{
    const controller=new AbortController();controller.abort();let calls=0,dispatches=0;
    globalThis.fetch=async()=>{calls++;return success();};const token=Symbol();
    await assert.rejects(api.patchKnowledgeBase(A,{name:'new'},controller.signal,token,()=>{dispatches++;return true;}));
    assert.equal(calls,0);assert.equal(dispatches,0);
});
test('old finally cannot clear new same-resource verification lock after close/reopen',async()=>{
    const writeGate=deferred(),readGate=deferred();let writes=0,holdReads=false;
    globalThis.fetch=async(_url,options)=>options.method==='PATCH'?(writes++,writeGate.promise):(holdReads?readGate.promise:success());
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name='old';const old=editor.submit();await settle();editor.close();
    holdReads=true;const fresh=editor.open();await settle();assert.equal(editor.isOpening.value,true);
    writeGate.reject(TypeError('late'));await old;assert.equal(editor.isOpening.value,true);assert.equal(editor.canSubmit.value,false);
    readGate.resolve(success());await fresh;await settle();assert.equal(editor.phase.value,'uncertain');assert.equal(writes,1);
});
test('unknown survives unmount and new instance requires real GET plus acknowledgment',async()=>{
    let writes=0;globalThis.fetch=async(_url,options)=>{if(options.method==='PATCH'){writes++;throw TypeError('lost');}return success();};
    const first=mount();await settle();await first.editor.open();first.editor.draft.value.name='draft';await first.editor.submit();
    application.unmount();application=undefined;
    const second=mount();await settle();await second.editor.open();assert.equal(second.editor.phase.value,'uncertain');
    assert.equal(second.editor.canSubmit.value,false);assert.equal(writes,1);second.editor.acknowledgeVerification();
    second.editor.draft.value.name='new intention';assert.equal(second.editor.canSubmit.value,true);
});
test('committed unread survives close and only GET recovers on reopen',async()=>{
    let writes=0,fail=false,current=item();globalThis.fetch=async(_url,options)=>{
        if(options.method==='PATCH'){writes++;current=item({name:'committed'});fail=true;return sourced({success:true,data:current});}
        return fail?response(refusal(),503):response({success:true,data:current});};
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name='committed';await editor.submit();
    assert.equal(editor.phase.value,'saved-unread');editor.close();fail=false;
    // The readonly query is currently failed, so restore it explicitly before reopening.
    const fresh=mount();await settle();await fresh.editor.open();await settle();
    assert.equal(fresh.editor.isOpen.value,false);assert.equal(fresh.editor.phase.value,'verified');assert.equal(writes,1);
});

for(const status of [500,501,502,503,504,599])test(`all server failures ${status} keep unknown even matching envelope`,async()=>{
    const {error,token}=await patchError(async()=>sourced(refusal(),status));assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);
});
for(const policyCase of ['GET','unauthenticated','wrong-path','query','wrong-status'])test(`policy ${policyCase} rejected before fetch`,async()=>{
    let calls=0,dispatches=0;globalThis.fetch=async()=>{calls++;return success();};const token=Symbol();
    await assert.rejects(client.requestJson(policyCase==='wrong-path'?'/api/v1/models':`/api/v1/knowledge-bases/${A}${policyCase==='query'?'?x=1':''}`,{
        method:policyCase==='GET'?'GET':'PATCH',authenticated:policyCase!=='unauthenticated',body:{name:'new'},knowledgeBasePatch:{requestToken:token,onDispatch:()=>{dispatches++;return true;}}},policyCase==='wrong-status'?201:200));
    assert.equal(calls,0);assert.equal(dispatches,0);
});
for(const state of ['success','unknown'])test(`resolved retry without new raw cache cannot verify ${state}`,async()=>{
    globalThis.fetch=async(_url,options)=>options.method==='PATCH'?(state==='unknown'?Promise.reject(TypeError('lost')):sourced({success:true,data:item({name:'new'})})):success();
    let stopRetry=false,hook;const {editor,hook:realHook}=mount(ref(A),{retryDetail:async()=>{if(!stopRetry)await hook.retry();}});hook=realHook;await settle();await editor.open();assert.equal(editor.isOpen.value,true);stopRetry=true;editor.draft.value.name='new';await editor.submit();
    assert.equal(editor.phase.value,state==='success'?'saved-unread':'uncertain');await editor.verify();editor.acknowledgeVerification();
    assert.equal(editor.canSubmit.value,false);assert.ok(registry.getKnowledgeBaseWrite(JSON.stringify([store.epoch,'user-a',1,A])));
});
test('verification proof cannot clear a replaced resource token',async()=>{
    globalThis.fetch=async(_url,options)=>options.method==='PATCH'?Promise.reject(TypeError('lost')):success();
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name='new';await editor.submit();await editor.verify();
    const key=JSON.stringify([store.epoch,'user-a',1,A]),old=registry.getKnowledgeBaseWrite(key).token,fresh=Symbol();
    registry.clearKnowledgeBaseWrite(key,old);registry.beginKnowledgeBaseWrite(key,fresh);registry.markKnowledgeBaseWrite(key,fresh,'uncertain');
    editor.acknowledgeVerification();assert.equal(registry.getKnowledgeBaseWrite(key).token,fresh);assert.equal(editor.canSubmit.value,false);
});
test('late GET after verify-close-reopen cannot acknowledge or alter the new draft',async()=>{
    let hold=false;const gate=deferred();globalThis.fetch=async(_url,options)=>options.method==='PATCH'?Promise.reject(TypeError('lost')):(hold?gate.promise:success());
    const {editor,hook}=mount();await settle();await editor.open();editor.draft.value.name='old';await editor.submit();hold=true;
    const old=editor.verify();await settle();editor.close();hold=false;
    // Reopening while the sole readonly detail is still pending must not invent a draft.
    await editor.open();assert.equal(editor.isOpen.value,false);
    gate.resolve(success({name:'OLD READ'}));await old;await settle();
    await hook.retry();await settle();await editor.open();
    assert.notEqual(editor.draft.value.name,'OLD READ');assert.equal(editor.phase.value,'uncertain');assert.equal(editor.canSubmit.value,false);
});

for(const [label,props] of [ ['fragment',{url:`http://isolated.example/api/v1/knowledge-bases/${A}#fragment`}],
    ['missing-url',{url:undefined}],['missing-type',{type:undefined}],['missing-redirected',{redirected:undefined}],
    ...['cors','opaqueredirect','error','default','opaque'].map(type=>[type,{type}])])
 test(`attempt2 source partition ${label} rejects success and refusal`,async()=>{
    for(const [body,status] of [[refusal(),400],[{success:true,data:item()},200]]){
        const {error,token}=await patchError(async()=>sourced(body,status,props));
        assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);assert.equal(api.isKnowledgeBasePatchNotDispatched(error,token),false);
    }
 });
for(const code of [1000.5,'1000',null,true])test(`attempt2 noninteger code ${code}`,async()=>{
    const {error,token}=await patchError(async()=>sourced(refusal(undefined,code),400));assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);
});
for(const status of [201,202,204,206,299])test(`attempt2 non200 success ${status} stays unknown`,async()=>{
    const {error,token}=await patchError(async()=>status===204?sourced(null,200,{status:204}):sourced({success:true,data:item()},status));
    assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);assert.equal(api.isKnowledgeBasePatchNotDispatched(error,token),false);
});
for(const [label,data] of [['null',null],['array',[item()]],['secret',item({vlm_config:{...item().vlm_config,api_key:'private'}})],
    ['tenant',item({tenant_id:0})],['id',item({id:B})],['count',item({knowledge_count:0,processing_count:1})]])
 test(`attempt2 malformed success ${label}`,async()=>{
    const {error,token}=await patchError(async()=>sourced({success:true,data},200));assert.equal(api.isKnowledgeBasePatchRejection(error,token),false);assert.doesNotMatch(error.message,/private/);
 });
test('attempt2 evidence cannot transfer via fetch rejection to another request or business wrapper',async()=>{
    let original;const token=Symbol(),path=`/api/v1/knowledge-bases/${A}`;globalThis.fetch=async()=>sourced(refusal(),400);
    try{await client.requestJson(path,{method:'PATCH',authenticated:true,body:{},knowledgeBasePatch:{requestToken:token,onDispatch:()=>true}},200);}catch(error){original=error;}
    assert.ok(client.getKnowledgeBasePatchFailureEvidence(original,token,path));
    for(const [id,newToken] of [[A,Symbol()],[B,Symbol()],[B,token]]){
        const {error}=await patchError(async()=>{throw original;},{name:'new'},id,newToken);
        assert.equal(api.isKnowledgeBasePatchRejection(error,newToken),false);
    }
});
test('attempt2 observer mismatch after real retry cannot unlock unknown',async()=>{
    const observed=ref();let hook,breakProof=false;globalThis.fetch=async(_url,options)=>options.method==='PATCH'?Promise.reject(TypeError('lost')):success();
    const mounted=mount(ref(A),{detail:computed(()=>observed.value),retryDetail:async()=>{await hook.retry();await settle();observed.value=breakProof?{...hook.detail.value}:hook.detail.value;}});hook=mounted.hook;
    await settle();observed.value=hook.detail.value;await mounted.editor.open();assert.equal(mounted.editor.isOpen.value,true);breakProof=true;mounted.editor.draft.value.name='draft';await mounted.editor.submit();await mounted.editor.verify();mounted.editor.acknowledgeVerification();
    assert.equal(mounted.editor.canSubmit.value,false);assert.equal(mounted.editor.phase.value,'uncertain');
});
test('attempt2 raw reference replacement after successful verification invalidates proof',async()=>{
    globalThis.fetch=async(_url,options)=>options.method==='PATCH'?Promise.reject(TypeError('lost')):success();
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name='draft';await editor.submit();await editor.verify();
    const key=['knowledge-bases','detail',store.epoch,'user-a',1,A],value=queryClient.getQueryData(key);
    queryClient.setQueryData(key,{...value,owner:{...value.owner,requestGeneration:value.owner.requestGeneration+1}});
    editor.acknowledgeVerification();assert.equal(editor.canSubmit.value,false);assert.ok(registry.getKnowledgeBaseWrite(JSON.stringify([store.epoch,'user-a',1,A])));
});
for(const stage of ['preparing','dispatched','verified-read'])test(`attempt2 temporary me refetch during ${stage} preserves exact protections`,async()=>{
    const gate=deferred(),me=deferred();let writes=0,holdWrite=stage==='dispatched';
    globalThis.fetch=async(url,options)=>url.endsWith('/auth/me')?me.promise:options.method==='PATCH'?(writes++,holdWrite?gate.promise:Promise.reject(TypeError('lost'))):success();
    const {editor,hook}=mount();await settle();await editor.open();editor.draft.value.name='draft';
    let pending,original;
    if(stage==='preparing'){original=queryClient.cancelQueries.bind(queryClient);queryClient.cancelQueries=()=>gate.promise;pending=editor.submit();}
    else {pending=editor.submit();if(stage==='dispatched')await settle();else{await pending;await editor.verify();}}
    void hook.accountQuery.refetch();await settle();assert.equal(editor.isOpen.value,false);
    const key=JSON.stringify([store.epoch,'user-a',1,A]);assert.equal(registry.getKnowledgeBaseWrite(key)?.state,stage==='preparing'?undefined:'uncertain');
    gate.resolve(stage==='dispatched'?sourced({success:true,data:item({name:'OLD'})}):undefined);await pending;
    if(original)queryClient.cancelQueries=original;
    me.resolve(response({success:true,data:account()}));await settle();assert.equal(editor.isOpen.value,false);
    assert.equal(writes,stage==='preparing'?0:1);
});
test('attempt2 cancelled late list response cannot reinstall pre-edit snapshot',async()=>{
    const list=deferred();let writes=0;const key=['knowledge-bases',store.epoch,'user-a',1,'all'];
    const old=queryClient.fetchQuery({queryKey:key,queryFn:({signal})=>{void signal;return list.promise;}}).catch(()=>undefined);
    globalThis.fetch=async(_url,options)=>{if(options.method==='PATCH'){writes++;return sourced({success:true,data:item({name:'saved'})});}return success({name:writes?'saved':'before'});};
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name='saved';await editor.submit();
    list.resolve({old:'must not install'});await old;await settle();assert.notDeepEqual(queryClient.getQueryData(key),{old:'must not install'});assert.equal(editor.phase.value,'verified');
});

test('attempt2 serializer throw is genuinely before onDispatch and fetch',async()=>{
    let calls=0,dispatches=0;const token=Symbol(),body={name:'new',toJSON(){throw Error('private serializer');}};
    globalThis.fetch=async()=>{calls++;return success();};
    await assert.rejects(client.requestJson(`/api/v1/knowledge-bases/${A}`,{method:'PATCH',authenticated:true,body,
        knowledgeBasePatch:{requestToken:token,onDispatch:()=>{dispatches++;return true;}}},200),error=>{
        assert.equal(client.getKnowledgeBasePatchFailureEvidence(error,token,`/api/v1/knowledge-bases/${A}`).phase,'not-dispatched');return true;
    });assert.equal(calls,0);assert.equal(dispatches,0);
});
for (const [label, name, count, valid] of [
    ['Chinese50', '中'.repeat(50), 50, true], ['Chinese51', '中'.repeat(51), 51, false],
    ['emoji50', '😀'.repeat(50), 50, true], ['emoji51', '😀'.repeat(51), 51, false],
    ['combining50', 'é'.repeat(25), 50, true], ['combining51', 'é'.repeat(25)+'x', 51, false],
    ['trim', '　'+ '名'.repeat(50)+'\u0085', 50, true], ['blank', '　 \n', 0, false],
]) test(`r5 name codepoints ${label}`, async()=>{
    let writes=0;globalThis.fetch=async(_u,o)=>{if(o.method==='PATCH')writes++;return success();};
    const {editor}=mount();await settle();await editor.open();editor.draft.value.name=name;
    assert.equal(editor.nameLength.value,count);assert.equal(!editor.nameError.value,valid);
    assert.equal(editor.canSubmit.value,valid);if(!valid){await editor.submit();assert.equal(writes,0);}
});
for (const [label, description, valid] of [['Chinese500','中'.repeat(500),true],['emoji500','😀'.repeat(500),true],
    ['emoji501','😀'.repeat(501),false],['newline500','文\n'.repeat(250),true],['combining501','é'.repeat(250)+'x',false]])
 test(`r5 description codepoints ${label}`, async()=>{
    globalThis.fetch=async()=>success();const {editor}=mount();await settle();await editor.open();editor.draft.value.description=description;
    assert.equal(editor.descriptionLength.value,Array.from(description).length);assert.equal(!editor.descriptionError.value,valid);assert.equal(editor.canSubmit.value,valid);
});
for(const field of ['name','description','clear'])test(`r5 historical both long partial ${field}`,async()=>{
    let current=item({name:'😀'.repeat(80),description:'中'.repeat(800)}),body,writes=0;
    globalThis.fetch=async(_u,o)=>{if(o.method==='PATCH'){writes++;body=JSON.parse(o.body);current={...current,...body};return sourced({success:true,data:current});}return response({success:true,data:current});};
    const {editor,hook}=mount();await settle();await editor.open();assert.equal(editor.nameLength.value,80);assert.equal(editor.descriptionLength.value,800);assert.equal(editor.nameError.value,'');assert.equal(editor.descriptionError.value,'');
    if(field==='name')editor.draft.value.name='新名';else editor.draft.value.description=field==='clear'?'':'新描述';
    assert.equal(editor.canSubmit.value,true);await editor.submit();assert.equal(writes,1);assert.deepEqual(Object.keys(body),[field==='name'?'name':'description']);
    assert.equal(hook.detail.value.name,field==='name'?'新名':'😀'.repeat(80));assert.equal(hook.detail.value.description,field==='name'?'中'.repeat(800):field==='clear'?'':'新描述');
});
test('r5 changed overlong rejected then restored baseline omitted',async()=>{
    globalThis.fetch=async()=>success({name:'中'.repeat(80),description:'长'.repeat(800)});const {editor}=mount();await settle();await editor.open();
    editor.draft.value.name='a'.repeat(51);assert.ok(editor.nameError.value);editor.draft.value.name='中'.repeat(80);assert.equal(editor.nameError.value,'');
    editor.draft.value.description='x'.repeat(501);assert.ok(editor.descriptionError.value);editor.draft.value.description='长'.repeat(800);assert.equal(editor.descriptionError.value,'');assert.equal(editor.canSubmit.value,false);
});
test('r5 acknowledgment new baseline revalidates old historical draft intention',async()=>{
    let current=item({name:'中'.repeat(80),description:'old'});globalThis.fetch=async(_u,o)=>o.method==='PATCH'?Promise.reject(TypeError('lost')):response({success:true,data:current});
    const {editor}=mount();await settle();await editor.open();editor.draft.value.description='new';await editor.submit();
    current=item({name:'concurrent',description:'old'});await editor.verify();editor.acknowledgeVerification();
    assert.equal(editor.draft.value.name,'中'.repeat(80));assert.ok(editor.nameError.value);assert.equal(editor.canSubmit.value,false);
});

test('attempt2 cancellation immediately after read before proof publication keeps registry',async()=>{
    let editor,hook,cancelRead=false;globalThis.fetch=async(_url,options)=>options.method==='PATCH'?Promise.reject(TypeError('lost')):success();
    const mounted=mount(ref(A),{retryDetail:async()=>{await hook.retry();if(cancelRead)editor.close();}});editor=mounted.editor;hook=mounted.hook;
    await settle();await editor.open();assert.equal(editor.isOpen.value,true);editor.draft.value.name='new';await editor.submit();cancelRead=true;await editor.verify();editor.acknowledgeVerification();
    assert.equal(editor.isOpen.value,false);assert.equal(registry.getKnowledgeBaseWrite(JSON.stringify([store.epoch,'user-a',1,A])).state,'uncertain');
});
