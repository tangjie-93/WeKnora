"""Exact document wire projection shared by upload, list and duplicate."""

import re
import unicodedata
from datetime import UTC, datetime
from sqlite3 import Row
from typing import Literal
from urllib.parse import quote

from pydantic import BaseModel, ConfigDict, Field

from app.domain.knowledge import (
    MAX_FILE_SIZE,
    SHA256_PATTERN,
    failure,
    original_marked,
    parse_original_binding,
    safe_file_name,
    valid_document_id,
)

DOC_TYPES = ("file", "url", "manual", "faq")
PARSE_STATES = (
    "unprocessed",
    "pending",
    "processing",
    "finalizing",
    "completed",
    "failed",
    "deleting",
    "cancelled",
)
ENABLE_STATES = ("disabled", "enabled")
TYPE_PATTERN = r"^[a-z0-9][a-z0-9_+-]{0,31}$"
MAX_SAFE_INTEGER = 9007199254740991
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


class DocumentView(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    id: str = Field(description="持久化文档标识，精确匹配。", json_schema_extra={"format": "uuid"})
    knowledge_base_id: str = Field(description="当前授权知识库标识。", json_schema_extra={"format": "uuid"})
    type: Literal["file", "url", "manual", "faq", "unknown"] = Field(
        description="文档种类；未知旧值归为未知。"
    )
    title: str = Field(max_length=255, description="仅供文本展示的安全标题，最多 1020 个 UTF-8 字节。")
    file_name: str | None = Field(description="安全单段名，最多 255 个 UTF-8 字节；不安全旧值为空。")
    file_type: str | None = Field(description="无点的小写安全扩展名或旧标签。")
    file_size: int | None = Field(ge=0, le=MAX_SAFE_INTEGER, description="原件字节数；不可解释旧值为空。")
    parse_status: Literal[
        "unprocessed",
        "pending",
        "processing",
        "finalizing",
        "completed",
        "failed",
        "deleting",
        "cancelled",
        "unknown",
    ] = Field(description="已持久化解析状态。")
    enable_status: Literal["disabled", "enabled", "unknown"] = Field(description="已持久化启用状态。")
    created_at: str | None = Field(description="UTC 创建时间；不可解释旧值为空。")
    can_download: bool = Field(description="当前角色有读取绑定原件权限；不探测磁盘。")


def _created_time(raw: str | None) -> datetime | None:
    if not isinstance(raw, str) or not 1 <= len(raw) <= 64:
        return None
    try:
        value = datetime.fromisoformat(raw)
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    except (ValueError, OverflowError):
        return None


def created_at_sort_key(raw: str | None) -> int | None:
    value = _created_time(raw)
    if value is None:
        return None
    diff = value - EPOCH
    return (diff.days * 86400 + diff.seconds) * 1000000 + diff.microseconds


def _title(value: object) -> str:
    if (
        isinstance(value, str)
        and value.strip()
        and len(value) <= 255
        and not any(ch in "/\\:" or unicodedata.category(ch) in ("Cc", "Cf", "Cs") for ch in value)
        and len(value.encode("utf-8")) <= 1020
    ):
        return value
    return "未命名文档"


def _file_type(raw: object) -> str | None:
    if isinstance(raw, str) and len(raw) <= 32 and re.fullmatch(TYPE_PATTERN, raw.lower(), re.ASCII):
        return raw.lower()
    return None


def project_document(row: Row, *, may_download: bool) -> DocumentView:
    id, kb_id = row["id"], row["knowledge_base_id"]
    if not valid_document_id(id) or not valid_document_id(kb_id):
        raise failure("storage")
    kind = row["type"] if row["type"] in DOC_TYPES else "unknown"
    parsed = row["parse_status"] if row["parse_status"] in PARSE_STATES else "unknown"
    enabled = row["enable_status"] if row["enable_status"] in ENABLE_STATES else "unknown"
    title = _title(row["title"])
    name = row["file_name"] if safe_file_name(row["file_name"]) else None
    format_ = _file_type(row["file_type"])
    length = (
        row["file_size"]
        if type(row["file_size"]) is int and 0 <= row["file_size"] <= MAX_SAFE_INTEGER
        else None
    )
    created = _created_time(row["created_at"])
    marked = original_marked(row["source"], row["file_path"])
    if marked and (
        parse_original_binding(id, row["source"], row["file_path"]) is None
        or kind != "file"
        or name is None
        or title != name
        or format_ not in ("md", "txt")
        or row["file_type"] != format_
        or name.rpartition(".")[0] == ""
        or name.rpartition(".")[2].lower() != format_
        or length is None
        or not 1 <= length <= MAX_FILE_SIZE
        or created is None
        or parsed == "unknown"
        or enabled == "unknown"
        or row["valid_hash"] != 1
    ):
        raise failure("storage")
    return DocumentView(
        id=id,
        knowledge_base_id=kb_id,
        type=kind,
        title=title,
        file_name=name,
        file_type=format_,
        file_size=length,
        parse_status=parsed,
        enable_status=enabled,
        created_at=created.isoformat().replace("+00:00", "Z") if created else None,
        can_download=may_download and marked,
    )


def make_attachment_headers(filename: str, file_type: str, size: int) -> dict[str, str]:
    encoded = quote(filename, safe="", encoding="utf-8", errors="strict")
    return {
        "Content-Type": "application/octet-stream",
        "Content-Length": str(size),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": f"attachment; filename=\"download.{file_type}\"; filename*=UTF-8''{encoded}",
    }


def is_sha256(value: object) -> bool:
    return isinstance(value, str) and SHA256_PATTERN.fullmatch(value) is not None
