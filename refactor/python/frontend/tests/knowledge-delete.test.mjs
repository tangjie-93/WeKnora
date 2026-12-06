import assert from 'node:assert/strict';
import test,{beforeEach,afterEach,after} from 'node:test';
import {ref} from 'vue';
import {client,api,registry,A,B,path,success,refusal,response,sourced,deferred,settle,account,item,fixture,cleanup} from './knowledge-delete-support.mjs';
let f;const originalFetch=globalThis.fetch;
beforeEach(()=>{f=fixture();});
afterEach(()=>{f.close();globalThis.fetch=originalFetch;});
after(async()=>{delete globalThis.sessionStorage;delete globalThis.location;await cleanup();});
const call=(token=Symbol(),id=A,onDispatch=()=>true)=>api.deleteKnowledgeBase(id,new AbortController().signal,token,onDispatch);
const capture=async action=>{try{await action();}catch(error){return error;}assert.fail('expected rejection');};

for(const [status,code,messages] of [
    [400,1000,['Invalid knowledge base ID','Unsupported knowledge base query parameters']],
    [400,1010,['Authentication token is too long','X-Tenant-ID must be a positive integer']],
    [401,1001,['Invalid or expired authentication token']],
    [403,1002,['Current workspace or membership is unavailable','Current workspace does not match authentication','Knowledge base deletion is not permitted']],
    [404,1003,['knowledge base not found']],
    [409,1005,['Knowledge base is not empty or has unsupported associations']],
])for(const message of messages)test(`fixed DELETE refusal ${status}/${message} private method/path/attempt binding`,async()=>{
    let calls=0;const token=Symbol();globalThis.fetch=async(_url,options)=>{calls++;assert.equal(options.method,'DELETE');
        assert.equal(options.body,undefined);assert.equal(options.redirect,'error');return sourced(refusal(message,code),status);};
    const error=await capture(()=>call(token));assert.equal(calls,1);
    const evidence=api.knowledgeBaseDeleteFailureEvidence(error,A,token);assert.equal(evidence.phase,'response');assert.ok(Object.isFrozen(evidence));
    assert.equal(client.getKnowledgeBasePatchFailureEvidence(error,token,path),undefined,'DELETE cannot authorize PATCH');
    assert.equal(api.knowledgeBaseDeleteFailureEvidence(error,B,token),undefined);
    assert.equal(api.knowledgeBaseDeleteFailureEvidence(error,A,Symbol()),undefined);
    assert.equal(api.knowledgeBaseDeleteFailureEvidence({...error},A,token),undefined);
    assert.equal(api.knowledgeBaseDeleteFailureEvidence(new client.ApiError(error.message,error.status,error.code,error.kind),A,token),undefined);
    error.message='tampered';assert.equal(api.knowledgeBaseDeleteFailureEvidence(error,A,token),undefined);
});
for(const [label,body,status,props,media] of [
    ['PATCH-only refusal',refusal('Invalid knowledge base request',1000),400],
    ['extra outer',{...refusal(),data:{}},409],['extra inner',{success:false,error:{...refusal().error,x:1}},409],
    ['missing details',{success:false,error:{code:1005,message:refusal().error.message}},409],
    ['wrong code',refusal(undefined,1002),409],['wrong status',refusal(),403],['wrong message',refusal('private-sentinel'),409],
    ['bad json','{',409],['opaque',refusal(),409,{type:'opaque'}],['default',refusal(),409,{type:'default',url:''}],
    ['redirected',refusal(),409,{redirected:true}],['wrong target',refusal(),409,{url:'http://isolated.example/api/v1/knowledge-bases/'+B}],
    ['query',refusal(),409,{url:'http://isolated.example'+path+'?x=1'}],
    ['foreign',refusal(),409,{url:'http://other.example'+path}],['media',refusal(),409,{},'text/plain'],
    ...[500,502,503,504,599].map(status=>[String(status),refusal(),status]),
    ['201',success,201],['missing message',{success:true},200],['extra success',{...success,data:{}},200],
    ['wrong message success',{success:true,message:'Deleted'},200],['nonboolean',{success:1,message:success.message},200],
])test(`unknown ${label}: no refusal or redispatch`,async()=>{
    let calls=0;const token=Symbol();globalThis.fetch=async()=>{calls++;return sourced(body,status,props,media);};
    const error=await capture(()=>call(token));assert.equal(api.knowledgeBaseDeleteFailureEvidence(error,A,token),undefined);
    assert.equal(calls,1);assert.doesNotMatch(error.message,/private-sentinel/);
});
for(const reason of ['false','throw','origin','session','both-policies','body','method','path'])test(`preflight ${reason} zero fetch`,async()=>{
    const events=[],token=Symbol(),policy={requestToken:token,onDispatch:()=>{events.push('dispatch');if(reason==='throw')throw Error('synthetic');return reason!=='false';}};
    globalThis.fetch=async()=>{events.push('fetch');return sourced();};
    if(reason==='origin')delete globalThis.location;
    if(reason==='session')f.store.invalidateSession();
    const options={method:reason==='method'?'PATCH':'DELETE',authenticated:true,knowledgeBaseDelete:policy};
    if(reason==='body')options.body={};if(reason==='both-policies')options.knowledgeBasePatch=policy;
    await capture(()=>client.requestJson(reason==='path'?path+'?x=1':path,options,200));
    assert.ok(!events.includes('fetch'));
});
test('synchronous dispatch immediately precedes sole fetch; synchronous throw is unknown',async()=>{
    const events=[],token=Symbol();globalThis.fetch=()=>{events.push('fetch');throw Error('private');};
    const error=await capture(()=>call(token,A,()=>{events.push('dispatch');return true;}));
    assert.deepEqual(events,['dispatch','fetch']);assert.equal(api.knowledgeBaseDeleteFailureEvidence(error,A,token),undefined);
});
for(const state of ['pending','uncertain','committed-unread','deleted'])test(`shared ${state} cannot be cleared by real editor verify/ack`,async()=>{
    const token=Symbol();assert.ok(registry.beginKnowledgeBaseWrite(f.key,token,'delete'));
    if(state!=='pending')registry.markKnowledgeBaseWrite(f.key,token,state);
    const editor=f.mountEdit();await settle();await editor.result.open();await editor.result.verify();editor.result.acknowledgeVerification();
    assert.equal(registry.getKnowledgeBaseWrite(f.key).state,state);assert.equal(editor.result.canSubmit.value,false);
    assert.equal(registry.clearKnowledgeBaseWrite(f.key,token),false);assert.equal(registry.beginKnowledgeBaseWrite(f.key,Symbol()),false);
    assert.deepEqual(editor.warnings,[]);
});
for(const outcome of ['success','read-failure','target-remains','unknown200','unknown404','refused'])test(`real deletion hook ${outcome} single intent and read-only recovery`,async()=>{
    let writes=0,reads=0,failRead=outcome==='read-failure',remains=outcome==='target-remains';
    globalThis.fetch=async(_url,options)=>{if(options.method==='DELETE'){writes++;
        if(outcome.startsWith('unknown'))throw TypeError('lost');
        return outcome==='refused'?sourced(refusal(),409):sourced();}
        reads++;return outcome==='unknown404'&&writes?response(refusal('knowledge base not found',1003),404):response({success:true,data:item()});};
    const refreshList=async()=>{if(failRead)return false;
        f.queryClient.setQueryData(['knowledge-bases',f.store.epoch,'user-a',1,'all'],remains?[item()]:[]);return true;};
    let d=f.deletion({refreshList});await settle();assert.ok(d.deletion.canSubmit.value);
    await Promise.all([d.deletion.submit(),d.deletion.submit()]);await settle();assert.equal(writes,1);
    if(outcome==='success'){assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'deleted');assert.equal(d.releases.length,1);}
    if(['read-failure','target-remains'].includes(outcome)){
        assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'committed-unread');assert.match(d.deletion.message.value,/已删除，列表尚未核对/);
        assert.equal(d.releases.length,0);failRead=false;remains=false;await d.deletion.read();
        assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'deleted');assert.equal(d.releases.length,1);
    }
    if(outcome.startsWith('unknown')){
        assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'uncertain');await d.deletion.read();
        assert.equal(d.detail.status.value,outcome==='unknown404'?'not-found':'success');
        assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'uncertain');
        d.deletion.close();d.unmount();d=f.deletion({refreshList});await settle();await d.deletion.read();await d.deletion.submit();
        assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'uncertain');assert.equal(d.deletion.canSubmit.value,false);
        assert.ok(reads>=2);
    }
    if(outcome==='refused'){assert.equal(registry.getKnowledgeBaseWrite(f.key),undefined);assert.match(d.deletion.message.value,/未删除/);}
    assert.equal(writes,1);assert.deepEqual(d.warnings,[]);
});
for(const role of ['viewer','contributor'])test(`real ${role} hook cannot send DELETE`,async()=>{
    let writes=0;globalThis.fetch=async(_url,o)=>{if(o.method==='DELETE')writes++;return response({success:true,data:item()});};
    const d=f.deletion({account:ref(account('user-a',1,role))});await settle();await d.deletion.submit();assert.equal(writes,0);
});
for(const change of ['selectionABA','identityABA','unmount'])test(`ignored abort late success after ${change} cannot clear new lock`,async()=>{
    const late=deferred(),newRead=deferred();let writes=0;
    globalThis.fetch=async(_url,o)=>o.method==='DELETE'?(writes++,late.promise):response({success:true,data:item()});
    const old=f.deletion();await settle();const pending=old.deletion.submit();await settle();assert.equal(writes,1);
    if(change==='selectionABA'){old.current.value=false;old.current.value=true;}
    if(change==='identityABA'){old.value.value=account('user-b');old.value.value=account();}
    if(change==='unmount')old.unmount();
    assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'uncertain');
    const fresh=f.deletion({retryDetail:()=>newRead.promise});await settle();const reading=fresh.deletion.read();
    assert.equal(fresh.deletion.isBusy.value,true);late.resolve(sourced());await pending;await settle();
    assert.equal(fresh.deletion.isBusy.value,true);assert.equal(registry.getKnowledgeBaseWrite(f.key).state,'uncertain');
    assert.equal(old.releases.length,0);newRead.resolve();await reading;assert.equal(writes,1);
});
for(const state of ['uncertain','committed-unread','deleted'])test(`real list/detail ${state} visibility fence and actual GET404`,async()=>{
    const mounted=f.mountReads();await settle();const {list,detail}=mounted.result;
    assert.equal(list.items.value.length,1);assert.equal(detail.status.value,'success');
    const lateList=deferred(),lateDetail=deferred();globalThis.fetch=async url=>String(url).includes('?')?lateList.promise:lateDetail.promise;
    const lp=list.listQuery.refetch(),dp=detail.retry();await settle();
    const token=Symbol();registry.beginKnowledgeBaseWrite(f.key,token,'delete');registry.markKnowledgeBaseWrite(f.key,token,state);
    lateList.resolve(response({success:true,data:[item()]}));lateDetail.resolve(response({success:true,data:item()}));
    await Promise.all([lp,dp]);await settle();
    assert.equal(list.items.value.length,state==='uncertain'?1:0);assert.equal(detail.detail.value?.id,state==='uncertain'?A:undefined);
    let actualReads=0;globalThis.fetch=async()=>{actualReads++;return response(refusal('knowledge base not found',1003),404);};
    await detail.retry();await settle();assert.equal(actualReads,1);assert.equal(detail.status.value,'not-found');
    assert.equal(registry.getKnowledgeBaseWrite(f.key).state,state);assert.deepEqual(mounted.warnings,[]);
});
test('invalidation touches exactly same identity three lists and one target detail',async()=>{
    const epoch=f.store.epoch;
    f.queryClient.setDefaultOptions({queries:{retry:false,gcTime:Infinity}});
    const keys=[...['all','mine','others'].map(c=>['knowledge-bases',epoch,'user-a',1,c]),
        ['knowledge-bases','detail',epoch,'user-a',1,A],['knowledge-bases','detail',epoch,'user-a',1,B],
        ['knowledge-bases',epoch,'user-b',1,'all'],['knowledge-bases',epoch,'user-a',2,'all'],['models',epoch]];
    for(const key of keys)f.queryClient.setQueryData(key,[]);
    const old=deferred();globalThis.fetch=async(_url,o)=>o.method==='DELETE'?old.promise:response({success:true,data:item()});
    const d=f.deletion();await settle();const pending=d.deletion.submit();await settle();
    for(let i=0;i<keys.length;i++)assert.equal(f.queryClient.getQueryState(keys[i]).isInvalidated,i<4,JSON.stringify(keys[i]));
    old.reject(Error('lost'));await pending;
});
