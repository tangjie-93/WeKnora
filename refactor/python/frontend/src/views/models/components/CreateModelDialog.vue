<template>
    <el-dialog :model-value="modelValue" class="create-model-dialog" title="添加模型" width="min(680px, calc(100vw - 32px))" align-center append-to-body trap-focus
        @update:model-value="updateVisibility" @opened="focusName" @close="updateVisibility(false)" @close-auto-focus="restoreFocus">
        <el-form id="create-model-form" class="create-model-dialog__form" label-position="top" @submit.prevent="handleSubmit">
            <el-radio-group
                class="create-model-dialog__types"
                aria-label="模型用途"
                :model-value="modelType"
                :disabled="isBusy || isChanging"
                @update:model-value="changeType"
            >
                <el-radio-button v-for="choice in modelTypeChoices" :key="choice.value" :value="choice.value">
                    {{ choice.label }}
                </el-radio-button>
            </el-radio-group>
            <p v-if="typeError" class="create-model-dialog__notice" role="alert">{{ typeError }}</p>
            <section class="create-model-dialog__section" aria-labelledby="model-type-title">
                <h3 id="model-type-title">模型厂商与用途</h3>
                <el-form-item label="模型厂商" for="model-provider" required>
                    <el-select id="model-provider" :model-value="provider" :disabled="isBusy || isChanging || isLoading" @update:model-value="changeProvider">
                        <el-option v-for="choice in providers" :key="choice.value" :label="choice.label" :value="choice.value" />
                    </el-select>
                </el-form-item>
                <p v-if="isLoading" role="status">正在读取厂商目录…</p>
                <div v-if="loadError" role="alert">{{ loadError }} <el-button text @click="reloadProviders">重试目录</el-button></div>
            </section>
            <section class="create-model-dialog__section" aria-labelledby="model-connection-title">
                <h3 id="model-connection-title">接入配置</h3>
                <el-form-item label="模型名称" for="model-name" :error="nameError" required>
                    <el-input id="model-name" v-model="name" placeholder="例如：my-chat-model" autocomplete="off" :disabled="isBusy || isChanging" :aria-invalid="!!nameError" aria-describedby="model-name-help" />
                    <small id="model-name-help">填写服务实际使用的模型标识。</small>
                </el-form-item>
                <el-form-item label="服务地址" for="model-base-url" :error="baseUrlError" required>
                    <el-input id="model-base-url" v-model="baseUrl" placeholder="https://models.example.com/v1" autocomplete="off" :disabled="isBusy || isChanging" :aria-invalid="!!baseUrlError" aria-describedby="model-base-url-help" />
                    <small id="model-base-url-help">填写完整服务地址，不要附带密钥或查询参数。</small>
                </el-form-item>
                <el-form-item label="API Key" for="model-api-key" :error="apiKeyError">
                    <el-input id="model-api-key" v-model="apiKey" type="password" show-password autocomplete="new-password" :disabled="isBusy || isChanging" placeholder="可留空，稍后配置" />
                </el-form-item>
                <p class="create-model-dialog__notice">检测会发送少量请求，可能产生费用。</p>
                <p v-if="result.state !== 'idle'" class="create-model-dialog__notice" role="status" aria-live="polite">{{ connectionMessage }}</p>
            </section>
            <details ref="optionalSettings" class="create-model-dialog__optional">
                <summary>可选设置<span>显示名称、描述</span></summary>
                <div class="create-model-dialog__optional-fields">
                    <el-form-item label="显示名称" for="model-display-name" :error="displayNameError">
                        <el-input id="model-display-name" v-model="displayName" placeholder="留空则使用模型名称" autocomplete="off" :disabled="isBusy || isChanging" :aria-invalid="!!displayNameError" aria-describedby="model-display-name-help" />
                        <small id="model-display-name-help">最多 255 字符，无首尾空白或控制字符。</small>
                    </el-form-item>
                    <el-form-item label="描述" for="model-description" :error="descriptionError">
                        <el-input id="model-description" v-model="description" placeholder="可选，记录模型用途" type="textarea" :rows="3" :disabled="isBusy || isChanging" :aria-invalid="!!descriptionError" aria-describedby="model-description-help" />
                        <small id="model-description-help">最多300字，可换行或使用制表符；原样保存，不要填写秘密。</small>
                    </el-form-item>
                </div>
            </details>
            <p v-if="hasValidated && (nameError || displayNameError || typeError || baseUrlError || descriptionError)" class="create-model-dialog__notice" role="alert">未提交：请检查上方标记的字段错误。</p>
            <el-alert v-if="needsVerification && !isBusy" title="写入结果尚未确认：请关闭弹框，刷新完整列表并核对名称、时间和模型 ID，不能重复提交。" type="warning" :closable="false" show-icon role="status" />
            <el-alert v-if="submitError || localError" :title="submitError || localError" type="warning" :closable="false" show-icon role="status" />
        </el-form>
        <template #footer>
            <div class="create-model-dialog__actions">
                <el-button v-if="isChecking" native-type="button" @click="invalidate">取消接收检测</el-button>
                <el-button v-else native-type="button" :disabled="isBusy || isChanging || !canCreate || !selectedProvider || isLoading || !!loadError" @click="handleCheck">检测连接</el-button>
                <el-button native-type="button" @click="updateVisibility(false)">{{ isBusy ? '关闭' : '取消' }}</el-button>
                <el-button native-type="submit" form="create-model-form" type="primary" :loading="isBusy" :disabled="!canCreate || isBusy || isChanging || isChecking || needsVerification || !selectedProvider || isLoading || !!loadError">保存配置</el-button>
            </div>
        </template>
    </el-dialog>
