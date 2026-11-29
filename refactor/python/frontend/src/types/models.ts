import type { ComputedRef, Ref } from 'vue';
import type { UseQueryReturnType } from '@tanstack/vue-query';
import type { CurrentAccountView } from './auth';

export type ModelType = 'KnowledgeQA' | 'Embedding' | 'Rerank';
export type ProviderID = 'openai' | 'deepseek' | 'aliyun' | 'siliconflow' | 'generic';
export interface CredentialFields {
    api_key: { configured: boolean };
    app_secret: { configured: false };
}
export interface ProviderView {
    value: ProviderID;
    label: string;
    description: string;
    labels?: Record<string, string>;
    descriptions?: Record<string, string>;
    website?: string;
    api: 'openai-completions';
    auth: 'bearer';
    requiresAuth: boolean;
    defaultUrls: Partial<Record<ModelType, string>> | null;
    modelTypes: ModelType[];
    thinking: { format: ''; levels: [] };
    order: number;
    extraFields: [];
    credentialLabels: [];
    models: [];
}
export interface ProviderQuery { model_type?: ModelType }
export interface ProviderDetailQuery extends ProviderQuery { keyword?: string }
export interface ConnectionCheckInput {
    type: ModelType;
    source?: 'remote';
    modelName: string;
    baseUrl: string;
    apiKey?: string;
    provider?: ProviderID;
    modelId?: string;
}
export type ConnectionCheckReason = 'ok' | 'auth_failed' | 'permission_denied' | 'model_or_protocol_unsupported'
    | 'timeout' | 'rate_limited' | 'upstream_unavailable' | 'invalid_response';
export interface ConnectionCheckResult {
    available: boolean;
    reason: ConnectionCheckReason;
    message: string;
    dimension?: number;
}
export interface ConnectionCheckState {
    state: 'idle' | 'testing' | 'success' | 'failed' | 'stale';
    available: boolean | null;
    reason: ConnectionCheckReason | null;
    message: string;
    dimension?: number;
}
export interface CredentialInput { api_key?: string; app_secret?: string }
export interface CredentialResponse { fields: CredentialFields }
export type CredentialField = 'api_key' | 'app_secret';
export interface CredentialRequestOptions {
    method: 'PUT' | 'DELETE';
    body?: CredentialInput;
    signal?: AbortSignal;
}
export interface UseModelConnectionOptions { ownerKey: ComputedRef<string>; enabled: ComputedRef<boolean> }
export interface UseModelConnectionReturn {
    providers: Ref<ProviderView[]>;
    loadError: Ref<string>;
    isLoading: Ref<boolean>;
    reloadProviders: () => Promise<void>;
    isChecking: Ref<boolean>;
    result: Ref<ConnectionCheckState>;
    check: (input: ConnectionCheckInput) => Promise<void>;
    invalidate: () => void;
    reset: () => void;
}
export interface UseModelCredentialsOptions {
    ownerKey: ComputedRef<string>;
    selectedModelId: ComputedRef<string | null>;
    canManage: ComputedRef<boolean>;
    onChanged: () => Promise<void>;
}
export interface UseModelCredentialsReturn {
    isSaving: Ref<boolean>;
    needsVerification: Ref<boolean>;
    error: Ref<string>;
    replace: (modelId: string, apiKey: string) => Promise<boolean>;
    clear: (modelId: string) => Promise<boolean>;
    reset: () => void;
}
export interface ModelRequestOwnership {
    ownerKey: string;
    generation: number;
    request: number;
}
export interface CreateModelInput {
    name: string;
    display_name?: string;
    description?: string;
    type: ModelType;
    source: 'remote';
    parameters: { base_url: string; provider?: ProviderID; api_key?: string };
}
export interface ModelParametersView {
    base_url: string;
    interface_type: '';
    embedding_parameters: { dimension: 0; truncate_prompt_tokens: 0; supports_dimension_override: false };
    parameter_size: '';
    provider: ProviderID;
    supports_vision: false;
}
export interface ModelView {
    id: string;
    tenant_id: number;
    name: string;
    display_name: string;
    type: ModelType;
    source: 'remote';
    description: string;
    parameters: ModelParametersView;
    is_default: false;
    is_builtin: false;
    status: 'active';
    created_at: string;
    updated_at: string;
    credentials: CredentialFields;
}
export type ModelQueryKey = readonly ['models', number, string, number];
export interface ModelOwnership { epoch: number; userID: string; tenantID: number; role: string; generation: number }
export interface UseModelsReturn {
    account: CurrentAccountView['account'];
    accountQuery: CurrentAccountView['query'];
    listQuery: UseQueryReturnType<ModelView[], Error>;
    items: ComputedRef<ModelView[]>;
    canCreate: ComputedRef<boolean>;
    canManage: ComputedRef<boolean>;
    refreshAfterCredentialChange: () => Promise<void>;
    isSubmitting: Ref<boolean>;
    submitError: Ref<string>;
    needsVerification: ComputedRef<boolean>;
    submit: (input: CreateModelInput) => Promise<boolean>;
    retryList: () => Promise<void>;
    clearDraftState: () => void;
}
export interface CreateModelDialogProps {
    modelValue: boolean;
    isSubmitting: boolean;
    submitError: string;
    canCreate: boolean;
    needsVerification: boolean;
    submit: (input: CreateModelInput) => Promise<boolean>;
}
export interface CreateModelDialogEmits { 'update:modelValue': [value: boolean] }
export interface ModelListProps { items: ModelView[]; canManage?: boolean; manage?: (model: ModelView) => void }
export interface ModelCredentialsDialogProps {
    modelValue: boolean;
    model: ModelView | null;
    ownerKey: string;
    canManage: boolean;
    onChanged: () => Promise<void>;
}
export interface ModelCredentialsDialogEmits { 'update:modelValue': [value: boolean] }
