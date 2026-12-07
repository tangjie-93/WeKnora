import { computed, onScopeDispose, ref, toRaw, watch } from 'vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import type { QueryFunctionContext } from '@tanstack/vue-query';
import { ApiError } from '../api/client';
import { fetchModels } from '../api/models';
import { useSessionStore } from '../stores/session';
import { useCurrentAccount } from './useSession';
import type { KnowledgeBaseModelOptionsData, KnowledgeBaseModelOptionsStatus,
    UseKnowledgeBaseModelOptionsOptions, UseKnowledgeBaseModelOptionsReturn } from '../types/knowledge-bases';

/** 只读加载用途选项，缓存仅存标识和标签；失败不冒充空，切代与卸载取消旧接收，不触碰任何写注册表。@param options 表单显隐及草稿归属。@returns 安全选项、状态与只读重试。 */
export function useKnowledgeBaseModelOptions(options: UseKnowledgeBaseModelOptionsOptions): UseKnowledgeBaseModelOptionsReturn {
    const store = useSessionStore();
    const client = useQueryClient();
    const { account, query: accountQuery } = useCurrentAccount();
    const generation = ref(0);
    let disposed = false;
    const roles = computed(() => account.value?.memberships.filter(member => member.tenant_id === account.value?.tenant.id)
        .map(member => member.role).join('|') || '');
    const identityReady = computed(() => !!store.accessToken && !store.pendingLogout && accountQuery.isSuccess.value
        && !accountQuery.isFetching.value && !!account.value?.user.is_active && !!account.value.user.id
        && Number.isSafeInteger(account.value.tenant.id) && account.value.tenant.id > 0
        && account.value.tenant.status === 'active' && account.value.tenant.deleted_at === null
        && account.value.memberships.some(member => member.tenant_id === account.value?.tenant.id
            && ['owner', 'admin', 'contributor', 'viewer'].includes(member.role)));
    const enabled = computed(() => !disposed && options.enabled.value && identityReady.value);
    const context = computed(() => JSON.stringify([store.epoch, account.value?.user.id || '', account.value?.tenant.id || 0,
        roles.value, options.scope.value, options.enabled.value, identityReady.value]));
    const queryKey = computed(() => ['models', 'knowledge-base-options', store.epoch, account.value?.user.id || '',
        account.value?.tenant.id || 0, roles.value, options.scope.value, 'Embedding', 'KnowledgeQA', generation.value] as const);
    /** 取消精确旧键，代际在 await 前同步失效；取消失败仍由归属校验拒收。@param key 旧查询键。 */
    function cancel(key: readonly unknown[]): void {
        void client.cancelQueries({ queryKey: key, exact: true }).catch(() => undefined);
    }
    let previousKey = queryKey.value;
    watch(context, () => {
        generation.value += 1;
        cancel(previousKey);
        previousKey = queryKey.value;
    }, { flush: 'sync' });
    /** 列表对象仅在函数局部存在，查询缓存不保留参数或凭据标志。@param request 当前查询及取消信号。@returns 当前归属的两个安全用途列表；失败抛出，旧结果逻辑取消。 */
    async function load(request: QueryFunctionContext): Promise<KnowledgeBaseModelOptionsData> {
        const owner = context.value;
        const version = generation.value;
        /** 同时核对完整身份、表单代际、键与取消状态。@returns 是否仍可接收。 */
        const owns = (): boolean => enabled.value && owner === context.value && version === generation.value
            && !request.signal.aborted && request.queryKey.every((part, index) => part === queryKey.value[index]);
        if (!owns()) throw new ApiError('模型选项归属已变更。', 0, 0, 'cancelled');
        try {
            const models = await fetchModels(request.signal);
            if (!owns()) throw new ApiError('模型选项归属已变更。', 0, 0, 'cancelled');
            if (models.some(model => model.tenant_id !== account.value?.tenant.id)) throw new ApiError('模型空间不匹配。', 0, 0, 'contract');
            const safe = models.filter(model => model.status === 'active' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(model.id)
                && !/\s/.test(model.id));
            return { embedding: safe.filter(model => model.type === 'Embedding').map(model => ({ id: model.id, label: model.display_name || model.name })),
                summary: safe.filter(model => model.type === 'KnowledgeQA').map(model => ({ id: model.id, label: model.display_name || model.name })) };
        } catch (error) {
            if (!owns()) throw new ApiError('模型选项归属已变更。', 0, 0, 'cancelled');
            throw error;
        }
    }
    const query = useQuery(computed(() => ({ queryKey: queryKey.value, queryFn: load, enabled: enabled.value,
        retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false })));
    const data = computed(() => {
        const cached = client.getQueryData<KnowledgeBaseModelOptionsData>(queryKey.value);
        return enabled.value && query.isSuccess.value && !query.isFetching.value && cached
            && toRaw(query.data.value) === toRaw(cached) ? cached : undefined;
    });
    const status = computed<KnowledgeBaseModelOptionsStatus>(() => {
        const observedError = toRaw(query.error.value);
        const state = client.getQueryState(queryKey.value);
        const currentError = query.isError.value && state?.status === 'error'
            && toRaw(state.error) === observedError && state.fetchStatus === 'idle';
        return !options.enabled.value ? 'idle' : !identityReady.value ? 'identity-invalid'
            : currentError ? 'error' : !data.value ? 'loading'
                : data.value.embedding.length || data.value.summary.length ? 'success' : 'empty';
    });
    const message = computed(() => ({ idle: '', loading: '正在读取模型选项…', success: '已读取配置选项；尚未检测连接。',
        empty: '当前没有可选模型，可保持未配置。', error: '模型选项读取失败，不表示没有模型；可以保留原关联或清空。',
        'identity-invalid': '身份或空间尚未确认，请先恢复账户。' })[status.value]);
    /** 只重读当前用途选项；失败由查询状态呈现，不解除模型或知识库未知写保护。@returns 完成读取或归属失效后无副作用返回。 */
    async function retry(): Promise<void> {
        if (!enabled.value || query.isFetching.value) return;
        await query.refetch();
    }
    onScopeDispose(() => { const key = queryKey.value; disposed = true; generation.value += 1; cancel(key); });
    return { status, message, embeddingOptions: computed(() => data.value?.embedding || []),
        summaryOptions: computed(() => data.value?.summary || []), retry };
}
