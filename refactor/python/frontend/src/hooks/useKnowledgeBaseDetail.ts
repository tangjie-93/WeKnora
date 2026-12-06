import { computed, onScopeDispose, readonly, ref, toRaw, watch } from 'vue';
import { CancelledError, useQuery, useQueryClient } from '@tanstack/vue-query';
import type { QueryFunctionContext } from '@tanstack/vue-query';
import { ApiError } from '../api/client';
import { isKnowledgeBaseDeleted } from '../api/knowledge-base-write-state';
import { fetchKnowledgeBaseDetail } from '../api/knowledge-bases';
import { useSessionStore } from '../stores/session';
import { useCurrentAccount } from './useSession';
import type { KnowledgeBaseDetailContext, KnowledgeBaseDetailOwnership, KnowledgeBaseDetailQueryKey,
    KnowledgeBaseDetailResult, KnowledgeBaseDetailRetryAttempt, KnowledgeBaseDetailStatus,
    KnowledgeBaseDetailView, UseKnowledgeBaseDetailOptions, UseKnowledgeBaseDetailReturn } from '../types/knowledge-bases';

/** 提供当前身份与资源独占的只读详情；成功只从查询派生，失败仅显示当前归属错误，切代与卸载先失效再取消。@param options 地址中的只读资源标识。@returns 冻结的账户、详情状态与手动重试接口。 */
export function useKnowledgeBaseDetail(options: UseKnowledgeBaseDetailOptions): UseKnowledgeBaseDetailReturn {
    const store = useSessionStore();
    const queryClient = useQueryClient();
    const { account, query: accountQuery } = useCurrentAccount();
    const isRetrying = ref(false);
    const contextGeneration = ref(0);
    const requestGeneration = ref(0);
    const disposed = ref(false);
    const failureOwners = new WeakMap<ApiError, KnowledgeBaseDetailOwnership>();
    let retryAttempt: KnowledgeBaseDetailRetryAttempt | undefined;

    /** 生成会话、用户、空间和原始资源隔离的精确键，沿用退出清理前缀。@returns 当前详情键。 */
    const queryKey = computed<KnowledgeBaseDetailQueryKey>(() => ['knowledge-bases', 'detail', store.epoch,
        account.value?.user.id || '', account.value?.tenant.id || 0, options.resourceID.value]);
    /** 校验当前成功 me、有效空间成员及完整地址；单有令牌不启用读取。@returns 是否允许读取。 */
    const isEnabled = computed(() => {
        const current = account.value;
        return !disposed.value && !!store.accessToken && !store.pendingLogout && accountQuery.isSuccess.value
            && !accountQuery.isFetching.value && !!current && current.user.is_active && !!current.user.id
            && Number.isSafeInteger(current.tenant.id) && current.tenant.id > 0
            && current.tenant.status === 'active' && current.tenant.deleted_at === null
            /** 只允许当前空间有效读取角色，不以创建权限代替读取授权。@param member me 已验证成员。@returns 是否有当前空间读取权限。 */
            && current.memberships.some(member => member.tenant_id === current.tenant.id
                && ['owner', 'admin', 'contributor', 'viewer'].includes(member.role))
            && options.resourceID.value.length === 36
            && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(options.resourceID.value);
    });

    /** 当前身份的确认删除标记同步隐藏旧详情，不充当网络读取凭证。@returns 是否已确认删除。 */
    const deleted = computed(() => isKnowledgeBaseDeleted(JSON.stringify([store.epoch,
        account.value?.user.id || '', account.value?.tenant.id || 0, options.resourceID.value])));

    /** 捕获完整身份、上下文和请求代际，不保留令牌或服务端数据。@returns 有效归属；不可用时为 undefined。 */
    function captureOwner(): KnowledgeBaseDetailOwnership | undefined {
        if (!isEnabled.value) return undefined;
        const key = queryKey.value;
        return { epoch: key[2], userID: key[3], tenantID: key[4], resourceID: key[5],
            contextGeneration: contextGeneration.value, requestGeneration: requestGeneration.value };
    }
    /** 核对所有归属维度，防止 A→B→A、同键新请求和卸载迟到回填。@param owner 发起时归属。@returns 是否仍拥有当前请求。 */
    function owns(owner: KnowledgeBaseDetailOwnership): boolean {
        const current = captureOwner();
        return !!current && current.epoch === owner.epoch && current.userID === owner.userID
            && current.tenantID === owner.tenantID && current.resourceID === owner.resourceID
            && current.contextGeneration === owner.contextGeneration && current.requestGeneration === owner.requestGeneration;
    }
    /** 比较精确详情键，不按前缀取消其他列表或资源。@param left 待核对键。@param right 当前键。@returns 所有键字段是否相同。 */
    function sameKey(left: KnowledgeBaseDetailQueryKey, right: KnowledgeBaseDetailQueryKey): boolean {
        return left[0] === right[0] && left[1] === right[1] && left[2] === right[2]
            && left[3] === right[3] && left[4] === right[4] && left[5] === right[5];
    }
    /** 以查询库的静默逻辑取消阻止过期成功和错误安装，不产生可见业务失败。@returns 无敏感内容的取消错误。 */
    function cancelled(): CancelledError { return new CancelledError({ silent: true }); }
    /** 清理已失效的精确请求；清理失败没有反馈副作用，不能影响新页面。@param key 已失效键。 */
    function cancelExact(key: KnowledgeBaseDetailQueryKey): void {
        /** 吞掉无副作用的取消清理失败；不修改任何页面状态。@returns 无结果。 */
        void queryClient.cancelQueries({ queryKey: key, exact: true }).catch(() => undefined);
    }
    /** 同步隐藏旧成功、错误与锁，然后才取消；身份暂不可用也提升代际。@param next 新键与可用性。@param previous 旧键与可用性。 */
    function changeContext(next: KnowledgeBaseDetailContext, previous: KnowledgeBaseDetailContext): void {
        if (sameKey(next[0], previous[0]) && next[1] === previous[1]) return;
        contextGeneration.value += 1;
        requestGeneration.value += 1;
        retryAttempt = undefined;
        isRetrying.value = false;
        cancelExact(previous[0]);
        // 同一同步周期 A→B→A 时观察器可能未见 B；移除旧精确缓存，强制重建查询并真实读取 A。
        queryClient.removeQueries({ queryKey: previous[0], exact: true });
    }
    // 必须先注册同步失效，再让 useQuery 的异步 watcher 切换观察器。
    watch([queryKey, isEnabled], changeContext, { flush: 'sync' });

    /** 校验信号、完整归属与请求键；传输忽略取消也不能发布结果。@param owner 请求归属。@param key 请求键。@param signal 查询取消信号。 */
    function assertRequest(owner: KnowledgeBaseDetailOwnership, key: KnowledgeBaseDetailQueryKey, signal: AbortSignal): void {
        if (signal.aborted || !sameKey(key, queryKey.value) || !owns(owner)) throw cancelled();
    }
    /** 真实读取并携带归属入缓存；每个成功阶段与 catch 均复查，只有当前失败才记录元数据戳。@param context 查询精确键和信号。@returns 当前详情与 owner；过期分支静默取消，当前失败抛安全错误。 */
    async function loadDetail({ queryKey: requestedKey, signal }: QueryFunctionContext<KnowledgeBaseDetailQueryKey>): Promise<KnowledgeBaseDetailResult> {
        if (signal.aborted || !isEnabled.value || !sameKey(requestedKey, queryKey.value)) throw cancelled();
        if (retryAttempt) {
            if (!retryAttempt.ready || retryAttempt.started || !owns(retryAttempt.owner)) throw cancelled();
            retryAttempt.started = true;
        } else {
            requestGeneration.value += 1;
        }
        const owner = captureOwner();
        if (!owner) throw cancelled();
        assertRequest(owner, requestedKey, signal);
        try {
            const data = await fetchKnowledgeBaseDetail(owner.resourceID, signal);
            assertRequest(owner, requestedKey, signal);
            if (data.id !== owner.resourceID || data.tenant_id !== owner.tenantID) {
                throw new ApiError('知识库详情响应归属不匹配，请刷新账户后重试。', 0, 0, 'contract');
            }
            assertRequest(owner, requestedKey, signal);
            if (deleted.value) throw cancelled();
            const result = { owner, data };
            assertRequest(owner, requestedKey, signal);
            return result;
        } catch (failure) {
            if (failure instanceof CancelledError) throw failure;
            assertRequest(owner, requestedKey, signal);
            const error = failure instanceof ApiError ? failure
                : new ApiError('知识库详情读取失败，请稍后重试。', 0, 0, 'network');
            failureOwners.set(error, owner);
            throw error;
        }
    }
    /** 冻结只读查询策略，无列表初值、自动重试或焦点及重连重查。@returns 当前精确详情配置。 */
    const detailQuery = useQuery(computed(() => ({ queryKey: queryKey.value, queryFn: loadDetail,
        enabled: isEnabled.value, retry: false, gcTime: 0, staleTime: 0,
        refetchOnWindowFocus: false, refetchOnReconnect: false })));

    /** 只接受当前精确缓存和观察器一致的快照；先订阅全部观察器字段，避免切键短路丢失响应式依赖。@returns 一致快照；失配时隐藏旧状态，观察器更新后重新核对。 */
    function observedState() {
        if (!isEnabled.value) return undefined;
        const observed = {
            status: detailQuery.status.value,
            fetchStatus: detailQuery.fetchStatus.value,
            dataUpdatedAt: detailQuery.dataUpdatedAt.value,
            errorUpdatedAt: detailQuery.errorUpdatedAt.value,
            data: toRaw(detailQuery.data.value),
            error: toRaw(detailQuery.error.value),
        };
        const state = queryClient.getQueryState<KnowledgeBaseDetailResult, ApiError>(queryKey.value);
        if (!state || state.status !== observed.status || state.fetchStatus !== observed.fetchStatus
            || state.dataUpdatedAt !== observed.dataUpdatedAt || state.errorUpdatedAt !== observed.errorUpdatedAt
            || toRaw(state.data) !== observed.data || toRaw(state.error) !== observed.error) return undefined;
        return state;
    }
    /** 仅在当前已完成成功且原始数据引用及归属全匹配时展示，不复制服务端状态。@returns 当前详情或 undefined。 */
    const detail = computed<KnowledgeBaseDetailView | undefined>(() => {
        const state = observedState();
        if (deleted.value || !state || isRetrying.value || state.fetchStatus !== 'idle' || state.status !== 'success'
            || detailQuery.isFetching.value || detailQuery.isError.value) return undefined;
        const result = state.data;
        if (!result || !owns(result.owner) || result.data.id !== result.owner.resourceID
            || result.data.tenant_id !== result.owner.tenantID) return undefined;
        return result.data;
    });
    /** 只公开当前失败分支打戳且缓存与观察器错误引用一致的错误，加载优先隐藏旧失败。@returns 当前安全错误或 undefined。 */
    const error = computed<ApiError | undefined>(() => {
        const state = observedState();
        if (!state || isRetrying.value || state.fetchStatus !== 'idle' || state.status !== 'error'
            || detailQuery.isFetching.value || !(state.error instanceof ApiError)) return undefined;
        const owner = failureOwners.get(toRaw(state.error));
        return owner && owns(owner) ? state.error : undefined;
    });
    /** 按当前可用身份、加载及归属安全结果派生状态；旧观察器快照只可表现为加载。@returns 当前详情状态。 */
    const status = computed<KnowledgeBaseDetailStatus>(() => {
        if (!isEnabled.value) return 'idle';
        if (isRetrying.value || detailQuery.isFetching.value) return 'loading';
        if (error.value) return error.value.status === 404 && error.value.code === 1003 ? 'not-found' : 'error';
        if (deleted.value) return 'not-found';
        return detail.value ? 'success' : 'loading';
    });

    /** 核对唯一重试锁及完整请求归属，旧 finally 不得解开新尝试。@param attempt 原重试。@returns 是否仍拥有此锁。 */
    function ownsAttempt(attempt: KnowledgeBaseDetailRetryAttempt): boolean {
        return retryAttempt?.token === attempt.token && owns(attempt.owner);
    }
    /** 同步锁定后提升请求代际，精确取消并重新读取；各 await/catch/finally 只影响原尝试，不向页面事件处理器抛错。@returns 完成当前尝试或无副作用丢弃旧分支。 */
    async function retry(): Promise<void> {
        if (isRetrying.value || !isEnabled.value) return;
        requestGeneration.value += 1;
        const owner = captureOwner();
        if (!owner) return;
        const key = queryKey.value;
        const attempt: KnowledgeBaseDetailRetryAttempt = { owner, token: Symbol('detail-retry'), ready: false, started: false };
        retryAttempt = attempt;
        isRetrying.value = true;
        try {
            if (!ownsAttempt(attempt) || !sameKey(key, queryKey.value)) return;
            /** 取消仅用于清理旧请求；失败不安装错误或修改新归属反馈。@returns 无结果。 */
            await queryClient.cancelQueries({ queryKey: key, exact: true }).catch(() => undefined);
            if (!ownsAttempt(attempt) || !sameKey(key, queryKey.value)) return;
            attempt.ready = true;
            const result = await detailQuery.refetch({ throwOnError: true });
            if (!ownsAttempt(attempt) || !sameKey(key, queryKey.value)) return;
            if (result.data && !owns(result.data.owner)) return;
        } catch {
            if (!ownsAttempt(attempt) || !sameKey(key, queryKey.value)) return;
            // 当前错误由查询失败分支及其归属戳派生，不另存一份错误或服务端数据。
        } finally {
            if (ownsAttempt(attempt) && sameKey(key, queryKey.value)) {
                retryAttempt = undefined;
                isRetrying.value = false;
            }
        }
    }
    /** 先销毁并提升全部代际，再取消移除当前精确详情；迟到分支不回填、不导航，也不清其他模块。 */
    onScopeDispose(() => {
        const key = queryKey.value;
        disposed.value = true;
        contextGeneration.value += 1;
        requestGeneration.value += 1;
        retryAttempt = undefined;
        isRetrying.value = false;
        cancelExact(key);
        queryClient.removeQueries({ queryKey: key, exact: true });
    });
    return { account, accountQuery, detail, status, error, isRetrying: readonly(isRetrying), retry };
}