</template>

<script setup lang="ts">
import type { CreateModelDialogEmits, CreateModelDialogProps, ModelType, ProviderID } from '../../../types/models';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { useModelConnection } from '../../../hooks/useModelConnection';
import { useCurrentAccount } from '../../../hooks/useSession';
import { useSessionStore } from '../../../stores/session';

const props = defineProps<CreateModelDialogProps>();
const emit = defineEmits<CreateModelDialogEmits>();
const name = ref('');
const displayName = ref('');
const modelType = ref<ModelType>('KnowledgeQA');
const baseUrl = ref('');
const description = ref('');
const optionalSettings = ref<HTMLDetailsElement>();
const modelTypeLabels = [
    { value: 'KnowledgeQA', label: '知识问答' },
    { value: 'Embedding', label: '文本嵌入' },
    { value: 'Rerank', label: '重排序' },
];
const provider = ref<ProviderID>('generic');
const apiKey = ref('');
const isChanging = ref(false);
const session = useSessionStore();
const { account } = useCurrentAccount();
const ownerKey = computed(() => `${session.epoch}:${account.value?.user.id || ''}:${account.value?.tenant.id || 0}:${account.value?.memberships.find(member => member.tenant_id === account.value?.tenant.id)?.role || ''}`);
const enabled = computed(() => props.modelValue && props.canCreate && !!account.value?.user.is_active && !!session.accessToken && !session.pendingLogout);
const { providers, loadError, isLoading, reloadProviders, isChecking, result, check, invalidate, reset } = useModelConnection({ ownerKey, enabled });
const selectedProvider = computed(() => providers.value.find(item => item.value === provider.value));
const modelTypeChoices = computed(() => (selectedProvider.value?.modelTypes || []).map(value => ({ value,
    label: modelTypeLabels.find(item => item.value === value)?.label || value })));
const connectionMessage = computed(() => result.value.state === 'stale' ? '配置已变化，之前的检测结果已过期。'
    : result.value.state === 'testing' ? '正在检测当前配置…' : `${result.value.state === 'success' ? '本次检测成功' : '本次检测未通过'}：${result.value.message}`);
let automaticUrl = '';
watch([selectedProvider, modelType], ([choice, type]) => {
    if (!choice) return;
    const nextUrl = choice.defaultUrls?.[type] || '';
    if (!baseUrl.value || baseUrl.value === automaticUrl) baseUrl.value = nextUrl;
    automaticUrl = nextUrl;
}, { immediate: true });
const hasValidated = ref(false);
const isLocallySubmitting = ref(false);
const localError = ref('');
let draftGeneration = 0;
let isMounted = true;
const isBusy = computed(() => props.isSubmitting || isLocallySubmitting.value);
const nameError = computed(() => hasValidated.value && (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/.test(name.value) || /\s/.test(name.value))
    ? '模型名称须为 1–255 字符，以字母或数字开头，仅含字母、数字、点、下划线、冒号、斜杠或连字符。' : '');
