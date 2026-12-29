import { ApiError, isRecord, requestKnowledgeDocument } from './client';
import { DOCUMENT_ENABLE_STATES, DOCUMENT_PARSE_STATES, DOCUMENT_TYPES, KNOWLEDGE_FILE_LIMIT, KNOWLEDGE_UUID } from '../types/knowledge';
import type { DocumentPage, DocumentView, KnowledgeRejectionEvidence, UploadAttemptPolicy, UploadResult } from '../types/knowledge';

const DOCUMENT_KEYS = ['id', 'knowledge_base_id', 'type', 'title', 'file_name', 'file_type', 'file_size',
    'parse_status', 'enable_status', 'created_at', 'can_download'] as const;
const TEXT_BINARY = 'application/octet-stream';
const REFUSALS: Readonly<Record<number, Readonly<Record<number, readonly string[]>>>> = {
    400: { 1000: ['Invalid knowledge request', 'Invalid multipart upload', 'Upload request exceeds limit',
        'Upload file exceeds limit', 'Invalid text file name', 'Invalid UTF-8 text file'],
        1010: ['Authentication token is too long', 'X-Tenant-ID must be a positive integer'] },
    401: { 1001: ['Invalid or expired authentication token'] },
    403: { 1002: ['Current workspace or membership is unavailable', 'Current workspace does not match authentication',
        'Knowledge upload is not permitted', 'Knowledge download is not permitted'] },
    404: { 1003: ['Knowledge resource not found'] },
    409: { 1005: ['Knowledge storage quota exceeded', 'Knowledge storage configuration is unsupported'] },
    500: { 1007: ['Knowledge storage failure'] },
    503: { 1008: ['Knowledge service unavailable'] },
};
const uploadRefusals = new WeakMap<ApiError, KnowledgeRejectionEvidence>();
const UNSAFE_NAME = /[/\\:\p{Cc}\p{Cf}\p{Cs}]/u;
const EDGE_WHITESPACE = /^\p{White_Space}|\p{White_Space}$/u;
const UTC_DATE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?Z(?![\s\S])/;

/** 构造资源下文档列表基址。@param kbId 当前已验证库。@returns 固定路径。 */
function libraryPath(kbId: string): string { return `/api/v1/knowledge-bases/${kbId}/knowledge`; }

/** 生成不含远端数据的合同错误。@returns 安全错误。 */
function malformed(): ApiError { return new ApiError('文档响应不符合约定。', 0, 0, 'contract'); }

/** 仅接受精确拥有字段。@param value 未信 JSON。@param keys 白名单。@returns 是否为冻结合同对象。 */
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
    return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** 校验安全整数区间。@param value 未信数值。@param min 下限。@param max 上限。@returns 是否符合区间。 */
function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

/** 验证白名单枚举。@param values 允许值。@param value 未信值。@returns 是否为允许值。 */
function includes<T extends string>(values: readonly T[], value: unknown): value is T {
    return typeof value === 'string' && values.some(item => item === value);
}

/** 验证无路径语义的原始名称，不做解码或归一化。@param value 文件名候选。@returns 是否可安全显示和附件保存。 */
function safeName(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 255 && !EDGE_WHITESPACE.test(value)
        && value !== '.' && value !== '..' && !UNSAFE_NAME.test(value) && new TextEncoder().encode(value).length <= 255;
}

/** 取合约文本扩展，不接收空基本名。@param value 已验证文件名。@returns 支持的扩展，非法则为空。 */
function fileType(value: string): string | undefined {
    const dot = value.lastIndexOf('.');
    const ext = value.slice(dot + 1).toLowerCase();
    return dot > 0 && (ext === 'md' || ext === 'txt') ? ext : undefined;
}

/** 验证严格 UTC 时间（含实际日历日期）。@param value 未可信时间。@returns 是否为有效 UTC 时间。 */
function utcTime(value: unknown): value is string {
    const match = typeof value === 'string' ? UTC_DATE.exec(value) : null;
    if (!match || match[1] === '0000') return false;
    const stamp = new Date(value as string);
    return Number.isFinite(stamp.getTime()) && stamp.toISOString().slice(0, 19) === (value as string).slice(0, 19);
}

