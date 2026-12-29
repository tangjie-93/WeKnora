import { computed, nextTick, onScopeDispose, readonly, ref, shallowReadonly, shallowRef, toRaw, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';
import { ApiError } from '../api/client';
import { downloadKnowledgeDocument, isProvenUploadRejection, listKnowledgeDocuments, uploadKnowledgeDocument } from '../api/knowledge';
import { beginKnowledgeBaseWrite, clearKnowledgeBaseWrite, completeKnowledgeUploadReadback, confirmKnowledgeUpload,
    getKnowledgeBaseWrite, isKnowledgeBaseDeleted, markKnowledgeBaseWrite, markKnowledgeUploadReadback,
    resetKnowledgeUploadReadbackForRole } from '../api/knowledge-base-write-state';
import { useSessionStore } from '../stores/session';
import { KNOWLEDGE_ROLES, KNOWLEDGE_UUID } from '../types/knowledge';
import type { DocumentPage, DocumentView, KnowledgeAttempt, KnowledgeDocumentOwner, KnowledgeOriginalURL,
    KnowledgeReadbackSlot, KnowledgeReadState, KnowledgeUploadAttempt, KnowledgeUploadFeedback,
    UseKnowledgeDocumentsOptions, UseKnowledgeDocumentsReturn } from '../types/knowledge';
import type { KnowledgeBaseDetailQueryKey, KnowledgeBaseDetailResult } from '../types/knowledge-bases';

const PAGE_SIZE = 20;
const SAVED = '原件已保存，尚未解析。';
const UNKNOWN = '上传结果未确认。当前会话只允许读取，刷新不会解除写保护。';
const AUTH_LOST = [401, 403, 404];

/** 按真实详情和每次网络尝试隔离上传、列表、统计、附件；失效时同步隐藏并取消，写后仅读取缺位。@param options 当前页面唯一详情源及资源标识。@returns 独立读写状态和操作。 */
export function useKnowledgeDocuments(options: UseKnowledgeDocumentsOptions): UseKnowledgeDocumentsReturn {
    const { source } = options;
    const session = useSessionStore();
    const query = useQueryClient();
    const visible = ref(false);
    const documents = shallowRef<DocumentPage>();
    const listState = ref<KnowledgeReadState>('idle');
    const listMessage = ref('');
    const statsReading = ref(false);
    const statsFailed = ref(false);
    const uploading = ref(false);
    const feedback = ref<KnowledgeUploadFeedback>('');
    const message = ref('');
    const downloadID = ref('');
    const downloadMessage = ref('');
    let generation = 0;
    const denied = shallowRef<KnowledgeDocumentOwner>();
    const recovering = ref(false);
    const recovered = shallowRef<KnowledgeDocumentOwner>();
    let recoveryToken: symbol | undefined;
    let recoveryList: Promise<void> | undefined;
    let disposed = false;
    let deniedDetail: KnowledgeBaseDetailResult | undefined;
    let requireNewDetail = false;
    let targetPage = 1;
    let listAttempt: KnowledgeAttempt | undefined;
    let uploadAttempt: KnowledgeUploadAttempt | undefined;
    let statsAttempt: KnowledgeAttempt | undefined;
    let downloadAttempt: KnowledgeAttempt | undefined;
    let objectURL: KnowledgeOriginalURL | undefined;

    /** 当前经过 me 验证且未确认删除的资源身份。@returns 完整资源键及角色，身份失效则为空。 */
    const identity = computed(() => {
        const account = source.account.value;
        const id = options.resourceID.value;
        if (!session.accessToken || session.pendingLogout || !source.accountQuery.isSuccess.value
            || source.accountQuery.isFetching.value || !account?.user.is_active || !account.user.id
            || account.tenant.status !== 'active' || account.tenant.deleted_at !== null
            || !Number.isSafeInteger(account.tenant.id) || account.tenant.id < 1 || !KNOWLEDGE_UUID.test(id)) return undefined;
        const role = KNOWLEDGE_ROLES.find(value => account.memberships.some(member =>
            member.tenant_id === account.tenant.id && member.role === value));
        const key = JSON.stringify([session.epoch, account.user.id, account.tenant.id, id]);
        return role && !isKnowledgeBaseDeleted(key) ? { epoch: session.epoch, userID: account.user.id,
            tenantID: account.tenant.id, resourceID: id, role, key } : undefined;
    });
    const ownerScope = computed(() => identity.value ? `${identity.value.key}:${identity.value.role}` : '');
    const recoveryScope = computed(() => JSON.stringify([session.epoch, options.resourceID.value]));
    const needsRecovery = computed(() => !!denied.value && session.epoch === denied.value.epoch
        && options.resourceID.value === denied.value.resourceID && !!session.accessToken && !session.pendingLogout);
    const marker = computed(() => identity.value ? getKnowledgeBaseWrite(identity.value.key) : undefined);
    const writeBlocked = computed(() => !!marker.value);
    const canUpload = computed(() => visible.value && listState.value === 'success' && documents.value?.canUpload === true
        && identity.value?.role !== 'viewer' && !writeBlocked.value && !uploading.value);
    const uploadFeedback = computed<KnowledgeUploadFeedback>(() => visible.value
        ? marker.value?.operation === 'upload' && marker.value.state === 'uncertain' ? 'uncertain' : feedback.value : '');
    const uploadMessage = computed(() => uploadFeedback.value === 'uncertain' ? UNKNOWN : visible.value ? message.value : '');
    const stats = computed(() => visible.value && !statsReading.value && !statsFailed.value
        && source.status.value === 'success' ? source.detail.value : undefined);
    const statsState = computed<KnowledgeReadState>(() => !visible.value ? 'idle'
        : statsReading.value || source.status.value === 'loading' ? 'loading'
            : statsFailed.value || source.status.value === 'error' ? 'error' : stats.value ? 'success' : 'idle');

    /** 仅捕获已通过本轮详情授权的归属，不保存凭据。@returns 尝试归属或未授权。 */
    function captureOwner(): KnowledgeDocumentOwner | undefined {
        return !disposed && visible.value && identity.value ? { ...identity.value, contextGeneration: generation } : undefined;
    }

    /** 核对角色、资源代际与当前尝试，防止 ABA、无视取消和旧 finally。@param owner 发起归属。@param attempt 当前对照尝试。@returns 是否仍应更新本页。 */
    function owns(owner: KnowledgeDocumentOwner, attempt?: KnowledgeAttempt): boolean {
        const current = captureOwner();
        return !!current && current.key === owner.key && current.role === owner.role
            && current.contextGeneration === owner.contextGeneration && (!attempt || !attempt.controller.signal.aborted);
    }

    /** 构造现有详情查询的精确键。@param owner 经过验证的身份和库。@returns 详情查询键。 */
    function detailKey(owner: Pick<KnowledgeDocumentOwner, 'epoch' | 'userID' | 'tenantID' | 'resourceID'>): KnowledgeBaseDetailQueryKey {
        return ['knowledge-bases', 'detail', owner.epoch, owner.userID, owner.tenantID, owner.resourceID];
    }

    /** 清理仅属于本页的对象 URL；定时器及切代可重复调用。@param url 期望回收的 URL。 */
    function releaseURL(url = objectURL?.url): void {
        if (!url || objectURL?.url !== url) return;
        clearTimeout(objectURL.timer);
        objectURL = undefined;
        URL.revokeObjectURL(url);
    }

    /** 先失效代际、隐藏界面和收回 URL，再中止已脱离的网络任务。 */
    function invalidateContext(): void {
        const writing = uploadAttempt;
        const attempts = [listAttempt, statsAttempt, writing, downloadAttempt];
        generation++;
        visible.value = false;
        listAttempt = statsAttempt = uploadAttempt = downloadAttempt = undefined;
        documents.value = undefined;
        listState.value = 'idle';
        listMessage.value = '';
        statsReading.value = statsFailed.value = uploading.value = false;
        feedback.value = '';
        message.value = '';
        downloadID.value = downloadMessage.value = '';
        targetPage = 1;
        releaseURL();
        if (writing && session.epoch === writing.owner.epoch) {
            if (writing.dispatched) markKnowledgeBaseWrite(writing.owner.key, writing.token, 'uncertain');
            else clearKnowledgeBaseWrite(writing.owner.key, writing.token, 'upload');
        }
        for (const attempt of attempts) attempt?.controller.abort();
    }

    /** 丢弃本地核对意图，不修改任何共享写记录。 */
    function resetRecovery(): void {
        recoveryToken = undefined;
        recoveryList = undefined;
        recovering.value = false;
        recovered.value = undefined;
        denied.value = undefined;
    }

    /** 固定授权拒绝立即隐藏旧详情及文档，保留可见的只读核对入口。@param owner 本次授权归属。 */
    function revoke(owner: KnowledgeDocumentOwner): void {
        resetRecovery();
        denied.value = owner;
        invalidateContext();
    }

    /** 只读取新的 me 和知识库详情；后续列表仍由当前归属启动，失败继续隐藏旧数据。@returns 本次只读核对结束，不重发上传或更改未知写锁。 */
    async function recover(): Promise<void> {
        const original = denied.value;
        if (!original || !needsRecovery.value || recovering.value) return;
        recovered.value = undefined;
        invalidateContext();
        const token = Symbol('recover-documents');
        recoveryToken = token;
        recovering.value = true;
        /** 校验拒绝仍属于同一会话和同一资源，防止重入后旧核对恢复界面。@returns 是否拥有本次核对。 */
        const current = (): boolean => recoveryToken === token && needsRecovery.value && !disposed;
        try {
            const me = await source.accountQuery.refetch({ cancelRefetch: true });
            if (!current() || !me.isSuccess) return;
            await nextTick();
            if (!current() || identity.value?.key !== original.key) return;
            const key = detailKey(original);
            const previous = toRaw(query.getQueryData<KnowledgeBaseDetailResult>(key));
            await source.retry();
            if (!current()) return;
            await nextTick();
            if (!current() || source.status.value !== 'success') return;
            const state = query.getQueryState<KnowledgeBaseDetailResult>(key);
            const result = toRaw(state?.data);
            const active = identity.value;
            if (!result || result === previous || state?.fetchStatus !== 'idle' || state.status !== 'success'
                || toRaw(source.detail.value) !== toRaw(result.data) || active?.key !== original.key) return;
            recovered.value = { ...active, contextGeneration: generation };
            await nextTick();
            const listing = recoveryList;
            if (current() && listing) await listing;
        } catch {
            // 不展示服务端异常或上一次的页面内容，只保留安全重试入口。
        } finally {
            if (recoveryToken === token) { recoveryToken = undefined; recovering.value = false; }
        }
    }

    /** 获取原已提交上传，仅认本方法及当前重新授权角色。@param owner 当前归属。@returns 原提交标记。 */
    function committed(owner: KnowledgeDocumentOwner) {
        const record = getKnowledgeBaseWrite(owner.key);
        return record?.operation === 'upload' && record.state === 'committed-unread'
            && record.readback?.confirmedRole === owner.role ? record : undefined;
    }

    /** 推进缺位，只有当前角色下两位都成功才能释放。@param owner 读取者。@param token 原上传。@param slot 真实回执位。 */
    function acceptReadback(owner: KnowledgeDocumentOwner, token: symbol, slot: KnowledgeReadbackSlot): void {
        if (!owns(owner) || committed(owner)?.token !== token) return;
        if (markKnowledgeUploadReadback(owner.key, token, owner.role, slot)) completeKnowledgeUploadReadback(owner.key, token);
    }

    /** 读取一页真实响应；页次覆盖旧页，仅第一页为原提交回执。@param page 指定页，缺省重试缺位或当前页。@returns 当前页更新或受控失败；仅原读次清理。 */
    async function reload(page?: number): Promise<void> {
        const owner = captureOwner();
        if (!owner) return;
        const original = committed(owner);
        const desired = page ?? (original && !original.readback?.listRead ? 1 : targetPage);
        const attempt = { owner, token: Symbol('document-list'), controller: new AbortController() };
        const previous = listAttempt;
        listAttempt = attempt;
        targetPage = desired;
        documents.value = undefined;
        listState.value = 'loading';
        listMessage.value = '';
        const priorDownload = downloadAttempt;
        downloadAttempt = undefined;
        downloadID.value = downloadMessage.value = '';
        releaseURL();
        priorDownload?.controller.abort();
        previous?.controller.abort();
        try {
            const result = await listKnowledgeDocuments(owner.resourceID, desired, PAGE_SIZE, owner.tenantID, attempt.controller.signal);
            if (listAttempt?.token !== attempt.token || !owns(owner, attempt)) return;
            documents.value = result;
            listState.value = 'success';
            if (desired === 1 && original) acceptReadback(owner, original.token, 'list');
            if (recovered.value?.key === owner.key && recovered.value.contextGeneration === owner.contextGeneration) resetRecovery();
        } catch (error) {
            if (listAttempt?.token !== attempt.token || !owns(owner, attempt)) return;
            if (error instanceof ApiError && error.kind === 'http' && AUTH_LOST.includes(error.status)) { revoke(owner); return; }
            listState.value = 'error';
            listMessage.value = '文档列表读取失败，不代表知识库为空。';
        } finally {
            if (listAttempt?.token === attempt.token && owns(owner, attempt)) listAttempt = undefined;
        }
    }

    /** 复用唯一详情读回，校验缓存新引用、观察器与原写标记。@param owner 发起者。@param uploadToken 本次原上传，普通读可省略。@returns 当前统计更新或独立失败，不撤销成功提示。 */
    async function readStats(owner: KnowledgeDocumentOwner, uploadToken?: symbol): Promise<void> {
        if (!owns(owner) || statsAttempt || source.isRetrying.value) return;
        const key = detailKey(owner);
        const previous = toRaw(query.getQueryData<KnowledgeBaseDetailResult>(key));
        const attempt = { owner, token: Symbol('document-statistics'), controller: new AbortController() };
        statsAttempt = attempt;
        statsReading.value = true;
        statsFailed.value = false;
        /** 核对原读次、归属及原提交令牌。@returns 仍有读回权限。 */
        const current = (): boolean => statsAttempt?.token === attempt.token && owns(owner, attempt)
            && (!uploadToken || committed(owner)?.token === uploadToken);
        try {
            await source.retry();
            if (!current()) return;
            await nextTick();
            if (!current()) return;
            const state = query.getQueryState<KnowledgeBaseDetailResult>(key);
            const fresh = toRaw(state?.data);
            if (!fresh || fresh === previous || state?.status !== 'success' || state.fetchStatus !== 'idle'
                || toRaw(source.detail.value) !== toRaw(fresh.data) || fresh.owner.epoch !== owner.epoch
                || fresh.owner.userID !== owner.userID || fresh.owner.tenantID !== owner.tenantID
                || fresh.owner.resourceID !== owner.resourceID || source.status.value !== 'success') {
                statsFailed.value = true;
                return;
            }
            if (uploadToken) acceptReadback(owner, uploadToken, 'stats');
        } catch {
            if (current()) statsFailed.value = true;
        } finally {
            if (statsAttempt?.token === attempt.token && owns(owner, attempt)) {
                statsAttempt = undefined;
                statsReading.value = false;
            }
        }
    }

    /** 重试统计缺位或普通失败，不读取另一支。@returns 本次只读结束或被归属失效取消。 */
    async function retryStats(): Promise<void> {
        const owner = captureOwner();
        if (!owner) return;
        const record = committed(owner);
        await readStats(owner, record && !record.readback?.statsRead ? record.token : undefined);
    }

    /** 并行核对两个独立缺位，不将另一支失败变成写失败。@param owner 原归属。@param uploadToken 原已提交写。@returns 两路各自结束；不重发文件。 */
    async function refreshAfterUpload(owner: KnowledgeDocumentOwner, uploadToken: symbol): Promise<void> {
        const record = committed(owner);
        if (!owns(owner) || record?.token !== uploadToken) return;
        const listRead = record.readback?.listRead ? undefined : reload(1);
        const statsRead = record.readback?.statsRead ? undefined : readStats(owner, uploadToken);
        await Promise.allSettled([listRead, statsRead]);
    }

    /** 同步锁定后仅派发一次上传，当次明确拒绝才释放，确认后只做双读。@param file 当前选中的非空文本文件。@returns 当前写反馈；过期请求不得回填或释放新锁。 */
    async function submit(file: File): Promise<void> {
        const owner = captureOwner();
        if (!owner || !canUpload.value || uploadAttempt) return;
        const attempt = { owner, token: Symbol('document-upload'), controller: new AbortController(), dispatched: false };
        if (!beginKnowledgeBaseWrite(owner.key, attempt.token, 'upload')) return;
        uploadAttempt = attempt;
        uploading.value = true;
        feedback.value = '';
        message.value = '';
        const path = `/api/v1/knowledge-bases/${owner.resourceID}/knowledge/file`;
        /** 同时检查本地归属及本次写锁。@returns 当前尝试是否可推进。 */
        const current = (): boolean => uploadAttempt?.token === attempt.token && owns(owner, attempt);
        try {
            const result = await uploadKnowledgeDocument(owner.resourceID, file, owner.tenantID, attempt.controller.signal, {
                requestToken: attempt.token,
                /** 仅真实 fetch 紧前同步登记派发。@returns 是否仍为原 pending 写。 */
                onDispatch: () => {
                    const record = getKnowledgeBaseWrite(owner.key);
                    if (!current() || record?.token !== attempt.token || record.operation !== 'upload' || record.state !== 'pending') return false;
                    attempt.dispatched = true;
                    return true;
                },
            });
            if (!current()) return;
            if (result.kind === 'duplicate') {
                clearKnowledgeBaseWrite(owner.key, attempt.token, 'upload');
                feedback.value = 'duplicate';
                message.value = '此知识库已有相同内容和文件类型的文档，未再次保存。';
                return;
            }
            if (!confirmKnowledgeUpload(owner.key, attempt.token, owner.role)) return;
            feedback.value = 'success';
            message.value = SAVED;
            await refreshAfterUpload(owner, attempt.token);
        } catch (error) {
            if (!current() || committed(owner)?.token === attempt.token) return;
            const proven = isProvenUploadRejection(error, attempt.token, path);
            if (!attempt.dispatched || proven) {
                clearKnowledgeBaseWrite(owner.key, attempt.token, 'upload');
                if (proven && error instanceof ApiError && AUTH_LOST.includes(error.status)) { revoke(owner); return; }
                feedback.value = 'error';
                message.value = !attempt.dispatched ? '上传未发送：请选择符合要求的文本文件并确认会话。'
                    : error instanceof ApiError && error.status === 409
                        ? '未上传：当前存储配额不足或存储配置不支持。' : '未上传：请检查 UTF-8 文件内容、名称和大小。';
            } else {
                markKnowledgeBaseWrite(owner.key, attempt.token, 'uncertain');
            }
        } finally {
            if (current()) { uploadAttempt = undefined; uploading.value = false; }
        }
    }

    /** 只以本次已校验 Blob 创建临时附件并安排回收。@param blob 完整字节。@param name 当前行安全名称。@param allowed 保存前实时归属检查。 */
    function saveAttachment(blob: Blob, name: string, allowed: () => boolean): void {
        if (!allowed()) return;
        releaseURL();
        const url = URL.createObjectURL(blob);
        objectURL = { url, timer: setTimeout(() => releaseURL(url), 1000) };
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = name;
        try { if (allowed()) { document.body.append(anchor); anchor.click(); } }
        catch (error) { releaseURL(url); throw error; }
        finally { anchor.remove(); }
    }

    /** 只允许当前可下载行；页更换或角色变化后不触发旧保存。@param row 当前列表行。@returns 完成当前附件或安全提示；旧收尾不操作新尝试。 */
    async function download(row: DocumentView): Promise<void> {
        const owner = captureOwner();
        if (!owner || owner.role === 'viewer' || downloadAttempt || !row.can_download || !row.file_name
            || !documents.value?.items.includes(row)) return;
        const attempt = { owner, token: Symbol('document-download'), controller: new AbortController() };
        downloadAttempt = attempt;
        downloadID.value = row.id;
        downloadMessage.value = '';
        /** 持续核对选中行引用与本次下载。@returns 是否仍可保存或清理。 */
        const current = (): boolean => downloadAttempt?.token === attempt.token && owns(owner, attempt)
            && documents.value?.items.includes(row) === true;
        try {
            const blob = await downloadKnowledgeDocument(row, owner.tenantID, attempt.controller.signal);
            if (current()) saveAttachment(blob, row.file_name, current);
        } catch (error) {
            if (!current()) return;
            if (error instanceof ApiError && error.kind === 'http') {
                if (error.status === 404) {
                    const reading = reload(targetPage);
                    downloadMessage.value = '该原件已不可用，正在核对文档列表。';
                    await reading;
                    return;
                }
                if (AUTH_LOST.includes(error.status)) { revoke(owner); return; }
            }
            downloadMessage.value = '原件下载失败，没有保存附件。';
        } finally {
            if (current()) { downloadAttempt = undefined; downloadID.value = ''; }
        }
    }

    /** 更换会话或资源时同步丢弃旧拒绝与核对尝试。 */
    watch(recoveryScope, resetRecovery, { flush: 'sync' });
    /** 新身份、角色、资源先同步失效；旧成功不会启动新请求。 */
    watch(ownerScope, (_current, previous) => {
        const next = identity.value;
        if (next && previous && previous.startsWith(`${next.key}:`)) {
            deniedDetail = toRaw(query.getQueryData<KnowledgeBaseDetailResult>(detailKey(next)));
            requireNewDetail = true;
        } else {
            requireNewDetail = false;
            deniedDetail = undefined;
        }
        invalidateContext();
    }, { flush: 'sync' });
    /** 真实失权同步关闭面板；临时读取故障不当成撤权。 */
    watch([source.status, source.error], ([status, error]) => {
        const owner = captureOwner();
        if (owner && (status === 'not-found' || error?.kind === 'http' && AUTH_LOST.includes(error.status))) revoke(owner);
    }, { flush: 'sync' });
    /** 每个归属只在成功网读后启用；重入以新的真实详情完成缺失统计位。 */
    watch([ownerScope, source.detail, source.status, recovered], () => {
        const current = identity.value;
        const detail = source.detail.value;
        if (!current || visible.value || source.status.value !== 'success' || !detail
            || detail.id !== current.resourceID || detail.tenant_id !== current.tenantID
            || denied.value && (recovered.value?.key !== current.key || recovered.value.role !== current.role
                || recovered.value.contextGeneration !== generation)) return;
        const state = query.getQueryState<KnowledgeBaseDetailResult>(detailKey(current));
        if (!state?.data || state.status !== 'success' || state.fetchStatus !== 'idle'
            || toRaw(state.data.data) !== toRaw(detail)) return;
        if (requireNewDetail && toRaw(state.data) === deniedDetail) { void source.retry(); return; }
        deniedDetail = undefined;
        requireNewDetail = false;
        visible.value = true;
        const owner = captureOwner();
        if (!owner) return;
        const record = getKnowledgeBaseWrite(owner.key);
        if (record?.operation === 'upload' && record.state === 'committed-unread') {
            if (record.readback?.confirmedRole === owner.role) { feedback.value = 'success'; message.value = SAVED; }
            else resetKnowledgeUploadReadbackForRole(owner.key, record.token, owner.role);
            acceptReadback(owner, record.token, 'stats');
        }
        const listing = reload(1);
        if (denied.value) recoveryList = listing;
    }, { immediate: true, flush: 'post' });
    onScopeDispose(() => { disposed = true; resetRecovery(); invalidateContext(); });
    return { visible: readonly(visible), needsRecovery, recovering: readonly(recovering), recover,
        ownerScope, documents: shallowReadonly(documents), listState: readonly(listState),
        listMessage: readonly(listMessage), stats, statsState, canUpload, writeBlocked, uploading: readonly(uploading),
        uploadFeedback, uploadMessage, downloadID: readonly(downloadID), downloadMessage: readonly(downloadMessage),
        reload, retryStats, submit, download };
}
