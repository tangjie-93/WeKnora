"""Frozen provider catalog; no upstream discovery or user-defined protocols."""

from app.domain.models import ModelFailure, invalid

MODEL_TYPES = ("KnowledgeQA", "Embedding", "Rerank")
DASHSCOPE_RERANK_PATH = "/api/v1/services/rerank/text-rerank/text-rerank"
# Protocol support, not a claim that every named model or live endpoint was verified.
PROVIDERS = {
    "openai": ("OpenAI", MODEL_TYPES[:2], "https://api.openai.com/v1"),
    "deepseek": ("DeepSeek", MODEL_TYPES[:1], "https://api.deepseek.com/v1"),
    "aliyun": ("通义千问", MODEL_TYPES, "https://dashscope.aliyuncs.com/compatible-mode/v1"),
    "siliconflow": ("硅基流动", MODEL_TYPES, "https://api.siliconflow.cn/v1"),
    "generic": ("自定义兼容", MODEL_TYPES, ""),
}


def validate_combination(provider, model_type):
    """Reject unsupported provider/type pairs instead of guessing a protocol."""
    if provider not in PROVIDERS or model_type not in PROVIDERS[provider][1]:
        raise invalid("Unsupported model provider or type")


def _provider(provider, can_manage):
    label, types, base = PROVIDERS[provider]
    urls = {kind: base for kind in types}
    if provider == "aliyun":
        urls["Rerank"] = f"https://dashscope.aliyuncs.com{DASHSCOPE_RERANK_PATH}"
    description = "仅支持目录所列文本协议；检测可能产生费用，未检测也可保存。"
    if provider == "generic":
        description += "重排仅支持 Cohere 兼容格式，并非 OpenAI 标准。"
    return {
        "value": provider, "label": label, "description": description,
        "api": "openai-completions", "auth": "bearer", "requiresAuth": provider != "generic",
        "defaultUrls": urls if can_manage else None, "modelTypes": list(types),
        "thinking": {"format": "", "levels": []}, "order": list(PROVIDERS).index(provider),
        "extraFields": [], "credentialLabels": [], "models": [],
    }


def provider_catalog(model_type=None, can_manage=False):
    """Return only implemented combinations and redact addresses for non-managers."""
    if model_type is not None and model_type not in MODEL_TYPES:
        raise invalid("Unsupported model type")
    return [_provider(key, can_manage) for key, value in PROVIDERS.items()
            if model_type is None or model_type in value[1]]


def provider_detail(provider, model_type=None, can_manage=False, keyword=""):
    """Return one static provider; keyword never triggers a network request."""
    if provider not in PROVIDERS:
        raise ModelFailure(404, 1003, "Model provider not found")
    if not isinstance(keyword, str) or len(keyword) > 200:
        raise invalid("Invalid provider keyword")
    if model_type is not None:
        validate_combination(provider, model_type)
    return _provider(provider, can_manage)
