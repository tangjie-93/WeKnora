import { ApiError, getKnowledgeBasePatchFailureEvidence, isRecord, requestJson } from './client';
import type { KnowledgeBasePatchFailureEvidence } from '../types/auth';
import type { CreateKnowledgeBaseInput, KnowledgeBaseCreator, KnowledgeBaseDetailView, KnowledgeBaseView,
    KnowledgeBasePatchMappedFailure, PatchKnowledgeBaseInput } from '../types/knowledge-bases';

/** 检查非负安全整数，避免错误计数或非有限数字进入界面。@param value 未可信字段。@returns 是否有效计数。 */
function isCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
/** 检查带时区的 RFC3339 时间。@param value 未可信字段。@returns 是否有效时间。 */
function isTimestamp(value: unknown): value is string {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
        && Number.isFinite(Date.parse(value));
}
/** 校验一组配置字段类型，不使用未检查的对象断言。@param value 配置对象。@param keys 字段集合。@param kind 预期类型。@returns 字段是否全部有效。 */
function hasFields(value: unknown, keys: string[], kind: 'string' | 'boolean'): boolean {
    return isRecord(value) && keys.every(key => typeof value[key] === kind);
}
/** 校验冻结响应中的配置结构，损坏配置不能被转换成空模型或默认值。@param value 响应对象。@returns 是否符合本轮配置合同。 */
function hasConfigurations(value: Record<string, unknown>): boolean {
    const chunking = value.chunking_config;
    return isRecord(chunking) && isCount(chunking.chunk_size) && isCount(chunking.chunk_overlap)
        && (chunking.separators === null || (Array.isArray(chunking.separators) && chunking.separators.every(item => typeof item === 'string')))
        && hasFields(value.image_processing_config, ['model_id'], 'string')
        && hasFields(value.vlm_config, ['model_id', 'model_name', 'base_url', 'api_key', 'interface_type'], 'string')
        && hasFields(value.vlm_config, ['enabled'], 'boolean')
        && hasFields(value.asr_config, ['model_id', 'language'], 'string') && hasFields(value.asr_config, ['enabled'], 'boolean')
        && (value.storage_provider_config === null || hasFields(value.storage_provider_config, ['provider'], 'string'))
        && hasFields(value.storage_config, ['secret_id', 'secret_key', 'region', 'bucket_name', 'app_id', 'path_prefix', 'provider'], 'string')
        && hasFields(value.indexing_strategy, ['vector_enabled', 'keyword_enabled', 'wiki_enabled', 'graph_enabled'], 'boolean')
        && hasFields(value.capabilities, ['vector', 'keyword', 'wiki', 'graph', 'faq'], 'boolean')
        && ['extract_config', 'faq_config', 'question_generation_config', 'auto_tag_config', 'wiki_config', 'profile_config'].every(key => value[key] === null);
}
/** 验证空串或完整模型标识，不接受末尾换行。@param value 未可信标识。@returns 是否合法。 */
function isModelID(value: unknown): value is string {
    return typeof value === 'string' && (value === '' || /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(value) && !/\s/.test(value));
}
/** 校验精确绑定及用途、状态、顶层标识的一致性，拒绝秘密扩展字段。@param value 绑定对象。@param id 顶层标识。@param purpose 用途。@returns 是否安全。 */
function isBinding(value: unknown, id: unknown, purpose: string): boolean {
    if (!isModelID(id) || !isRecord(value) || Object.keys(value).length !== 3
        || !['configured', 'status', 'model'].every(key => Object.hasOwn(value, key))) return false;
    if (!id) return value.configured === false && value.status === 'unconfigured' && value.model === null;
    if (value.configured !== true) return false;
    if (value.status === 'unavailable') return value.model === null;
    const model = value.model;
    return value.status === 'configured_unchecked' && isRecord(model) && Object.keys(model).length === 5
        && ['id', 'name', 'display_name', 'type', 'status'].every(key => Object.hasOwn(model, key))
        && model.id === id && model.type === purpose && model.status === 'active'
        && typeof model.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/.test(model.name)
        && !/\p{C}/u.test(model.name) && typeof model.display_name === 'string'
        && [...model.display_name].length <= 255 && !/\p{C}/u.test(model.display_name)
        && model.display_name.trim() === model.display_name;
}
/** 验证知识库关键字段及全部公开配置；不接受缺失数组、标识、计数或时间。@param value 未可信 JSON。@returns 是否为冻结的知识库投影。 */
function isKnowledgeBase(value: unknown): value is KnowledgeBaseView {
    const required = ['id', 'name', 'type', 'description', 'tenant_id', 'creator_id', 'is_temporary', 'created_at',
        'updated_at', 'deleted_at', 'chunking_config', 'image_processing_config', 'embedding_model_id', 'summary_model_id',
        'model_bindings', 'vlm_config', 'asr_config', 'storage_provider_config', 'storage_config', 'indexing_strategy',
        'extract_config', 'faq_config', 'question_generation_config', 'auto_tag_config', 'wiki_config', 'profile_config',
        'knowledge_count', 'chunk_count', 'is_processing', 'processing_count', 'share_count', 'is_pinned', 'pinned_at',
        'capabilities', 'vector_store_source', 'vector_store_status'];
    const optional = ['vector_store_id', 'storage_backend_id', 'creator_name'];
    return isRecord(value) && required.every(key => Object.hasOwn(value, key))
        && Object.keys(value).every(key => required.includes(key) || optional.includes(key)) && typeof value.id === 'string' && /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i.test(value.id)
        && typeof value.name === 'string' && value.name.length > 0 && typeof value.description === 'string'
        && value.type === 'document' && isCount(value.tenant_id) && value.tenant_id > 0 && typeof value.creator_id === 'string'
        && value.is_temporary === false && value.deleted_at === null && isTimestamp(value.created_at) && isTimestamp(value.updated_at)
        && isRecord(value.model_bindings) && Object.keys(value.model_bindings).length === 2
        && isBinding(value.model_bindings.embedding, value.embedding_model_id, 'Embedding')
        && isBinding(value.model_bindings.summary, value.summary_model_id, 'KnowledgeQA') && hasConfigurations(value)
        && ['knowledge_count', 'chunk_count', 'processing_count', 'share_count'].every(key => isCount(value[key]))
        && typeof value.is_processing === 'boolean' && typeof value.is_pinned === 'boolean'
        && (value.pinned_at === null || isTimestamp(value.pinned_at))
        && ['vector_store_id', 'storage_backend_id'].every(key => !(key in value) || (typeof value[key] === 'string' && value[key].length > 0))
        && (!('creator_name' in value) || typeof value.creator_name === 'string')
        && value.vector_store_source === 'unavailable' && value.vector_store_status === 'unavailable';
}
/** 产生业务专属合同错误，不使用认证页面文案。@returns 安全错误；创建时由调用方按结果未确认处理。 */
function contractFailure(): ApiError {
    return new ApiError('知识库服务响应格式不正确，请刷新列表核对后再操作。', 0, 0, 'contract');
}
/** 将请求错误映射为知识库上下文；不展示原始响应或认证字段提示。@param error 捕获错误。@param writing 是否非幂等创建。@returns 安全业务错误。 */
function knowledgeBaseFailure(error: unknown, writing: boolean): ApiError {
    if (!(error instanceof ApiError)) return new ApiError('知识库请求结果未确认，请先刷新列表核对。', 0, 0, 'network');
    let message = '知识库请求未成功，请检查输入后重试。';
    if (error.kind === 'contract') message = '知识库服务响应格式不正确，请刷新列表核对后再操作。';
    else if (error.kind === 'cancelled') message = '知识库请求已取消；取消接收不保证撤销服务端创建。';
    else if (error.kind === 'network' || error.kind === 'timeout') message = writing
        ? '创建结果未确认，请先刷新列表核对，不要直接重复提交。' : '无法读取知识库，请检查网络后重试列表。';
    else if (error.status === 401) message = writing
        ? '会话需要确认，请先刷新列表确认会话，再重新提交。' : '会话已失效，请重新登录后读取知识库。';
    else if (error.status === 403) message = '当前空间不可用或没有知识库操作权限，请刷新账户或退出后联系维护者。';
    else if (error.status === 400 && error.code === 1010) message = '知识库请求的认证信息不符合要求，请退出后重新登录。';
    else if (error.status === 400) message = '知识库提交内容、存储配置或容量不符合要求；请检查名称、描述及本空间 100 条容量限制。';
    else if (error.status === 503) message = '知识库暂不可用：请检查业务存储、100 条容量或已有配置是否超出当前支持范围。';
    else if (error.status >= 500) message = '知识库存储或服务处理失败，请稍后刷新列表核对；不要直接重复创建。';
    return new ApiError(message, error.status, error.code, error.kind);
}
/** 读取当前空间真实列表；失败抛业务错误，绝不把畸形或失败响应当作空数组。@param creator 创建者筛选。@param signal 取消信号。@returns 已校验列表；取消时释放底层请求资源。 */
export async function fetchKnowledgeBases(creator: KnowledgeBaseCreator, signal?: AbortSignal): Promise<KnowledgeBaseView[]> {
    try {
        const value = await requestJson(`/api/v1/knowledge-bases?creator=${encodeURIComponent(creator)}`, { authenticated: true, signal });
        if (!isRecord(value) || value.success !== true || !Array.isArray(value.data) || value.data.length > 100 || !value.data.every(isKnowledgeBase)) throw contractFailure();
        return value.data;
    } catch (error) { throw knowledgeBaseFailure(error, false); }
}
/** 仅发送一次非幂等创建；不自动刷新重发 POST。@param input 白名单输入。@param signal 取消接收信号，不代表服务端回滚。@returns 已确认的服务端投影；失败抛安全错误并由 Hook 决定核对恢复。 */
export async function createKnowledgeBase(input: CreateKnowledgeBaseInput, signal?: AbortSignal): Promise<KnowledgeBaseView> {
    try {
        const value = await requestJson('/api/v1/knowledge-bases/create', { method: 'POST', body: input, authenticated: true, signal });
        if (!isRecord(value) || value.success !== true || !isKnowledgeBase(value.data)) throw contractFailure();
        return value.data;
    } catch (error) { throw knowledgeBaseFailure(error, true); }
}

