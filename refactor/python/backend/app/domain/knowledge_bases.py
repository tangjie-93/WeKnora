"""Safe failures and fixed bounds for the empty knowledge-base subset."""

import re

BODY_LIMIT = 1024 * 1024
MAX_KNOWLEDGE_BASES = 100
KNOWLEDGE_BASE_PATH = "/api/v1/knowledge-bases"
KNOWLEDGE_BASE_CREATE_PATH = f"{KNOWLEDGE_BASE_PATH}/create"
KNOWLEDGE_BASE_DETAIL_PATH = f"{KNOWLEDGE_BASE_PATH}/{{id}}"
_KNOWLEDGE_BASE_ID = re.compile(
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
)
SUPPORTED_STORAGE = ("local", "minio", "cos", "tos", "s3", "oss", "ks3", "obs")
# Go unicode.IsSpace, not Python's broader str.isspace (which includes U+001C..001F).
GO_WHITESPACE = "\t\n\v\f\r \u0085                 　"


class KnowledgeBaseFailure(Exception):
    """Carry only a fixed safe message across the HTTP boundary."""

    def __init__(self, status: int, code: int, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def invalid(message: str = "Invalid knowledge base request") -> KnowledgeBaseFailure:
    return KnowledgeBaseFailure(400, 1000, message)


def validate_model_id(value):
    """Accept an empty clearing value or the complete existing model identifier."""
    from app.domain.models import MODEL_ID_PATTERN

    if type(value) is not str or (value and re.fullmatch(MODEL_ID_PATTERN, value) is None):
        raise invalid("Invalid knowledge base model ID")
    return value


def validate_knowledge_base_id(kb_id: str) -> None:
    """Require the complete UUID text without normalizing its case or whitespace."""
    if _KNOWLEDGE_BASE_ID.fullmatch(kb_id) is None:
        raise invalid("Invalid knowledge base ID")


def is_knowledge_operation_path(path: str) -> bool:
    """Match the collection and one nonempty segment, never nested or trailing paths."""
    if path in (KNOWLEDGE_BASE_PATH, KNOWLEDGE_BASE_CREATE_PATH):
        return True
    prefix, separator, segment = path.rpartition("/")
    return bool(separator and prefix == KNOWLEDGE_BASE_PATH and segment)


def is_knowledge_resource_path(path: str) -> bool:
    """Match one non-reserved resource segment without validating its identifier."""
    prefix, separator, segment = path.rpartition("/")
    return bool(separator and prefix == KNOWLEDGE_BASE_PATH and segment and segment != "create")


def not_found() -> KnowledgeBaseFailure:
    """Hide whether a resource exists outside the authorized visible subset."""
    return KnowledgeBaseFailure(404, 1003, "knowledge base not found")


def storage_failure() -> KnowledgeBaseFailure:
    return KnowledgeBaseFailure(500, 1007, "Knowledge base storage failure")


def unsupported_configuration() -> KnowledgeBaseFailure:
    return KnowledgeBaseFailure(503, 1008, "Knowledge base configuration is outside supported scope")
