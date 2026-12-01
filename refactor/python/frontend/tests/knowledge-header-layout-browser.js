// playwright-cli run-code --filename. Isolated layout/handler coverage, not backend/auth/CRUD.
async (page) => {
    const evidence = '/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-knowledge-header-layout/01-solo/output/playwright';
    const failures = [], requests = [], results = [];
    const assert = (condition, label) => { if (!condition) throw new Error(label); };
    page.on('pageerror', error => failures.push(error.message));
    page.on('console', message => { if (['warning', 'error'].includes(message.type())) failures.push(message.text()); });
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()); });
    await page.reload();
    await page.getByRole('heading', { name: '知识库', exact: true }).waitFor();
    const create = page.locator('.app-page-header').getByRole('button', { name: '创建知识库', exact: true });
    const refresh = page.locator('.app-page-header').getByRole('button', { name: '刷新列表', exact: true });
    const collapse = page.getByRole('button', { name: '本次操作如何工作？' });
    for (const width of [1440, 375]) {
        await page.setViewportSize({ width, height: 900 });
        const measure = () => page.evaluate(() => {
            const rect = selector => {
                const box = document.querySelector(selector).getBoundingClientRect();
                return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom, center: box.y + box.height / 2 };
            };
            const scroll = document.querySelector('.product-layout__scrollbar .el-scrollbar__wrap');
            const header = document.querySelector('.knowledge-page__explanation .el-collapse-item__header');
            const range = document.createRange();
            const text = [...header.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.includes('本次操作')) || header.querySelector('.el-collapse-item__title');
            range.selectNodeContents(text);
            const contentStyle = getComputedStyle(document.querySelector('.knowledge-page__explanation .el-collapse-item__content'));
            return { title: rect('.app-page-header > div:first-child'), actions: rect('.app-page-header__actions'),
                create: rect('.app-page-header .el-button'), creator: rect('.knowledge-page__creator'),
                select: rect('.knowledge-page__creator .el-select'), label: rect('.knowledge-page__creator label'), refresh: rect('.app-page-header .el-button:last-child'),
                explanation: rect('.knowledge-page__explanation'), header: rect('.knowledge-page__explanation .el-collapse-item__header'),
                textOffset: range.getBoundingClientRect().x - header.getBoundingClientRect().x,
                headerPadding: getComputedStyle(header).paddingLeft,
                contentPadding: [contentStyle.paddingLeft, contentStyle.paddingRight, contentStyle.paddingBottom],
                overflow: document.documentElement.scrollWidth > innerWidth || scroll.scrollWidth > scroll.clientWidth };
        });
        const m = await measure();
        assert(!m.overflow, `${width}: horizontal overflow`);
        assert(m.select.width >= 153 && m.label.width >= 35, `${width}: creator control squeezed`);
        assert(Math.abs(m.label.center - m.select.center) <= 2, `${width}: label split from select`);
        assert(m.actions.right <= width, `${width}: actions outside viewport`);
        if (width === 1440) {
            assert(m.actions.x > m.title.right && Math.abs(m.actions.center - m.title.center) <= 2, 'desktop title/action group not vertically centered in one row');
            assert(Math.abs(m.create.center - m.creator.center) <= 2 && Math.abs(m.create.center - m.refresh.center) <= 2, 'desktop buttons/filter not in same row');
        } else {
            assert(m.actions.y >= m.title.bottom, 'mobile actions do not wrap below title');
            assert(m.refresh.y > m.create.y, 'mobile controls fail to wrap naturally');
        }
        assert(Math.abs(m.textOffset - 16) <= 1 && m.headerPadding === '16px', `${width}: collapsed header text spacing`);
        await page.screenshot({ path: `${evidence}/${width}-header-collapsed.png` });
        await collapse.click();
        await page.getByText('以下是代码调用关系说明，不是实时运行追踪。', { exact: true }).waitFor();
        const expanded = await measure();
        assert(expanded.contentPadding[0] === '16px' && expanded.contentPadding[1] === '16px', `${width}: explanation content spacing`);
        assert(expanded.contentPadding[2] === '25px', `${width}: original vertical padding changed`);
        await page.screenshot({ path: `${evidence}/${width}-header-expanded.png` });
        results.push({ name: `${width}-layout-and-explanation-spacing`, collapsed: m, expanded });
        await collapse.click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.knowledge-page__creator .el-select__wrapper').click();
    await page.getByRole('option', { name: '我创建的', exact: true }).click();
    await page.waitForFunction(() => window.layoutRouter.currentRoute.value.query.creator === 'mine');
    assert(await page.evaluate(() => window.layoutHarness.creator.value) === 'mine', 'creator v-model did not update');
    await refresh.click();
    assert(await page.evaluate(() => window.layoutHarness.refreshCalls) === 1, 'refresh callback not invoked');
    await create.click();
    assert(await page.evaluate(() => window.layoutHarness.clearCalls) === 1, 'create callback not invoked');
    for (const flag of ['isFetching', 'isPending']) {
        await page.evaluate(flag => { window.layoutHarness.accountQuery[flag].value = true; }, flag);
        await refresh.waitFor({ state: 'hidden' });
        assert(await page.getByRole('combobox', { name: '按创建者筛选' }).count() === 0, `${flag}: unverified filter visible`);
        assert(await create.isVisible(), `${flag}: create visibility changed`);
        await page.evaluate(flag => { window.layoutHarness.accountQuery[flag].value = false; }, flag);
        await refresh.waitFor();
    }
    // Original account-success v-else only checks !account, not isError: preserve that behavior.
    await page.evaluate(() => { window.layoutHarness.accountQuery.isError.value = true; });
    assert(await refresh.isVisible(), 'added unintended isError guard');
    await page.evaluate(() => { window.layoutHarness.accountQuery.isError.value = false; window.layoutHarness.account.value = null; window.layoutHarness.canCreate.value = false; });
    await refresh.waitFor({ state: 'hidden' });
    assert(await create.isVisible() && await create.isDisabled(), 'unverified create must remain visible with original permission binding');
    await page.evaluate(() => { window.layoutHarness.account.value = { user: { id: 'layout-user' }, tenant: { id: 'layout-space' } }; window.layoutHarness.canCreate.value = true; window.layoutHarness.isSubmitting.value = true; window.layoutHarness.listQuery.isFetching.value = true; });
    await refresh.waitFor();
    assert(await create.isDisabled(), 'submitting create not disabled');
    assert(await page.getByRole('combobox', { name: '按创建者筛选' }).isDisabled(), 'submitting creator not disabled');
    assert(await refresh.evaluate(el => el.classList.contains('is-loading')), 'refresh loading binding lost');
    assert(requests.length === 0, 'backend requests forbidden');
    assert(failures.length === 0, `console/page warnings/errors: ${failures.join('; ')}`);
    return { status: 'passed', boundary: 'Real page/script/router/shared shell/styles/UI. Mock data/session/error formatter/dialog/flow; no actual API, account verification, persistence or flow rendering.', results,
        interactions: 'creator v-model and real router sync; refresh/create callbacks; pending/fetching/null account and isError behavior; original create permission/submitting/select/loading bindings', failures, apiRequests: requests };
}