/** 核对配置的完整键和冻结值，拒绝带秘密或超出当前子集的扩展。@param value 未可信配置。@param expected 完整安全配置。@returns 是否精确符合公开子集。 */
function matchesDetailConfig(value: unknown, expected: Record<string, unknown>): boolean {
    if (!isRecord(value) || Object.keys(value).length !== Object.keys(expected).length) return false;
    /** 检查每个必需配置键的安全值。@param key 配置键。@returns 是否存在且等于冻结值。 */
    return Object.keys(expected).every(key => Object.hasOwn(value, key) && value[key] === expected[key]);
}
/** 校验详情独立的配置子集和统计关系，不收紧旧列表或创建适配。@param value 未可信详情。@param id 请求原始标识。@returns 是否为安全且归属该资源的详情。 */
function isKnowledgeBaseDetail(value: unknown, id: string): value is KnowledgeBaseDetailView {
    if (!isKnowledgeBase(value) || value.id !== id || value.processing_count > value.knowledge_count
        || value.is_processing !== (value.processing_count > 0)) return false;
    const providers = ['', 'local', 'minio', 'cos', 'tos', 's3', 'oss', 'ks3', 'obs'];
    return value.created_at.endsWith('Z') && value.updated_at.endsWith('Z')
        && (value.pinned_at === null || value.pinned_at.endsWith('Z'))
        && !('vector_store_id' in value) && (!('creator_name' in value) || !!value.creator_name)
        && matchesDetailConfig(value.chunking_config, { chunk_size: 0, chunk_overlap: 0, separators: null })
        && matchesDetailConfig(value.image_processing_config, { model_id: '' })
        && matchesDetailConfig(value.vlm_config, { enabled: false, model_id: '', model_name: '', base_url: '', api_key: '', interface_type: '' })
        && matchesDetailConfig(value.asr_config, { enabled: false, model_id: '', language: '' })
        && providers.includes(value.storage_config.provider)
        && matchesDetailConfig(value.storage_config, { secret_id: '', secret_key: '', region: '', bucket_name: '',
            app_id: '', path_prefix: '', provider: value.storage_config.provider })
        && (value.storage_provider_config === null || (providers.includes(value.storage_provider_config.provider)
            && matchesDetailConfig(value.storage_provider_config, { provider: value.storage_provider_config.provider })))
        && matchesDetailConfig(value.indexing_strategy, { vector_enabled: true, keyword_enabled: true, wiki_enabled: false, graph_enabled: false })
        && matchesDetailConfig(value.capabilities, { vector: true, keyword: true, wiki: false, graph: false, faq: false });
}
/** 转换详情读取错误并保留诊断属性；不展示原始服务器消息、容量或创建指导。@param error 捕获错误。@returns 安全的详情读取错误。 */
function detailFailure(error: unknown): ApiError {
    if (!(error instanceof ApiError)) return new ApiError('知识库详情读取失败，请稍后重试。', 0, 0, 'network');
    let message = '知识库详情读取失败，请稍后重试。';
    if (error.kind === 'contract') message = '知识库详情响应不符合约定，请重试读取。';
    else if (error.kind === 'cancelled') message = '知识库详情读取已取消。';
    else if (error.kind === 'network' || error.kind === 'timeout') message = '无法读取知识库详情，请检查网络后重试。';
    else if (error.status === 404 && error.code === 1003) message = '知识库不存在或当前空间不可访问';
    else if (error.status === 400 && error.code === 1010) message = '读取认证信息不符合要求，请重新登录后重试。';
    else if (error.status === 400) message = '知识库地址或读取参数不正确，请返回列表重新进入。';
    else if (error.status === 401) message = '会话已失效，请重新登录后读取知识库详情。';
    else if (error.status === 403) message = '当前账户或空间没有读取权限，请刷新账户或联系维护者。';
    return new ApiError(message, error.status, error.code, error.kind);
}
/** 独立读取真实详情，只接受 HTTP 200 和严格安全单对象；失败抛读取专属错误，取消由共享客户端清理。@param id 不裁剪或转换的完整 UUID。@param signal 可选取消信号。@returns 经资源、配置和统计校验的详情；租户由 Hook 再核对。 */
export async function fetchKnowledgeBaseDetail(id: string, signal?: AbortSignal): Promise<KnowledgeBaseDetailView> {
    try {
        if (id.length !== 36 || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id)) {
            throw new ApiError('知识库地址不正确。', 400, 1000);
        }
        const value = await requestJson(`/api/v1/knowledge-bases/${encodeURIComponent(id)}`, { authenticated: true, signal }, 200);
        if (!isRecord(value) || value.success !== true || !isKnowledgeBaseDetail(value.data, id)) {
            throw new ApiError('知识库详情响应不符合约定。', 0, 0, 'contract');
        }
        return value.data;
    } catch (error) { throw detailFailure(error); }
}

