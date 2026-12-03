<template>
    <el-dialog class="edit-knowledge-base-dialog" title="编辑名称与描述" width="min(560px, calc(100vw - 24px))" :model-value="editor.isOpen.value" :before-close="closeDialog" :close-on-click-modal="false" :append-to-body="false" @update:model-value="updateVisibility">
        <form class="edit-knowledge-base-dialog__form" tabindex="-1" :aria-busy="isBusy" :aria-describedby="`${id}-notice`" novalidate @submit.prevent="editor.submit()">
            <div class="edit-knowledge-base-dialog__field">
                <label :for="`${id}-name`">名称 <span aria-hidden="true">*</span></label>
                <input :id="`${id}-name`" v-model="editor.draft.value.name" name="name" type="text" autocomplete="off" required :disabled="isInputDisabled" :aria-invalid="!!editor.nameError.value" :aria-describedby="`${id}-name-help ${id}-name-error`" />
                <small :id="`${id}-name-help`">名称，最多 {{ KNOWLEDGE_BASE_FORM_NAME_LIMIT }} 个字符。{{ editor.nameLength.value }} / {{ KNOWLEDGE_BASE_FORM_NAME_LIMIT }}</small>
                <small v-if="editor.nameLength.value > KNOWLEDGE_BASE_FORM_NAME_LIMIT && !editor.nameError.value">原有内容保留，修改时按当前上限。</small>
                <p :id="`${id}-name-error`" class="edit-knowledge-base-dialog__error" aria-live="polite">{{ editor.nameError.value }}</p>
            </div>
            <div class="edit-knowledge-base-dialog__field">
                <label :for="`${id}-description`">描述</label>
                <textarea :id="`${id}-description`" v-model="editor.draft.value.description" name="description" rows="5" :disabled="isInputDisabled" :aria-invalid="!!editor.descriptionError.value" :aria-describedby="`${id}-description-help ${id}-description-error`" />
                <small :id="`${id}-description-help`">最多 {{ KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT }} 个字符，可换行，留空可清空。{{ editor.descriptionLength.value }} / {{ KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT }}</small>
                <small v-if="editor.descriptionLength.value > KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT && !editor.descriptionError.value">原有内容保留，修改时按当前上限。</small>
                <p :id="`${id}-description-error`" class="edit-knowledge-base-dialog__error" aria-live="polite">{{ editor.descriptionError.value }}</p>
            </div>
            <div v-if="statusMessage" class="edit-knowledge-base-dialog__feedback" role="status" aria-live="polite" aria-atomic="true">
                <p>{{ statusMessage }}</p>
            </div>
            <details v-if="showRecoveryDetails && editor.isOpen.value" :key="recoveryViewGeneration" class="edit-knowledge-base-dialog__recovery">
                <summary>查看服务器当前值</summary>
                <slot name="current-values" />
                <p class="edit-knowledge-base-dialog__notice">展开不代表已核对。读取只证明当时的值，不能确认原保存是否完成，也不能排除并发或迟到写入；结果未确认时，读取成功后仍需明确“核对并继续编辑”。</p>
                <p v-if="editor.message.value" class="edit-knowledge-base-dialog__notice">{{ editor.message.value }}</p>
            </details>
            <p :id="`${id}-notice`" class="edit-knowledge-base-dialog__notice">提交后关闭不会撤销保存。</p>
            <div class="edit-knowledge-base-dialog__actions">
                <el-button native-type="button" @click="closeDialog">{{ isBusy || needsVerification ? '关闭' : '取消' }}</el-button>
                <el-button v-if="needsVerification || editor.isVerifying.value" native-type="button" :loading="editor.isVerifying.value" :disabled="isBusy" @click="editor.verify()">{{ editor.phase.value === 'saved-unread' ? '重试读取详情' : '读取当前值核对' }}</el-button>
                <el-button v-if="editor.phase.value === 'uncertain'" native-type="button" :disabled="isBusy" @click="editor.acknowledgeVerification()">核对并继续编辑</el-button>
                <el-button native-type="submit" type="primary" :loading="editor.isSubmitting.value" :disabled="!editor.canSubmit.value || isBusy">保存修改</el-button>
            </div>
        </form>
    </el-dialog>
</template>

<script setup lang="ts">
import type { EditKnowledgeBaseDialogProps } from '../../../types/knowledge-bases';
import { KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT, KNOWLEDGE_BASE_FORM_NAME_LIMIT } from '../../../types/knowledge-bases';
import { computed, ref, toRaw, useId, watch } from 'vue';

