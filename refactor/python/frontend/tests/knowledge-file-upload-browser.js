async (page, phase = 'upload') => {
    const base = new URL(page.url()).origin;
    const context = page.context();
    const editor = 'owned-upload-editor@example.com';
    const viewer = 'owned-upload-viewer@example.com';
    const title = '首份文本浏览器验收';
    const filename = '采购"规则%22.md';
    const original = Buffer.from('﻿采购规则\r\n保留原文\t\r\n');
    const stateKey = 'owned-browser-upload-case';
    const observations = { phase, statuses: [], diagnostics: [], external: [], passed: [] };
    const assert = (value, message) => { if (!value) throw Error(message); };
    const errors = error => observations.diagnostics.push(['pageerror', error.message]);
    const consoleMessage = message => {
        if (['warning', 'error'].includes(message.type())) observations.diagnostics.push([message.type(), message.text()]);
    };
    const track = request => {
        if (request.url().startsWith(base + '/api/v1/')) observations.statuses.push({
            method: request.method(), path: new URL(request.url()).pathname,
        });
    };
    const onlyOwned = async route => {
        const url = new URL(route.request().url());
        if (['http:', 'https:'].includes(url.protocol) && url.origin !== base) {
            observations.external.push(url.origin);
            await route.abort();
        } else await route.continue();
    };
    const expectedPath = (id, suffix = '') => `/api/v1/knowledge-bases/${id}${suffix}`;
    const responseFor = (tab, path, method = 'GET') => tab.waitForResponse(response =>
        new URL(response.url()).pathname === path && response.request().method() === method);
    const register = async (email, password) => {
        const response = await page.request.post(`${base}/api/v1/auth/register`, {
            data: { username: email === editor ? 'Owned Editor' : 'Owned Viewer', email, password },
        });
        assert(response.status() === 201, 'isolated account registration failed');
    };
    const login = async (tab, email, password) => {
        await tab.goto(`${base}/#/login`);
        await tab.getByLabel('邮箱', { exact: true }).fill(email);
        await tab.getByLabel('密码', { exact: true }).fill(password);
        const account = responseFor(tab, '/api/v1/auth/me');
        await tab.getByRole('button', { name: '登录', exact: true }).click();
        await tab.waitForURL('**/#/account');
        return (await (await account).json()).data;
    };
    const choose = async () => {
        await page.getByLabel(/上传文本原件/).setInputFiles({ name: filename, mimeType: 'text/markdown', buffer: original });
        await page.getByRole('button', { name: '上传原件', exact: true }).click();
    };
    const download = async doc => {
        const pending = responseFor(page, `/api/v1/knowledge/${doc}/download`);
        const saving = page.waitForEvent('download');
        await page.getByRole('button', { name: '下载原件', exact: true }).click();
        const response = await pending;
        assert(response.status() === 200 && (await response.allHeaders())['x-content-type-options'] === 'nosniff', 'binary contract');
        const artifact = await saving;
        // Chromium can sanitize forbidden characters in its suggested filesystem name.
        assert([filename, filename.replace('"', '_')].includes(artifact.suggestedFilename()),
            `unexpected Chromium attachment suggestion: ${artifact.suggestedFilename()}`);
        assert((await response.allHeaders())['content-disposition'].endsWith(encodeURIComponent(filename)),
            'server attachment name changed');
        const chunks = [];
        for await (const chunk of await artifact.createReadStream()) chunks.push(chunk);
        assert(Buffer.concat(chunks).equals(original), 'saved original bytes changed');
        await artifact.delete();
    };
    const roleName = '重新验证并读取文档';
    const denied = { status: 404, contentType: 'application/json', headers: { 'Cache-Control': 'no-store' },
        body: JSON.stringify({ success: false, error: { code: 1003, message: 'Knowledge resource not found', details: null } }) };
    await context.route('**/*', onlyOwned);
    page.on('request', track);
    page.on('console', consoleMessage);
    page.on('pageerror', errors);
    try {
        if (phase === 'upload') {
            const password = await page.evaluate(() => crypto.randomUUID().slice(0, 22) + 'Ab8');
            await register(editor, password);
            await register(viewer, password);
            await login(page, editor, password);
            await page.getByRole('link', { name: '进入知识库', exact: true }).click();
            await page.getByRole('button', { name: '创建知识库', exact: true }).click();
            const dialog = page.getByRole('dialog');
            await dialog.getByLabel('名称', { exact: false }).fill(title);
            const creating = responseFor(page, '/api/v1/knowledge-bases/create', 'POST');
            await dialog.getByRole('button', { name: '创建知识库', exact: true }).click();
            const created = await creating;
            assert(created.status() === 201, 'create library HTTP');
            const { id } = (await created.json()).data;
            await page.getByRole('link', { name: new RegExp(title) }).click();
            await page.getByText('当前没有文档', { exact: true }).waitFor();
            await page.setViewportSize({ width: 390, height: 844 });
            const list = expectedPath(id, '/knowledge');
            const upload = list + '/file';
            const writing = responseFor(page, upload, 'POST');
            const listing = responseFor(page, list);
            const detail = responseFor(page, expectedPath(id));
            await choose();
            const written = await writing;
            assert(written.status() === 200, 'upload HTTP');
            const body = written.request().postData();
            assert(body.includes('filename="upload.txt"') && body.includes('name="fileName"'), 'multipart wire names');
            const document = (await written.json()).data;
            assert(document.file_name === filename && document.parse_status === 'unprocessed' &&
                document.enable_status === 'disabled' && document.file_size === original.length, 'stored document projection');
            assert((await (await listing).json()).data[0].id === document.id, 'list did not read stored document ID');
            const counts = (await (await detail).json()).data;
            assert(counts.knowledge_count === 1 && counts.processing_count === 0 && counts.chunk_count === 0, 'statistics');
            await page.getByText('原件已保存，尚未解析。', { exact: true }).waitFor();
            await page.getByText(filename, { exact: true }).waitFor();
            assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile horizontal overflow');
            await download(document.id);
            observations.passed.push('real mobile upload, list, stats and saved bytes');
            const duplicate = responseFor(page, upload, 'POST');
            await choose();
            const conflict = await duplicate;
            assert(conflict.status() === 409 && (await conflict.json()).code === 'duplicate_file', 'real deduplication');
            await page.getByText(/已有相同内容和文件类型/).waitFor();
            observations.passed.push('real duplicate');
            const marker = await page.request.get(`${base}/owned-marker.txt`);
            assert(marker.ok() && (await marker.text()) === 'weknora-owned-browser-control\n', 'public marker control');
            await page.evaluate(({ key, state }) => sessionStorage.setItem(key, JSON.stringify(state)), {
                key: stateKey, state: { id, doc: document.id, password },
            });
        } else {
            const { id, doc, password } = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), stateKey);
            const list = expectedPath(id, '/knowledge');
            const upload = list + '/file';
            await page.reload();
            await page.getByText(filename, { exact: true }).waitFor();
            await download(doc);
            observations.passed.push('reload after owned backend process restart, same bytes/name');
            const failWrite = route => route.fulfill({ ...denied, status: 500,
                body: JSON.stringify({ success: false, error: { code: 1007, message: 'Knowledge storage failure', details: null } }) });
            await page.route(`**${upload}`, failWrite);
            await choose();
            await page.getByText(/上传结果未确认/).waitFor();
            await page.unroute(`**${upload}`, failWrite);
            const failList = route => route.fulfill(denied);
            await page.route(`**${list}?*`, failList);
            await page.getByRole('button', { name: '刷新文档列表', exact: true }).click();
            const recover = page.getByRole('button', { name: roleName, exact: true });
            await recover.waitFor();
            assert(await page.getByText(filename, { exact: true }).count() === 0, 'stale document visible on denial');
            assert(await page.getByRole('heading', { name: title, exact: true }).count() === 0, 'stale detail visible on denial');
            await page.unroute(`**${list}?*`, failList);
            let release;
            const gate = new Promise(resolve => { release = resolve; });
            let arrived;
            const listStarted = new Promise(resolve => { arrived = resolve; });
            const delay = async route => { arrived(); await gate; await route.continue(); };
            await page.route(`**${list}?*`, delay);
            const start = observations.statuses.length;
            try {
                await recover.click();
                await Promise.race([listStarted, page.waitForTimeout(5000).then(() => { throw Error('readback list not started'); })]);
                assert(await recover.isVisible(), 'recovery ended before fresh list');
                assert(await page.getByText(filename, { exact: true }).count() === 0, 'stale document during recovery');
            } finally { release(); }
            await page.getByText(filename, { exact: true }).waitFor();
            await page.unroute(`**${list}?*`, delay);
            await page.getByText(/上传结果未确认/).waitFor();
            assert(await page.getByRole('button', { name: '上传原件', exact: true }).count() === 0, 'unknown lock released');
            const recovery = observations.statuses.slice(start).filter(request =>
                ['/api/v1/auth/me', expectedPath(id), list, upload].includes(request.path));
            assert(recovery.some(r => r.path === '/api/v1/auth/me') && recovery.some(r => r.path === expectedPath(id)) &&
                recovery.filter(r => r.path === list).length === 1 && recovery.every(r => r.method === 'GET'), 'recovery was not read-only');
            observations.passed.push('controlled CR-002 denial, delayed read-only recovery, sticky unknown lock');
            const readContext = await context.browser().newContext();
            await readContext.route('**/*', onlyOwned);
            try {
                const member = await readContext.newPage();
                const identity = await login(member, viewer, password);
                await member.goto(`${base}/#/knowledge-bases/${id}`);
                assert(identity.memberships.some(member => member.role === 'viewer'), 'real viewer not authorized as viewer');
                await member.getByText(filename, { exact: true }).waitFor();
                assert(await member.getByRole('button', { name: '上传原件', exact: true }).count() === 0, 'viewer upload visible');
                assert(await member.getByRole('button', { name: '下载原件', exact: true }).count() === 0, 'viewer download visible');
            } finally { await readContext.close(); }
            observations.passed.push('real second account with viewer membership reads metadata only');
            await page.evaluate(key => sessionStorage.removeItem(key), stateKey);
        }
        assert(observations.external.length === 0, 'unexpected external browser requests');
        assert(!observations.statuses.some(({ path }) => /\/initialization\//.test(path)), 'unexpected model invocation');
        assert(!observations.diagnostics.some(([kind]) => kind === 'pageerror'), 'uncaught page error');
        return { phase, passed: observations.passed, diagnostics: observations.diagnostics, external: observations.external };
    } finally {
        await context.unroute('**/*', onlyOwned);
        page.off('request', track);
        page.off('console', consoleMessage);
        page.off('pageerror', errors);
    }
}
