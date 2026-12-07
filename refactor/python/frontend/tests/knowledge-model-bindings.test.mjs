// Real adapters/composables; only network and browser storage are controlled.
import assert from 'node:assert/strict';
import test, { after, afterEach } from 'node:test';
import { computed, ref } from 'vue';
import { A, api, client, item, response, sourced, refusal, fixture, cleanup, settle, account,
    deferred, registry, modelRegistry, useKnowledgeBaseModelOptions } from './knowledge-delete-support.mjs';
const originalFetch=globalThis.fetch;
let active;
afterEach(()=>{active?.close();active=undefined;globalThis.fetch=originalFetch;});
after(cleanup);
const setup=()=>active=fixture();
const binding=(id,type)=>({configured:true,status:'configured_unchecked',model:{id,name:'safe-model',display_name:'安全名称',type,status:'active'}});
const bound=(overrides={})=>item({embedding_model_id:'embed',summary_model_id:'qa',model_bindings:{embedding:binding('embed','Embedding'),summary:binding('qa','KnowledgeQA')},...overrides});
const dto=(id,type,tenant_id=1)=>({id,tenant_id,name:'safe-model',display_name:'安全名称',type,source:'remote',description:'',
    is_default:false,is_builtin:false,status:'active',created_at:'2026-12-06T00:00:00Z',updated_at:'2026-12-06T00:00:00Z',
    credentials:{api_key:{configured:false},app_secret:{configured:false}},parameters:{base_url:'https://synthetic.example/v1',provider:'generic',interface_type:'',parameter_size:'',supports_vision:false,
        embedding_parameters:{dimension:0,truncate_prompt_tokens:0,supports_dimension_override:false}}});

test('strict DTO accepts dual binding and unavailable; rejects extra secrets, address, wrong purpose and crossed IDs',async()=>{
    setup();for(const data of [bound(),bound({model_bindings:{embedding:{configured:true,status:'unavailable',model:null},summary:binding('qa','KnowledgeQA')}})]){
        globalThis.fetch=async()=>response({success:true,data});assert.equal((await api.fetchKnowledgeBaseDetail(A)).embedding_model_id,'embed');
    }
    const mutations=[v=>delete v.model_bindings,v=>v.model_bindings.embedding.model.api_key='synthetic-secret',
        v=>v.model_bindings.embedding.model.base_url='https://synthetic.example',v=>v.model_bindings.embedding.model.id='other',
        v=>v.model_bindings.embedding.model.type='KnowledgeQA',v=>v.model_bindings.summary.model.type='Rerank',
        v=>v.model_bindings.embedding.status='connected',v=>v.model_bindings.embedding.configured=false,
        v=>v.embedding_model_id='',v=>v.model_bindings.summary.extra=true];
    for(const mutate of mutations){const data=bound();mutate(data);globalThis.fetch=async()=>response({success:true,data});
        await assert.rejects(api.fetchKnowledgeBaseDetail(A),e=>e.kind==='contract'&&!e.message.includes('synthetic-secret'));}
});

for(const [message,status,code,modelSelection] of [
    ['Knowledge base model not found',404,1003,true],['knowledge base not found',404,1003,false],
    ['Invalid knowledge base model ID',400,1000,true],['Knowledge base model type does not match purpose',400,1000,true],
    ['Knowledge base model configuration is outside supported scope',503,1008,false]])
 test(`private model selection evidence ${status} ${message}`,async()=>{
    setup();const token=Symbol();globalThis.fetch=async()=>sourced(refusal(message,code),status);
    let error;try{await api.patchKnowledgeBase(A,{embedding_model_id:'embed'},undefined,token,()=>true);}catch(e){error=e;}
    assert.equal(api.isKnowledgeBaseModelSelectionRejection(error,token),modelSelection);
    assert.equal(api.isKnowledgeBaseModelSelectionRejection(error,Symbol()),false);
    assert.equal(api.isKnowledgeBaseModelSelectionRejection({...error},token),false);
    assert.equal(api.isKnowledgeBaseModelSelectionRejection(new client.ApiError(error.message,error.status,error.code,error.kind),token),false);
    assert.equal(api.isKnowledgeBasePatchRejection(error,token),status<500);
});

for(const outcome of ['model404','subject404','503','unknown','success','mismatched-read']) test(`four-field edit ${outcome}`,async()=>{
    const f=setup();let current=bound(),writes=0,body;
    globalThis.fetch=async(_url,options)=>{
        if(options.method==='PATCH'){writes++;body=JSON.parse(options.body);
            if(outcome==='model404')return sourced(refusal('Knowledge base model not found',1003),404);
            if(outcome==='subject404')return sourced(refusal('knowledge base not found',1003),404);
            if(outcome==='503')return sourced(refusal('Knowledge base model configuration is outside supported scope',1008),503);
            if(outcome==='unknown')throw TypeError('lost');
            current=bound({embedding_model_id:'next',summary_model_id:'',model_bindings:{embedding:binding('next','Embedding'),summary:{configured:false,status:'unconfigured',model:null}}});
            return sourced({success:true,data:current});
        }
        return response({success:true,data:outcome==='mismatched-read'&&writes?bound():current});
    };
    const mounted=f.mountEdit(),editor=mounted.result;await settle();await editor.open();
    assert.equal(editor.baseline.value.embedding_model_id,'embed');assert.equal(editor.draft.value.summary_model_id,'qa');
    editor.draft.value.embedding_model_id='next';editor.draft.value.summary_model_id='';
    await Promise.all([editor.submit(),editor.submit()]);await settle();assert.equal(writes,1);
    assert.deepEqual(body,{embedding_model_id:'next',summary_model_id:''});
    if(outcome==='success'){assert.equal(editor.phase.value,'verified');assert.equal(editor.isOpen.value,false);}
    else if(outcome==='mismatched-read'){assert.equal(editor.phase.value,'verified');assert.equal(editor.isOpen.value,false);assert.match(editor.message.value,/当前值已被修改/);}
    else {assert.equal(editor.draft.value.embedding_model_id,'next');assert.equal(editor.draft.value.summary_model_id,'');
        assert.equal(editor.canSubmit.value,outcome==='model404');
        if(['503','unknown'].includes(outcome)){
            assert.equal(registry.getKnowledgeBaseWrite(f.key)?.state,'uncertain');
            await editor.verify();assert.equal(editor.canSubmit.value,false);assert.equal(editor.baseline.value.summary_model_id,'qa');
            editor.acknowledgeVerification();assert.equal(editor.baseline.value.summary_model_id,'qa');assert.equal(editor.draft.value.summary_model_id,'');assert.equal(writes,1);
        }
    }
    assert.deepEqual(mounted.warnings,[]);
});

