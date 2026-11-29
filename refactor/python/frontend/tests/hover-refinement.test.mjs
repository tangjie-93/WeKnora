import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { compileStyleAsync } from 'vue/compiler-sfc';

// Use the existing Vue compiler's PostCSS dependency; no new test framework is needed.
const require = createRequire(import.meta.resolve('vue/compiler-sfc'));
const { parse } = require('postcss');
const filename = new URL('../src/style.css', import.meta.url);
const source = await readFile(filename, 'utf8');
const compiled = await compileStyleAsync({ source, filename: filename.pathname, id: 'hover-refinement', scoped: false });
const css = parse(compiled.code);
const ancestors = (node) => {
    const parents = [];
    for (let parent = node.parent; parent; parent = parent.parent) parents.push(parent);
    return parents;
};
const declarations = (property) => {
    const found = [];
    css.walkDecls(property, (node) => found.push(node));
    return found;
};
const digest = (value) => createHash('sha256').update(value).digest('hex');
const controlMarker = '/* Only real controls opt in; a busy form must not disable its close button. */';
const tailMarker = "/* Use the library's error color without changing its validation/selected borders. */";

test('compiles the real stylesheet without errors', () => {
    assert.deepEqual(compiled.errors, []);
    assert.ok(compiled.code.length > 0);
});

test('hover never changes geometry and obsolete sink workarounds are removed', () => {
    const geometry = /^(?:translate|transform|scale|rotate|top|bottom|left|right|inset(?:-.+)?|position|margin(?:-.+)?|padding(?:-.+)?|height|width)$/;
    css.walkDecls((node) => {
        if (!geometry.test(node.prop)) return;
        const parents = ancestors(node);
        assert.ok(!parents.some((parent) => parent.type === 'rule' && parent.selector.includes(':hover')),
            `hover geometry: ${node.toString()}`);
    });
    assert.doesNotMatch(source, /--wk-sink-|aria-expanded|pointer-events:\s*auto|top:\s*0(?:px)?\s*;/);
    assert.doesNotMatch(source, /transition:[^;]*(?:\btranslate\b|\btop\b)/);
    assert.equal(declarations('top').length, 2, 'only the unchanged skip-link positions remain');
    css.walkDecls((node) => assert.equal(node.important, undefined, 'no force-reset overrides'));
});

test('only enabled physical buttons move on active, independent of pointer type', () => {
    const motion = declarations('translate');
    assert.equal(motion.length, 1);
    const [press] = motion;
    assert.equal(press.value, '0 var(--wk-button-press)');
    assert.match(press.parent.selector, /&:where\(button\):not\(/);
    assert.match(press.parent.selector, /:active$/);
    for (const excluded of ['.is-text', '.is-link', '.el-dialog__headerbtn', '.el-drawer__close-btn',
        '.el-message-box__headerbtn', '.el-alert__close-btn', '.el-tag__close',
        '.el-input__password', '.el-input__clear', '.el-textarea__clear', '.el-select__clear']) {
        assert.ok(press.parent.selector.includes(excluded), `stationary ${excluded}`);
    }
    const parents = ancestors(press);
    const selectors = parents.filter((parent) => parent.type === 'rule').map((parent) => parent.selector).join('\n');
    for (const disabled of [':disabled', '[disabled]', '[aria-disabled="true"]', '.is-disabled', '.is-loading', ':has(:disabled)']) {
        assert.ok(selectors.includes(disabled), `guard ${disabled}`);
    }
    assert.ok(selectors.includes(') *)'), 'disabled/loading composite descendants are excluded');
    assert.ok(!parents.some((parent) => parent.type === 'atrule'), 'press works for touch and mouse');
    assert.equal(declarations('transform').length, 2, 'only unchanged title keyframes transform');
});

test('reduced motion disables the press token without broad position resets', () => {
    const tokens = declarations('--wk-button-press');
    assert.equal(tokens.length, 2);
    assert.equal(tokens[0].value, '1px');
    assert.equal(tokens[0].parent.selector, ':root');
    assert.equal(tokens[1].value, '0px');
    assert.equal(tokens[1].parent.selector, ':root');
    assert.ok(ancestors(tokens[1]).some((parent) => parent.type === 'atrule'
        && parent.name === 'media' && parent.params === '(prefers-reduced-motion: reduce)'));
});

test('preserves dark theme bytes except replaced motion tokens, plus the complete focus/route/overlay tail', () => {
    // Pinned to the source baseline at task start, not a generated build or external artifact.
    const theme = source.slice(0, source.indexOf(controlMarker)).split('\n')
        .filter((line) => !line.includes('--wk-button-press:')).join('\n');
    assert.equal(digest(theme), '8d3a884833b8a79b6aea9d266001811df3a9ba0c806f8989de5dff14bc96a8a7');
    assert.equal(digest(source.slice(source.indexOf(tailMarker))),
        '56ee9b9a9e1a7a5b1fe4c7e0606f39cf40fc4b014e107e9745cb89eebb3c13f5');
});
