async page => {
 const root='/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-knowledge-base-basic-edit/04-e2e';
 const owned=page.context().__r5Control,base=owned.frontend;
 const result={passed:[],failed:[],warnings:[],pageerrors:[],network:[]};
 const assert=(value,message)=>{if(!value)throw Error(message);};
 page.on('pageerror',e=>result.pageerrors.push(e.message));page.on('console',m=>{if(m.type()==='warning')result.warnings.push(m.text());});
 page.on('request',r=>{if(r.url().includes('/api/v1/'))result.network.push({method:r.method(),path:new URL(r.url()).pathname});});
 const check=async(name,action)=>{try{await action();result.passed.push(name);}catch(e){result.failed.push({name,error:e.message});await page.screenshot({path:root+'/output/playwright/r5-failure-'+result.failed.length+'.png'});}};
 const dialog=()=>page.getByRole('dialog'),save=()=>dialog().getByRole('button',{name:'保存修改',exact:true});
 const edit=async()=>{await page.getByRole('button',{name:/^知识库操作：/}).first().click();await page.getByRole('menuitem',{name:'编辑名称与描述',exact:true}).click();await dialog().waitFor();};
 const close=async()=>{await dialog().getByRole('button',{name:/^(取消|关闭)$/}).click();await dialog().waitFor({state:'hidden'});};
 const mode=async value=>{await page.request.post(base+'/__test/mode',{headers:{'X-Test-Control':owned.capability},data:{mode:value}});};
 const state=async()=>await(await page.request.get(base+'/__test/state',{headers:{'X-Test-Control':owned.capability}})).json();
 const email=`r5-${Date.now()}@example.com`,password='Isolated-browser-8';
 await page.evaluate(()=>sessionStorage.clear());await page.reload();
 await page.goto(base+'/#/register');await page.reload();await page.getByLabel('用户名',{exact:true}).fill('R5 '+Date.now());await page.getByLabel('邮箱',{exact:true}).fill(email);await page.getByLabel('密码',{exact:true}).fill(password);await page.getByLabel('确认密码',{exact:true}).fill(password);await page.getByRole('button',{name:'创建账户',exact:true}).click();await page.waitForURL('**/#/login');await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForURL('**/#/account');await page.getByRole('link',{name:'进入知识库',exact:true}).click();
 let id;
 await check('create Unicode50/500 and invalid Enter zero POST',async()=>{
  await page.getByRole('button',{name:'创建知识库',exact:true}).click();const name=dialog().getByLabel('名称',{exact:false}),desc=dialog().getByLabel('描述',{exact:true}),create=dialog().getByRole('button',{name:'创建知识库',exact:true});
  const before=result.network.filter(r=>r.method==='POST'&&r.path.endsWith('/create')).length;
  await name.fill('😀'.repeat(51));assert(await create.isDisabled(),'51 enabled');await name.press('Enter');assert(result.network.filter(r=>r.method==='POST'&&r.path.endsWith('/create')).length===before,'invalid Enter POST');
  await name.fill('　'+'😀'.repeat(50)+'　');await desc.fill('文\n'.repeat(250));assert(await create.isEnabled(),'50/500 disabled');assert(await name.getAttribute('maxlength')===null,'UTF16 maxlength');
  await desc.fill('😀'.repeat(501));assert(await create.isDisabled(),'501 enabled');await desc.fill('文\n'.repeat(250));
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith('/create'));await create.click();const dto=(await(await response).json()).data;id=dto.id;assert(Array.from(dto.name).length===50,'name count');await dialog().waitFor({state:'hidden'});
 });
 await page.getByRole('button',{name:/^知识库操作：/}).first().waitFor();
 await check('native card and menu do not navigate, cancel discards, precise focus',async()=>{
  const link=page.locator('.knowledge-page__card-link').first();assert((await link.getAttribute('href')).includes(id),'real href');assert(await link.locator('button,a').count()===0,'nested interaction');
  const before=page.url();await edit();assert(page.url()===before,'menu navigated');assert(await dialog().locator('details').count()===0,'normal comparison exists');await dialog().getByLabel('名称',{exact:false}).fill('cancelled');await close();
  assert(await page.getByRole('button',{name:/^知识库操作：/}).first().evaluate(el=>document.activeElement===el),'wrong return focus');await edit();assert(await dialog().getByLabel('名称',{exact:false}).inputValue()!=='cancelled','cancel leaked');await close();
 });
 await check('save single PATCH, independent readback and reload, detail read-only',async()=>{
  await edit();await dialog().getByLabel('名称',{exact:false}).fill('已保存知识库');const before=(await state()).patches.length;await save().focus();await page.keyboard.press('Enter');await dialog().waitFor({state:'hidden'});assert((await state()).patches.length===before+1,'duplicate PATCH');await page.reload();await page.getByRole('link',{name:/已保存知识库/}).waitFor();await page.getByRole('link',{name:/已保存知识库/}).click();await page.getByRole('heading',{name:'已保存知识库',exact:true}).waitFor();assert(await page.getByRole('button',{name:'编辑名称与描述',exact:true}).count()===0,'detail editor');await page.goto(base+'/#/knowledge-bases');await page.getByRole('button',{name:/^知识库操作：/}).first().waitFor();
 });
 await check('card hover focus active no underline and text selection no navigation',async()=>{
  const link=page.locator('.knowledge-page__card-link').first();await link.hover();assert(await link.evaluate(el=>getComputedStyle(el).textDecorationLine)==='none','hover underline');await link.focus();assert(await link.evaluate(el=>getComputedStyle(el).textDecorationLine)==='none','focus underline');
  await link.evaluate(el=>{const node=el.querySelector('h2')||el;const range=document.createRange();range.selectNodeContents(node);const selection=getSelection();selection.removeAllRanges();selection.addRange(range);});const before=page.url();await link.dispatchEvent('click',{button:0,detail:1});assert(page.url()===before,'selection navigated');await page.evaluate(()=>getSelection().removeAllRanges());
 });
 await check('unknown real committed303, disclosure side-effect free and verify progress, acknowledgment',async()=>{
  await mode('cross-success');await edit();await dialog().getByLabel('名称',{exact:false}).fill('未知结果已提交');const before=(await state()).patches.length;await save().click();await dialog().getByText('结果未确认，请先读取核对，勿重复保存。',{exact:true}).waitFor();const disclosure=dialog().locator('details');assert(await disclosure.getAttribute('open')===null,'not collapsed');assert(await save().isDisabled(),'unknown enabled');const reads=result.network.length;await disclosure.locator('summary').click();await disclosure.locator('summary').click();assert(result.network.length===reads,'toggle network');assert(await save().isDisabled(),'toggle unlocked');assert((await state()).patches.length===before+1,'auto PATCH');assert((await state()).targets.length===0,'redirect followed');await mode('normal');
  await dialog().getByRole('button',{name:'读取当前值核对',exact:true}).click();await dialog().getByRole('button',{name:'核对并继续编辑',exact:true}).waitFor();assert(await save().isDisabled(),'GET unlocked');await disclosure.locator('summary').click();await dialog().getByRole('definition').filter({hasText:'未知结果已提交'}).waitFor();await dialog().getByRole('button',{name:'核对并继续编辑',exact:true}).click();await dialog().getByLabel('描述',{exact:true}).fill('核对后新意图');await save().click();await dialog().waitFor({state:'hidden'});assert((await state()).patches.length===before+2,'new intent wrong');
 });
 await check('mobile keyboard editable and no overflow',async()=>{
  await page.setViewportSize({width:375,height:812});await edit();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow');await dialog().getByLabel('名称',{exact:false}).fill('手机验证');await save().scrollIntoViewIfNeeded();await save().focus();await page.keyboard.press('Enter');await dialog().waitFor({state:'hidden'});await page.screenshot({path:root+'/output/playwright/r5-mobile-list.png'});await page.setViewportSize({width:1440,height:900});
 });
 await mode('normal');result.id=id;result.counters=await state();await page.screenshot({path:root+'/output/playwright/r5-final-list.png'});return result;
}
