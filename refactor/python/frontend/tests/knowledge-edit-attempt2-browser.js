// Existing CLI run-code convention. All origins and data belong to the attempt2 supervisor.
async page => {
    const base=new URL(page.url()).origin,control=page.context().__attempt2Control;
    const out='/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-knowledge-base-basic-edit/04-e2e/output/playwright';
    const passed=[],failed=[],network=[],errors=[],warnings=[];
    const assert=(value,message)=>{if(!value)throw Error(message);};
    const check=async(name,action)=>{try{await action();passed.push(name);}catch(error){failed.push({name,error:error.message});await page.screenshot({path:`${out}/attempt2-failure-${failed.length}.png`});}};
    page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='warning')warnings.push(message.text());});
    page.on('request',request=>{if(request.url().includes('/api/v1/'))network.push({path:new URL(request.url()).pathname,method:request.method()});});
    const suffix=Date.now(),email=`attempt2-${suffix}@example.com`,password='Isolated-browser-8';
    await page.goto(base+'/#/register');await page.getByLabel('用户名',{exact:true}).fill('Attempt two');await page.getByLabel('邮箱',{exact:true}).fill(email);await page.getByLabel('密码',{exact:true}).fill(password);await page.getByLabel('确认密码',{exact:true}).fill(password);await page.getByRole('button',{name:'创建账户',exact:true}).click();await page.waitForURL('**/#/login');
    await page.getByLabel('密码',{exact:true}).fill(password);await page.getByRole('button',{name:'登录',exact:true}).click();await page.waitForURL('**/#/account');await page.getByRole('link',{name:'进入知识库',exact:true}).click();
    await page.getByRole('button',{name:'创建知识库',exact:true}).click();await page.getByLabel('名称',{exact:true}).fill('补验短名称');await page.getByLabel('描述',{exact:true}).fill('短描述，元数据不遮挡。');
    const create=page.waitForResponse(r=>r.url().endsWith('/knowledge-bases/create')&&r.request().method()==='POST');await page.getByRole('dialog').getByRole('button',{name:'创建知识库',exact:true}).click();const dto=(await(await create).json()).data,id=dto.id;
    const detail=base+`/#/knowledge-bases/${id}?creator=mine`,trigger=()=>page.getByRole('button',{name:'编辑名称与描述',exact:true}),dialog=()=>page.getByRole('dialog',{name:'编辑名称与描述',exact:true});
    const mode=async value=>{const response=await page.request.post(base+'/__test/mode',{headers:{'X-Test-Control':control.capability},data:{mode:value}});assert(response.status()===200,'mode failed');};
    const state=async()=>{const response=await page.request.get(base+'/__test/state',{headers:{'X-Test-Control':control.capability}});return await response.json();};
    await page.goto(detail);await trigger().waitFor();await page.setViewportSize({width:1440,height:900});
    await check('normal short detail and form screenshots',async()=>{await page.screenshot({path:`${out}/attempt2-short-detail.png`});await trigger().click();await dialog().waitFor();await page.screenshot({path:`${out}/attempt2-normal-edit.png`});await dialog().getByRole('button',{name:'取消',exact:true}).click();});
    for(const target of ['same-success','same-other','cross-success'])await check(`real commit before303 ${target} unknown GET acknowledgment`,async()=>{
        await mode(target);await trigger().click();await dialog().getByLabel('名称',{exact:false}).fill(`已提交-${target}`);
        const before=(await state()).patches.length,reads=network.length;
        await dialog().getByRole('button',{name:'保存修改',exact:true}).click();await dialog().getByText('结果未确认：不能断定保存成功或失败，请先读取核对，不要重复提交。',{exact:true}).waitFor();
        assert(await dialog().getByRole('button',{name:'保存修改',exact:true}).isDisabled(),'unknown writable');
        assert((await state()).patches.length===before+1,'write resent');assert((await state()).targets.length===0,'redirect endpoint followed');
        await page.screenshot({path:`${out}/attempt2-unknown-${target}.png`});
        await mode('normal');await dialog().getByRole('button',{name:'读取当前值核对',exact:true}).click();
        await page.locator('.knowledge-detail-page__feedback').count();
        await dialog().getByText('已读取当前值，请与详情比较草稿；这不证明原写成功或迟到写入结束。明确“核对并继续编辑”后才可发起新的保存意图。',{exact:true}).waitFor();
        assert((await state()).patches.length===before+1,'verify resent PATCH');assert(network.slice(reads).filter(x=>x.method==='PATCH').length===1,'unexpected patch count');
        assert(await page.getByRole('heading',{name:`已提交-${target}`,exact:true}).count()===1,'committed value absent after real GET');
        assert(await dialog().getByRole('button',{name:'保存修改',exact:true}).isDisabled(),'GET alone unlocked');
        await dialog().getByRole('button',{name:'核对并继续编辑',exact:true}).click();
        await dialog().getByLabel('描述',{exact:true}).fill(`核对后新意图-${target}`);
        await dialog().getByRole('button',{name:'保存修改',exact:true}).click();await dialog().waitFor({state:'hidden'});
        assert((await state()).patches.length===before+2,'explicit intention missing or duplicated');
        await page.screenshot({path:`${out}/attempt2-saved-${target}.png`});
    });
    await check('real mobile unknown all controls keyboard reachable with scroll',async()=>{
        await mode('cross-success');await page.setViewportSize({width:375,height:812});await trigger().click();await dialog().getByLabel('名称',{exact:false}).fill('手机已提交');await dialog().getByRole('button',{name:'保存修改',exact:true}).click();await dialog().getByText('结果未确认：不能断定保存成功或失败，请先读取核对，不要重复提交。',{exact:true}).waitFor();
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'mobile overflow');
        const close=dialog().getByRole('button',{name:'关闭',exact:true}),read=dialog().getByRole('button',{name:'读取当前值核对',exact:true}),ack=dialog().getByRole('button',{name:'核对并继续编辑',exact:true});
        await close.focus();await close.scrollIntoViewIfNeeded();await page.screenshot({path:`${out}/attempt2-mobile-controls.png`});await page.keyboard.press('Tab');assert(await read.evaluate(el=>document.activeElement===el),'read not keyboard next');
        await mode('normal');await page.keyboard.press('Enter');await dialog().getByText('已读取当前值，请与详情比较草稿；这不证明原写成功或迟到写入结束。明确“核对并继续编辑”后才可发起新的保存意图。',{exact:true}).waitFor();
        await read.focus();await page.keyboard.press('Tab');assert(await ack.evaluate(el=>document.activeElement===el),'ack not keyboard next');await ack.scrollIntoViewIfNeeded();await page.screenshot({path:`${out}/attempt2-mobile-ack.png`});await page.keyboard.press('Enter');
        await dialog().getByLabel('名称',{exact:false}).fill('手机确认后新意图');await dialog().getByRole('button',{name:'保存修改',exact:true}).focus();await page.keyboard.press('Enter');await dialog().waitFor({state:'hidden'});
    });
    await check('Tab stays in dialog; close reopen and stale focus events cannot steal focus',async()=>{
        await page.setViewportSize({width:1440,height:900});await trigger().click();await dialog().getByLabel('名称',{exact:false}).focus();
        for(let i=0;i<10;i++){await page.keyboard.press('Tab');assert(await dialog().evaluate(el=>el.contains(document.activeElement)),'Tab escaped dialog');}
        const old=await dialog().elementHandle();await dialog().getByRole('button',{name:'取消',exact:true}).click();await dialog().waitFor({state:'hidden'});await trigger().click();await dialog().getByLabel('描述',{exact:true}).focus();
        await old.evaluate(el=>el.dispatchEvent(new CustomEvent('focus-trap.focus-after-released',{cancelable:true})));assert(await dialog().getByLabel('描述',{exact:true}).evaluate(el=>document.activeElement===el),'stale close stole focus');
        await dialog().getByRole('button',{name:'取消',exact:true}).click();
    });
    await check('resource A-B-A stale autofocus cannot claim focus on account page',async()=>{
        await trigger().click();const old=await dialog().elementHandle();
        await page.goto(base+'/#/knowledge-bases/22222222-2222-4222-8222-222222222222');await page.goto(detail);await trigger().waitFor();
        await page.goto(base+'/#/account');await page.getByRole('link',{name:'进入知识库',exact:true}).waitFor();await page.getByRole('link',{name:'进入知识库',exact:true}).focus();
        await old.evaluate(el=>{el.dispatchEvent(new CustomEvent('focus-trap.focus-after-trapped',{cancelable:true}));el.dispatchEvent(new CustomEvent('focus-trap.focus-after-released',{cancelable:true}));});
        assert(await page.getByRole('link',{name:'进入知识库',exact:true}).evaluate(el=>document.activeElement===el),'old resource focus stole account focus');
        await page.goto(detail);await trigger().waitFor();
    });
    await mode('normal');return {passed,failed,errors,warnings,network,id,email,state:await state()};
}
