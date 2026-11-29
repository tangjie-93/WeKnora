"""Frozen model HTTP boundaries, limits and non-secret failures."""

import re

MODEL_PATH = "/api/v1/models"
MODEL_SAVE_PATH = f"{MODEL_PATH}/save"
MODEL_PROVIDERS_PATH = f"{MODEL_PATH}/providers"
MODEL_CHECK_PATHS = {
    "/api/v1/initialization/remote/check": "KnowledgeQA",
    "/api/v1/initialization/embedding/test": "Embedding",
    "/api/v1/initialization/rerank/check": "Rerank",
}
BODY_LIMIT = 16384
MAX_MODELS = 100
MAX_DATABASE_MODELS = 1000
MODEL_TYPES = ("KnowledgeQA", "Embedding", "Rerank")
PROVIDER_IDS = ("openai", "deepseek", "aliyun", "siliconflow", "generic")
MODEL_ID_PATTERN = r"[A-Za-z0-9][A-Za-z0-9._:-]{0,63}"
CHECK_REASONS = (
    "ok", "auth_failed", "permission_denied", "model_or_protocol_unsupported",
    "timeout", "rate_limited", "upstream_unavailable", "invalid_response",
)


def is_model_operation_path(path, method=None):
    """Match only model resources and the three frozen initialization operations."""
    if path == MODEL_PATH:
        methods = ("GET", "POST")
    elif path == MODEL_SAVE_PATH or path in MODEL_CHECK_PATHS:
        methods = ("POST",)
    elif path == MODEL_PROVIDERS_PATH or re.fullmatch(
            rf"{MODEL_PROVIDERS_PATH}/[A-Za-z0-9_-]{{1,64}}", path):
        methods = ("GET",)
    elif re.fullmatch(rf"{MODEL_PATH}/{MODEL_ID_PATTERN}/credentials", path):
        methods = ("PUT",)
    elif re.fullmatch(rf"{MODEL_PATH}/{MODEL_ID_PATTERN}/credentials/[A-Za-z0-9_-]{{1,64}}", path):
        methods = ("DELETE",)
    else:
        return False
    return method is None or method in methods


class ModelFailure(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def invalid(message="Invalid model request"):
    return ModelFailure(400, 1000, message)


def storage_failure():
    return ModelFailure(500, 1007, "Model storage failure")


def unsupported_configuration():
    return ModelFailure(503, 1008, "Model configuration is outside supported scope")
