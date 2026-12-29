import type { ComputedRef, Ref } from 'vue';
import type { KnowledgeBaseDetailView, UseKnowledgeBaseDetailReturn } from './knowledge-bases';

export const KNOWLEDGE_FILE_LIMIT = 1048576;
export const KNOWLEDGE_UUID = /^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(?![\s\S])/;
export const DOCUMENT_TYPES = ['file', 'url', 'manual', 'faq', 'unknown'] as const;
export const DOCUMENT_PARSE_STATES = ['unprocessed', 'pending', 'processing', 'finalizing', 'completed',
    'failed', 'deleting', 'cancelled', 'unknown'] as const;
export const DOCUMENT_ENABLE_STATES = ['disabled', 'enabled', 'unknown'] as const;
export const KNOWLEDGE_ROLES = ['owner', 'admin', 'contributor', 'viewer'] as const;

export type KnowledgeRole = typeof KNOWLEDGE_ROLES[number];
export interface DocumentView {
    readonly id: string;
    readonly knowledge_base_id: string;
    readonly type: typeof DOCUMENT_TYPES[number];
    readonly title: string;
    readonly file_name: string | null;
    readonly file_type: string | null;
    readonly file_size: number | null;
    readonly parse_status: typeof DOCUMENT_PARSE_STATES[number];
    readonly enable_status: typeof DOCUMENT_ENABLE_STATES[number];
    readonly created_at: string | null;
    readonly can_download: boolean;
}
export interface DocumentPage {
    readonly items: readonly DocumentView[];
    readonly total: number;
    readonly page: number;
    readonly pageSize: number;
    readonly canUpload: boolean;
}
export type UploadResult = { kind: 'committed' | 'duplicate'; document: DocumentView };
export interface UploadAttemptPolicy { readonly requestToken: symbol; readonly onDispatch: () => boolean }
export type KnowledgeDocumentRequest = { tenantId: number; signal: AbortSignal } & (
    { method: 'GET'; body?: never; policy?: never } | { method: 'POST'; body: FormData; policy: UploadAttemptPolicy });
export interface KnowledgeRejectionEvidence {
    readonly requestToken: symbol;
    readonly path: string;
    readonly method: 'POST';
    readonly status: number;
    readonly code: number;
    readonly message: string;
    readonly kind: 'http';
}
export interface KnowledgeDocumentOwner {
    readonly epoch: number;
    readonly userID: string;
    readonly tenantID: number;
    readonly resourceID: string;
    readonly role: KnowledgeRole;
    readonly contextGeneration: number;
    readonly key: string;
}
export interface KnowledgeAttempt {
    readonly token: symbol;
    readonly owner: KnowledgeDocumentOwner;
    readonly controller: AbortController;
}
export interface KnowledgeUploadAttempt extends KnowledgeAttempt { dispatched: boolean }
export interface KnowledgeOriginalURL { readonly url: string; readonly timer: ReturnType<typeof setTimeout> }
export interface KnowledgeUploadReadback { readonly listRead: boolean; readonly statsRead: boolean; readonly confirmedRole: KnowledgeRole }
export type KnowledgeReadbackSlot = 'list' | 'stats';
export type KnowledgeReadState = 'idle' | 'loading' | 'success' | 'error';
export type KnowledgeUploadFeedback = 'success' | 'duplicate' | 'uncertain' | 'error' | '';
export type KnowledgeStatistics = Pick<KnowledgeBaseDetailView, 'knowledge_count' | 'processing_count' | 'chunk_count'>;
export interface UseKnowledgeDocumentsOptions {
    readonly resourceID: ComputedRef<string>;
    readonly source: UseKnowledgeBaseDetailReturn;
}
export interface UseKnowledgeDocumentsReturn {
    readonly visible: Readonly<Ref<boolean>>;
    readonly needsRecovery: ComputedRef<boolean>;
    readonly recovering: Readonly<Ref<boolean>>;
    readonly recover: () => Promise<void>;
    readonly ownerScope: ComputedRef<string>;
    readonly documents: Readonly<Ref<DocumentPage | undefined>>;
    readonly listState: Readonly<Ref<KnowledgeReadState>>;
    readonly listMessage: Readonly<Ref<string>>;
    readonly stats: ComputedRef<KnowledgeStatistics | undefined>;
    readonly statsState: ComputedRef<KnowledgeReadState>;
    readonly canUpload: ComputedRef<boolean>;
    readonly writeBlocked: ComputedRef<boolean>;
    readonly uploading: Readonly<Ref<boolean>>;
    readonly uploadFeedback: ComputedRef<KnowledgeUploadFeedback>;
    readonly uploadMessage: ComputedRef<string>;
    readonly downloadID: Readonly<Ref<string>>;
    readonly downloadMessage: Readonly<Ref<string>>;
    readonly reload: (page?: number) => Promise<void>;
    readonly retryStats: () => Promise<void>;
    readonly submit: (file: File) => Promise<void>;
    readonly download: (row: DocumentView) => Promise<void>;
}
export interface KnowledgeDocumentsPanelProps { readonly controller: UseKnowledgeDocumentsReturn }
