"""Publish the final, application-local knowledge document OpenAPI layer."""

from copy import deepcopy

from fastapi import FastAPI

from app.api.schemas.knowledge import DocumentView
from app.domain.knowledge import DOWNLOAD_PATH, ERRORS, LIBRARY_PATH, UPLOAD_PATH

TAG = "知识库文档"
COMMON = (
    "token_length",
    "tenant_header",
    "request",
    "token",
    "tenant_match",
    "membership",
    "missing",
    "storage",
    "unavailable",
)
NO_STORE = {"Cache-Control": {"description": "禁止缓存业务响应。", "schema": {"const": "no-store"}}}


def _field(description: str, **schema) -> dict:
    return {"description": description, **schema}


def _object(description: str, **properties) -> dict:
    return _field(
        description,
        type="object",
        properties=properties,
        required=list(properties),
        additionalProperties=False,
    )


def _document(description: str) -> dict:
    return {"$ref": "#/components/schemas/DocumentView", "description": description}


def document_schemas() -> dict:
    return {
        "DocumentView": DocumentView.model_json_schema(),
        "KnowledgeUpload": _object(
            "已确认保存原件，不启动解析。",
            success=_field("成功标志。", const=True),
            data=_document("已持久化的新文档。"),
        ),
        "KnowledgeList": _object(
            "在授权读快照取得的分页。",
            success=_field("成功标志。", const=True),
            data=_field("当前页安全元数据。", type="array", items=_document("授权文档。")),
            total=_field("当前库未删除文档数。", type="integer", minimum=0),
            page=_field("当前页号。", type="integer", minimum=1, maximum=10001),
            page_size=_field("当前页大小。", type="integer", minimum=1, maximum=100),
        ),
        "KnowledgeDuplicate": _object(
            "同库同类型、同摘要的既有文档；无更新。",
            success=_field("拒绝标志。", const=False),
            message=_field("固定重复提示。", const="Duplicate file"),
            data=_document("匹配的既有文档。"),
            code=_field("固定重复标识。", const="duplicate_file"),
        ),
    }


def _error(codes, messages) -> dict:
    return _object(
        "固定业务错误信封，不回显输入或内部异常。",
        success=_field("失败标志。", const=False),
        error=_object(
            "固定错误对象。",
            code=_field("业务错误码。", type="integer", enum=codes),
            message=_field("固定错误文案。", type="string", enum=messages),
            details=_field("不暴露详细信息。", type="null"),
        ),
    )


def _json(description: str, schema: dict, headers=NO_STORE) -> dict:
    return {
        "description": description,
        "headers": headers,
        "content": {"application/json": {"schema": schema}},
    }


def _errors(keys: tuple[str, ...], duplicate=False) -> dict:
    parts = {}
    for key in keys:
        status, code, message = ERRORS[key]
        codes, messages = parts.setdefault(str(status), ([], []))
        if code not in codes:
            codes.append(code)
        messages.append(message)
    results = {}
    for status, (codes, messages) in parts.items():
        schema = _error(codes, messages)
        if status == "409" and duplicate:
            schema = {
                "description": "重复、配额不足或存储配置不支持。",
                "oneOf": [
                    {
                        "$ref": "#/components/schemas/KnowledgeDuplicate",
                        "description": "内容重复的专用信封。",
                    },
                    schema,
                ],
            }
        results[status] = _json("受控业务拒绝或存储故障。", schema)
    return results


def _parameter(name: str, location: str, description: str, required=False, **schema) -> dict:
    return {"name": name, "in": location, "description": description, "required": required, "schema": schema}


