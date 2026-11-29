import { ApiError, isRecord, requestJson } from './client';
import { useSessionStore } from '../stores/session';
import type { ConnectionCheckInput, ConnectionCheckReason, ConnectionCheckResult, CreateModelInput, CredentialField,
    CredentialInput, CredentialRequestOptions, CredentialResponse, ModelView, ProviderDetailQuery, ProviderID,
    ProviderQuery, ProviderView } from '../types/models';

/** 验证对象恰好包含冻结字段，避免秘密或新能力字段被静默接受。@param value 未可信对象。@param keys 全部字段。@returns 是否精确匹配。 */
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
    return isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
/** 验证有效UTC时间，包括Go零值日期；避免日期自动溢出。@param value 时间字段。@returns 是否为有效RFC3339 UTC值。 */
function timestamp(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}
/** 验证字符串无代理/控制字符，描述仅允许换行与制表。@param value 字段。@param max 最大字符数。@param multiline 是否描述。@returns 是否可安全显示。 */
function text(value: unknown, max: number, multiline = false): value is string {
    return typeof value === 'string' && [...value].length <= max
        && !(multiline ? /[^\P{C}\n\t]/u : /\p{C}/u).test(value);
}
/** 验证地址纯格式子集；只本地解析不访问地址，也不清洗返回值。@param value 未可信地址。@returns 是否冻结格式或低权限空串。 */
function baseUrl(value: unknown): value is string {
    if (value === '') return true;
    if (typeof value !== 'string' || value.length > 2048 || /[^\x21-\x7e]|[\\\\%@?#]/.test(value)) return false;
    const match = /^https?:\/\/(\[[^\]]+\]|[^/:]+)(?::([0-9]+))?(\/.*)?$/.exec(value);
    if (!match) return false;
    const [, host = '', port, path = ''] = match;
    if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return false;
    if (path && (!/^\/[A-Za-z0-9_./~\-]*$/.test(path) || path.includes('//') || path.split('/').some(part => part === '.' || part === '..'))) return false;
    if (host.startsWith('[')) {
        try { return new URL(value).hostname.startsWith('['); } catch { return false; }
    }
    if (/^[0-9.]+$/.test(host)) return host.split('.').length === 4
        && host.split('.').every(part => /^(0|[1-9][0-9]{0,2})$/.test(part) && Number(part) <= 255);
    return host.length <= 253 && host.split('.').every(part => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part));
}
/** 验证零秘密参数投影，不推断缺失能力或默认值。@param value 未可信参数。@returns 参数是否完整有效。 */
function parameters(value: unknown): boolean {
    if (!exact(value, ['base_url', 'interface_type', 'embedding_parameters', 'parameter_size', 'provider', 'supports_vision'])) return false;
    const embedding = value.embedding_parameters;
    return baseUrl(value.base_url)
        && value.interface_type === '' && value.parameter_size === '' && providerID(value.provider) && value.supports_vision === false
        && exact(embedding, ['dimension', 'truncate_prompt_tokens', 'supports_dimension_override'])
        && embedding.dimension === 0 && embedding.truncate_prompt_tokens === 0 && embedding.supports_dimension_override === false;
}
/** 验证五厂商标识；能力矩阵只读取目录，不在客户端复刻。@param value 未可信标识。@returns 是否首期厂商。 */
function providerID(value: unknown): value is ProviderID {
    return typeof value === 'string' && ['openai', 'deepseek', 'aliyun', 'siliconflow', 'generic'].includes(value);
}
/** 验证凭据存在标志，拒绝任何秘密正文；configured不表示具体版本。@param value 凭据投影。@returns 是否严格零秘密。 */
function credentials(value: unknown): boolean {
    return exact(value, ['api_key', 'app_secret']) && exact(value.api_key, ['configured'])
        && typeof value.api_key.configured === 'boolean' && exact(value.app_secret, ['configured'])
        && value.app_secret.configured === false;
}
/** 验证模型完整DTO，不接受额外字段、错误类型或未实现能力。@param value 未可信投影。@returns 是否冻结模型响应。 */
function isModel(value: unknown): value is ModelView {
    return exact(value, ['id', 'tenant_id', 'name', 'display_name', 'type', 'source', 'description', 'parameters',
        'is_default', 'is_builtin', 'status', 'created_at', 'updated_at', 'credentials'])
        && typeof value.id === 'string' && [...value.id].length > 0 && [...value.id].length <= 64 && typeof value.tenant_id === 'number'
        && Number.isSafeInteger(value.tenant_id) && value.tenant_id > 0
        && text(value.name, 255) && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/.test(value.name)
        && text(value.display_name, 255) && value.display_name.trim() === value.display_name
        && text(value.description, 4000, true) && typeof value.type === 'string'
        && ['KnowledgeQA', 'Embedding', 'Rerank'].includes(value.type)
        && value.source === 'remote' && value.status === 'active' && value.is_default === false && value.is_builtin === false
        && timestamp(value.created_at) && timestamp(value.updated_at) && parameters(value.parameters) && credentials(value.credentials);
}
/** 构造无正文泄露的模型合同错误。@returns 调用方必须核对未知写的错误。 */
function contract(): ApiError { return new ApiError('模型服务响应不符合约定，请先核对列表。', 0, 0, 'contract'); }
/** 将传输错误转为固定模型反馈，保留状态及分类用于恢复策略。@param error 捕获错误。@param writing 是否创建。@returns 安全模型错误，不展示服务端原文。 */
function failure(error: unknown, writing: boolean): ApiError {
    if (!(error instanceof ApiError)) return new ApiError('模型请求结果未确认，请核对列表。', 0, 0, 'network');
    let message = '模型请求未成功，请检查输入后重试。';
    if (error.kind === 'contract') message = '模型服务响应不符合约定，请先核对列表。';
    else if (error.kind === 'cancelled') message = '模型请求接收已取消；这不保证服务端回滚。';
    else if (error.kind === 'network' || error.kind === 'timeout') message = writing
        ? '创建结果未确认，请先刷新列表核对，不要重复提交。' : '无法读取模型列表，请检查网络后重试。';
    else if (error.status === 401) message = '会话需要确认，请先刷新账户或重新登录。';
    else if (error.status === 403) message = '当前空间不可用或没有模型操作权限。';
    else if (error.status === 400) message = '模型内容或容量不符合要求；请检查字段、地址及全库1000/空间100条限制。';
    else if (error.status === 503) message = '模型暂不可用：可能存在不支持的历史配置、容量超限或存储未就绪；这不表示空列表。';
    else if (error.status >= 500) message = '模型存储或服务处理失败，请稍后核对列表，不要重复创建。';
    return new ApiError(message, error.status, error.code, error.kind);
}
/** 仅接受真实200的完整当前空间列表；畸形、重复标识或失败不会转换为空列表。@param signal 取消信号。@returns 严格校验的列表，失败抛安全错误并由请求层清理资源。 */
export async function fetchModels(signal?: AbortSignal): Promise<ModelView[]> {
    try {
        const value = await requestJson('/api/v1/models', { authenticated: true, signal }, 200);
        if (!exact(value, ['success', 'data']) || value.success !== true || !Array.isArray(value.data)
            || value.data.length > 100 || !value.data.every(isModel) || new Set(value.data.map(item => item.id)).size !== value.data.length) throw contract();
        return value.data;
    } catch (error) { throw failure(error, false); }
}
/** 单次发送白名单输入，仅真实201及合法DTO确认保存；不重发POST，失败保留未知写核对语义。@param input 表单输入。@param signal 取消接收不代表回滚。@returns 已确认投影；失败抛安全模型错误。 */
export async function createModel(input: CreateModelInput, signal?: AbortSignal): Promise<ModelView> {
    try {
        const body = { name: input.name, display_name: input.display_name ?? '', description: input.description ?? '',
            type: input.type, source: input.source, parameters: { base_url: input.parameters.base_url,
                provider: input.parameters.provider ?? 'generic',
                ...(input.parameters.api_key === undefined ? {} : { api_key: input.parameters.api_key }) } };
        // 请求发出即释放调用栈上的草稿引用；不把秘密送入查询或重试队列。
        const pending = requestJson('/api/v1/models/save', { method: 'POST', body, authenticated: true, signal }, 201);
        delete body.parameters.api_key;
        input = { ...input, parameters: { base_url: input.parameters.base_url, provider: input.parameters.provider } };
        const value = await pending;
        if (!exact(value, ['success', 'data']) || value.success !== true || !isModel(value.data)) throw contract();
        return value.data;
    } catch (error) { throw failure(error, true); }
}

