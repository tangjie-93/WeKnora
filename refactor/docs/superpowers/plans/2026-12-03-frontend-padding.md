# Frontend Padding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修正账户与空间、开发进度页面留白不足，并验证桌面与手机实际内边距。

**Architecture:** 由 AppContent 管理公共页面边界，由账户页和进度页管理各自卡片内边距。工作台外层卡片选择器只匹配直接正文，不再穿透内部卡片。不改业务逻辑、配色或已有页面结构。

**Tech Stack:** Vue 3、scoped Less、Element Plus、Vite、node:test、Vue SFC compiler、浏览器计算样式。

---

## 已批准设计与边界

设计：`docs/superpowers/specs/2026-12-03-frontend-padding-design.md`。

- 桌面页面和卡片正文 padding `24px`；宽度 <= `767px` 时 `16px`。
- 桌面卡片标题 padding `16px 24px`；窄屏 `16px`。
- 主要区块间距 `20px`；头像与文字间距 `16px`。
- 未登录工作台沿用 AuthLayout 的外侧页面布局，只调整工作台外层卡片及内部进度页；不改变登录、注册页面边界。
- 共享 AppContent 的修改会影响知识库和模型页面的外边界，需回归，不修改其局部组件。
- 不运行默认 Vite 配置，它会读取工程 `.env`。不连接真实 API、数据库或模型。
- 未获用户要求不提交或推送 Git。下述任务完成后保留工作区改动，提交步骤仅在用户明确要求时执行。

## 文件职责

修改四个生产文件：

1. `python/frontend/src/components/layout/AppContent.vue`：公共页面 padding。
2. `python/frontend/src/views/account/index.vue`：账户卡片、欢迎区、区块间距。
3. `python/frontend/src/views/progress/index.vue`：进度卡片、列间距、边界区间距。
4. `python/frontend/src/layouts/WorkbenchLayout.vue`：仅外层卡片正文 padding。

新增三个验证文件：

- `python/frontend/tests/frontend-padding.test.mjs`：编译 scoped Less 后断言样式合同。
- `python/frontend/tests/frontend-padding-browser-server.mjs`：真实账户页、进度页和布局，隔离会话与账户数据。
- `python/frontend/tests/frontend-padding-browser.js`：浏览器计算样式断言与截图。

沿用 `account-page-spacing.test.mjs`，保留说明折叠区原有左右 `16px` 的合同。不要扩大选择器影响全站 `.el-card`。

## Task 1: 先建立样式回归测试

**Files:** Create `python/frontend/tests/frontend-padding.test.mjs`.

- [ ] **Step 1: 写入以下测试。** 工作目录为 `python/frontend`。

