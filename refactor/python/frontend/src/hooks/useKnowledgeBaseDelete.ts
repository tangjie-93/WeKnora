import { computed, onScopeDispose, readonly, ref, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';
import type { Query } from '@tanstack/vue-query';
import { deleteKnowledgeBase, knowledgeBaseDeleteFailureEvidence } from '../api/knowledge-bases';
import { beginKnowledgeBaseWrite, clearKnowledgeBaseWrite, getKnowledgeBaseWrite, markKnowledgeBaseWrite } from '../api/knowledge-base-write-state';
import { useSessionStore } from '../stores/session';
import type { KnowledgeBaseDeleteAttempt, KnowledgeBaseView, UseKnowledgeBaseDeleteOptions, UseKnowledgeBaseDeleteReturn } from '../types/knowledge-bases';

const UNKNOWN = '删除结果未确认；仅可读取核对，当前会话不能再次删除。读取成功或不存在都不证明迟到写入已经结束。';
const COMMITTED = '已删除，列表尚未核对；只能重试读取，不要再次删除。';

/** 协调单次删除和只读核对，不复制编辑恢复状态机；切代与卸载先保留未知再取消。@param options 当次选择、唯一详情及现有列表网络回执。@returns 删除确认状态及只读动作。 */
export function useKnowledgeBaseDelete(options: UseKnowledgeBaseDeleteOptions): UseKnowledgeBaseDeleteReturn {
    const store = useSessionStore();
    const client = useQueryClient();
    const selection = options.selection;
    const ownerKey = JSON.stringify([selection.epoch, selection.userID, selection.tenantID, selection.resourceID]);
    const isBusy = ref(false);
    const feedback = ref('');
    const blocked = ref(false);
    let requiresIdentityRefresh = false;
    let disposed = false;
    let generation = 0;
    let active: KnowledgeBaseDeleteAttempt | undefined;
    const marker = computed(() => getKnowledgeBaseWrite(ownerKey));
    /** 所有归属来自捕获选择与当前可信账户，详情暂空不废弃写后收尾。@returns 是否仍拥有当前选择。 */
    function owns(): boolean {
        const account = options.account.value;
        return !disposed && options.isSelectionCurrent(selection) && selection.epoch === store.epoch
            && !!store.accessToken && !store.pendingLogout && options.accountQuery.isSuccess.value
            && !options.accountQuery.isFetching.value && !!account?.user.is_active
            && account.user.id === selection.userID && account.tenant.id === selection.tenantID
            && account.tenant.status === 'active' && account.tenant.deleted_at === null;
    }
    const allowed = computed(() => owns() && !!options.account.value?.memberships.some(member =>
        member.tenant_id === selection.tenantID && ['owner', 'admin'].includes(member.role)));
    const locked = computed(() => !!marker.value || blocked.value);
    const message = computed(() => feedback.value || (marker.value?.operation === 'delete'
        ? ['committed-unread', 'deleted'].includes(marker.value.state) ? COMMITTED
            : marker.value.state === 'pending' ? '此资源已有删除请求在处理；关闭不会撤销请求。' : UNKNOWN
        : marker.value?.operation === 'upload' ? '上传仍待核对，不能删除。'
            : marker.value ? '此资源已有编辑写入待核对，不能删除。' : ''));
    const canSubmit = computed(() => allowed.value && !isBusy.value && !locked.value
        && options.detailStatus.value === 'success' && options.detail.value?.id === selection.resourceID
        && options.detail.value.tenant_id === selection.tenantID);
    /** 核对本地尝试令牌、代际和选择，旧 finally 不能释放新锁。@param attempt 当次尝试。@returns 是否当前。 */
    function ownsAttempt(attempt: KnowledgeBaseDeleteAttempt): boolean {
        return owns() && active?.token === attempt.token && generation === attempt.generation
            && !attempt.controller.signal.aborted;
    }
    /** 只匹配当前身份三筛选及目标详情，绝不触及其他账户与模块。@param query 查询对象。@returns 是否匹配。 */
    function matches(query: Query): boolean {
        const key = query.queryKey;
        return key[0] === 'knowledge-bases' && (key.length === 5 && key[1] === selection.epoch
            && key[2] === selection.userID && key[3] === selection.tenantID
            && ['all', 'mine', 'others'].includes(String(key[4]))
            || key.length === 6 && key[1] === 'detail' && key[2] === selection.epoch
            && key[3] === selection.userID && key[4] === selection.tenantID && key[5] === selection.resourceID);
    }
    /** 取消再失效精确查询，不自动重查；每个 await 后复核。@param attempt 本次尝试。@returns 过期静默返回。 */
    async function invalidate(attempt: KnowledgeBaseDeleteAttempt): Promise<void> {
        if (!ownsAttempt(attempt)) return;
        await client.cancelQueries({ predicate: matches });
        if (!ownsAttempt(attempt)) return;
        await client.invalidateQueries({ predicate: matches, refetchType: 'none' });
        if (!ownsAttempt(attempt)) return;
    }
    /** 已确认成功只凭原列表网络事件回执及原始读回缺席收尾；读失败或仍包含目标保持已删除未核对。@param attempt 当前只读/写尝试。@returns 不反转已提交结果。 */
    async function finishCommitted(attempt: KnowledgeBaseDeleteAttempt): Promise<void> {
        feedback.value = COMMITTED;
        await invalidate(attempt);
        if (!ownsAttempt(attempt)) return;
        const refreshed = await options.refreshList(selection);
        if (!ownsAttempt(attempt)) return;
        const state = client.getQueryState<KnowledgeBaseView[]>(['knowledge-bases', selection.epoch,
            selection.userID, selection.tenantID, selection.creator]);
        if (!refreshed || !state || state.status !== 'success' || state.fetchStatus !== 'idle'
            || !state.data || state.data.some(item => item.id === selection.resourceID)) return;
        const record = getKnowledgeBaseWrite(ownerKey);
        if (record?.operation !== 'delete' || !['committed-unread', 'deleted'].includes(record.state)) return;
        markKnowledgeBaseWrite(ownerKey, record.token, 'deleted');
        options.release(selection.token, '知识库已删除并读取核对。');
    }
    /** 放弃前同步登记飞行写，再失效并 abort；只清自己尚未派发的 pending。 */
    function abandon(): void {
        const attempt = active;
        if (attempt && getKnowledgeBaseWrite(ownerKey)?.token === attempt.token) {
            if (attempt.dispatched) markKnowledgeBaseWrite(ownerKey, attempt.token,
                attempt.committed ? 'committed-unread' : 'uncertain');
            else clearKnowledgeBaseWrite(ownerKey, attempt.token, 'delete');
        }
        generation += 1;
        active = undefined;
        isBusy.value = false;
        attempt?.controller.abort();
    }
    /** 同步占用共享注册后只发送一个 DELETE；拒绝清自己的 pending，未知永不解锁，成功只重读。@returns 失败转安全反馈，所有晚到分支无副作用。 */
    async function submit(): Promise<void> {
        if (!canSubmit.value || active) return;
        const attempt: KnowledgeBaseDeleteAttempt = { token: Symbol('knowledge-base-delete'), generation,
            controller: new AbortController(), dispatched: false, committed: false };
        if (!beginKnowledgeBaseWrite(ownerKey, attempt.token, 'delete')) return;
        active = attempt;
        isBusy.value = true;
        feedback.value = '正在删除；关闭仅取消接收，不保证服务端回滚。';
        try {
            await invalidate(attempt);
            if (!ownsAttempt(attempt)) return;
            await deleteKnowledgeBase(selection.resourceID, attempt.controller.signal, attempt.token,
                /** 仅唯一 fetch 前核验归属和权限，过期不发送。@returns 是否允许派发。 */
                () => {
                    if (!ownsAttempt(attempt) || !allowed.value || getKnowledgeBaseWrite(ownerKey)?.token !== attempt.token) return false;
                    attempt.dispatched = true;
                    return true;
                });
            if (!ownsAttempt(attempt)) return;
            attempt.committed = true;
            markKnowledgeBaseWrite(ownerKey, attempt.token, 'committed-unread');
            await finishCommitted(attempt);
            if (!ownsAttempt(attempt)) return;
        } catch (error) {
            if (!ownsAttempt(attempt)) return;
            if (attempt.committed) { feedback.value = COMMITTED; return; }
            const evidence = knowledgeBaseDeleteFailureEvidence(error, selection.resourceID, attempt.token);
            if (!attempt.dispatched || evidence?.phase === 'not-dispatched') {
                clearKnowledgeBaseWrite(ownerKey, attempt.token, 'delete');
                feedback.value = '删除请求尚未发送，请检查当前账户和读取状态后重新确认。';
            } else if (evidence?.phase === 'response') {
                clearKnowledgeBaseWrite(ownerKey, attempt.token, 'delete');
                blocked.value = [401, 403, 404].includes(evidence.status);
                requiresIdentityRefresh = [401, 403].includes(evidence.status);
                feedback.value = evidence.status === 409 ? '未删除：知识库非空或存在不支持的关联。'
                    : evidence.status === 404 ? '未删除：资源不存在或当前不可见，请关闭并核对列表。'
                        : evidence.status === 401 || evidence.status === 403 ? '未删除：请先恢复身份与权限，再发起新的菜单意图。'
                            : '未删除：资源地址或认证参数不符合要求。';
                if (evidence.status === 404) {
                    await options.refreshList(selection);
                    if (!ownsAttempt(attempt)) return;
                }
            } else {
                markKnowledgeBaseWrite(ownerKey, attempt.token, 'uncertain');
                feedback.value = UNKNOWN;
            }
        } finally {
            if (ownsAttempt(attempt)) { active = undefined; isBusy.value = false; }
        }
    }
    /** 仅安全 GET；未知 GET200/404均不解锁，已提交仅凭现有列表回执收尾。@returns 读取失败保持原写标记，清理仅属于本尝试。 */
    async function read(): Promise<void> {
        if (!owns() || active || isBusy.value) return;
        const attempt: KnowledgeBaseDeleteAttempt = { token: Symbol('delete-read'), generation,
            controller: new AbortController(), dispatched: false, committed: false };
        active = attempt;
        isBusy.value = true;
        try {
            const record = marker.value;
            if (record?.operation === 'delete' && ['committed-unread', 'deleted'].includes(record.state)) {
                await finishCommitted(attempt);
                if (!ownsAttempt(attempt)) return;
            } else {
                await options.retryDetail();
                if (!ownsAttempt(attempt)) return;
                await options.refreshList(selection);
                if (!ownsAttempt(attempt)) return;
                if (record) feedback.value = record.operation === 'delete' ? UNKNOWN
                    : record.operation === 'upload' ? '上传仍待核对，不能删除。' : '编辑写入仍待核对，删除未解锁。';
            }
        } catch {
            if (ownsAttempt(attempt)) feedback.value = marker.value?.operation === 'delete'
                && ['committed-unread', 'deleted'].includes(marker.value.state) ? COMMITTED
                    : marker.value?.operation === 'upload' ? '上传仍待核对，不能删除。'
                        : marker.value ? `${UNKNOWN} 本次读取尚未确认。` : '详情尚未读取，请重试读取。';
        } finally {
            if (ownsAttempt(attempt)) { active = undefined; isBusy.value = false; }
        }
    }
    /** 关闭不清未知/终态；先保留标记，再交父级按精确选择返焦。 */
    function close(): void {
        if (!owns()) return;
        const text = message.value;
        abandon();
        options.release(selection.token, text);
        // 明确身份拒绝后，关闭先触发可信 me 重验；旧权限不能直接开启下一菜单意图。
        if (requiresIdentityRefresh) void options.accountQuery.refetch().catch(() => undefined);
    }
    /** 选择或权限同步失效先保留未知，ABA也提升代际。 */
    watch(() => [owns(), allowed.value], ([current, permitted]) => {
        if (!current || !permitted) abandon();
    }, { flush: 'sync' });
    onScopeDispose(() => { abandon(); disposed = true; });
    return { canSubmit, isBusy: readonly(isBusy), message, locked, submit, read, close };
}
