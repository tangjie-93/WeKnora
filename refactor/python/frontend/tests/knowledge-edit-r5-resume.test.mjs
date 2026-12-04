// Execute the complete production page setup with native VueQuery observers.
// Only router/session/list I/O boundaries are controlled; no copied selection/proof logic.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { computed, createRenderer, markRaw, nextTick, onBeforeUnmount, onMounted, onUnmounted, reactive, ref, shallowRef, toRaw, useId, watch } from 'vue';
import { QueryClient, useQuery, VueQueryPlugin } from '@tanstack/vue-query';
import { parse } from 'vue/compiler-sfc';

const source = await readFile(new URL('../src/views/knowledge/index.vue', import.meta.url), 'utf8');
const body = parse(source).descriptor.scriptSetup.content.replace(/^import .*;\s*$/gm, '');
const compiled = ts.transpileModule(body, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
} }).outputText.replace(/^export \{\};?$/m, '');
const names = ['computed','nextTick','onBeforeUnmount','ref','shallowRef','toRaw','watch','useQueryClient',
    'useSessionStore','useRoute','useRouter','ElMessage','useKnowledgeBases','useSession','document'];
const evaluate = new Function(...names, compiled + ';return {selectedResource,contextGeneration,selectionSequence,' +
    'selectResource,isSelectionCurrent,refreshSelectedList,releaseSelection,settledList,registerTrigger,creator};');
const renderer = createRenderer({createElement:()=>({}),createText:()=>({}),createComment:()=>({}),
    insert(){},remove(){},setText(){},setElementText(){},parentNode:()=>null,nextSibling:()=>null,patchProp(){}});
const deferred = () => { let resolve; const promise = new Promise(yes=>{resolve=yes;}); return {promise,resolve}; };
const settle = async()=>{ for(let i=0;i<5;i++){await nextTick();await new Promise(resolve=>setTimeout(resolve,0));} };
const account = (user='a',tenant=1)=>({user:{id:user,is_active:true},tenant:{id:tenant,status:'active',deleted_at:null},
    memberships:[{tenant_id:tenant,role:'owner'}]});
async function fixture() {
    const client = new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
    const store=reactive({epoch:1,accessToken:'synthetic',pendingLogout:false});
    const route=reactive({name:'knowledge-bases',query:{creator:'all'}});
    client.setQueryData(['auth','me',1],account());
    let page,list,auth,read=async()=>[{id:'A',tenant_id:1,creator_id:'a'},{id:'B',tenant_id:1,creator_id:'a'}];
    const document={addEventListener(){},removeEventListener(){},activeElement:null};
    const app=renderer.createApp({setup(){
        auth=useQuery({queryKey:computed(()=>['auth','me',store.epoch]),queryFn:async()=>account(),staleTime:Infinity});
        const current=computed(()=>auth.data.value),creator=ref('all');
        list=useQuery({queryKey:computed(()=>['knowledge-bases',store.epoch,current.value?.user.id||'',current.value?.tenant.id||0,creator.value]),
            queryFn:()=>read(),staleTime:0});
        page=evaluate(computed,nextTick,onBeforeUnmount,ref,shallowRef,toRaw,watch,()=>client,()=>store,()=>route,
            ()=>({replace:async value=>{route.query=value.query;}}),{error(){}},
            ()=>({account:current,accountQuery:auth,listQuery:list,items:computed(()=>list.data.value||[]),creator,
                canCreate:ref(true),isSubmitting:ref(false),submitError:ref(''),submit(){},clearDraftState(){},
                retryList:async()=>{await list.refetch();}}),()=>({signOut(){},isLoggingOut:ref(false)}),document);
        return ()=>null;
    }});
    app.use(VueQueryPlugin,{queryClient:client});app.mount({});await settle();
    const triggers=Object.fromEntries(['A','B'].map(id=>[id,{isConnected:true,disabled:false,focus(){}}]));
    for(const [id,trigger] of Object.entries(triggers))page.registerTrigger(id,trigger);
    return {client,store,route,page,list,auth,triggers,setRead(value){read=value;},
        select(id='A'){page.selectResource(id,triggers[id]);assert.equal(page.selectedResource.value?.resourceID,id);return page.selectedResource.value;},
        document, close(){app.unmount();client.clear();}};
}

