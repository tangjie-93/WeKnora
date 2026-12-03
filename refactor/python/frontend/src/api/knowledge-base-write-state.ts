import { shallowRef } from 'vue';
import type { KnowledgeBaseWriteRecord, KnowledgeBaseWriteStatus } from '../types/knowledge-bases';

const writes = shallowRef<ReadonlyMap<string, KnowledgeBaseWriteRecord>>(new Map());

/** 响应式读取精确资源写标记，不保存凭据或业务内容。@param ownerKey 序列化完整资源归属。@returns 当前只读记录。 */
export function getKnowledgeBaseWrite(ownerKey: string): Readonly<KnowledgeBaseWriteRecord> | undefined {
    return writes.value.get(ownerKey);
}
/** 在任何异步操作前原子注册写尝试，跨组件互斥。@param ownerKey 精确资源归属。@param token 唯一尝试。@returns 已存在记录时为 false。 */
export function beginKnowledgeBaseWrite(ownerKey: string, token: symbol): boolean {
    if (writes.value.has(ownerKey)) return false;
    writes.value = new Map(writes.value).set(ownerKey, { token, state: 'pending' });
    return true;
}
/** 仅原令牌可以推进未知或已提交状态，旧回调不能重建已清记录。@param ownerKey 精确归属。@param token 原尝试令牌。@param state 新状态。@returns 是否成功推进。 */
export function markKnowledgeBaseWrite(ownerKey: string, token: symbol, state: KnowledgeBaseWriteStatus): boolean {
    if (writes.value.get(ownerKey)?.token !== token) return false;
    writes.value = new Map(writes.value).set(ownerKey, { token, state });
    return true;
}
/** 仅清除同资源同令牌的记录，不影响其他资源或新写。@param ownerKey 精确归属。@param token 已核对尝试令牌。@returns 是否实际清除。 */
export function clearKnowledgeBaseWrite(ownerKey: string, token: symbol): boolean {
    if (writes.value.get(ownerKey)?.token !== token) return false;
    const next = new Map(writes.value);
    next.delete(ownerKey);
    writes.value = next;
    return true;
}
/** 仅由会话退出或失效同步清理全部内存资源标记，不触碰公共查询。 */
export function clearKnowledgeBaseWriteState(): void { writes.value = new Map(); }
