// Existing playwright-cli run-code convention; control belongs to delete_browser_services.py.
async page => {
 const owned=page.context().__deleteControl,base=owned.frontend;
 const result={passed:[],failed:[],warnings:[],pageerrors:[],network:[]};
 page.setDefaultTimeout(12000);
 const assert=(v,m)=>{if(!v)throw Error(m);};
 page.on('pageerror',e=>result.pageerrors.push(e.message));
 page.on('console',m=>{if(m.type()==='warning')result.warnings.push(m.text());});
 page.on('request',r=>{if(r.url().includes('/api/v1/'))result.network.push({method:r.method(),path:new URL(r.url()).pathname});});
 const control=async(path,data={})=>{const r=await page.request.post(base+'/__test/'+path,{headers:{'X-Test-Control':owned.capability},data});assert(r.ok(),'control failed');};
 const check=async(name,action)=>{try{await action();result.passed.push(name);}catch(e){result.failed.push({name,error:e.message});await page.screenshot({path:owned.evidence+'/output/playwright/failure-'+result.failed.length+'.png'});throw e;}};
 const dialog=()=>page.getByRole('dialog'),trigger=name=>page.getByRole('button',{name:'知识库操作：'+name,exact:true});
 const deleting=name=>dialog().getByRole('button',{name:name||'确认删除',exact:true});
 const deletes=()=>result.network.filter(r=>r.method==='DELETE').length;
 const focused=async locator=>locator.evaluate(el=>document.activeElement===el);
 const waitFocus=async locator=>{await locator.waitFor();await page.waitForFunction(el=>document.activeElement===el,await locator.elementHandle());};
 const create=async name=>{
  await page.getByRole('button',{name:'创建知识库',exact:true}).click();await dialog().getByLabel('名称',{exact:false}).fill(name);
  const pending=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/create'));
  await dialog().getByRole('button',{name:'创建知识库',exact:true}).click();const r=await pending;assert(r.status()===201,'create not real201');
  const id=(await r.json()).data.id;await dialog().waitFor({state:'hidden'});await trigger(name).waitFor();return id;
 };
 const open=async name=>{await trigger(name).click();await page.getByRole('menuitem',{name:'删除知识库',exact:true}).click();await dialog().waitFor();};
 const cancel=async()=>{await dialog().getByRole('button',{name:'取消',exact:true}).click();await dialog().waitFor({state:'hidden'});};
 const register=async(email)=>{
  await page.goto(base+'/#/register');await page.getByLabel('用户名',{exact:true}).fill('删除测试'+Date.now());
  await page.getByLabel('邮箱',{exact:true}).fill(email);await page.getByLabel('密码',{exact:true}).fill('Isolated-delete-8');
  await page.getByLabel('确认密码',{exact:true}).fill('Isolated-delete-8');await page.getByRole('button',{name:'创建账户',exact:true}).click();
  await page.waitForURL('**/#/login');await page.getByLabel('邮箱',{exact:true}).fill(email);await page.getByLabel('密码',{exact:true}).fill('Isolated-delete-8');
  await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForURL('**/#/account');
  await page.getByRole('link',{name:'进入知识库',exact:true}).click();await page.getByRole('heading',{name:'知识库',exact:true}).waitFor();
 };
 try {
  await page.goto(base+'/#/register');
  await register('delete-'+Date.now()+'@example.com');
  let first;
  await check('real create then no-refresh two-item keyboard menu, default cancel, Tab/Escape exact return',async()=>{
   first=await create('空库生命周期');const before=deletes();
   await trigger('空库生命周期').focus();await page.keyboard.press('Enter');
   const edit=page.getByRole('menuitem',{name:'编辑名称与描述',exact:true}),remove=page.getByRole('menuitem',{name:'删除知识库',exact:true});
   await edit.waitFor();await page.waitForFunction(()=>document.activeElement.matches('[role=menuitem]')&&!document.querySelector('.el-zoom-in-top-enter-active,.el-zoom-in-top-leave-active'));
   await waitFocus(edit);await page.keyboard.press('ArrowDown');await waitFocus(remove);await page.keyboard.press('Enter');
   await dialog().waitFor();await waitFocus(dialog().getByRole('button',{name:'取消',exact:true}));
   await page.keyboard.press('Shift+Tab');assert(await dialog().evaluate(el=>el.contains(document.activeElement)),'tab escaped');
   await page.keyboard.press('Tab');assert(await dialog().evaluate(el=>el.contains(document.activeElement)),'tab escaped');
   await page.keyboard.press('Escape');await dialog().waitFor({state:'hidden'});await waitFocus(trigger('空库生命周期'));
   assert(deletes()===before,'cancel/Escape wrote');
  });
  await check('real association409 preserves card and cancel returns exact trigger',async()=>{
   await control('pin',{id:first,pinned:true});await open('空库生命周期');await deleting().waitFor({state:'visible'});
   await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(e=>e.textContent==='确认删除'&&!e.disabled));
   const r=page.waitForResponse(r=>r.request().method()==='DELETE');await deleting().click();assert((await r).status()===409,'not real409');
   await dialog().getByText('未删除：知识库非空或存在不支持的关联。',{exact:true}).waitFor();
   await cancel();await waitFocus(trigger('空库生命周期'));await control('pin',{id:first,pinned:false});
  });
  await check('real success200 once, title focus, reload and owned backend restart persist404',async()=>{
   await open('空库生命周期');const r=page.waitForResponse(r=>r.request().method()==='DELETE'),before=deletes();
   await deleting().click();const response=await r;assert(response.status()===200,'not real200');assert((await response.json()).message==='Knowledge base deleted successfully','wrong dto');
   await dialog().waitFor({state:'hidden'});await waitFocus(page.getByRole('heading',{name:'当前空间知识库',exact:true}));assert(deletes()===before+1,'duplicate delete');
   await page.reload();await page.getByRole('heading',{name:'知识库',exact:true}).waitFor();assert(await trigger('空库生命周期').count()===0,'reload resurrected');
   await control('restart');await page.reload();await page.getByRole('heading',{name:'知识库',exact:true}).waitFor();assert(await trigger('空库生命周期').count()===0,'restart resurrected');
   const status=await page.evaluate(async id=>{const store=await import('/src/stores/session.ts');const s=store.useSessionStore();const r=await fetch('/api/v1/knowledge-bases/'+id,{headers:{Authorization:'Bearer '+s.accessToken}});return r.status;},first);
   assert(status===404,'restart detail not404');
  });
  await check('committed-unread retains dialog after failed list, only GET recovery and narrow screen',async()=>{
   await create('已提交待读');await control('mode',{mode:'unread'});await open('已提交待读');const before=deletes();await deleting().click();
   await dialog().getByText('已删除，列表尚未核对；只能重试读取，不要再次删除。',{exact:true}).waitFor();
   assert(await deleting().count()===0,'write still offered');assert(deletes()===before+1,'duplicate');
   await page.setViewportSize({width:375,height:812});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow');
   await page.screenshot({path:owned.evidence+'/output/playwright/committed-unread-mobile.png'});
   await control('mode',{mode:'normal'});await deleting('仅重试读取').click();await dialog().waitFor({state:'hidden'});assert(deletes()===before+1,'read rewrote');
   await page.setViewportSize({width:1440,height:900});
  });
  await check('unknown committed response fault: actual GET404 close-reopen retains lock despite stale list',async()=>{
   await create('未知只读锁');await control('mode',{mode:'unknown404'});await open('未知只读锁');const before=deletes();await deleting().click();
   const unknown='删除结果未确认；仅可读取核对，当前会话不能再次删除。读取成功或不存在都不证明迟到写入已经结束。';
   await dialog().getByText(unknown,{exact:true}).waitFor();assert(await trigger('未知只读锁').count()===1,'unknown optimistically hidden');
   const read=page.waitForResponse(r=>r.request().method()==='GET'&&/knowledge-bases\/[0-9a-f-]{36}$/.test(r.url()));
   await deleting('仅重试读取').click();assert((await read).status()===404,'must observe real detail404');
   await dialog().getByText(unknown,{exact:true}).waitFor();await cancel();await open('未知只读锁');
   await dialog().getByText(unknown,{exact:true}).waitFor();assert(await deleting().count()===0,'reopen unlocked');
   await deleting('仅重试读取').click();assert(deletes()===before+1,'unknown read/reopen replayed');await cancel();await control('mode',{mode:'normal'});
  });
  await check('active outside focus is not stolen by delayed cancel return',async()=>{
   await create('焦点保留');await open('焦点保留');
   await dialog().getByRole('button',{name:'取消',exact:true}).evaluate(el=>{el.click();document.querySelector('#knowledge-base-creator').focus();});
   await dialog().waitFor({state:'hidden'});assert(await focused(page.locator('#knowledge-base-creator')),'stole active focus');
  });
  await check('new synthetic account has empty list and cannot GET/DELETE foreign resource',async()=>{
   const foreign=await create('跨空间保护');
   await page.evaluate(async()=>{const {useSessionStore}=await import('/src/stores/session.ts');useSessionStore().invalidateSession();sessionStorage.clear();});
   await register('delete-other-'+Date.now()+'@example.com');
   assert(await trigger('跨空间保护').count()===0,'cross-account list leak');
   const statuses=await page.evaluate(async id=>{const {useSessionStore}=await import('/src/stores/session.ts');const store=useSessionStore();
    const headers={Authorization:'Bearer '+store.accessToken};return Promise.all(['GET','DELETE'].map(async method=>(await fetch('/api/v1/knowledge-bases/'+id,{method,headers})).status));},foreign);
   assert(statuses.every(s=>s===404),'foreign access not404');
  });
 } catch(e) {result.error=e.message;}
 await control('mode',{mode:'normal'});await page.screenshot({path:owned.evidence+'/output/playwright/final.png'});
 await control('result',result);return result;
}
