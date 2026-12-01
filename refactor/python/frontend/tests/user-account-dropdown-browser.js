// playwright-cli run-code --filename; real menu/layout/UI with mocked session + memory routes.
async (page) => {
    const evidence = '/Users/james/Desktop/github/WeKnora/refactor/artifacts/weknora-user-account-dropdown/01-solo/output/playwright';
    const failures = [], forbiddenRequests = [], results = [];
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    page.on('console', message => { if (['warning', 'error'].includes(message.type())) failures.push(message.text()); });
    page.on('pageerror', error => failures.push(error.message));
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(page.url()).origin || url.pathname.startsWith('/api/')) {
            forbiddenRequests.push(url.href); return route.abort();
        }
        return route.continue();
    });
    await page.reload();
    await page.setViewportSize({ width: 1440, height: 900 });
    const trigger = page.getByRole('button', { name: /^用户菜单：/ });
    const menu = page.getByRole('menu', { name: /^用户菜单：/ });
    await trigger.click();
    await menu.waitFor();
    const settlePopup = () => page.waitForFunction(() => {
        const popup = document.querySelector('.user-account-menu__panel')?.closest('.el-popper');
        return popup && popup.getAnimations({ subtree: true }).every(animation => animation.playState === 'finished');
    });
    const identity = page.getByRole('region', { name: '当前账户信息' });
    assert((await identity.innerText()).includes('menu@example.invalid'), 'real email absent');
    assert((await identity.innerText()).includes('空间角色：成员'), 'role must match current tenant, not system admin/first membership');
    assert(await page.getByRole('menubar').getByText('账户与空间').count() === 0, 'duplicate desktop account entry');
    await settlePopup();
    await page.screenshot({ path: `${evidence}/desktop-menu.png` });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    assert(await trigger.evaluate(el => el === document.activeElement), 'Escape did not restore trigger focus');
    results.push('desktop-click-identity-and-Escape-focus');
    await trigger.press('Enter');
    await menu.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent === '账户与空间');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.activeElement?.textContent === '退出登录');
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(() => document.activeElement?.textContent === '账户与空间');
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: '隔离账户页' }).waitFor();
    await menu.waitFor({ state: 'hidden' });
    assert(await page.getByText('个人 / 账户与空间', { exact: true }).count() === 1, 'account header route lost');
    results.push('keyboard-account-route');
    await trigger.focus();
    await trigger.press('Space');
    await menu.waitFor();
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    results.push('Space-key-opens');
    await page.evaluate(() => {
        const a = window.accountMenuHarness.account.value;
        a.user.username = '超长昵称'.repeat(25); a.user.email = `${'long'.repeat(45)}@example.invalid`; a.tenant.name = '超长空间'.repeat(25);
    });
    for (const width of [1440, 375, 320]) {
        await page.setViewportSize({ width, height: 812 });
        await trigger.click(); await menu.waitFor();
        await settlePopup();
        const dimensions = await page.locator('.user-account-menu__panel').evaluate(el => {
            const b = el.getBoundingClientRect();
            return { left: b.left, right: b.right, width: b.width, overflow: el.scrollWidth > el.clientWidth || document.documentElement.scrollWidth > innerWidth };
        });
        assert(!dimensions.overflow && dimensions.left >= 0 && dimensions.right <= width, `${width}: long identity overflow`);
        if (width < 768) {
            assert(await trigger.locator('.user-account-menu__username').isHidden(), 'mobile username not hidden');
            assert(await trigger.locator('.user-account-menu__arrow').isHidden(), 'mobile arrow not hidden');
            assert(await trigger.evaluate(el => el.getBoundingClientRect().width >= 44 && el.getBoundingClientRect().height >= 44), 'mobile touch target too small');
        }
        await page.screenshot({ path: `${evidence}/${width}-long-identity.png` });
        await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' });
        results.push(`${width}-long-identity-without-overflow`);
    }
    await page.getByRole('button', { name: '打开主导航' }).click();
    const nav = page.getByRole('navigation', { name: '主导航' });
    await nav.waitFor();
    assert(await nav.getByRole('link', { name: '账户与空间' }).count() === 0, 'duplicate mobile account entry');
    for (const text of ['知识库', '模型管理', '服务检测', '开发进度']) assert(await nav.getByRole('link', { name: text }).count() === 1, `missing ${text}`);
    await page.keyboard.press('Escape'); await nav.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '打开主导航');
    results.push('mobile-drawer-navigation-and-focus-preserved');
    await page.evaluate(() => { window.accountMenuHarness.account.value = undefined; });
    await trigger.click(); await menu.waitFor();
    await settlePopup();
    assert((await identity.innerText()).trim() === '正在确认账户', 'missing account retained stale identity');
    assert(await trigger.locator('.el-avatar').innerText() === '?', 'neutral avatar absent');
    await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' });
    await page.evaluate(() => {
        window.accountMenuHarness.account.value = { user: { username: '头像测试', email: 'avatar@example.invalid', avatar: 'data:image/png;base64,invalid' }, tenant: { id: 42, name: '测试空间' }, memberships: [{ tenant_id: 9, role: 'owner' }] };
    });
    await page.waitForFunction(() => document.querySelector('.user-account-menu__avatar')?.textContent === '头');
    await trigger.click(); await menu.waitFor();
    assert((await identity.innerText()).includes('空间角色：无有效成员'), 'missing membership fabricated role');
    await page.getByRole('menuitem', { name: '退出登录', exact: true }).click();
    await menu.waitFor({ state: 'hidden' });
    await trigger.click(); await menu.waitFor();
    const busy = page.getByRole('menuitem', { name: '正在退出…' });
    assert(await busy.getAttribute('aria-disabled') === 'true', 'pending logout is not disabled');
    await busy.dispatchEvent('click');
    assert(await page.evaluate(() => window.accountMenuHarness.calls) === 1, 'duplicate logout submitted');
    await page.evaluate(() => window.accountMenuHarness.finish());
    await page.getByRole('menuitem', { name: '退出登录', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    results.push('neutral-identity-avatar-error-role-and-logout-guard');
    assert(forbiddenRequests.length === 0, `forbidden external/API requests: ${forbiddenRequests.join(',')}`);
    assert(failures.length === 0, `browser warnings/errors: ${failures.join(';')}`);
    return { status: 'passed', boundary: 'Actual ProductLayout, UserAccountMenu, Element Plus, styles and memory router; mocked account/session actions, placeholder destination. Not real auth/API E2E.', results, forbiddenRequests, failures };
}
