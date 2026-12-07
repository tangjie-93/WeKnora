<template>
    <div ref="dialogHost" class="knowledge-base-list-editor-host">
        <section v-if="!editor.isOpen.value" class="knowledge-base-list-editor-host__state" role="status" aria-live="polite" :aria-busy="status === 'loading' || isFinishing">
            <p><strong>编辑名称与描述</strong> · <code>{{ selection.resourceID }}</code></p>
            <template v-if="isFinishing">
                <p>正在核对当前筛选列表；关闭不会撤销已经发送的保存。</p>
            </template>
            <template v-else-if="status === 'loading' || status === 'idle'">
                <p>正在读取最新授权详情，尚未建立可写草稿…</p>
            </template>
            <template v-else-if="status !== 'success'">
                <p>{{ initialReadMessage }}</p>
                <el-button v-if="canRetryInitial" :loading="isRetrying" @click="retryInitialRead">重试读取详情</el-button>
                <el-button v-else-if="error?.status === 401 || error?.status === 403" @click="accountQuery.refetch()">重新验证账户与空间</el-button>
            </template>
            <p v-else-if="!editor.canEdit.value">当前最新详情不允许编辑，请关闭并重新核对账户与资源。</p>
            <el-button v-else :loading="editor.isOpening.value" @click="openWhenReady">重试读取并打开编辑</el-button>
            <p v-if="editor.message.value">{{ editor.message.value }}</p>
            <p v-if="hostMessage">{{ hostMessage }}</p>
            <el-button @click="closeHost">关闭</el-button>
        </section>
        <EditKnowledgeBaseDialog :editor="editor">
            <template #current-values>
                <section class="knowledge-base-list-editor-host__current" aria-label="服务器当前值（只读）" aria-live="polite">
                    <h3>服务器当前值（只读）</h3>
                    <dl v-if="status === 'success' && detail && ownsSelection()">
                        <dt>名称</dt><dd>{{ detail.name }}</dd>
                        <dt>描述</dt><dd>{{ detail.description || '未填写描述' }}</dd>
                        <dt>文本嵌入关联</dt><dd><code>{{ detail.embedding_model_id || '无关联' }}</code> · {{ bindingLabel(detail.model_bindings.embedding) }}</dd>
                        <dt>摘要／知识问答关联</dt><dd><code>{{ detail.summary_model_id || '无关联' }}</code> · {{ bindingLabel(detail.model_bindings.summary) }}</dd>
                        <dt>更新时间</dt><dd>{{ detail.updated_at }}</dd>
                    </dl>
                    <p v-else>当前值暂不可用，请使用原核对按钮重试读取；不会用列表快照替代。</p>
                </section>
            </template>
        </EditKnowledgeBaseDialog>
    </div>
</template>

<script setup lang="ts">
import type { KnowledgeBaseModelBinding, KnowledgeBaseListEditorHostEmits, KnowledgeBaseListEditorHostProps } from '../../../types/knowledge-bases';
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, toRaw, watch } from 'vue';
import { getKnowledgeBaseWrite } from '../../../api/knowledge-base-write-state';
import { useKnowledgeBaseDetail } from '../../../hooks/useKnowledgeBaseDetail';
import { useKnowledgeBaseEdit } from '../../../hooks/useKnowledgeBaseEdit';
import EditKnowledgeBaseDialog from './EditKnowledgeBaseDialog.vue';

/** 恢复区以三态安全元数据核对关联，不返回秘密。@param binding 当前绑定。@returns 状态与安全名称。 */
function bindingLabel(binding: KnowledgeBaseModelBinding): string {
    return binding.status === 'unconfigured' ? '未配置' : binding.status === 'unavailable' ? '配置不可用'
        : `${binding.model.display_name || binding.model.name} · 已配置但未检测`;
}
const props = defineProps<KnowledgeBaseListEditorHostProps>();
const emit = defineEmits<KnowledgeBaseListEditorHostEmits>();
const selection = props.selection;
const isMounted = ref(true);
const isFinishing = ref(false);
const hostMessage = ref('');
const dialogHost = ref<HTMLDivElement>();
let openedOnce = false;
let sawOpen = false;
let finished = false;
let focusGeneration = 0;
let draftGeneration = 0;
let capturedHost: HTMLDivElement | undefined;
/** 完整选择令牌、上下文和宿主生命周期一致才拥有异步结果。@returns 是否仍属当次选择。 */
function ownsSelection(): boolean { return isMounted.value && props.isSelectionCurrent(selection); }
const resourceID = computed(() => ownsSelection() ? selection.resourceID : '');
const { account, accountQuery, detail, status, error, isRetrying, retry } = useKnowledgeBaseDetail({ resourceID });
const editor = useKnowledgeBaseEdit({ resourceID, account, accountQuery, detail, detailStatus: status,
    isDetailRetrying: isRetrying, retryDetail: retry });
