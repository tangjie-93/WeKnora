import type { ComputedRef, Ref } from 'vue';
import type { UseQueryReturnType } from '@tanstack/vue-query';
import type { ApiFailureKind, CurrentAccountView, KnowledgeBasePatchFailureEvidence } from './auth';
import type { ApiError } from '../api/client';

export type KnowledgeBaseCreator = 'all' | 'mine' | 'others';
export interface CreateKnowledgeBaseInput {
    name: string;
    description?: string;
    type?: 'document' | '';
    embedding_model_id?: string;
    summary_model_id?: string;
}
export interface KnowledgeBaseChunkingConfig {
    chunk_size: number;
    chunk_overlap: number;
    separators: string[] | null;
}
export interface KnowledgeBaseVlmConfig {
    enabled: boolean;
    model_id: string;
    model_name: string;
    base_url: string;
    api_key: string;
    interface_type: string;
}
export interface KnowledgeBaseAsrConfig { enabled: boolean; model_id: string; language: string }
export interface KnowledgeBaseStorageConfig {
    secret_id: string;
    secret_key: string;
    region: string;
    bucket_name: string;
    app_id: string;
    path_prefix: string;
    provider: string;
}
export interface KnowledgeBaseIndexingStrategy {
    vector_enabled: boolean;
    keyword_enabled: boolean;
    wiki_enabled: boolean;
    graph_enabled: boolean;
}
export interface KnowledgeBaseCapabilities {
    vector: boolean;
    keyword: boolean;
    wiki: boolean;
    graph: boolean;
    faq: boolean;
}
export interface KnowledgeBaseView {
    id: string;
    name: string;
    type: 'document';
    description: string;
    tenant_id: number;
    creator_id: string;
    is_temporary: false;
    created_at: string;
    updated_at: string;
    deleted_at: null;
    chunking_config: KnowledgeBaseChunkingConfig;
    image_processing_config: { model_id: string };
    embedding_model_id: string;
    summary_model_id: string;
    model_bindings: { embedding: KnowledgeBaseModelBinding; summary: KnowledgeBaseModelBinding };
    vlm_config: KnowledgeBaseVlmConfig;
    asr_config: KnowledgeBaseAsrConfig;
    storage_provider_config: { provider: string } | null;
    storage_config: KnowledgeBaseStorageConfig;
    indexing_strategy: KnowledgeBaseIndexingStrategy;
    extract_config: null;
    faq_config: null;
    question_generation_config: null;
    auto_tag_config: null;
    wiki_config: null;
    profile_config: null;
    vector_store_id?: string;
    storage_backend_id?: string;
    knowledge_count: number;
    chunk_count: number;
    is_processing: boolean;
    processing_count: number;
    share_count: number;
    is_pinned: boolean;
    pinned_at: string | null;
    creator_name?: string;
    capabilities: KnowledgeBaseCapabilities;
    vector_store_source: 'unavailable';
    vector_store_status: 'unavailable';
}
export type KnowledgeBaseQueryKey = readonly ['knowledge-bases', number, string, number, KnowledgeBaseCreator];
export interface KnowledgeBaseOwnership {
    roleSignature: string;
    epoch: number;
    userID: string;
    tenantID: number;
    creator: KnowledgeBaseCreator;
    generation: number;
}
export interface UseKnowledgeBasesReturn {
    account: CurrentAccountView['account'];
    accountQuery: CurrentAccountView['query'];
    listQuery: UseQueryReturnType<KnowledgeBaseView[], Error>;
    items: ComputedRef<KnowledgeBaseView[]>;
    canCreate: ComputedRef<boolean>;
    creator: Ref<KnowledgeBaseCreator>;
    submit: (input: CreateKnowledgeBaseInput) => Promise<boolean>;
    isSubmitting: Ref<boolean>;
    submitError: Ref<string>;
    retryList: () => Promise<void>;
    clearDraftState: () => void;
}
export interface CreateKnowledgeBaseDialogProps {
    modelValue: boolean;
    scope: string;
    isSubmitting: boolean;
    submitError: string;
    canCreate: boolean;
    submit: (input: CreateKnowledgeBaseInput) => Promise<boolean>;
}
export interface CreateKnowledgeBaseDialogEmits { 'update:modelValue': [value: boolean] }

