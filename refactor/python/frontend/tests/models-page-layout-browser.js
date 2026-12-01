// playwright-cli run-code --filename. Isolated viewport/layout evidence, not API/auth/CRUD coverage.
async (page) => {
    const evidence = '/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-model-page-layout/01-solo/output/playwright';
    const failures = [], requests = [], results = [];
    const assert = (condition, label) => { if (!condition) throw new Error(label); };
    page.on('pageerror', error => failures.push(error.message));
    page.on('console', message => { if (['warning', 'error'].includes(message.type())) failures.push(message.text()); });
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()); });
    await page.reload();
    await page.getByText('当前空间还没有模型配置', { exact: true }).waitFor();
    const metrics = () => page.evaluate(() => {
        const rect = selector => {
            const box = document.querySelector(selector)?.getBoundingClientRect();
            return box ? { x: box.x, y: box.y, width: box.width, height: box.height, bottom: box.bottom, right: box.right } : null;
        };
        const scroll = document.querySelector('.product-layout__scrollbar .el-scrollbar__wrap');
        return { viewport: { width: innerWidth, height: innerHeight }, header: rect('.app-page-header'),
            title: rect('.app-page-header h1'), toolbar: rect('.models-page__toolbar'), panel: rect('.models-page__empty'),
            empty: rect('.models-page__empty .el-empty'), page: rect('.models-page'),
            card: rect('.model-list__item'), lastCard: rect('.model-list__item:last-child'),
            overflow: document.documentElement.scrollWidth > innerWidth || scroll.scrollWidth > scroll.clientWidth,
            scroll: { height: scroll.clientHeight, content: scroll.scrollHeight, top: scroll.scrollTop } };
    });
    const verifyEmpty = async (name, width, height, warning = false) => {
        await page.setViewportSize({ width, height });
        await page.evaluate(value => { window.layoutHarness.needsVerification.value = value; }, warning);
        await page.getByText(warning ? '刷新列表并核对结果' : '刷新列表', { exact: true }).waitFor();
        const m = await metrics();
        assert(!m.overflow, `${name}: horizontal overflow`);
        assert(Math.abs(m.panel.bottom - (height - 18)) <= 2, `${name}: empty card does not fill to bottom (${m.panel.bottom})`);
        assert(Math.abs(m.empty.y + m.empty.height / 2 - (m.panel.y + m.panel.height / 2)) <= 2, `${name}: empty content not vertically centered`);
        assert(m.scroll.content <= m.scroll.height + 2, `${name}: unnecessary empty-page scrolling`);
        if (width >= 768) assert(m.toolbar.x > m.title.right && m.toolbar.y < m.header.bottom && m.toolbar.bottom > m.title.y, `${name}: desktop actions not beside title`);
        else assert(m.toolbar.y >= m.title.bottom, `${name}: mobile actions fail to wrap below heading`);
        await page.screenshot({ path: `${evidence}/${name}.png` });
        results.push({ name, metrics: m });
    };
    await verifyEmpty('desktop-empty', 1440, 900);
    await verifyEmpty('desktop-warning', 1440, 900, true);
    await verifyEmpty('mobile-empty', 375, 812);
    await verifyEmpty('mobile-warning', 375, 812, true);
    for (const flag of ['isPending', 'isFetching', 'isError']) {
        await page.evaluate(flag => { window.layoutHarness.accountQuery[flag].value = true; }, flag);
        await page.locator('#create-model-trigger').waitFor({ state: 'hidden' });
        assert(await page.getByRole('button', { name: '刷新列表', exact: true }).count() === 0, `${flag}: header actions visible without verified account`);
        await page.evaluate(flag => { window.layoutHarness.accountQuery[flag].value = false; }, flag);
        await page.locator('#create-model-trigger').waitFor();
    }
    results.push({ name: 'header-account-pending-fetching-error-guards', status: 'passed' });
    const setItems = count => page.evaluate(count => {
        const state = window.layoutHarness;
        state.needsVerification.value = false;
        state.items.value = Array.from({ length: count }, (_, index) => ({ id: `layout-model-${index}`, tenant_id: 'layout-space', name: `layout-model-${index}`, display_name: `布局模型 ${index + 1}`, type: 'KnowledgeQA', source: 'remote', description: '隔离布局数据，不调用模型。', parameters: { provider: 'generic', base_url: 'https://example.invalid/v1' }, credentials: { api_key: { configured: false } }, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }));
    }, count);
    for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 });
        await setItems(1);
        await page.getByRole('heading', { name: '布局模型 1', exact: true }).waitFor();
        const single = await metrics();
        assert(single.card.height < 500, `${width}: single card stretched to fill viewport`);
        await setItems(20);
        await page.getByRole('heading', { name: '布局模型 20', exact: true }).waitFor();
        const long = await metrics();
        assert(!long.overflow, `${width}: long list horizontal overflow`);
        assert(long.scroll.content > long.scroll.height * 2, `${width}: long list has no scroll range`);
        assert(Math.abs(single.card.height - long.card.height) <= 2, `${width}: card height depends on fill`);
        await page.locator('.product-layout__scrollbar .el-scrollbar__wrap').evaluate(el => { el.scrollTop = el.scrollHeight; });
        await page.waitForFunction(() => {
            const box = document.querySelector('.model-list__item:last-child').getBoundingClientRect();
            return box.bottom <= innerHeight && box.bottom > 56;
        });
        const bottom = await metrics();
        assert(bottom.scroll.top > 0, `${width}: scroll position not updated`);
        await page.screenshot({ path: `${evidence}/${width}-long-list-bottom.png` });
        results.push({ name: `${width}-single-card-and-long-list-scroll`, single, long, bottom });
        await page.locator('.product-layout__scrollbar .el-scrollbar__wrap').evaluate(el => { el.scrollTop = 0; });
    }
    assert(requests.length === 0, 'layout harness made backend requests');
    assert(failures.length === 0, `console/page warnings or errors: ${failures.join('; ')}`);
    return { status: 'passed', mockBoundary: 'Real page/shared shell/list/UI/styles; mocked useModels/useSession/session store and closed dialogs. Layout only, no API/auth/CRUD or real model verification.', results, failures, apiRequests: requests };
}
