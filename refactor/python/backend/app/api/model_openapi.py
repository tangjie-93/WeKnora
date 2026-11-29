"""Incremental Chinese model documentation preserving auth and knowledge contracts."""

from copy import deepcopy

from app.api.schemas.models import (
    CheckResponse,
    CreateModelRequest,
    CredentialsPutRequest,
    CredentialsResponse,
    EmbeddingCheckResponse,
    ModelErrorResponse,
    ModelListSuccess,
    ModelSuccess,
    ProviderListResponse,
    ProviderResponse,
    TestModelRequest,
)
from app.domain.models import MODEL_CHECK_PATHS, MODEL_PATH, MODEL_PROVIDERS_PATH, MODEL_SAVE_PATH

ERRORS = {
    "400": [(1000, "Invalid model request"), (1000, "Content-Type must be application/json"),
            (1000, "Unsupported model query parameters"), (1000, "Model request body exceeds 16 KiB"),
            (1000, "Model limit reached"), (1000, "Model database capacity reached"),
            (1010, "Authentication token is too long"), (1010, "X-Tenant-ID must be a positive integer"),
            (1000, "Unsupported model provider or type"), (1000, "Unsupported model type"),
            (1000, "Invalid provider keyword"), (1000, "Invalid credential field"),
            (1000, "密钥格式无效，请重新录入"), (1000, "已存凭据仅可检测完全匹配的模型配置"),
            (1000, "请先配置检测所需的密钥"), (1000, "Unsafe model destination"),
            (1000, "HTTPS is required for model checks"), (1000, "Model destination port is not allowed"),
            (1000, "Model destination is outside the deployment allowlist"),
            (1000, "Only one model probe POST is permitted"),
            (1000, "HTTP mock accepts synthetic mock- credentials only"),
            (1000, "Invalid model address"), (1000, "Invalid model name"),
            (1000, "Invalid model credential"), (1000, "Model credential is required"),
            (1000, "DashScope rerank requires its native endpoint")],
    "401": [(1001, "Invalid or expired authentication token")],
    "403": [(1002, "Current workspace or membership is unavailable"),
            (1002, "Current workspace does not match authentication"), (1002, "Model creation is not permitted"),
            (1002, "Model operation is not permitted"), (1002, "Model check is not permitted")],
    "404": [(1003, "Model resource not found"), (1003, "Model not found"), (1003, "Model provider not found")],
    "429": [(1009, "Model check limit reached"), (1009, "Model resolver capacity reached")],
    "500": [(1007, "Model storage failure"), (1007, "Internal model failure")],
    "503": [(1008, "Model service unavailable"), (1008, "Model configuration is outside supported scope"),
            (1008, "Model list exceeds supported capacity"), (1008, "Model database exceeds supported capacity"),
            (1008, "凭据不可用，请重新配置"), (1008, "模型部署配置不可用"),
            (1008, "Invalid model network configuration"), (1008, "Unsupported model transport version")],
}
NO_STORE = {"Cache-Control": {"description": "所有模型响应均禁止缓存。",
                              "schema": {"type": "string", "const": "no-store"}}}