/** 详情字段有意复用公开投影，读取与富化语义独立于列表。 */
export interface KnowledgeBaseDetailView extends KnowledgeBaseView {}
export type KnowledgeBaseDetailQueryKey = readonly ['knowledge-bases', 'detail', number, string, number, string];
export interface KnowledgeBaseDetailOwnership {
    epoch: number;
    userID: string;
    tenantID: number;
    resourceID: string;
    contextGeneration: number;
    requestGeneration: number;
}
export interface KnowledgeBaseDetailResult {
    owner: KnowledgeBaseDetailOwnership;
    data: KnowledgeBaseDetailView;
}
export type KnowledgeBaseDetailStatus = 'idle' | 'loading' | 'success' | 'not-found' | 'error';
export interface UseKnowledgeBaseDetailOptions { resourceID: ComputedRef<string> }
export interface UseKnowledgeBaseDetailReturn {
    account: CurrentAccountView['account'];
    accountQuery: CurrentAccountView['query'];
    detail: ComputedRef<KnowledgeBaseDetailView | undefined>;
    status: ComputedRef<KnowledgeBaseDetailStatus>;
    error: ComputedRef<ApiError | undefined>;
    isRetrying: Readonly<Ref<boolean>>;
    retry: () => Promise<void>;
}
export interface KnowledgeBaseDetailContentProps { detail: KnowledgeBaseDetailView }
/** 重试只持有身份代际和尝试标识，不复制服务端状态。 */
export interface KnowledgeBaseDetailRetryAttempt {
    owner: KnowledgeBaseDetailOwnership;
    token: symbol;
    ready: boolean;
    started: boolean;
}
export type KnowledgeBaseDetailContext = readonly [KnowledgeBaseDetailQueryKey, boolean];

export interface KnowledgeBaseModelMetadata {
    id: string; name: string; display_name: string; type: 'Embedding' | 'KnowledgeQA'; status: 'active';
}
export type KnowledgeBaseModelBinding = { configured: false; status: 'unconfigured'; model: null }
    | { configured: true; status: 'unavailable'; model: null }
    | { configured: true; status: 'configured_unchecked'; model: KnowledgeBaseModelMetadata };
export interface KnowledgeBaseModelOption { id: string; label: string }
export interface KnowledgeBaseModelOptionsData { embedding: KnowledgeBaseModelOption[]; summary: KnowledgeBaseModelOption[] }
export type KnowledgeBaseModelOptionsStatus = 'idle' | 'loading' | 'success' | 'empty' | 'error' | 'identity-invalid';
export interface UseKnowledgeBaseModelOptionsOptions { enabled: ComputedRef<boolean>; scope: ComputedRef<string> }
export interface UseKnowledgeBaseModelOptionsReturn {
    status: ComputedRef<KnowledgeBaseModelOptionsStatus>;
    embeddingOptions: ComputedRef<KnowledgeBaseModelOption[]>;
    summaryOptions: ComputedRef<KnowledgeBaseModelOption[]>;
    message: ComputedRef<string>;
    retry: () => Promise<void>;
}
export interface PatchKnowledgeBaseInput { name?: string; description?: string; embedding_model_id?: string; summary_model_id?: string }
export type KnowledgeBaseEditPhase = 'idle' | 'editing' | 'saving' | 'verifying'
    | 'rejected' | 'uncertain' | 'saved-unread' | 'verified';
export interface KnowledgeBaseEditDraft { name: string; description: string; embedding_model_id: string; summary_model_id: string }
export interface UseKnowledgeBaseEditOptions {
    resourceID: ComputedRef<string>;
    account: CurrentAccountView['account'];
    accountQuery: CurrentAccountView['query'];
    detail: ComputedRef<KnowledgeBaseDetailView | undefined>;
    detailStatus: ComputedRef<KnowledgeBaseDetailStatus>;
    isDetailRetrying: Readonly<Ref<boolean>>;
    retryDetail: () => Promise<void>;
}
export interface UseKnowledgeBaseEditReturn {
    isOpen: Readonly<Ref<boolean>>;
    canEdit: Readonly<Ref<boolean>>;
    isSubmitting: Readonly<Ref<boolean>>;
    isVerifying: Readonly<Ref<boolean>>;
    canSubmit: Readonly<Ref<boolean>>;
    phase: Readonly<Ref<KnowledgeBaseEditPhase>>;
    message: Readonly<Ref<string>>;
    draft: Ref<KnowledgeBaseEditDraft>;
    baseline: Readonly<Ref<KnowledgeBaseEditDraft>>;
    modelOptionsScope: ComputedRef<string>;
    isOpening: Readonly<Ref<boolean>>;
    nameError: Readonly<Ref<string>>;
    descriptionError: Readonly<Ref<string>>;
    nameLength: Readonly<Ref<number>>;
    descriptionLength: Readonly<Ref<number>>;
    open: () => Promise<void>;
    close: () => void;
    submit: () => Promise<void>;
    verify: () => Promise<void>;
    acknowledgeVerification: () => void;
}
export interface EditKnowledgeBaseDialogProps { editor: UseKnowledgeBaseEditReturn }
export interface KnowledgeBaseEditOwnership {
    epoch: number;
    userID: string;
    tenantID: number;
    resourceID: string;
    contextGeneration: number;
    draftGeneration: number;
}
export type KnowledgeBaseWriteStatus = 'pending' | 'uncertain' | 'committed-unread' | 'deleted';
export type KnowledgeBaseWriteOperation = 'patch' | 'delete' | 'upload';
export interface KnowledgeBaseWriteRecord {
    token: symbol;
    state: KnowledgeBaseWriteStatus;
    operation: KnowledgeBaseWriteOperation;
    readback?: import('./knowledge').KnowledgeUploadReadback;
}
export interface KnowledgeBaseEditAttempt {
    owner: KnowledgeBaseEditOwnership;
    token: symbol;
    ownerKey: string;
    controller: AbortController;
    dispatched: boolean;
    committed: boolean;
    registryToken?: symbol;
}
export interface KnowledgeBaseEditVerification {
    owner: KnowledgeBaseEditOwnership;
    attemptToken: symbol;
    registryToken: symbol;
    result: KnowledgeBaseDetailResult;
}
export type KnowledgeBaseEditContext = readonly [string, boolean, string, boolean];
/** 编辑层只保存来自原请求或本地预检的绑定证据，不复制原始响应。 */
export interface KnowledgeBasePatchMappedFailure {
    readonly requestToken: symbol;
    readonly path: string;
    readonly evidence: Readonly<KnowledgeBasePatchFailureEvidence>;
    readonly errorMessage: string;
    readonly errorKind: ApiFailureKind;
}