/** 严格校验安全行、精确资源归属及附件资格字段。@param value 未信行。@param kbId 当前库。@returns 冻结的服务器行，失败不回填。 */
export function validateDocument(value: unknown, kbId: string): DocumentView {
    if (!exact(value, DOCUMENT_KEYS) || typeof value.id !== 'string' || !KNOWLEDGE_UUID.test(value.id)
        || !KNOWLEDGE_UUID.test(kbId) || value.knowledge_base_id !== kbId || !includes(DOCUMENT_TYPES, value.type)
        || typeof value.title !== 'string' || !value.title.trim() || Array.from(value.title).length > 255
        || UNSAFE_NAME.test(value.title) || new TextEncoder().encode(value.title).length > 1020
        || value.file_name !== null && !safeName(value.file_name)
        || value.file_type !== null && (typeof value.file_type !== 'string' || !/^[a-z0-9][a-z0-9_+-]{0,31}(?![\s\S])/.test(value.file_type))
        || value.file_size !== null && !integer(value.file_size, 0) || !includes(DOCUMENT_PARSE_STATES, value.parse_status)
        || !includes(DOCUMENT_ENABLE_STATES, value.enable_status) || value.created_at !== null && !utcTime(value.created_at)
        || typeof value.can_download !== 'boolean') throw malformed();
    if (value.can_download && (value.type !== 'file' || !safeName(value.file_name) || value.title !== value.file_name
        || !fileType(value.file_name) || fileType(value.file_name) !== value.file_type
        || !integer(value.file_size, 1, KNOWLEDGE_FILE_LIMIT) || !utcTime(value.created_at)
        || value.parse_status === 'unknown' || value.enable_status === 'unknown')) throw malformed();
    return Object.freeze(value) as unknown as DocumentView;
}

/** 按字节边界读取响应流，取消时主动释放读取器。@param response 已校验来源的响应。@param limit 硬上限。@param signal 当前超时及取消域。@returns 有界原始字节；越限、取消或断流时拒绝并清理。 */
async function readBytes(response: Response, limit: number, signal: AbortSignal): Promise<ArrayBuffer> {
    if (!response.body) throw malformed();
    const reader = response.body.getReader();
    const buffer = new Uint8Array(limit);
    let total = 0;
    let complete = false;
    /** 取消读取，防止慢主体仍占用本次传输。 */
    const abort = (): void => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener('abort', abort, { once: true });
    try {
        while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (signal.aborted) break;
            if (done) { complete = true; return buffer.buffer.slice(0, total); }
            if (total + value.byteLength > limit) throw malformed();
            buffer.set(value, total);
            total += value.byteLength;
        }
        throw new ApiError('文档读取已取消。', 0, 0, 'cancelled');
    } finally {
        signal.removeEventListener('abort', abort);
        if (!complete) abort();
        reader.releaseLock();
    }
}

/** 读取严格 UTF-8 JSON；非业务媒体类型及畸形数据拒绝。@param response 真实网络响应。@param signal 本次取消。@returns 待校验 JSON；失败不提供业务凭证。 */
async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
    if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
        || response.headers.get('cache-control') !== 'no-store') throw malformed();
    const bytes = await readBytes(response, 768 * 1024, signal);
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw malformed(); }
}

/** 拒绝时仅采用与本操作一致的固定业务三元组。@param value 响应体。@param status 实际状态。@param path 原路径。@param policy 可选上传尝试。@returns 安全错误；仅真实明确拒绝有私有证据。 */
function rejection(value: unknown, status: number, path: string, policy?: UploadAttemptPolicy): ApiError {
    if (!exact(value, ['success', 'error']) || value.success !== false || !exact(value.error, ['code', 'message', 'details'])
        || value.error.details !== null || !integer(value.error.code, 1) || typeof value.error.message !== 'string'
        || !REFUSALS[status]?.[value.error.code]?.includes(value.error.message)) return malformed();
    const message = value.error.message;
    if (policy ? message === 'Knowledge download is not permitted' : status === 409
        || message === 'Knowledge upload is not permitted' || (message !== 'Invalid knowledge request' && value.error.code === 1000)
        || message === 'Knowledge download is not permitted' && !path.endsWith('/download')) return malformed();
    const error = new ApiError(message, status, value.error.code);
    if (policy && status < 500) uploadRefusals.set(error, Object.freeze({ method: 'POST', requestToken: policy.requestToken,
        path, status, code: error.code, message, kind: 'http' }));
    return error;
}

/** 验证同一次上传明确拒绝；复制、篡改错误或换令牌无效。@param error 实际捕获的对象。@param requestToken 原尝试。@param path 原路径。@returns 是否有私有拒绝证据。 */
export function isProvenUploadRejection(error: unknown, requestToken: symbol, path: string): boolean {
    if (!(error instanceof ApiError)) return false;
    const proof = uploadRefusals.get(error);
    return !!proof && proof.method === 'POST' && proof.requestToken === requestToken && proof.path === path
        && proof.status === error.status && proof.code === error.code && proof.message === error.message && proof.kind === error.kind;
}

