// Narrow template/style regression only; no application runtime, backend or browser required.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';

const componentUrl = new URL('../src/views/knowledge/index.vue', import.meta.url);
const source = await readFile(componentUrl, 'utf8');
const { descriptor, errors } = parse(source);
const template = descriptor.template.content;

test('knowledge page SFC and remaining template compile without errors or tips', () => {
    assert.deepEqual(errors, []);
    const compiled = compileTemplate({
        source: template,
        filename: componentUrl.pathname,
        id: 'knowledge-header-cleanup-test',
    });
    assert.deepEqual(compiled.errors, []);
    assert.deepEqual(compiled.tips, []);
});

test('removes only the requested eyebrow, static capability notice and current-space display', () => {
    const header = template.match(/<AppPageHeader\b[\s\S]*?<\/AppPageHeader>/)?.[0];
    assert.ok(header);
    assert.doesNotMatch(header, /\beyebrow\s*=/);
    for (const removed of ['个人空间', '本轮仅开放空库创建与列表', '每个空间最多 100 个',
        '当前空间：', '空间 ID：', 'account.tenant.name', 'account.tenant.id']) {
        assert.ok(!template.includes(removed), removed);
    }
    const toolbar = template.match(/<div class="knowledge-page__toolbar">([\s\S]*?)<\/div>\s*<\/div>/)?.[1];
    assert.ok(toolbar);
    assert.doesNotMatch(toolbar, /<p\b|<span\b|<strong\b/);
    assert.match(toolbar, /class="knowledge-page__actions"/);
    assert.match(toolbar, /v-model="creator"/);
    assert.match(toolbar, /@click="retryList"/);
});

test('preserves heading, creation, filter, cards, recovery, permissions and explanation nodes', () => {
    for (const retained of [
        'title="知识库"',
        'description="创建空文档知识库，查看当前验证空间的真实记录。"',
        ':disabled="!canCreate || isSubmitting"', '@click="openCreateDialog"',
        '创建知识库', '创建空知识库', '<CreateKnowledgeBaseDialog', ':submit="submit"',
        'id="knowledge-base-creator"', 'aria-label="按创建者筛选"',
        'label="全部" value="all"', 'label="我创建的"', 'value="mine"',
        'label="其他成员创建的"', 'value="others"', '刷新列表',
        ':loading="listQuery.isFetching.value"', 'v-if="submitError && !isDialogOpen"',
        'class="knowledge-page__notice"', ':title="submitError"',
        'v-if="!canCreate" class="knowledge-page__permission"',
        '当前成员没有创建权限，仅可查看知识库。', '结果未确认时，请选择“全部”并刷新列表核对。',
        '暂时无法验证当前账户与空间', '@click="accountQuery.refetch()"',
        '@click="signOut"', '知识库列表读取失败，不代表空间为空',
        'aria-label="当前空间知识库列表"', 'v-for="item in items"', ':key="item.id"',
        'class="knowledge-page__item"', '{{ item.name }}', '模型未配置', '向量引擎不可用',
        'class="knowledge-page__metadata"', 'class="knowledge-page__counts"',
        '<el-collapse class="knowledge-page__explanation"',
        '<el-collapse-item title="本次操作如何工作？" name="call-chain"',
        '<KnowledgeOperationFlow />',
    ]) assert.ok(template.includes(retained), retained);
    assert.equal((template.match(/<KnowledgeOperationFlow\b/g) || []).length, 1);
    assert.equal((template.match(/class="knowledge-page__notice"/g) || []).length, 1);
});

test('business script remains byte-identical to the approved pre-cleanup baseline', () => {
    const script = source.match(/<script\b[\s\S]*?<\/script>/)?.[0];
    assert.ok(script);
    // SHA-256 of all 1800 UTF-8 bytes, including script tags, captured before editing.
    assert.equal(Buffer.byteLength(script), 1800);
    assert.equal(createHash('sha256').update(script).digest('hex'),
        '6d521dd8d9a19a5b9fab24f3c3a492e8d684507cf4754c7139a12eda2691e0ee');
});

test('scoped Less keeps notice spacing, right-aligned controls and existing mobile wrapping', async () => {
    assert.equal(descriptor.styles.length, 1);
    assert.equal(descriptor.styles[0].scoped, true);
    const style = descriptor.styles[0];
    assert.doesNotMatch(style.content, /&__toolbar\s+(?:p|span)\s*\{/);
    const compiled = await compileStyleAsync({
        source: style.content,
        filename: componentUrl.pathname,
        id: 'data-v-knowledge-header-cleanup-test',
        scoped: true,
        preprocessLang: 'less',
    });
    assert.deepEqual(compiled.errors, []);
    assert.match(compiled.code, /\.knowledge-page__notice[^}]+margin-bottom: 12px;/);
    assert.match(compiled.code, /\.knowledge-page__toolbar[^}]+display: flex;[^}]+justify-content: flex-end;/);
    assert.match(compiled.code, /\.knowledge-page__actions[^}]+flex-wrap: wrap;/);
    assert.match(compiled.code, /@media \(max-width: 767px\)[\s\S]*?\.knowledge-page__toolbar[^}]+align-items: flex-start;[^}]+flex-direction: column;/);
});
