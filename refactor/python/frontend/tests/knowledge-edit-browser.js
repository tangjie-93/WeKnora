// Playwright CLI run-code against owned real services; controlled faults are labeled separately.
async (page) => {
    const base = new URL(page.url()).origin;
    const output = '/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-knowledge-base-basic-edit/04-e2e/output/playwright';
    const passed = [], failed = [], network = [], errors = [], warnings = [];
    const assert = (value, message) => { if (!value) throw Error(message); };
    const check = async (name, action) => { try { await action(); passed.push(name); } catch(error) {
        failed.push({name,error:error.message}); await page.screenshot({path:`${output}/failure-${failed.length}.png`}); } };
    page.on('pageerror', error=>errors.push(error.message));
    page.on('console', message=>{if(message.type()==='warning')warnings.push(message.text());});
    page.on('response', response=>{const url=new URL(response.url());if(url.pathname.startsWith('/api/'))network.push({path:url.pathname,method:response.request().method(),status:response.status()});});
    const suffix=Date.now(), password='Isolated-browser-8', email=`edit-${suffix}@example.com`;
    await page.goto(`${base}/#/register`);
    await page.getByLabel('用户名',{exact:true}).fill(`Edit ${suffix}`);
    await page.getByLabel('邮箱',{exact:true}).fill(email);
    await page.getByLabel('密码',{exact:true}).fill(password);
    await page.getByLabel('确认密码',{exact:true}).fill(password);
    await page.getByRole('button',{name:'创建账户',exact:true}).click();await page.waitForURL('**/#/login');
    await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForURL('**/#/account');
    await page.getByRole('link',{name:'进入知识库',exact:true}).click();
    await page.getByRole('button',{name:'创建知识库',exact:true}).click();
    await page.getByLabel('名称',{exact:true}).fill('独立编辑原名');await page.getByLabel('描述',{exact:true}).fill('保留描述');
    const created=page.waitForResponse(r=>r.url().endsWith('/knowledge-bases/create')&&r.request().method()==='POST');
    await page.getByRole('dialog').getByRole('button',{name:'创建知识库',exact:true}).click();
    const dto=(await(await created).json()).data,id=dto.id;
    await page.goto(`${base}/#/knowledge-bases/${id}?creator=mine`);
    const trigger=()=>page.getByRole('button',{name:'编辑名称与描述',exact:true});
    const dialog=()=>page.getByRole('dialog',{name:'编辑名称与描述',exact:true});
    await trigger().waitFor();passed.push('real register/login/create/detail');
    await check('cancel no PATCH; reopen current persisted draft and focus',async()=>{
        const before=network.filter(r=>r.method==='PATCH').length;await trigger().click();
        await dialog().getByLabel('名称',{exact:false}).fill('取消草稿');
        await dialog().getByRole('button',{name:'取消',exact:true}).click();await dialog().waitFor({state:'hidden'});
        assert(network.filter(r=>r.method==='PATCH').length===before,'cancel wrote');
        await trigger().click();await dialog().getByLabel('名称',{exact:false}).waitFor();
        assert(await dialog().getByLabel('名称',{exact:false}).inputValue()==='独立编辑原名','stale draft');
        assert(await dialog().getByLabel('名称',{exact:false}).evaluate(el=>document.activeElement===el),'name not focused');
        await page.screenshot({path:`${output}/normal-edit.png`});
    });
    await check('Enter single PATCH name only; independent GET and refresh persisted',async()=>{
        const before=network.filter(r=>r.method==='PATCH').length;
        await dialog().getByLabel('名称',{exact:false}).fill('保存新名称😀');
        const saved=page.waitForResponse(r=>r.request().method()==='PATCH');await dialog().getByLabel('名称',{exact:false}).press('Enter');
        const response=await saved;assert(response.status()===200,'PATCH rejected');
        assert(JSON.stringify(response.request().postDataJSON())===JSON.stringify({name:'保存新名称😀'}),'not diff-only');
        await dialog().waitFor({state:'hidden'});assert(network.filter(r=>r.method==='PATCH').length===before+1,'duplicate write');
        await page.locator('.knowledge-detail-page__feedback').filter({hasText:'已保存并读取核对。'}).waitFor();
        await page.reload();await trigger().waitFor();await page.getByRole('heading',{name:'保存新名称😀',exact:true}).waitFor();
        await page.screenshot({path:`${output}/saved-detail.png`});
    });
    await check('description clear then same-filter list reflects new name',async()=>{
        await trigger().click();await dialog().getByLabel('描述',{exact:true}).fill('');
        const saved=page.waitForResponse(r=>r.request().method()==='PATCH');await dialog().getByRole('button',{name:'保存修改',exact:true}).click();
        const response=await saved;assert(JSON.stringify(response.request().postDataJSON())==='{"description":""}','description diff');
        await dialog().waitFor({state:'hidden'});
        await page.getByRole('link',{name:'返回知识库列表',exact:true}).click();await page.waitForURL('**/#/knowledge-bases?creator=mine');
        await page.getByRole('link',{name:'保存新名称😀',exact:true}).waitFor();await page.screenshot({path:`${output}/saved-list.png`});
        await page.getByRole('link',{name:'保存新名称😀',exact:true}).click();await trigger().waitFor();
    });
    const control=page.context().__editControl;
    const mode=async value=>{const response=await page.request.post(control.control+'/fault',{headers:{'X-Test-Control':control.control_key},data:{mode:value}});assert(response.status()===200,'fault control');};
    await check('controlled real HTTP refusal preserves input then manual retry',async()=>{
        await mode('refusal');await trigger().click();await dialog().getByLabel('名称',{exact:false}).fill('拒绝后保留');
        await dialog().getByRole('button',{name:'保存修改',exact:true}).click();await dialog().getByText('未保存：请求被明确拒绝。草稿保留，请按提示处理；身份或权限问题需先恢复后再编辑。',{exact:true}).waitFor();
        assert(await dialog().getByLabel('名称',{exact:false}).inputValue()==='拒绝后保留','lost input');
        await mode('normal');await dialog().getByRole('button',{name:'保存修改',exact:true}).click();await dialog().waitFor({state:'hidden'});
    });
    await check('controlled real HTTP303 refuses redirect, unknown survives close, GET acknowledgment',async()=>{
        await mode('redirect');await trigger().click();await dialog().getByLabel('名称',{exact:false}).fill('未知草稿');
        await dialog().getByRole('button',{name:'保存修改',exact:true}).click();
        await dialog().getByText('结果未确认：不能断定保存成功或失败，请先读取核对，不要重复提交。',{exact:true}).waitFor();
        assert(await dialog().getByRole('button',{name:'保存修改',exact:true}).isDisabled(),'unknown writable');
        await page.screenshot({path:`${output}/unknown-recovery.png`});
        await dialog().getByRole('button',{name:'关闭',exact:true}).click();await dialog().waitFor({state:'hidden'});
        await mode('normal');await trigger().click();await dialog().getByRole('button',{name:'读取当前值核对',exact:true}).waitFor();
        assert(await dialog().getByRole('button',{name:'保存修改',exact:true}).isDisabled(),'reopen unlocked');
        await dialog().getByRole('button',{name:'读取当前值核对',exact:true}).click();
        await dialog().getByRole('button',{name:'核对并继续编辑',exact:true}).click();
        await dialog().getByLabel('描述',{exact:true}).fill('长'.repeat(4000));
        await page.setViewportSize({width:375,height:812});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow');
        await page.screenshot({path:`${output}/mobile-edit.png`});await dialog().getByRole('button',{name:'取消',exact:true}).click();
    });
    await mode('normal');return {passed,failed,errors,warnings,network,id};
}