/** 读取当前授权文档页与上传能力头。@param kbId 库标识。@param page 页号。@param pageSize 页大小。@param tenantId 已验证空间。@param signal 原读次取消。@returns 合同页；失败不返回假空页。 */
export async function listKnowledgeDocuments(kbId: string, page: number, pageSize: number, tenantId: number,
    signal: AbortSignal): Promise<DocumentPage> {
    if (!integer(page, 1, 10001) || !integer(pageSize, 1, 100) || (page - 1) * pageSize > 10000) throw malformed();
    const path = `${libraryPath(kbId)}?page=${page}&page_size=${pageSize}`;
    return requestKnowledgeDocument(path, { method: 'GET', tenantId, signal }, async (response, active) => {
        const body = await readJson(response, active);
        if (response.status !== 200) throw rejection(body, response.status, path);
        const capability = response.headers.get('X-WeKnora-Can-Upload');
        if (!exact(body, ['success', 'data', 'total', 'page', 'page_size']) || body.success !== true
            || body.page !== page || body.page_size !== pageSize || !integer(body.total, 0) || !Array.isArray(body.data)
            || body.data.length !== Math.min(pageSize, Math.max(0, body.total - (page - 1) * pageSize))
            || capability !== 'true' && capability !== 'false') throw malformed();
        const items = body.data.map(value => validateDocument(value, kbId));
        if (new Set(items.map(item => item.id)).size !== items.length) throw malformed();
        return Object.freeze({ items: Object.freeze(items), total: body.total, page, pageSize, canUpload: capability === 'true' });
    });
}

/** 单次上传浏览器文件；产品原名仅放 UTF-8 文本字段。@param kbId 库标识。@param file 已选文件。@param tenantId 已验证空间。@param signal 写尝试取消。@param policy 仅派发前回调。@returns 可确认的提交或重复；未知失败不产生拒绝凭证。 */
export async function uploadKnowledgeDocument(kbId: string, file: File, tenantId: number, signal: AbortSignal,
    policy: UploadAttemptPolicy): Promise<UploadResult> {
    const { name, size } = file;
    const ext = safeName(name) && fileType(name);
    if (!ext || !integer(size, 1, KNOWLEDGE_FILE_LIMIT)) throw new ApiError('请选择不超过 1 MiB 的非空 .md 或 .txt 文件。', 0, 0, 'contract');
    const path = `${libraryPath(kbId)}/file`;
    const form = new FormData();
    form.append('file', file, 'upload.txt');
    form.append('fileName', name);
    return requestKnowledgeDocument(path, { method: 'POST', body: form, tenantId, signal, policy }, async (response, active) => {
        const body = await readJson(response, active);
        if (response.status === 200) {
            if (!exact(body, ['success', 'data']) || body.success !== true) throw malformed();
            const row = validateDocument(body.data, kbId);
            if (row.type !== 'file' || row.title !== name || row.file_name !== name || row.file_size !== size
                || row.file_type !== ext || row.parse_status !== 'unprocessed' || row.enable_status !== 'disabled'
                || !row.can_download || !utcTime(row.created_at)) throw malformed();
            return { kind: 'committed', document: row };
        }
        if (response.status === 409 && exact(body, ['success', 'message', 'data', 'code']) && body.success === false
            && body.message === 'Duplicate file' && body.code === 'duplicate_file') {
            const row = validateDocument(body.data, kbId);
            if (row.type !== 'file' || row.file_type !== ext) throw malformed();
            return { kind: 'duplicate', document: row };
        }
        throw rejection(body, response.status, path, policy);
    });
}

/** 读取选中行的附件；不导航、不自行触发落盘。@param row 当前已校验参与下载的行。@param tenantId 验证空间。@param signal 下载尝试取消。@returns 只包含同次有效字节的 Blob；拒绝畸形头部与长度。 */
export async function downloadKnowledgeDocument(row: DocumentView, tenantId: number, signal: AbortSignal): Promise<Blob> {
    const size = row.file_size;
    const name = row.file_name;
    const ext = row.file_type;
    if (!row.can_download || !safeName(name) || !integer(size, 1, KNOWLEDGE_FILE_LIMIT)
        || (ext !== 'md' && ext !== 'txt') || fileType(name) !== ext) throw malformed();
    const path = `/api/v1/knowledge/${row.id}/download`;
    return requestKnowledgeDocument(path, { method: 'GET', tenantId, signal }, async (response, active) => {
        if (response.status !== 200) throw rejection(await readJson(response, active), response.status, path);
        // 对照持久化安全名，而非采用响应头来给文件命名。
        const encoded = encodeURIComponent(name).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
        if (response.headers.get('content-type') !== TEXT_BINARY || response.headers.get('content-length') !== String(size)
            || response.headers.get('x-content-type-options') !== 'nosniff'
            || response.headers.get('cache-control') !== 'private, no-store'
            || response.headers.get('content-disposition') !== `attachment; filename="download.${ext}"; filename*=UTF-8''${encoded}`) throw malformed();
        const bytes = await readBytes(response, size, active);
        if (bytes.byteLength !== size) throw malformed();
        return new Blob([bytes], { type: TEXT_BINARY });
    });
}
