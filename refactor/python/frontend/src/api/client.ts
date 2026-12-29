import type { ApiFailureKind, KnowledgeBasePatchFailureEvidence, KnowledgeBasePatchFailureRecord,
    KnowledgeBasePatchRequestPolicy, RefreshFlight, RequestOptions, SessionAccess, SessionSnapshot } from '../types/auth';
import type { KnowledgeDocumentRequest } from '../types/knowledge';

let sessionAccess: SessionAccess | undefined;
let refreshFlight: RefreshFlight | undefined;
const REQUEST_TIMEOUT_MS = 15000;

export class ApiError extends Error {
    /** 保存安全错误类别，绝不附带请求体或凭据。@param message 安全提示。@param status HTTP状态。@param code 应用错误码。@param kind 失败类别。 */
    constructor(message: string, public readonly status = 0, public readonly code = 0,
        public readonly kind: ApiFailureKind = 'http') {
        super(message);
        this.name = 'ApiError';
    }
}
const knowledgeBasePatchFailures = new WeakMap<ApiError, KnowledgeBasePatchFailureRecord>();
const DELETE_REFUSALS: Readonly<Record<number, Readonly<Record<number, readonly string[]>>>> = Object.freeze({
    400: Object.freeze({
        1000: Object.freeze(['Invalid knowledge base ID', 'Unsupported knowledge base query parameters']),
        1010: Object.freeze(['Authentication token is too long', 'X-Tenant-ID must be a positive integer']),
    }),
    401: Object.freeze({ 1001: Object.freeze(['Invalid or expired authentication token']) }),
    403: Object.freeze({ 1002: Object.freeze(['Current workspace or membership is unavailable',
        'Current workspace does not match authentication', 'Knowledge base deletion is not permitted']) }),
    404: Object.freeze({ 1003: Object.freeze(['knowledge base not found']) }),
    409: Object.freeze({ 1005: Object.freeze(['Knowledge base is not empty or has unsupported associations']) }),
});
const PATCH_REFUSALS: Readonly<Record<number, Readonly<Record<number, readonly string[]>>>> = Object.freeze({
    400: Object.freeze({
        1000: Object.freeze(['Invalid knowledge base ID', 'Unsupported knowledge base query parameters',
            'Content-Type must be application/json', 'Unsupported knowledge base fields', 'Invalid knowledge base request',
            'name cannot be empty', 'Knowledge base name exceeds 255 characters',
            'Knowledge base description exceeds 4000 characters', 'Knowledge base request body exceeds 1 MiB',
            'Invalid knowledge base model ID', 'Knowledge base model type does not match purpose']),
        1010: Object.freeze(['Authentication token is too long', 'X-Tenant-ID must be a positive integer']),
    }),
    401: Object.freeze({ 1001: Object.freeze(['Invalid or expired authentication token']) }),
    403: Object.freeze({ 1002: Object.freeze(['Current workspace or membership is unavailable',
        'Current workspace does not match authentication', 'Knowledge base update is not permitted']) }),
    404: Object.freeze({ 1003: Object.freeze(['knowledge base not found', 'Knowledge base model not found']) }),
});

