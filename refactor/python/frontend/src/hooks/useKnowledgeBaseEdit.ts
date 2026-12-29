import { computed, nextTick, onScopeDispose, readonly, ref, toRaw, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';
import type { Query } from '@tanstack/vue-query';
import { ApiError } from '../api/client';
import { isKnowledgeBaseModelSelectionRejection, isKnowledgeBasePatchNotDispatched, isKnowledgeBasePatchRejection, patchKnowledgeBase } from '../api/knowledge-bases';
import { beginKnowledgeBaseWrite, clearKnowledgeBaseWrite, getKnowledgeBaseWrite, markKnowledgeBaseWrite } from '../api/knowledge-base-write-state';
import { useSessionStore } from '../stores/session';
import { KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT, KNOWLEDGE_BASE_FORM_NAME_LIMIT } from '../types/knowledge-bases';
import type { KnowledgeBaseDetailQueryKey, KnowledgeBaseDetailResult, KnowledgeBaseDetailView,
    KnowledgeBaseEditAttempt, KnowledgeBaseEditContext, KnowledgeBaseEditDraft, KnowledgeBaseEditOwnership,
    KnowledgeBaseEditPhase, KnowledgeBaseEditVerification, PatchKnowledgeBaseInput,
    UseKnowledgeBaseEditOptions, UseKnowledgeBaseEditReturn } from '../types/knowledge-bases';

// 与 Go strings.TrimSpace 一致，不使用会额外剥离 BOM 的 JavaScript trim。
const GO_EDGE_WHITESPACE = new RegExp('^[\\u0009-\\u000d \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+|[\\u0009-\\u000d \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+$', 'g');
const UNKNOWN_MESSAGE = '保存结果未确认，请先读取核对；读取只证明当前值，不保证迟到写入不会完成。';

/** 管理两字段草稿、单次写与真实重读；所有晚到分支按完整归属丢弃，关闭先保留资源未知标记再取消接收。@param options 唯一只读详情及当前账户。@returns 冻结编辑状态与动作；不建立第二个详情查询或发布草稿缓存。 */
export function useKnowledgeBaseEdit(options: UseKnowledgeBaseEditOptions): UseKnowledgeBaseEditReturn {
    const store = useSessionStore();
    const queryClient = useQueryClient();
    const isOpen = ref(false);
    const isOpening = ref(false);
    const openingGeneration = ref(0);
    const modelOptionsScope = computed(() => `${ownerKey.value}:${openingGeneration.value}`);
    const isSubmitting = ref(false);
    const isVerifying = ref(false);
    const phase = ref<KnowledgeBaseEditPhase>('idle');
    const message = ref('');
    const draft = ref<KnowledgeBaseEditDraft>({ name: '', description: '', embedding_model_id: '', summary_model_id: '' });
    const baseline = ref<KnowledgeBaseEditDraft>({ name: '', description: '', embedding_model_id: '', summary_model_id: '' });
    const baselineCreator = ref('');
    const blocked = ref(false);
    let disposed = false;
    let contextGeneration = 0;
    let draftGeneration = 0;
    let activeAttempt: KnowledgeBaseEditAttempt | undefined;
    // 只作核对凭证的原始引用，不复制或渲染另一份服务端数据。
    let verification: KnowledgeBaseEditVerification | undefined;
    let verificationToken: symbol | undefined;

    /** 核对成功 me、有效会话与空间成员，不把旧观察器身份用于新请求。@returns 当前身份是否可用。 */
    const identityReady = computed(() => {
        const account = options.account.value;
        return !disposed && !!store.accessToken && !store.pendingLogout && !!account
            && options.accountQuery.isSuccess.value && !options.accountQuery.isFetching.value
            && account.user.is_active && !!account.user.id && Number.isSafeInteger(account.tenant.id)
            && account.tenant.id > 0 && account.tenant.status === 'active' && account.tenant.deleted_at === null
            && account.memberships.some(member => member.tenant_id === account.tenant.id
                && ['owner', 'admin', 'contributor', 'viewer'].includes(member.role))
            && /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(options.resourceID.value);
    });
    /** 精确序列化身份和原始资源标识，禁止前缀匹配或身份缺失时复用旧键。@returns 资源归属键。 */
    const ownerKey = computed(() => JSON.stringify([store.epoch, options.account.value?.user.id || '',
        options.account.value?.tenant.id || 0, options.resourceID.value]));
    /** 仅接受当前身份资源的真实成功详情；普通重读暂空不丢弃已有草稿。@returns 当前服务器详情。 */
    function currentDetail(): KnowledgeBaseDetailView | undefined {
        const detail = options.detail.value;
        return identityReady.value && options.detailStatus.value === 'success' && detail
            && detail.id === options.resourceID.value && detail.tenant_id === options.account.value?.tenant.id ? detail : undefined;
    }
    /** 按有效成员与非空创建者独立判权，不使用系统管理员绕过。@returns 当前是否可编辑。 */
    const canEdit = computed(() => {
        const account = options.account.value;
        if (!identityReady.value || !account) return false;
        const detail = currentDetail();
        if (!detail && !isOpen.value) return false;
        const creator = detail ? detail.creator_id : baselineCreator.value;
        return account.memberships.some(member => member.tenant_id === account.tenant.id
            && (['owner', 'admin'].includes(member.role)
                || (member.role === 'contributor' && !!creator && creator === account.user.id)));
    });
    /** 规范名称边缘空白，保留描述原文。@returns 待比较的名称。 */
    function normalizedName(): string { return draft.value.name.replace(GO_EDGE_WHITESPACE, ''); }
    /** 名称按实际规范值统计 Unicode 码点，不裁切历史内容。@returns 当前名称码点数。 */
    const nameLength = computed(() => Array.from(normalizedName()).length);
    /** 描述原样统计 Unicode 码点，换行计一个码点。@returns 当前描述码点数。 */
    const descriptionLength = computed(() => Array.from(draft.value.description).length);
    /** 只验证实际补丁中的名称，未改历史超长字段不阻断其他字段。@returns 字段错误，省略时为空。 */
    const nameError = computed(() => {
        if (changedFields().name === undefined) return '';
        return !normalizedName() ? '名称不能为空。' : nameLength.value > KNOWLEDGE_BASE_FORM_NAME_LIMIT
            ? `名称不能超过 ${KNOWLEDGE_BASE_FORM_NAME_LIMIT} 个字符。` : '';
    });
    /** 只验证实际补丁中的描述，空串是合法清空而非省略。@returns 字段错误，省略时为空。 */
    const descriptionError = computed(() => changedFields().description !== undefined
        && descriptionLength.value > KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT
        ? `描述不能超过 ${KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT} 个字符。` : '');
    /** 根据打开或核对时的基线仅生成实际变化字段，不覆盖未编辑字段。@returns 两字段部分补丁。 */
    function changedFields(): PatchKnowledgeBaseInput {
        const input: PatchKnowledgeBaseInput = {};
        if (draft.value.name !== baseline.value.name && normalizedName() !== baseline.value.name) input.name = normalizedName();
        if (draft.value.description !== baseline.value.description) input.description = draft.value.description;
        if (draft.value.embedding_model_id !== baseline.value.embedding_model_id) input.embedding_model_id = draft.value.embedding_model_id;
        if (draft.value.summary_model_id !== baseline.value.summary_model_id) input.summary_model_id = draft.value.summary_model_id;
        return input;
    }
    /** 注册记录和本地锁共同决定是否可保存，未知或已提交未读不能重发。@returns 是否允许新写。 */
    const canSubmit = computed(() => isOpen.value && canEdit.value && !blocked.value && !isSubmitting.value
        && !isVerifying.value && !nameError.value && !descriptionError.value && !getKnowledgeBaseWrite(ownerKey.value)
        && ['editing', 'rejected'].includes(phase.value) && Object.keys(changedFields()).length > 0);

    /** 捕获上下文和草稿代际，不保存凭据。@returns 当前有效归属。 */
    function captureOwner(): KnowledgeBaseEditOwnership | undefined {
        const account = options.account.value;
        if (!identityReady.value || !account || !isOpen.value || !canEdit.value) return undefined;
        return { epoch: store.epoch, userID: account.user.id, tenantID: account.tenant.id,
            resourceID: options.resourceID.value, contextGeneration, draftGeneration };
    }
    /** 核对完整身份及两种代际，防止 A→B→A 和关闭重开污染。@param owner 原归属。@returns 是否仍拥有草稿。 */
    function owns(owner: KnowledgeBaseEditOwnership): boolean {
        const current = captureOwner();
        return !!current && current.epoch === owner.epoch && current.userID === owner.userID
            && current.tenantID === owner.tenantID && current.resourceID === owner.resourceID
            && current.contextGeneration === owner.contextGeneration && current.draftGeneration === owner.draftGeneration;
    }
    /** 校验本地尝试令牌、完整归属和取消状态，旧 finally 不能释放新锁。@param attempt 原尝试。@returns 是否拥有尝试。 */
    function ownsAttempt(attempt: KnowledgeBaseEditAttempt): boolean {
        return activeAttempt?.token === attempt.token && !attempt.controller.signal.aborted && owns(attempt.owner);
    }
    /** 核对跨实例资源锁，读取或响应不能清除新令牌记录。@param attempt 原尝试。@returns 记录是否仍归本尝试。 */
    function ownsMarker(attempt: KnowledgeBaseEditAttempt): boolean {
        return ownsAttempt(attempt) && attempt.registryToken !== undefined
            && getKnowledgeBaseWrite(attempt.ownerKey)?.operation === 'patch'
            && getKnowledgeBaseWrite(attempt.ownerKey)?.token === attempt.registryToken;
    }
    /** 构造当前精确详情键，排除任何列表和其他资源。@param owner 捕获的归属。@returns 详情查询键。 */
    function detailKey(owner: KnowledgeBaseEditOwnership): KnowledgeBaseDetailQueryKey {
        return ['knowledge-bases', 'detail', owner.epoch, owner.userID, owner.tenantID, owner.resourceID];
    }
    /** 开始本地互斥尝试；写入注册由 submit 在首个 await 前同步完成。@param registryToken 可选已有资源令牌。@returns 捕获成功的尝试。 */
    function startAttempt(registryToken?: symbol): KnowledgeBaseEditAttempt | undefined {
        const owner = captureOwner();
        if (!owner || activeAttempt) return undefined;
        const attempt: KnowledgeBaseEditAttempt = { owner, token: Symbol('knowledge-base-edit'), ownerKey: ownerKey.value,
            controller: new AbortController(), dispatched: false, committed: false, registryToken };
        activeAttempt = attempt;
        verification = undefined;
        verificationToken = undefined;
        return attempt;
    }
    /** 先保留已派发写的未知标记，再废弃本地锁和中止接收；尚未派发只清自己的 pending。 */
    function abandonAttempt(): void {
        const attempt = activeAttempt;
        if (attempt && attempt.registryToken === attempt.token) {
            if (attempt.dispatched) markKnowledgeBaseWrite(attempt.ownerKey, attempt.token,
                attempt.committed ? 'committed-unread' : 'uncertain');
            else clearKnowledgeBaseWrite(attempt.ownerKey, attempt.token);
        }
        activeAttempt = undefined;
        verification = undefined;
        verificationToken = undefined;
        isSubmitting.value = false;
        isVerifying.value = false;
        attempt?.controller.abort();
    }
    /** 丢弃旧草稿并提升代际；关闭不代表服务端回滚，也不会释放已派发写的资源标记。 */
    function close(): void {
        openingGeneration.value += 1;
        isOpening.value = false;
        abandonAttempt();
        draftGeneration += 1;
        isOpen.value = false;
        draft.value = { name: '', description: '', embedding_model_id: '', summary_model_id: '' };
        baseline.value = { name: '', description: '', embedding_model_id: '', summary_model_id: '' };
        baselineCreator.value = '';
        phase.value = 'idle';
        message.value = '';
    }
    /** 同步处理身份可用性、角色与资源变化；普通详情重读暂空不构成切代。@param next 当前上下文。@param previous 原上下文。 */
    function changeContext(next: KnowledgeBaseEditContext, previous: KnowledgeBaseEditContext): void {
        if (next.every((part, index) => part === previous[index])) return;
        // 必须在关闭及 abort 前登记未知；不可用时不能用 captureOwner 判定旧尝试。
        abandonAttempt();
        contextGeneration += 1;
        blocked.value = false;
        close();
    }
    /** 身份与成员角色变化同步切代；仅在打开时追踪创建者权限撤销。@returns 生命周期上下文。 */
    const context = computed<KnowledgeBaseEditContext>(() => [ownerKey.value, identityReady.value,
        options.account.value?.memberships.filter(member => member.tenant_id === options.account.value?.tenant.id)
            .map(member => member.role).join('|') || '', isOpen.value ? canEdit.value : false]);
    /** 只订阅身份、可用性和成员角色；打开关闭不冒充身份变化，权限另行同步检查。@returns 身份上下文。 */
    watch(() => [context.value[0], context.value[1], context.value[2]] as const,
        /** 核对身份维度，关闭旧草稿并保护在途写。@param next 当前身份。@param previous 原身份。 */
        (next, previous) => changeContext([next[0], next[1], next[2], false], [previous[0], previous[1], previous[2], false]), { flush: 'sync' });
    watch(canEdit,
        /** 只有真实权限撤销才关闭，重读期间使用基线创建者保持草稿。@param allowed 当前权限。 */
        (allowed) => { if (!allowed && isOpen.value) { abandonAttempt(); contextGeneration += 1; close(); } }, { flush: 'sync' });

    /** 取消并失效捕获身份的 all/mine/others，拒绝详情键，不移除挂载观察器。失败由原尝试处理。@param attempt 当前尝试。@returns 当前归属下完成；过期静默返回。 */
    async function invalidateLists(attempt: KnowledgeBaseEditAttempt): Promise<void> {
        if (!ownsAttempt(attempt)) return;
        /** 精确限定身份与列表筛选，不依赖字符串前缀。@param query 待检查查询。@returns 是否属于本次列表集合。 */
        const predicate = (query: Query): boolean => {
            const key = query.queryKey;
            const owner = attempt.owner;
            return key.length === 5 && key[0] === 'knowledge-bases' && key[1] === owner.epoch
                && key[2] === owner.userID && key[3] === owner.tenantID && ['all', 'mine', 'others'].includes(String(key[4]));
        };
        await queryClient.cancelQueries({ predicate });
        if (!ownsAttempt(attempt)) return;
        await queryClient.invalidateQueries({ predicate, refetchType: 'none' });
        if (!ownsAttempt(attempt)) return;
    }
    /** 使用原只读 retry 真实读取，校验新缓存原始引用与当前观察器一致；Promise resolve 不是成功凭据。@param attempt 当前尝试。@returns 本次真实读回；短路、失败和归属失配为 undefined。 */
    async function readCurrentDetail(attempt: KnowledgeBaseEditAttempt): Promise<KnowledgeBaseDetailResult | undefined> {
        if (!ownsMarker(attempt) || options.isDetailRetrying.value) return undefined;
        const key = detailKey(attempt.owner);
        const previous = toRaw(queryClient.getQueryData<KnowledgeBaseDetailResult>(key));
        await options.retryDetail();
        if (!ownsMarker(attempt)) return undefined;
        await nextTick();
        if (!ownsMarker(attempt)) return undefined;
        const state = queryClient.getQueryState<KnowledgeBaseDetailResult>(key);
        const result = toRaw(state?.data);
        if (!state || state.status !== 'success' || state.fetchStatus !== 'idle' || !result || result === previous
            || options.isDetailRetrying.value || options.detailStatus.value !== 'success'
            || toRaw(options.detail.value) !== toRaw(result.data)
            || result.owner.epoch !== attempt.owner.epoch || result.owner.userID !== attempt.owner.userID
            || result.owner.tenantID !== attempt.owner.tenantID || result.owner.resourceID !== attempt.owner.resourceID
            || result.data.id !== attempt.owner.resourceID || result.data.tenant_id !== attempt.owner.tenantID) return undefined;
        return result;
    }
    /** 按资源标记展示安全反馈；pending 属于其他仍在执行实例，不可解除。@param state 注册状态。 */
    function showMarker(state: string): void {
        const operation = getKnowledgeBaseWrite(ownerKey.value)?.operation;
        if (operation === 'delete' || operation === 'upload') {
            phase.value = 'uncertain';
            message.value = operation === 'upload' ? '上传仍待核对，不能编辑。'
                : '此资源已有删除请求，只能查看；编辑核对或确认不能解除删除保护。';
            return;
        }
        phase.value = state === 'committed-unread' ? 'saved-unread' : 'uncertain';
        message.value = state === 'committed-unread' ? '已保存，详情读取失败；只能重试读取，不要再次保存。'
            : state === 'pending' ? '此知识库已有保存请求在处理，请等待结果；关闭不会撤销写入。' : UNKNOWN_MESSAGE;
    }
    /** 打开意图先真实 GET，只有新缓存引用和完整归属一致才建立四字段基线；失败可明确重试，绝不使用旧列表基线。@returns 成功打开，失败仅反馈且保留资源未知标记。 */
    async function open(): Promise<void> {
        if (isOpen.value || isOpening.value || !canEdit.value || options.isDetailRetrying.value) return;
        const owner = ownerKey.value;
        const version = ++openingGeneration.value;
        const key: KnowledgeBaseDetailQueryKey = ['knowledge-bases', 'detail', store.epoch,
            options.account.value!.user.id, options.account.value!.tenant.id, options.resourceID.value];
        const previous = toRaw(queryClient.getQueryData<KnowledgeBaseDetailResult>(key));
        isOpening.value = true;
        /** 打开前不依赖草稿权限；切身份、关闭或新意图均永久失效。@returns 是否仍属本次打开。 */
        const ownsOpen = (): boolean => !disposed && identityReady.value && ownerKey.value === owner
            && version === openingGeneration.value;
        try {
            await options.retryDetail();
            if (!ownsOpen()) return;
            await nextTick();
            if (!ownsOpen()) return;
            const state = queryClient.getQueryState<KnowledgeBaseDetailResult>(key);
            const result = toRaw(state?.data);
            const detail = currentDetail();
            if (!state || state.status !== 'success' || state.fetchStatus !== 'idle' || !result || result === previous
                || !detail || toRaw(detail) !== toRaw(result.data) || !canEdit.value
                || result.owner.epoch !== store.epoch || result.owner.userID !== options.account.value?.user.id
                || result.owner.tenantID !== options.account.value?.tenant.id || result.owner.resourceID !== options.resourceID.value) {
                message.value = '最新详情读取未完成，尚未建立草稿，请重试打开。';
                return;
            }
            draftGeneration += 1;
            baselineCreator.value = detail.creator_id;
            baseline.value = { name: detail.name, description: detail.description,
                embedding_model_id: detail.embedding_model_id, summary_model_id: detail.summary_model_id };
            draft.value = { ...baseline.value };
            isOpen.value = true;
            phase.value = 'editing';
            message.value = blocked.value ? '请先恢复会话或权限并重新读取，不能直接重提。' : '';
            const marker = getKnowledgeBaseWrite(ownerKey.value);
            if (marker) {
                showMarker(marker.state);
                if (marker.operation === 'patch' && marker.state !== 'pending') await verify();
            }
        } catch {
            if (ownsOpen()) message.value = '最新详情读取失败，尚未建立草稿，请重试打开。';
        } finally {
            if (ownsOpen()) isOpening.value = false;
        }
    }
    /** 真实重读已确认提交；失败保留 committed-unread，成功关闭本草稿并展示服务端当前值。@param attempt 已提交尝试。@param input 本次实际补丁，仅比较提交字段。@returns 不反转保存成功。 */
    async function finishCommitted(attempt: KnowledgeBaseEditAttempt, input?: PatchKnowledgeBaseInput): Promise<void> {
        if (!ownsMarker(attempt)) return;
        let listFailed = false;
        try { await invalidateLists(attempt); }
        catch { if (!ownsMarker(attempt)) return; listFailed = true; }
        if (!ownsMarker(attempt)) return;
        const result = await readCurrentDetail(attempt);
        if (!ownsMarker(attempt)) return;
        if (!result) { showMarker('committed-unread'); return; }
        const matches = !input || (input.name === undefined || input.name === result.data.name)
            && (input.description === undefined || input.description === result.data.description)
            && (input.embedding_model_id === undefined || input.embedding_model_id === result.data.embedding_model_id)
            && (input.summary_model_id === undefined || input.summary_model_id === result.data.summary_model_id);
        if (!clearKnowledgeBaseWrite(attempt.ownerKey, attempt.registryToken!)) return;
        close();
        phase.value = 'verified';
        message.value = (matches ? '已保存并读取核对。' : '已保存，但当前值已被修改，请以服务器为准。')
            + (listFailed ? '列表失效未完成，请返回后重试列表。' : '');
    }
    /** 同步互斥后仅派发一次 PATCH；明确拒绝保留草稿，未知先 GET，已保存读失败绝不重提。@returns 所有失败转换为安全状态；旧分支不修改新锁。 */
    async function submit(): Promise<void> {
        if (!isOpen.value || !canEdit.value || blocked.value || isSubmitting.value || isVerifying.value || activeAttempt
            || !['editing', 'rejected'].includes(phase.value)) return;
        if (getKnowledgeBaseWrite(ownerKey.value)) { showMarker(getKnowledgeBaseWrite(ownerKey.value)!.state); return; }
        if (nameError.value || descriptionError.value) { message.value = '请先修正字段错误。'; return; }
        const input = changedFields();
        if (!Object.keys(input).length) { message.value = '没有修改，无需保存。'; return; }
        const attempt = startAttempt();
        if (!attempt) return;
        attempt.registryToken = attempt.token;
        if (!beginKnowledgeBaseWrite(attempt.ownerKey, attempt.token)) { activeAttempt = undefined; return; }
        isSubmitting.value = true;
        phase.value = 'saving';
        message.value = '正在保存；关闭仅取消接收，不保证服务端回滚。';
        try {
            await invalidateLists(attempt);
            if (!ownsMarker(attempt)) return;
            const saved = await patchKnowledgeBase(attempt.owner.resourceID, input, attempt.controller.signal, attempt.token,
                /** 仅公共客户端完成预检后、唯一 fetch 前同步派发；过期尝试不发送。@returns 是否获准派发。 */
                () => {
                    if (!ownsMarker(attempt)) return false;
                    attempt.dispatched = true;
                    return true;
                });
            if (!ownsMarker(attempt)) return;
            if (saved.tenant_id !== attempt.owner.tenantID) throw new ApiError('保存响应归属不匹配。', 0, 0, 'contract');
            attempt.committed = true;
            markKnowledgeBaseWrite(attempt.ownerKey, attempt.token, 'committed-unread');
            phase.value = 'verifying';
            isVerifying.value = true;
            await finishCommitted(attempt, input);
            if (!ownsAttempt(attempt)) return;
        } catch (error) {
            if (!ownsMarker(attempt)) return;
            if (attempt.committed) {
                showMarker('committed-unread');
            } else if (!attempt.dispatched || isKnowledgeBasePatchNotDispatched(error, attempt.token)) {
                clearKnowledgeBaseWrite(attempt.ownerKey, attempt.token);
                phase.value = 'editing';
                message.value = '尚未发送保存请求：请检查输入、当前会话或列表准备状态后重试。';
            } else if (isKnowledgeBasePatchRejection(error, attempt.token)) {
                clearKnowledgeBaseWrite(attempt.ownerKey, attempt.token);
                phase.value = 'rejected';
                blocked.value = [401, 403, 404].includes(error.status) && !isKnowledgeBaseModelSelectionRejection(error, attempt.token);
                message.value = error.message;
            } else {
                markKnowledgeBaseWrite(attempt.ownerKey, attempt.token, 'uncertain');
                showMarker('uncertain');
                try { await invalidateLists(attempt); }
                catch { if (!ownsAttempt(attempt)) return; /* 未知写保持未知，不将列表失败改写成未保存。 */ }
                if (!ownsAttempt(attempt)) return;
            }
        } finally {
            if (ownsAttempt(attempt)) {
                activeAttempt = undefined;
                isSubmitting.value = false;
                isVerifying.value = false;
            }
        }
    }
    /** 仅 GET 核对未知或已保存资源；未知成功仍须用户同令牌确认新意图，不宣称原写成功。@returns 失败保留注册标记和草稿，所有清理仅属于本尝试。 */
    async function verify(): Promise<void> {
        if (!isOpen.value || !canEdit.value || activeAttempt || isSubmitting.value || isVerifying.value) return;
        const marker = getKnowledgeBaseWrite(ownerKey.value);
        if (!marker) return;
        if (marker.operation !== 'patch') { showMarker(marker.state); return; }
        if (marker.state === 'pending') { showMarker(marker.state); return; }
        const attempt = startAttempt(marker.token);
        if (!attempt) return;
        isVerifying.value = true;
        phase.value = 'verifying';
        message.value = '正在读取当前持久化值，不会重新发送保存请求。';
        try {
            if (marker.state === 'committed-unread') {
                await finishCommitted(attempt);
                if (!ownsAttempt(attempt)) return;
            } else {
                await invalidateLists(attempt);
                if (!ownsMarker(attempt)) return;
                const result = await readCurrentDetail(attempt);
                if (!ownsMarker(attempt)) return;
                showMarker('uncertain');
                if (!result) { message.value = `${UNKNOWN_MESSAGE} 本次读取尚未确认，请重试读取。`; return; }
                verification = { owner: attempt.owner, attemptToken: attempt.token, registryToken: marker.token, result };
                verificationToken = attempt.token;
                message.value = '已读取当前值，请与详情比较草稿；这不证明原写成功或迟到写入结束。明确“核对并继续编辑”后才可发起新的保存意图。';
            }
        } catch {
            if (!ownsMarker(attempt)) return;
            showMarker(marker.state);
            message.value += ' 本次读取尚未确认，请重试读取。';
        } finally {
            if (ownsAttempt(attempt)) { activeAttempt = undefined; isVerifying.value = false; }
        }
    }
    /** 仅以最近真实读回、完整草稿归属及同资源令牌确认新的编辑意图；保留输入，以服务器当前值重设基线，不自动写入。 */
    function acknowledgeVerification(): void {
        const proof = verification;
        if (!proof || proof.attemptToken !== verificationToken || activeAttempt || isVerifying.value
            || isSubmitting.value || !owns(proof.owner) || options.isDetailRetrying.value
            || getKnowledgeBaseWrite(ownerKey.value)?.operation !== 'patch'
            || getKnowledgeBaseWrite(ownerKey.value)?.token !== proof.registryToken
            || getKnowledgeBaseWrite(ownerKey.value)?.state !== 'uncertain') return;
        const state = queryClient.getQueryState<KnowledgeBaseDetailResult>(detailKey(proof.owner));
        const result = toRaw(state?.data);
        if (!state || state.status !== 'success' || state.fetchStatus !== 'idle' || result !== proof.result
            || options.detailStatus.value !== 'success' || toRaw(options.detail.value) !== toRaw(result.data)) return;
        if (!clearKnowledgeBaseWrite(ownerKey.value, proof.registryToken)) return;
        baseline.value = { name: result.data.name, description: result.data.description,
            embedding_model_id: result.data.embedding_model_id, summary_model_id: result.data.summary_model_id };
        baselineCreator.value = result.data.creator_id;
        verification = undefined;
        verificationToken = undefined;
        phase.value = 'editing';
        message.value = '已确认以刚读取的当前值作为新基线，保留草稿；下一次保存是新的意图，仍可能与并发或迟到写入冲突。';
    }
    /** 卸载先登记未知并失效全部代际，再中止旧请求；不清其他资源注册记录。 */
    onScopeDispose(() => {
        abandonAttempt();
        disposed = true;
        contextGeneration += 1;
        draftGeneration += 1;
        isOpen.value = false;
    });
    return { isOpen: readonly(isOpen), canEdit, isSubmitting: readonly(isSubmitting), isVerifying: readonly(isVerifying),
        canSubmit, phase: readonly(phase), message: readonly(message), draft, baseline: readonly(baseline),
        isOpening: readonly(isOpening), modelOptionsScope, nameError, descriptionError,
        nameLength, descriptionLength,
        open, close, submit, verify, acknowledgeVerification };
}
