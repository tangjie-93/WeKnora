"""Chinese documentation metadata only; never participate in request handling."""

from copy import deepcopy
from typing import Any

from fastapi import FastAPI
from fastapi.openapi.utils import get_openapi

from app.api.schemas.auth import (
    DEFAULT_BROWSER_SEARCH_INSTRUCTIONS,
    LoginRequest,
    RefreshRequest,
    RegisterRequest,
)
from app.api.schemas.knowledge_bases import CreateKnowledgeBaseRequest, PatchKnowledgeBaseRequest
from app.domain.knowledge_bases import KNOWLEDGE_BASE_CREATE_PATH

AUTH = "/api/v1/auth"
KNOWLEDGE = "/api/v1/knowledge-bases"
KNOWLEDGE_DETAIL = f"{KNOWLEDGE}/{{id}}"
DETAIL_ID_PATTERN = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
MODEL_BINDING_ID_PATTERN = r"^(?:[A-Za-z0-9][A-Za-z0-9._:-]{0,63})?$(?![\s\S])"
DATE = "2026-01-01T00:00:00Z"
ACCESS_TOKEN = "EXAMPLE_ACCESS_TOKEN_NOT_VALID"
REFRESH_TOKEN = "EXAMPLE_REFRESH_TOKEN_NOT_VALID"


def _ref(name: str, description: str = "") -> dict[str, Any]:
    result = {"$ref": f"#/components/schemas/{name}"}
    if description:
        result["description"] = description
    return result


def _field(kind: str | list[str], description: str, **options: Any) -> dict[str, Any]:
    return {"type": kind, "description": description, **options}


def _object(description: str, properties: dict[str, Any], optional: tuple[str, ...] = ()) -> dict[str, Any]:
    return {"type": "object", "description": description, "properties": properties,
            "required": [key for key in properties if key not in optional], "additionalProperties": False}


def _build_request_schemas() -> dict[str, Any]:
    """Describe copies of the real validation schemas, not new runtime models."""
    schemas = {model.__name__: deepcopy(model.model_json_schema(mode="validation"))
               for model in (RegisterRequest, LoginRequest, RefreshRequest, CreateKnowledgeBaseRequest,
                             PatchKnowledgeBaseRequest)}
    identifier = "禁止首尾空白及 Unicode 类别以 C 开头的字符；不自动规范化。"
    for name in ("RegisterRequest", "LoginRequest"):
        schema = schemas[name]
        schema["description"] = "严格字符串字段的 JSON 对象；禁止额外字段。"
        schema["properties"]["email"].update(
            description="邮箱，最多 255 字符。" + identifier +
            "使用 email-validator 校验语法，不检查投递能力，也不以规范化地址替换输入。",
            maxLength=255, examples=["docs-user@example.com"])
        schema["properties"]["password"].update(
            description="密码，至少 6 字符、最多 72 个 UTF-8 字节；登录不要求注册复杂度。",
            minLength=6, **{"x-max-utf8-bytes": 72, "writeOnly": True})
    schemas["RegisterRequest"]["properties"]["username"].update(
        description="用户名，2–50 字符。" + identifier, minLength=2, maxLength=50, examples=["docs-user"])
    schemas["RegisterRequest"]["properties"]["password"].update(
        description="注册密码，8–32 字符，含 ASCII 字母和数字，且最多 72 个 UTF-8 字节。",
        minLength=8, maxLength=32)
    schemas["RefreshRequest"]["description"] = "公开刷新接口；刷新令牌在 JSON 请求体中，不是 Bearer 头。"
    schemas["RefreshRequest"]["properties"]["refreshToken"].update(
        description="必填非空刷新令牌，最多 4096 个 UTF-8 字节；字段名为 refreshToken。",
        minLength=1, examples=[REFRESH_TOKEN], **{"x-max-utf8-bytes": 4096, "writeOnly": True})
    create = schemas["CreateKnowledgeBaseRequest"]
    create["description"] = "仅接受五个严格字符串字段；可关联当前租户模型配置，不外呼、不检测连接。"
    create["properties"]["name"].update(
        description="按 Go unicode.IsSpace 对应的 GO_WHITESPACE 去除首尾空白后，须非空且最多 255 字符。"
        "限制作用于处理后值，不限制原始填充空白长度（仍受请求体上限约束）；名称可重复。",
        **{"x-max-length-after-go-whitespace-trim": 255})
    create["properties"]["description"].update(description="知识库描述，最多 4000 字符，保留空白。", maxLength=4000)
    create["properties"]["type"].update(
        description="仅接受空字符串或 document，输出统一为 document。", enum=["", "document"])
    for key, label in (("embedding_model_id", "嵌入"), ("summary_model_id", "摘要")):
        create["properties"][key].update(description=f"{label}模型标识，空串或省略为未配置；"
                                          "非空须为当前租户对应 Embedding/KnowledgeQA 用途的 active 支持配置。",
                                          pattern=MODEL_BINDING_ID_PATTERN, maxLength=64)
    patch = schemas["PatchKnowledgeBaseRequest"]
    patch["description"] = (
        "四个可省略的严格字符串字段；显式 null、未知字段、重复键与非法 Unicode 均拒绝。"
        "省略保留存储原值（包括历史 NULL）；空描述清空；空对象仍更新时间并审计。")
    patch["properties"] = {
        "name": _field("string", "按 Go GO_WHITESPACE 去首尾空白后须为 1–255 个 Unicode 码点；"
                       "名称可重复，上限作用于处理后值而非原始填充空白。",
                       **{"x-min-length-after-go-whitespace-trim": 1,
                          "x-max-length-after-go-whitespace-trim": 255}),
        "description": _field("string", "0–4000 个 Unicode 码点，保留换行及空白；空字符串清空。",
                              maxLength=4000),
    }
    for key, purpose in (("embedding_model_id", "Embedding"), ("summary_model_id", "KnowledgeQA")):
        patch["properties"][key] = _field("string", f"{purpose} 关联：省略保留，空串清空且不要求旧模型存在；"
                                          "非空值在同一写事务重新授权并验证，不检测连接，不允许 null。",
                                          pattern=MODEL_BINDING_ID_PATTERN, maxLength=64)
    patch.pop("required", None)
    return schemas