for(const change of ['user','tenant','epoch','creator','temporary-me']) test(`resume real page ${change} ABA rejects old refresh and release`,async()=>{
    const f=await fixture();
    try {
        const selection=f.select(),generation=f.page.contextGeneration.value;
        const old=deferred();f.setRead(()=>old.promise);
        const pending=f.page.refreshSelectedList(selection);await settle();
        const listeners=f.client.getQueryCache().listeners.size;
        if(change==='creator'){f.route.query.creator='mine';f.route.query.creator='all';}
        if(change==='user'||change==='tenant'){
            f.client.setQueryData(['auth','me',1],account(change==='user'?'b':'a',change==='tenant'?2:1));
            await nextTick();f.client.setQueryData(['auth','me',1],account());
        }
        if(change==='epoch'){f.store.epoch=2;f.store.epoch=1;}
        if(change==='temporary-me'){
            f.client.setQueryDefaults(['auth','me',1],{queryFn:()=>old.promise});
            const flight=f.auth.refetch();await settle();
            await f.client.cancelQueries({queryKey:['auth','me',1],exact:true});await flight;
        }
        await nextTick();
        assert.ok(f.page.contextGeneration.value>generation,'actual synchronous context watcher must advance');
        assert.equal(f.page.selectedResource.value,undefined,'ABA must discard old selection');
        f.page.releaseSelection(selection.token,'OLD feedback');
        assert.equal(f.page.selectedResource.value,undefined);
        old.resolve([{id:'A',tenant_id:1,creator_id:'a'},{id:'B',tenant_id:1,creator_id:'a'}]);
        assert.equal(await pending,false,'real late query success is not current proof');await settle();
        assert.equal(f.client.getQueryCache().listeners.size,listeners-1,'old proof listener released');
        assert.equal(f.page.isSelectionCurrent(selection),false);
        f.setRead(async()=>[{id:'A',tenant_id:1,creator_id:'a'},{id:'B',tenant_id:1,creator_id:'a'}]);
        await f.list.refetch();await settle();const current=f.select('B');
        f.page.releaseSelection(selection.token,'OLD feedback');
        assert.equal(f.page.selectedResource.value.token,current.token,'old release must not close new card');
        assert.equal(await f.page.refreshSelectedList(current),true,'fresh observer/cache proof still works');
    } finally {f.close();}
});

test('resume old release cannot clear new selection refresh lock; real observer settles same-reference data',async()=>{
    const f=await fixture();
    try {
        const a=f.select();f.page.releaseSelection(a.token,'closed');await settle();
        const b=f.select('B'),fresh=deferred();f.setRead(()=>fresh.promise);
        const before=f.page.settledList();
        const pendingB=f.page.refreshSelectedList(b);await settle();
        f.page.releaseSelection(a.token,'OLD release');
        assert.equal(f.page.selectedResource.value.token,b.token);
        assert.equal(await f.page.refreshSelectedList(b),false,'new lock survives old release');
        fresh.resolve([{id:'A',tenant_id:1,creator_id:'a'},{id:'B',tenant_id:1,creator_id:'a'}]);
        assert.equal(await pendingB,true);assert.equal(f.page.selectedResource.value.token,b.token);
        assert.equal(f.page.settledList(),before,'native observer retains shared reference');
        assert.equal(f.page.settledList(),f.client.getQueryData(['knowledge-bases',1,'a',1,'all']));
    } finally {f.close();}
});

// Exercise the actual menu setup; only the DOM and dropdown boundary are substituted.
const menuSource = await readFile(new URL('../src/views/knowledge/components/KnowledgeBaseActionsMenu.vue', import.meta.url), 'utf8');
const menuBody = parse(menuSource).descriptor.scriptSetup.content.replace(/^import .*;\s*$/gm, '');
const menuCompiled = ts.transpileModule(menuBody, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
} }).outputText.replace(/^export \{\};?$/m, '');
const evaluateMenu = new Function('defineProps','defineEmits','nextTick','onBeforeUnmount','onMounted',
    'onUnmounted','ref','useId','watch','document','HTMLElement',menuCompiled +
    ';return {dropdown,triggerButton,menuHost,isExpanded,handleVisibility,handleEdit,handleFocusRelease};');