/** 验证无未知字段的厂商DTO；能力/地址只来自目录。@param value 未可信目录项。@returns 是否冻结目录项。 */
function isProvider(value: unknown): value is ProviderView {
    const required = ['value', 'label', 'description', 'api', 'auth', 'requiresAuth', 'defaultUrls', 'modelTypes',
        'thinking', 'order', 'extraFields', 'credentialLabels', 'models'];
    const optional = ['labels', 'descriptions', 'website'];
    if (!isRecord(value) || !required.every(key => Object.hasOwn(value, key))
        || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) return false;
    return providerID(value.value) && text(value.label, 255) && value.label.length > 0
        && text(value.description, 4000, true) && value.api === 'openai-completions' && value.auth === 'bearer'
        && typeof value.requiresAuth === 'boolean' && value.requiresAuth === (value.value !== 'generic')
        && Array.isArray(value.modelTypes) && value.modelTypes.length > 0 && value.modelTypes.length <= 3
        && value.modelTypes.every(item => ['KnowledgeQA', 'Embedding', 'Rerank'].includes(item))
        && new Set(value.modelTypes).size === value.modelTypes.length
        && (value.defaultUrls === null || (isRecord(value.defaultUrls) && Object.entries(value.defaultUrls)
            .every(([key, url]) => (value.modelTypes as unknown[]).includes(key) && baseUrl(url))))
        && exact(value.thinking, ['format', 'levels']) && value.thinking.format === ''
        && Array.isArray(value.thinking.levels) && value.thinking.levels.length === 0
        && typeof value.order === 'number' && Number.isSafeInteger(value.order)
        && ['extraFields', 'credentialLabels', 'models'].every(key => Array.isArray(value[key]) && value[key].length === 0)
        && ['labels', 'descriptions'].every(key => !Object.hasOwn(value, key) || (isRecord(value[key])
            && Object.entries(value[key]).every(([locale, label]) => text(locale, 32) && text(label, 4000, true))))
        && (!Object.hasOwn(value, 'website') || (text(value.website, 2048) && /^https:\/\//.test(value.website)));
}
/** 仅白名单查询参数进入目录URL，不接受秘密或任意额外参数。@param query 目录过滤。@returns 编码查询串。 */
function providerQuery(query: ProviderDetailQuery): string {
    const params = new URLSearchParams();
    if (query.model_type !== undefined) params.set('model_type', query.model_type);
    if (query.keyword !== undefined) params.set('keyword', query.keyword);
    return params.size ? `?${params}` : '';
}
/** 读取真实200目录，失败绝不伪造空列表或本地矩阵。@param query 用途过滤。@param signal 取消信号。@returns 严格目录，失败抛安全错误。 */
export async function fetchProviders(query: ProviderQuery = {}, signal?: AbortSignal): Promise<ProviderView[]> {
    try {
        const value = await requestJson(`/api/v1/models/providers${providerQuery({ model_type: query.model_type })}`,
            { authenticated: true, signal }, 200);
        if (!exact(value, ['success', 'data']) || value.success !== true || !Array.isArray(value.data)
            || value.data.length > 5 || !value.data.every(isProvider)
            || new Set(value.data.map(item => item.value)).size !== value.data.length
            || (query.model_type === undefined && value.data.length !== 5)
            || (query.model_type !== undefined && value.data.some(item => !item.modelTypes.includes(query.model_type!)))) throw contract();
        return value.data;
    } catch (error) { throw failure(error, false); }
}
/** 读取单厂商真实200目录，不请求上游。@param provider 厂商标识。@param query 静态过滤。@param signal 取消信号。@returns 冻结目录，失败抛安全错误。 */
export async function fetchProvider(provider: ProviderID, query: ProviderDetailQuery = {}, signal?: AbortSignal): Promise<ProviderView> {
    try {
        if (!providerID(provider)) throw contract();
        const value = await requestJson(`/api/v1/models/providers/${provider}${providerQuery(query)}`,
            { authenticated: true, signal }, 200);
        if (!exact(value, ['success', 'data']) || value.success !== true || !isProvider(value.data)
            || value.data.value !== provider || (query.model_type !== undefined && !value.data.modelTypes.includes(query.model_type))) throw contract();
        return value.data;
    } catch (error) { throw failure(error, false); }
}
/** 将reason映射成本地固定提示，绝不显示远端正文。@param reason 已校验原因。@returns 安全反馈。 */
function checkMessage(reason: ConnectionCheckReason): string {
    const messages = { ok: '连接检测成功。', auth_failed: '密钥认证失败，请重新配置。', permission_denied: '厂商拒绝访问，请检查权限。',
        model_or_protocol_unsupported: '模型或协议不在当前支持范围。', timeout: '连接检测超时。', rate_limited: '厂商限流，请稍后再试。',
        upstream_unavailable: '厂商服务暂不可用。', invalid_response: '厂商响应不符合协议。' };
    return messages[reason];
}
/** 手动单次检测，严格三路径/camelCase；不创建模型、不重试。@param input 当前草稿或匹配modelId。@param signal 取消接收。@returns 真实200安全结果；失败抛固定错误，秘密引用及时丢弃。 */
export async function checkModel(input: ConnectionCheckInput, signal?: AbortSignal): Promise<ConnectionCheckResult> {
    const paths = { KnowledgeQA: '/api/v1/initialization/remote/check', Embedding: '/api/v1/initialization/embedding/test',
        Rerank: '/api/v1/initialization/rerank/check' };
    const modelType = input.type;
    try {
        if (!Object.hasOwn(paths, modelType)) throw contract();
        const body = { source: input.source ?? 'remote', modelName: input.modelName, baseUrl: input.baseUrl,
            provider: input.provider ?? 'generic', ...(input.apiKey === undefined ? {} : { apiKey: input.apiKey }),
            ...(input.modelId === undefined ? {} : { modelId: input.modelId }) };
        const pending = requestJson(paths[modelType], { method: 'POST', body, authenticated: true, signal }, 200);
        delete body.apiKey;
        input = { type: modelType, modelName: '', baseUrl: '' };
        const value = await pending;
        const keys = ['available', 'message', 'reason', ...(modelType === 'Embedding' ? ['dimension'] : [])];
        if (!exact(value, ['success', 'data']) || value.success !== true || !exact(value.data, keys)) throw contract();
        const data = value.data;
        const reasons: ConnectionCheckReason[] = ['ok', 'auth_failed', 'permission_denied', 'model_or_protocol_unsupported',
            'timeout', 'rate_limited', 'upstream_unavailable', 'invalid_response'];
        if (typeof data.available !== 'boolean' || typeof data.reason !== 'string' || !reasons.some(reason => reason === data.reason)
            || !text(data.message, 1000) || data.available !== (data.reason === 'ok')
            || (modelType === 'Embedding' && (typeof data.dimension !== 'number' || !Number.isSafeInteger(data.dimension)
                || (data.available ? data.dimension < 1 || data.dimension > 65536 : data.dimension !== 0)))) throw contract();
        const reason = data.reason as ConnectionCheckReason;
        return { available: data.available, reason, message: checkMessage(reason),
            ...(modelType === 'Embedding' ? { dimension: data.dimension as number } : {}) };
    } catch (error) { throw failure(error, false); }
}
/** 校验单资源标识，避免URL注入。@param modelId 模型标识。@returns 编码路径片段。 */
function modelPath(modelId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(modelId)) throw new ApiError('模型标识不符合要求。', 400, 1000);
    return encodeURIComponent(modelId);
}
/** 白名单凭据写传输；共享客户端仅GET/POST且不支持空204，故在此保持同样会话/超时/取消边界，不重发写操作。@param path 固定同源路径。@param options 白名单写配置。@returns 已校验状态的未知JSON或空值；失败仅固定错误，finally清理监听器与秘密引用。 */
async function credentialRequest(path: string, options: CredentialRequestOptions): Promise<unknown> {
    const store = useSessionStore();
    const snapshot = store.snapshot();
    if (!snapshot) throw new ApiError('请先登录。', 401, 1001);
    const controller = new AbortController();
    const signals = [snapshot.signal, options.signal].filter((signal): signal is AbortSignal => !!signal);
    const abort = (): void => controller.abort();
    signals.forEach(signal => { signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; abort(); }, 15000);
    const owns = (): boolean => !controller.signal.aborted && store.snapshot()?.epoch === snapshot.epoch;
    try {
        const pending = fetch(path, { method: options.method, headers: { Accept: 'application/json',
            Authorization: `Bearer ${snapshot.accessToken}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
            body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: controller.signal,
            cache: 'no-store', credentials: 'omit' });
        options.body = undefined;
        const response = await pending;
        if (!owns()) throw new ApiError('请求归属已变更。', 0, 0, 'cancelled');
        const expected = options.method === 'PUT' ? 200 : 204;
        if (!response.ok) throw new ApiError('凭据请求未成功。', response.status, 0, 'http');
        if (response.status !== expected) throw contract();
        if (expected === 204) {
            const body = await response.text();
            if (!owns()) throw new ApiError('请求归属已变更。', 0, 0, 'cancelled');
            if (body !== '') throw contract();
            return undefined;
        }
        const value: unknown = await response.json();
        if (!owns()) throw new ApiError('请求归属已变更。', 0, 0, 'cancelled');
        return value;
    } catch (error) {
        if (controller.signal.aborted) throw new ApiError('凭据结果未确认。', 0, 0, timedOut ? 'timeout' : 'cancelled');
        if (error instanceof ApiError) throw error;
        throw new ApiError('凭据结果未确认，请核对后重新录入。', 0, 0, 'network');
    } finally {
        options.body = undefined;
        clearTimeout(timer);
        signals.forEach(signal => signal.removeEventListener('abort', abort));
    }
}
/** 单发替换/清除/查询凭据；缺省字段保留，空串清除，不返回秘密。@param modelId 模型标识。@param input patch白名单。@param signal 取消接收。@returns 真实200配置状态；失败保留未知写语义。 */
export async function putModelCredentials(modelId: string, input: CredentialInput, signal?: AbortSignal): Promise<CredentialResponse> {
    try {
        const body: CredentialInput = { ...(input.api_key === undefined ? {} : { api_key: input.api_key }),
            ...(input.app_secret === undefined ? {} : { app_secret: input.app_secret }) };
        const pending = credentialRequest(`/api/v1/models/${modelPath(modelId)}/credentials`, { method: 'PUT', body, signal });
        delete body.api_key;
        delete body.app_secret;
        input = {};
        const value = await pending;
        if (!exact(value, ['success', 'data']) || value.success !== true || !exact(value.data, ['fields'])
            || !credentials(value.data.fields)) throw contract();
        return value.data as unknown as CredentialResponse;
    } catch (error) { throw failure(error, true); }
}
/** 单发幂等删除，严格空体204；不重试、不出网。@param modelId 模型标识。@param field 冻结字段。@param signal 取消接收。@returns 确认完成，否则抛安全未知结果错误。 */
export async function clearModelCredential(modelId: string, field: CredentialField = 'api_key', signal?: AbortSignal): Promise<void> {
    try {
        if (!['api_key', 'app_secret'].includes(field)) throw contract();
        await credentialRequest(`/api/v1/models/${modelPath(modelId)}/credentials/${field}`, { method: 'DELETE', signal });
    } catch (error) { throw failure(error, true); }
}
