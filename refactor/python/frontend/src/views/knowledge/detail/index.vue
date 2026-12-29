<template>
    <section class="knowledge-detail-page">
        <AppPageHeader title="知识库详情" description="查看当前验证空间内的真实知识库及文档。">
            <template #actions>
                <RouterLink class="knowledge-detail-page__back" :to="listLocation">返回知识库列表</RouterLink>
            </template>
        </AppPageHeader>
        <div class="knowledge-detail-page__state" role="status" aria-live="polite" :aria-busy="isAccountLoading || status === 'loading'">
            <template v-if="needsRecovery">
                <el-alert title="文档访问需要重新验证" description="已隐藏上次读取的内容。重新核对只读取账户、知识库详情和文档列表，不会再次上传。" type="warning" :closable="false" show-icon />
                <el-button :loading="recovering" @click="documentsController.recover()">重新验证并读取文档</el-button>
            </template>
            <template v-else-if="isAccountLoading">
                <p>正在验证账户与空间…</p>
                <el-skeleton :rows="4" animated />
            </template>
            <template v-else-if="!account">
                <el-alert title="暂时无法验证当前账户与空间" :description="errorMessage(accountQuery.error.value)" type="error" :closable="false" show-icon />
                <div class="knowledge-detail-page__actions">
                    <el-button @click="accountQuery.refetch()">重试账户验证</el-button>
                    <el-button :loading="isLoggingOut" @click="signOut">退出登录</el-button>
                </div>
            </template>
            <el-alert v-else-if="!isValidResourceID" title="知识库地址无效" description="请从知识库列表重新进入；地址需要完整的知识库 UUID。" type="warning" :closable="false" show-icon />
            <template v-else-if="status === 'idle' || status === 'loading'">
                <p>正在读取知识库详情…</p>
                <el-skeleton :rows="6" animated />
            </template>
            <el-alert v-else-if="status === 'not-found'" title="知识库不存在或当前空间不可访问" description="请返回列表核对当前空间中的知识库。" type="warning" :closable="false" show-icon />
            <template v-else-if="status !== 'success' || !detail">
                <el-alert title="知识库详情读取失败，不代表知识库为空" :description="detailErrorMessage" type="error" :closable="false" show-icon />
                <el-button v-if="canRetryDetail && !documentsVisible" :loading="isRetrying" @click="retry">重试读取详情</el-button>
                <el-button v-else-if="error?.status === 403" @click="accountQuery.refetch()">重新验证账户与空间</el-button>
            </template>
            <p v-else>已读取当前空间的知识库详情。</p>
        </div>
        <KnowledgeBaseDetailContent v-if="!needsRecovery && !isAccountLoading && account && isValidResourceID && status === 'success' && detail" :detail="detail" />
        <KnowledgeDocumentsPanel v-if="documentsVisible && !needsRecovery" :controller="documentsController" />
        <AppExplanationPanel class="knowledge-detail-page__explanation" title="本次操作如何工作？" name="detail-call-chain">
            <p>以下是静态代码调用关系说明，不是实时运行追踪。</p>
            <p>列表真实 ID／当前地址 → 当前 me 账户与空间验证 → useKnowledgeBaseDetail → fetchKnowledgeBaseDetail → GET /api/v1/knowledge-bases/{id} → handler → service 授权 → repository 限定空间读取与统计 → 安全投影 → 详情展示。</p>
            <p>刷新时先恢复当前身份再读取详情，不用列表缓存替代；返回只进入固定知识库列表并保留合法的创建者筛选。</p>
            <p>本页只展示服务器回读。上传仅保存原件，确认后分别读取文档列表和统计，不启动解析、索引或问答。静态说明不代表测试已通过或模型已就绪。</p>
        </AppExplanationPanel>
    </section>
</template>