def model_schemas():
    schemas = {}
    for model in (CreateModelRequest, ModelSuccess, ModelListSuccess, ModelErrorResponse,
                  CredentialsPutRequest, CredentialsResponse, TestModelRequest, CheckResponse,
                  EmbeddingCheckResponse, ProviderResponse, ProviderListResponse):
        schema = model.model_json_schema(ref_template="#/components/schemas/{model}")
        schemas.update(schema.pop("$defs", {}))
        schemas[model.__name__] = schema
    descriptions = {
        "CreateModelRequest": {
            "name": "ASCII 模型调用标识，1–255 字符；不是显示名。",
            "display_name": "可选显示名，最多255字；无首尾空白及 Unicode 控制字符。",
            "description": "可选说明，服务端保留4000字历史合同；界面新建限制300字。勿填写秘密。",
            "type": "模型用途；必须为厂商目录声明支持的组合。",
            "source": "仅 remote；保存不下载、不出网、不要求先检测。",
            "parameters": "固定配置对象；可原子保存 api_key，不接收任意头或高级参数。",
        },
        "ModelParametersRequest": {
            "base_url": "仅本地语法验证，不补协议、不解析DNS。小写http/https、ASCII主机和可选端口；"
                        "路径仅字母数字_-.~/；禁止点路径段、重复斜杠、百分号、用户信息、查询、片段和反斜杠。"
                        "保存旧HTTP地址不表示可安全检测；检测默认只允许HTTPS。",
            "provider": "五厂商标识；默认generic，能力见目录。",
            "api_key": "可选秘密，空串/缺省表示不配置。非空为1–4096可见ASCII字节，无空白、控制符、"
                       "enc:前缀或掩码；使用独立SYSTEM_AES_KEY加密后与模型同事务保存，从不返回。",
        },
        "ModelParametersResponse": {
            "base_url": "仅owner/admin可见；contributor/viewer恒为空，SQL不提取其地址。",
            "provider": "实际存储的五厂商标识，不依据地址推断。",
            "interface_type": "兼容原版字段，当前固定空串。",
            "embedding_parameters": "兼容原版零值；检测不会自动更新维度。",
            "parameter_size": "兼容原版字段，当前固定空串。",
            "supports_vision": "当前仅文本协议，固定false。",
        },
        "ModelResponse": {
            "id": "服务器生成的模型标识。", "tenant_id": "当前已鉴权租户标识。",
            "name": "实际调用模型名称。", "display_name": "显示名，可为空。",
            "type": "KnowledgeQA、Embedding或Rerank。", "source": "固定remote。",
            "description": "说明；历史301–4000字可读取。", "parameters": "不含秘密的安全投影。",
            "is_default": "当前固定false。", "is_builtin": "当前只返回非内置模型，固定false。",
            "status": "active仅代表持久化生命周期，不代表连接检测成功。",
            "created_at": "UTC RFC3339；合法NULL输出Go零时间。",
            "updated_at": "UTC RFC3339；凭据更新可改变此时间。",
            "credentials": "仅配置存在标志，不含明文、密文、掩码或秘密片段。",
        },
        "CredentialsPutRequest": {
            "api_key": "缺省保留、空串清除、非空替换；与创建相同的秘密格式。空对象为授权后的幂等状态查询。",
            "app_secret": "本轮不支持非空；空串仅幂等清除，缺省保留。不支持其他秘密字段。",
        },
        "TestModelRequest": {
            "source": "兼容字段，缺省remote且只允许remote。",
            "modelName": "必填ASCII调用标识；每次只发送一次最小POST，不列远程目录。",
            "baseUrl": "必填服务基址，非完整chat/completions或embeddings路径；HTTPS和SSRF策略独立校验。"
                       "阿里重排必须是完整原生text-rerank端点。覆盖地址会把手输Key发送至该目标。",
            "apiKey": "可选手输草稿秘密，仅用于本次检测，不落库；显式非空值优先。"
                      "命名厂商需要凭据；generic可无Bearer。格式与创建相同。",
            "provider": "缺省generic；以目录矩阵校验，不支持组合为400。",
            "modelId": "可选已存模型ID；一旦提供必须先鉴权。用存储Key时provider/type/name/baseUrl必须"
                       "完整匹配，仅可规范化尾斜杠与默认端口；检测新地址必须手输草稿Key。",
            "interfaceType": "仅兼容默认空串，非默认400。", "dimension": "仅兼容整数0；非默认400。",
            "supportsDimensionOverride": "仅兼容false；非默认400。",
            "customHeaders": "仅允许空对象；不能注入任意请求头。",
            "extraConfig": "仅允许空对象；无任意代理、脚本或协议透传。",
            "appSecret": "仅兼容空串；非默认400。", "spec": "仅兼容null；非默认400。",
        },
        "ProviderView": {
            "value": "openai/deepseek/aliyun/siliconflow/generic。", "label": "中文厂商显示名。",
            "description": "静态能力与费用说明，不是线上验证结论。", "api": "兼容原版聊天标识openai-completions；"
                      "不可据此推断重排协议。", "auth": "固定bearer。",
            "requiresAuth": "generic为false，其余true；保存仍可暂不配置Key。",
            "defaultUrls": "按modelTypes键列默认地址；仅owner/admin返回，其他成员null。generic无默认地址。",
            "modelTypes": "实际支持用途，前端选项以此为准。", "thinking": "format空串、levels空数组，无思考能力承诺。",
            "order": "静态显示顺序。", "labels": "可选多语言标签。", "descriptions": "可选多语言说明。",
            "website": "可选厂商网站。", "extraFields": "固定空数组，无高级参数输入。",
            "credentialLabels": "固定空数组。", "models": "固定空数组；不拉上游、不承诺模型列表。",
        },
        "CheckResult": {
            "available": "当且仅当上游200且完整业务结构校验成功为true；不是持久化状态。",
            "message": "本地固定中文提示，绝不透传上游body、URL、headers或异常。",
            "reason": "固定枚举：ok/auth_failed/permission_denied/model_or_protocol_unsupported/timeout/"
                      "rate_limited/upstream_unavailable/invalid_response。",
        },
    }
    descriptions["EmbeddingCheckResult"] = {**descriptions["CheckResult"],
        "dimension": "成功为1–65536维；失败固定0，不返回向量、不写模型维度。"}
    for name, fields in descriptions.items():
        for field, description in fields.items():
            schemas[name]["properties"][field]["description"] = description
    for name, field in (("ModelParametersRequest", "api_key"), ("CredentialsPutRequest", "api_key"),
                        ("CredentialsPutRequest", "app_secret"), ("TestModelRequest", "apiKey"),
                        ("TestModelRequest", "appSecret")):
        schemas[name]["properties"][field].update(writeOnly=True, format="password")
    schemas["ModelCredentialResponse"]["properties"]["configured"]["description"] = (
        "仅识别到非空enc:v1:存储值，不保证解密、鉴权或连接成功；旧明文/未知版本false，需重新录入。")
    schemas["ModelResponse"]["properties"]["created_at"].update(format="date-time")
    schemas["ModelResponse"]["properties"]["updated_at"].update(format="date-time")
    schemas["CreateModelRequest"]["description"] = (
        "严格类型、递归拒绝未知字段/null；UTF-8 JSON拒绝重复键、非有限数字和孤立代理。保存与检测完全独立。")
    return schemas


