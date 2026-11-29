import { onScopeDispose, ref, shallowRef, watch } from 'vue';
import { ApiError } from '../api/client';
import { clearModelCredential, putModelCredentials } from '../api/models';
import type { ModelRequestOwnership, UseModelCredentialsOptions, UseModelCredentialsReturn } from '../types/models';

// 仅保存身份+资源标识，不保存Key/配置/configured；取消、关闭和卸载均不能证明写入版本。
const uncertainCredentials = shallowRef<ReadonlySet<string>>(new Set());

/** 提供已存模型凭据的显式替换与清除；未知结果跨关闭保留，只有新一轮人工写入确认才能解除，列表configured永不证明版本。@param options 冻结身份、权限和完整列表刷新回调。@returns 冻结状态/动作；失败使用固定提示并取消旧归属接收。 */
export function useModelCredentials(options: UseModelCredentialsOptions): UseModelCredentialsReturn {
    const isSaving = ref(false);
    const needsVerification = ref(false);
    const error = ref('');
    let disposed = false;
    let generation = 0;
    let request = 0;
    let controller: AbortController | undefined;

    /** 构造不含秘密的身份/资源核对键。@param owner 身份键。@param modelId 模型标识。@returns 不可混淆的标记键。 */
    function marker(owner: string, modelId: string): string { return JSON.stringify([owner, modelId]); }
    /** 仅投影当前身份与选中模型的未知标记；切换或无选择不影响其他资源标记，不读取configured。 */
    function syncVerification(): void {
        const modelId = options.selectedModelId.value;
        needsVerification.value = !!options.ownerKey.value && !!modelId
            && uncertainCredentials.value.has(marker(options.ownerKey.value, modelId));
    }
    /** 增删仅标识的未知标记，供跨关闭和卸载恢复。@param key 标记。@param uncertain 是否仍未知。 */
    function setUncertain(key: string, uncertain: boolean): void {
        const next = new Set(uncertainCredentials.value);
        if (uncertain) next.add(key); else next.delete(key);
        uncertainCredentials.value = next;
        syncVerification();
    }
    /** 核对角色/身份/选中资源/代际/请求及取消状态。@param owner 发起快照。@param modelId 发起资源。@param active 发起控制器。@returns 是否仍为当前资源的操作。 */
    function owns(owner: ModelRequestOwnership, modelId: string, active: AbortController): boolean {
        return !disposed && options.canManage.value && !!options.ownerKey.value && options.ownerKey.value === owner.ownerKey
            && options.selectedModelId.value === modelId && generation === owner.generation
            && request === owner.request && !active.signal.aborted;
    }
    /** 关闭/切代仅取消接收和清除反馈；不解除未知写，不保留Key引用。 */
    function reset(): void {
        generation += 1;
        request += 1;
        controller?.abort();
        controller = undefined;
        isSaving.value = false;
        syncVerification();
        error.value = needsVerification.value ? '凭据结果待核对；列表标志不能确认版本，请明确重新录入或清除后再检测。' : '';
    }
    /** 执行一次人工写入，成功与未知均安全刷新但不自动重发；每个await及finally核对归属。@param modelId 目标资源。@param apiKey 新Key，undefined表示显式清除。@returns 仅当前操作真实200/204确认时true；刷新失败不伪装写失败。 */
    async function write(modelId: string, apiKey?: string): Promise<boolean> {
        if (disposed || !options.canManage.value || !options.ownerKey.value || !modelId
            || options.selectedModelId.value !== modelId || isSaving.value) { apiKey = undefined; return false; }
        // 空串不是“人工重新录入”；清除必须走独立clear按钮及确认路径。
        if (apiKey !== undefined && apiKey.length === 0) { error.value = '请输入新的API Key，清除请使用清除操作。'; return false; }
        const active = new AbortController();
        controller = active;
        const owner = { ownerKey: options.ownerKey.value, generation, request: ++request };
        const key = marker(owner.ownerKey, modelId);
        const wasUncertain = uncertainCredentials.value.has(key);
        isSaving.value = true;
        error.value = '';
        setUncertain(key, true);
        let confirmed = false;
        try {
            try {
                const pending = apiKey === undefined ? clearModelCredential(modelId, 'api_key', active.signal)
                    : putModelCredentials(modelId, { api_key: apiKey }, active.signal);
                apiKey = undefined;
                await pending;
                if (!owns(owner, modelId, active)) return false;
                confirmed = true;
                // 新一次明确人工操作已确认；不通过列表configured解除未知状态。
                setUncertain(key, false);
            } catch (failure) {
                apiKey = undefined;
                if (!owns(owner, modelId, active)) return false;
                const rejected = failure instanceof ApiError && failure.kind === 'http'
                    && [400, 401, 403, 404, 429].includes(failure.status);
                if (rejected) {
                    setUncertain(key, wasUncertain);
                    error.value = needsVerification.value ? '本次写入被拒绝；之前的凭据结果仍未知，请明确重新录入或清除。'
                        : '凭据更新被拒绝，请核对输入与当前权限。';
                    return false;
                }
                error.value = '凭据结果未确认，不能自动沿用旧Key；请核对列表并明确重新录入或清除，不会自动重发。';
            }
            try {
                if (!owns(owner, modelId, active)) return false;
                await options.onChanged();
                if (!owns(owner, modelId, active)) return false;
            } catch {
                if (!owns(owner, modelId, active)) return false;
                error.value = confirmed ? '凭据已更新，但列表刷新失败；请刷新列表，不要重复提交。'
                    : '凭据结果及列表核对均未确认，请明确重新录入或清除后再检测。';
            }
            return confirmed && owns(owner, modelId, active);
        } finally {
            apiKey = undefined;
            if (owns(owner, modelId, active)) { isSaving.value = false; controller = undefined; }
        }
    }
    /** 人工重新录入Key；秘密仅在同步发出请求前短暂引用，不缓存/回填。@param modelId 模型标识。@param apiKey 新Key。@returns 当前归属真实200确认结果，失败不重发。 */
    function replace(modelId: string, apiKey: string): Promise<boolean> { return write(modelId, apiKey); }
    /** 用户明确确认后的幂等清除；成功不等于连接成功。@param modelId 模型标识。@returns 当前归属真实204确认结果，失败不重发。 */
    function clear(modelId: string): Promise<boolean> { return write(modelId); }

    watch([options.ownerKey, options.canManage, options.selectedModelId], reset, { immediate: true, flush: 'sync' });
    watch(uncertainCredentials, syncVerification, { flush: 'sync' });
    onScopeDispose(() => { reset(); disposed = true; });
    return { isSaving, needsVerification, error, replace, clear, reset };
}
