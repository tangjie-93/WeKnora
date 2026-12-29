import { shallowRef } from 'vue';
import type { KnowledgeBaseWriteOperation, KnowledgeBaseWriteRecord, KnowledgeBaseWriteStatus } from '../types/knowledge-bases';
import type { KnowledgeReadbackSlot, KnowledgeRole } from '../types/knowledge';

const writes = shallowRef<ReadonlyMap<string, KnowledgeBaseWriteRecord>>(new Map());

/** 响应式读取精确资源写标记，不保存凭据或业务内容。@param ownerKey 序列化完整资源归属。@returns 当前只读记录。 */
export function getKnowledgeBaseWrite(ownerKey: string): Readonly<KnowledgeBaseWriteRecord> | undefined {
    return writes.value.get(ownerKey);
}
/** 在异步前跨组件互斥。@param ownerKey 精确归属。@param token 尝试。@param operation 写操作，默认编辑。@returns 是否注册。 */
export function beginKnowledgeBaseWrite(ownerKey: string, token: symbol, operation: KnowledgeBaseWriteOperation = 'patch'): boolean {
    if (writes.value.has(ownerKey)) return false;
    writes.value = new Map(writes.value).set(ownerKey, { token, state: 'pending', operation });
    return true;
}
/** 仅原令牌可以推进状态，删除终态不能降级。@param ownerKey 精确归属。@param token 原尝试。@param state 新状态。@returns 是否推进。 */
export function markKnowledgeBaseWrite(ownerKey: string, token: symbol, state: KnowledgeBaseWriteStatus): boolean {
    const record = writes.value.get(ownerKey);
    if (record?.token !== token || record.state === 'deleted'
        || record.operation === 'delete' && record.state === 'committed-unread' && state !== 'deleted'
        || record.operation === 'upload' && (record.state !== 'pending' || state !== 'uncertain')) return false;
    writes.value = new Map(writes.value).set(ownerKey, { ...record, state });
    return true;
}
/** 仅清原操作原令牌，删除未知和终态不可清除。@param ownerKey 精确归属。@param token 原令牌。@param operation 默认编辑。@returns 是否清除。 */
export function clearKnowledgeBaseWrite(ownerKey: string, token: symbol, operation: KnowledgeBaseWriteOperation = 'patch'): boolean {
    const record = writes.value.get(ownerKey);
    if (record?.token !== token || record.operation !== operation
        || (operation === 'delete' || operation === 'upload') && record.state !== 'pending') return false;
    const next = new Map(writes.value);
    next.delete(ownerKey);
    writes.value = next;
    return true;
}
/** 在同一条原写记录确认成功并初始化两路回执。@param ownerKey 精确归属。@param token 原上传。@param role 响应所属角色。@returns 是否确认原上传。 */
export function confirmKnowledgeUpload(ownerKey: string, token: symbol, role: KnowledgeRole): boolean {
    const record = getKnowledgeBaseWrite(ownerKey);
    if (record?.token !== token || record.operation !== 'upload' || record.state !== 'pending') return false;
    writes.value = new Map(writes.value).set(ownerKey, { ...record, state: 'committed-unread',
        readback: Object.freeze({ listRead: false, statsRead: false, confirmedRole: role }) });
    return true;
}

/** 仅在真实重授权后切换原提交的回执角色。@param ownerKey 精确归属。@param token 原上传。@param role 新角色。@returns 是否重置为两个缺位。 */
export function resetKnowledgeUploadReadbackForRole(ownerKey: string, token: symbol, role: KnowledgeRole): boolean {
    const record = getKnowledgeBaseWrite(ownerKey);
    if (record?.token !== token || record.operation !== 'upload' || record.state !== 'committed-unread'
        || !record.readback || record.readback.confirmedRole === role) return false;
    writes.value = new Map(writes.value).set(ownerKey, { ...record,
        readback: Object.freeze({ listRead: false, statsRead: false, confirmedRole: role }) });
    return true;
}

/** 仅推进原提交当前角色的一个缺位。@param ownerKey 精确归属。@param token 原上传。@param role 已验证角色。@param slot 本次确认读取。@returns 是否记录原令牌回执。 */
export function markKnowledgeUploadReadback(ownerKey: string, token: symbol, role: KnowledgeRole,
    slot: KnowledgeReadbackSlot): boolean {
    const record = getKnowledgeBaseWrite(ownerKey);
    if (record?.token !== token || record.operation !== 'upload' || record.state !== 'committed-unread'
        || record.readback?.confirmedRole !== role) return false;
    const field = slot === 'list' ? 'listRead' : 'statsRead';
    if (record.readback[field]) return false;
    writes.value = new Map(writes.value).set(ownerKey, { ...record,
        readback: Object.freeze({ ...record.readback, [field]: true }) });
    return true;
}

/** 只以双读回释放原上传的写保护。@param ownerKey 精确归属。@param token 原上传。@returns 是否解除互斥。 */
export function completeKnowledgeUploadReadback(ownerKey: string, token: symbol): boolean {
    const record = getKnowledgeBaseWrite(ownerKey);
    if (record?.token !== token || record.operation !== 'upload' || record.state !== 'committed-unread'
        || !record.readback?.listRead || !record.readback.statsRead) return false;
    const next = new Map(writes.value);
    next.delete(ownerKey);
    writes.value = next;
    return true;
}

/** 仅由会话退出或失效同步清理全部内存资源标记，不触碰公共查询。 */
export function clearKnowledgeBaseWriteState(): void { writes.value = new Map(); }

/** 已确认删除阻挡同身份旧缓存回放，未知不隐藏。@param ownerKey 完整资源归属。@returns 是否确认删除。 */
export function isKnowledgeBaseDeleted(ownerKey: string): boolean {
    const record = getKnowledgeBaseWrite(ownerKey);
    return record?.operation === 'delete' && ['committed-unread', 'deleted'].includes(record.state);
}