PROVIDER_MATRIX = (
    "五厂商能力：OpenAI仅KnowledgeQA/Embedding，无Rerank；DeepSeek仅KnowledgeQA；"
    "通义千问、硅基流动、自定义兼容支持三用途。聊天仅Chat Completions文本子集，"
    "嵌入仅文本float；通义重排用DashScope原生独立端点，硅基/自定义重排仅Cohere兼容形状，"
    "不是OpenAI标准。不接受任意头、路径指令、脚本或代理；静态目录不等于所有模型线上已验证。"
)

CHECK_DESCRIPTION = (
    "仅owner/admin；授权先于凭据读取、解密、DNS和HTTP；跨租户/内置/YAML管理/不存在模型统一404/1003。"
    "一次按钮恰好一个最小POST，固定合成短文本，不重试、不后台补测、不落库；可能产生费用。"
    "聊天最多64输出token，空内容/仅reasoning不算成功；嵌入只校验一个有限数字向量，返回dimension而非向量；"
    "重排校验两个唯一完整index及有限[0,1]分数。总12秒、上游响应最多1MiB，禁代理、重定向和自动重试。"
    "默认HTTPS，校验全部DNS答案并最终钉IP，保留原Host/SNI和证书域名校验；危险地址400，"
    "部署精确host/port/cidr私网白名单不等于明文豁免。受控loopback HTTP mock需双开关和精确端口，"
    "只能使用合成Key；真实密钥在浏览器入口及上游两段均需HTTPS。"
    "显式apiKey优先；modelId始终校验对象，使用存储Key须provider/type/name/baseUrl完整匹配。"
    "修改字段/凭据后旧检测结果过期；active不是检测结果。检测已得到的上游失败为200 available:false："
    "401→auth_failed，403→permission_denied，400/404/405/422→model_or_protocol_unsupported，"
    "408/deadline→timeout，429→rate_limited，5xx/TLS/DNS/连接→upstream_unavailable，"
    "3xx/非JSON/非法数字/超限/结构错误→invalid_response；成功reason=ok。"
    "message仅本地固定提示，无原始上游body/headers/URL/异常。"
    "本地输入400/1000、认证401/1001、权限403/1002、不存在404/1003、限流429/1009、"
    "内部500/1007、服务或凭据503/1008；认证头参数400/1010保留。"
    "每actor/租户/全局并发1/2/4，每60秒actor6次/租户20次；当前只保证单worker。"
)


