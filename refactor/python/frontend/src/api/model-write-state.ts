import { shallowRef } from 'vue';

const uncertainOwners = shallowRef<ReadonlySet<string>>(new Set());

/** 标记归属的未知写入；只存身份键，不保存令牌或表单，跨组件卸载仍要求核对。@param ownerKey 会话及空间归属键。 */
export function markModelWriteUncertain(ownerKey: string): void {
    uncertainOwners.value = new Set([...uncertainOwners.value, ownerKey]);
}
/** 响应式读取当前归属是否待核对。@param ownerKey 身份归属键。@returns 是否存在未确认写入。 */
export function hasModelWriteUncertainty(ownerKey: string): boolean {
    return uncertainOwners.value.has(ownerKey);
}
/** 仅当前完整列表成功核对或明确拒绝后清除对应归属。@param ownerKey 已核对的归属键。 */
export function clearModelWriteUncertain(ownerKey: string): void {
    const next = new Set(uncertainOwners.value);
    next.delete(ownerKey);
    uncertainOwners.value = next;
}
/** 会话失效或退出时同步释放所有内存未知写标记；不会清公共查询。 */
export function clearModelWriteState(): void { uncertainOwners.value = new Set(); }
