<template>
    <div class="model-list" aria-label="当前空间模型配置列表">
        <el-card v-for="item in items" :key="item.id" class="model-list__item" shadow="never">
            <div class="model-list__heading">
                <h2>{{ item.display_name || item.name }}</h2>
                <el-tag type="warning" effect="plain">未检测</el-tag>
            </div>
            <p class="model-list__description">{{ item.description || '未填写描述' }}</p>
            <div class="model-list__tags">
                <el-tag type="info" effect="plain">{{ formatType(item.type) }}</el-tag>
                <el-tag type="info" effect="plain">{{ item.source }} / {{ item.parameters.provider }}</el-tag>
            </div>
            <dl class="model-list__metadata">
                <div><dt>调用模型标识</dt><dd><code>{{ item.name }}</code></dd></div>
                <div><dt>服务地址</dt><dd>{{ item.parameters.base_url || '仅管理员可见' }}</dd></div>
                <div><dt>模型 ID</dt><dd><code>{{ item.id }}</code></dd></div>
                <div><dt>创建时间</dt><dd><time :datetime="item.created_at">{{ formatDate(item.created_at) }}</time></dd></div>
                <div><dt>更新时间</dt><dd><time :datetime="item.updated_at">{{ formatDate(item.updated_at) }}</time></dd></div>
            </dl>
            <p class="model-list__notice">API Key：{{ item.credentials.api_key.configured ? '已配置' : '未配置' }}；保存状态不代表连接成功。</p>
            <el-button v-if="canManage && manage" :id="`model-credentials-trigger-${item.id}`" class="model-list__manage" @click="manage(item)">配置密钥 / 检测</el-button>
        </el-card>
    </div>
</template>

<script setup lang="ts">
import type { ModelListProps, ModelType } from '../../../types/models';

withDefaults(defineProps<ModelListProps>(), { canManage: false });

/** 将冻结用途转为中文说明，不推断实际模型能力。@param value 用户声明的用途。@returns 展示标签。 */
function formatType(value: ModelType): string {
    return value === 'KnowledgeQA' ? '知识问答（KnowledgeQA）' : value === 'Embedding' ? '文本嵌入（Embedding）' : '重排序（Rerank）';
}

/** 展示真实服务端时间，零时间不冒充当前时间。@param value 服务端 RFC3339 时间。@returns 本地可读时间或原值。 */
function formatDate(value: string): string {
    if (value === '0001-01-01T00:00:00Z') return '未提供（原始零时间）';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', {
        dateStyle: 'medium', timeStyle: 'short',
    }).format(date);
}
</script>

<style scoped lang="less">
.model-list {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    container-type: inline-size;
    overflow-wrap: anywhere;

    &__item { min-width: 0; }
    &__heading { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px; }
    &__heading h2 { min-width: 0; margin: 0; font-size: 16px; }
    &__description { white-space: pre-wrap; color: var(--el-text-color-regular); font-size: 13px; line-height: 1.7; }
    &__tags { display: flex; flex-wrap: wrap; gap: 8px; }
    &__metadata { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; font-size: 12px; }
    &__metadata > div { min-width: 0; }
    &__metadata dt { margin-bottom: 4px; color: var(--el-text-color-secondary); }
    &__metadata dd { margin: 0; }
    &__metadata code { white-space: normal; }
    &__manage { margin-top: 12px; }
    &__notice { margin-bottom: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.7; }
    & :deep(.el-card__body) { padding: 16px; }

    @container (max-width: 480px) {
        &__metadata { grid-template-columns: minmax(0, 1fr); }
    }
}
</style>
