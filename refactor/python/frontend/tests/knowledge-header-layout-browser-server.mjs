// Isolated real-page layout harness. No application config, .env, API or user data.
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
const account = ref({ user: { id: 'layout-user', username: '布局测试' }, tenant: { id: 'layout-space' } });
const query = () => ({ isFetching: ref(false), isPending: ref(false), isError: ref(false), error: ref(null), refetch() {} });
const state = { account, accountQuery: query(), listQuery: query(), items: ref([]), canCreate: ref(true), creator: ref('all'), isSubmitting: ref(false), submitError: ref(''), submit: async () => false, refreshCalls: 0, clearCalls: 0, retryList() { state.refreshCalls++; }, clearDraftState() { state.clearCalls++; } };
window.layoutHarness = state;
export const useKnowledgeBases = () => state;
export const useSession = () => ({ signOut() {}, isLoggingOut: ref(false) });
export const useCurrentAccount = () => ({ account });`;
const harness = `import { createApp, h } from 'vue';
import { createRouter, createMemoryHistory, RouterView } from 'vue-router';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import '/src/style.css';
import ProductLayout from '/src/layouts/ProductLayout.vue';
import Knowledge from '/src/views/knowledge/index.vue';
const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: ProductLayout, children: [{ path: 'knowledge-bases', name: 'knowledge-bases', component: Knowledge }, { path: 'knowledge-bases/:id', name: 'knowledge-base-detail', component: { render: () => null } }] }, { path: '/:pathMatch(.*)*', component: { render: () => null } }] });
window.layoutRouter = router;
await router.push('/knowledge-bases');
await router.isReady();
createApp({ render: () => h(RouterView) }).use(router).use(ElementPlus).mount('#app');`;
const server = await createServer({ root, configFile: false, envDir: resolve(temporary, 'empty-env'),
    cacheDir: resolve(temporary, 'vite-cache'),
    plugins: [{ name: 'knowledge-layout-mocks', enforce: 'pre',
        resolveId(id, importer) {
            if (id === '/__layout.js') return '\0layout-entry';
            if (importer?.split('?')[0].endsWith('/src/views/knowledge/index.vue') && /\/components\/(CreateKnowledgeBaseDialog|KnowledgeOperationFlow)\.vue$/.test(id)) return '\0layout-component';
            if (importer && /\/hooks\/(useKnowledgeBases|useSession)$/.test(id)) return '\0layout-state';
            if (importer?.split('?')[0].endsWith('/src/views/knowledge/index.vue') && id === '../../api/client') return '\0layout-client';
        },
        load(id) {
            if (id === '\0layout-entry') return harness;
            if (id === '\0layout-state') return mock;
            if (id === '\0layout-component') return 'export default { inheritAttrs: false, render: () => null }';
            if (id === '\0layout-client') return 'export const errorMessage = () => "隔离账户验证错误";';
        },
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                if (req.url === '/__layout') {
                    res.setHeader('Content-Type', 'text/html');
                    res.end('<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Isolated knowledge header layout</title><div id="app"></div><script type="module" src="/__layout.js"></script></html>');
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
    boundary: 'Real Knowledge page/script, ProductLayout/AppContent/AppPageHeader, Element Plus and styles. Mock useKnowledgeBases/useSession, API error formatter, create dialog and operation flow. Layout/handler evidence only; not backend/auth/CRUD or flow rendering.' };
await writeFile(resolve(temporary, 'owned-server.json'), JSON.stringify(owned, null, 2));
console.log(JSON.stringify(owned));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, async () => { await server.close(); process.exit(0); });
