// Layout-only regression: real Vue template and scoped Less, no backend access.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileStyleAsync, compileTemplate, parse } from 'vue/compiler-sfc';

const filename = new URL('../src/views/knowledge/index.vue', import.meta.url);
const source = await readFile(filename, 'utf8');
const { descriptor, errors } = parse(source, { filename: filename.pathname });
assert.deepEqual(errors, []);
const walk = node => [node, ...(node.children || []).flatMap(walk)];
const nodes = walk(descriptor.template.ast).filter(node => node.type === 1);
const find = tag => nodes.filter(node => node.tag === tag);
const directive = (node, name) => node.props.find(prop => prop.type === 7 && prop.name === name)?.exp?.content;
const hash = text => createHash('sha256').update(text).digest('hex');

test('real template and scoped Less compile; header wraps and creator group stays together', async () => {
    const template = compileTemplate({ source: descriptor.template.content, filename: filename.pathname, id: 'knowledge-layout' });
    assert.deepEqual(template.errors, []);
    assert.deepEqual(template.tips, []);
    const style = await compileStyleAsync({ source: descriptor.styles[0].content, filename: filename.pathname,
        id: 'data-v-knowledge-layout', scoped: true, preprocessLang: 'less' });
    assert.deepEqual(style.errors, []);
    assert.equal(descriptor.styles[0].scoped, true);
    assert.match(style.code, /\.knowledge-page\[data-v-knowledge-layout\] \.app-page-header\s*\{[^}]*flex-wrap: wrap;[^}]*align-items: center;/);
    assert.match(style.code, /\.knowledge-page__creator\[data-v-knowledge-layout\]\s*\{[^}]*flex: none;/);
    assert.match(style.code, /@media \(max-width: 767px\)[\s\S]*flex-direction: column;[^}]*align-items: flex-start;/);
    assert.doesNotMatch(style.code, /(?:min-)?height:\s*(?:100|calc\()/);
    assert.match(style.code, /\.knowledge-page__explanation\[data-v-knowledge-layout\] \.el-collapse-item__header,\s*\.knowledge-page__explanation\[data-v-knowledge-layout\] \.el-collapse-item__content\s*\{\s*box-sizing: border-box;\s*padding-left: 16px;\s*padding-right: 16px;\s*\}/);
});

test('header keeps create visibility/disabled and exact original verified-account filter bindings', () => {
    const [header] = find('AppPageHeader');
    const [create] = walk(header).filter(node => node.type === 1 && node.tag === 'el-button');
    assert.equal(directive(create, 'if'), undefined);
    assert.equal(create.props.find(prop => prop.name === 'type')?.value?.content, 'primary');
    assert.match(create.loc.source, /:disabled="!canCreate \|\| isSubmitting"/);
    assert.match(create.loc.source, /@click="openCreateDialog"/);
    const guarded = walk(header).find(node => node.type === 1 && directive(node, 'if'));
    assert.equal(directive(guarded, 'if'), '!accountQuery.isFetching.value && !accountQuery.isPending.value && account');
    assert.match(guarded.loc.source, /<label for="knowledge-base-creator">创建者<\/label/);
    assert.match(guarded.loc.source, /id="knowledge-base-creator"\s+v-model="creator"\s+aria-label="按创建者筛选"\s+:disabled="isSubmitting"\s+@change="syncCreatorQuery"/);
    assert.match(guarded.loc.source, /label="全部" value="all"/);
    assert.match(guarded.loc.source, /label="我创建的"\s+value="mine"/);
    assert.match(guarded.loc.source, /label="其他成员创建的"\s+value="others"/);
    assert.match(guarded.loc.source, /<el-button :loading="listQuery.isFetching.value" @click="retryList"/);
    assert.equal(find('el-select').length, 1);
    assert.doesNotMatch(descriptor.template.content, /knowledge-page__toolbar/);
});

test('business script and every template region outside moved header/toolbar remain identical', () => {
    assert.equal(hash(source.match(/<script\b[\s\S]*?<\/script>/)[0]), '6fc9c5369611e560a337c619bb8dc532d43f50d7ecc43c095f15a12fd87265de');
    const header = find('AppPageHeader')[0];
    let rest = descriptor.template.content;
    const start = rest.lastIndexOf('\n', header.loc.start.offset - descriptor.template.loc.start.offset - 1) + 1;
    const end = rest.indexOf('\n', header.loc.end.offset - descriptor.template.loc.start.offset) + 1;
    rest = rest.slice(0, start) + rest.slice(end);
    assert.equal(hash(rest), '770a3ec2866cb63d8444e66f4afa6fc4bb9de21036f7e2f3a1a1b7534f973444');
});

test('health only removes eyebrow, retaining title/description/panel and entire script', async () => {
    const health = await readFile(new URL('../src/views/health/index.vue', import.meta.url), 'utf8');
    const parsed = parse(health).descriptor;
    assert.deepEqual(compileTemplate({ source: parsed.template.content, filename: 'health/index.vue', id: 'health-layout' }).errors, []);
    assert.match(health, /<AppPageHeader title="检测 Python 后端连接" description="仅验证 HTTP 应用响应，不代表数据库、模型或其他业务已接入。" \/>/);
    assert.doesNotMatch(health, /eyebrow=/);
    assert.match(health, /<HealthPanel \/>/);
    assert.equal(hash(health.match(/<script\b[\s\S]*?<\/script>/)[0]), '7e5b97c9aad79c92c95f3fe86ae9fc8a024ec08869c13f1c6a14a7963c3fe669');
});
