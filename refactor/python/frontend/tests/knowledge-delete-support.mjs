// Native node:test support: compile real TS modules, mount real Vue/Pinia/VueQuery.
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';
import { createRenderer, computed, nextTick, ref } from 'vue';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';

const directory = await mkdtemp(join(tmpdir(), 'weknora-delete-unit-'));
const names = ['types/knowledge-bases','api/client','api/auth','api/model-write-state','api/knowledge-base-write-state',
    'api/knowledge-bases','stores/session','hooks/useSession','hooks/useKnowledgeBaseDetail',
    'hooks/useKnowledgeBaseEdit','hooks/useKnowledgeBases','hooks/useKnowledgeBaseDelete',
    'api/models','hooks/useKnowledgeBaseModelOptions','types/knowledge','api/knowledge','hooks/useKnowledgeDocuments'];
for (const name of names) {
    const source = await readFile(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
    let output = ts.transpileModule(source, { compilerOptions: {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
    } }).outputText;
    output = output.replace(/from ['"]([^'"]+)['"]/g, (_all, specifier) => {
        const local = names.find(candidate => specifier === `../${candidate}` || specifier === `./${candidate.split('/').at(-1)}`);
        return `from '${local ? pathToFileURL(join(directory,local.replaceAll('/','-')+'.mjs')).href : import.meta.resolve(specifier)}'`;
    });
    await writeFile(join(directory,name.replaceAll('/','-')+'.mjs'),output);
}
const load = name => import(pathToFileURL(join(directory,name.replaceAll('/','-')+'.mjs')));
export const client = await load('api/client'), api = await load('api/knowledge-bases');
export const registry = await load('api/knowledge-base-write-state');
export const documentsApi = await load('api/knowledge');
export const {useKnowledgeDocuments} = await load('hooks/useKnowledgeDocuments');
const {useSessionStore} = await load('stores/session');
const session = await load('hooks/useSession');
export const {useKnowledgeBaseDetail} = await load('hooks/useKnowledgeBaseDetail');
const {useKnowledgeBases} = await load('hooks/useKnowledgeBases');
const {useKnowledgeBaseEdit} = await load('hooks/useKnowledgeBaseEdit');
const {useKnowledgeBaseDelete} = await load('hooks/useKnowledgeBaseDelete');
export const {useKnowledgeBaseModelOptions} = await load('hooks/useKnowledgeBaseModelOptions');
export const modelRegistry = await load('api/model-write-state');
export const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222';
export const path=`/api/v1/knowledge-bases/${A}`;
export const success={success:true,message:'Knowledge base deleted successfully'};
export const refusal=(message='Knowledge base is not empty or has unsupported associations',code=1005)=>({success:false,error:{code,message,details:null}});
export const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
export const sourced=(body=success,status=200,props={},media='application/json')=>{
    const result=new Response(typeof body==='string'?body:JSON.stringify(body),{status,headers:{'Content-Type':media}});
    for(const [key,value] of Object.entries({url:location.origin+path,type:'basic',redirected:false,...props}))Object.defineProperty(result,key,{value});
    return result;
};
export const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
export const settle=async()=>{for(let i=0;i<5;i++){await nextTick();await new Promise(resolve=>setTimeout(resolve,0));}};
export const account=(user='user-a',tenant=1,role='owner')=>({
    user:{id:user,username:'Synthetic',email:'synthetic@example.com',avatar:null,created_at:null,updated_at:null,
        tenant_id:tenant,is_active:true,can_access_all_tenants:false,is_system_admin:false,preferences:{}},
    tenant:{id:tenant,name:'Synthetic',status:'active',business:'',description:null,created_at:null,updated_at:null,
        deleted_at:null,retriever_engines:[],storage_quota:1000,storage_used:0},
    memberships:[{tenant_id:tenant,tenant_name:'Synthetic',role}],
});
export const item=(overrides={})=>({id:A,name:'合成空库',description:'',type:'document',tenant_id:1,creator_id:'user-a',
    is_temporary:false,deleted_at:null,created_at:'2026-12-05T00:00:00Z',updated_at:'2026-12-05T00:00:00Z',
    embedding_model_id:'',summary_model_id:'',
    model_bindings: { embedding: { configured: false, status: 'unconfigured', model: null }, summary: { configured: false, status: 'unconfigured', model: null } },chunking_config:{chunk_size:0,chunk_overlap:0,separators:null},
    image_processing_config:{model_id:''},vlm_config:{enabled:false,model_id:'',model_name:'',base_url:'',api_key:'',interface_type:''},
    asr_config:{enabled:false,model_id:'',language:''},storage_provider_config:{provider:'local'},
    storage_config:{secret_id:'',secret_key:'',region:'',bucket_name:'',app_id:'',path_prefix:'',provider:''},
    indexing_strategy:{vector_enabled:true,keyword_enabled:true,wiki_enabled:false,graph_enabled:false},
    capabilities:{vector:true,keyword:true,wiki:false,graph:false,faq:false},extract_config:null,faq_config:null,
    question_generation_config:null,auto_tag_config:null,wiki_config:null,profile_config:null,
    knowledge_count:0,chunk_count:0,processing_count:0,share_count:0,is_processing:false,is_pinned:false,pinned_at:null,
    vector_store_source:'unavailable',vector_store_status:'unavailable',...overrides});
const renderer=createRenderer({createElement:()=>({}),createText:()=>({}),createComment:()=>({}),insert(){},remove(){},
    setText(){},setElementText(){},parentNode:()=>null,nextSibling:()=>null,patchProp(){}});

/** 装载真实运行时；每个用例独立缓存、会话、应用并显式清理。 */
export function fixture(){
    const pinia=createPinia();setActivePinia(pinia);const storage=new Map(),apps=[];
    globalThis.sessionStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)};
    globalThis.location={origin:'http://isolated.example'};
    const queryClient=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}}),store=useSessionStore();
    session.configureSessionRuntime({queryClient,router:{replace:async()=>{}}});
    registry.clearKnowledgeBaseWriteState();
    store.installTokens({accessToken:'synthetic-access',refreshToken:'synthetic-refresh'},store.epoch);
    queryClient.setQueryData(['auth','me',store.epoch],account());
    const key=JSON.stringify([store.epoch,'user-a',1,A]);
    globalThis.fetch=async url=>response({success:true,data:String(url).includes('?')?[item()]:item()});
    function mount(setup){let result;const warnings=[];const app=renderer.createApp({setup(){result=setup();return ()=>null;}});
        app.config.warnHandler=message=>warnings.push(message);app.use(pinia);app.use(VueQueryPlugin,{queryClient});app.mount({});apps.push(app);
        return {result,warnings,unmount(){if(app._instance)app.unmount();}};}
    function deletion(overrides={}){
        const selection={epoch:store.epoch,userID:'user-a',tenantID:1,resourceID:A,creator:'all',token:Symbol('selection'),action:'delete',generation:0};
        const current=ref(true),value=ref(account()),releases=[];
        const mounted=mount(()=>{
            const detail=useKnowledgeBaseDetail({resourceID:computed(()=>current.value?A:'')});
            const deletion=useKnowledgeBaseDelete({selection,isSelectionCurrent:()=>current.value,account:value,
                accountQuery:{isSuccess:ref(true),isFetching:ref(false),refetch:async()=>{}},detail:detail.detail,
                detailStatus:detail.status,retryDetail:detail.retry,refreshList:async()=>false,
                release:(...args)=>releases.push(args),...overrides});
            return {deletion,detail};
        });return {...mounted,...mounted.result,selection,current,value,releases};
    }
    return {store,queryClient,key,mount,deletion,
        mountEdit(){return mount(()=>{const detail=useKnowledgeBaseDetail({resourceID:ref(A)});
            return useKnowledgeBaseEdit({resourceID:ref(A),account:detail.account,accountQuery:detail.accountQuery,
                detail:detail.detail,detailStatus:detail.status,isDetailRetrying:detail.isRetrying,retryDetail:detail.retry});});},
        mountReads(resource=ref(A)){return mount(()=>({list:useKnowledgeBases(),detail:useKnowledgeBaseDetail({resourceID:resource})}));},
        close(){for(const app of apps)if(app._instance)app.unmount();queryClient.clear();},
    };
}
export async function cleanup(){await rm(directory,{recursive:true,force:true});}