const mappedPatchFailures = new WeakMap<ApiError, KnowledgeBasePatchMappedFailure>();
/** 校验编辑层真实记录及未被改动的安全错误属性；复制对象和公开码不构成证据。@param error 捕获错误。@param requestToken 当前尝试。@returns 匹配的只读记录。 */
function mappedPatchFailure(error: unknown, requestToken: symbol): KnowledgeBasePatchMappedFailure | undefined {
    if (!(error instanceof ApiError)) return undefined;
    const record = mappedPatchFailures.get(error);
    return record?.requestToken === requestToken && error.status === record.evidence.status
        && error.code === record.evidence.code && error.message === record.errorMessage
        && error.kind === record.errorKind ? record : undefined;
}
/** 仅同一请求私有响应记录可证明明确拒绝，公开 kind/status/code 不足以放行。@param error 编辑错误。@param requestToken 当前尝试令牌。@returns 是否持真实拒绝证据。 */
export function isKnowledgeBasePatchRejection(error: unknown, requestToken: symbol): error is ApiError {
    return mappedPatchFailure(error, requestToken)?.evidence.phase === 'response';
}
/** 仅私有响应凭证可识别模型选择拒绝，不把主体404当作可重选。@param error 当前错误。@param requestToken 当次令牌。@returns 是否允许保留草稿重选。 */
export function isKnowledgeBaseModelSelectionRejection(error: unknown, requestToken: symbol): boolean {
    const evidence = mappedPatchFailure(error, requestToken)?.evidence;
    return evidence?.phase === 'response' && ['Invalid knowledge base model ID',
        'Knowledge base model type does not match purpose', 'Knowledge base model not found'].includes(evidence.message);
}
/** 独立识别本地预检或公共客户端未派发失败，不冒称服务器拒绝。@param error 编辑错误。@param requestToken 当前尝试令牌。@returns 是否证明未派发。 */
export function isKnowledgeBasePatchNotDispatched(error: unknown, requestToken: symbol): boolean {
    return mappedPatchFailure(error, requestToken)?.evidence.phase === 'not-dispatched';
}
/** 转换编辑错误且保留状态、应用码和类别；仅输出固定文案，不混用创建容量提示。@param error 捕获的请求错误。@returns 安全编辑错误，未知写由调用方先读取核对。 */
function patchFailure(error: unknown, requestToken: symbol, path: string,
    localEvidence?: Readonly<KnowledgeBasePatchFailureEvidence>): ApiError {
    if (!(error instanceof ApiError)) return new ApiError('保存结果未确认，请先读取核对，不要重复提交。', 0, 0, 'network');
    const evidence = localEvidence || getKnowledgeBasePatchFailureEvidence(error, requestToken, path);
    let message = '保存结果未确认，请先读取核对，不要重复提交。';
    if (evidence?.phase === 'not-dispatched') message = '保存请求尚未发送，请检查输入和当前会话后重试。';
    else if (evidence?.phase === 'response') {
        if (error.status === 400) message = error.code === 1010
            ? '未保存：认证信息不符合要求，请重新登录。' : '未保存：请检查名称、描述或资源地址。';
        else if (error.status === 401) message = '未保存：请先恢复会话并重新核对账户，不能直接重提。';
        else if (error.status === 403) message = '未保存：当前账户没有编辑权限，请先刷新账户与权限。';
        else message = '未保存：知识库不存在或当前空间不可访问，请返回列表。';
    }
    if (evidence?.phase === 'response' && ['Invalid knowledge base model ID',
        'Knowledge base model type does not match purpose', 'Knowledge base model not found'].includes(evidence.message)) {
        message = '未保存：所选模型不存在、不可访问或用途不匹配，请重新选择或清空关联。';
    }
    const mapped = new ApiError(message, error.status, error.code, error.kind);
    if (evidence) mappedPatchFailures.set(mapped, Object.freeze({ requestToken, path,
        evidence: Object.freeze({ ...evidence }), errorMessage: mapped.message, errorKind: mapped.kind }));
    return mapped;
}
/** 单次发送基础字段 PATCH，复用通用超时及取消语义，绝不刷新重发写请求。@param id 原始完整 UUID。@param input 仅允许名称和描述。@param signal 取消接收而非回滚。@param requestToken 当前尝试唯一令牌。@param onDispatch 公共客户端唯一 fetch 前同步核对并标记派发。@returns 实际 200 且严格安全的详情；失败抛保留诊断属性的编辑错误。 */
export async function patchKnowledgeBase(id: string, input: PatchKnowledgeBaseInput, signal: AbortSignal | undefined,
    requestToken: symbol, onDispatch: () => boolean): Promise<KnowledgeBaseDetailView> {
    const path = `/api/v1/knowledge-bases/${id}`;
    try {
        if (id.length !== 36 || !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id)
            || !isRecord(input) || Object.keys(input).some(key => !['name', 'description', 'embedding_model_id', 'summary_model_id'].includes(key) || typeof input[key] !== 'string'
                || ['embedding_model_id', 'summary_model_id'].includes(key) && !isModelID(input[key]))) {
            const error = new ApiError('知识库编辑输入不符合约定。', 400, 1000);
            throw patchFailure(error, requestToken, path,
                { phase: 'not-dispatched', status: 400, code: 1000, message: '保存请求尚未发送。' });
        }
        const value = await requestJson(path,
            { method: 'PATCH', body: input, authenticated: true, signal, knowledgeBasePatch: { requestToken, onDispatch } }, 200);
        if (!isRecord(value) || value.success !== true || !isKnowledgeBaseDetail(value.data, id)) {
            throw new ApiError('知识库保存响应不符合约定。', 0, 0, 'contract');
        }
        return value.data;
    } catch (error) {
        if (mappedPatchFailure(error, requestToken)?.path === path) throw error;
        throw patchFailure(error, requestToken, path);
    }
}