```js
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';

async function styles(relative) {
    const filename = new URL(`../src/${relative}`, import.meta.url);
    const source = await readFile(filename, 'utf8');
    const { descriptor, errors } = parse(source, { filename: filename.pathname });
    assert.deepEqual(errors, []);
    assert.equal(descriptor.styles[0].scoped, true);
    const result = await compileStyleAsync({
        source: descriptor.styles[0].content,
        filename: filename.pathname,
        id: 'data-v-padding', scoped: true, preprocessLang: 'less',
    });
    assert.deepEqual(result.errors, []);
    return { css: result.code, template: descriptor.template.content };
}
const content = await styles('components/layout/AppContent.vue');
const account = await styles('views/account/index.vue');
const progress = await styles('views/progress/index.vue');
const workbench = await styles('layouts/WorkbenchLayout.vue');

function expectRule(css, selector, declaration) {
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)];
    assert.ok(rules.some(([, selectors, body]) =>
        selectors.split(',').some(value => value.trim() === selector) && declaration.test(body)),
    `Missing ${selector}: ${declaration}`);
}

test('shared page uses desktop 24px and mobile 16px padding', () => {
    expectRule(content.css, '.app-content[data-v-padding]', /padding:\s*24px/);
    assert.match(content.css, /@media\s*\(max-width:\s*767px\)/);
    expectRule(content.css, '.app-content[data-v-padding]', /padding:\s*16px/);
});
test('account uses explicit card padding and relaxed section spacing', () => {
    expectRule(account.css, '.account-page[data-v-padding] .el-card__header', /padding:\s*16px 24px/);
    expectRule(account.css, '.account-page[data-v-padding] .el-card__body', /padding:\s*24px/);
    expectRule(account.css, '.account-page[data-v-padding] .el-card__body', /padding:\s*16px/);
    expectRule(account.css, '.account-page__welcome[data-v-padding]', /gap:\s*16px/);
    expectRule(account.css, '.account-page__welcome[data-v-padding]', /margin-bottom:\s*20px/);
    expectRule(account.css, '.account-page__grid[data-v-padding]', /row-gap:\s*20px/);
    assert.match(account.template, /class="account-page__grid" :gutter="20"/);
});
test('progress controls its cards and section gaps', () => {
    expectRule(progress.css, '.progress-page[data-v-padding] .el-card__body', /padding:\s*24px/);
    expectRule(progress.css, '.progress-page[data-v-padding] .el-card__body', /padding:\s*16px/);
    expectRule(progress.css, '.progress-page[data-v-padding] .el-card__header', /padding:\s*16px 24px/);
    expectRule(progress.css, '.progress-page__columns[data-v-padding]', /margin-block:\s*20px/);
    assert.match(progress.template, /class="progress-page__columns" :gutter="20"/);
});
test('workbench padding is restricted to its own direct card body', () => {
    expectRule(workbench.css, '.workbench-layout__card[data-v-padding] > .el-card__body', /padding:\s*24px/);
    expectRule(workbench.css, '.workbench-layout__card[data-v-padding] > .el-card__body', /padding:\s*16px/);
    assert.doesNotMatch(workbench.css, /\.workbench-layout\[data-v-padding\]\s+\.el-card__body\s*\{/);
});
```

- [ ] **Step 2: 执行红灯测试。**

```bash
node --test tests/frontend-padding.test.mjs
```

预期：四个测试因旧间距或选择器不符合新合同失败；不能把编译器或依赖错误当成有效红灯。

## Task 2: 修改四处布局样式

**Files:** 四个生产文件，沿用 Task 1 测试和已有账户间距测试。

- [ ] **Step 1: AppContent 的 padding 从 `18px` 改为以下规则。** 保留其余属性。

```less
padding: 24px;
@media (max-width: 767px) {
    padding: 16px;
}
```

- [ ] **Step 2: 修改账户页。** 将模板 `account-page__grid` 的 `:gutter="12"` 改为 `:gutter="20"`。将现有欢迎区 gap 改为 `16px`、margin-bottom 改为 `20px`；grid 的 row-gap、margin-bottom，以及 boundary、knowledge-link 的 margin-bottom 都改为 `20px`。保留欢迎区 flex、头像和原有样式。在 `.account-page` 内增加以下规则，并以这里的卡片规则替换原来的 `14px` / `10px 14px` 规则：

```less
& > .app-page-header { margin-bottom: 20px; }
&__welcome > div { min-width: 0; }
& :deep(.el-card__header) { padding: 16px 24px; }
& :deep(.el-card__body) { padding: 24px; }
@media (max-width: 767px) {
    & :deep(.el-card__header),
    & :deep(.el-card__body) { padding: 16px; }
}
```

不修改 `.account-page__details` 的左右 `16px` 及 Element Plus 箭头位置。

- [ ] **Step 3: 修改进度页。** 模板 `progress-page__columns` 的 `:gutter="12"` 改为 `:gutter="20"`。删除两处旧正文 `padding: 14px` 规则，用以下规则替换；其他时间线、换行、字号规则保留：

```less
& > .app-page-header { margin-bottom: 20px; }
&__columns { row-gap: 20px; margin-block: 20px; }
& :deep(.el-card__header) { padding: 16px 24px; }
& :deep(.el-card__body) { padding: 24px; }
@media (max-width: 767px) {
    & :deep(.el-card__header),
    & :deep(.el-card__body) { padding: 16px; }
}
```

