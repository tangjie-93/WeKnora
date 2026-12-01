// Real layout/menu + Element Plus, isolated session and in-memory routes; no app config/env/API.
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
const mock = `import { ref } from 'vue';
const account = ref({ user: { username: '隔离测试用户', email: 'menu@example.invalid', avatar: null, is_system_admin: true }, tenant: { id: 42, name: '测试空间' }, memberships: [{ tenant_id: 9, role: 'owner' }, { tenant_id: 42, role: 'member' }] });
const isLoggingOut = ref(false);
let release;
const state = { account, isLoggingOut, calls: 0, finish: () => release?.() };
window.accountMenuHarness = state;
export const useCurrentAccount = () => ({ account });
export const useSession = () => ({ isLoggingOut, async signOut() { state.calls++; await new Promise(resolve => { release = resolve; }); } });`;
const harness = `import { createApp, h } from 'vue';
import { createRouter, createMemoryHistory, RouterView } from 'vue-router';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import '/src/style.css';
import ProductLayout from '/src/layouts/ProductLayout.vue';
const routes = ['knowledge-bases', 'models', 'account', 'workbench/health', 'workbench/progress'].map(path => ({ path, component: { render: () => h('h1', path === 'account' ? '隔离账户页' : '隔离业务页') } }));
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: ProductLayout, children: routes }] });
await router.push('/knowledge-bases'); await router.isReady();
createApp({ render: () => h(RouterView) }).use(router).use(ElementPlus).mount('#app');`;
const server = await createServer({ root, configFile: false, envDir: resolve(temporary, 'empty-env'), cacheDir: resolve(temporary, 'vite-cache'),
    plugins: [{ name: 'account-menu-isolation', enforce: 'pre',
        resolveId(id, importer) {
            if (id === '/__account-menu.js') return '\0account-menu-entry';
            if (importer && /\/hooks\/useSession$/.test(id)) return '\0account-menu-session';
        },
        load(id) {
            if (id === '\0account-menu-entry') return harness;
            if (id === '\0account-menu-session') return mock;
        },
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                if (req.url === '/__account-menu') {
                    res.setHeader('Content-Type', 'text/html');
                    res.end('<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Isolated account menu</title><div id="app"></div><script type="module" src="/__account-menu.js"></script></html>');
                } else if (req.url === '/favicon.ico') { res.statusCode = 204; res.end(); }
                else if (req.url?.startsWith('/api/')) { res.statusCode = 500; res.end('API forbidden'); }
                else next();
            });
        },
    }, vue(), tailwindcss()], server: { host: '127.0.0.1', port: 0 }, logLevel: 'warn',
});
await server.listen();
const owned = { pid: process.pid, url: `http://127.0.0.1:${server.httpServer.address().port}/__account-menu` };
await writeFile(resolve(temporary, 'owned-server.json'), JSON.stringify(owned, null, 2));
console.log(JSON.stringify(owned));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { await server.close(); process.exit(0); });
