<template>
    <section class="models-page">
        <AppPageHeader title="模型管理" description="管理当前空间的远程模型与密钥，按需检测连接。">
            <template v-if="!accountQuery.isFetching.value && !accountQuery.isPending.value && !accountQuery.isError.value && account" #actions>
                <div class="models-page__toolbar">
                    <el-button id="create-model-trigger" type="primary" :disabled="!canCreate || isSubmitting || needsVerification" @click="openCreateDialog">创建模型配置</el-button>
                    <el-button :loading="listQuery.isFetching.value" :disabled="isSubmitting" @click="retryList">{{ needsVerification ? '刷新列表并核对结果' : '刷新列表' }}</el-button>
                </div>
            </template>
        </AppPageHeader>
        <div v-if="accountQuery.isFetching.value || accountQuery.isPending.value" role="status" aria-live="polite">
            <p>正在验证账户与当前空间…</p><el-skeleton :rows="4" animated />
        </div>
        <div v-else-if="accountQuery.isError.value || !account" class="models-page__recovery" role="status">
            <el-alert title="暂时无法验证当前账户与空间" :description="errorMessage(accountQuery.error.value)" type="error" :closable="false" show-icon />
            <div class="models-page__actions"><el-button :loading="accountQuery.isFetching.value" @click="accountQuery.refetch()">重试账户验证</el-button><el-button :loading="isLoggingOut" @click="signOut">退出登录</el-button></div>
        </div>
        <div v-else class="models-page__content">
            <el-alert v-if="needsVerification && !isSubmitting" class="models-page__notice" title="上次写入结果尚未确认，可能已经保存。请先刷新完整列表，比对名称、时间与模型 ID，再决定是否创建；不要重复提交。" type="warning" :closable="false" show-icon role="status" />
            <el-alert v-if="submitError && !isDialogOpen" class="models-page__notice" :title="submitError" type="warning" :closable="false" show-icon role="status" />
            <p v-if="!canCreate" class="models-page__boundary">创建仅限当前空间 owner / admin 成员；其他成员只可查看，服务地址仅管理员可见。个人空间所有者不等于系统管理员。</p>
            <div v-if="listQuery.isPending.value || listQuery.isFetching.value" role="status" aria-live="polite">
                <p>正在读取当前空间模型配置…</p><el-skeleton :rows="5" animated />
            </div>
            <div v-else-if="listQuery.isError.value" class="models-page__recovery" role="status">
                <el-alert title="模型列表读取失败，不代表空间为空" :description="listQuery.error.value?.message" type="error" :closable="false" show-icon />
                <el-button :disabled="isSubmitting" @click="retryList">重试列表</el-button>
            </div>
            <el-card v-else-if="listQuery.isSuccess.value && items.length === 0" class="models-page__empty" shadow="never">
                <el-empty description="当前空间还没有模型配置"><el-button type="primary" :disabled="!canCreate || isSubmitting || needsVerification" @click="openCreateDialog">创建模型配置</el-button></el-empty>
            </el-card>
            <ModelList v-else-if="listQuery.isSuccess.value" :items="items" :can-manage="canManage && !isSubmitting && !needsVerification" :manage="openCredentialsDialog" />
            <CreateModelDialog :key="dialogScope" v-model="isDialogOpen" :is-submitting="isSubmitting" :submit-error="submitError" :can-create="canCreate" :needs-verification="needsVerification" :submit="submit" />
            <ModelCredentialsDialog :key="`credentials:${dialogScope}`" v-model="isCredentialsOpen" :model="credentialModel" :owner-key="dialogScope" :can-manage="canManage" :on-changed="refreshAfterCredentialChange" />
        </div>
    </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import AppPageHeader from '../../components/layout/AppPageHeader.vue';
import CreateModelDialog from './components/CreateModelDialog.vue';
import ModelList from './components/ModelList.vue';
import ModelCredentialsDialog from './components/ModelCredentialsDialog.vue';
import type { ModelView } from '../../types/models';
import { errorMessage } from '../../api/client';
import { useModels } from '../../hooks/useModels';
import { useSession } from '../../hooks/useSession';
import { useSessionStore } from '../../stores/session';

