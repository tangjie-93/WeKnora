<template>
    <div ref="dialogHost" class="delete-knowledge-base-dialog">
        <el-dialog :model-value="true" title="确认删除知识库" width="min(520px, calc(100vw - 32px))" :teleported="false" :append-to-body="false" :close-on-click-modal="false" :show-close="false" @close="deletion.close">
            <p>仅支持严格空知识库。存在文档、分块、共享或其他关联时会拒绝，不执行异步或级联清理。</p>
            <p v-if="status === 'success' && detail">确定删除「<strong>{{ detail.name }}</strong>」吗？此操作不可撤销。</p>
            <p v-else-if="status === 'loading' || status === 'idle'" role="status">正在读取最新授权详情，尚不能确认删除…</p>
            <p v-else role="status">{{ error?.message || '详情当前不可见；不会使用列表快照确认删除。' }}</p>
            <p v-if="deletion.message.value" role="status" aria-live="polite">{{ deletion.message.value }}</p>
            <template #footer>
                <el-button ref="cancelButton" @click="deletion.close">取消</el-button>
                <el-button :disabled="deletion.isBusy.value || isRetrying" @click="deletion.read">仅重试读取</el-button>
                <el-button v-if="!deletion.locked.value" type="danger" :disabled="!deletion.canSubmit.value" :loading="deletion.isBusy.value" @click="deletion.submit">确认删除</el-button>
            </template>
        </el-dialog>
    </div>
</template>

<script setup lang="ts">
import type { ButtonInstance } from 'element-plus';
import type { KnowledgeBaseListEditorHostEmits, KnowledgeBaseListEditorHostProps } from '../../../types/knowledge-bases';
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref } from 'vue';
import { useKnowledgeBaseDetail } from '../../../hooks/useKnowledgeBaseDetail';
import { useKnowledgeBaseDelete } from '../../../hooks/useKnowledgeBaseDelete';

const props = defineProps<KnowledgeBaseListEditorHostProps>();
const emit = defineEmits<KnowledgeBaseListEditorHostEmits>();
const selection = props.selection;
const dialogHost = ref<HTMLDivElement>();
const cancelButton = ref<ButtonInstance>();
let capturedHost: HTMLDivElement | undefined;
let disposed = false;
let focusGeneration = 0;
const resourceID = computed(() => !disposed && props.isSelectionCurrent(selection) ? selection.resourceID : '');
const { account, accountQuery, detail, status, error, retry, isRetrying } = useKnowledgeBaseDetail({ resourceID });
const deletion = useKnowledgeBaseDelete({ selection, isSelectionCurrent: props.isSelectionCurrent,
    refreshList: props.refreshList, account, accountQuery, detail, detailStatus: status, retryDetail: retry,
    /** 只转发当前选择收尾，由父级精确返焦。@param token 原选择。@param feedback 安全提示。 */
    release: (token, feedback) => emit('release', token, feedback) });

/** 拦截默认聚焦与延迟返焦，首开仅聚焦取消，保留 Element Tab/Escape 陷阱。@param event 陷阱事件。@returns 过期或主动移焦不抢焦。 */
async function handleFocus(event: Event): Promise<void> {
    event.preventDefault();
    if (event.type !== 'focus-trap.focus-after-trapped' || disposed || !props.isSelectionCurrent(selection)) return;
    const generation = focusGeneration;
    await nextTick();
    if (disposed || generation !== focusGeneration || !props.isSelectionCurrent(selection)) return;
    const active = document.activeElement;
    if (active && active !== document.body && !capturedHost?.contains(active)
        && active.closest<HTMLElement>('.knowledge-base-actions-menu, .knowledge-base-actions-menu__panel')?.dataset.resourceId !== selection.resourceID) return;
    cancelButton.value?.$el?.focus({ preventScroll: true });
}
/** 非传送宿主捕获默认聚焦，读取期间仍可安全取消。 */
onMounted(() => {
    capturedHost = dialogHost.value;
    capturedHost?.addEventListener('focus-trap.focus-after-trapped', handleFocus, true);
    capturedHost?.addEventListener('focus-trap.focus-after-released', handleFocus, true);
});
/** 卸载先废弃焦点任务，删除 Hook 自行保留飞行标记。 */
onBeforeUnmount(() => { disposed = true; focusGeneration += 1; });
/** 子陷阱释放后清理捕获监听，不触及其他弹窗。 */
onUnmounted(() => {
    capturedHost?.removeEventListener('focus-trap.focus-after-trapped', handleFocus, true);
    capturedHost?.removeEventListener('focus-trap.focus-after-released', handleFocus, true);
});
</script>

<style scoped lang="less">
.delete-knowledge-base-dialog {
    min-width: 0;
    overflow-wrap: anywhere;
    & p { line-height: 1.7; }
    & :deep(.el-dialog__footer) { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
    & :deep(.el-button + .el-button) { margin-left: 0; }
}
</style>