def _build_response_schemas() -> dict[str, Any]:
    """Document the existing credential-free projections, including every nested field."""
    time = _field(["string", "null"], "转为 UTC 的时间字符串；未设置时为 null。", format="date-time")
    user = {
        "id": _field("string", "用户标识。"), "username": _field("string", "用户名。"),
        "email": _field("string", "用户邮箱。"), "avatar": _field(["string", "null"], "头像地址，可为空。"),
        "tenant_id": _field("integer", "当前空间标识。"),
        "is_active": _field("boolean", "账户是否启用。"),
        "can_access_all_tenants": _field("boolean", "跨空间标记，不绕过当前接口授权。"),
        "is_system_admin": _field("boolean", "系统管理员标记，不绕过当前接口授权。"),
        "preferences": _field("object", "用户偏好，键由持久化内容决定，不保证固定键。", additionalProperties=True),
        "created_at": {**time, "description": "用户创建时间，UTC 时间字符串或 null。"},
        "updated_at": {**time, "description": "用户更新时间，UTC 时间字符串或 null。"},
    }
    schemas = {
        "CurrentUser": _object("当前身份的用户投影，不包含 deleted_at。", deepcopy(user)),
        "User": _object("注册和登录用户投影。", {
            **user, "deleted_at": {**time, "description": "用户删除时间，UTC 时间字符串或 null。"},
        }),
        "Tenant": _object("当前空间；容量与使用量单位均为字节。", {
            "id": _field("integer", "空间标识。"), "name": _field("string", "空间名称。"),
            "description": _field(["string", "null"], "空间描述，可为空。"),
            "status": _field("string", "空间状态，成功身份要求 active。"),
            "business": _field("string", "空间业务标记。"),
            "storage_quota": _field("integer", "存储配额，单位字节。"),
            "storage_used": _field("integer", "已用存储，单位字节。"),
            "retriever_engines": _field("array", "检索引擎配置；现有投影不校验元素类型。", items={}),
            "created_at": {**time, "description": "空间创建时间，UTC 时间字符串或 null。"},
            "updated_at": {**time, "description": "空间更新时间，UTC 时间字符串或 null。"},
            "deleted_at": {**time, "description": "空间删除时间，UTC 时间字符串或 null。"},
        }),
        "Membership": _object("用户的空间成员关系。", {
            "tenant_id": _field("integer", "空间标识。"), "tenant_name": _field("string", "空间名称。"),
            "role": _field("string", "成员角色；viewer 可读不可创建知识库。",
                           enum=["owner", "admin", "contributor", "viewer"]),
        }),
        "Error": _object("普通业务错误；业务码不是 HTTP 状态码。", {
            "success": _field("boolean", "操作失败。", const=False),
            "error": _object("安全错误信息。", {
                "code": _field("integer", "业务码：1000 业务请求，1001 未认证，1002 无权限，1003 资源不存在或不可见，1006 限流，"
                               "1007 内部或存储，1008 不可用，1010 参数。"),
                "message": _field("string", "安全的错误说明。"),
                "details": _field("null", "当前始终为 null，不包含原始输入或内部异常。"),
            }),
        }),
        "LoginCredentialsError": _object("登录凭据错误的特殊结构，没有 error 或可见业务码。", {
            "success": _field("boolean", "操作失败。", const=False),
            "message": _field("string", "固定凭据错误消息。", const="Invalid email or password"),
            "memberships": _field("array", "凭据失败时为空数组。", items=_ref("Membership"), maxItems=0),
        }),
    }
    schemas["CurrentIdentity"] = _object("当前身份、空间、偏好默认值及能力。", {
        "user": _ref("CurrentUser", "当前用户，无 deleted_at。"), "tenant": _ref("Tenant", "当前空间。"),
        "memberships": _field("array", "有效成员关系。", items=_ref("Membership")),
        "tenant_required": _field("boolean", "当前无需选择空间，固定 false。", const=False),
        "preference_defaults": _object("默认偏好。", {
            "browser_search_instructions": _field("string", "浏览器搜索默认指令。",
                                                  const=DEFAULT_BROWSER_SEARCH_INSTRUCTIONS),
        }),
        "capabilities": _object("身份功能能力。", {
            "can_create_tenant": _field("boolean", "当前不支持创建空间。", const=False),
            "auto_accept_invitation": _field("boolean", "当前不支持自动接受邀请。", const=False),
        }),
    })
    configs = {
        "ChunkingConfig": _object("分块兼容配置，不代表上传或分块能力已就绪。", {
            "chunk_size": _field("integer", "分块大小，当前为 0。", const=0),
            "chunk_overlap": _field("integer", "相邻分块重叠量，当前为 0。", const=0),
            "separators": _field("null", "分隔符，当前为 null。"),
        }),
        "ImageProcessingConfig": _object("图像处理配置。", {
            "model_id": _field("string", "图像处理模型标识，当前为空。", const=""),
        }),
        "VLMConfig": _object("视觉语言模型兼容配置，当前未启用。", {
            "enabled": _field("boolean", "是否启用视觉模型，当前 false。", const=False),
            "model_id": _field("string", "视觉模型标识，当前为空。", const=""),
            "model_name": _field("string", "视觉模型名称，当前为空。", const=""),
            "base_url": _field("string", "视觉模型服务地址，当前为空。", const=""),
            "api_key": _field("string", "空凭据兼容字段，不含真实密钥。", const=""),
            "interface_type": _field("string", "视觉模型接口类型，当前为空。", const=""),
        }),
        "ASRConfig": _object("语音识别兼容配置。", {
            "enabled": _field("boolean", "是否启用语音识别，当前 false。", const=False),
            "model_id": _field("string", "语音识别模型标识，当前为空。", const=""),
            "language": _field("string", "语音识别语言，当前为空。", const=""),
        }),
        "StorageConfig": _object("凭据清空的存储兼容配置。", {
            key: _field("string", label, **({"enum": ["", "local", "minio", "cos", "tos", "s3", "oss", "ks3", "obs"]}
                                           if key == "provider" else {"const": ""}))
            for key, label in (
                ("secret_id", "空凭据标识兼容字段，不含真实秘密。"),
                ("secret_key", "空凭据密钥兼容字段，不含真实秘密。"),
                ("region", "存储区域，当前为空。"), ("bucket_name", "存储桶名称，当前为空。"),
                ("app_id", "存储应用标识，当前为空。"), ("path_prefix", "存储路径前缀，当前为空。"),
                ("provider", "存储提供方，可为空或受支持提供方。"),
            )
        }),
        "StorageProviderConfig": _object("仅提供方的存储配置；整个对象也可为 null。", {
            "provider": _field("string", "存储提供方，可为空。",
                               enum=["", "local", "minio", "cos", "tos", "s3", "oss", "ks3", "obs"]),
        }),
        "IndexingStrategy": _object("索引配置标记，不表示模型和引擎已就绪。", {
            "vector_enabled": _field("boolean", "向量索引标记，当前 true。", const=True),
            "keyword_enabled": _field("boolean", "关键词索引标记，当前 true。", const=True),
            "wiki_enabled": _field("boolean", "百科索引标记，当前 false。", const=False),
            "graph_enabled": _field("boolean", "图谱索引标记，当前 false。", const=False),
        }),
        "KnowledgeCapabilities": _object("知识库能力标记，不代表模型或检索可用。", {
            key: _field("boolean", label, const=key in ("vector", "keyword"))
            for key, label in (("vector", "向量能力标记。"), ("keyword", "关键词能力标记。"),
                               ("wiki", "百科能力标记。"), ("graph", "图谱能力标记。"), ("faq", "问答对能力标记。"))
        }),
    }
    schemas.update(configs)
    for label, purpose in (("Embedding", "Embedding"), ("Summary", "KnowledgeQA")):
        model = _object("仅五字段安全元数据，active 不等于连接检测成功。", {
            "id": _field("string", "非空模型标识，必须等于对应知识库顶层标识。",
                         pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$(?![\s\S])", maxLength=64),
            "name": _field("string", "模型名称。", minLength=1, maxLength=255),
            "display_name": _field("string", "安全显示名，可为空。", maxLength=255),
            "type": _field("string", "精确匹配绑定用途。", const=purpose),
            "status": _field("string", "配置状态，不是检测结果。", const="active"),
        })
        schemas[f"Knowledge{label}Binding"] = {"description": "三态精确绑定；不可见不暴露名称或原因。", "oneOf": [
            _object("顶层标识为空。", {
                "configured": {"const": False, "type": "boolean", "description": "是否已配置关联；未配置时固定为 false。"},
                "status": {"const": "unconfigured", "type": "string", "description": "关联状态：未配置，对应顶层模型标识为空串。"},
                "model": {"type": "null", "description": "未配置模型，无模型元数据，固定为 null。"}}),
            _object("已配置但不可用，顶层标识非空。", {
                "configured": {"const": True, "type": "boolean", "description": "是否已配置关联；不可用的既有关联仍固定为 true。"},
                "status": {"const": "unavailable", "type": "string", "description": "关联状态：配置不可用，不透露具体原因。"},
                "model": {"type": "null", "description": "配置不可用时不返回名称或元数据，固定为 null。"}}),
            _object("已配置但未检测，顶层标识等于 model.id。", {
                "configured": {"const": True, "type": "boolean", "description": "是否已配置关联；已配置但未检测时固定为 true。"},
                "status": {"const": "configured_unchecked", "type": "string",
                           "description": "关联状态：已配置但未检测，不表示连接成功或模型可用。"}, "model": model}),
        ]}
    schemas["KnowledgeModelBindings"] = _object("当前事务快照内的安全关联；普通模式引用不能验证跨字段相等。", {
        "embedding": _ref("KnowledgeEmbeddingBinding", "文本嵌入用途的安全三态关联，仅对应 Embedding 模型。"),
        "summary": _ref("KnowledgeSummaryBinding", "摘要与知识问答用途的安全三态关联，仅对应 KnowledgeQA 模型。")})
    kb = {
        "id": _field("string", "知识库标识。"), "name": _field("string", "处理后的知识库名称。"),
        "description": _field("string", "描述；历史 null 投影为空字符串。"),
        "type": _field("string", "当前仅支持文档知识库。", const="document"),
        "tenant_id": _field("integer", "所属空间标识。"),
        "creator_id": _field("string", "创建者标识；历史空创建者投影为空字符串。"),
        "embedding_model_id": _field("string", "嵌入模型标识，空串为未配置。", pattern=MODEL_BINDING_ID_PATTERN, maxLength=64),
        "summary_model_id": _field("string", "摘要模型标识，空串为未配置。", pattern=MODEL_BINDING_ID_PATTERN, maxLength=64),
        "model_bindings": _ref("KnowledgeModelBindings", "必需的三态安全关联，不含参数、凭据或地址。"),
        "is_temporary": _field("boolean", "当前可见记录均为非临时知识库。", const=False),
        "created_at": _field("string", "创建时间，UTC RFC3339。", format="date-time"),
        "updated_at": _field("string", "更新时间，UTC RFC3339。", format="date-time"),
        "deleted_at": _field("null", "删除时间；当前可见记录为 null。"),
        "chunking_config": _ref("ChunkingConfig", "分块配置。"),
        "image_processing_config": _ref("ImageProcessingConfig", "图像处理配置。"),
        "vlm_config": _ref("VLMConfig", "视觉语言模型配置。"),
        "asr_config": _ref("ASRConfig", "语音识别配置。"),
        "storage_config": _ref("StorageConfig", "不含真实秘密的存储配置。"),
        "storage_provider_config": {"description": "存储提供方配置，对象或 null。",
                                    "anyOf": [_ref("StorageProviderConfig"), {"type": "null"}]},
        "indexing_strategy": _ref("IndexingStrategy", "索引策略标记。"),
        "capabilities": _ref("KnowledgeCapabilities", "兼容能力标记。"),
        "knowledge_count": _field("integer", "未删除文档数量；创建为 0，列表为聚合值。"),
        "chunk_count": _field("integer", "未删除分块数量；创建为 0，列表为聚合值。"),
        "processing_count": _field("integer", "处理中或待处理的未删除文档数；创建为 0。"),
        "is_processing": _field("boolean", "处理中数量是否大于 0；创建为 false。"),
        "share_count": _field("integer", "当前空间有效分享数；创建为 0。"),
        "is_pinned": _field("boolean", "当前用户是否置顶；创建为 false。"),
        "pinned_at": _field(["string", "null"], "当前用户置顶时间；创建为 null。", format="date-time"),
        "vector_store_source": _field("string", "向量存储来源，当前 unavailable。", const="unavailable"),
        "vector_store_status": _field("string", "向量存储状态，当前 unavailable，不代表外部能力就绪。",
                                     const="unavailable"),
        "storage_backend_id": _field("string", "仅有存储后端绑定时存在，创建也可能提供；无绑定时省略。"),
        "vector_store_id": _field("string", "有向量绑定时才投影；当前子集先拒绝非空绑定，非可用能力。"),
    }
    for key, label in (("extract_config", "提取"), ("faq_config", "问答对"),
                       ("question_generation_config", "问题生成"), ("auto_tag_config", "自动标签"),
                       ("wiki_config", "百科"), ("profile_config", "展示")):
        kb[key] = _field("null", f"{label}配置，字段必定存在，当前成功子集固定 null；不可作为创建参数。")
    schemas["KnowledgeBaseCreated"] = _object(
        "创建的空知识库，无 creator_name；计数为 0，未处理、未置顶，置顶时间为 null。",
        deepcopy(kb), ("storage_backend_id", "vector_store_id"))
    kb["creator_name"] = _field("string", "仅列表查询到非空创建者名称时添加；否则省略，不补 null。")
    schemas["KnowledgeBaseListed"] = _object(
        "知识库列表项，包含聚合统计与当前用户置顶信息。", kb,
        ("creator_name", "storage_backend_id", "vector_store_id"))
    success = _field("boolean", "操作成功。", const=True)
    schemas.update({
        "RegisterSuccess": _object("注册成功，不直接登录。", {
            "success": deepcopy(success), "message": _field("string", "注册成功消息。", const="Registration successful"),
            "user": _ref("User", "新建用户。"),
        }),
        "LoginSuccess": _object("登录成功，访问令牌有效期 24 小时，刷新令牌有效期 7 天。", {
            "success": deepcopy(success), "message": _field("string", "登录成功消息。", const="Login successful"),
            "user": _ref("User", "登录用户。"), "active_tenant": _ref("Tenant", "当前空间。"),
            "memberships": _field("array", "有效成员关系。", items=_ref("Membership")),
            "token": _field("string", "访问令牌，登录响应字段名为 token。"),
            "refresh_token": _field("string", "刷新令牌。"),
        }),
        "RefreshSuccess": _object("轮换令牌对；消费旧刷新令牌，不承诺同时撤销旧访问令牌。", {
            "success": deepcopy(success),
            "message": _field("string", "刷新成功消息。", const="Token refreshed successfully"),
            "access_token": _field("string", "新访问令牌，有效期 24 小时；字段名为 access_token。"),
            "refresh_token": _field("string", "新刷新令牌，有效期 7 天。"),
        }),
        "CurrentSuccess": _object("当前身份结果。", {
            "success": deepcopy(success), "data": _ref("CurrentIdentity", "完整当前身份。"),
        }),
        "LogoutSuccess": _object("撤销该用户全部会话令牌。", {
            "success": deepcopy(success), "message": _field("string", "退出成功消息。", const="Logout successful"),
        }),
        "KnowledgeCreateSuccess": _object("创建结果为对象，无 creator_name。", {
            "success": deepcopy(success), "data": _ref("KnowledgeBaseCreated", "新建空知识库。"),
        }),
        "KnowledgeListSuccess": _object("列表结果为数组，无分页包裹。", {
            "success": deepcopy(success),
            "data": _field("array", "可见知识库列表；无记录为空数组。", items=_ref("KnowledgeBaseListed"), maxItems=100),
        }),
        "HealthSuccess": _object("仅 HTTP 应用存活，不检查数据库、模型、存储或其他依赖就绪。", {
            "status": _field("string", "存活状态。", const="ok"),
        }),
    })
    schemas.update(_build_detail_schemas(schemas))
    return schemas


def _build_detail_schemas(schemas: dict[str, Any]) -> dict[str, Any]:
    """Describe the independent detail projection without changing existing components."""
    detail = deepcopy(schemas["KnowledgeBaseListed"])
    detail["description"] = (
        "独立读取且已授权的单资源详情，不从列表截取；公开字段集合有意与列表相同。"
        "仅当前空间未删除、非临时的文档知识库，安全模型三态关联和受支持配置子集。"
        "限定单资源、当前空间及当前用户富化统计、置顶和真实创建者名；聚合失败不伪造零值。"
    )
    properties = detail["properties"]
    properties["id"].update(description="完整带连字符 UUID 文本，按请求原文本精确查询。",
                            pattern=DETAIL_ID_PATTERN)
    for key, label in (("knowledge_count", "未删除文档数"), ("chunk_count", "未删除分块数"),
                       ("processing_count", "处理中或待处理的未删除文档数"),
                       ("share_count", "当前空间有效分享数")):
        properties[key].update(description=f"当前授权单资源的真实聚合{label}，非负安全整数。",
                               minimum=0, maximum=9007199254740991)
    properties["is_processing"]["description"] = "严格等于 processing_count > 0。"
    properties["is_pinned"]["description"] = "当前用户在当前空间是否置顶此资源；只读，不开放置顶写入。"
    properties["pinned_at"]["description"] = "当前用户在当前空间的真实置顶时间，UTC RFC3339 或 null。"
    properties["creator_name"].update(description="仅真实非空创建者名称时存在；否则省略。", minLength=1)
    properties["storage_backend_id"].update(description="仅真实非空存储后端绑定时存在；否则省略。", minLength=1)
    properties["vector_store_id"]["description"] = (
        "沿用公开字段集合的可选字段；当前成功子集拒绝非空绑定，实际不输出，不伪造实例名。")
    error = deepcopy(schemas["Error"])
    error["description"] = "详情业务错误；与框架 405 的 detail 结构不同，不回显输入、秘密或内部异常。"
    error["properties"]["error"]["properties"]["code"].update(
        description="详情业务码：1000 请求、1001 未认证、1002 无权限、1003 资源不可见、"
        "1007 内部或存储、1008 不可用、1010 认证头参数。",
        enum=[1000, 1001, 1002, 1003, 1007, 1008, 1010])
    return {
        "KnowledgeBaseDetail": detail,
        "KnowledgeDetailSuccess": _object("详情成功，data 为单对象，不是列表、null 或空对象。", {
            "success": _field("boolean", "读取成功。", const=True),
            "data": _ref("KnowledgeBaseDetail", "独立授权读取并富化的完整详情。"),
        }),
        "KnowledgeDetailError": error,
    }


def _build_examples() -> dict[str, Any]:
    """Use only fixed fictional data and deliberately unusable tokens."""
    user = {"id": "docs-user-id", "username": "docs-user", "email": "docs-user@example.com", "avatar": None,
            "tenant_id": 1, "is_active": True, "can_access_all_tenants": False, "is_system_admin": False,
            "preferences": {}, "created_at": DATE, "updated_at": DATE, "deleted_at": None}
    tenant = {"id": 1, "name": "虚构示例空间", "description": None, "status": "active", "business": "",
              "storage_quota": 10737418240, "storage_used": 0, "retriever_engines": [],
              "created_at": DATE, "updated_at": DATE, "deleted_at": None}
    memberships = [{"tenant_id": 1, "tenant_name": "虚构示例空间", "role": "owner"}]
    current_user = {key: value for key, value in user.items() if key != "deleted_at"}
    kb = {"id": "00000000-0000-4000-8000-000000000001", "name": "虚构示例知识库", "description": "仅文档示例", "type": "document",
          "tenant_id": 1, "creator_id": "docs-user-id", "embedding_model_id": "", "summary_model_id": "",
          "is_temporary": False, "created_at": DATE, "updated_at": DATE, "deleted_at": None,
          "chunking_config": {"chunk_size": 0, "chunk_overlap": 0, "separators": None},
          "image_processing_config": {"model_id": ""},
          "vlm_config": {"enabled": False, "model_id": "", "model_name": "", "base_url": "",
                         "api_key": "", "interface_type": ""},
          "asr_config": {"enabled": False, "model_id": "", "language": ""},
          "storage_config": {"secret_id": "", "secret_key": "", "region": "", "bucket_name": "",
                             "app_id": "", "path_prefix": "", "provider": ""},
          "storage_provider_config": {"provider": "local"},
          "indexing_strategy": {"vector_enabled": True, "keyword_enabled": True,
                                "wiki_enabled": False, "graph_enabled": False},
          "capabilities": {"vector": True, "keyword": True, "wiki": False, "graph": False, "faq": False},
          "extract_config": None, "faq_config": None, "question_generation_config": None,
          "auto_tag_config": None, "wiki_config": None, "profile_config": None,
          "knowledge_count": 0, "chunk_count": 0, "processing_count": 0, "is_processing": False,
          "share_count": 0, "is_pinned": False, "pinned_at": None,
          "vector_store_source": "unavailable", "vector_store_status": "unavailable"}
    kb["model_bindings"] = {key: {"configured": False, "status": "unconfigured", "model": None}
                            for key in ("embedding", "summary")}
    listed = deepcopy(kb)
    listed.update(creator_name="docs-user", knowledge_count=2, chunk_count=4, processing_count=1,
                  is_processing=True, share_count=1, is_pinned=True, pinned_at=DATE,
                  storage_backend_id="docs-storage-backend-id")
    detail = deepcopy(listed)
    detail.update(id="00000000-0000-4000-8000-000000000001", name="虚构只读详情示例知识库")
    bound = deepcopy(kb)
    for key, field, purpose, model_id in (("embedding", "embedding_model_id", "Embedding", "embedding-example"),
                                          ("summary", "summary_model_id", "KnowledgeQA", "summary-example")):
        bound[field] = model_id
        bound["model_bindings"][key] = {"configured": True, "status": "configured_unchecked", "model": {
            "id": model_id, "name": model_id, "display_name": "虚构用途模型", "type": purpose, "status": "active"}}
    unavailable = deepcopy(bound)
    unavailable["model_bindings"]["embedding"] = {"configured": True, "status": "unavailable", "model": None}
    return {
        "KnowledgeBoundSuccess": {"success": True, "data": bound},
        "KnowledgeUnavailableSuccess": {"success": True, "data": unavailable},
        "RegisterSuccess": {"success": True, "message": "Registration successful", "user": user},
        "LoginSuccess": {"success": True, "message": "Login successful", "user": deepcopy(user),
                         "active_tenant": tenant, "memberships": memberships,
                         "token": ACCESS_TOKEN, "refresh_token": REFRESH_TOKEN},
        "RefreshSuccess": {"success": True, "message": "Token refreshed successfully",
                           "access_token": ACCESS_TOKEN, "refresh_token": REFRESH_TOKEN},
        "CurrentSuccess": {"success": True, "data": {
            "user": current_user, "tenant": deepcopy(tenant), "memberships": deepcopy(memberships),
            "tenant_required": False,
            "preference_defaults": {"browser_search_instructions": DEFAULT_BROWSER_SEARCH_INSTRUCTIONS},
            "capabilities": {"can_create_tenant": False, "auto_accept_invitation": False}}},
        "LogoutSuccess": {"success": True, "message": "Logout successful"},
        "KnowledgeCreateSuccess": {"success": True, "data": kb},
        "KnowledgeListSuccess": {"success": True, "data": [listed]},
        "KnowledgeDetailSuccess": {"success": True, "data": detail},
        "HealthSuccess": {"status": "ok"},
    }


def _error_response(description: str, cases: dict[str, tuple[int, str]], *, login: bool = False,
                    retry: bool = False) -> dict[str, Any]:
    examples = {name: {"summary": message, "value": {
        "success": False, "error": {"code": code, "message": message, "details": None}}}
        for name, (code, message) in cases.items()}
    schema = _ref("Error")
    if login:
        schema = {"oneOf": [_ref("LoginCredentialsError"), _ref("Error")]}
        examples["invalidCredentials"] = {"summary": "登录凭据错误，无 error 和业务码", "value": {
            "success": False, "message": "Invalid email or password", "memberships": []}}
    headers = {"Cache-Control": {"description": "禁止缓存认证和知识库结果。",
                                 "schema": {"type": "string", "const": "no-store"}}}
    if retry:
        headers["Retry-After"] = {"description": "重试等待秒数。", "schema": {"type": "string", "const": "60"}}
    return {"description": description, "headers": headers,
            "content": {"application/json": {"schema": schema, "examples": examples}}}


def _build_operation_metadata() -> dict[tuple[str, str], dict[str, Any]]:
    examples = _build_examples()
    operations = {}
    definitions = [
        (f"{AUTH}/register", "post", "账户与认证", "注册账户", "原子创建账户、默认空间和 owner 成员关系，不直接登录。",
         "RegisterSuccess", "201", "RegisterRequest", False),
        (f"{AUTH}/login", "post", "账户与认证", "登录账户", "验证邮箱密码，返回身份、空间、成员和令牌对。",
         "LoginSuccess", "200", "LoginRequest", False),
        (f"{AUTH}/refresh", "post", "账户与认证", "刷新令牌", ("通过请求体 refreshToken 轮换令牌对，消费旧刷新令牌。"
         "不承诺同时撤销旧访问令牌。"), "RefreshSuccess", "200", "RefreshRequest", False),
        (f"{AUTH}/me", "get", "账户与认证", "获取当前身份", "返回当前用户、空间、成员、偏好默认值和能力，仅接受有效访问令牌。",
         "CurrentSuccess", "200", None, True),
        (f"{AUTH}/logout", "post", "账户与认证", "退出全部会话", ("撤销该用户全部会话令牌。接受访问或刷新令牌，"
         "允许已过期或撤销但可匹配记录的令牌用于重复退出；不解析 X-Tenant-ID，不要求 JSON 请求体。"),
         "LogoutSuccess", "200", None, True),
        (KNOWLEDGE, "get", "知识库管理", "获取知识库列表", ("返回当前空间非临时、未删除的知识库，viewer 也可读取。"
         "无分页；过滤前可见记录超过 100 即 503/1008。排序：当前用户置顶优先、置顶时间降序、创建时间降序、标识降序。"),
         "KnowledgeListSuccess", "200", None, True),
        (KNOWLEDGE_BASE_CREATE_PATH, "post", "知识库管理", "创建知识库", ("仅 owner/admin/contributor 可创建；支持模型关联配置，未开放上传或检索，不外呼、不检测连接。"
         "已有 100 个时返回 400/1000。名称可重复，无幂等承诺，响应丢失后不建议自动重试。"
         "提交后审计失败不改变成功结果。"), "KnowledgeCreateSuccess", "201", "CreateKnowledgeBaseRequest", True),
        ("/health", "get", "服务健康", "检查应用存活", ("仅检查 HTTP 应用存活，不检查数据库、模型、存储或依赖就绪。"
         "诊断头不是可信认证信息。"), "HealthSuccess", "200", None, False),
    ]
    no_store = {"Cache-Control": {"description": "禁止缓存。", "schema": {"type": "string", "const": "no-store"}}}
    tenant = {"name": "X-Tenant-ID", "in": "header", "required": False,
              "description": "可选空间核对头；纯 ASCII 十进制数字，最多 19 位且值大于 0，允许前导零。"
              "仅核对当前空间，不能授予权限或切换空间；非法 400/1010，不匹配 403/1002。",
              "schema": {"type": "string", "pattern": "^[0-9]{1,19}$", "maxLength": 19,
                         "description": "数值须大于 0，不施加 int64 或前端安全整数限制。"}, "example": "0001"}
    for path, method, tag, summary, description, response, status, request, protected in definitions:
        content = {"schema": _ref(response), "examples": {"success": {"summary": "完整虚构成功示例",
                                                                                  "value": examples[response]}}}
        if response == "KnowledgeListSuccess":
            content["examples"]["empty"] = {"summary": "空列表", "value": {"success": True, "data": []}}
        headers = deepcopy(no_store) if path != "/health" else {
            "X-WeKnora-Implementation": {"description": "仅诊断实现来源，不是可信认证。",
                                         "schema": {"type": "string", "const": "python-fastapi"}}}
        operation = {"tags": [tag], "summary": summary, "description": description,
                     "security": [{"BearerAuth": []}] if protected else [],
                     "responses": {status: {"description": "成功。", "headers": headers,
                                            "content": {"application/json": content}}}}
        if request:
            operation["requestBody"] = {"required": True, "description": "application/json；严格字符串，禁止额外字段。",
                                        "content": {"application/json": {"schema": _ref(request)}}}
        if path in (f"{AUTH}/me", KNOWLEDGE, KNOWLEDGE_BASE_CREATE_PATH):
            operation["parameters"] = [deepcopy(tenant)]
        if protected:
            operation["description"] += (" Bearer 头须恰好两段，方案名大小写不敏感，令牌最多 4096 个 UTF-8 字节。"
                                         "在 Authorize 只输入令牌，不手写 Bearer 前缀。")
        operations[path, method] = operation
    operations[KNOWLEDGE, "get"]["parameters"].append({
        "name": "creator", "in": "query", "required": False,
        "description": "仅允许至多一个 creator，重复或其他查询参数返回 400/1000。按 GO_WHITESPACE 去首尾后小写："
        "mine 为非空创建者等于当前用户，others 为非空且不等于；all、空、省略和未知值均返回全部。"
        "历史空创建者仅在全部结果出现，creator_id 投影为空字符串。",
        "schema": {"type": "string", "default": "all"}, "example": "mine"})
    operations[KNOWLEDGE_BASE_CREATE_PATH, "post"]["requestBody"]["description"] += (
        " 不允许查询参数。媒体类型取分号前部分，去首尾空白后大小写不敏感地匹配 application/json；参数不参与匹配。"
        "最多 1 MiB，超限返回 400/1000（不是 413）。必须是 UTF-8 单个对象；拒绝重复键、非有限常量、"
        "孤立代理码点和尾随额外内容。体积限制先于令牌与空间头，随后查询、媒体类型、严格解析，最后才验证服务身份。"
        "严格类型等 ValidationError 统一为 Invalid knowledge base request；业务字段验证的具体错误保留。")
    for suffix in ("register", "login", "refresh"):
        operation = operations[f"{AUTH}/{suffix}", "post"]
        operation["description"] += " 请求体最多 8 KiB；媒体类型按分号前部分大小写不敏感匹配 application/json，不去首尾空白。"
        operation["requestBody"]["content"]["application/json"]["examples"] = {"request": {"value": {
            "RegisterRequest": {"username": "docs-user", "email": "docs-user@example.com", "password": ""},
            "LoginRequest": {"email": "docs-user@example.com", "password": ""},
            "RefreshRequest": {"refreshToken": REFRESH_TOKEN},
        }[operation["requestBody"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]],
            "summary": "虚构请求；密码留空以避免提供秘密，实际提交须满足密码规则"}}
    operations[KNOWLEDGE_BASE_CREATE_PATH, "post"]["requestBody"]["content"]["application/json"]["example"] = {
        "name": "虚构示例知识库", "description": "仅文档示例", "type": "document",
        "embedding_model_id": "", "summary_model_id": ""}
    create_operation = operations[KNOWLEDGE_BASE_CREATE_PATH, "post"]
    create_operation["description"] += " 关联字段省略或空串为未配置；非空在同事务重新授权用途和 active 支持配置。"
    create_operation["requestBody"]["content"]["application/json"].pop("example", None)
    create_operation["requestBody"]["content"]["application/json"]["examples"] = {
        "unconfigured": {"value": {"name": "虚构空知识库"}},
        "bindings": {"value": {"name": "虚构双绑定知识库", "embedding_model_id": "embedding-example",
                                  "summary_model_id": "summary-example"}}}
    create_operation["responses"]["201"]["content"]["application/json"]["examples"]["bindings"] = {
        "value": examples["KnowledgeBoundSuccess"]}
    for path, method in ((KNOWLEDGE, "get"),):
        operations[path, method]["description"] += " model_bindings 为未配置/已配置未检测/不可用三态；不返回参数、地址和凭据。"
        operations[path, method]["responses"]["200"]["content"]["application/json"]["examples"]["unavailable"] = {
            "value": {"success": True, "data": [examples["KnowledgeUnavailableSuccess"]["data"]]}}
    _add_error_metadata(operations)
    operations[KNOWLEDGE_DETAIL, "get"] = _build_detail_operation(tenant, no_store, examples)
    operations[KNOWLEDGE_DETAIL, "patch"] = _build_patch_operation(tenant, no_store, examples)
    return operations


def _build_detail_operation(tenant: dict[str, Any], no_store: dict[str, Any],
                            examples: dict[str, Any]) -> dict[str, Any]:
    """Keep detail errors separate from list capacity and create-only validation."""
    responses = {"200": {
        "description": "授权单资源读取成功；不存在不是 null、空对象或空列表。",
        "headers": deepcopy(no_store), "content": {"application/json": {
            "schema": _ref("KnowledgeDetailSuccess"),
            "examples": {"success": {"summary": "完整虚构详情；非零统计、个人置顶，无秘密",
                                     "value": examples["KnowledgeDetailSuccess"]}},
        }},
    }}
    errors = {
        "400": ("非法标识、任何查询项或框架参数验证为 1000；认证头格式错误保留 1010。", {
            "invalidID": (1000, "Invalid knowledge base ID"),
            "unsupportedQuery": (1000, "Unsupported knowledge base query parameters"),
            "invalidRequest": (1000, "Invalid knowledge base request"),
            "tokenTooLong": (1010, "Authentication token is too long"),
            "invalidTenant": (1010, "X-Tenant-ID must be a positive integer"),
        }),
        "401": ("访问令牌缺失、无效、过期或已撤销。", {
            "invalidToken": (1001, "Invalid or expired authentication token"),
        }),
        "403": ("与具体资源存在性无关的当前用户、空间、成员不可用或空间核对失败。", {
            "membershipUnavailable": (1002, "Current workspace or membership is unavailable"),
            "workspaceMismatch": (1002, "Current workspace does not match authentication"),
        }),
        "404": ("有效身份下跨空间、缺失、已删除、临时资源统一此状态及消息，隐藏存在性。", {
            "notFound": (1003, "knowledge base not found"),
        }),
        "500": ("损坏数据、查询或聚合失败及未预期异常；不返回内部细节。", {
            "storage": (1007, "Knowledge base storage failure"),
            "internal": (1007, "Internal knowledge base failure"),
        }),
        "503": ("数据库忙、锁、缺基线、配置缺失或合法超子集配置；损坏类型为 500。", {
            "unavailable": (1008, "Knowledge base service unavailable"),
            "unsupportedConfiguration": (1008, "Knowledge base configuration is outside supported scope"),
        }),
    }
    for status, (description, cases) in errors.items():
        response = _error_response(description, cases)
        response["content"]["application/json"]["schema"] = _ref("KnowledgeDetailError")
        responses[status] = response
    responses["405"] = {
        "description": "普通单段资源仅注册 GET/PATCH/DELETE，其他方法（含 HEAD/OPTIONS）返回框架式错误，无业务码。"
        "精确 /api/v1/knowledge-bases/create 是保留创建路径，其全部非 POST 方法改为 Allow: POST；"
        "该保留路径不是详情读取操作，不因动态路由或 UUID 校验而接管。",
        "headers": {**deepcopy(no_store), "Allow": {
            "description": "普通单段错误方法精确为 GET, PATCH, DELETE；精确保留 /create 非 POST 方法精确为 POST。",
            "schema": {"type": "string", "const": "GET, PATCH, DELETE"}, "example": "GET, PATCH, DELETE",
        }},
        "content": {"application/json": {
            "schema": _object("框架方法拒绝，不含 success/error 或业务码。", {
                "detail": _field("string", "固定框架消息。", const="Method Not Allowed"),
            }), "example": {"detail": "Method Not Allowed"},
        }},
    }
    return {
        "tags": ["知识库管理"], "summary": "获取知识库只读详情",
        "description": (
            "独立授权读取当前空间未删除、非临时的文档知识库；owner/admin/contributor/viewer 均可读，"
            "不要求当前用户是创建者，不以系统管理员身份绕过成员检查。访问令牌、撤销、用户、空间、"
            "有效成员及单资源读取共用单连接只读事务，以可信 tenant_id 与请求原标识限定查询。"
            "Authorization: Bearer <access> 须恰好两段，方案名大小写不敏感；令牌最多 4096 个 UTF-8 字节，"
            "只接受真实有效访问令牌，不接受接口密钥；Authorize 只输入令牌，不手写 Bearer 前缀。"
            "先提取 Bearer/空间头，再拒绝查询并校验标识；非法格式在未认证时不承诺错误优先级，"
            "无效令牌不会触发资源读取。拒绝全部解析出的查询项，包括 creator/agent_id/"
            "agent_source_tenant_id、重复项和空值；单独空查询标记可视为无参数。"
            "无请求正文合同，客户端不发送正文；后端不读取或缓冲正文，附带正文不参与语义。"
            "精确小写解码路径 /api/v1/knowledge-bases/create 为保留路径，全部非 POST 方法"
            "（含 GET/HEAD/OPTIONS/PUT/PATCH/DELETE/TRACE 及扩展方法）在鉴权、查询、标识验证、"
            "正文读取与下游路由前统一 405 {detail:\"Method Not Allowed\"}、精确 Allow: POST 及 no-store。"
            "POST /create 保持既有创建合同；不增加保留路径 GET/HEAD/OPTIONS 或全方法占位操作。"
            "其他单段资源错误方法为 405、Allow: GET, PATCH, DELETE（含 HEAD/OPTIONS，不自动支持 HEAD）；"
            "普通非法标识（如 /not-a-uuid、/CREATE）的 GET 仍为 400/1000，无凭据可先 401，"
            "不是方法错误。HEAD 无响应正文遵循服务端协议层规则。"
            "尾斜杠和嵌套未注册路径保留框架 404 {detail:\"Not Found\"}，不是业务资源 404，"
            "不改变 redirect_slashes=false。所有详情成功和错误均 Cache-Control: no-store。"
            "跨空间、缺失、删除和临时资源统一 404/1003 knowledge base not found，不全局探测存在性；"
            "这是与原版存在但未授权时可返回 403/1002 的明确差异。"
            "现已通过 PATCH 提供名称、描述和两个模型关联的编辑；仍排除组织共享、共享智能体、接口密钥、"
            "上传和问答，不声称完整兼容。"
            "公开字段集合有意等同当前列表，但不是列表缓存；仅当前已授权单资源复用限定聚合，"
            "最多既有 5 批查询，真实富化文档/分块/处理中/分享数量、当前用户置顶及可得创建者名。"
            "此列表式富化是相对原版详情的局部扩展；失败不以零值降级，不作列表容量探测。"
            "模型三态安全关联、固定禁用配置及 null 扩展组成当前成功子集；不可见绑定降级 unavailable，"
            "不暴露原因或名称，损坏仍为 500；active 不等于检测成功。profile_config 仅响应常量，"
            "不查询画像列或模型秘密，不外呼。秘密兼容字段必须为空；合法非空秘密或其他超子集配置为 503，"
            "损坏类型为 500，不序列化原值。能力/索引标记不表示模型或引擎可用。"
            "不新增详情正文限额或读取限流，原创建、认证和模型限制不变。"
        ),
        "security": [{"BearerAuth": []}],
        "parameters": [{
            "name": "id", "in": "path", "required": True,
            "description": "单路径段完整带连字符 UUID 文本；明确比原版一般字符串标识更窄。"
            "不裁剪、不转换大小写，按原文本精确查询；不匹配返回 400/1000 Invalid knowledge base ID。"
            "精确小写 create 是保留路径，不是资源标识。",
            "schema": {"type": "string", "pattern": DETAIL_ID_PATTERN},
            "example": examples["KnowledgeDetailSuccess"]["data"]["id"],
        }, deepcopy(tenant)],
        "responses": responses,
    }


def _build_patch_operation(tenant: dict[str, Any], no_store: dict[str, Any],
                           examples: dict[str, Any]) -> dict[str, Any]:
    """Describe four-field updates and safe association rejection contracts."""
    operation = _build_detail_operation(tenant, no_store, examples)
    operation["summary"] = "编辑知识库名称、描述与模型关联"
    operation["description"] = (
        "仅修改当前空间可见知识库的名称、描述及 Embedding/KnowledgeQA 关联，不是任意配置更新。仅有效访问令牌，不接受接口密钥；"
        "Authorization: Bearer <access> 须恰好两段，方案名大小写不敏感，最多 4096 个 UTF-8 字节；"
        "Authorize 只输入令牌，不手写 Bearer 前缀。X-Tenant-ID 仅核对当前空间，不切换空间或授予权限。"
        "真实令牌、撤销、启用用户、当前空间、有效成员、可见资源及写入共用单连接 BEGIN IMMEDIATE 短事务。"
        "先按可信空间查询未删除且非临时资源，再检查当前匹配成员：owner/admin 可改任意可见库；"
        "contributor 仅可改 creator_id 非空且等于本人的库；viewer 包括已降权创建者一律拒绝。"
        "历史空创建者仅 owner/admin 可改；系统管理员标记不绕过成员关系。跨空间、删除、临时和缺失统一"
        "404/1003 knowledge base not found，不作全局存在性探测。"
        "标识为完整带连字符 UUID，不裁剪或转换大小写，按原文本精确查询；拒绝全部解析出的查询项，"
        "含重复、空值、creator/agent_id/agent_source_tenant_id，单独空查询标记可视为无参数。"
        "仅 application/json，媒体类型取分号前部分去首尾空白后大小写不敏感匹配。UTF-8 单个 JSON 对象；"
        "拒绝顶层 null/数组、重复键、非有限常量、孤立代理码点、尾随数据、未知字段和显式 null/非字符串。"
        "name/description/embedding_model_id/summary_model_id 均可省略；省略保留原始存储值，"
        "包括历史 description NULL；描述不裁剪，空字符串清空。模型关联空串清空，不要求旧模型存在。"
        "仅显式非空关联在同事务重新授权，验证用途、active 与配置支持子集；不调用模型。"
        "name 按 GO_WHITESPACE 去边缘空白后为 1–255 个 Unicode 码点，description 为 0–4000 个码点，名称可重复。"
        "空对象和同值补丁也更新时间并审计；缺省字段不参与回写，未出现描述不会把 NULL 改为空字符串。"
        "授权后先检查原始配置：损坏为 500/1007，合法但超支持子集为 503/1008，不修复或默认化存储配置，"
        "不回显秘密。固定参数 CASE UPDATE 只改出现的四字段和 updated_at；归属、其他配置、计数保持。"
        "事务内真实重新读取并以至多既有 5 批元数据查询富化统计、个人置顶和可得创建者名；安全详情投影成功后才提交。"
        "提交前异常回滚；提交后以可信空间/用户/当前成员角色独立最佳努力记录 kb.updated，"
        "审计仅有有界名称和按 name,description,embedding_model_id,summary_model_id 排序的实际 changed_fields，不记录正文、描述或配置。"
        "空补丁/同值补丁的 changed_fields 为空，历史 NULL 与空描述比较相同；审计失败不反转成功，不重试业务写。"
        "只以实际 200、success=true 及合法安全详情单对象确认成功；客户端随后独立 GET 核对持久化。"
        "无 ETag/版本号、If-Match、幂等键或 409 协议；每个出现字段最后提交者覆盖，不声称原版有乐观锁。"
        "禁止自动重发 PATCH，包括 401；超时、断线、取消、5xx 或响应合同失配均视为结果未确认，先 GET 核对。"
        "GET 只证明读取时的值，不证明超时写未执行或迟到写不会完成，字段相等也不证明属于本次写。"
        "确认 200 后读取失败属于已保存但未读，不是保存失败；只重试读取，重新编辑必须是明确的新意图。"
        "正文按真实流块累计最多 1048576 字节，不信任 Content-Length；超限为 400/1000 而非 413，断开停止处理。"
        "限额先于认证头和完整身份校验；随后依次提取 Bearer/空间头、拒绝查询、校验标识、媒体类型、正文，"
        "再验证服务身份/资源/权限；畸形输入不保证认证优先，但无效身份不会读取资源。"
        "限额仅既有 POST /create 与非保留非空单段 PATCH；坏 UUID PATCH 也先限额，"
        "普通 GET、错方法、集合 PATCH、尾斜杠和嵌套不缓冲。精确小写解码 /api/v1/knowledge-bases/create "
        "全部非 POST（含 PATCH/HEAD/OPTIONS/TRACE 及扩展方法）在 receive/鉴权/下游前统一框架 405、"
        "Allow: POST、no-store；普通单段错方法为 405、Allow: GET, PATCH, DELETE，不自动开放 HEAD/OPTIONS。"
        "非保留坏标识的 GET/PATCH 是 400/1000（无凭据可先 401），/CREATE 不等于保留 create。"
        "尾斜杠/嵌套维持 redirect_slashes=false 的框架 404 {detail:\"Not Found\"}，无业务码；"
        "HEAD 无正文由协议层保证。所有业务成功/失败 no-store；不新增 413/422/429/409、限流桶或模型调用。"
        "旧 GET、列表、POST /create、认证及模型运行合同保持；不提供删除、上传、置顶或任意配置写入。"
    )
    operation["requestBody"] = {
        "required": True,
        "description": "最多 1 MiB 的严格 JSON 四字段部分更新；均可省略但不允许 null；关联空串清空。",
        "content": {"application/json": {
            "schema": _ref("PatchKnowledgeBaseRequest"),
            "examples": {
                "basics": {"summary": "同时修改名称与描述", "value": {"name": "虚构更新名称", "description": "新版描述"}},
                "nameOnly": {"summary": "省略描述保留原值", "value": {"name": "虚构更新名称"}},
                "clearDescription": {"summary": "空描述清空，名称保留", "value": {"description": ""}},
                "empty": {"summary": "空补丁仍更新时间并审计", "value": {}},
                "replace": {"summary": "仅替换嵌入关联，其余省略保留", "value": {"embedding_model_id": "embedding-example"}},
                "clear": {"summary": "清空失效旧关联，无需旧模型存在", "value": {"summary_model_id": ""}},
                "bindings": {"summary": "双关联", "value": {"embedding_model_id": "embedding-example", "summary_model_id": "summary-example"}},
            },
        }},
    }
    responses = operation["responses"]
    responses["200"]["description"] = "实际 200 才确认提交；data 为事务内真实读回并富化的严格安全详情。"
    success_example = deepcopy(examples["KnowledgeDetailSuccess"])
    success_example["data"].update(name="虚构更新名称", description="新版描述", updated_at="2026-01-01T00:00:01Z")
    bound_example = deepcopy(success_example)
    bound_example["data"].update({key: deepcopy(examples["KnowledgeBoundSuccess"]["data"][key])
                                  for key in ("embedding_model_id", "summary_model_id", "model_bindings")})
    cleared_example = deepcopy(bound_example)
    cleared_example["data"]["summary_model_id"] = ""
    cleared_example["data"]["model_bindings"]["summary"] = {
        "configured": False, "status": "unconfigured", "model": None}
    responses["200"]["content"]["application/json"]["examples"] = {
        "success": {"summary": "完整虚构更新读回；统计、置顶及创建者保持", "value": success_example},
        "bindings": {"summary": "双关联读回", "value": bound_example},
        "clear": {"summary": "清空摘要关联读回", "value": cleared_example}}
    bad = {
        "mediaType": (1000, "Content-Type must be application/json"),
        "unsupportedFields": (1000, "Unsupported knowledge base fields"),
        "emptyName": (1000, "name cannot be empty"),
        "longName": (1000, "Knowledge base name exceeds 255 characters"),
        "longDescription": (1000, "Knowledge base description exceeds 4000 characters"),
        "bodyTooLarge": (1000, "Knowledge base request body exceeds 1 MiB"),
    }
    responses["400"]["description"] = (
        "非法标识、任意查询、媒体类型、未知字段、严格 JSON/类型/Unicode、名称/描述边界或流式超限为 1000；"
        "认证头边界保留 1010。所有固定消息见命名示例；无 413/422。")
    responses["400"]["content"]["application/json"]["examples"].update(
        _error_response("", bad)["content"]["application/json"]["examples"])
    responses["403"]["description"] = "当前空间/成员不可用或空间头不匹配；可见资源另须满足成员/创建者写权限矩阵。"
    responses["403"]["content"]["application/json"]["examples"].update(
        _error_response("", {"updateDenied": (1002, "Knowledge base update is not permitted")})[
            "content"]["application/json"]["examples"])
    responses["400"]["content"]["application/json"]["examples"].update(_error_response("", {
        "modelID": (1000, "Invalid knowledge base model ID"),
        "modelType": (1000, "Knowledge base model type does not match purpose")})["content"]["application/json"]["examples"])
    responses["404"]["content"]["application/json"]["examples"].update(_error_response("", {
        "modelNotFound": (1003, "Knowledge base model not found")})["content"]["application/json"]["examples"])
    responses["503"]["content"]["application/json"]["examples"].update(_error_response("", {
        "modelScope": (1008, "Knowledge base model configuration is outside supported scope")})["content"]["application/json"]["examples"])
    responses["500"]["description"] = "损坏存储、更新/真实读回/聚合/安全投影/提交失败或未预期异常；不输出内部细节。"
    return operation


def _add_error_metadata(operations: dict[tuple[str, str], dict[str, Any]]) -> None:
    """List only observable error messages and statuses for each operation."""
    unauthorized = {"invalidToken": (1001, "Invalid or expired authentication token")}
    workspace = {"membershipUnavailable": (1002, "Current workspace or membership is unavailable")}
    mismatch = {"workspaceMismatch": (1002, "Current workspace does not match authentication")}
    tenant_invalid = {"invalidTenant": (1010, "X-Tenant-ID must be a positive integer")}
    too_long = {"tokenTooLong": (1010, "Authentication token is too long")}
    for (path, method), operation in operations.items():
        responses = operation["responses"]
        if path == "/health":
            responses["500"] = _error_response("未预期异常经现有全局处理器处理。", {
                "internal": (1007, "Internal authentication failure")})
            continue
        knowledge = path in (KNOWLEDGE, KNOWLEDGE_BASE_CREATE_PATH)
        suffix = path.rsplit("/", 1)[-1]
        bad = {}
        if knowledge:
            bad.update(tenant_invalid)
            bad.update(too_long)
            bad["unsupportedQuery"] = (1000, "Unsupported knowledge base query parameters")
            # The global RequestValidationError / HTTP 400 handlers also normalize to this message.
            bad["invalidRequest"] = (1000, "Invalid knowledge base request")
            if method == "post":
                bad.update({
                    "mediaType": (1000, "Content-Type must be application/json"),
                    "unsupportedFields": (1000, "Unsupported knowledge base fields"),
                    "emptyName": (1000, "name cannot be empty"),
                    "longName": (1000, "Knowledge base name exceeds 255 characters"),
                    "longDescription": (1000, "Knowledge base description exceeds 4000 characters"),
                    "unsupportedType": (1000, "Unsupported knowledge base type"),
                    "modelID": (1000, "Invalid knowledge base model ID"),
                    "modelType": (1000, "Knowledge base model type does not match purpose"),
                    "bodyTooLarge": (1000, "Knowledge base request body exceeds 1 MiB"),
                    "capacity": (1000, "Knowledge base limit reached"),
                    "storageBinding": (1000, "storage backend is unavailable"),
                })
        else:
            bad["invalidParameters"] = (1010, "Invalid request parameters")
            if suffix in ("register", "login", "refresh"):
                bad["mediaType"] = (1010, "Content-Type must be application/json")
            if suffix == "register":
                bad["duplicateAccount"] = (1000, "Email or username already registered")
            if suffix in ("me", "logout"):
                bad.update(too_long)
            if suffix == "me":
                bad.update(tenant_invalid)
            if suffix == "logout":
                bad["missingBearer"] = (1010, "Bearer authentication token is required")
        responses["400"] = _error_response("请求无效；各命名示例对应真实可见分支。", bad)
        if suffix != "register":
            responses["401"] = _error_response("未认证；登录还保留无 error 的凭据失败结构。" if suffix == "login"
                                               else "令牌缺失、无效、过期、已消费或不匹配。",
                                               deepcopy(unauthorized), login=suffix == "login")
        if knowledge or suffix in ("login", "refresh", "me"):
            forbidden = deepcopy(workspace)
            if knowledge or suffix == "me":
                forbidden.update(mismatch)
            if knowledge and method == "post":
                forbidden["roleDenied"] = (1002, "Knowledge base creation is not permitted")
            responses["403"] = _error_response("当前空间或成员不可用、不匹配，或无创建权限。", forbidden)
        if not knowledge:
            responses["413"] = _error_response("认证路径所有方法均受请求体上限约束，包括 me 和 logout。", {
                "bodyTooLarge": (1010, "Request body exceeds 8 KiB")})
            if suffix in ("register", "login", "refresh"):
                limited = {"rateLimited": (1006, "Authentication rate limit exceeded; retry later")}
                if suffix in ("register", "login"):
                    limited["passwordCapacity"] = (1006, "Password computation capacity exceeded; retry later")
                responses["429"] = _error_response("认证限流或密码计算槽不足。", limited, retry=True)
        responses["500"] = _error_response("存储或内部失败，不暴露异常细节。", {
            "storage": (1007, "Knowledge base storage failure" if knowledge else "Authentication storage failure"),
            "internal": (1007, "Internal knowledge base failure" if knowledge else "Internal authentication failure"),
        })
        unavailable = {"unavailable": (1008, "Knowledge base service unavailable" if knowledge else
                                      "Authentication unavailable; initialize an owned authentication database")}
        if knowledge:
            unavailable["unsupportedConfiguration"] = (1008, "Knowledge base configuration is outside supported scope")
            if method == "post":
                responses["404"] = _error_response("所选模型不可见，不透露存在性。", {
                    "modelNotFound": (1003, "Knowledge base model not found")})
                unavailable["modelScope"] = (1008, "Knowledge base model configuration is outside supported scope")
            if method == "get":
                unavailable["listCapacity"] = (1008, "Knowledge base list exceeds supported capacity")
        responses["503"] = _error_response(
            "数据库忙、锁、无法打开、配置缺失或基线不符等不可用；知识库合法但超子集的配置也不可用，损坏配置为 500。",
            unavailable)


def build_openapi(application: FastAPI) -> dict[str, Any]:
    """Build metadata lazily and cache only on this application instance."""
    if application.openapi_schema is not None:
        return application.openapi_schema
    schema = deepcopy(get_openapi(
        title=application.title, version=application.version, openapi_version=application.openapi_version,
        summary=application.summary, description=application.description, routes=application.routes,
        webhooks=application.webhooks.routes, tags=application.openapi_tags, servers=application.servers,
        terms_of_service=application.terms_of_service, contact=application.contact, license_info=application.license_info,
        separate_input_output_schemas=application.separate_input_output_schemas,
        external_docs=application.openapi_external_docs,
    ))
    overview = (
        "当前提供账户与认证、当前空间的空文档知识库创建与列表、独立详情与名称描述及模型配置关联编辑，以及 HTTP 存活检查。active 不表示检测成功，不外呼。"
        "不提供文档上传、模型调用、检索、空间切换或依赖就绪检查；兼容配置与能力标记不代表引擎已就绪。\n\n"
        "所有示例均为固定虚构数据；示例令牌不可用，秘密字段为空。Authorize 只输入令牌，不手写 Bearer 前缀。"
        "认证和知识库成功及失败均有 Cache-Control: no-store，认证 429 另有 Retry-After: 60。"
        "业务错误码与 HTTP 状态不同；框架 404/405 返回 {\"detail\":\"...\"}，没有业务码，405 保留 Allow 头。"
        "认证参数错误为 400 而非默认 422；数据库不可用为 503，健康接口不据此返回 503。"
    )
    schema["info"]["description"] = "\n\n".join(filter(None, (schema["info"].get("description"), overview)))
    tags = schema.setdefault("tags", [])
    for name, description in (("账户与认证", "账户创建、登录、刷新、当前身份与退出。"),
                              ("知识库管理", "当前空间空文档知识库管理兼容子集。"),
                              ("服务健康", "仅 HTTP 应用存活诊断。")):
        if not any(tag["name"] == name for tag in tags):
            tags.append({"name": name, "description": description})
    components = schema.setdefault("components", {})
    components.setdefault("schemas", {}).update(_build_request_schemas())
    components["schemas"].update(_build_response_schemas())
    components.setdefault("securitySchemes", {})["BearerAuth"] = {
        "type": "http", "scheme": "bearer", "bearerFormat": "JWT",
        "description": "在 Authorize 使用邮箱密码登录并自动授权；手动备选只输入令牌，不手写 Bearer 前缀。"
        "授权仅存当前页面内存，撤销文档授权不会注销服务器会话。me 和知识库仅接受有效访问令牌；"
        "logout 接受访问或刷新令牌，包括可匹配记录的过期或撤销令牌。",
    }
    for (path, method), metadata in _build_operation_metadata().items():
        operation = schema["paths"][path][method]
        operation.update(deepcopy({key: value for key, value in metadata.items() if key != "responses"}))
        operation.setdefault("responses", {}).pop("422", None)
        operation["responses"].update(deepcopy(metadata["responses"]))
    application.openapi_schema = schema
    return schema


def install_openapi(application: FastAPI) -> None:
    """Install an instance-local generator after every application route is registered."""
    def custom_openapi() -> dict[str, Any]:
        return build_openapi(application)

    application.openapi = custom_openapi