const { account, accountQuery, listQuery, items, canCreate, canManage, refreshAfterCredentialChange, isSubmitting, submitError,
    needsVerification, submit, retryList, clearDraftState } = useModels();
const { signOut, isLoggingOut } = useSession();
const session = useSessionStore();
const isDialogOpen = ref(false);
const isCredentialsOpen = ref(false);
const credentialModel = ref<ModelView | null>(null);
const dialogScope = computed(() => account.value
    ? `${session.epoch}:${account.value.user.id}:${account.value.tenant.id}:${account.value.memberships.find(member => member.tenant_id === account.value?.tenant.id)?.role || 'no-membership'}`
    : `${session.epoch}:no-verified-account`);

/** 打开当前身份的新草稿；待核对时不能绕过数据层写入保护。 */
function openCreateDialog(): void {
    if (!account.value || !canCreate.value || isSubmitting.value || needsVerification.value) return;
    clearDraftState();
    isDialogOpen.value = true;
}

/** 仅管理员可打开固定模型的凭据修复入口，不提供普通编辑。@param model 当前完整列表中的模型。 */
function openCredentialsDialog(model: ModelView): void {
    if (!account.value || !canManage.value || isSubmitting.value || needsVerification.value || isDialogOpen.value
        || model.tenant_id !== account.value.tenant.id || !items.value.some(item => item.id === model.id)) return;
    credentialModel.value = model;
    isCredentialsOpen.value = true;
}

/** 身份切代或重新验证时同步关闭旧弹窗；key 变化销毁旧草稿及其迟到回调。 */
function closeStaleDialog(): void {
    isDialogOpen.value = false;
    isCredentialsOpen.value = false;
    credentialModel.value = null;
}

/** 关闭提交中的弹窗只取消接收，不能解除未知写保护或承诺服务端回滚。@param visible 当前显隐状态。 */
function handleDialogVisibility(visible: boolean): void {
    if (!visible && isSubmitting.value) clearDraftState();
}

watch(items, (models) => {
    if (!isCredentialsOpen.value || !credentialModel.value) return;
    const refreshed = models.find(item => item.id === credentialModel.value?.id);
    if (refreshed) credentialModel.value = refreshed;
    else { isCredentialsOpen.value = false; credentialModel.value = null; }
}, { flush: 'sync' });
watch(dialogScope, closeStaleDialog, { flush: 'sync' });
watch(isDialogOpen, handleDialogVisibility, { flush: 'sync' });
</script>

<style scoped lang="less">
.models-page {
    display: flex;
    flex-direction: column;
    // ProductLayout header: 56px; AppContent vertical padding: 18px on each side.
    min-height: calc(100dvh - 56px - 36px);
    min-width: 0;
    overflow-wrap: anywhere;

    &__content { display: flex; flex: 1; flex-direction: column; min-width: 0; }
    &__content > * { flex-shrink: 0; }
    &__empty {
        display: flex;
        flex: 1;
        flex-direction: column;
        & :deep(.el-card__body) { display: flex; flex: 1; align-items: center; justify-content: center; }
    }
    &__notice, &__boundary { margin-bottom: 12px; }
    &__boundary { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; }
    & :deep(.app-page-header) { flex-shrink: 0; align-items: flex-end; }
    & :deep(.app-page-header__actions) { max-width: 100%; }
    &__toolbar {
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 8px;
        .el-button + .el-button { margin-left: 0; }
    }
    &__actions { display: flex; flex-wrap: wrap; gap: 8px; }
    &__actions .el-button + .el-button { margin-left: 0; }
    &__recovery { display: grid; justify-items: start; gap: 12px; }
    &__recovery .el-alert { width: 100%; }
    & :deep(.el-alert__content) { min-width: 0; }
    & :deep(.el-alert__title) { overflow-wrap: anywhere; }

    @media (max-width: 767px) {
        & :deep(.app-page-header) { align-items: flex-start; flex-direction: column; }
    }
}
</style>
