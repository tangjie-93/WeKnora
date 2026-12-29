<template>
    <el-card class="knowledge-documents-panel" shadow="never">
        <template #header><h3>文档与处理统计</h3></template>
        <div class="knowledge-documents-panel__body" aria-live="polite">
            <dl v-if="stats" class="knowledge-documents-panel__stats">
                <div><dt>文档数</dt><dd>{{ stats.knowledge_count }}</dd></div>
                <div><dt>分块数</dt><dd>{{ stats.chunk_count }}</dd></div>
                <div><dt>处理中</dt><dd>{{ stats.processing_count }}</dd></div>
            </dl>
            <p v-else-if="statsState === 'loading'">正在读取统计…</p>
            <div v-else-if="statsState === 'error'" class="knowledge-documents-panel__actions">
                <el-alert title="统计读取失败" type="error" :closable="false" show-icon />
                <el-button @click="controller.retryStats()">重试统计</el-button>
            </div>
            <form v-if="canUpload || uploading" class="knowledge-documents-panel__actions" @submit.prevent="send">
                <label for="knowledge-text-file">上传文本原件（.md 或 .txt，最多 1 MiB）</label>
                <input id="knowledge-text-file" ref="input" type="file" accept=".md,.txt" :disabled="uploading" @change="selectFile" />
                <el-button native-type="submit" type="primary" :disabled="!file || !canUpload" :loading="uploading">上传原件</el-button>
            </form>
            <p v-if="uploading && !uploadFeedback">正在保存原件，请勿重复提交。</p>
            <el-alert v-if="uploadMessage" :title="uploadMessage" :type="feedbackType" :closable="false" show-icon />
            <p v-else-if="writeBlocked && !uploading">此知识库已有写请求待核对，当前只可读取。</p>
            <p v-if="listState === 'loading' || listState === 'idle'">正在读取文档列表…</p>
            <div v-else-if="listState === 'error'" class="knowledge-documents-panel__actions">
                <el-alert :title="listMessage" type="error" :closable="false" show-icon />
                <el-button @click="controller.reload()">重试文档列表</el-button>
            </div>
            <template v-else-if="documents">
                <el-empty v-if="!documents.items.length" :description="documents.total ? '当前页没有文档' : '当前没有文档'" :image-size="72" />
                <ul v-else class="knowledge-documents-panel__list">
                    <li v-for="row in documents.items" :key="row.id" class="knowledge-documents-panel__row">
                        <div><strong>{{ row.title }}</strong><br /><span>{{ parseLabel[row.parse_status] }}<template v-if="row.file_size !== null"> · {{ row.file_size }} 字节</template></span></div>
                        <el-button v-if="row.can_download" :loading="downloadID === row.id" :disabled="!!downloadID"
                            @click="controller.download(row)">下载原件</el-button>
                    </li>
                </ul>
                <el-alert v-if="downloadMessage" :title="downloadMessage" type="error" :closable="false" show-icon />
                <div class="knowledge-documents-panel__actions">
                    <el-button @click="controller.reload()">刷新文档列表</el-button>
                    <el-pagination v-if="documents.total > documents.pageSize || documents.page > 1"
                        :current-page="documents.page" :page-size="documents.pageSize" :total="Math.min(documents.total, 10000 + documents.pageSize)"
                        layout="prev, pager, next" :pager-count="5" @update:current-page="controller.reload" />
                </div>
            </template>
        </div>
    </el-card>
</template>

<script setup lang="ts">
import { computed, shallowRef, ref, watch } from 'vue';
import type { DocumentView, KnowledgeDocumentsPanelProps } from '../../../types/knowledge';

const { controller } = defineProps<KnowledgeDocumentsPanelProps>();
const { stats, statsState, documents, listState, listMessage, uploadMessage, uploadFeedback,
    uploading, canUpload, writeBlocked, downloadID, downloadMessage } = controller;
const input = ref<HTMLInputElement>();
const file = shallowRef<File>();
const feedbackType = computed(() => uploadFeedback.value === 'success' ? 'success'
    : uploadFeedback.value === 'error' ? 'error' : 'warning');
const parseLabel: Record<DocumentView['parse_status'], string> = {
    unprocessed: '尚未解析', pending: '等待处理', processing: '处理中', finalizing: '正在收尾',
    completed: '处理完成', failed: '处理失败', deleting: '正在删除', cancelled: '已取消', unknown: '状态未知',
};

/** 只捕获当前输入的一份文件；切库立即丢弃。@param event 单文件选择事件。 */
function selectFile(event: Event): void {
    file.value = event.target instanceof HTMLInputElement ? event.target.files?.[0] : undefined;
}

/** 在派发前清除选择，避免结果未知时留下自动重提入口。 */
function clearSelection(): void {
    file.value = undefined;
    if (input.value) input.value.value = '';
}

/** 发送单份选中文本并立即清除本地选择；请求反馈与取消由归属控制器负责。 */
function send(): void {
    if (!file.value || !canUpload.value) return;
    const selected = file.value;
    clearSelection();
    void controller.submit(selected);
}

watch([controller.ownerScope, controller.visible], clearSelection, { flush: 'sync' });
</script>

<style scoped lang="less">
.knowledge-documents-panel {
    min-width: 0;
    margin-block: 12px;
    overflow-wrap: anywhere;

    & h3 { margin: 0; font-size: 16px; }
    &__body, &__list { display: grid; gap: 12px; }
    &__body > p, &__stats, &__list { margin: 0; }
    &__stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    &__stats dt, &__row span { color: var(--el-text-color-secondary); font-size: 13px; }
    &__stats dd { margin: 4px 0 0; }
    &__list { padding: 0; list-style: none; }
    &__row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 8px 0;
        border-bottom: 1px solid var(--el-border-color-lighter); }
    &__row > div { min-width: 0; }
    &__actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    &__actions label { flex-basis: 100%; }
    &__actions input { max-width: 100%; }
    & :deep(.el-card__header), & :deep(.el-card__body) { padding: 16px; }
    @media (max-width: 480px) {
        &__row { align-items: flex-start; flex-direction: column; }
        &__actions :deep(.el-pagination) { max-width: 100%; overflow: auto; }
    }
}
</style>
