// Execute the actual page proof function with native QueryClient events; no copied proof implementation.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { ref, nextTick } from 'vue';
import { QueryClient } from '@tanstack/vue-query';
const source = await readFile(new URL('../src/views/knowledge/index.vue', import.meta.url), 'utf8');
const start = source.indexOf('async function refreshSelectedList(');
const end = source.indexOf('/** 接纳唯一当前 release', start);
const code = ts.transpileModule(source.slice(start, end), { compilerOptions: { target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.ES2022 } }).outputText;
for (const kind of ['same-reference','empty','same-millisecond','no-fetch','manual','error','removed','ABA','cancelled'])
 test(`r5 actual list proof ${kind}`, async()=>{
    const client = new QueryClient({defaultOptions:{queries:{retry:false}}});
    const key=['knowledge-bases',1,'owned',1,'all'], initial=kind==='empty'?[]:[{id:'owned'}];
    client.setQueryData(key,initial);const before=client.getQueryData(key),query=client.getQueryCache().find({queryKey:key,exact:true});
    const listenersBefore=client.getQueryCache().listeners.size;
    let current=true;
    const retry=async()=>{
      if(kind==='no-fetch')return;
      if(kind==='manual'){client.setQueryData(key,[{id:'manual'}]);return;}
      if(kind==='removed'){client.removeQueries({queryKey:key,exact:true});return;}
      if(kind==='ABA'){current=false;return;}
      if(kind==='cancelled'){
       const pending=client.fetchQuery({queryKey:key,queryFn:({signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))}).catch(()=>{});
       await client.cancelQueries({queryKey:key,exact:true});await pending;return;
      }
      await client.fetchQuery({queryKey:key,staleTime:0,queryFn:async()=>{if(kind==='error')throw Error('controlled');return structuredClone(initial);}});
    };
    const factory=new Function('queryClient','nextTick','isSubmitting','contextGeneration','currentListKey','isSelectionCurrent','retryList','settledList',
      'let refreshingToken; let listRefreshGeneration=0;'+code+'; return refreshSelectedList;');
    const proof=factory(client,nextTick,ref(false),ref(1),()=>key,()=>current,retry,()=>client.getQueryState(key)?.fetchStatus==='idle'?client.getQueryData(key):undefined);
    const oldNow=Date.now;if(kind==='same-millisecond')Date.now=()=>query.state.dataUpdatedAt;
    let result;try{result=await proof({token:Symbol()});}finally{Date.now=oldNow;}
    assert.equal(result,['same-reference','empty','same-millisecond'].includes(kind));
    if(result)assert.equal(client.getQueryData(key),before,'structural sharing remains enabled');
    assert.equal(client.getQueryCache().listeners.size,listenersBefore,'proof listener leaked');
    if(kind==='error')assert.equal(query.state.status,'error');client.clear();
 });
