// Narrow template/style regression only; no application runtime, backend or browser required.
import assert from 'node:assert/strict';
import ts from 'typescript';
import { computed, effectScope, reactive, ref, watch } from 'vue';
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
    const toolbar = header.match(/<template #actions>([\s\S]*?)<\/AppPageHeader>/)?.[1];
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
        'v-if="!canCreateKnowledgeBase" class="knowledge-page__permission"',
        '当前成员没有创建权限，仅可查看知识库。', '结果未确认时，请选择“全部”并刷新列表核对。',
        '暂时无法验证当前账户与空间', '@click="accountQuery.refetch()"',
        '@click="signOut"', '知识库列表读取失败，不代表空间为空',
        'aria-label="当前空间知识库列表"', 'v-for="item in items"', ':key="item.id"',
        'class="knowledge-page__item"', '{{ item.name }}', 'item.model_bindings.embedding', '向量引擎不可用',
        'class="knowledge-page__card-link"', 'class="knowledge-page__counts"',
        '<el-collapse class="knowledge-page__explanation"',
        '<el-collapse-item title="本次操作如何工作？" name="call-chain"',
        '<KnowledgeOperationFlow />',
    ]) assert.ok(template.includes(retained), retained);
    assert.equal((template.match(/<KnowledgeOperationFlow\b/g) || []).length, 1);
    assert.equal((template.match(/class="knowledge-page__notice"/g) || []).length, 2);
    assert.match(template, /v-if="editFeedback"/);
});

function pageScript() {
    // Execute the real setup body with controlled boundary imports, not a rewritten implementation.
    const body = descriptor.scriptSetup.content.replace(/^import .*;\s*$/gm, '');
    const compiled = ts.transpileModule(body, { compilerOptions: { target:ts.ScriptTarget.ES2022,
        module:ts.ModuleKind.ES2022 } }).outputText.replace(/^export \{\};?$/m, '');
    const route = reactive({ name:'knowledge-bases', query:{creator:'mine',keep:'retained'} });
    const creator=ref('all'), canCreate=ref(true), isSubmitting=ref(false), account=ref({user:{id:'u'},tenant:{id:1}});
    const calls=[], messages=[]; let cleared=0, reject=false;
    const scope=effectScope();
    const evaluate = new Function('computed','ref','watch','useRoute','useRouter','ElMessage','shallowRef','useSessionStore','useQueryClient','document','onBeforeUnmount','toRaw',
        'useKnowledgeBases','useSession',compiled+'; return { creator,routeCreator,restoreCreator,syncCreatorQuery,openCreateDialog,isDialogOpen };');
    const state=scope.run(()=>evaluate(computed,ref,watch,()=>route,()=>({replace:async target=>{
        calls.push(target);if(reject)throw Error('controlled navigation failure');route.query=target.query;
    }}),{error:value=>messages.push(value)},ref,()=>({epoch:1,accessToken:'synthetic',pendingLogout:false}),()=>({getQueryState:()=>undefined}),{addEventListener(){},removeEventListener(){}},()=>{},value=>value,()=>({account,creator,canCreate,isSubmitting,
        clearDraftState:()=>cleared++,accountQuery:{isSuccess:ref(false),isFetching:ref(false)},listQuery:{status:ref('pending'),fetchStatus:ref('idle'),data:ref([]),dataUpdatedAt:ref(0),error:ref(null),errorUpdatedAt:ref(0)},items:ref([]),submit(){},submitError:ref(''),retryList(){}}),()=>({signOut(){},isLoggingOut:ref(false)})));
    return { ...state,route,canCreate,isSubmitting,account,calls,messages,scope,
        get cleared(){return cleared;},failNavigation(){reject=true;} };
}

test('approved creator URL synchronization normalizes arrays, preserves unrelated query and controls destination', async()=>{
    const page=pageScript();
    try {
        assert.equal(page.creator.value,'mine');
        page.route.query.creator=['mine','others'];assert.equal(page.creator.value,'all');
        page.route.query.creator='others';assert.equal(page.creator.value,'others');
        page.creator.value='mine';await page.syncCreatorQuery();
        assert.deepEqual(page.calls,[{name:'knowledge-bases',query:{creator:'mine',keep:'retained'}}]);
        await page.syncCreatorQuery();assert.equal(page.calls.length,1);
        page.route.name='elsewhere';page.creator.value='all';await page.syncCreatorQuery();assert.equal(page.calls.length,1);
        page.route.name='knowledge-bases';page.failNavigation();page.creator.value='others';await page.syncCreatorQuery();
        assert.equal(page.creator.value,'mine');assert.equal(page.messages.length,1);
    } finally {page.scope.stop();}
});

test('creation permission, submitting guard and identity/filter draft cleanup remain effective',()=>{
    const page=pageScript();
    try {
        page.canCreate.value=false;page.openCreateDialog();assert.equal(page.isDialogOpen.value,false);assert.equal(page.cleared,0);
        page.canCreate.value=true;page.isSubmitting.value=true;page.openCreateDialog();assert.equal(page.isDialogOpen.value,false);
        page.isSubmitting.value=false;page.openCreateDialog();assert.equal(page.isDialogOpen.value,true);assert.equal(page.cleared,1);
        page.isSubmitting.value=true;page.creator.value='others';assert.equal(page.isDialogOpen.value,false);assert.equal(page.cleared,2);
        page.isSubmitting.value=false;page.openCreateDialog();page.account.value=undefined;assert.equal(page.isDialogOpen.value,false);
    } finally {page.scope.stop();}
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
    assert.match(compiled.code, /\.knowledge-page[^}]+\.app-page-header[^}]+flex-wrap: wrap;[^}]+align-items: center;/);
    assert.match(compiled.code, /\.knowledge-page__actions[^}]+display: flex;[^}]+flex-wrap: wrap;/);
    assert.match(compiled.code, /@media \(max-width: 767px\)[\s\S]*?\.knowledge-page[^}]+\.app-page-header[^}]+align-items: flex-start;/);
});
