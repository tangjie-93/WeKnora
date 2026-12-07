<template>
    <div class="knowledge-detail-content">
        <el-card shadow="never">
            <template #header>
                <div class="knowledge-detail-content__heading"><h2>{{ detail.name }}</h2><el-tag type="info">文档知识库</el-tag></div>
            </template>
            <p class="knowledge-detail-content__description">{{ detail.description || '未填写描述' }}</p>
            <dl class="knowledge-detail-content__metadata">
                <div><dt>知识库 ID</dt><dd><code>{{ detail.id }}</code></dd></div>
                <div><dt>当前空间 ID</dt><dd>{{ detail.tenant_id }}</dd></div>
                <div><dt>创建者</dt><dd>{{ detail.creator_name || detail.creator_id || '未提供' }}</dd></div>
                <div><dt>创建时间</dt><dd>{{ formatDate(detail.created_at) }}</dd></div>
                <div><dt>更新时间</dt><dd>{{ formatDate(detail.updated_at) }}</dd></div>
                <div><dt>共享记录数</dt><dd>{{ detail.share_count }}（只读统计，不开放共享操作）</dd></div>
            </dl>
        </el-card>
        <el-card shadow="never">
            <template #header><h3>文档与处理统计</h3></template>
            <dl class="knowledge-detail-content__metadata">
                <div><dt>文档数</dt><dd>{{ detail.knowledge_count }}</dd></div>
                <div><dt>分块数</dt><dd>{{ detail.chunk_count }}</dd></div>
                <div><dt>处理中</dt><dd>{{ detail.processing_count }}</dd></div>
            </dl>
            <el-empty v-if="detail.knowledge_count === 0" description="当前没有文档" :image-size="72" />
            <p v-else class="knowledge-detail-content__notice">当前有 {{ detail.knowledge_count }} 个文档，内容查看与操作尚未开放。</p>
        </el-card>
        <el-card shadow="never">
            <template #header><h3>模型与索引配置</h3></template>
            <div class="knowledge-detail-content__tags"><el-tag type="info" effect="plain">模型配置未检测连接</el-tag><el-tag type="info" effect="plain">向量引擎不可用</el-tag></div>
            <dl class="knowledge-detail-content__metadata">
                <div><dt>文本嵌入</dt><dd>{{ bindingLabel(detail.model_bindings.embedding) }}<br /><code>{{ detail.embedding_model_id || '无关联' }}</code></dd></div>
                <div><dt>摘要／知识问答</dt><dd>{{ bindingLabel(detail.model_bindings.summary) }}<br /><code>{{ detail.summary_model_id || '无关联' }}</code></dd></div>
                <div><dt>向量索引配置</dt><dd>{{ detail.indexing_strategy.vector_enabled ? '开启' : '关闭' }}</dd></div>
                <div><dt>关键词索引配置</dt><dd>{{ detail.indexing_strategy.keyword_enabled ? '开启' : '关闭' }}</dd></div>
            </dl>
            <p class="knowledge-detail-content__notice">索引开关仅表示保存的配置，不代表模型或引擎已就绪。模型关联可在知识库列表编辑；本页只读，上传、索引和问答尚未开放。</p>
        </el-card>
    </div>
</template>

<script setup lang="ts">
import type { KnowledgeBaseDetailContentProps, KnowledgeBaseModelBinding } from '../../../types/knowledge-bases';

defineProps<KnowledgeBaseDetailContentProps>();

/** 仅展示三态安全投影，不将 active 称为连接成功。@param binding 服务端安全绑定。@returns 用途状态与安全显示名。 */
function bindingLabel(binding: KnowledgeBaseModelBinding): string {
    return binding.status === 'unconfigured' ? '未配置' : binding.status === 'unavailable' ? '配置不可用'
        : `${binding.model.display_name || binding.model.name} · 已配置但未检测`;
}

/** 将真实服务端时间转为本地显示，不以当前时间填补缺失字段。@param value 服务端时间。@returns 本地可读时间，无法解析时保留原文。 */
function formatDate(value: string): string {
    if (!value) return '未提供';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value
        : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}
</script>

<style scoped lang="less">
.knowledge-detail-content {
    display: grid;
    min-width: 0;
    gap: 12px;
    color: var(--el-text-color-primary);
    overflow-wrap: anywhere;

    & h2, & h3 { min-width: 0; margin: 0; font-size: 16px; line-height: 1.5; }
    &__heading, &__tags { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; }
    &__description { margin: 0 0 16px; white-space: pre-wrap; line-height: 1.7; }
    &__metadata {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 16px;
        margin: 0;
        font-size: 13px;

        & dt { margin-bottom: 4px; color: var(--el-text-color-secondary); }
        & dd { margin: 0; line-height: 1.6; }
    }
    &__tags { margin-bottom: 16px; }
    &__notice { margin: 16px 0 0; color: var(--el-text-color-secondary); font-size: 13px; line-height: 1.7; }
    & :deep(.el-card) { min-width: 0; }
    & :deep(.el-card__header), & :deep(.el-card__body) { padding: 16px; }

    @media (max-width: 767px) {
        &__metadata { grid-template-columns: minmax(0, 1fr); }
    }
}
</style>
