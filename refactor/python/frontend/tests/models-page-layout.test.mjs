// Layout-only regression: real template/scoped Less compiler, no backend or model calls.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';

const filename = new URL('../src/views/models/index.vue', import.meta.url);
const source = await readFile(filename, 'utf8');
const { descriptor, errors } = parse(source, { filename: filename.pathname });
assert.deepEqual(errors, []);
const walk = node => [node, ...(node.children || []).flatMap(walk)];
const find = tag => walk(descriptor.template.ast).filter(node => node.type === 1 && node.tag === tag);
const directive = (node, name) => node.props.find(prop => prop.type === 7 && prop.name === name)?.exp?.content;

test('real page template and scoped Less compile cleanly', async () => {
    const template = compileTemplate({ source: descriptor.template.content, filename: filename.pathname, id: 'models-layout' });
    assert.deepEqual(template.errors, []);
    assert.deepEqual(template.tips, []);
    const style = await compileStyleAsync({ source: descriptor.styles[0].content, filename: filename.pathname,
        id: 'data-v-models-layout', scoped: true, preprocessLang: 'less' });
    assert.deepEqual(style.errors, []);
    assert.equal(descriptor.styles[0].scoped, true);
    assert.match(style.code, /\.models-page[^{}]*\.app-page-header\s*\{[^}]*align-items: flex-end;/);
    assert.match(style.code, /@media \(max-width: 767px\)[\s\S]*\.app-page-header\s*\{[^}]*align-items: flex-start;[^}]*flex-direction: column;/);
    assert.match(style.code, /min-height: calc\(100dvh - 56px - 36px\)/);
    assert.match(style.code, /\.models-page__empty[^{}]*\{[^}]*display: flex;[^}]*flex: 1;/);
    assert.match(style.code, /\.models-page__empty[^{}]*\.el-card__body\s*\{[^}]*flex: 1;[^}]*align-items: center;[^}]*justify-content: center;/);
    assert.doesNotMatch(style.code, /(?:^|[;{\s])height:\s*(?:\d+px|100dvh)/);
});

test('header actions retain exact previous verified-account guard and button bindings', () => {
    const [header] = find('AppPageHeader');
    const actions = header.children.find(node => node.type === 1 && node.props.some(prop => prop.type === 7 && prop.name === 'slot' && prop.arg?.content === 'actions'));
    assert.ok(actions);
    assert.equal(directive(actions, 'if'), '!accountQuery.isFetching.value && !accountQuery.isPending.value && !accountQuery.isError.value && account');
    assert.match(actions.loc.source, /<el-button id="create-model-trigger" type="primary" :disabled="!canCreate \|\| isSubmitting \|\| needsVerification" @click="openCreateDialog">创建模型配置<\/el-button>/);
    assert.match(actions.loc.source, /<el-button :loading="listQuery.isFetching.value" :disabled="isSubmitting" @click="retryList">\{\{ needsVerification \? '刷新列表并核对结果' : '刷新列表' \}\}<\/el-button>/);
    assert.equal((source.match(/id="create-model-trigger"/g) || []).length, 1);
    const branches = find('div');
    assert.ok(branches.some(node => directive(node, 'if') === 'accountQuery.isFetching.value || accountQuery.isPending.value'));
    assert.ok(branches.some(node => directive(node, 'else-if') === 'accountQuery.isError.value || !account'));
    assert.ok(branches.some(node => directive(node, 'else') === undefined && node.loc.source.startsWith('<div v-else class="models-page__content">')));
});

test('empty card alone stretches, keeping list, warnings and credential dialog bindings', () => {
    const [card] = find('el-card');
    assert.equal(directive(card, 'else-if'), 'listQuery.isSuccess.value && items.length === 0');
    assert.match(card.loc.source, /class="models-page__empty"/);
    assert.match(find('ModelList')[0].loc.source, /:can-manage="canManage && !isSubmitting && !needsVerification" :manage="openCredentialsDialog"/);
    assert.match(find('ModelCredentialsDialog')[0].loc.source, /:on-changed="refreshAfterCredentialChange"/);
    assert.equal(find('el-alert').length, 4);
    assert.match(descriptor.styles[0].content, /&__content > \* \{ flex-shrink: 0; \}/);
    assert.match(descriptor.styles[0].content, /@media \(max-width: 767px\)[\s\S]*flex-direction: column/);
});

test('entire business script remains byte-identical to pre-layout baseline', () => {
    const script = source.match(/<script\b[\s\S]*?<\/script>/)[0];
    assert.equal(Buffer.byteLength(script), 3049);
    assert.equal(createHash('sha256').update(script).digest('hex'), 'deb03f244d0225c5cf24dd43f7dc5b10ab53adf897b3833d0b232973857457ee');
});
