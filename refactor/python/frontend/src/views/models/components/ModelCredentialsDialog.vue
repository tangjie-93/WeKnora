<template>
    <el-dialog :model-value="modelValue" class="model-credentials-dialog" title="模型密钥与检测" width="min(560px, calc(100vw - 32px))" align-center append-to-body trap-focus
        @update:model-value="updateVisibility" @opened="focusKey" @close="updateVisibility(false)" @close-auto-focus="restoreFocus">
        <template v-if="model">
            <h3>{{ model.display_name || model.name }}</h3>
            <p class="model-credentials-dialog__target">{{ model.parameters.base_url }}</p>
            <p>API Key：{{ model.credentials.api_key.configured ? '已配置（不会回填）' : '未配置或历史凭据需重新录入' }}</p>
            <el-form label-position="top" @submit.prevent="replaceKey">
                <el-form-item label="新 API Key" for="model-replacement-key" :error="keyError">
                    <el-input id="model-replacement-key" v-model="apiKey" type="password" show-password autocomplete="new-password" placeholder="重新录入，原密钥不可见" :disabled="isBusy" />
                </el-form-item>
                <p v-if="needsVerification || hasUnknownWrite" class="model-credentials-dialog__notice" role="status">上次凭据写入结果待核对。请刷新列表；配置标记不能证明密钥版本，需要明确重新录入后才能再次使用已存检测。不会自动重发。</p>
                <p v-if="error || localError" class="model-credentials-dialog__notice" role="alert">{{ error || localError }}</p>
                <div class="model-credentials-dialog__actions">
                    <el-button native-type="submit" :disabled="!canManage || isBusy || !apiKey">{{ model.credentials.api_key.configured ? '替换密钥' : '配置密钥' }}</el-button>
                    <el-button native-type="button" :disabled="!canManage || isBusy" @click="clearKey">清除密钥</el-button>
                </div>
            </el-form>
            <p class="model-credentials-dialog__notice">检测会发送少量请求，可能产生费用；仅使用上方已保存的完整配置。</p>
            <p v-if="apiKey" class="model-credentials-dialog__notice">新密钥需先单独保存，再检测已存凭据。</p>
            <p class="model-credentials-dialog__notice" role="status" aria-live="polite">{{ connectionMessage }}</p>
            <el-button v-if="isChecking" @click="invalidate">取消接收检测</el-button>
            <el-button v-else :disabled="!canManage || isBusy || !!apiKey || needsVerification || hasUnknownWrite" @click="checkStored">检测已存配置</el-button>
        </template>
        <template #footer><el-button @click="updateVisibility(false)">关闭</el-button></template>
    </el-dialog>
</template>

<script setup lang="ts">
import type { ModelCredentialsDialogEmits, ModelCredentialsDialogProps } from '../../../types/models';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { useModelConnection } from '../../../hooks/useModelConnection';
import { useModelCredentials } from '../../../hooks/useModelCredentials';

const props = defineProps<ModelCredentialsDialogProps>();
const emit = defineEmits<ModelCredentialsDialogEmits>();
const apiKey = ref('');
const keyError = ref('');
const localError = ref('');
const isConfirming = ref(false);
const hasUnknownWrite = ref(false);
const ownerKey = computed(() => props.ownerKey);
const selectedModelId = computed(() => props.model?.id ?? null);
const canManage = computed(() => props.canManage && props.modelValue && !!props.model);
const enabled = computed(() => canManage.value);
const { isChecking, result, check, invalidate, reset: resetConnection } = useModelConnection({ ownerKey, enabled });
const { isSaving, needsVerification, error, replace, clear, reset: resetCredentials } = useModelCredentials({ ownerKey, selectedModelId, canManage, onChanged: refreshChanged });
const isBusy = computed(() => isSaving.value || isChecking.value || isConfirming.value);
const connectionMessage = computed(() => result.value.state === 'idle' ? '未检测'
    : result.value.state === 'stale' ? '凭据或配置已变化，之前的检测结果已过期。'
        : result.value.state === 'testing' ? '正在检测已存配置…' : `${result.value.state === 'success' ? '本次检测成功' : '本次检测未通过'}：${result.value.message}`);
let generation = 0;
let isMounted = true;
let expectedRefreshModelId: string | null = null;
let activeOperationModelId: string | null = null;
let operationSequence = 0;
let activeOperationSequence = 0;
let trigger: HTMLElement | null = null;

/** 凭据成功或未知后的完整列表刷新；不把 configured 当作版本确认。@returns 页面提供 owner-safe 刷新，失败交给 hook 显示。 */
async function refreshChanged(): Promise<void> {
    expectedRefreshModelId = activeOperationModelId;
    invalidate();
    await props.onChanged();
}

/** 更新可见性；关闭立即取消接收与丢弃秘密，绝不重发写请求。@param visible 目标显隐。 */
function updateVisibility(visible: boolean): void {
    if (!visible) resetDraft();
    emit('update:modelValue', visible);
}

/** 关闭或身份切代时清空瞬时输入；未知状态由 hook 保留，不以列表标记解除。 */
function resetDraft(): void {
    generation += 1;
    apiKey.value = '';
    keyError.value = '';
    localError.value = '';
    isConfirming.value = false;
    expectedRefreshModelId = null;
    activeOperationModelId = null;
    operationSequence += 1;
    activeOperationSequence = 0;
    resetConnection();
    resetCredentials();
    hasUnknownWrite.value = needsVerification.value;
}

/** 已打开时聚焦密钥输入，关闭或卸载后不抢焦点。@returns 完成焦点设置。 */
async function focusKey(): Promise<void> {
    const captured = generation;
    await nextTick();
    if (isMounted && props.modelValue && captured === generation) document.getElementById('model-replacement-key')?.focus();
}

