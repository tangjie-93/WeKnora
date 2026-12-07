async page => {
 const root='/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-knowledge-base-model-association/04-e2e';
 const base=new URL(page.url()).origin; // Navigate to the owned service origin before invoking this reusable runner.
 const result={passed:[],failed:[],consoleErrors:[],warnings:[],pageerrors:[],network:[],externalRequests:[],mocked:[]};
 const assert=(value,message)=>{if(!value)throw Error(message);};
 page.on('pageerror',e=>result.pageerrors.push(e.message));
 page.on('console',m=>{if(m.type()==='warning')result.warnings.push(m.text());if(m.type()==='error')result.consoleErrors.push(m.text());});
 page.on('request',r=>{const url=new URL(r.url());if(url.protocol.startsWith('http')&&url.origin!==base)result.externalRequests.push(url.origin);if(r.url().includes('/api/v1/'))result.network.push({method:r.method(),path:url.pathname});});
 const check=async(name,action,mock=false)=>{try{await action();(mock?result.mocked:result.passed).push(name);}catch(e){result.failed.push({name,error:e.message});await page.screenshot({path:root+'/output/playwright/recheck-bindings-failure-'+result.failed.length+'.png'});}};
 const dialog=()=>page.getByRole('dialog');
 const edit=async()=>{await page.getByRole('button',{name:/^知识库操作：/}).first().click();await page.getByRole('menuitem',{name:'编辑名称与描述',exact:true}).click();await dialog().waitFor();};
 const close=async()=>{await dialog().getByRole('button',{name:/^(取消|关闭)$/}).click();await dialog().waitFor({state:'hidden'});};
 const save=()=>dialog().getByRole('button',{name:'保存修改',exact:true});
 const embed=()=>dialog().getByLabel('文本嵌入模型（Embedding）',{exact:true});
 const qa=()=>dialog().getByLabel('摘要／知识问答模型（KnowledgeQA）',{exact:true});
 const unique=Date.now(),title='双绑定浏览器库 '+unique;
 const email=`bindings-${unique}@example.com`,password=await page.evaluate(()=>crypto.randomUUID().replaceAll('-','').slice(0,20)+'aA8');
 await page.evaluate(()=>sessionStorage.clear());
 await page.goto(base+'/#/register');await page.reload();
 await page.getByLabel('用户名',{exact:true}).fill('Bindings '+Date.now());await page.getByLabel('邮箱',{exact:true}).fill(email);
 await page.getByLabel('密码',{exact:true}).fill(password);await page.getByLabel('确认密码',{exact:true}).fill(password);
 await page.getByRole('button',{name:'创建账户',exact:true}).click();await page.waitForURL('**/#/login');
 await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForURL('**/#/account');
 // Use the real authenticated model save API for test setup. No model execution endpoints.
 const ids=await page.evaluate(async()=>{const tokens=JSON.parse(sessionStorage.getItem('weknora.auth.v1'));const ids={};
   for(const [key,type] of [['e1','Embedding'],['e2','Embedding'],['q1','KnowledgeQA'],['q2','KnowledgeQA'],['r','Rerank']]){
    const response=await fetch('/api/v1/models/save',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${tokens.accessToken}`},body:JSON.stringify({name:'synthetic-'+key,type,source:'remote',parameters:{provider:'generic',base_url:'https://synthetic.example/v1'}})});
    if(response.status!==201)throw Error('test model setup failed '+response.status);ids[key]=(await response.json()).data.id;
   }return ids;});
 await page.getByRole('link',{name:'进入知识库',exact:true}).click();
 let id;
 await check('real create dual purpose, Enter one POST and refreshed persistence',async()=>{
  await page.getByRole('button',{name:'创建知识库',exact:true}).click();await dialog().getByLabel('名称',{exact:false}).fill(title);
  await embed().locator(`option[value="${ids.e1}"]`).waitFor({state:'attached'});assert(await embed().locator(`option[value="${ids.r}"]`).count()===0,'Rerank option');
  assert(await embed().locator(`option[value="${ids.q1}"]`).count()===0,'wrong purpose option');await embed().selectOption(ids.e1);await qa().selectOption(ids.q1);
  const before=result.network.filter(r=>r.method==='POST'&&r.path.endsWith('/create')).length;
  const pending=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/create'));
  await dialog().getByRole('button',{name:'创建知识库',exact:true}).focus();await page.keyboard.press('Enter');const response=await pending;assert(response.status()===201,'create HTTP');id=(await response.json()).data.id;
  await dialog().waitFor({state:'hidden'});assert(result.network.filter(r=>r.method==='POST'&&r.path.endsWith('/create')).length===before+1,'duplicate create');
  await page.reload();await page.getByRole('link',{name:new RegExp(title)}).waitFor();await edit();assert(await embed().inputValue()===ids.e1,'embedding persistence');assert(await qa().inputValue()===ids.q1,'summary persistence');await close();
 });
 await check('real cancel discards replacement and returns keyboard focus',async()=>{
  const before=result.network.filter(r=>r.method==='PATCH').length;await edit();await embed().selectOption(ids.e2);await close();assert(result.network.filter(r=>r.method==='PATCH').length===before,'cancel wrote');
  assert(await page.getByRole('button',{name:/^知识库操作：/}).first().evaluate(el=>document.activeElement===el),'return focus');await edit();assert(await embed().inputValue()===ids.e1,'cancel draft leaked');await close();
 });
 await check('real replace dual associations one PATCH, reload and detail labels',async()=>{
  await edit();await embed().locator(`option[value="${ids.e2}"]`).waitFor({state:'attached'});await embed().selectOption(ids.e2);await qa().selectOption(ids.q2);
  const before=result.network.filter(r=>r.method==='PATCH').length;const pending=page.waitForResponse(r=>r.request().method()==='PATCH');await save().focus();await page.keyboard.press('Enter');assert((await pending).status()===200,'patch HTTP');await dialog().waitFor({state:'hidden'});
  assert(result.network.filter(r=>r.method==='PATCH').length===before+1,'duplicate patch');await page.reload();await edit();assert(await embed().inputValue()===ids.e2,'replacement persistence');assert(await qa().inputValue()===ids.q2,'qa replacement persistence');await close();
  await page.getByRole('link',{name:new RegExp(title)}).click();await page.getByRole('heading',{name:title,exact:true}).waitFor();assert((await page.locator('body').innerText()).includes('已配置但未检测'),'unsafe state text');await page.goto(base+'/#/knowledge-bases');
 });
 await check('controlled model404 refusal preserves draft, no automatic retry',async()=>{
  await edit();await embed().selectOption(ids.e1);const before=result.network.filter(r=>r.method==='PATCH').length;
  await page.route('**/api/v1/knowledge-bases/'+id,async route=>{if(route.request().method()==='PATCH')await route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({success:false,error:{code:1003,message:'Knowledge base model not found',details:null}})});else await route.continue();});
  await save().click();await dialog().getByText(/未保存/).waitFor();assert(await embed().inputValue()===ids.e1,'refusal lost selection');assert(await save().isEnabled(),'model404 blocks reselection');assert(result.network.filter(r=>r.method==='PATCH').length===before+1,'refusal resent');
  await page.unroute('**/api/v1/knowledge-bases/'+id);await close();
 },true);
 await check('real mobile clear remains operable, keyboard single save and reload',async()=>{
  await page.setViewportSize({width:375,height:812});await edit();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'page horizontal overflow');
  await embed().selectOption('');await qa().selectOption('');await save().scrollIntoViewIfNeeded();const rect=await save().boundingBox();assert(rect&&rect.x>=0&&rect.x+rect.width<=375,'save clipped');
  await save().focus();await page.keyboard.press('Enter');await dialog().waitFor({state:'hidden'});await page.reload();await edit();assert(await embed().inputValue()===''&&await qa().inputValue()==='','clear not persistent');
  await page.screenshot({path:root+'/output/playwright/recheck-bindings-mobile.png'});await close();await page.setViewportSize({width:1440,height:900});
 });
 const forbidden=result.network.filter(r=>!/^(?:\/api\/v1\/auth\/(?:register|login|me)|\/api\/v1\/models(?:\/save)?|\/api\/v1\/knowledge-bases(?:\/(?:create|[0-9a-f-]{36}))?)$/.test(r.path));
 assert(forbidden.length===0,'unexpected model invocation/network');assert(result.externalRequests.length===0,'external network request');
 result.id=id;await page.screenshot({path:root+'/output/playwright/recheck-bindings-final.png'});return result;
}
