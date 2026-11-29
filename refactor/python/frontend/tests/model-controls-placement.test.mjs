// Narrow SFC structure/style regression; no backend, model calls or application browser.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';

async function loadComponent(path) {
    const filename = new URL(path, import.meta.url);
    const source = await readFile(filename, 'utf8');
    const { descriptor, errors } = parse(source, { filename: filename.pathname });
    assert.deepEqual(errors, []);
    return { filename, source, descriptor, root: descriptor.template.ast };
}

const dialog = await loadComponent('../src/views/models/components/CreateModelDialog.vue');
const page = await loadComponent('../src/views/models/index.vue');
const elements = node => (node.children || []).filter(child => child.type === 1);
const walk = node => [node, ...(node.children || []).flatMap(walk)];
const find = (node, tag) => walk(node).filter(child => child.type === 1 && child.tag === tag);
const attribute = (node, name) => node.props.find(prop => prop.type === 6 && prop.name === name)?.value?.content;
const directive = (node, name) => node.props.find(prop => prop.type === 7 && prop.name === name)?.exp?.content;
const createButton = '<el-button id="create-model-trigger" type="primary" :disabled="!canCreate || isSubmitting || needsVerification" @click="openCreateDialog">创建模型配置</el-button>';
const emptyButton = '<el-button type="primary" :disabled="!canCreate || isSubmitting || needsVerification" @click="openCreateDialog">创建模型配置</el-button>';

for (const [label, component] of [['dialog', dialog], ['page', page]]) {
    test(`${label} template and scoped Less compile without errors or tips`, async () => {
        const template = compileTemplate({
            source: component.descriptor.template.content,
            filename: component.filename.pathname,
            id: `model-controls-${label}`,
        });
        assert.deepEqual(template.errors, []);
        assert.deepEqual(template.tips, []);
        assert.equal(component.descriptor.styles.length, 1);
        assert.equal(component.descriptor.styles[0].scoped, true);
        const style = await compileStyleAsync({
            source: component.descriptor.styles[0].content,
            filename: component.filename.pathname,
            id: `data-v-model-controls-${label}`,
            scoped: true,
            preprocessLang: 'less',
        });
        assert.deepEqual(style.errors, []);
    });
}

test('purpose group and its error are the first form children, before the vendor section', () => {
    const [form] = find(dialog.root, 'el-form');
    assert.equal(attribute(form, 'id'), 'create-model-form');
    const [group, error, vendor] = elements(form);
    assert.equal(group.tag, 'el-radio-group');
    assert.equal(find(dialog.root, 'el-radio-group').length, 1);
    assert.equal(attribute(group, 'class'), 'create-model-dialog__types');
    assert.equal(attribute(group, 'aria-label'), '模型用途');
    assert.match(group.loc.source, /:model-value="modelType"/);
    assert.match(group.loc.source, /:disabled="isBusy \|\| isChanging"/);
    assert.match(group.loc.source, /@update:model-value="changeType"/);
    assert.match(group.loc.source, /<el-radio-button v-for="choice in modelTypeChoices" :key="choice.value" :value="choice.value">\s*\{\{ choice.label \}\}\s*<\/el-radio-button>/);
    assert.equal(error.loc.source, '<p v-if="typeError" class="create-model-dialog__notice" role="alert">{{ typeError }}</p>');
    assert.equal(vendor.tag, 'section');
    assert.equal(attribute(vendor, 'aria-labelledby'), 'model-type-title');
    assert.match(vendor.loc.source, /<h3 id="model-type-title">模型厂商与用途<\/h3>/);
    assert.equal(find(vendor, 'el-select').length, 1);
    assert.equal(find(vendor, 'el-radio-group').length, 0);
    assert.equal((dialog.source.match(/v-if="typeError"/g) || []).length, 1);
});