/** 查询同一请求的真实失败记录；复制错误、篡改公开属性或错令牌均不能获得凭证。@param error 捕获错误。@param requestToken 原请求令牌。@param path 原资源路径。@param method 原写入方法，默认编辑。@returns 冻结副本或 undefined。 */
export function getKnowledgeBasePatchFailureEvidence(error: unknown, requestToken: symbol,
    path: string, method: 'PATCH' | 'DELETE' = 'PATCH'): Readonly<KnowledgeBasePatchFailureEvidence> | undefined {
    if (!(error instanceof ApiError)) return undefined;
    const record = knowledgeBasePatchFailures.get(error);
    if (!record || record.method !== method || record.requestToken !== requestToken || record.path !== path
        || error.status !== record.evidence.status || error.code !== record.evidence.code
        || error.message !== record.errorMessage || error.kind !== record.errorKind) return undefined;
    return Object.freeze({ ...record.evidence });
}
/** 将安全固定信息绑定到真实错误对象，不公开签发入口。@param error 安全错误。@param policy 本次策略。@param path 捕获路径。@param evidence 已验证的固定证据。@param method 绑定方法，默认编辑。 */
function recordKnowledgeBasePatchFailure(error: ApiError, policy: KnowledgeBasePatchRequestPolicy, path: string,
    evidence: KnowledgeBasePatchFailureEvidence, method: 'PATCH' | 'DELETE' = 'PATCH'): void {
    knowledgeBasePatchFailures.set(error, Object.freeze({ method, requestToken: policy.requestToken, path,
        evidence: Object.freeze({ ...evidence }), errorMessage: error.message, errorKind: error.kind }));
}
/** 校验本策略唯一允许的浏览器同源资源地址，不在 Node 或缺地址时猜测来源。@param path 原始请求路径。@param options 本次配置。@param expectedStatus 成功状态。@returns 捕获的绝对同源地址；失败时未派发。 */
function knowledgeBasePatchURL(path: string, options: RequestOptions, expectedStatus?: number): string {
    const policy = options.knowledgeBaseDelete || options.knowledgeBasePatch;
    if (options.knowledgeBaseDelete && options.knowledgeBasePatch
        || options.method !== (options.knowledgeBaseDelete ? 'DELETE' : 'PATCH')
        || options.knowledgeBaseDelete && options.body !== undefined
        || options.authenticated !== true || expectedStatus !== 200
        || typeof policy?.requestToken !== 'symbol' || typeof policy.onDispatch !== 'function'
        || !/^\/api\/v1\/knowledge-bases\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(path)) {
        throw new ApiError('知识库编辑请求策略不符合约定。', 0, 0, 'contract');
    }
    const origin = globalThis.location?.origin;
    if (!origin || !/^https?:$/.test(new URL(origin).protocol)) {
        throw new ApiError('无法确认知识库请求来源。', 0, 0, 'contract');
    }
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new ApiError('无法确认知识库请求来源。', 0, 0, 'contract');
    return url.href;
}
/** 成功与失败共同验证浏览器网络来源，构造的默认 Response 不具备可信来源。@param response 本次网络响应。@param expectedURL 派发前捕获地址。 */
function assertKnowledgeBasePatchSource(response: Response, expectedURL: string): void {
    if (response.type !== 'basic' || response.redirected !== false || !response.url
        || new URL(response.url).href !== expectedURL
        || response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
        throw new ApiError('知识库保存响应来源不符合约定，请先读取核对。', 0, 0, 'contract');
    }
}
/** 仅完整固定三元组信封可证明本资源业务拒绝，5xx 和畸形信封无凭证。@param value 未可信响应。@param status 实际状态。@param method 独立拒绝白名单，默认编辑。@returns 固定安全信息或 undefined。 */
function knowledgeBasePatchRefusal(value: unknown, status: number, method: 'PATCH' | 'DELETE' = 'PATCH'): KnowledgeBasePatchFailureEvidence | undefined {
    if (!isRecord(value) || Object.keys(value).length !== 2 || value.success !== false || !isRecord(value.error)
        || Object.keys(value.error).length !== 3 || !Object.hasOwn(value.error, 'code')
        || !Object.hasOwn(value.error, 'message') || !Object.hasOwn(value.error, 'details')
        || !Number.isInteger(value.error.code) || typeof value.error.message !== 'string' || value.error.details !== null) return undefined;
    const code = value.error.code as number;
    const message = value.error.message;
    const fixed = (method === 'DELETE' ? DELETE_REFUSALS : PATCH_REFUSALS)[status]?.[code]?.find(candidate => candidate === message);
    return fixed === undefined ? undefined : { phase: 'response', status, code, message: fixed };
}
/** 显式安装凭据原语，避免路由/store循环依赖。@param access 会话读写适配器。 */
export function configureSessionAccess(access: SessionAccess): void { sessionAccess = access; }