def resource_metadata(kind):
    settings = {
        "providers": ("获取模型厂商目录", "ProviderListResponse", None, "200"),
        "provider": ("获取单个模型厂商", "ProviderResponse", None, "200"),
        "put": ("配置或替换模型凭据", "CredentialsResponse", "CredentialsPutRequest", "200"),
        "delete": ("清除模型凭据字段", None, None, "204"),
        "KnowledgeQA": ("检测聊天模型连接", "CheckResponse", "TestModelRequest", "200"),
        "Embedding": ("检测嵌入模型连接", "EmbeddingCheckResponse", "TestModelRequest", "200"),
        "Rerank": ("检测重排模型连接", "CheckResponse", "TestModelRequest", "200"),
    }
    summary, response, request, status = settings[kind]
    description = (
        "需有效access Bearer与当前租户成员；X-Tenant-ID仅核对空间，不授权切换，系统管理员不绕过成员检查。"
        "严格JSON对象拒绝未知/重复键、非有限常量、孤立代理和非默认兼容字段；不回显Pydantic input/ctx。"
        "所有成功与错误Cache-Control:no-store。" + PROVIDER_MATRIX
    )
    parameters = [{"name": "X-Tenant-ID", "in": "header", "required": False,
                   "description": "ASCII十进制正整数，最多19位，仅核对当前空间。",
                   "schema": {"type": "string", "pattern": "^[0-9]{1,19}$"}}]
    if kind in ("providers", "provider"):
        description += (
            "owner/admin/contributor/viewer均可读取，低权限defaultUrls=null；不DNS/HTTP、不解密、不收费。"
            "可选model_type按大小写精确筛选；未知或重复查询键400；未知provider404，不支持用途400。"
        )
        parameters.append({"name": "model_type", "in": "query", "required": False,
                           "description": "可选用途，仅返回实际可实现组合。",
                           "schema": {"type": "string", "enum": ["KnowledgeQA", "Embedding", "Rerank"]}})
        if kind == "provider":
            parameters.extend([
                {"name": "provider", "in": "path", "required": True, "description": "五厂商标识；未知404。",
                 "schema": {"type": "string"}},
                {"name": "keyword", "in": "query", "required": False, "description": "仅筛静态models（本轮为空），不查上游。",
                 "schema": {"type": "string", "maxLength": 200}},
            ])
    elif kind in ("put", "delete"):
        description += (
            "仅owner/admin；授权先于凭据读取/加密，不出网。不存在、跨租户、内置或YAML管理统一404/1003。"
            "PUT缺省保留、空串清除、非空替换；空对象仅查询状态；app_secret只允许空串。"
            "DELETE仅api_key/app_secret，已为空仍204，无body；未知field400。所有操作不返回密文或明文。"
            "缺失/错误SYSTEM_AES_KEY时非空替换503/1008；清除仍可用；坏/历史明文凭据可重新录入修复。"
            "PUT事务提交先后为准，未引入CAS。更新结果未知不可自动重发，configured不能证明具体版本。"
        )
        parameters.append({"name": "model_id", "in": "path", "required": True,
                           "description": "当前租户可管理非内置模型ID。", "schema": {"type": "string", "maxLength": 64}})
        if kind == "delete":
            parameters.append({"name": "field", "in": "path", "required": True,
                               "description": "仅两种固定字段，其他400。",
                               "schema": {"type": "string", "enum": ["api_key", "app_secret"]}})
    else:
        description += CHECK_DESCRIPTION
    result = {"tags": ["模型管理"], "summary": summary, "description": description,
              "security": [{"BearerAuth": []}], "parameters": parameters,
              "responses": {status: {"description": "幂等清除成功，空响应体。" if status == "204" else "安全响应。",
                                      "headers": deepcopy(NO_STORE)}}}
    if response:
        result["responses"][status]["content"] = {"application/json": {
            "schema": {"$ref": f"#/components/schemas/{response}"}}}
    for code, cases in ERRORS.items():
        result["responses"][code] = {
            "description": "固定本地错误；不返回秘密、输入、上游正文或异常详情。",
            "headers": deepcopy(NO_STORE), "content": {"application/json": {
                "schema": {"$ref": "#/components/schemas/ModelErrorResponse"},
                "examples": {f"case{index}": {"value": {"success": False, "error": {
                    "code": number, "message": message, "details": None}}}
                             for index, (number, message) in enumerate(cases)}}}}
    if request:
        result["requestBody"] = {"required": True, "description": "application/json；流式最多16KiB，不信Content-Length。",
                                 "content": {"application/json": {"schema": {
                                     "$ref": f"#/components/schemas/{request}"}}}}
    return result