/** 单次发送无正文删除；仅精确成功合同返回，其他结果原样保留私有证据且绝不重试。@param id 完整资源标识。@param signal 取消接收不保证回滚。@param requestToken 当次令牌。@param onDispatch 唯一 fetch 前同步核验。@returns 已确认成功；未知响应抛安全合同错误。 */
export async function deleteKnowledgeBase(id: string, signal: AbortSignal, requestToken: symbol,
    onDispatch: () => boolean): Promise<void> {
    const value = await requestJson(`/api/v1/knowledge-bases/${id}`, { method: 'DELETE', authenticated: true,
        signal, knowledgeBaseDelete: { requestToken, onDispatch } }, 200);
    if (!isRecord(value) || Object.keys(value).length !== 2 || value.success !== true
        || value.message !== 'Knowledge base deleted successfully') {
        throw new ApiError('删除结果未确认，请只读核对，不要重复删除。', 0, 0, 'contract');
    }
}
/** 删除失败只采用同方法、路径和尝试的私有证据，不依赖公开状态码。@param error 原错误。@param id 原资源。@param token 当次令牌。@returns 可信拒绝或未派发凭证。 */
export function knowledgeBaseDeleteFailureEvidence(error: unknown, id: string,
    token: symbol): Readonly<KnowledgeBasePatchFailureEvidence> | undefined {
    return getKnowledgeBasePatchFailureEvidence(error, token, `/api/v1/knowledge-bases/${id}`, 'DELETE');
}
