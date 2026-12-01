// Existing Playwright CLI run-code style; owned real services, no user browser profile.
async (page) => {
    const base = new URL(page.url()).origin;
    const output = '/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-knowledge-base-detail/04-e2e/output/playwright';
    const screenshotPrefix = 'attempt2-';
    const passed = [], failed = [], network = [], errors = [], warnings = [];
    const assert = (value, message) => { if (!value) throw Error(message); };
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if(message.type() === 'warning') warnings.push(message.text()); });
    page.on('response', response => { const path = new URL(response.url()).pathname;
        if(path.startsWith('/api/')) network.push({ path, method:response.request().method(), status:response.status() }); });
    const check = async (name, action) => { try { await action(); passed.push(name); }
        catch(error) { failed.push({ name, error:error.message }); await page.screenshot({ path:`${output}/${screenshotPrefix}failure-${failed.length}.png` }); } };
    const suffix = Date.now(), password = 'Isolated-browser-8', email = `detail-${suffix}@example.com`;
    await page.evaluate(()=>sessionStorage.clear()); await page.reload();
    await page.goto(`${base}/#/knowledge-bases/11111111-1111-4111-8111-111111111111`);
    await page.waitForURL('**/#/login'); passed.push('R01 no-session detail guard');
    await page.goto(`${base}/#/register`);
    await page.getByLabel('用户名',{ exact:true }).fill(`Detail ${suffix}`);
    await page.getByLabel('邮箱',{ exact:true }).fill(email);
    await page.getByLabel('密码',{ exact:true }).fill(password);
    await page.getByLabel('确认密码',{ exact:true }).fill(password);
    await page.getByRole('button',{ name:'创建账户', exact:true }).click(); await page.waitForURL('**/#/login');
    await page.getByLabel('密码',{ exact:true }).fill(password);
    await page.getByRole('button',{ name:'登录', exact:true }).click(); await page.waitForURL('**/#/account');
    await page.getByRole('link',{ name:'进入知识库', exact:true }).click();
    await page.getByText('当前空间还没有知识库',{ exact:true }).waitFor();
    await page.getByRole('button',{ name:'创建知识库', exact:true }).click();
    const name = '真实详情-' + '长'.repeat(100), description = 'X'.repeat(4000);
    await page.getByLabel('名称',{ exact:true }).fill(name); await page.getByLabel('描述',{ exact:true }).fill(description);
    const created = page.waitForResponse(response => response.url().endsWith('/knowledge-bases/create') && response.request().method() === 'POST');
    await page.getByRole('dialog').getByRole('button',{ name:'创建知识库', exact:true }).click();
    const dto = (await (await created).json()).data, id = dto.id;
    await page.getByRole('link',{ name, exact:true }).waitFor(); passed.push('R02 real register/login/create/list');
    const detailURL = `${base}/#/knowledge-bases/${id}?creator=mine`;
    await page.goto(`${base}/#/knowledge-bases?creator=mine`);
    const link = page.getByRole('link',{ name, exact:true }); await link.waitFor(); await link.focus();
    await page.keyboard.press('Enter'); await page.waitForURL(`**/knowledge-bases/${id}?creator=mine`);
    await page.getByText('已读取当前空间的知识库详情。',{ exact:true }).waitFor();
    passed.push('R03 keyboard list link real detail GET200');
    await check('R04 desktop long content no horizontal overflow',async()=>{
        await page.setViewportSize({ width:1440,height:900 });
        assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),'desktop overflow');
        await page.screenshot({ path:`${output}/${screenshotPrefix}detail-desktop.png` });
    });
    await check('R05 narrow375 long content no overflow and keyboard back',async()=>{
        await page.setViewportSize({ width:375,height:812 });
        assert(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),'mobile overflow');
        await page.screenshot({ path:`${output}/${screenshotPrefix}detail-mobile.png` });
        await page.getByRole('link',{ name:'返回知识库列表', exact:true }).focus();
        assert(await page.evaluate(()=>document.activeElement?.textContent === '返回知识库列表'),'back not focusable');
    });
    await page.setViewportSize({ width:1440,height:900 });
    await check('R06 direct URL refresh uses detail not list',async()=>{
        const before = network.length; await page.goto(detailURL); await page.reload();
        await page.getByText('已读取当前空间的知识库详情。',{ exact:true }).waitFor();
        assert(network.slice(before).some(r=>r.path.endsWith(id)&&r.status===200),'no real detail');
        assert(!network.slice(before).some(r=>r.path==='/api/v1/knowledge-bases'),'borrowed list');
    });
    await check('R07 controlled return preserves mine; browser back forward',async()=>{
        await page.getByRole('link',{ name:'返回知识库列表', exact:true }).click();
        await page.waitForURL('**/#/knowledge-bases?creator=mine'); await page.getByRole('link',{ name,exact:true }).waitFor();
        await page.goBack(); await page.getByText('已读取当前空间的知识库详情。',{ exact:true }).waitFor();
        await page.goForward(); await page.getByRole('link',{ name,exact:true }).waitFor();
    });
    await check('R08 creator array falls back all',async()=>{
        await page.goto(`${base}/#/knowledge-bases/${id}?creator=mine&creator=others`); await page.reload();
        await page.getByText('已读取当前空间的知识库详情。',{ exact:true }).waitFor();
        await page.getByRole('link',{ name:'返回知识库列表', exact:true }).click();
        await page.waitForURL('**/#/knowledge-bases?creator=all');
    });
    await check('R09 real missing detail404',async()=>{
        await page.goto(`${base}/#/knowledge-bases/11111111-1111-4111-8111-111111111111`); await page.reload();
        await page.getByText('知识库不存在或当前空间不可访问',{ exact:true }).waitFor();
    });
    await check('C01 injected processing0/1 contract error not empty/success',async()=>{
        const fault = route => route.fulfill({ status:200,contentType:'application/json',body:JSON.stringify({ success:true,data:{ ...dto,knowledge_count:0,processing_count:1,is_processing:true } }) });
        await page.route(`**/api/v1/knowledge-bases/${id}`,fault); await page.goto(detailURL); await page.reload();
        await page.getByText('知识库详情读取失败，不代表知识库为空',{ exact:true }).waitFor();
        assert(await page.getByText('当前没有文档',{ exact:true }).count() === 0,'contract error displayed empty');
        await page.unroute(`**/api/v1/knowledge-bases/${id}`,fault);
        await page.getByRole('button',{ name:'重试读取详情',exact:true }).click();
        await page.getByText('已读取当前空间的知识库详情。',{ exact:true }).waitFor();
    });
    await check('C02 injected network abort retry recovers real backend',async()=>{
        const fault = route=>route.abort('internetdisconnected'); await page.route(`**/api/v1/knowledge-bases/${id}`,fault);
        await page.reload(); await page.getByText('知识库详情读取失败，不代表知识库为空',{ exact:true }).waitFor();
        await page.unroute(`**/api/v1/knowledge-bases/${id}`,fault);
        await page.getByRole('button',{ name:'重试读取详情',exact:true }).click(); await page.getByText('已读取当前空间的知识库详情。',{ exact:true }).waitFor();
    });
    await check('C03 injected permission403 never renders empty',async()=>{
        const fault = route=>route.fulfill({ status:403,contentType:'application/json',body:'{"success":false,"error":{"code":1002,"message":"injected","details":null}}' });
        await page.route(`**/api/v1/knowledge-bases/${id}`,fault); await page.reload();
        await page.getByRole('button',{ name:'重新验证账户与空间',exact:true }).waitFor();
        assert(await page.getByText('当前没有文档',{ exact:true }).count() === 0,'permission error empty');
        await page.unroute(`**/api/v1/knowledge-bases/${id}`,fault); await page.reload();
    });
    await check('R11 same component success to missing resource updates error',async()=>{
        await page.getByText('已读取当前空间的知识库详情。',{ exact:true }).waitFor();
        await page.goto(`${base}/#/knowledge-bases/22222222-2222-4222-8222-222222222222`);
        await page.getByText('知识库不存在或当前空间不可访问',{ exact:true }).waitFor({ timeout:3000 });
    });
    await check('R12 real noncreator viewer read then actual membership revocation',async()=>{
        // The owned CLI harness supplies only its ephemeral synthetic fixture endpoint/key.
        const info=page.context().__detailControl;
        assert(info?.control && info?.control_key,'owned fixture control must be supplied by runner');
        const memberEmail=`detail-member-${suffix}@example.com`;
        const registered=await page.request.post(`${base}/api/v1/auth/register`,{data:{username:`Member ${suffix}`,email:memberEmail,password}});
        assert(registered.status()===201,'member registration failed');
        const control=async status=>{
            const result=await page.request.post(info.control+'/membership',{headers:{'X-Test-Control':info.control_key},data:{email:memberEmail,tenant:dto.tenant_id,status}});
            assert(result.status()===200,'owned membership fixture control failed');
        };
        await control('active');
        const context=await page.context().browser().newContext();const member=await context.newPage();
        try {
            await member.goto(`${base}/#/login`);await member.getByLabel('邮箱',{exact:true}).fill(memberEmail);
            await member.getByLabel('密码',{exact:true}).fill(password);await member.getByRole('button',{name:'登录',exact:true}).click();
            await member.waitForURL('**/#/account');await member.goto(detailURL);
            await member.getByText('已读取当前空间的知识库详情。',{exact:true}).waitFor();
            await member.screenshot({path:`${output}/${screenshotPrefix}noncreator-viewer.png`});
            await control('inactive');
            const denied=member.waitForResponse(response=>response.url().endsWith(`/api/v1/knowledge-bases/${id}`));
            await member.goto(`${base}/#/knowledge-bases/11111111-1111-4111-8111-111111111111`);
            await member.goto(detailURL);assert((await denied).status()===403,'membership revoked but detail not403');
            await member.getByRole('button',{name:'重新验证账户与空间',exact:true}).waitFor();
            assert(await member.getByText('当前没有文档',{exact:true}).count()===0,'revocation displayed empty');
            await member.screenshot({path:`${output}/${screenshotPrefix}revoked-member.png`});
        } finally {await context.close();}
    });
    await check('R10 real logout clears session and guards detail',async()=>{
        await page.getByRole('button',{ name:'退出登录', exact:true }).first().click(); await page.waitForURL('**/#/login');
        await page.goto(detailURL); await page.waitForURL('**/#/login');
    });
    await check('C04 real browser Hook delayed A to B success must leave loading', async()=>{
        const result = await page.evaluate(async dto => {
            const { computed, ref, nextTick, createApp, h } = await import('/node_modules/.vite/deps/vue.js');
            const { createPinia, setActivePinia } = await import('/node_modules/.vite/deps/pinia.js');
            const { QueryClient, VueQueryPlugin } = await import('/node_modules/.vite/deps/@tanstack_vue-query.js');
            const { useKnowledgeBaseDetail } = await import('/src/hooks/useKnowledgeBaseDetail.ts');
            const { useSessionStore } = await import('/src/stores/session.ts');
            const { configureSessionRuntime } = await import('/src/hooks/useSession.ts');
            const originalFetch = window.fetch, storage = sessionStorage.getItem('weknora.auth.v1');
            const pinia = createPinia(); setActivePinia(pinia); const client = new QueryClient(), store = useSessionStore();
            configureSessionRuntime({ queryClient:client, router:{ replace:async()=>{} } });
            store.installTokens({ accessToken:'synthetic-browser-hook',refreshToken:'synthetic-browser-refresh' },store.epoch);
            client.setQueryData(['auth','me',store.epoch], { user:{id:'isolated',is_active:true},tenant:{id:dto.tenant_id,status:'active',deleted_at:null},
                memberships:[{ tenant_id:dto.tenant_id,role:'viewer' }] });
            let resolveOld, calls=0; const old = new Promise(resolve=>resolveOld=resolve);
            const B='33333333-3333-4333-8333-333333333333', resource=ref(dto.id);
            window.fetch = async()=> ++calls===1 ? old : new Response(JSON.stringify({success:true,data:{...dto,id:B}}),{status:200});
            const target=document.createElement('section');target.id='controlled-hook-evidence';document.body.append(target);
            let hook; const app=createApp({setup(){hook=useKnowledgeBaseDetail({resourceID:computed(()=>resource.value)}); return()=>h('div', { role:'status' }, JSON.stringify({status:hook.status.value,detail:hook.detail.value?.id,error:hook.error.value?.kind}));}});
            const settle=async()=>{for(let i=0;i<8;i++){await nextTick();await new Promise(resolve=>setTimeout(resolve,0));}};
            try {
                app.use(pinia);app.use(VueQueryPlugin,{queryClient:client});app.mount(target);await settle();resource.value=B;void hook.detail.value;void hook.error.value;await settle();
                resolveOld(new Response(JSON.stringify({success:true,data:dto}),{status:200}));await settle();
                return {calls,status:hook.status.value,detail:hook.detail.value?.id,cache:client.getQueryCache().getAll().map(q=>({key:q.queryKey,status:q.state.status,fetchStatus:q.state.fetchStatus}))};
            } finally {app.unmount();client.clear();window.fetch=originalFetch;if(storage===null)sessionStorage.removeItem('weknora.auth.v1');else sessionStorage.setItem('weknora.auth.v1',storage);}
        },dto);
        if(result.status!=='success') await page.locator('#controlled-hook-evidence').evaluate((node,result)=>{ node.style.cssText='position:fixed;inset:20px;background:#fff;color:#000;z-index:99999;padding:30px;white-space:pre-wrap';node.textContent='Controlled real Vue Hook reproduction (not real backend response)\n'+JSON.stringify(result,null,2); },result);
        assert(result.status==='success',JSON.stringify(result));
    });
    return { passed, failed, errors, warnings, network };
}