const canRetryInitial = computed(() => !error.value || ![400, 401, 403, 404].includes(error.value.status));
const initialReadMessage = computed(() => status.value === 'not-found' ? '资源不存在或当前空间不可访问，请关闭后刷新列表。'
    : error.value?.status === 400 ? '资源地址无效，请关闭后重新从列表选择。'
        : error.value?.status === 401 || error.value?.status === 403 ? '账户与空间权限需要重新验证，验证会废弃本次选择。'
            : '最新详情读取失败，尚未打开草稿；可重试读取或关闭。');

/** 当前真实授权详情成功且可写才自动打开一次；失败不复活旧选择，不使用列表值。@returns 完成本实例首次打开或静默丢弃过期结果。 */
async function openWhenReady(): Promise<void> {
    if (!ownsSelection() || openedOnce || finished || status.value !== 'success' || !editor.canEdit.value
        || detail.value?.id !== selection.resourceID || detail.value.tenant_id !== selection.tenantID) return;
    openedOnce = true;
    try {
        await editor.open();
        if (!ownsSelection()) return;
        if (!editor.isOpen.value) openedOnce = false;
    } catch {
        if (ownsSelection()) { openedOnce = false; hostMessage.value = '编辑准备尚未完成，请关闭后重新选择；不会自动保存。'; }
    }
}
/** 首读重试仅复用原只读 Hook 的互斥与真实 GET；失败由当前安全状态展示。@returns 过期分支不更新反馈或锁。 */
async function retryInitialRead(): Promise<void> {
    if (!ownsSelection() || isRetrying.value || !canRetryInitial.value || openedOnce || finished) return;
    try {
        await retry();
        if (!ownsSelection()) return;
        await openWhenReady();
        if (!ownsSelection()) return;
    } catch {
        if (ownsSelection()) hostMessage.value = '最新详情尚未读取，请重试或关闭。';
    }
}
/** 单次收尾：确认保存或保留未知标记的关闭才真查列表；失败不反转写结果，不清注册。@returns 只释放本选择，晚到成功失败均无副作用。 */
async function finishHost(): Promise<void> {
    if (!ownsSelection() || finished) return;
    finished = true;
    const verified = editor.phase.value === 'verified';
    const ownerKey = JSON.stringify([selection.epoch, selection.userID, selection.tenantID, selection.resourceID]);
    const marker = getKnowledgeBaseWrite(ownerKey);
    const needsList = verified || !!marker;
    let feedback = verified ? editor.message.value || '已保存并读取核对。'
        : marker?.state === 'committed-unread' ? '已保存，详情尚未核对；关闭不是回滚，再次选择此资源只恢复读取。'
            : marker ? '保存结果仍需核对；关闭不是回滚，再次选择此资源会保留读取保护。' : '';
    if (needsList) {
        isFinishing.value = true;
        try {
            const refreshed = await props.refreshList(selection);
            if (!ownsSelection()) return;
            if (!refreshed) feedback += verified ? '列表刷新失败，请重试列表，不要再次保存。' : '列表刷新尚未确认，请重试列表。';
        } catch {
            if (!ownsSelection()) return;
            feedback += verified ? '列表刷新失败，请重试列表，不要再次保存。' : '列表刷新尚未确认，请重试列表。';
        } finally {
            if (ownsSelection()) isFinishing.value = false;
        }
    }
    if (ownsSelection()) emit('release', selection.token, feedback);
}
/** 首读或收尾均可关闭；发送后先委托原 Hook 保留标记，已排队收尾不重复发列表请求。 */
function closeHost(): void {
    if (!ownsSelection()) return;
    if (isFinishing.value) {
        emit('release', selection.token, '已结束本次编辑；已发送的保存不会撤销，请核对当前列表与资源。');
        return;
    }
    if (editor.isOpen.value) editor.close();
    void finishHost();
}
/** 只接管自动聚焦，不破坏键盘陷阱；每次等待核对选择、草稿引用及开关代际。@param event 原生焦点事件。@returns 仅当前首开聚焦名称或禁用时表单，关闭由父级精确返原卡。 */
async function handleDialogFocus(event: Event): Promise<void> {
    event.preventDefault();
    if (!ownsSelection() || event.type !== 'focus-trap.focus-after-trapped' || !editor.isOpen.value) return;
    const generation = focusGeneration;
    const draftVersion = draftGeneration;
    const draft = toRaw(editor.draft.value);
    const target = event.target;
    await nextTick();
    if (!ownsSelection() || generation !== focusGeneration || draftVersion !== draftGeneration
        || draft !== toRaw(editor.draft.value) || !editor.isOpen.value || !editor.canEdit.value
        || !(target instanceof HTMLElement) || !target.isConnected || !capturedHost?.contains(target)) return;
    const active = document.activeElement;
    if (active && active !== document.body && !capturedHost.contains(active)
        && active.closest<HTMLElement>('.knowledge-base-actions-menu, .knowledge-base-actions-menu__panel')?.dataset.resourceId !== selection.resourceID) return;
    const input = target.querySelector<HTMLInputElement>('input[name="name"]');
    if (input && !input.disabled) input.focus({ preventScroll: true });
    else input?.form?.focus({ preventScroll: true });
}
/** 草稿只跟踪原始引用而不复制，关闭重开使待聚焦任务失效。 */
watch(() => toRaw(editor.draft.value), () => { draftGeneration += 1; focusGeneration += 1; }, { flush: 'sync' });
watch(editor.isOpen, (open) => { focusGeneration += 1; if (open) sawOpen = true; }, { flush: 'sync' });
/** 同步废弃时先关闭原 Hook 保存飞行标记，避免等下一 tick 才卸载。 */
watch(() => props.isSelectionCurrent(selection), current => {
    if (!current) { focusGeneration += 1; editor.close(); }
}, { flush: 'sync' });
watch([status, editor.canEdit], () => { void openWhenReady(); }, { flush: 'post', immediate: true });
/** 原 Hook 同步 close 后才写 verified，post-flush 收尾不得误认取消；初始 false 不卸载宿主。 */
watch([editor.isOpen, editor.phase], ([open]) => {
    if (sawOpen && !open && ownsSelection()) void finishHost();
}, { flush: 'post' });
/** 在弹窗非传送宿主捕获非冒泡焦点事件。 */
onMounted(() => {
    capturedHost = dialogHost.value;
    capturedHost?.addEventListener('focus-trap.focus-after-trapped', handleDialogFocus, true);
    capturedHost?.addEventListener('focus-trap.focus-after-released', handleDialogFocus, true);
});
/** 卸载前同步失效，原 Hook 自行保留已派发标记，不清其他资源。 */
onBeforeUnmount(() => { isMounted.value = false; focusGeneration += 1; draftGeneration += 1; });
/** 子陷阱卸载后才移除监听，旧 released 无权聚焦新卡。 */
onUnmounted(() => {
    capturedHost?.removeEventListener('focus-trap.focus-after-trapped', handleDialogFocus, true);
    capturedHost?.removeEventListener('focus-trap.focus-after-released', handleDialogFocus, true);
});
</script>

<style scoped lang="less">
.knowledge-base-list-editor-host {
    min-width: 0;
    overflow-wrap: anywhere;

    &__state { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin: 12px 0; padding: 12px; border: 1px solid var(--el-border-color); border-radius: var(--el-border-radius-base); }
    &__state p { flex-basis: 100%; margin: 0; }
    &__current {
        min-width: 0;
        padding: 12px;
        border: 1px solid var(--el-border-color);
        border-radius: var(--el-border-radius-base);
        line-height: 1.6;
        white-space: pre-wrap;

        & h3 { margin: 0 0 8px; font-size: 14px; }
        & dl { margin: 0; }
        & dt { color: var(--el-text-color-secondary); }
        & dd { margin: 0 0 8px; }
    }
}
</style>
