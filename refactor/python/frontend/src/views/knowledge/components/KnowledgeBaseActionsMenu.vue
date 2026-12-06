<template>
    <div ref="menuHost" class="knowledge-base-actions-menu" :data-resource-id="resourceID" @click.stop @keydown.stop>
        <el-dropdown ref="dropdown" trigger="click" placement="bottom-end" :teleported="true" :show-timeout="0" :hide-timeout="0" :disabled="!canEdit && !canDelete" @command="handleEdit" @visible-change="handleVisibility">
            <button ref="triggerButton" class="knowledge-base-actions-menu__trigger" type="button" :disabled="!canEdit && !canDelete" :aria-label="`知识库操作：${name}`" aria-haspopup="menu" :aria-expanded="isExpanded" :aria-controls="menuID" @keydown.esc.stop="closeMenu">
                <svg class="knowledge-base-actions-menu__icon" width="20" height="20" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" focusable="false">
                    <circle cx="4" cy="10" r="1.5" />
                    <circle cx="10" cy="10" r="1.5" />
                    <circle cx="16" cy="10" r="1.5" />
                </svg>
            </button>
            <template #dropdown>
                <el-dropdown-menu :id="menuID" class="knowledge-base-actions-menu__panel" :data-resource-id="resourceID" @click.stop @keydown.stop="handleMenuKey">
                    <!-- Element 集合只在挂载时记录 focusable，可用性变化须重新注册菜单项。 -->
                    <el-dropdown-item :key="`edit-${canEdit}`" command="edit" :disabled="!canEdit">编辑名称与描述</el-dropdown-item>
                    <el-dropdown-item v-if="canDelete" :key="`delete-${canDelete}`" command="delete" :disabled="!canDelete">删除知识库</el-dropdown-item>
                </el-dropdown-menu>
            </template>
        </el-dropdown>
    </div>
</template>

<script setup lang="ts">
import type { DropdownInstance } from 'element-plus';
import type { KnowledgeBaseActionsMenuEmits, KnowledgeBaseActionsMenuProps } from '../../../types/knowledge-bases';
import { nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, useId, watch } from 'vue';

const props = defineProps<KnowledgeBaseActionsMenuProps>();
const emit = defineEmits<KnowledgeBaseActionsMenuEmits>();
const dropdown = ref<DropdownInstance>();
const triggerButton = ref<HTMLButtonElement>();
const menuHost = ref<HTMLDivElement>();
const menuID = `knowledge-base-actions-${useId()}`;
const isExpanded = ref(false);
let disposed = false;
let handingOff = false;
let focusGeneration = 0;
let capturedHost: HTMLDivElement | undefined;

/** 报告精确资源按钮，父级不依赖卡片顺序；卸载传空引用。@param trigger 当前原生按钮。 */
function registerTrigger(trigger: HTMLButtonElement | undefined): void {
    emit('triggerChange', props.resourceID, trigger);
}
/** 编辑命令只发本资源及原生入口，不导航、不建立网络或草稿。@param command 菜单命令。 */
function handleEdit(command: string): void {
    const trigger = triggerButton.value;
    if (!['edit', 'delete'].includes(command) || disposed
        || (command === 'edit' ? !props.canEdit : !props.canDelete) || !trigger?.isConnected || trigger.disabled) return;
    handingOff = true;
    focusGeneration += 1;
    if (command === 'delete') emit('delete', props.resourceID, trigger);
    else emit('edit', props.resourceID, trigger);
}
/** 记录真实菜单显隐；新开菜单才重新允许本菜单生命周期返焦。@param visible 当前显隐。 */
function handleVisibility(visible: boolean): void {
    isExpanded.value = visible;
    if (visible) { handingOff = false; focusGeneration += 1; }
}
/** Escape 只关闭菜单，焦点恢复统一由受保护的焦点释放处理。 */
function closeMenu(): void { dropdown.value?.handleClose(); }
/** 保留 Element 方向键和 Tab 原生行为，仅 Escape 请求关闭。@param event 菜单键盘事件。 */
function handleMenuKey(event: KeyboardEvent): void { if (event.key === 'Escape') closeMenu(); }
/** 判断传送菜单或入口是否属于本实例，不按第一颗按钮或卡片位置匹配。@param element 待核对焦点。@returns 是否为本菜单焦点。 */
function ownsMenuFocus(element: Element | null): boolean {
    if (!element) return false;
    return !!capturedHost?.contains(element) || document.getElementById(menuID)?.contains(element) === true;
}
/** 拦截默认延迟返焦；命令交接、新选择或用户移焦后不抢焦。@param event 菜单焦点陷阱释放事件。@returns 仅当前菜单安全返焦，过期静默丢弃。 */
async function handleFocusRelease(event: Event): Promise<void> {
    const target = event.target;
    const panel = document.getElementById(menuID);
    if (!(target instanceof HTMLElement) || !panel || !target.contains(panel)) return;
    event.preventDefault();
    const generation = focusGeneration;
    const active = document.activeElement;
    const allowed = !active || active === document.body || ownsMenuFocus(active);
    await nextTick();
    const trigger = triggerButton.value;
    const current = document.activeElement;
    if (disposed || generation !== focusGeneration || handingOff || props.active || (!props.canEdit && !props.canDelete)
        || !allowed || !trigger?.isConnected || trigger.disabled) return;
    if (current && current !== document.body && !ownsMenuFocus(current)) return;
    trigger.focus({ preventScroll: true });
}
/** 按钮更新与卸载注册同步归属；权限变化同时使旧菜单焦点任务失效。 */
watch(triggerButton, registerTrigger, { flush: 'post' });
watch(() => [props.canEdit, props.canDelete, props.active], () => { focusGeneration += 1; closeMenu(); }, { flush: 'sync' });
/** 文档捕获本传送菜单的非冒泡释放，以独占菜单 ID 排除其他弹窗。 */
onMounted(() => {
    capturedHost = menuHost.value;
    document.addEventListener('focus-trap.focus-after-released', handleFocusRelease, true);
    registerTrigger(triggerButton.value);
});
/** 子菜单卸载前废弃返焦并注销入口，监听保留到子陷阱已释放。 */
onBeforeUnmount(() => { disposed = true; focusGeneration += 1; registerTrigger(undefined); });
/** 子菜单已卸载后移除捕获监听。 */
onUnmounted(() => document.removeEventListener('focus-trap.focus-after-released', handleFocusRelease, true));
</script>

<style scoped lang="less">
.knowledge-base-actions-menu {
    flex: none;
    margin-left: auto;

    &__icon { display: block; flex: none; width: 20px; height: 20px; }
    &__trigger {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 44px;
        min-height: 44px;
        padding: 0;
        border: 0;
        border-radius: var(--el-border-radius-base);
        background: transparent;
        box-shadow: none;
        color: var(--el-text-color-primary);
        font: inherit;
        cursor: pointer;

        &:hover:not(:disabled),
        &:focus-visible:not(:disabled) { background: var(--el-fill-color-light); }
        &:focus-visible:not(:disabled) { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
        &:disabled { cursor: not-allowed; opacity: 0.6; }
    }
}
</style>
