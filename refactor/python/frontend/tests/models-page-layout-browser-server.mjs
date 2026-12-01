// Owned isolated real-page/layout harness. No application config, .env, API, database or models.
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
const account = ref({ user: { id: 'layout-user', username: '布局测试' }, tenant: { id: 'layout-space' }, memberships: [{ tenant_id: 'layout-space', role: 'owner' }] });
const query = () => ({ isFetching: ref(false), isPending: ref(false), isError: ref(false), isSuccess: ref(true), error: ref(null), refetch() {} });
const state = { account, accountQuery: query(), listQuery: query(), items: ref([]), canCreate: ref(true), canManage: ref(true), isSubmitting: ref(false), submitError: ref(''), needsVerification: ref(false), submit: async () => false, retryList() {}, clearDraftState() {}, refreshAfterCredentialChange: async () => {} };
window.layoutHarness = state;
export const useModels = () => state;
export const useSession = () => ({ signOut() {}, isLoggingOut: ref(false) });
export const useCurrentAccount = () => ({ account });
export const useSessionStore = () => ({ epoch: 1 });`;
const harness = `import { createApp, h } from 'vue';
import { createRouter, createMemoryHistory, RouterView } from 'vue-router';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import '/src/style.css';
import ProductLayout from '/src/layouts/ProductLayout.vue';
import Models from '/src/views/models/index.vue';
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: ProductLayout, children: [{ path: 'models', component: Models }] }, { path: '/:pathMatch(.*)*', component: { render: () => null } }] });
await router.push('/models');
await router.isReady();
createApp({ render: () => h(RouterView) }).use(router).use(ElementPlus).mount('#app');`;
const server = await createServer({ root, configFile: false, envDir: resolve(temporary, 'empty-env'),
    cacheDir: resolve(temporary, 'vite-cache'),
    plugins: [{ name: 'layout-mocks', enforce: 'pre',
        resolveId(id, importer) {
            if (id === '/__layout.js') return '\0layout-entry';
            if (importer?.split('?')[0].endsWith('/src/views/models/index.vue') && /\/components\/(CreateModelDialog|ModelCredentialsDialog)\.vue$/.test(id)) return '\0layout-dialog';
            if (importer && /\/(hooks\/(useModels|useSession)|stores\/session)$/.test(id)) return '\0layout-state';
        },
        load(id) {
            if (id === '\0layout-entry') return harness;
            if (id === '\0layout-state') return mock;
            if (id === '\0layout-dialog') return 'export default { inheritAttrs: false, render: () => null }';
        },
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                if (req.url === '/__layout') {
                    res.setHeader('Content-Type', 'text/html');
                    res.end('<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Isolated model page layout</title><div id="app"></div><script type="module" src="/__layout.js"></script></html>');
                } else if (req.url === '/favicon.ico') { res.statusCode = 204; res.end(); }
                else if (req.url?.startsWith('/api/')) { res.statusCode = 500; res.end('API forbidden in layout harness'); }
                else next();
            });
        },
    }, vue(), tailwindcss()],
    server: { host: '127.0.0.1', port: 0 }, logLevel: 'warn',
});
await server.listen();
const owned = { pid: process.pid, url: `http://127.0.0.1:${server.httpServer.address().port}/__layout`,
    boundary: 'Real Models page, ProductLayout, AppContent, AppPageHeader, ModelList, Element Plus and styles. Mock useModels/useSession/session store and closed dialogs; layout evidence only.' };
await writeFile(resolve(temporary, 'owned-server.json'), JSON.stringify(owned, null, 2));
console.log(JSON.stringify(owned));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { await server.close(); process.exit(0); });
