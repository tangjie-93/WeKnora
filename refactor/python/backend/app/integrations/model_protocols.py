"""Fixed, minimal probe wire shapes and response-independent safe messages."""

import math
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from app.domain.models import invalid
from app.integrations.model_providers import DASHSCOPE_RERANK_PATH, validate_combination

MESSAGES = {
    "ok": "连接检测成功。", "auth_failed": "上游认证失败，请检查密钥。",
    "permission_denied": "上游拒绝访问，请检查权限。",
    "model_or_protocol_unsupported": "模型或协议不兼容。", "timeout": "连接检测超时。",
    "rate_limited": "上游请求受限，请稍后重试。",
    "upstream_unavailable": "上游服务暂不可用。", "invalid_response": "上游响应格式不符合协议。",
}
MAX_DIMENSION = 65536


class _UnsupportedContent(ValueError):
    """Assistant returned only reasoning or no usable text within the fixed budget."""


@dataclass(frozen=True, repr=False)
class Probe:
    url: str
    body: dict = field(repr=False)
    api_key: str = field(repr=False)


def build_probe(snapshot):
    """Build one POST, without options, scripts, or arbitrary user headers."""
    provider, kind = snapshot["provider"], snapshot["model_type"]
    validate_combination(provider, kind)
    base, name, key = snapshot["base_url"], snapshot["model_name"], snapshot["api_key"]
    if not isinstance(base, str) or not base or len(base) > 2048:
        raise invalid("Invalid model address")
    if not isinstance(name, str) or not name.strip() or len(name) > 255:
        raise invalid("Invalid model name")
    if not isinstance(key, str) or len(key) > 4096 or any(not 33 <= ord(c) <= 126 for c in key):
        raise invalid("Invalid model credential")
    if key.startswith("enc:") or "***" in key or "••" in key:
        raise invalid("Invalid model credential")
    if provider != "generic" and not key:
        raise invalid("Model credential is required")
    base = base.removesuffix("/")
    if kind == "KnowledgeQA":
        token_field = "max_completion_tokens" if provider in ("openai", "aliyun") else "max_tokens"
        return Probe(base + "/chat/completions", {
            "model": name, "messages": [{"role": "user", "content": "Reply OK."}],
            "stream": False, token_field: 64,
        }, key)
    if kind == "Embedding":
        return Probe(base + "/embeddings", {
            "model": name, "input": ["hello"], "encoding_format": "float",
        }, key)
    if provider == "aliyun":
        try:
            path = urlsplit(base).path
        except ValueError:
            raise invalid("Invalid model address") from None
        if path != DASHSCOPE_RERANK_PATH:
            raise invalid("DashScope rerank requires its native endpoint")
        return Probe(base, {
            "model": name, "input": {"query": "hello", "documents": ["hello", "world"]},
            "parameters": {"top_n": 2, "return_documents": False},
        }, key)
    return Probe(base + "/rerank", {
        "model": name, "query": "hello", "documents": ["hello", "world"],
        "top_n": 2, "return_documents": False,
    }, key)


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


def validate_probe_response(model_type, provider, value):
    """Return dimension (or zero); raise only a local shape error."""
    if not isinstance(value, dict) or "error" in value:
        raise ValueError("Invalid probe response")
    if provider == "aliyun" and value.get("code") not in (None, ""):
        raise ValueError("Invalid probe response")
    if model_type == "KnowledgeQA":
        choices = value.get("choices")
        if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
            raise ValueError("Invalid probe response")
        message = choices[0].get("message")
        if not isinstance(message, dict) or message.get("role") != "assistant":
            raise ValueError("Invalid probe response")
        content = message.get("content")
        if content is None or (isinstance(content, str) and not content.strip()):
            raise _UnsupportedContent("Unsupported model protocol")
        if not isinstance(content, str):
            raise ValueError("Invalid probe response")
        return 0
    if model_type == "Embedding":
        data = value.get("data")
        if (not isinstance(data, list) or len(data) != 1 or not isinstance(data[0], dict)
                or type(data[0].get("index")) is not int or data[0]["index"] != 0):
            raise ValueError("Invalid probe response")
        vector = data[0].get("embedding")
        if (not isinstance(vector, list) or not 1 <= len(vector) <= MAX_DIMENSION
                or not all(_number(item) for item in vector)):
            raise ValueError("Invalid probe response")
        return len(vector)
    if model_type != "Rerank":
        raise ValueError("Invalid probe response")
    output = value.get("output") if provider == "aliyun" else value
    results = output.get("results") if isinstance(output, dict) else None
    if not isinstance(results, list) or len(results) != 2:
        raise ValueError("Invalid probe response")
    indexes = set()
    for item in results:
        if (not isinstance(item, dict) or type(item.get("index")) is not int
                or item["index"] not in (0, 1) or item["index"] in indexes
                or not _number(item.get("relevance_score")) or not 0 <= item["relevance_score"] <= 1):
            raise ValueError("Invalid probe response")
        indexes.add(item["index"])
    return 0


def check_result(reason, model_type, dimension=0):
    """Never copy upstream text, status bodies, URLs, or exception messages."""
    result = {"available": reason == "ok", "message": MESSAGES[reason], "reason": reason}
    if model_type == "Embedding":
        result["dimension"] = dimension if reason == "ok" else 0
    return result


def map_upstream_result(status, model_type, provider, value=None):
    """Map statuses and fixed DashScope codes before strict business validation."""
    reason = {401: "auth_failed", 403: "permission_denied", 408: "timeout", 429: "rate_limited"}.get(status)
    if reason is None and status in (400, 404, 405, 422):
        reason = "model_or_protocol_unsupported"
    if reason is None and 500 <= status <= 599:
        reason = "upstream_unavailable"
    if reason is None and status != 200:
        reason = "invalid_response"
    if reason is None and provider == "aliyun" and isinstance(value, dict):
        code = value.get("code")
        if code not in (None, ""):
            if code in ("InvalidApiKey", "InvalidApiKeyError", "InvalidAccessKeyId"):
                reason = "auth_failed"
            elif code in ("AccessDenied", "Forbidden"):
                reason = "permission_denied"
            elif code in ("Throttling", "Throttling.RateQuota"):
                reason = "rate_limited"
            elif code in ("InternalError", "ServiceUnavailable"):
                reason = "upstream_unavailable"
            else:
                reason = "model_or_protocol_unsupported"
    if reason:
        return check_result(reason, model_type)
    try:
        dimension = validate_probe_response(model_type, provider, value)
    except _UnsupportedContent:
        return check_result("model_or_protocol_unsupported", model_type)
    except (ValueError, TypeError, OverflowError):
        return check_result("invalid_response", model_type)
    return check_result("ok", model_type, dimension)
