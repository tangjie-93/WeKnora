import { onScopeDispose, ref, watch } from 'vue';
import { checkModel, fetchProviders } from '../api/models';
import type { ConnectionCheckInput, ConnectionCheckState, ModelRequestOwnership, ProviderView,
    UseModelConnectionOptions, UseModelConnectionReturn } from '../types/models';

/** 提供当前身份目录与手动检测；ownerKey必须包含epoch/user/tenant/role。成功仅写当前草稿，失败使用固定反馈，切代/卸载取消接收且不保留Key。@param options 冻结身份及启用条件。@returns 冻结目录、检测状态和取消操作。 */
export function useModelConnection(options: UseModelConnectionOptions): UseModelConnectionReturn {
    const providers = ref<ProviderView[]>([]);
    const loadError = ref('');
    const isLoading = ref(false);
    const isChecking = ref(false);
    const result = ref<ConnectionCheckState>({ state: 'idle', available: null, reason: null, message: '' });
    let disposed = false;
    let generation = 0;
    let checkRequest = 0;
    let catalogRequest = 0;
    let checkController: AbortController | undefined;
    let catalogController: AbortController | undefined;

    /** 核对完整身份、草稿及请求代际；取消后的finally也无权修改新状态。@param owner 发起快照。@param request 当前请求序号。@param controller 发起控制器。@returns 是否仍归属当前草稿。 */
    function owns(owner: ModelRequestOwnership, request: number, controller: AbortController): boolean {
        return !disposed && options.enabled.value && !!options.ownerKey.value && owner.ownerKey === options.ownerKey.value
            && owner.generation === generation && owner.request === request && !controller.signal.aborted;
    }
    /** 同步废弃当前检测并取消接收；不改变目录，不触发新请求。 */
    function invalidate(): void {
        generation += 1;
        checkRequest += 1;
        checkController?.abort();
        checkController = undefined;
        isChecking.value = false;
        result.value = result.value.state === 'idle'
            ? { state: 'idle', available: null, reason: null, message: '' }
            : { state: 'stale', available: null, reason: null, message: '配置已变化，请重新检测。' };
    }
    /** 关闭/取消时同步丢弃检测结果；不解除其他hook的未知写保护。 */
    function reset(): void {
        invalidate();
        catalogRequest += 1;
        catalogController?.abort();
        catalogController = undefined;
        isLoading.value = false;
        loadError.value = '';
        providers.value = [];
        result.value = { state: 'idle', available: null, reason: null, message: '' };
    }
    /** 显式读取目录，成功仅发布当前身份；失败保留错误而非伪造厂商，finally仅释放本次归属。@returns 完成或安全记录失败，不向UI抛出。 */
    async function reloadProviders(): Promise<void> {
        if (disposed || !options.enabled.value || !options.ownerKey.value) return;
        catalogController?.abort();
        const controller = new AbortController();
        catalogController = controller;
        const owner = { ownerKey: options.ownerKey.value, generation, request: ++catalogRequest };
        // 目录不随字段invalidate失效，只核对身份、独立请求序号和取消信号。
        const ownsCatalog = (): boolean => !disposed && options.enabled.value && owner.ownerKey === options.ownerKey.value
            && owner.request === catalogRequest && !controller.signal.aborted;
        isLoading.value = true;
        loadError.value = '';
        try {
            const loaded = await fetchProviders({}, controller.signal);
            if (!ownsCatalog()) return;
            providers.value = loaded;
        } catch {
            if (!ownsCatalog()) return;
            providers.value = [];
            loadError.value = '厂商目录加载失败，请重试；未使用本地替代目录。';
        } finally {
            if (ownsCatalog()) { isLoading.value = false; catalogController = undefined; }
        }
    }
    /** 仅用户确认费用后调用；不watch自动检测、不保存。所有await/错误/finally核对身份和草稿，发出后丢弃本栈Key引用。@param input 当前完整快照；modelId只搭配存储的原配置。@returns 完成或安全记录失败，旧结果直接丢弃。 */
    async function check(input: ConnectionCheckInput): Promise<void> {
        if (disposed || !options.enabled.value || !options.ownerKey.value || isChecking.value) return;
        const controller = new AbortController();
        checkController = controller;
        const owner = { ownerKey: options.ownerKey.value, generation, request: ++checkRequest };
        isChecking.value = true;
        result.value = { state: 'testing', available: null, reason: null, message: '正在检测连接…' };
        try {
            const pending = checkModel(input, controller.signal);
            input = { type: input.type, modelName: '', baseUrl: '' };
            const checked = await pending;
            if (!owns(owner, checkRequest, controller)) return;
            result.value = { ...checked, state: checked.available ? 'success' : 'failed' };
        } catch {
            if (!owns(owner, checkRequest, controller)) return;
            result.value = { state: 'failed', available: false, reason: null,
                message: '检测未完成，请检查字段、密钥、地址或权限；保存不要求检测成功。' };
        } finally {
            input = { type: input.type, modelName: '', baseUrl: '' };
            if (owns(owner, checkRequest, controller)) { isChecking.value = false; checkController = undefined; }
        }
    }
    watch([options.ownerKey, options.enabled], () => {
        reset();
        if (options.enabled.value && options.ownerKey.value) void reloadProviders();
    }, { immediate: true, flush: 'sync' });
    onScopeDispose(() => { reset(); disposed = true; });
    return { providers, loadError, isLoading, reloadProviders, isChecking, result, check, invalidate, reset };
}
