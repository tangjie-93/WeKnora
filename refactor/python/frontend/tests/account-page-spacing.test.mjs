import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';

const filename = new URL('../src/views/account/index.vue', import.meta.url);
const source = await readFile(filename, 'utf8');
const { descriptor, errors } = parse(source, { filename: filename.pathname });
assert.deepEqual(errors, []);
assert.equal(descriptor.styles[0].scoped, true);
const style = await compileStyleAsync({
    source: descriptor.styles[0].content,
    filename: filename.pathname,
    id: 'data-v-account-spacing',
    scoped: true,
    preprocessLang: 'less',
});
assert.deepEqual(style.errors, []);

test('removes only the account header eyebrow while retaining its Chinese heading', () => {
    const header = descriptor.template.content.match(/<AppPageHeader\b[^>]*\/>/)?.[0];
    assert.ok(header);
    assert.doesNotMatch(header, /\beyebrow\s*=/);
    assert.doesNotMatch(descriptor.template.content, /YOUR ACCOUNT & WORKSPACE/);
    assert.match(header, /title="账户与空间"/);
    assert.match(header, /description="你的身份与当前个人空间，来自实时验证的服务端记录。"/);
});

test('insets collapse header and content only inside account details', () => {
    const rules = [...style.code.matchAll(/([^{}]+)\{([^{}]+)\}/g)];
    for (const className of ['el-collapse-item__header', 'el-collapse-item__content']) {
        const selector = `.account-page__details[data-v-account-spacing] .${className}`;
        const matchingRules = rules.filter(([, selectors]) => selectors.includes(`.${className}`));
        assert.equal(matchingRules.length, 1, `Expected one local rule for ${className}`);
        const [, selectors, declarations] = matchingRules[0];
        assert.ok(selectors.split(',').map(value => value.trim()).includes(selector));
        for (const value of selectors.split(',')) {
            assert.ok(value.trim().startsWith('.account-page__details[data-v-account-spacing] '));
        }
        assert.match(declarations, /box-sizing:\s*border-box/);
        assert.match(declarations, /padding-left:\s*16px/);
        assert.match(declarations, /padding-right:\s*16px/);
        assert.doesNotMatch(declarations, /(?:^|[;\s])(?:width|min-width|white-space|overflow):/);
    }
});

test('retains disclosure text and knowledge entry without overriding arrow placement', () => {
    assert.match(descriptor.template.content, /<el-collapse class="account-page__details">/);
    assert.match(descriptor.template.content, /<el-collapse-item title="这份信息从哪里来？" name="source">/);
    assert.match(descriptor.template.content, /账户、空间和成员角色均来自 GET \/api\/v1\/auth\/me，刷新页面会重新验证。/);
    assert.match(descriptor.template.content, /to="\/knowledge-bases">进入知识库<\/RouterLink>/);
    assert.doesNotMatch(descriptor.styles[0].content, /el-collapse-item__(?:arrow|title)/);
});
