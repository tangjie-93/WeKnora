import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';
import { createSSRApp, ref, watch } from 'vue';
import ts from 'typescript';
import { renderToString } from 'vue/server-renderer';

const filename = new URL('../src/views/models/components/CreateModelDialog.vue', import.meta.url);
const source = await readFile(filename, 'utf8');
const { descriptor, errors } = parse(source, { filename: filename.pathname });
assert.deepEqual(errors, []);

const template = compileTemplate({
    source: descriptor.template.content,
    filename: filename.pathname,
    id: 'model-type-compact-test',
});
assert.deepEqual(template.errors, []);

const style = await compileStyleAsync({
    source: descriptor.styles[0].content,
    filename: filename.pathname,
    id: 'data-v-model-type-compact-test',
    scoped: true,
    preprocessLang: 'less',
});
assert.deepEqual(style.errors, []);

// Render the actual fieldset only: no dialog, backend, identity or model fixture is needed.
const fieldset = descriptor.template.content.match(/<fieldset[\s\S]*?<\/fieldset>/)[0];
const selectorTemplate = compileTemplate({ source: fieldset, filename: filename.pathname, id: 'model-type-compact-test' });
assert.deepEqual(selectorTemplate.errors, []);
const selectorCode = selectorTemplate.code.replaceAll('from "vue"', `from ${JSON.stringify(import.meta.resolve('vue'))}`);
const { render } = await import(`data:text/javascript;base64,${Buffer.from(selectorCode).toString('base64')}`);
const choices = [
    { value: 'KnowledgeQA', label: '知识问答' },
    { value: 'Embedding', label: '文本嵌入' },
    { value: 'Rerank', label: '重排序' },
];
const renderSelector = async (overrides = {}) => renderToString(createSSRApp({
    render,
    setup: () => ({ modelTypeChoices: choices, modelType: 'KnowledgeQA', isBusy: false, isChanging: false, changeType() {}, ...overrides }),
}));

