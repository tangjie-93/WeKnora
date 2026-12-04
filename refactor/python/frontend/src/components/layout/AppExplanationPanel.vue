<template>
    <el-collapse class="app-explanation-panel">
        <el-collapse-item :title="title" :name="name">
            <div class="app-explanation-panel__body"><slot /></div>
        </el-collapse-item>
    </el-collapse>
</template>

<script setup lang="ts">
import type { ExplanationPanelProps } from '../../types/explanation';

withDefaults(defineProps<ExplanationPanelProps>(), {
    title: '本次操作如何工作？',
    name: 'call-chain',
});
</script>

<style scoped lang="less">
.app-explanation-panel {
    min-width: 0;

    & :deep(.el-collapse-item__header),
    & :deep(.el-collapse-item__content) {
        box-sizing: border-box;
        padding-left: 16px;
        padding-right: 16px;
    }
    & :deep(.el-collapse-item__header) {
        height: auto;
        min-height: var(--el-collapse-header-height);
        overflow-wrap: anywhere;

        &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
    }
    & :deep(.el-collapse-item__content) { padding-bottom: 16px; }
    &__body {
        min-width: 0;
        color: var(--el-text-color-secondary);
        line-height: 1.7;
        overflow-wrap: anywhere;

        & > :slotted(p) { margin: 0; }
        & > :slotted(p + p) { margin-top: 8px; }
        & > :slotted(p + :not(p)) { margin-top: 12px; }
    }
}
</style>