<script setup lang="ts">
import type { KnowledgeBaseCreator } from '../../../types/knowledge-bases';
import { computed } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import AppPageHeader from '../../../components/layout/AppPageHeader.vue';
import AppExplanationPanel from '../../../components/layout/AppExplanationPanel.vue';
import KnowledgeBaseDetailContent from '../components/KnowledgeBaseDetailContent.vue';
import KnowledgeDocumentsPanel from '../components/KnowledgeDocumentsPanel.vue';
import { errorMessage } from '../../../api/client';
import { useKnowledgeBaseDetail } from '../../../hooks/useKnowledgeBaseDetail';
import { useKnowledgeDocuments } from '../../../hooks/useKnowledgeDocuments';
import { useSession } from '../../../hooks/useSession';

const route = useRoute();
/** 提取当前地址中的单值资源标识，不转换原始文本。@returns 字符串标识，非单值参数返回空字符串。 */
const resourceID = computed(() => typeof route.params.id === 'string' ? route.params.id : '');
/** 按冻结 UUID 子集判断地址是否合法。@returns 当前资源标识是否符合完整 UUID 格式。 */
const isValidResourceID = computed(() => /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(resourceID.value));
/** 规范化地址中的创建者筛选，拒绝多值或未知值。@returns 合法单值筛选，缺省或非法时返回 all。 */
const creator = computed<KnowledgeBaseCreator>(() =>
    route.query.creator === 'mine' || route.query.creator === 'others' ? route.query.creator : 'all');
/** 构造受控列表返回目标，不接受外部地址或任意返回路径。@returns 仅携带合法创建者筛选的列表命名路由。 */
const listLocation = computed(() => ({ name: 'knowledge-bases', query: { creator: creator.value } }));
const detailSource = useKnowledgeBaseDetail({ resourceID });
const { account, accountQuery, detail, status, error, isRetrying, retry } = detailSource;
const documentsController = useKnowledgeDocuments({ resourceID, source: detailSource });
const { visible: documentsVisible, needsRecovery, recovering } = documentsController;
const { signOut, isLoggingOut } = useSession();
/** 将当前账户确认状态用于详情展示优先级。@returns 账户查询是否待完成或正在读取。 */
const isAccountLoading = computed(() => accountQuery.isFetching.value || accountQuery.isPending.value);
/** 排除地址、身份、权限和资源不存在等不适合直接重试的错误。@returns 当前失败是否允许重试详情读取。 */
const canRetryDetail = computed(() => !error.value || ![400, 401, 403, 404].includes(error.value.status));
/** 按详情错误状态生成受控读取提示，不展示原始服务器消息。@returns 对应地址、身份、权限或暂时读取失败的安全文案。 */
const detailErrorMessage = computed(() => {
    if (error.value?.status === 400) return '知识库地址或读取参数不符合要求，请返回列表重新进入。';
    if (error.value?.status === 401) return '当前会话无法确认，请重新登录后查看。';
    if (error.value?.status === 403) return '当前账户或空间权限不可用，请重新验证账户与空间。';
    return '暂时无法读取知识库详情，请重试；读取失败不代表当前没有文档。';
});
</script>

<style scoped lang="less">
.knowledge-detail-page {
    min-width: 0;
    overflow-wrap: anywhere;

    &__back {
        display: inline-block;
        padding: 8px 0;
        color: var(--el-color-primary);

        &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 3px; }
    }
    &__state {
        display: grid;
        justify-items: start;
        gap: 12px;
        margin-bottom: 16px;

        & > p { margin: 0; color: var(--el-text-color-secondary); }
        & :deep(.el-alert),
        & :deep(.el-skeleton) { width: 100%; }
        & :deep(.el-alert__content) { min-width: 0; }
    }
    &__actions { display: flex; flex-wrap: wrap; gap: 8px; }
    &__explanation { margin-top: 16px; }

    @media (max-width: 767px) {
        & :deep(.app-page-header) { flex-direction: column; }
        &__actions .el-button + .el-button { margin-left: 0; }
    }
}
</style>