/** 列表选择只持有资源与本地归属，不保存列表实体、详情或草稿。 */
export interface KnowledgeBaseListSelection {
    readonly action?: 'edit' | 'delete';
    readonly token: symbol;
    readonly resourceID: string;
    readonly epoch: number;
    readonly userID: string;
    readonly tenantID: number;
    readonly creator: KnowledgeBaseCreator;
    readonly contextGeneration: number;
}
export interface KnowledgeBaseActionsMenuProps {
    resourceID: string;
    name: string;
    canEdit: boolean;
    canDelete?: boolean;
    active: boolean;
}
export interface KnowledgeBaseActionsMenuEmits {
    delete: [resourceID: string, trigger: HTMLButtonElement];
    edit: [resourceID: string, trigger: HTMLButtonElement];
    triggerChange: [resourceID: string, trigger: HTMLButtonElement | undefined];
}
export interface KnowledgeBaseListEditorHostProps {
    selection: Readonly<KnowledgeBaseListSelection>;
    isSelectionCurrent: (selection: Readonly<KnowledgeBaseListSelection>) => boolean;
    refreshList: (selection: Readonly<KnowledgeBaseListSelection>) => Promise<boolean>;
}
export interface KnowledgeBaseListEditorHostEmits {
    release: [token: symbol, feedback: string];
}
/** 返焦回执仅可供已接纳的当次关闭使用，不能按卡片位置返焦。 */
export interface KnowledgeBaseListFocusReceipt {
    readonly heading?: boolean;
    readonly selection: Readonly<KnowledgeBaseListSelection>;
    readonly selectionSequence: number;
    readonly contextGeneration: number;
    readonly allowed: boolean;
}

/** 创建与编辑界面的名称码点上限，不改变后端历史接口合同。 */
export const KNOWLEDGE_BASE_FORM_NAME_LIMIT = 50;
/** 创建与编辑界面的描述码点上限，不裁切历史未改字段。 */
export const KNOWLEDGE_BASE_FORM_DESCRIPTION_LIMIT = 500;

export interface UseKnowledgeBaseDeleteOptions extends KnowledgeBaseListEditorHostProps {
    account: CurrentAccountView['account'];
    accountQuery: CurrentAccountView['query'];
    detail: ComputedRef<KnowledgeBaseDetailView | undefined>;
    detailStatus: ComputedRef<KnowledgeBaseDetailStatus>;
    retryDetail: () => Promise<void>;
    release: (token: symbol, feedback: string) => void;
}
export interface KnowledgeBaseDeleteAttempt {
    token: symbol;
    generation: number;
    controller: AbortController;
    dispatched: boolean;
    committed: boolean;
}
export interface UseKnowledgeBaseDeleteReturn {
    canSubmit: ComputedRef<boolean>;
    isBusy: Readonly<Ref<boolean>>;
    message: Readonly<Ref<string>>;
    locked: ComputedRef<boolean>;
    submit: () => Promise<void>;
    read: () => Promise<void>;
    close: () => void;
}
