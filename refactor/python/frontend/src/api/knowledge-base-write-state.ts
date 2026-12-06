import { shallowRef } from 'vue';
import type { KnowledgeBaseWriteOperation, KnowledgeBaseWriteRecord, KnowledgeBaseWriteStatus } from '../types/knowledge-bases';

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
        || record.operation === 'delete' && record.state === 'committed-unread' && state !== 'deleted') return false;
    writes.value = new Map(writes.value).set(ownerKey, { ...record, state });
    return true;
}
/** 仅清原操作原令牌，删除未知和终态不可清除。@param ownerKey 精确归属。@param token 原令牌。@param operation 默认编辑。@returns 是否清除。 */
export function clearKnowledgeBaseWrite(ownerKey: string, token: symbol, operation: KnowledgeBaseWriteOperation = 'patch'): boolean {
    const record = writes.value.get(ownerKey);
    if (record?.token !== token || record.operation !== operation
        || operation === 'delete' && record.state !== 'pending') return false;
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