def document_operations() -> dict:
    tenant = _parameter(
        "X-Tenant-ID", "header", "可选的真实工作空间一致性断言，不授予权限。", type="integer", minimum=1
    )
    kb = _parameter(
        "id", "path", "知识库 UUID，保持原始大小写，不接受空白。", True, type="string", format="uuid"
    )
    doc = _parameter(
        "id", "path", "文档 UUID，保持原始大小写，不接受空白。", True, type="string", format="uuid"
    )
    page = _parameter(
        "page",
        "query",
        "每个键至多一次，正 ASCII 十进制；组合偏移最多 10000。",
        type="integer",
        minimum=1,
        maximum=10001,
        default=1,
    )
    size = _parameter(
        "page_size",
        "query",
        "每页条数，不接受额外查询参数。",
        type="integer",
        minimum=1,
        maximum=100,
        default=20,
    )
    upload_data = _object(
        "仅单文件及可选文件名，拒绝重复字段、嵌套表单和歧义媒体头。",
        file=_field(
            "原始 UTF-8 字节，最多 1048576 字节，非空白；正文总量最多 1064960 字节。",
            type="string",
            format="binary",
        ),
        fileName=_field(
            "可选的 UTF-8 真实名称，最多 255 字节。浏览器中 file 的 part 名称固定"
            "为 upload.txt，真实名称放此字段；省略或空串使用字面 filename。",
            type="string",
            maxLength=255,
        ),
    )
    upload_data["required"] = ["file"]
    attach_headers = {
        "Cache-Control": {"description": "仅私有且不可缓存。", "schema": {"const": "private, no-store"}},
        "X-Content-Type-Options": {"description": "禁用内容嗅探。", "schema": {"const": "nosniff"}},
        "Content-Disposition": {
            "description": "附件，ASCII 安全回退名与百分号编码的 UTF-8 原名。",
            "schema": {"type": "string"},
        },
        "Content-Length": {
            "description": "原件的实际完整字节数。",
            "schema": {"type": "integer", "minimum": 1, "maximum": 1048576},
        },
    }
    list_headers = {
        **NO_STORE,
        "X-WeKnora-Can-Upload": {
            "description": "当前角色和已知配置允许上传，不保证磁盘或配额。",
            "schema": {"type": "string", "enum": ["true", "false"]},
        },
    }
    common = {"tags": [TAG], "security": [{"BearerAuth": []}]}
    return {
        UPLOAD_PATH: {
            "post": {
                **common,
                "operationId": "uploadKnowledge",
                "summary": "上传首份文本原件",
                "description": "当前空间普通文档库的所有者、管理员或贡献者创建者可写。不接收查询参数。"
                "仅 .md/.txt；先授权，再流式校验；不解压、不解析、不索引。",
                "parameters": [kb, tenant],
                "requestBody": {
                    "required": True,
                    "description": "有界 multipart 表单；字段名和名称均不做百分号解码。",
                    "content": {"multipart/form-data": {"schema": upload_data}},
                },
                "responses": {
                    "200": _json(
                        "原件已保存。",
                        {"$ref": "#/components/schemas/KnowledgeUpload", "description": "已确认的新文档。"},
                    ),
                    **_errors(
                        (
                            *COMMON,
                            "multipart",
                            "body_limit",
                            "file_limit",
                            "name",
                            "text",
                            "upload_role",
                            "quota",
                            "configuration",
                        ),
                        duplicate=True,
                    ),
                },
            }
        },
        LIBRARY_PATH: {
            "get": {
                **common,
                "operationId": "listKnowledgeDocuments",
                "summary": "列出知识库文档",
                "description": "当前空间可见文档，同一快照计数并排序，不读取正文。",
                "parameters": [kb, tenant, page, size],
                "responses": {
                    "200": _json(
                        "授权文档和分页。",
                        {"$ref": "#/components/schemas/KnowledgeList", "description": "安全分页信封。"},
                        list_headers,
                    ),
                    **_errors(COMMON),
                },
            }
        },
        DOWNLOAD_PATH: {
            "get": {
                **common,
                "operationId": "downloadKnowledge",
                "summary": "下载文本原件",
                "description": "当前空间贡献者及以上可以读取本功能绑定的原件，不要求创建者；只返回完整附件，"
                "不使用 Range 或条件响应，不读取旧路径或查询参数。",
                "parameters": [doc, tenant],
                "responses": {
                    "200": {
                        "description": "完整原始字节。",
                        "headers": attach_headers,
                        "content": {
                            "application/octet-stream": {
                                "schema": _field("未修改的原始字节。", type="string", format="binary")
                            }
                        },
                    },
                    **_errors((*COMMON, "download_role")),
                },
            }
        },
    }


def install_knowledge_openapi(app: FastAPI) -> None:
    previous = app.openapi
    cache = None

    def build_openapi() -> dict:
        nonlocal cache
        if cache is None:
            result = deepcopy(previous())
            result.setdefault("tags", []).append(
                {"name": TAG, "description": "独立授权的文本原件和安全元数据。"}
            )
            result.setdefault("components", {}).setdefault("schemas", {}).update(document_schemas())
            result["paths"].update(document_operations())
            cache = result
        return cache

    app.openapi = build_openapi
