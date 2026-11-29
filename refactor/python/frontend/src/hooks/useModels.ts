import { computed, onScopeDispose, ref, toRaw, watch } from 'vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import type { QueryFunctionContext } from '@tanstack/vue-query';
import { ApiError } from '../api/client';
import { createModel, fetchModels } from '../api/models';
import { clearModelWriteUncertain, hasModelWriteUncertainty, markModelWriteUncertain } from '../api/model-write-state';
import { useSessionStore } from '../stores/session';
import { useCurrentAccount } from './useSession';
import type { CreateModelInput, ModelOwnership, ModelQueryKey, ModelView, UseModelsReturn } from '../types/models';

/** 提供当前身份模型列表和单发创建；切代或卸载取消接收，未知写标记跨卸载保留且只由有效完整GET核对。@returns 冻结状态和操作；所有异步分支隔离旧归属。 */
export function useModels(): UseModelsReturn {
    const store = useSessionStore();
    const queryClient = useQueryClient();
    const { account, query: accountQuery } = useCurrentAccount();
    const isSubmitting = ref(false);
    const submitError = ref('');
    const listRole = ref('');
    let disposed = false;
    let contextGeneration = 0;
    let listGeneration = 0;
    let submissionGeneration = 0;
    let submissionController: AbortController | undefined;
    let activeSubmissionOwner = '';
    const ownerKey = computed(() => `${store.epoch}:${account.value?.user.id || ''}:${account.value?.tenant.id || 0}`);
    const queryKey = computed<ModelQueryKey>(() => ['models', store.epoch, account.value?.user.id || '', account.value?.tenant.id || 0]);
    const isEnabled = computed(() => !disposed && !!account.value && !!store.accessToken && !store.pendingLogout
        && account.value.user.is_active && account.value.memberships.some(member => member.tenant_id === account.value?.tenant.id));
    const role = computed(() => account.value?.memberships.find(member => member.tenant_id === account.value?.tenant.id)?.role ?? '');
    const canCreate = computed(() => isEnabled.value && ['owner', 'admin'].includes(role.value));
    const canManage = computed(() => canCreate.value);
    const needsVerification = computed(() => isEnabled.value && hasModelWriteUncertainty(ownerKey.value));

    /** 捕获真实me成功后的页面归属。@returns 当前归属或无身份。 */
    function captureOwner(): ModelOwnership | undefined {
        const current = account.value;
        return !isEnabled.value || !current ? undefined : { epoch: store.epoch, userID: current.user.id,
            tenantID: current.tenant.id, role: role.value, generation: contextGeneration };
    }
    /** 比较所有身份及页面代际，不让旧成功/错误/finally写新页面。@param owner 原归属。@returns 是否仍当前。 */
    function owns(owner: ModelOwnership): boolean {
        const current = captureOwner();
        return !!current && current.epoch === owner.epoch && current.userID === owner.userID
            && current.tenantID === owner.tenantID && current.role === owner.role && current.generation === owner.generation;
    }
    /** 生成无敏感内容的逻辑取消。@returns 归属取消错误。 */
    function cancelled(): ApiError { return new ApiError('模型请求归属已变更。', 0, 0, 'cancelled'); }
    /** 读取当前归属完整列表；真实200和DTO已由适配器保证，迟到成功或错误均取消。@param context 查询信号及键。@returns 当前空间完整列表，失败不假空。 */
    async function loadList({ signal, queryKey: key }: QueryFunctionContext): Promise<ModelView[]> {
        const owner = captureOwner();
        const generation = ++listGeneration;
        const writeGeneration = submissionGeneration;
        if (!owner || key.some((part, index) => part !== queryKey.value[index])) throw cancelled();
        try {
            const result = await fetchModels(signal);
            if (signal.aborted || generation !== listGeneration || !owns(owner)) throw cancelled();
            if (result.some(item => item.tenant_id !== owner.tenantID)) throw new ApiError('模型列表空间不匹配，请核对账户。', 0, 0, 'contract');
            // 提交前发出的GET不证明提交已结束；只允许没有并发写的完整新快照解除保护。
            if (!isSubmitting.value && writeGeneration === submissionGeneration) clearModelWriteUncertain(ownerKey.value);
            listRole.value = owner.role;
            return result;
        } catch (error) {
            if (signal.aborted || generation !== listGeneration || !owns(owner)) throw cancelled();
            throw error;
        }
    }
    const listQuery = useQuery(computed(() => ({ queryKey: queryKey.value, queryFn: loadList,
        enabled: isEnabled.value, retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false })));
    const items = computed(() => {
        if (!isEnabled.value || listQuery.isError.value || listRole.value !== role.value) return [];
        const observed = listQuery.data.value;
        const cached = queryClient.getQueryData<ModelView[]>(queryKey.value);
        if (!cached || !observed || toRaw(observed) !== toRaw(cached) || cached.some(item => item.tenant_id !== account.value?.tenant.id)) return [];
        return cached;
    });
    /** 取消精确旧查询，不触及健康与其他空间缓存。@param key 查询键。 */
    function cancelList(key: ModelQueryKey): void {
        void queryClient.cancelQueries({ queryKey: key, exact: true }).catch(() => undefined);
    }
    /** 废弃草稿反馈并取消旧提交接收；未知写始终留在独立owner集合，不因关窗解除。 */
    function clearDraftState(): void {
        submissionGeneration += 1;
        submissionController?.abort();
        submissionController = undefined;
        isSubmitting.value = false;
        submitError.value = needsVerification.value ? '创建结果待核对，请先刷新列表比对名称、标识和时间，不要重复提交。' : '';
    }
    /** 同步切代并取消旧请求；me暂不可见只隐藏状态，不删除原身份的未知写标记。@param next 新键。@param previous 旧键。 */
    function changeContext(next: ModelQueryKey, previous: ModelQueryKey): void {
        contextGeneration += 1;
        listGeneration += 1;
        cancelList(previous);
        clearDraftState();
        if (!next[2] || `${next[1]}:${next[2]}:${next[3]}` !== activeSubmissionOwner) submitError.value = '';
    }
    watch(queryKey, changeContext, { flush: 'sync' });
    watch(role, () => {
        changeContext(queryKey.value, queryKey.value);
        if (isEnabled.value) void retryList();
    }, { flush: 'sync' });
    watch(isEnabled, () => changeContext(queryKey.value, queryKey.value), { flush: 'sync' });
    /** 取消原快照并读取新列表，所有await之后核对身份。@param owner 捕获归属。@returns 当前完整列表是否成功。 */
    async function refreshOwnedList(owner: ModelOwnership): Promise<boolean> {
        if (!owns(owner)) return false;
        listGeneration += 1;
        const key = queryKey.value;
        await queryClient.cancelQueries({ queryKey: key, exact: true });
        if (!owns(owner)) return false;
        await queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: 'none' });
        if (!owns(owner)) return false;
        const result = await listQuery.refetch();
        return owns(owner) && !result.isError && !!result.data && result.data.every(item => item.tenant_id === owner.tenantID);
    }
    /** 凭据操作后读取原owner-safe完整GET；不依据configured推定凭据版本，不重发写。@returns 当前身份成功刷新后完成；失效或刷新失败抛安全错误供凭据hook提示。 */
    async function refreshAfterCredentialChange(): Promise<void> {
        const owner = captureOwner();
        if (!owner || !canManage.value || !await refreshOwnedList(owner) || !owns(owner)) throw cancelled();
    }
    /** 主动核对完整当前列表，失败保持未知写保护；只发GET不重试创建。@returns 不向UI事件抛错。 */
    async function retryList(): Promise<void> {
        if (isSubmitting.value) return;
        const owner = captureOwner();
        if (!owner) return;
        const generation = submissionGeneration;
        try {
            if (!await refreshOwnedList(owner) || !owns(owner) || generation !== submissionGeneration || isSubmitting.value) return;
            clearModelWriteUncertain(ownerKey.value);
            submitError.value = '列表已重新读取；请比对名称、标识和时间后，再决定是否主动创建。';
        } catch {
            if (owns(owner) && generation === submissionGeneration) submitError.value = '列表核对未成功，请先重试列表，不要重复创建。';
        }
    }
    /** 同步置锁并只发送一次POST；确认保存与刷新失败分离，未知结果跨卸载先核对。@param input 白名单输入。@returns 当前归属且真实201确认后为true，失败或旧回调为false。 */
    async function submit(input: CreateModelInput): Promise<boolean> {
        if (disposed || isSubmitting.value) return false;
        if (needsVerification.value) { submitError.value = '创建结果待核对，请先刷新列表，不要重复提交。'; return false; }
        const owner = captureOwner();
        if (!owner || !canCreate.value) { submitError.value = '请先确认当前账户及模型创建权限。'; return false; }
        isSubmitting.value = true;
        submitError.value = '';
        const generation = ++submissionGeneration;
        const controller = new AbortController();
        submissionController = controller;
        activeSubmissionOwner = ownerKey.value;
        const submissionOwner = activeSubmissionOwner;
        markModelWriteUncertain(submissionOwner);
        /** 保护当前提交的每个成功、失败与最终清理分支。@returns 是否仍是原提交。 */
        const ownsSubmission = (): boolean => owns(owner) && generation === submissionGeneration && !controller.signal.aborted;
        try {
            const pending = createModel(input, controller.signal);
            input = { ...input, parameters: { base_url: input.parameters.base_url, provider: input.parameters.provider } };
            const created = await pending;
            if (!ownsSubmission()) return false;
            if (created.tenant_id !== owner.tenantID) throw new ApiError('创建响应空间不匹配，请先核对列表。', 0, 0, 'contract');
            let refreshed = false;
            try { refreshed = await refreshOwnedList(owner); }
            catch { /* 201已确认，列表失败不能改写保存结果。 */ }
            if (!ownsSubmission()) return false;
            if (refreshed) clearModelWriteUncertain(submissionOwner);
            submitError.value = refreshed ? '' : '模型配置已保存，但列表刷新失败；请重试列表，不要再次创建';
            return true;
        } catch (error) {
            if (!ownsSubmission()) return false;
            if (error instanceof ApiError && error.kind === 'http' && [400, 403].includes(error.status)) {
                clearModelWriteUncertain(submissionOwner);
                submitError.value = error.message;
            } else submitError.value = '创建结果未确认，请先刷新列表核对名称、标识和时间，不要重复提交。';
            return false;
        } finally {
            if (ownsSubmission()) { isSubmitting.value = false; submissionController = undefined; }
        }
    }
    onScopeDispose(() => {
        disposed = true;
        contextGeneration += 1;
        listGeneration += 1;
        submissionGeneration += 1;
        submissionController?.abort();
        cancelList(queryKey.value);
    });
    return { account, accountQuery, listQuery, items, canCreate, canManage, isSubmitting, submitError, needsVerification,
        submit, retryList, clearDraftState, refreshAfterCredentialChange };
}