test('purpose options only cache id/label and retries never unlock either unknown write registry',async()=>{
    const f=setup(),enabled=ref(true),scope=ref('form-1');let calls=0;
    modelRegistry.markModelWriteUncertain('owned-model');
    const token=Symbol();registry.beginKnowledgeBaseWrite(f.key,token);registry.markKnowledgeBaseWrite(f.key,token,'uncertain');
    globalThis.fetch=async()=>{calls++;return response({success:true,data:[dto('embed','Embedding'),dto('qa','KnowledgeQA'),dto('rerank','Rerank')]});};
    const mounted=f.mount(()=>useKnowledgeBaseModelOptions({enabled:computed(()=>enabled.value),scope:computed(()=>scope.value)})),hook=mounted.result;
    await settle();assert.equal(hook.status.value,'success');assert.deepEqual(hook.embeddingOptions.value,[{id:'embed',label:'安全名称'}]);assert.deepEqual(hook.summaryOptions.value,[{id:'qa',label:'安全名称'}]);
    const cache=f.queryClient.getQueriesData({queryKey:['models','knowledge-base-options']});
    assert.equal(cache.length,1);assert.deepEqual(cache[0][1],{embedding:[{id:'embed',label:'安全名称'}],summary:[{id:'qa',label:'安全名称'}]});
    await hook.retry();assert.equal(calls,2);assert.equal(modelRegistry.hasModelWriteUncertainty('owned-model'),true);assert.equal(registry.getKnowledgeBaseWrite(f.key)?.state,'uncertain');assert.deepEqual(mounted.warnings,[]);
});

for(const scenario of ['empty','network','foreign','inactive']) test(`options ${scenario} distinct from successful empty`,async()=>{
    const f=setup();globalThis.fetch=async()=>{if(scenario==='network')throw TypeError('private');return response({success:true,data:scenario==='empty'?[]:[{...dto('embed','Embedding',scenario==='foreign'?2:1),...(scenario==='inactive'?{status:'inactive'}:{})}]});};
    const {result:hook}=f.mount(()=>useKnowledgeBaseModelOptions({enabled:ref(true),scope:ref('form')}));await settle();
    assert.equal(hook.status.value,scenario==='empty'?'empty':'error');assert.deepEqual(hook.embeddingOptions.value,[]);
    if(scenario!=='empty')assert.match(hook.message.value,/失败/);
});

for(const change of ['scope','close-reopen','epoch','user','tenant','role','unmount']) for(const outcome of ['success','failure']) test(`options late ${outcome} after ${change}`,async()=>{
    const f=setup(),enabled=ref(true),scope=ref('filter-all'),gate=deferred();let calls=0;
    globalThis.fetch=async()=>++calls===1?gate.promise:response({success:true,data:[]});
    const mounted=f.mount(()=>useKnowledgeBaseModelOptions({enabled:computed(()=>enabled.value),scope:computed(()=>scope.value)})),hook=mounted.result;
    await settle();assert.equal(hook.status.value,'loading');
    if(change==='scope')scope.value='filter-mine';
    if(change==='close-reopen'){enabled.value=false;await settle();enabled.value=true;}
    if(change==='epoch')f.store.invalidateSession();
    if(['user','tenant','role'].includes(change)){const value=account(change==='user'?'new-user':'user-a',change==='tenant'?2:1,change==='role'?'viewer':'owner');f.queryClient.setQueryData(['auth','me',f.store.epoch],value);}
    if(change==='unmount')mounted.unmount();
    await settle();if(outcome==='success')gate.resolve(response({success:true,data:[dto('old','Embedding')]}));else gate.reject(TypeError('late-private'));
    await settle();assert.deepEqual(hook.embeddingOptions.value,[]);assert.notEqual(hook.status.value,'success');assert.deepEqual(mounted.warnings,[]);
});

test('confirmed create detail read fails: one POST, explicit saved-unread, no automatic resend',async()=>{
    const f=setup();let posts=0,details=0;
    globalThis.fetch=async(url,o)=>{if(o.method==='POST'){posts++;return response({success:true,data:bound()},201);}
        if(String(url).includes(A)){details++;throw TypeError('read failed');}return response({success:true,data:[]});};
    const mounted=f.mountReads();await settle();assert.equal(await mounted.result.list.submit({name:'new',embedding_model_id:'embed',summary_model_id:'qa'}),true);
    await settle();assert.equal(posts,1);assert.ok(details>=1);assert.match(mounted.result.list.submitError.value,/已创建.*读取未完成/);assert.deepEqual(mounted.warnings,[]);
});