/** 恢复实际触发按钮；旧身份或入口消失时回到当前内容区。@returns 完成焦点恢复。 */
async function restoreFocus(): Promise<void> {
    const captured = generation;
    await nextTick();
    if (!isMounted || props.modelValue || captured !== generation) return;
    if (trigger?.isConnected && !(trigger instanceof HTMLButtonElement && trigger.disabled)) trigger.focus();
    else document.getElementById('product-content')?.focus();
}

/** 确认后单次替换或清除；所有 await 后核对完整归属，失败清 Key，未知禁止使用旧凭据检测。@param isClear 是否显式清除。@returns 不向模板抛错，保留安全反馈。 */
async function changeKey(isClear: boolean): Promise<void> {
    if (!canManage.value || isBusy.value || !props.model) return;
    keyError.value = '';
    if (!isClear && (!/^[\x21-\x7e]{1,4096}$/.test(apiKey.value) || apiKey.value.startsWith('enc:') || /[*•●]/.test(apiKey.value))) {
        keyError.value = '请录入不含空白的真实密钥，不能使用密文或掩码。';
        return;
    }
    const captured = generation;
    const owner = ownerKey.value;
    const id = props.model.id;
    activeOperationModelId = id;
    const operation = ++operationSequence;
    activeOperationSequence = operation;
    isConfirming.value = true;
    localError.value = '';
    try {
        await ElMessageBox.confirm(isClear ? '确认清除已保存的 API Key？' : '确认使用本次重新录入的 API Key 替换已存凭据？', '确认密钥变更',
            { type: 'warning', confirmButtonText: isClear ? '清除' : '保存新密钥', cancelButtonText: '取消' });
        if (!isMounted || captured !== generation || owner !== ownerKey.value || !canManage.value || props.model?.id !== id
            || activeOperationSequence !== operation) return;
        invalidate();
        const pending = isClear ? clear(id) : replace(id, apiKey.value);
        apiKey.value = '';
        const confirmed = await pending;
        if (!isMounted || owner !== ownerKey.value || !canManage.value || props.model?.id !== id
            || activeOperationSequence !== operation) return;
        const refreshedByThisOperation = expectedRefreshModelId === id;
        if (!refreshedByThisOperation && captured !== generation) return;
        hasUnknownWrite.value = !confirmed;
        localError.value = confirmed ? (isClear ? '密钥已清除。' : '新密钥已保存，请重新检测。') : '变更未确认，请核对列表并明确重新录入，不要自动重发。';
    } catch {
        if (isMounted && captured === generation && owner === ownerKey.value && activeOperationSequence === operation) apiKey.value = '';
    } finally {
        if (isMounted && owner === ownerKey.value && activeOperationModelId === id && activeOperationSequence === operation) {
            activeOperationModelId = null;
            expectedRefreshModelId = null;
            activeOperationSequence = 0;
            isConfirming.value = false;
        }
    }
}

/** 显式替换按钮与回车共用单发入口。@returns 变更处理完成。 */
async function replaceKey(): Promise<void> { await changeKey(false); }
/** 显式清除入口，结果未知时不重复发送。@returns 变更处理完成。 */
async function clearKey(): Promise<void> { await changeKey(true); }

/** 使用不可编辑的已存完整配置检测，不携带草稿密钥。@returns hook 隔离旧响应，检测不触发保存。 */
async function checkStored(): Promise<void> {
    const model = props.model;
    if (!canManage.value || !model || isBusy.value || apiKey.value || needsVerification.value || hasUnknownWrite.value) return;
    await check({ type: model.type, source: model.source, provider: model.parameters.provider,
        modelName: model.name, baseUrl: model.parameters.base_url, modelId: model.id });
}

/** 身份或权限切代时关闭旧弹框，避免旧确认对新身份写入。 */
function closeInvalidOwner(): void { trigger = null; updateVisibility(false); }

watch(apiKey, invalidate, { flush: 'sync' });
watch(selectedModelId, resetDraft, { flush: 'sync' });
watch(() => props.model, () => {
    generation += 1;
    isConfirming.value = false;
    invalidate();
}, { flush: 'sync' });
watch(needsVerification, value => { if (value) { hasUnknownWrite.value = true; apiKey.value = ''; invalidate(); } }, { flush: 'sync' });
watch(ownerKey, closeInvalidOwner, { flush: 'sync' });
watch(() => props.canManage, value => { if (!value) closeInvalidOwner(); }, { flush: 'sync' });
watch(() => props.modelValue, value => {
    if (value) trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    else resetDraft();
}, { flush: 'sync', immediate: true });
onBeforeUnmount(() => { isMounted = false; resetDraft(); trigger = null; });
</script>

<style scoped lang="less">
:global(.model-credentials-dialog.el-dialog) { display: flex; flex-direction: column; max-height: calc(100dvh - 48px); padding: 0; overflow: hidden; border-radius: 12px; }
:global(.model-credentials-dialog .el-dialog__header) { flex-shrink: 0; margin: 0; padding: 20px; border-bottom: 1px solid var(--el-border-color-lighter); }
:global(.model-credentials-dialog .el-dialog__body) { min-height: 0; overflow-y: auto; padding: 0 20px 20px; overscroll-behavior: contain; }
:global(.model-credentials-dialog .el-dialog__footer) { flex-shrink: 0; padding: 16px 20px; border-top: 1px solid var(--el-border-color-lighter); }
.model-credentials-dialog {
    &__target { overflow-wrap: anywhere; color: var(--el-text-color-secondary); }
    &__notice { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
    &__actions { display: flex; flex-wrap: wrap; gap: 8px; .el-button + .el-button { margin-left: 0; } }
    @media (max-width: 480px) { &__actions .el-button { flex: 1; min-height: 40px; } }
}
</style>