const displayNameError = computed(() => hasValidated.value && (Array.from(displayName.value).length > 255
    || displayName.value !== displayName.value.trim() || /\p{C}/u.test(displayName.value))
    ? '显示名称不能超过 255 字符，不能含控制字符或首尾空白。' : '');
const typeError = computed(() => hasValidated.value && !selectedProvider.value?.modelTypes.includes(modelType.value)
    ? '请选择当前厂商支持的模型用途。' : '');
const apiKeyError = computed(() => hasValidated.value && apiKey.value && (!/^[\x21-\x7e]{1,4096}$/.test(apiKey.value)
    || apiKey.value.startsWith('enc:') || /[*•●]/.test(apiKey.value)) ? '请录入真实密钥，不能使用空白、密文或掩码。' : '');
const baseUrlError = computed(() => hasValidated.value ? validateBaseUrl() : '');
const descriptionError = computed(() => hasValidated.value && (Array.from(description.value).length > 300
    || /\p{C}/u.test(description.value.replace(/[\n\t]/g, '')))
    ? '描述不能超过300字，除换行和制表符外不能含控制字符。' : '');

/** 初步验证服务地址，不解析域名、不规范化用户输入；服务端负责完整安全子集。@returns 安全的字段错误或空字符串。 */
function validateBaseUrl(): string {
    const value = baseUrl.value;
    if (!value || value.length > 2048 || !/^https?:\/\//.test(value)
        || /[^\x21-\x7e]|[@?#%\\]/.test(value)) return '请填写不含秘密渠道的完整 http:// 或 https:// 地址。';
    try {
        const url = new URL(value);
        const authority = value.slice(value.indexOf('://') + 3).split('/')[0];
        if (!url.hostname || authority.endsWith(':') || url.username || url.password
            || (url.port && (Number(url.port) < 1 || Number(url.port) > 65535))) return '请检查主机和端口（1–65535）。';
        const path = value.slice(value.indexOf('://') + 3 + authority.length);
        if (!/^[A-Za-z0-9_\.~/-]*$/.test(path) || path.includes('//')
            || path.split('/').some(segment => segment === '.' || segment === '..')) return '路径仅支持字母、数字、_-.~ 和单斜杠，不能含 . 或 .. 路径段。';
        return '';
    } catch {
        return '请检查地址中的主机、端口和路径格式。';
    }
}

/** 检查所有基本字段；不改写原始值。@returns 是否可交给服务端最终验证。 */
function validate(): boolean {
    hasValidated.value = true;
    if ((displayNameError.value || descriptionError.value) && optionalSettings.value) optionalSettings.value.open = true;
    return !!selectedProvider.value && !loadError.value && !isLoading.value && !nameError.value && !displayNameError.value
        && !typeError.value && !baseUrlError.value && !descriptionError.value && !apiKeyError.value;
}

/** 切换厂商或用途前确认清除密钥；取消、关闭或身份变化均不修改新草稿。@param nextProvider 新厂商。@param nextType 新用途。@returns 确认后仅替换仍为自动值的地址。 */
async function changeSelection(nextProvider: ProviderID, nextType: ModelType): Promise<void> {
    if (isBusy.value || isChecking.value || isChanging.value || !enabled.value) return;
    const choice = providers.value.find(item => item.value === nextProvider);
    if (!choice?.modelTypes.includes(nextType)) return;
    const generation = draftGeneration;
    const owner = ownerKey.value;
    isChanging.value = true;
    try {
        if (apiKey.value) await ElMessageBox.confirm('切换厂商或用途会清除已输入的 API Key，是否继续？', '确认切换', { type: 'warning', confirmButtonText: '清除并切换', cancelButtonText: '取消' });
        if (!isMounted || generation !== draftGeneration || owner !== ownerKey.value || !enabled.value) return;
        apiKey.value = '';
        const canReplaceUrl = baseUrl.value === automaticUrl;
        provider.value = nextProvider;
        modelType.value = nextType;
        automaticUrl = choice.defaultUrls?.[nextType] || '';
        if (canReplaceUrl) baseUrl.value = automaticUrl;
    } catch { /* 用户取消，不改变原配置或密钥。 */ }
    finally { if (isMounted && generation === draftGeneration && owner === ownerKey.value) isChanging.value = false; }
}

/** 按目录选择厂商并保留仍被支持的用途。@param value 目录厂商标识。 */
function changeProvider(value: ProviderID): void {
    const choice = providers.value.find(item => item.value === value);
    const nextType = choice?.modelTypes.includes(modelType.value) ? modelType.value : choice?.modelTypes[0];
    if (nextType) void changeSelection(value, nextType);
}

/** 按目录选择用途，不向不支持的组合发送请求。@param value 目录用途。 */
function changeType(value: ModelType): void { void changeSelection(provider.value, value); }

/** 提取目标 origin，格式未完成时也不保留旧目标密钥。@param value 当前地址。@returns origin 或空值。 */
function getOrigin(value: string): string { try { return new URL(value).origin; } catch { return ''; } }

/** 点击后检测一次当前草稿；费用已在按钮旁提示，失败不触发保存。@returns hook 安全处理检测反馈。 */
async function handleCheck(): Promise<void> {
    if (!enabled.value || isBusy.value || isChanging.value || isChecking.value || !validate()) return;
    if (selectedProvider.value?.requiresAuth && !apiKey.value) { localError.value = '此厂商检测需要 API Key；也可以先保存配置。'; return; }
    localError.value = '';
    await check({ type: modelType.value, source: 'remote', modelName: name.value, baseUrl: baseUrl.value,
        provider: provider.value, apiKey: apiKey.value });
}

/** 同步弹窗显隐；关闭不代表服务端事务回滚。@param visible 目标可见状态。 */
function updateVisibility(visible: boolean): void {
    emit('update:modelValue', visible);
}

/** 打开后聚焦首字段；等待期间关闭、切代或卸载则不再抢焦点。@returns 焦点设置完成。 */
async function focusName(): Promise<void> {
    const generation = draftGeneration;
    await nextTick();
    if (isMounted && props.modelValue && generation === draftGeneration) document.getElementById('model-name')?.focus();
}

/** 等待弹窗默认焦点恢复后聚焦当前可用入口；切代、重开或卸载后不干扰新页面。@returns 焦点恢复完成。 */
async function restoreFocus(): Promise<void> {
    const generation = draftGeneration;
    await nextTick();
    if (!isMounted || props.modelValue || generation !== draftGeneration) return;
    const trigger = document.getElementById('create-model-trigger');
    if (trigger instanceof HTMLButtonElement && !trigger.disabled) trigger.focus();
    else document.getElementById('product-content')?.focus();
}

/** 清空关闭的草稿并切换代际；不会清除数据层的未知写标记。 */
function resetDraft(): void {
    draftGeneration += 1;
    reset();
    apiKey.value = '';
    isChanging.value = false;
    provider.value = 'generic';
    automaticUrl = '';
    name.value = '';
    displayName.value = '';
    modelType.value = 'KnowledgeQA';
    baseUrl.value = '';
    description.value = '';
    if (optionalSettings.value) optionalSettings.value.open = false;
    hasValidated.value = false;
    isLocallySubmitting.value = false;
    localError.value = '';
}

/** 点击和回车共用单发入口；成功才关闭，失败保留输入，所有迟到分支不触碰新草稿。@returns 提交处理完成，失败显示安全提示。 */
async function handleSubmit(): Promise<void> {
    if (!enabled.value || isBusy.value || isChanging.value || isChecking.value || props.needsVerification || !validate()) return;
    isLocallySubmitting.value = true;
    localError.value = '';
    const generation = draftGeneration;
    const owner = ownerKey.value;
    try {
        const isCreated = await props.submit({ name: name.value, display_name: displayName.value,
            type: modelType.value, source: 'remote', description: description.value,
            parameters: { base_url: baseUrl.value, provider: provider.value, ...(apiKey.value ? { api_key: apiKey.value } : {}) } });
        if (isMounted && props.modelValue && owner === ownerKey.value && generation === draftGeneration && isCreated) updateVisibility(false);
    } catch {
        if (isMounted && props.modelValue && owner === ownerKey.value && generation === draftGeneration) localError.value = '提交结果未确认，可能已保存。请关闭弹窗后刷新列表核对，不要直接重复提交。';
    } finally {
        if (isMounted && owner === ownerKey.value && generation === draftGeneration) { apiKey.value = ''; isLocallySubmitting.value = false; }
    }
}

/** 关闭时立即丢弃草稿，防止上次提交的最终回调解锁或关闭新弹窗。@param visible 当前显隐状态。 */
function handleVisibility(visible: boolean): void {
    if (!visible) resetDraft();
}

/** 卸载立即使所有等待中的草稿回调失效。 */
function disposeDraft(): void {
    isMounted = false;
    resetDraft();
}

/** 身份或权限失效时立即丢弃秘密并关闭，不接受旧回调。 */
function closeInvalidOwner(): void { resetDraft(); updateVisibility(false); }

watch([provider, modelType, name, baseUrl, apiKey], invalidate, { flush: 'sync' });
watch(baseUrl, (value, previous) => {
    if (getOrigin(value) !== getOrigin(previous) && apiKey.value) {
        apiKey.value = '';
    }
}, { flush: 'sync' });
watch(ownerKey, closeInvalidOwner, { flush: 'sync' });
watch(enabled, value => { if (!value && props.modelValue) closeInvalidOwner(); }, { flush: 'sync' });
watch(() => props.modelValue, handleVisibility, { flush: 'sync' });
onBeforeUnmount(disposeDraft);
</script>

<style scoped lang="less">
// Teleported dialog chrome is restricted to this component's class.
:global(.create-model-dialog.el-dialog) { display: flex; flex-direction: column; max-height: calc(100dvh - 48px); padding: 0; overflow: hidden; border-radius: 12px; }
:global(.create-model-dialog .el-dialog__header) { flex-shrink: 0; margin: 0; padding: 22px 24px; border-bottom: 1px solid var(--el-border-color-lighter); }
:global(.create-model-dialog .el-dialog__body) { min-height: 0; overflow-y: auto; padding: 0 24px 24px; overscroll-behavior: contain; }
:global(.create-model-dialog .el-dialog__footer) { flex-shrink: 0; padding: 16px 24px; border-top: 1px solid var(--el-border-color-lighter); background: var(--el-bg-color); }
@media (max-width: 480px) {
    :global(.create-model-dialog .el-dialog__header) { padding: 18px 16px; }
    :global(.create-model-dialog .el-dialog__body) { padding-right: 16px; padding-left: 16px; }
    :global(.create-model-dialog .el-dialog__footer) { padding: 14px 16px; }
}
.create-model-dialog {
    &__section {
        padding-bottom: 24px;
        margin-bottom: 24px;
        border-bottom: 1px solid var(--el-border-color-lighter);
        h3 { margin: 0 0 16px; font-size: 14px; font-weight: 600; color: var(--el-text-color-primary); }
        &[aria-labelledby="model-type-title"] { padding-bottom: 12px; margin-bottom: 16px; }
    }
    &__types {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        width: 100%;
        min-width: 0;

        & :deep(.el-radio-button) { min-width: 0; }
        & :deep(.el-radio-button__inner) {
            box-sizing: border-box;
            width: 100%;
            min-height: 36px;
            padding: 9px 4px;
            font-size: 14px;
            font-weight: 600;
            white-space: nowrap;
        }
    }
    &__form small { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
    &__form :deep(.el-form-item__content) { min-width: 0; }
    &__form :deep(.el-form-item:last-child) { margin-bottom: 0; }
    &__optional {
        border-bottom: 1px solid var(--el-border-color-lighter);
        padding-bottom: 20px;
        summary { cursor: pointer; font-size: 14px; font-weight: 500; color: var(--el-text-color-primary); }
        summary span { margin-left: 12px; font-size: 12px; font-weight: 400; color: var(--el-text-color-secondary); }
    }
    &__optional-fields { padding-top: 20px; }
    &__notice { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
    &__actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; .el-button + .el-button { margin-left: 0; } }

    @media (max-width: 480px) {
        &__actions .el-button { flex: 1; min-height: 40px; }
    }
}
</style>