- [ ] **Step 4: 修改工作台。** 在 `.workbench-layout` 内，把旧 card 间距及宽泛 deep 规则替换为：

```less
& > .app-page-header { margin-bottom: 20px; }
&__card {
    margin-top: 20px;
    & > :deep(.el-card__body) { padding: 24px; }
}
@media (max-width: 767px) {
    &__card > :deep(.el-card__body) { padding: 16px; }
}
```

- [ ] **Step 5: 验证绿灯、原合同和类型。**

```bash
node --test tests/frontend-padding.test.mjs tests/account-page-spacing.test.mjs tests/health-panel-spacing.test.mjs
pnpm exec vue-tsc --noEmit
node tests/knowledge-edit-build.mjs
```

预期：新四项测试及原有账户、健康面板测试通过；类型检查退出 `0`；隔离构建成功。复用 build 文件是使用它的隔离构建机制，不代表本轮修改知识库编辑。

## Task 3: 用真实页面隔离验证浏览器布局

**Files:** Create `python/frontend/tests/frontend-padding-browser-server.mjs` and `python/frontend/tests/frontend-padding-browser.js`.

- [ ] **Step 1: 新建隔离服务。** 与现有 `user-account-dropdown-browser-server.mjs` 同模式，但不改旧文件。写入以下完整服务：

