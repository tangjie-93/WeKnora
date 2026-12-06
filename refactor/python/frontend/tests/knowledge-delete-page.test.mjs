// Execute the real page setup against native VueQuery; boundary I/O is controlled.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import {computed,createRenderer,nextTick,onBeforeUnmount,reactive,ref,shallowRef,toRaw,watch} from 'vue';
import {QueryClient,useQuery,VueQueryPlugin} from '@tanstack/vue-query';
import {parse} from 'vue/compiler-sfc';
const source=await readFile(new URL('../src/views/knowledge/index.vue',import.meta.url),'utf8');
const body=parse(source).descriptor.scriptSetup.content.replace(/^import .*;\s*$/gm,'');
const compiled=ts.transpileModule(body,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText.replace(/^export \{\};?$/m,'');
const evaluate=new Function('computed','nextTick','onBeforeUnmount','ref','shallowRef','toRaw','watch','useQueryClient',
    'useSessionStore','useRoute','useRouter','ElMessage','useKnowledgeBases','useSession','document','isKnowledgeBaseDeleted',
    compiled+';return {selectedResource,selectResource,selectDeleteResource,isSelectionCurrent,refreshSelectedList,releaseSelection,'+
    'registerTrigger,canDeleteItem,canEditItem,canCreate,canCreateKnowledgeBase,openCreateDialog,isDialogOpen,editFeedback};');
const renderer=createRenderer({createElement:()=>({}),createText:()=>({}),createComment:()=>({}),insert(){},remove(){},
    setText(){},setElementText(){},parentNode:()=>null,nextSibling:()=>null,patchProp(){}});
const settle=async()=>{for(let i=0;i<5;i++){await nextTick();await new Promise(resolve=>setTimeout(resolve,0));}};
const deferred=()=>{let resolve;const promise=new Promise(yes=>{resolve=yes;});return {promise,resolve};};
const account=(role='owner',user='a',tenant=1)=>({user:{id:user,is_active:true,is_system_admin:true},
    tenant:{id:tenant,status:'active',deleted_at:null},memberships:[{tenant_id:999,role:'owner'},{tenant_id:tenant,role}]});
async function fixture(role='owner'){
    const client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:Infinity}}});
    const store=reactive({epoch:1,accessToken:'synthetic',pendingLogout:false}),route=reactive({name:'knowledge-bases',query:{creator:'all'}});
    client.setQueryData(['auth','me',1],account(role));
    let page,list,auth,read=async()=>[{id:'A',tenant_id:1,creator_id:'a'},{id:'B',tenant_id:1,creator_id:'b'}];
    const document={addEventListener(){},removeEventListener(){},activeElement:null};
    const warnings=[],app=renderer.createApp({setup(){
        auth=useQuery({queryKey:['auth','me',1],queryFn:async()=>account(role),staleTime:Infinity});
        const current=computed(()=>auth.data.value),creator=ref('all');
        list=useQuery({queryKey:computed(()=>['knowledge-bases',store.epoch,current.value.user.id,current.value.tenant.id,creator.value]),queryFn:()=>read()});
        page=evaluate(computed,nextTick,onBeforeUnmount,ref,shallowRef,toRaw,watch,()=>client,()=>store,()=>route,
            ()=>({replace:async value=>{route.query=value.query;}}),{error(){}},
            ()=>({account:current,accountQuery:auth,listQuery:list,items:computed(()=>list.data.value||[]),creator,
                canCreate:computed(()=>role!=='viewer'),isSubmitting:ref(false),submitError:ref(''),submit(){},clearDraftState(){},retryList:async()=>{await list.refetch();}}),
            ()=>({signOut(){},isLoggingOut:ref(false)}),document,()=>false);
        return ()=>null;
    }});
    app.config.warnHandler=message=>warnings.push(message);app.use(VueQueryPlugin,{queryClient:client});app.mount({});await settle();
    const triggers=Object.fromEntries(['A','B'].map(id=>[id,{isConnected:true,disabled:false,focus(){}}]));
    for(const [id,trigger] of Object.entries(triggers))page.registerTrigger(id,trigger);
    return {client,store,route,page,list,triggers,warnings,setRead(value){read=value;},
        select(){page.selectDeleteResource('A',triggers.A);return page.selectedResource.value;},close(){app.unmount();client.clear();assert.deepEqual(warnings,[]);}};
}
for(const role of ['owner','admin','contributor','viewer'])test(`page ${role} trusted member permission independent of system-admin/first membership`,async()=>{
    const f=await fixture(role);try{
        assert.equal(f.page.canDeleteItem({tenant_id:1,creator_id:'a'}),['owner','admin'].includes(role));
        f.select();assert.equal(!!f.page.selectedResource.value,['owner','admin'].includes(role));
    }finally{f.close();}
});
test('delete selection owns unique slot, blocks edit/create without falsely reporting lost create permission',async()=>{
    const f=await fixture();try{
        const selection=f.select();assert.equal(selection.action,'delete');
        assert.equal(f.page.canCreate.value,false);assert.equal(f.page.canCreateKnowledgeBase.value,true);
        f.page.openCreateDialog();assert.equal(f.page.isDialogOpen.value,false);
        f.page.selectResource('B',f.triggers.B);assert.equal(f.page.selectedResource.value.token,selection.token);
        f.page.releaseSelection(selection.token,'cancel');await settle();
        assert.equal(f.page.canCreate.value,true);
    }finally{f.close();}
});
test('target disappearance does not unmount deletion or swallow committed-unread feedback',async()=>{
    const f=await fixture();try{
        const selection=f.select();f.setRead(async()=>[]);
        assert.equal(await f.page.refreshSelectedList(selection),true);await settle();
        assert.equal(f.page.selectedResource.value.token,selection.token,'real empty read must not release delete host');
        assert.equal(f.page.isSelectionCurrent(selection),true);
        f.page.releaseSelection(selection.token,'已删除，列表尚未核对');await settle();
        assert.equal(f.page.editFeedback.value,'已删除，列表尚未核对');
    }finally{f.close();}
});
for(const change of ['creator','identity','route'])test(`delete actual page ${change} ABA rejects stale proof and release`,async()=>{
    const f=await fixture();try{
        const selection=f.select(),late=deferred();f.setRead(()=>late.promise);
        const pending=f.page.refreshSelectedList(selection);await settle();
        if(change==='creator'){f.route.query.creator='mine';f.route.query.creator='all';}
        if(change==='identity'){f.client.setQueryData(['auth','me',1],account('owner','b'));await nextTick();f.client.setQueryData(['auth','me',1],account());}
        if(change==='route'){f.route.name='elsewhere';f.route.name='knowledge-bases';}
        assert.equal(f.page.selectedResource.value,undefined);late.resolve([]);assert.equal(await pending,false);
        f.page.releaseSelection(selection.token,'OLD feedback');assert.notEqual(f.page.editFeedback.value,'OLD feedback');
    }finally{f.close();}
});