def operation_metadata(method):
    create = method == "post"
    description = (
        "仅有效访问令牌与当前 owner/admin/contributor/viewer 成员可读，只有 owner/admin 可创建。"
        "X-Tenant-ID 仅核对当前空间，不授予切空间权限。Bearer 头两段、令牌最多 4096 UTF-8 字节。"
        "禁止所有查询串。三用途 KnowledgeQA/Embedding/Rerank，source仅remote；五厂商见目录矩阵。"
        "可保存未配置密钥的模型，创建与凭据原子写入；不需要检测成功也能保存。"
        "active只为持久化状态，始终未检测；保存不调用模型、DNS/HTTP、下载或后台任务，无调用费用。"
        "非空Key需独立32 UTF-8字节SYSTEM_AES_KEY，enc:v1: AES-256-GCM；失败503且事务回滚，无部分模型。"
        "响应只返回configured，不含任何秘密；所有响应及错误no-store。"
        "不绑定知识库，不提供默认模型、普通编辑/删除。全库 models 含其他空间/内置/已删除最多 1000 行，"
        "当前空间非内置未删除最多 100 条；无分页且不截断，超过返回 503，新增达到上限返回 400。"
        "历史合法超子集整批 503，损坏类型优先 500；不暴露秘密或记录碎片。"
    )
    description += ("最多 16384 字节，流式限制不信任 Content-Length；UTF-8 JSON 对象，拒绝重复键、"
                    "非有限常量及孤立代理；响应丢失先核对列表，POST 不自动重发。"
                    if create else "真实数组可为空；按 UTC 创建时间和 id 降序；合法 NULL 时间输出 Go 零时间。")
    status = "201" if create else "200"
    response = "ModelSuccess" if create else "ModelListSuccess"
    result = {"tags": ["模型管理"], "summary": "保存模型配置" if create else "获取模型配置列表",
              "description": description, "security": [{"BearerAuth": []}],
              "parameters": [{"name": "X-Tenant-ID", "in": "header", "required": False,
                              "description": "ASCII 十进制正整数，最多 19 位，允许前导零，仅核对空间。",
                              "schema": {"type": "string", "pattern": "^[0-9]{1,19}$"}}],
              "responses": {status: {"description": "真实保存配置，未检测。" if create else "完整真实数组。",
                                      "headers": deepcopy(NO_STORE), "content": {"application/json": {
                                          "schema": {"$ref": f"#/components/schemas/{response}"}}}}}}
    example = {
        "id": "example-model-id", "tenant_id": 1, "name": "demo-chat", "display_name": "学习用配置",
        "type": "KnowledgeQA", "source": "remote", "description": "仅保存，未检测", "is_default": False,
        "is_builtin": False, "status": "active", "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
        "parameters": {"base_url": "https://models.example.com/v1", "interface_type": "",
                       "embedding_parameters": {"dimension": 0, "truncate_prompt_tokens": 0,
                                                "supports_dimension_override": False},
                       "parameter_size": "", "provider": "generic", "supports_vision": False},
        "credentials": {"api_key": {"configured": False}, "app_secret": {"configured": False}},
    }
    result["responses"][status]["content"]["application/json"]["examples"] = {
        "success": {"value": {"success": True, "data": example if create else [example]}}}
    if not create:
        result["responses"][status]["content"]["application/json"]["examples"]["empty"] = {
            "value": {"success": True, "data": []}}
    for code, cases in ERRORS.items():
        filtered = [(number, message) for number, message in cases if create or message not in (
            "Content-Type must be application/json", "Model request body exceeds 16 KiB", "Model limit reached",
            "Model database capacity reached", "Model creation is not permitted")]
        result["responses"][code] = {"description": "固定安全错误，不回显输入或存储细节。",
                                     "headers": deepcopy(NO_STORE), "content": {"application/json": {
                                         "schema": {"$ref": "#/components/schemas/ModelErrorResponse"},
                                         "examples": {f"case{index}": {"value": {"success": False, "error": {
                                             "code": number, "message": message, "details": None}}}
                                                      for index, (number, message) in enumerate(filtered)}}}}
    result["responses"]["405"] = {"description": "框架错误，不含业务码；保留 Allow。",
                                   "headers": {**deepcopy(NO_STORE), "Allow": {"schema": {"type": "string"}}},
                                   "content": {"application/json": {"schema": {"type": "object", "properties": {
                                       "detail": {"type": "string"}}, "required": ["detail"]}}}}
    if create:
        result["requestBody"] = {"required": True, "description": "application/json；最多 16 KiB。",
                                 "content": {"application/json": {"schema": {
                                     "$ref": "#/components/schemas/CreateModelRequest"}, "example": {
                                         "name": "demo-chat", "display_name": "学习用配置", "type": "KnowledgeQA",
                                         "source": "remote", "description": "未检测", "parameters": {
                                             "base_url": "https://models.example.com/v1", "provider": "generic"}}}}}
    return result