test('moves the exact unique trigger into verified-account toolbar, directly before refresh', () => {
    const [header] = find(page.root, 'AppPageHeader');
    assert.equal(attribute(header, 'title'), '模型管理');
    assert.equal(elements(header).length, 0);
    assert.doesNotMatch(header.loc.source, /#actions|create-model-trigger/);
    const [verified] = find(page.root, 'template').filter(node => node.props.some(prop => prop.type === 7 && prop.name === 'else'));
    const [toolbar] = elements(verified);
    assert.equal(attribute(toolbar, 'class'), 'models-page__toolbar');
    const buttons = elements(toolbar);
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].loc.source, createButton);
    assert.equal(buttons[1].loc.source, '<el-button :loading="listQuery.isFetching.value" :disabled="isSubmitting" @click="retryList">{{ needsVerification ? \'刷新列表并核对结果\' : \'刷新列表\' }}</el-button>');
    assert.equal((page.source.match(/id="create-model-trigger"/g) || []).length, 1);
    const [empty] = find(page.root, 'el-empty');
    assert.equal(elements(empty)[0].loc.source, emptyButton);
    assert.equal((page.source.match(/@click="openCreateDialog"/g) || []).length, 2);
    const accountBranches = elements(elements(page.root)[0]);
    assert.equal(directive(accountBranches[1], 'if'), 'accountQuery.isFetching.value || accountQuery.isPending.value');
    assert.equal(directive(accountBranches[2], 'else-if'), 'accountQuery.isError.value || !account');
});

test('toolbar stays right-aligned in a wrapping row with gap and no doubled button margin', async () => {
    const { code, errors } = await compileStyleAsync({
        source: page.descriptor.styles[0].content,
        filename: page.filename.pathname,
        id: 'data-v-model-controls-toolbar',
        scoped: true,
        preprocessLang: 'less',
    });
    assert.deepEqual(errors, []);
    const rules = [...code.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, selector]) => selector.includes('.models-page__toolbar'));
    const row = rules.find(([, , declarations]) => /display:\s*flex/.test(declarations))?.[2];
    assert.ok(row);
    assert.match(row, /flex-wrap:\s*wrap/);
    assert.match(row, /justify-content:\s*flex-end/);
    assert.match(row, /gap:\s*8px/);
    assert.ok(rules.some(([, selector, declarations]) => /\.el-button\s*\+\s*\.el-button/.test(selector) && /margin-left:\s*0/.test(declarations)));
    for (const [, , declarations] of rules) {
        assert.doesNotMatch(declarations, /flex-direction:\s*(?:column|row-reverse)|justify-content:\s*flex-start|align-items:\s*flex-start/);
    }
    // Template order is the visual order; neither control is moved with CSS order.
    for (const component of [page, dialog]) assert.doesNotMatch(component.descriptor.styles[0].content, /(?:^|[;{\s])order\s*:/);
    assert.match(code, /@media \(max-width: 767px\)[\s\S]*?\.app-page-header[^{}]*\{[^}]*flex-direction:\s*column/);
});

test('purpose controls retain their existing compact three-column styling', () => {
    const style = dialog.descriptor.styles[0].content;
    assert.match(style, /&__types\s*\{\s*display: grid;\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);\s*width: 100%;\s*min-width: 0;/);
    assert.match(style, /min-height: 36px;\s*padding: 9px 4px;\s*font-size: 14px;\s*font-weight: 600;\s*white-space: nowrap;/);
});

test('both entire script blocks remain byte-identical to the saved pre-change source baseline', () => {
    for (const [component, bytes, sha256] of [
        [dialog, 12897, '4ec5d2a01eb930f7babfbfdb597fae6ade37016792f94a3abb83a9869f8dee23'],
        [page, 3049, 'deb03f244d0225c5cf24dd43f7dc5b10ab53adf897b3833d0b232973857457ee'],
    ]) {
        const script = component.source.match(/<script\b[\s\S]*?<\/script>/)?.[0];
        assert.ok(script);
        assert.equal(Buffer.byteLength(script), bytes);
        assert.equal(createHash('sha256').update(script).digest('hex'), sha256);
    }
});