function menuFixture() {
    const props=reactive({resourceID:'A',name:'A',canEdit:true,active:false}),events=[],listeners=new Map();
    let closes=0,focuses=0,menu;
    class Element { contains(value){return value===this;} }
    const panel=new Element(),target=new Element();target.contains=value=>value===panel;
    const document={body:new Element(),activeElement:null,getElementById:()=>panel,
        addEventListener:(name,callback)=>listeners.set(name,callback),removeEventListener:name=>listeners.delete(name)};
    // Real DOM nodes are not Vue-proxied; preserve that identity in the plain-node substitute.
    const trigger=markRaw({isConnected:true,disabled:false,focus(){focuses++;document.activeElement=trigger;}});
    const app=renderer.createApp({setup(){
        menu=evaluateMenu(()=>props,()=>((...args)=>events.push(args)),nextTick,onBeforeUnmount,onMounted,
            onUnmounted,ref,useId,watch,document,Element);
        menu.dropdown.value={handleClose(){closes++;menu.handleVisibility(false);}};
        menu.triggerButton.value=trigger;menu.menuHost.value=new Element();return ()=>null;
    }});app.mount({});document.activeElement=panel;
    return {props,events,listeners,menu,trigger,document,panel,target,
        get closes(){return closes;},get focuses(){return focuses;},
        release(){return menu.handleFocusRelease({target,preventDefault(){}});},close(){app.unmount();}};
}

test('menu reverse availability closes immediately, rejects commands, then permits a fresh intent',async()=>{
    const f=menuFixture();try {
        f.menu.handleVisibility(true);assert.equal(f.menu.isExpanded.value,true);
        const closes=f.closes;f.props.canEdit=false;f.trigger.disabled=true;
        assert.equal(f.closes,closes+1);assert.equal(f.menu.isExpanded.value,false);
        f.menu.handleEdit('edit');await f.release();
        assert.equal(f.events.filter(([name])=>name==='edit').length,0);assert.equal(f.focuses,0);
        f.props.canEdit=true;f.trigger.disabled=false;f.menu.handleVisibility(true);f.menu.handleEdit('edit');
        const edits=f.events.filter(([name])=>name==='edit');assert.equal(edits.length,1);
        assert.equal(edits[0][1],'A');assert.equal(edits[0][2],f.trigger);
    } finally {f.close();assert.equal(f.listeners.size,0);}
});

test('menu pending release cannot steal focus after disable, active handoff, or outside focus',async()=>{
    const f=menuFixture();try {
        f.menu.handleVisibility(true);let pending=f.release();f.props.canEdit=false;await pending;
        assert.equal(f.focuses,0);
        f.props.canEdit=true;f.menu.handleVisibility(true);pending=f.release();f.props.active=true;await pending;
        assert.equal(f.focuses,0);
        f.props.active=false;f.menu.handleVisibility(true);pending=f.release();
        const outside={};f.document.activeElement=outside;await pending;
        assert.equal(f.document.activeElement,outside);assert.equal(f.focuses,0);
        f.document.activeElement=f.panel;await f.release();assert.equal(f.focuses,1,'current safe release remains functional');
    } finally {f.close();}
});

for(const change of ['identity','creator']) test(`page ${change} invalidation closes selection and defeats pending old focus receipt`,async()=>{
    const f=await fixture();try {
        let focuses=0;f.triggers.A.focus=()=>{focuses++;};
        const first=f.select();
        if(change==='identity')f.store.epoch=2;else f.route.query.creator='mine';
        assert.equal(f.page.selectedResource.value,undefined,'actual sync watcher closes the editor host');
        f.page.releaseSelection(first.token,'late close');await settle();assert.equal(focuses,0);
        if(change==='identity')f.store.epoch=1;else f.route.query.creator='all';
        await settle();await f.list.refetch();await settle();
        const second=f.select();f.page.releaseSelection(second.token,'cancel');
        if(change==='identity')f.store.epoch=2;else f.route.query.creator='mine';
        await settle();assert.equal(focuses,0,'queued old focus must not survive context change');
    } finally {f.close();}
});
