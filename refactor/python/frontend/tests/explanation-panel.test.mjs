// Follow the existing node:test runner; compile the actual SFC without adding dependencies.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse, compileScript, compileStyleAsync } from 'vue/compiler-sfc';
import ts from 'typescript';

const componentURL = new URL('../src/components/layout/AppExplanationPanel.vue', import.meta.url);
const source = await readFile(componentURL, 'utf8');
const { descriptor } = parse(source, { filename: fileURLToPath(componentURL) });
const script = compileScript(descriptor, { id: 'panel-test', inlineTemplate: true,
    fs: { fileExists: existsSync, readFile: path => readFileSync(path, 'utf8') } });
const directory = await mkdtemp(join(tmpdir(), 'weknora-explanation-'));
after(() => rm(directory, { recursive: true }));
const compiled = ts.transpileModule(script.content, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
} }).outputText.replace(/from ["']vue["']/g, `from '${import.meta.resolve('vue')}'`);
await writeFile(join(directory, 'panel.mjs'), compiled);
const { default: Panel } = await import(pathToFileURL(join(directory, 'panel.mjs')));

// Only stub the collapse shell here; browser evidence separately exercises real Element Plus.
async function render(props = {}, slot = () => h('p', '静态说明')) {
    let collapseProps, itemProps;
    const app = createSSRApp({ render: () => h(Panel, props, { default: slot }) });
    app.component('ElCollapse', { setup(props, { attrs, slots }) {
        collapseProps = { ...props, ...attrs };
        return () => h('section', slots.default?.());
    } });
    app.component('ElCollapseItem', { props: ['title', 'name'], setup(props, { slots }) {
        itemProps = props;
        return () => h('article', [h('h2', props.title), slots.default?.()]);
    } });
    const html = await renderToString(app);
    return { html, collapseProps, itemProps };
}

test('default title/name and unbound collapse preserve library-owned default collapsed state', async () => {
    const { html, collapseProps, itemProps } = await render();
    assert.equal(itemProps.title, '本次操作如何工作？');
    assert.equal(itemProps.name, 'call-chain');
    assert.ok(html.includes('静态说明'));
    assert.equal(collapseProps.modelValue, undefined);
    assert.doesNotMatch(source, /v-model|localStorage|sessionStorage|fetch\(|@click|@keydown/);
});

test('custom title/name and rich default slot pass through without replacing content', async () => {
    const { html, itemProps } = await render({ title: '自定义说明', name: 'detail-call-chain' },
        () => [h('p', '调用链 → GET /api/v1/knowledge-bases/{id}'), h('section', { class: 'flow' }, [h('p', '嵌套流程正文')])]);
    assert.equal(itemProps.title, '自定义说明');
    assert.equal(itemProps.name, 'detail-call-chain');
    assert.match(html, /调用链 → GET/);
    assert.match(html, /class="flow"/);
    assert.match(html, /嵌套流程正文/);
});

test('empty slot remains valid and title is escaped as text, not HTML', async () => {
    const { html } = await render({ title: '<img src=x onerror=alert(1)>' }, () => []);
    assert.ok(html.includes('&lt;img'));
    assert.doesNotMatch(html, /<img/);
});

test('compiled scoped styles own padding, wrapping and only top-level slot paragraph spacing', async () => {
    const style = await compileStyleAsync({ source: descriptor.styles[0].content,
        filename: fileURLToPath(componentURL), id: 'data-v-panel-test', scoped: true, preprocessLang: 'less' });
    assert.deepEqual(style.errors, []);
    assert.match(style.code, /\.app-explanation-panel\[data-v-panel-test\] \.el-collapse-item__header/);
    assert.match(style.code, /padding-left: 16px/);
    assert.match(style.code, /padding-right: 16px/);
    assert.match(style.code, /padding-bottom: 16px/);
    assert.match(style.code, /overflow-wrap: anywhere/);
    assert.match(style.code, /\.app-explanation-panel__body > p\[data-v-panel-test-s\]/);
    assert.doesNotMatch(style.code, /:root|!important|body\s*\{/);
});

test('detail uses shared shell and retains original static copy and item identity', async () => {
    const detail = await readFile(new URL('../src/views/knowledge/detail/index.vue', import.meta.url), 'utf8');
    assert.match(detail, /<AppExplanationPanel class="knowledge-detail-page__explanation" title="本次操作如何工作？" name="detail-call-chain">/);
    assert.match(detail, /import AppExplanationPanel from/);
    const copy = detail.match(/<AppExplanationPanel[^>]*>([\s\S]*?)<\/AppExplanationPanel>/)[1];
    assert.equal((copy.match(/<p>/g) || []).length, 4);
    for (const text of ['以下是静态代码调用关系说明，不是实时运行追踪。',
        'GET /api/v1/knowledge-bases/{id}', '返回只进入固定知识库列表并保留合法的创建者筛选。',
        '静态说明不代表测试已通过或模型已就绪。']) assert.ok(copy.includes(text));
    assert.doesNotMatch(detail, /<el-collapse/);
});