test('keeps the three model type choices in one compact row without captions', () => {
    assert.match(descriptor.template.content, /<fieldset class="create-model-dialog__types"/);
    assert.match(style.code, /grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
    assert.match(style.code, /height:\s*36px/);
    assert.match(style.code, /box-sizing:\s*border-box/);
    assert.match(style.code, /white-space:\s*nowrap/);
    assert.doesNotMatch(style.code, /padding:\s*(?:16|18)px 4px/);
    assert.doesNotMatch(descriptor.template.content, /create-model-dialog__type-caption/);
    assert.doesNotMatch(descriptor.scriptSetup.content, /caption:/);
});

test('renders the actual selector labels, checked value and disabled states', async () => {
    const html = await renderSelector();
    assert.equal((html.match(/type="radio"/g) || []).length, 3);
    assert.equal((html.match(/checked/g) || []).length, 1);
    assert.equal((html.match(/is-selected/g) || []).length, 1);
    for (const choice of choices) assert.ok(html.includes(choice.label));
    assert.doesNotMatch(html, /caption|对话与回答|文本向量化|优化检索排序/);
    for (const guard of ['isBusy', 'isChanging']) {
        const disabled = await renderSelector({ [guard]: true });
        assert.equal((disabled.match(/disabled/g) || []).length, 3);
    }
    const filtered = await renderSelector({ modelTypeChoices: choices.slice(1), modelType: 'Embedding' });
    assert.equal((filtered.match(/type="radio"/g) || []).length, 2);
    assert.doesNotMatch(filtered, /知识问答/);
});

test('preserves native radio accessibility and type-change guards', () => {
    assert.match(descriptor.template.content, /type="radio" name="model-type"/);
    assert.match(descriptor.template.content, /:disabled="isBusy \|\| isChanging"/);
    assert.match(descriptor.template.content, /@change="changeType\(choice\.value\)"/);
    assert.match(descriptor.styles[0].content, /&:focus-within/);
    assert.match(descriptor.styles[0].content, /&\.is-selected/);
    assert.match(descriptor.styles[0].content, /&:has\(input:disabled\)/);
});

// Execute only the unchanged selection function and origin watcher from the real script.
const selectionFunction = descriptor.scriptSetup.content.match(/async function changeSelection[\s\S]*?(?=\/\*\* 按目录选择厂商)/)[0];
const selectionCode = ts.transpileModule(selectionFunction, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const selectionContext = (confirm) => {
    const context = {
        isBusy: ref(false), isChecking: ref(false), isChanging: ref(false), enabled: ref(true),
        providers: ref([{ value: 'generic', modelTypes: choices.map(item => item.value), defaultUrls: { Embedding: 'https://models.example.com/embed' } }]),
        draftGeneration: 1, ownerKey: ref('isolated-owner'), isMounted: true,
        apiKey: ref('isolated-placeholder'), baseUrl: ref('https://manual.example.com/v1'),
        provider: ref('generic'), modelType: ref('KnowledgeQA'), automaticUrl: 'https://models.example.com/v1',
        ElMessageBox: { confirm },
    };
    const change = new Function(...Object.keys(context), `${selectionCode}; return changeSelection;`)(...Object.values(context));
    return { context, change };
};

test('removing notices does not bypass selection confirmation, cancellation or key clearing', async () => {
    let confirmations = 0;
    const accepted = selectionContext(async () => { confirmations++; });
    await accepted.change('generic', 'Embedding');
    assert.equal(confirmations, 1);
    assert.equal(accepted.context.apiKey.value, '');
    assert.equal(accepted.context.modelType.value, 'Embedding');
    assert.equal(accepted.context.baseUrl.value, 'https://manual.example.com/v1');
    assert.equal(accepted.context.isChanging.value, false);
    const cancelled = selectionContext(async () => { throw new Error('cancelled'); });
    await cancelled.change('generic', 'Embedding');
    assert.equal(cancelled.context.apiKey.value, 'isolated-placeholder');
    assert.equal(cancelled.context.modelType.value, 'KnowledgeQA');
    await accepted.change('generic', 'unsupported');
    assert.equal(confirmations, 1);
});

test('the actual synchronous origin watcher still clears keys only on destination changes', () => {
    const watcher = descriptor.scriptSetup.content.match(/watch\(baseUrl, [\s\S]*?\}, \{ flush: 'sync' \}\);/)[0];
    const baseUrl = ref('https://models.example.com/v1');
    const apiKey = ref('isolated-placeholder');
    const stop = new Function('watch', 'baseUrl', 'apiKey', 'getOrigin', `return ${watcher}`)(
        watch, baseUrl, apiKey, value => { try { return new URL(value).origin; } catch { return ''; } },
    );
    try {
        baseUrl.value = 'https://models.example.com/v2';
        assert.equal(apiKey.value, 'isolated-placeholder');
        baseUrl.value = 'https://other.example.com/v1';
        assert.equal(apiKey.value, '');
        apiKey.value = 'another-placeholder';
        baseUrl.value = 'incomplete';
        assert.equal(apiKey.value, '');
    } finally { stop(); }
});

test('removes only visible key notices while retaining confirmation and automatic clearing', () => {
    for (const notice of ['密钥将发送至上方服务地址；修改目标后请重新确认密钥。', '厂商或用途已变化，请重新录入密钥', '服务目标已变化，已清除 API Key']) {
        assert.equal(source.includes(notice), false, notice);
    }
    assert.match(descriptor.scriptSetup.content, /ElMessageBox\.confirm\('切换厂商或用途会清除已输入的 API Key/);
    assert.match(descriptor.scriptSetup.content, /apiKey\.value = '';/);
    assert.match(descriptor.scriptSetup.content, /watch\(baseUrl, \(value, previous\) =>/);
    assert.match(descriptor.scriptSetup.content, /getOrigin\(value\) !== getOrigin\(previous\) && apiKey\.value/);
    assert.doesNotMatch(descriptor.scriptSetup.content, /keyNotice/);
});
