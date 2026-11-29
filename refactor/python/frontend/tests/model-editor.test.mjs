// Isolated tests of the real SFC setup; browser evidence covers Element Plus and native form behavior.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { compileScript, compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';
import { createRenderer, h, nextTick, reactive } from 'vue';
import ts from 'typescript';

const filename = new URL('../src/views/models/components/CreateModelDialog.vue', import.meta.url);
const source = await readFile(filename, 'utf8');
const { descriptor } = parse(source, { filename: filename.pathname });
const compiled = compileScript(descriptor, { id: 'model-editor-test', fs: { fileExists: existsSync, readFile: path => readFileSync(path, 'utf8') } });
const output = ts.transpileModule(compiled.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
    .replace(/from ['"]vue['"]/g, `from '${import.meta.resolve('vue')}'`);
const Component = (await import(`data:text/javascript;base64,${Buffer.from(output).toString('base64')}`)).default;
Component.render = () => null;
const renderer = createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setText() {}, setElementText() {}, parentNode: () => null, nextSibling: () => null, patchProp() {} });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function mount(overrides = {}) {
    const closed = [], calls = [];
    const props = reactive({ modelValue: true, canCreate: true, isSubmitting: false, needsVerification: false, submitError: '',
        submit: async value => { calls.push(value); return false; }, 'onUpdate:modelValue': value => closed.push(value), ...overrides });
    const app = renderer.createApp({ render: () => h(Component, props) }); app.mount({});
    const state = app._instance.subTree.component.setupState;
    state.name = 'chat-model'; state.baseUrl = 'https://models.example.com/v1';
    return { app, props, state, calls, closed };
}

test('drawer template compiles with native radio cards and external form submit', () => {
    const template = compileTemplate({ source: descriptor.template.content, filename: filename.pathname, id: 'model-editor-test', compilerOptions: { bindingMetadata: compiled.bindings } });
    assert.deepEqual(template.errors, []);
    assert.match(source, /<el-drawer[^>]*title="添加模型"/);
    assert.match(source, /native-type="submit" form="create-model-form"/);
    assert.match(source, /@submit.prevent="handleSubmit"/);
    assert.match(source, /type="radio" name="model-type"/);
    assert.doesNotMatch(descriptor.scriptSetup.content, /^(?:interface|type)\s/m);
});
test('bottom help is removed while accessible field hints and failure notices remain', () => {
    const template = descriptor.template.content;
    assert.doesNotMatch(source, /填写规则与保存说明|create-model-dialog__help|&__help|model-type-help|符合上述规则|4000/);
    const ids = [...template.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    for (const [, references] of template.matchAll(/\baria-(?:describedby|labelledby)="([^"]+)"/g)) {
        for (const id of references.split(/\s+/)) assert.equal(ids.filter(value => value === id).length, 1, id);
    }
    for (const id of ['model-name-help', 'model-base-url-help']) assert.ok(template.includes(`<small id="${id}">`));
    assert.match(template, /最多300字/);
    assert.doesNotMatch(template, /\bmaxlength=|\bshow-word-limit\b/);
    assert.match(template, /v-if="needsVerification && !isBusy"[^>]*写入结果尚未确认/);
    assert.match(template, /v-if="submitError \|\| localError"/);
});
test('invalid model name has a self-contained error without removed help', async () => {
    const { app, state, calls } = mount();
    try {
        state.name = ' invalid'; await state.handleSubmit();
        assert.equal(calls.length, 0);
        assert.match(state.nameError, /1–255 字符.*以字母或数字开头.*仅含字母、数字、点、下划线、冒号、斜杠或连字符/);
    } finally { app.unmount(); }
});
for (const character of ['字', '😀']) {
    for (const length of [300, 301]) {
        test(`description ${length} Unicode code points (${character}) ${length === 300 ? 'is preserved' : 'is rejected'}`, async () => {
            const { app, state, calls } = mount();
            try {
                const description = character.repeat(length);
                state.optionalSettings = { open: false }; state.description = description;
                await state.handleSubmit();
                assert.equal(state.description, description);
                assert.equal(calls.length, length === 300 ? 1 : 0);
                if (length === 300) {
                    assert.equal(calls[0].description, description);
                    assert.equal(state.descriptionError, '');
                    assert.equal(state.optionalSettings.open, false);
                } else {
                    assert.match(state.descriptionError, /不能超过300字/);
                    assert.equal(state.optionalSettings.open, true);
                }
            } finally { app.unmount(); }
        });
    }
}
test('drawer chrome selectors remain namespaced without requiring a scope on teleported root', async () => {
    const style = await compileStyleAsync({ source: descriptor.styles[0].content, filename: filename.pathname, id: 'data-v-editor-test', scoped: true, preprocessLang: 'less' });
    assert.deepEqual(style.errors, []);
    assert.match(style.code, /\.create-model-dialog \.el-drawer__body\s*\{/);
    assert.match(style.code, /\.create-model-dialog \.el-drawer__footer\s*\{/);
    assert.doesNotMatch(style.code, /\.create-model-dialog\[data-v-editor-test\] \.el-drawer__/);
});
for (const type of ['KnowledgeQA', 'Embedding', 'Rerank']) {
    test(`preserves remote/generic payload and declared ${type}`, async () => {
        const { app, state, calls, closed } = mount();
        try {
            state.modelType = type; state.displayName = 'Readable model'; state.description = 'One\nTwo\tThree';
            await state.handleSubmit();
            assert.deepEqual(calls, [{ name: 'chat-model', display_name: 'Readable model', type, source: 'remote', description: 'One\nTwo\tThree', parameters: { base_url: 'https://models.example.com/v1', provider: 'generic' } }]);
            assert.deepEqual(closed, []); assert.equal(state.name, 'chat-model');
        } finally { app.unmount(); }
    });
}
for (const [field, value] of [['name', ' invalid'], ['name', 'a'.repeat(256)], ['baseUrl', 'https://user:secret@example.com'],
    ['baseUrl', 'https://models.example.com?key=value'], ['baseUrl', 'https://models.example.com/%20'], ['baseUrl', 'https://models.example.com/a/../b'],
    ['modelType', 'unknown'], ['displayName', ' space '], ['displayName', 'a'.repeat(256)], ['description', 'a'.repeat(301)], ['description', '\u0000']]) {
    test(`invalid ${field} rejects without posting and reveals optional errors`, async () => {
        const { app, state, calls } = mount();
        try {
            state.optionalSettings = { open: false }; state[field] = value; await state.handleSubmit();
            assert.equal(calls.length, 0);
            assert.equal(state.optionalSettings.open, ['displayName', 'description'].includes(field));
        } finally { app.unmount(); }
    });
}
for (const guard of [{ canCreate: false }, { needsVerification: true }, { isSubmitting: true }, { modelValue: false }]) {
    test(`submission guard ${JSON.stringify(guard)}`, async () => {
        const { app, state, calls } = mount(guard);
        try { await state.handleSubmit(); assert.equal(calls.length, 0); } finally { app.unmount(); }
    });
}
test('synchronous duplicate submission is blocked; rejected result retains draft', async () => {
    const gate = deferred(); let calls = 0;
    const { app, state } = mount({ submit: () => { calls++; return gate.promise; } });
    try {
        const first = state.handleSubmit(); await state.handleSubmit(); assert.equal(calls, 1); assert.equal(state.isBusy, true);
        gate.reject(new Error('isolated mock failure')); await first;
        assert.equal(state.isBusy, false); assert.equal(state.name, 'chat-model'); assert.match(state.localError, /未确认/);
    } finally { app.unmount(); }
});
for (const result of ['success', 'failure']) {
    test(`late ${result} cannot close, change errors or unlock a newer draft`, async () => {
        const oldGate = deferred(), newGate = deferred(); let calls = 0;
        const { app, props, state, closed } = mount({ submit: () => ++calls === 1 ? oldGate.promise : newGate.promise });
        try {
            const old = state.handleSubmit(); props.modelValue = false; await nextTick();
            assert.equal(state.name, ''); assert.equal(state.displayName, ''); assert.equal(state.modelType, 'KnowledgeQA');
            props.modelValue = true; await nextTick(); state.name = 'new-model'; state.baseUrl = 'https://models.example.com/v1';
            const current = state.handleSubmit();
            if (result === 'success') oldGate.resolve(true); else oldGate.reject(new Error('late mock'));
            await old; assert.equal(state.isBusy, true); assert.equal(state.localError, ''); assert.deepEqual(closed, []);
            newGate.resolve(true); await current; assert.deepEqual(closed, [false]);
        } finally { app.unmount(); }
    });
}
test('unmount invalidates successful callbacks', async () => {
    const gate = deferred(); const { app, state, closed } = mount({ submit: () => gate.promise });
    const pending = state.handleSubmit(); app.unmount(); gate.resolve(true); await pending; assert.deepEqual(closed, []);
});