```js
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
const root = fileURLToPath(new URL('..', import.meta.url));
const temporary = process.argv[2];
if (!temporary) throw new Error('Pass an owned temporary directory');
await mkdir(resolve(temporary, 'empty-env'), { recursive: true });
const state = `import { ref, reactive } from 'vue';
const account = ref({ user: { id: '11111111-1111-4111-8111-111111111111', username: 'padding-layout-user', email: 'padding@example.invalid', is_active: true, avatar: null, created_at: '2026-12-03T00:00:00Z' }, tenant: { id: 1, name: 'Padding Workspace', status: 'active', created_at: '2026-12-03T00:00:00Z' }, memberships: [{ tenant_id: 1, role: 'owner' }] });
const query = { isPending: ref(false), isFetching: ref(false), isError: ref(false), error: ref(null), refetch() {} };
const session = reactive({ accessToken: 'synthetic-layout-only', pendingLogout: false });
window.paddingState = { account, query, session };
export const useCurrentAccount = () => ({ account, query });
export const useSession = () => ({ isLoggingOut: ref(false), signOut: async () => {} });
export const useSessionStore = () => session;`;
const entry = `import { createApp, h } from 'vue';
import { createRouter, createMemoryHistory, RouterView } from 'vue-router';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import '/src/style.css';
import ProductLayout from '/src/layouts/ProductLayout.vue';
import WorkbenchLayout from '/src/layouts/WorkbenchLayout.vue';
import Account from '/src/views/account/index.vue';
import Progress from '/src/views/progress/index.vue';
const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/', component: ProductLayout, children: [{ path: 'account', component: Account }] },
    { path: '/workbench', component: WorkbenchLayout, children: [{ path: 'progress', component: Progress }] },
    { path: '/:pathMatch(.*)*', component: { render: () => h('p', 'Layout route only') } },
] });
window.paddingRouter = router;
await router.push('/account'); await router.isReady();
createApp({ render: () => h(RouterView) }).use(router).use(ElementPlus).mount('#app');`;
const server = await createServer({ root, configFile: false,
    envDir: resolve(temporary, 'empty-env'), cacheDir: resolve(temporary, 'vite-cache'),
    plugins: [{ name: 'padding-layout-isolation', enforce: 'pre',
        resolveId(id, importer) {
            if (id === '/__padding.js') return '\0padding-entry';
            if (importer && /\/(hooks\/useSession|stores\/session)$/.test(id)) return '\0padding-state';
            if (importer?.split('?')[0].endsWith('/src/views/account/index.vue') && id === '../../api/client') return '\0padding-client';
        },
        load(id) {
            if (id === '\0padding-entry') return entry;
            if (id === '\0padding-state') return state;
            if (id === '\0padding-client') return 'export class ApiError extends Error {} export const errorMessage = () => "Synthetic layout error";';
        },
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                if (req.url === '/__padding') {
                    res.setHeader('Content-Type', 'text/html');
                    res.end('<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Padding layout isolation</title><div id="app"></div><script type="module" src="/__padding.js"></script></html>');
                } else if (req.url === '/favicon.ico') { res.statusCode = 204; res.end(); }
                else if (req.url?.startsWith('/api/')) { res.statusCode = 500; res.end('API forbidden'); }
                else next();
            });
        },
    }, vue(), tailwindcss()], server: { host: '127.0.0.1', port: 0 }, logLevel: 'warn',
});
await server.listen();
const owned = { pid: process.pid, url: `http://127.0.0.1:${server.httpServer.address().port}/__padding` };
await writeFile(resolve(temporary, 'owned-server.json'), JSON.stringify(owned, null, 2));
console.log(JSON.stringify(owned));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { await server.close(); process.exit(0); });
```

- [ ] **Step 2: 新建浏览器脚本。** 这是现有仓库风格的 `async (page) => ...` 浏览器工具脚本，不可用 Node 直接执行。截图路径相对浏览器工具工作目录；开始前确认该目录可写。

```js
async (page) => {
    const assert = (ok, label) => { if (!ok) throw new Error(label); };
    const errors = [], api = [], results = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) api.push(request.url()); });
    await page.locator('.account-page').waitFor();
    for (const width of [1200, 375]) {
        await page.setViewportSize({ width, height: 900 });
        for (const scenario of ['account', 'progress', 'anonymous-progress']) {
            await page.evaluate(async scenario => {
                window.paddingState.session.accessToken = scenario === 'anonymous-progress' ? '' : 'synthetic-layout-only';
                await window.paddingRouter.push(scenario === 'account' ? '/account' : '/workbench/progress');
            }, scenario);
            const selector = scenario === 'account' ? '.account-page' : '.progress-page';
            await page.locator(selector).waitFor();
            const m = await page.evaluate(selector => {
                const leaf = document.querySelector(selector);
                const padding = el => {
                    const s = getComputedStyle(el);
                    return [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
                };
                const scroll = document.querySelector('.el-scrollbar__wrap');
                const app = document.querySelector('.app-content');
                const outer = document.querySelector('.workbench-layout__card > .el-card__body');
                const welcome = document.querySelector('.account-page__welcome');
                return { bodies: [...leaf.querySelectorAll('.el-card__body')].map(padding),
                    headers: [...leaf.querySelectorAll('.el-card__header')].map(padding),
                    app: app ? padding(app) : null, outer: outer ? padding(outer) : null,
                    headerGap: getComputedStyle(leaf.querySelector('.app-page-header')).marginBottom,
                    welcomeGap: welcome ? getComputedStyle(welcome).gap : null,
                    overflow: document.documentElement.scrollWidth > innerWidth || scroll.scrollWidth > scroll.clientWidth + 1 };
            }, selector);
            const inset = width === 375 ? '16px' : '24px';
            assert(m.bodies.length > 0 && m.bodies.every(p => p.every(v => v === inset)), `${scenario}/${width}: body padding`);
            assert(m.headers.every(p => p[0] === '16px' && p[2] === '16px' && p[1] === inset && p[3] === inset), `${scenario}/${width}: header padding`);
            assert(!m.app || m.app.every(v => v === inset), `${scenario}/${width}: page padding`);
            assert(!m.outer || m.outer.every(v => v === inset), `${scenario}/${width}: outer card padding`);
            assert(m.headerGap === '20px', `${scenario}/${width}: section spacing`);
            assert(m.welcomeGap === null || m.welcomeGap === '16px', `${scenario}/${width}: avatar spacing`);
            assert(!m.overflow, `${scenario}/${width}: horizontal overflow`);
            await page.screenshot({ path: `frontend-padding-${scenario}-${width}.png`, fullPage: true });
            results.push({ scenario, width, ...m });
        }
    }
    assert(errors.length === 0, errors.join('; '));
    assert(api.length === 0, 'Unexpected API requests');
    return { results, errors, api, boundary: 'Real page/layout/styles, synthetic session/account; no backend validation.' };
}
```

- [ ] **Step 3: 启动隔离服务。** 在执行工具中分别运行下述命令；第一条返回的目录需作为第二条的实参，不能依赖跨工具 shell 变量。

```bash
mktemp -d /tmp/weknora-padding.XXXXXX
```

然后运行 `node tests/frontend-padding-browser-server.mjs`，追加第一条实际返回的目录作为唯一参数，后台启动。读取其实际输出 URL；浏览器仅访问这个自有地址。

本次规划环境已确认 `playwright-cli` 不在 PATH。执行时先检查是否有现成浏览器工具；有则打开服务 URL、将 Step 2 脚本交给接收 `page` 的运行工具。若仍无浏览器工具，记录截图验证受阻，不擅自下载或安装，不宣称浏览器通过。可提供自有 URL 供用户打开，或请求许可安装浏览器工具。

- [ ] **Step 4: 增补人工/交互验收。** 通过浏览器 evaluate 把 `window.paddingState.account.value.user.username` 设为 `'长用户名'.repeat(15)`，email 设为 `'long'.repeat(30) + '@example.invalid'`，再次访问 `/account`，确认 `375px` 下无横向溢出。把 `window.paddingState.query.isError.value` 设为 `true` 验证重试区仍显示，恢复后把 `isPending.value` 设为 `true` 验证骨架屏；之后恢复两者为 false。通过 Tab 确认账户入口与折叠说明可聚焦。所有合成状态只存在于隔离服务。

- [ ] **Step 5: 回归公共边界。** 使用现有 `tests/models-page-layout-browser-server.mjs`、`tests/knowledge-header-layout-browser-server.mjs` 分别启动自有隔离服务，在 `1200px`、`375px` 检查 `.app-content` padding 为 `24px` / `16px`、原控件可见且无横向溢出。不要将布局验证称为 API 或账户验证。仅关闭本轮启动的服务；可用其启动任务 ID 停止，不扫描或停止未知监听者。

## Task 4: 完整回归与交付

**Files:** 全部本轮改动；新增 `docs/superpowers/plans/2026-12-03-frontend-padding-verification.md` 记录实际结果。

- [ ] **Step 1: 在 `python/frontend` 执行全量 Node 测试。**

```bash
node --test tests/*.test.mjs
```

预期退出 `0`。如失败，区分新回归和既有问题，保留实际失败信息，不改业务来绕过失败。

- [ ] **Step 2: 在仓库根检查差异。**

```bash
git diff --check
git diff --stat
git status --short
```

检查四个生产文件只变更间距、gutter、局部选择器和防止文字挤压的 min-width。不得改动配色、接口、认证、进度记录正文或依赖。新文件内容单独检查，`git diff` 不会显示未跟踪文件正文。

- [ ] **Step 3: 记录实际证据。** 验证说明中列出每个执行命令、退出码、浏览器六种场景的计算值、截图路径、长内容与状态检查结果、模型/知识库回归结果及模拟边界；没有运行的项明确写 `not-run` 和具体原因。

- [ ] **Step 4: 向用户交付。** 说明已修正哪些间距，列出实际测试结果和可打开截图。若浏览器受阻直说，不能以静态测试冒充截图验收。不自动提交 Git。

## 计划自审

已覆盖设计的公共边界、账户页、进度页、未登录工作台、响应式、长内容、错误/加载状态、局部样式作用域和隔离验证要求。未登录 AuthLayout 的外侧 padding 保持不变，避免影响无关登录/注册页面。静态测试只验证编译规则，最终级联与布局通过浏览器验收，缺少浏览器工具时保留为未验证。