def install_model_openapi(application):
    previous = application.openapi
    cached = None

    def model_openapi():
        nonlocal cached
        if cached is not None:
            return cached
        schema = deepcopy(previous())
        schema["info"]["description"] = (
            "受保护的接口请先点击 Authorize，使用邮箱密码登录并自动授权；手动令牌入口为折叠备选。"
            "授权仅存当前页面内存，刷新页面后清除，不保存或自动刷新令牌。"
            "撤销文档授权只清除当前文档授权，不会注销服务器会话。"
        )
        schema.setdefault("components", {}).setdefault("schemas", {}).update(model_schemas())
        schema["paths"][MODEL_PATH]["get"].update(operation_metadata("get"))
        for path in (MODEL_SAVE_PATH, MODEL_PATH):
            schema["paths"][path]["post"].update(operation_metadata("post"))
        schema["paths"][MODEL_PROVIDERS_PATH]["get"].update(resource_metadata("providers"))
        schema["paths"][MODEL_PROVIDERS_PATH + "/{provider}"]["get"].update(resource_metadata("provider"))
        schema["paths"][MODEL_PATH + "/{model_id}/credentials"]["put"].update(resource_metadata("put"))
        schema["paths"][MODEL_PATH + "/{model_id}/credentials/{field}"]["delete"].update(resource_metadata("delete"))
        for path, model_type in MODEL_CHECK_PATHS.items():
            schema["paths"][path]["post"].update(resource_metadata(model_type))
        schema.setdefault("tags", []).append({"name": "模型管理", "description": PROVIDER_MATRIX})
        application.openapi_schema = cached = schema
        return schema

    application.openapi = model_openapi
