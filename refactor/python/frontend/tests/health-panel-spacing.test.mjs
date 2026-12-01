import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, parse } from 'vue/compiler-sfc';

const filename = new URL('../src/views/health/components/HealthPanel.vue', import.meta.url);
const source = await readFile(filename, 'utf8');
const { descriptor, errors } = parse(source, { filename: filename.pathname });
assert.deepEqual(errors, []);
assert.equal(descriptor.styles[0].scoped, true);
const style = await compileStyleAsync({
    source: descriptor.styles[0].content,
    filename: filename.pathname,
    id: 'data-v-health-spacing',
    scoped: true,
    preprocessLang: 'less',
});
assert.deepEqual(style.errors, []);

test('insets collapse header and content within the health panel only', () => {
    for (const className of ['el-collapse-item__header', 'el-collapse-item__content']) {
        const selector = `.health-panel[data-v-health-spacing] .${className}`;
        const rule = style.code.slice(style.code.indexOf(selector)).match(/^[^{]*\{([^}]+)\}/)?.[1];
        assert.ok(rule, `Missing scoped rule for ${className}`);
        assert.match(rule, /box-sizing:\s*border-box/);
        assert.match(rule, /padding-left:\s*16px/);
        assert.match(rule, /padding-right:\s*16px/);
        assert.doesNotMatch(rule, /(?:^|[;\s])(?:width|min-width|white-space|overflow):/);
    }
});

test('retains ordered source indentation and leaves arrow placement to Element Plus', () => {
    const listRule = style.code.match(/\.health-panel__source[^{}]*\{([^}]+)\}/)?.[1];
    assert.ok(listRule);
    assert.match(listRule, /padding-left:\s*18px/);
    assert.match(descriptor.template.content, /<ol class="health-panel__source">/);
    assert.doesNotMatch(descriptor.styles[0].content, /el-collapse-item__(?:arrow|title)/);
});