/** 按状态提供受控反馈，不把服务器意外内容或令牌呈现到页面。@param status HTTP状态。@param code 应用码。@returns 用户提示。 */
function httpMessage(status: number, code: number): string {
    if (status === 401) return '邮箱或密码不正确，或会话已失效，请重新登录。';
    if (status === 403) return '当前空间不可用或没有访问权限，请退出后联系维护者。';
    if (status === 400 && code === 1000) return '用户名或邮箱已被使用，请换一个后重试。';
    if (status === 400) return '提交内容不符合要求，请检查字段格式和密码规则。';
    if (status === 429) return '操作过于频繁，请稍后再试。';
    if (status === 503) return '认证服务暂不可用。请确认已显式初始化独立认证数据库与持久密钥，再重试。';
    if (status >= 500) return '服务暂时无法完成请求，请稍后重试。';
    return '请求未成功，请检查输入后重试。';
}
/** 发起有超时与取消清理的JSON请求；保留原错误并可严格校验成功状态。@param path 固定同源路径。@param options 请求配置。@param bearer 凭据快照。@param expectedStatus 可选的固定成功状态，不匹配抛安全合同错误。@returns 未可信JSON。 */
async function sendJson(path: string, options: RequestOptions, bearer?: string, expectedStatus?: number): Promise<unknown> {
    const policy = options.knowledgeBaseDelete || options.knowledgeBasePatch;
    const method = options.knowledgeBaseDelete ? 'DELETE' : 'PATCH';
    let dispatched = false;
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) controller.abort();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
    try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (options.body !== undefined) headers['Content-Type'] = 'application/json';
        if (bearer) headers.Authorization = `Bearer ${bearer}`;
        const expectedURL = policy ? knowledgeBasePatchURL(path, options, expectedStatus) : undefined;
        const body = options.body === undefined ? undefined : JSON.stringify(options.body);
        if (policy) {
            if (controller.signal.aborted) throw new ApiError('请求已取消。', 0, 0, 'cancelled');
            if (policy.onDispatch() !== true) throw new ApiError('保存尝试已失效。', 0, 0, 'cancelled');
            dispatched = true;
        }
        const response = await fetch(path, { method: options.method || 'GET', headers, body,
            signal: controller.signal, cache: 'no-store', credentials: 'omit', ...(policy ? { redirect: 'error' as const } : {}) });
        if (expectedURL) assertKnowledgeBasePatchSource(response, expectedURL);
        let data: unknown;
        try { data = await response.json(); }
        catch {
            if (controller.signal.aborted) throw new ApiError(timedOut ? '请求超时，请重试。' : '请求已取消。', 0, 0, timedOut ? 'timeout' : 'cancelled');
            throw new ApiError(httpMessage(response.status, 0), response.status, 0, 'contract');
        }
        if (!response.ok && policy) {
            const evidence = knowledgeBasePatchRefusal(data, response.status, method);
            if (!evidence) throw new ApiError('保存结果未确认，请先读取核对。', response.status, 0, 'contract');
            const error = new ApiError(httpMessage(evidence.status, evidence.code), evidence.status, evidence.code);
            recordKnowledgeBasePatchFailure(error, policy, path, evidence, method);
            throw error;
        }
        if (!response.ok) {
            const code = isRecord(data) && isRecord(data.error) && typeof data.error.code === 'number' ? data.error.code : 0;
            throw new ApiError(httpMessage(response.status, code), response.status, code);
        }
        if (expectedStatus !== undefined && response.status !== expectedStatus) {
            throw new ApiError('服务响应状态不符合约定，请核对后重试。', response.status, 0, 'contract');
        }
        return data;
    } catch (error) {
        if (policy && !dispatched) {
            const local = error instanceof ApiError ? error : new ApiError('保存请求尚未发送。', 0, 0, 'contract');
            recordKnowledgeBasePatchFailure(local, policy, path, { phase: 'not-dispatched', status: local.status,
                code: local.code, message: '保存请求尚未发送。' }, method);
            throw local;
        }
        if (error instanceof ApiError) throw error;
        if (controller.signal.aborted) throw new ApiError(timedOut ? '请求超时，请重试。' : '请求已取消。', 0, 0, timedOut ? 'timeout' : 'cancelled');
        throw new ApiError('无法连接服务，请检查网络后重试。', 0, 0, 'network');
    } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
    }
}
/** 同一epoch只轮换一次；旧401沿用已更新token，不消耗新刷新凭据。@param snapshot 原请求快照。@returns 刷新完成；失效时清理当前会话。 */
export async function refreshSingleFlight(snapshot: SessionSnapshot): Promise<void> {
    const access = sessionAccess;
    const current = access?.snapshot();
    if (!access || !current || current.epoch !== snapshot.epoch) throw new ApiError('会话已变更。', 0, 0, 'cancelled');
    if (current.accessToken !== snapshot.accessToken) return;
    if (refreshFlight?.epoch === snapshot.epoch) return refreshFlight.promise;
    const promise = (async (): Promise<void> => {
        try {
            const tokens = await access.refresh(current.refreshToken, current.signal);
            if (!access.install(tokens, current.epoch)) throw new ApiError('会话已变更。', 0, 0, 'cancelled');
        } catch (error) {
            if (access.snapshot()?.epoch === current.epoch) access.expire(current.epoch);
            throw error;
        }
    })();
    const flight = { epoch: snapshot.epoch, promise };
    refreshFlight = flight;
    try { await promise; }
    finally { if (refreshFlight === flight) refreshFlight = undefined; }
}
/** 执行同源请求；仅受保护GET在401时刷新重试一次，epoch变化后拒绝晚到结果。@param path 固定API路径。@param options 请求配置。@param expectedStatus 可选成功状态，首次及GET重试均校验；旧调用不受影响，POST不重发。@returns 未可信JSON；失败保留原错误和取消清理语义，状态不匹配抛contract。 */
export async function requestJson(path: string, options: RequestOptions = {}, expectedStatus?: number): Promise<unknown> {
    const initial = options.authenticated ? sessionAccess?.snapshot() : undefined;
    if (options.authenticated && !initial) {
        const error = new ApiError('请先登录。', 401, 1001);
        if (options.knowledgeBaseDelete || options.knowledgeBasePatch) recordKnowledgeBasePatchFailure(error,
            (options.knowledgeBaseDelete || options.knowledgeBasePatch)!, path,
            { phase: 'not-dispatched', status: 401, code: 1001, message: '保存请求尚未发送。' },
            options.knowledgeBaseDelete ? 'DELETE' : 'PATCH');
        throw error;
    }
    const signals = [options.signal, initial?.signal].filter((signal): signal is AbortSignal => !!signal);
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    signals.forEach(signal => { signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
    const config = { ...options, signal: controller.signal };
    try {
        let result: unknown;
        try { result = await sendJson(path, config, initial?.accessToken || options.bearer, expectedStatus); }
        catch (error) {
            if (options.knowledgeBasePatch || options.knowledgeBaseDelete) {
                if (controller.signal.aborted || !initial || sessionAccess?.snapshot()?.epoch !== initial.epoch) {
                    throw new ApiError('会话已变更或请求已取消。', 0, 0, 'cancelled');
                }
                throw error;
            }
            if (!(error instanceof ApiError) || error.status !== 401 || !initial || (options.method && options.method !== 'GET')) throw error;
            await refreshSingleFlight(initial);
            const current = sessionAccess?.snapshot();
            if (!current || current.epoch !== initial.epoch) throw new ApiError('会话已变更。', 0, 0, 'cancelled');
            try { result = await sendJson(path, config, current.accessToken, expectedStatus); }
            catch (retryError) {
                if (retryError instanceof ApiError && retryError.status === 401) sessionAccess?.expire(initial.epoch);
                throw retryError;
            }
        }
        if (controller.signal.aborted || (initial && sessionAccess?.snapshot()?.epoch !== initial.epoch)) throw new ApiError('会话已变更或请求已取消。', 0, 0, 'cancelled');
        return result;
    } finally { signals.forEach(signal => signal.removeEventListener('abort', abort)); }
}
const DOCUMENT_PATH_ID = '[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';
const DOCUMENT_LIST_PATH = new RegExp(`^/api/v1/knowledge-bases/${DOCUMENT_PATH_ID}/knowledge\\?page=[0-9]+&page_size=[0-9]+$`);
const DOCUMENT_UPLOAD_PATH = new RegExp(`^/api/v1/knowledge-bases/${DOCUMENT_PATH_ID}/knowledge/file$`);
const DOCUMENT_DOWNLOAD_PATH = new RegExp(`^/api/v1/knowledge/${DOCUMENT_PATH_ID}/download$`);

/** 专用同源传输，写请求仅派发一次；读请求仅在可信 401 后按原会话刷新一次。@param path 固定业务路径。@param options 请求和取消信息。@param consume 在有界读取中解析真实响应。@returns 当前会话下解析的结果；失败取消主体并清理计时与监听。 */
export async function requestKnowledgeDocument<T>(path: string, options: KnowledgeDocumentRequest,
    consume: (response: Response, signal: AbortSignal) => Promise<T>): Promise<T> {
    const origin = globalThis.location?.origin;
    if (!origin || !/^https?:$/.test(new URL(origin).protocol) || !Number.isSafeInteger(options.tenantId)
        || options.tenantId < 1 || !(options.method === 'POST' ? DOCUMENT_UPLOAD_PATH.test(path)
            && options.body instanceof FormData && typeof options.policy?.requestToken === 'symbol'
            && typeof options.policy.onDispatch === 'function'
            : options.method === 'GET' && (DOCUMENT_LIST_PATH.test(path) || DOCUMENT_DOWNLOAD_PATH.test(path)))) {
        throw new ApiError('文档请求不符合约定。', 0, 0, 'contract');
    }
    const expected = new URL(path, origin);
    if (expected.origin !== origin || expected.pathname + expected.search !== path) {
        throw new ApiError('无法确认文档请求来源。', 0, 0, 'contract');
    }
    const initial = sessionAccess?.snapshot();
    if (!initial) throw new ApiError('请先登录。', 401, 1001);
    const controller = new AbortController();
    const signals = [options.signal, initial.signal];
    let timedOut = false;
    /** 同步终止本次网络流。 */
    const abort = (): void => controller.abort();
    /** 完整读取前保持相同会话及有效取消域。@returns 当前快照；失效时抛出安全错误。 */
    function check(): SessionSnapshot {
        const current = sessionAccess?.snapshot();
        if (controller.signal.aborted || current?.epoch !== initial?.epoch || !current) {
            throw new ApiError(timedOut ? '文档请求超时。' : '文档请求已取消。', 0, 0, timedOut ? 'timeout' : 'cancelled');
        }
        return current;
    }
    /** 仅向已校验地址发送；来源失配时关闭流。@returns 当前浏览器网络响应。 */
    async function send(): Promise<Response> {
        const current = check();
        const headers = { Accept: 'application/json, application/octet-stream',
            Authorization: `Bearer ${current.accessToken}`, 'X-Tenant-ID': String(options.tenantId) };
        if (options.policy && options.policy.onDispatch() !== true) {
            throw new ApiError('上传尝试已失效。', 0, 0, 'cancelled');
        }
        const response = await fetch(expected.href, { method: options.method, body: options.body, headers,
            credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal });
        try {
            check();
            if (response.type !== 'basic' || response.redirected || response.url !== expected.href) {
                throw new ApiError('文档响应来源不符合约定。', 0, 0, 'contract');
            }
            return response;
        } catch (error) {
            void response.body?.cancel().catch(() => undefined);
            throw error;
        }
    }
    for (const signal of signals) {
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
    }
    const timer = setTimeout(() => { timedOut = true; abort(); }, REQUEST_TIMEOUT_MS);
    let response: Response | undefined;
    try {
        response = await send();
        check();
        if (options.method === 'GET' && response.status === 401) {
            try {
                await consume(response, controller.signal);
                throw new ApiError('认证响应不符合约定。', 0, 0, 'contract');
            } catch (error) {
                check();
                if (!(error instanceof ApiError) || error.kind !== 'http' || error.status !== 401) throw error;
            }
            await refreshSingleFlight(initial);
            check();
            response = await send();
            check();
            try {
                const result = await consume(response, controller.signal);
                check();
                return result;
            } catch (error) {
                check();
                if (error instanceof ApiError && error.kind === 'http' && error.status === 401) sessionAccess?.expire(initial.epoch);
                throw error;
            }
        }
        const result = await consume(response, controller.signal);
        check();
        return result;
    } catch (error) {
        if (controller.signal.aborted) check();
        if (error instanceof ApiError) throw error;
        throw new ApiError('无法完成文档请求。', 0, 0, 'network');
    } finally {
        clearTimeout(timer);
        for (const signal of signals) signal.removeEventListener('abort', abort);
        if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => undefined);
    }
}

/** 验证对象形状供API解包使用。@param value 未可信值。@returns 是否普通JSON对象。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}
/** 将未知错误转换为无敏感内容的界面提示。@param error 捕获错误。@returns 安全提示。 */
export function errorMessage(error: unknown): string {
    return error instanceof ApiError ? error.message : '操作未完成，请重试；若持续失败请检查浏览器存储与服务配置。';
}