const props = defineProps<EditKnowledgeBaseDialogProps>();
const id = `knowledge-base-edit-${useId()}`;
/** 字段禁用与提交互斥全部派生自编辑 Hook，不另设本地提交状态。@returns 是否有保存或核对正在进行。 */
const isBusy = computed(() => props.editor.isSubmitting.value || props.editor.isVerifying.value);
/** 未知与已提交未读只允许核对，不能改变待比较草稿。@returns 是否需先核对。 */
const needsVerification = computed(() => ['uncertain', 'saved-unread'].includes(props.editor.phase.value));
// 仅保存本草稿的恢复展示语义，不复制写状态；实际 verify 会短暂切到 verifying。
const isRecoveryView = ref(false);
const recoveryViewGeneration = ref(0);
/** 新草稿或关闭重建折叠 DOM，不继承上一次展开；绝不调用读取、确认或注册表动作。 */
watch(() => [props.editor.isOpen.value, toRaw(props.editor.draft.value)] as const, () => {
    isRecoveryView.value = false;
    recoveryViewGeneration.value += 1;
}, { flush: 'sync' });
/** 只有真实恢复阶段进入核对才保留展示，普通保存后的 verifying 不冒充异常。 */
watch([props.editor.isOpen, props.editor.phase], ([open, phase]) => {
    if (!open) isRecoveryView.value = false;
    else if (phase === 'uncertain' || phase === 'saved-unread') isRecoveryView.value = true;
    else if (phase !== 'verifying') isRecoveryView.value = false;
}, { flush: 'sync', immediate: true });
const showRecoveryDetails = computed(() => needsVerification.value
    || props.editor.phase.value === 'verifying' && isRecoveryView.value);
/** 优先保留实际读取进度；异常简短提示，不重复常驻长安全文案。@returns 当前安全状态文案。 */
const statusMessage = computed(() => {
    if (props.editor.isVerifying.value) return '正在读取当前值…';
    if (props.editor.isSubmitting.value) return '正在保存…';
    if (props.editor.phase.value === 'uncertain') return '结果未确认，请先读取核对，勿重复保存。';
    if (props.editor.phase.value === 'saved-unread') return '已保存，重试读取即可。';
    return props.editor.message.value;
});
/** 字段编辑只在 Hook 允许的编辑阶段开放。@returns 字段是否禁用。 */
const isInputDisabled = computed(() => isBusy.value || needsVerification.value || !props.editor.canEdit.value);

/** 所有关闭入口统一委托 Hook；飞行关闭不是服务端回滚，也不在组件里处理成功。 */
function closeDialog(): void {
    if (props.editor.isOpen.value) props.editor.close();
}
/** 组件模型关闭只能改变 Hook 生命周期，不复制显隐状态。@param visible Element 请求的可见状态。 */
function updateVisibility(visible: boolean): void {
    if (!visible) closeDialog();
}
</script>

<style scoped lang="less">
.edit-knowledge-base-dialog {
    &__form { display: grid; min-width: 0; gap: 16px; overflow-wrap: anywhere; }
    &__field {
        display: grid;
        min-width: 0;
        gap: 6px;

        & label { color: var(--el-text-color-primary); font-weight: 600; }
        & input,
        & textarea {
            box-sizing: border-box;
            width: 100%;
            min-width: 0;
            border: 1px solid var(--el-border-color);
            border-radius: var(--el-border-radius-base);
            padding: 9px 12px;
            background: var(--el-fill-color-blank);
            color: var(--el-text-color-primary);
            font: inherit;
            line-height: 1.6;

            &:disabled { background: var(--el-disabled-bg-color); color: var(--el-disabled-text-color); cursor: not-allowed; }
            &[aria-invalid='true'] { border-color: var(--el-color-danger); }
        }
        & textarea { resize: vertical; overflow-wrap: anywhere; white-space: pre-wrap; }
        & small { color: var(--el-text-color-secondary); line-height: 1.6; }
    }
    &__error { margin: 0; color: var(--el-color-danger); font-size: 12px; line-height: 1.6; }
    &__error:empty { display: none; }
    &__feedback { color: var(--el-text-color-primary); line-height: 1.7; white-space: pre-wrap; }
    &__feedback p { margin: 0; }
    &__notice { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; }
    &__recovery {
        min-width: 0;
        line-height: 1.7;

        & summary { cursor: pointer; color: var(--el-text-color-regular); }
        & > :not(summary) { margin-top: 10px; }
    }
    &__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
    &__actions .el-button + .el-button { margin-left: 0; }
    &__form :focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 3px; }

    @media (max-width: 480px) {
        &__actions .el-button { max-width: 100%; height: auto; min-height: 32px; white-space: normal; overflow-wrap: anywhere; }
    }
}
</style>
