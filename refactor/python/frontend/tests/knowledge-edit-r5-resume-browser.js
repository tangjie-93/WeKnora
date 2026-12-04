async page => {
 const root='/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-knowledge-base-basic-edit/04-e2e';
 const owned=page.context().__r5Control,base=owned.frontend;
 const result={passed:[],failed:[],warnings:[],pageerrors:[],consoleErrors:[],network:[],styles:[]};
 const assert=(value,message)=>{if(!value)throw Error(message);};
 page.on('pageerror',e=>result.pageerrors.push(e.message));
 page.on('console',m=>{if(m.type()==='warning')result.warnings.push(m.text());if(m.type()==='error')result.consoleErrors.push(m.text());});
 page.on('request',r=>{if(r.url().includes('/api/v1/'))result.network.push({method:r.method(),path:new URL(r.url()).pathname});});
 const check=async(name,action)=>{try{await action();result.passed.push(name);}catch(e){result.failed.push({name,error:e.message});await page.screenshot({path:root+'/output/playwright/r5-resume-failure-'+result.failed.length+'.png'});}};
 const control=async(path,data)=>{const response=await page.request.post(base+'/__test/'+path,{headers:{'X-Test-Control':owned.capability},data});assert(response.ok(),'control '+path);};
 const state=async()=>await(await page.request.get(base+'/__test/state',{headers:{'X-Test-Control':owned.capability}})).json();
 const dialog=()=>page.getByRole('dialog'),save=()=>dialog().getByRole('button',{name:'保存修改',exact:true});
 const trigger=()=>page.getByRole('button',{name:/^知识库操作：/}).first();
 const edit=async()=>{await trigger().click();await page.getByRole('menuitem',{name:'编辑名称与描述',exact:true}).click();await dialog().waitFor();};
 const close=async()=>{await dialog().getByRole('button',{name:/^(取消|关闭)$/}).click();await dialog().waitFor({state:'hidden'});};
 const stamp=Date.now(),email=`resume-${stamp}@example.com`,password='Owned-resume-8';
 await page.evaluate(()=>sessionStorage.clear());await page.goto(base+'/#/login');await page.reload();await page.getByRole('button',{name:'登录',exact:true}).waitFor();await page.setViewportSize({width:1440,height:900});
 await page.goto(base+'/#/register');await page.getByLabel('用户名',{exact:true}).fill('Resume '+stamp);await page.getByLabel('邮箱',{exact:true}).fill(email);await page.getByLabel('密码',{exact:true}).fill(password);await page.getByLabel('确认密码',{exact:true}).fill(password);await page.getByRole('button',{name:'创建账户',exact:true}).click();await page.waitForURL('**/#/login');await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForURL('**/#/account');await page.getByRole('link',{name:'进入知识库',exact:true}).click();
 await page.getByRole('button',{name:'创建知识库',exact:true}).click();await dialog().getByLabel('名称',{exact:false}).fill('补验知识库');await dialog().getByRole('button',{name:'创建知识库',exact:true}).click();await dialog().waitFor({state:'hidden'});await trigger().waitFor();
 await check('keyboard menu Space ArrowDown Escape; Enter command and exact return focus',async()=>{
  const before=page.url();await trigger().focus();await page.keyboard.press('Space');await page.getByRole('menuitem',{name:'编辑名称与描述'}).waitFor();await page.waitForFunction(()=>document.activeElement.matches('[role=menuitem]')&&!document.querySelector('.el-zoom-in-top-enter-active,.el-zoom-in-top-leave-active'));await page.keyboard.press('ArrowDown');await page.waitForFunction(()=>document.activeElement.matches('[role=menuitem]'));await page.keyboard.press('Escape');
  await page.getByRole('menuitem',{name:'编辑名称与描述'}).waitFor({state:'hidden'});await page.waitForFunction(()=>!document.querySelector('.el-zoom-in-top-enter-active,.el-zoom-in-top-leave-active'));assert(await trigger().evaluate(el=>document.activeElement===el),'Escape did not return original trigger');
  await page.keyboard.press('Enter');await page.getByRole('menuitem',{name:'编辑名称与描述'}).waitFor();await page.waitForFunction(()=>document.activeElement.matches('[role=menuitem]')&&!document.querySelector('.el-zoom-in-top-enter-active,.el-zoom-in-top-leave-active'));await page.keyboard.press('ArrowDown');await page.waitForFunction(()=>document.activeElement.matches('[role=menuitem]'));await page.keyboard.press('Enter');await dialog().waitFor();assert(page.url()===before,'keyboard command navigated');
  assert(await dialog().getByLabel('名称',{exact:false}).evaluate(el=>document.activeElement===el),'first name not focused');await close();assert(await trigger().evaluate(el=>document.activeElement===el),'close focus wrong');
 });
 await check('filter ABA discards draft and late close does not steal focused card link',async()=>{
  await edit();await dialog().getByLabel('名称',{exact:false}).fill('discard-filter');
  await page.evaluate(()=>{location.hash='/knowledge-bases?creator=mine';});await dialog().waitFor({state:'hidden'});await trigger().waitFor();
  await page.evaluate(()=>{location.hash='/knowledge-bases?creator=all';});await trigger().waitFor();await edit();assert(await dialog().getByLabel('名称',{exact:false}).inputValue()==='补验知识库','filter draft leaked');
  await dialog().getByRole('button',{name:'取消',exact:true}).click();const link=page.locator('.knowledge-page__card-link').first();await link.focus();await dialog().waitFor({state:'hidden'});assert(await link.evaluate(el=>document.activeElement===el),'late release stole outside focus');
 });
 for(const mode of ['same-success','same-other']) await check('real committed 303 '+mode+' remains unknown with zero redirect target',async()=>{
  await control('mode',{mode});await edit();const before=(await state()).patches.length;await dialog().getByLabel('名称',{exact:false}).fill('重定向 '+mode);await save().click();await dialog().getByText('结果未确认，请先读取核对，勿重复保存。',{exact:true}).waitFor();
  assert((await state()).patches.length===before+1,'duplicate patch');assert((await state()).targets.length===0,'redirect followed');assert(await save().isDisabled(),'redirect unlocked');
  await control('mode',{mode:'normal'});
  const disclosure=dialog().locator('details');assert(await disclosure.getAttribute('open')===null,'recovery not collapsed');
  await disclosure.locator('summary').focus();const beforeToggle=result.network.length;await page.keyboard.press('Enter');assert(await disclosure.getAttribute('open')!==null,'keyboard expand failed');await page.keyboard.press('Enter');assert(result.network.length===beforeToggle,'disclosure performed network');
  const held=(await state()).held_reads;await control('read-gate',{hold:true});
  try {
   await dialog().getByRole('button',{name:'读取当前值核对',exact:true}).click();await dialog().getByText('正在读取当前值…',{exact:true}).waitFor();
   await page.waitForFunction(async({base,capability,held})=>{const r=await fetch(base+'/__test/state',{headers:{'X-Test-Control':capability}});return(await r.json()).held_reads>held;},{base,capability:owned.capability,held});
   const started=Date.now();await page.waitForFunction(start=>Date.now()-start>=1500,started);assert(await dialog().getByText('正在读取当前值…',{exact:true}).isVisible(),'progress vanished before gate release');
   assert(await dialog().locator('form').getAttribute('aria-busy')==='true','no busy semantics');assert(await save().isDisabled(),'progress unlocked');assert(await dialog().getByRole('button',{name:'核对并继续编辑'}).count()===0,'ack shown during read');
   await page.screenshot({path:root+'/output/playwright/r5-resume-progress-'+mode+'.png'});
  } finally {await control('read-gate',{hold:false});}
  await dialog().getByText('结果未确认，请先读取核对，勿重复保存。',{exact:true}).waitFor();assert(await save().isDisabled(),'GET alone unlocked');
  await disclosure.locator('summary').click();await dialog().getByRole('definition').filter({hasText:'重定向 '+mode}).waitFor();
  // Close while expanded; real registry survives, new host must build collapsed details.
  const afterWrite=(await state()).patches.length;await close();await trigger().waitFor();await edit();await dialog().getByText('结果未确认，请先读取核对，勿重复保存。',{exact:true}).waitFor();
  assert(await dialog().locator('details').getAttribute('open')===null,'reopen inherited open');assert(await save().isDisabled(),'reopen cleared unknown');assert((await state()).patches.length===afterWrite,'reopen resent PATCH');
  await dialog().getByRole('button',{name:'读取当前值核对',exact:true}).click();await dialog().getByText('结果未确认，请先读取核对，勿重复保存。',{exact:true}).waitFor();await dialog().getByRole('button',{name:'核对并继续编辑',exact:true}).click();await close();await trigger().waitFor();
 });
 await check('native card default hover keyboard-focus pointer-active styles and post-visit invariants',async()=>{
  const link=page.locator('.knowledge-page__card-link').first();const style=async name=>{const value=await link.evaluate(el=>({decoration:getComputedStyle(el).textDecorationLine,color:getComputedStyle(el).color,active:el.matches(':active')}));result.styles.push({name,...value});assert(value.decoration==='none',name+' underline');return value;};
  await page.mouse.move(0,0);await style('default');await link.hover();await style('hover');await trigger().focus();await page.keyboard.press('Shift+Tab');assert(await link.evaluate(el=>document.activeElement===el),'keyboard focus not link');await style('keyboard-focus');
  const box=await link.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();try{assert((await style('pointer-active')).active,'not real active');await page.screenshot({path:root+'/output/playwright/r5-resume-active.png'});}finally{await page.mouse.move(0,0);await page.mouse.up();}
  await link.click();await page.waitForURL('**/#/knowledge-bases/*?creator=all');await page.getByRole('heading',{name:'重定向 same-other',exact:true}).waitFor();await page.goBack();await trigger().waitFor();await style('after-real-visit');
  result.visitedBoundary='Real navigation/back plus visible no-underline checked; :visited/computed color deliberately not claimed because browser privacy masks history state.';
 });
 await page.setViewportSize({width:375,height:812});await trigger().waitFor();assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow');await page.screenshot({path:root+'/output/playwright/r5-resume-final-mobile.png'});
 await control('read-gate',{hold:false});await control('mode',{mode:'normal'});result.counters=await state();return result;
}
