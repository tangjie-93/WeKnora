"""FastAPI application entry point for the minimal Python backend."""

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.openapi.docs import get_swagger_ui_oauth2_redirect_html
from fastapi.responses import HTMLResponse
from starlette.exceptions import HTTPException

from app.api.model_openapi import install_model_openapi
from app.api.openapi import install_openapi
from app.api.routes.auth import router
from app.api.routes.knowledge_bases import handle_knowledge_failure
from app.api.routes.knowledge_bases import router as knowledge_router
from app.api.routes.models import (
    handle_auth_failure,
    handle_http_failure,
    handle_internal_failure,
    handle_model_failure,
    handle_validation_failure,
)
from app.api.routes.models import router as model_router
from app.api.swagger_docs import render_swagger_docs, swagger_auth_asset
from app.core.auth_limits import AuthBodyLimitMiddleware, AuthRequestLimits
from app.core.config import AuthSettings, load_auth_settings, load_secret
from app.core.knowledge_limits import KnowledgeBaseBodyLimitMiddleware
from app.core.model_limits import ModelBodyLimitMiddleware
from app.core.model_settings import ModelSettings, load_model_settings
from app.domain.auth import AuthFailure
from app.domain.knowledge_bases import KnowledgeBaseFailure
from app.domain.models import ModelFailure
from app.services.auth import AuthService
from app.services.knowledge_bases import KnowledgeBaseService
from app.services.model_checks import ModelCheckService
from app.services.models import ModelService

IMPLEMENTATION_HEADER = "python-fastapi"
SWAGGER_STYLES = """<style>
body { margin: 0; }
.swagger-ui .info,
.swagger-ui .info hgroup.main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.swagger-ui .info { margin: 12px 0; }
.swagger-ui .info .title { font-size: 26px; }
.swagger-ui .info hgroup.main,
.swagger-ui .info .description,
.swagger-ui .info .description p { margin: 0; }
.swagger-ui .scheme-container { margin: 0; padding: 0 0 8px; box-shadow: none; }
.swagger-ui .auth-wrapper .authorize { margin: 0; }
.swagger-ui .opblock .opblock-summary-description { font-weight: 600; }
.swagger-ui .opblock .opblock-summary-path { font-weight: 600; }
@media (min-width: 850px) {
    .swagger-ui div:has(> .information-container + .scheme-container) {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        max-width: 1460px;
        margin: 0 auto;
    }
    .swagger-ui .information-container { flex: 1; width: auto; }
    .swagger-ui .scheme-container { padding: 0; }
    .swagger-ui div:has(> .information-container + .scheme-container) > :nth-child(n+3) { width: 100%; }
}
</style>"""
SWAGGER_OPERATION_LABELS = """<script>
(() => {
  const labels = {
    'GET /api/v1/knowledge-bases': '/api/v1/knowledge-bases · list',
    'POST /api/v1/knowledge-bases': '/api/v1/knowledge-bases · create',
    'GET /api/v1/models': '/api/v1/models · list',
    'POST /api/v1/models': '/api/v1/models · save',
  };
  const decorate = () => document.querySelectorAll('.opblock').forEach(block => {
    const method = block.querySelector('.opblock-summary-method')?.textContent?.trim();
    const path = block.querySelector('.opblock-summary-path')?.textContent?.trim();
    const label = labels[`${method} ${path}`];
    const pathNode = block.querySelector('.opblock-summary-path');
    if (label && pathNode && pathNode.textContent !== label) pathNode.textContent = label;
  });
  new MutationObserver(decorate).observe(document.body, { childList: true, subtree: true });
  decorate();
})();
</script>"""


def swagger_docs(request: Request) -> HTMLResponse:
    """Render FastAPI's Swagger page with compact spacing."""
    return render_swagger_docs(request, styles=SWAGGER_STYLES, operation_labels=SWAGGER_OPERATION_LABELS)


def swagger_ui_redirect(_request: Request) -> HTMLResponse:
    """Serve the redirect page used by the Swagger UI."""
    return get_swagger_ui_oauth2_redirect_html()


def create_app(
    auth_settings: AuthSettings | None = None, model_settings: ModelSettings | None = None,
) -> FastAPI:
    """Keep public health independent of explicit auth database initialization."""
    application = FastAPI(redirect_slashes=False, docs_url=None)
    application.add_route("/docs", swagger_docs, include_in_schema=False)
    application.add_route("/docs/oauth2-redirect", swagger_ui_redirect, include_in_schema=False)
    application.add_route(
        "/docs/swagger-auth.js", swagger_auth_asset, methods=["GET", "HEAD"], include_in_schema=False,
    )
    settings = load_auth_settings() if auth_settings is None else auth_settings
    try:
        secret = load_secret(settings)
    except AuthFailure:
        secret = None
    limits = AuthRequestLimits()
    application.state.auth_limits = limits
    application.state.auth_service = AuthService(settings, secret, limits)
    application.state.knowledge_base_service = KnowledgeBaseService(application.state.auth_service)
    model_config = load_model_settings() if model_settings is None else model_settings
    application.state.model_settings = model_config
    application.state.model_service = ModelService(application.state.auth_service, model_config)
    application.state.model_check_service = ModelCheckService(application.state.model_service, model_config)
    application.add_middleware(AuthBodyLimitMiddleware)
    application.add_middleware(KnowledgeBaseBodyLimitMiddleware)
    application.add_middleware(ModelBodyLimitMiddleware)
    application.add_exception_handler(ModelFailure, handle_model_failure)
    application.add_exception_handler(KnowledgeBaseFailure, handle_knowledge_failure)
    application.add_exception_handler(AuthFailure, handle_auth_failure)
    application.add_exception_handler(RequestValidationError, handle_validation_failure)
    application.add_exception_handler(HTTPException, handle_http_failure)
    application.add_exception_handler(Exception, handle_internal_failure)
    application.include_router(router)
    application.include_router(knowledge_router)
    application.include_router(model_router)
    application.add_api_route("/health", health, methods=["GET"])
    install_openapi(application)
    install_model_openapi(application)
    return application


def health(response: Response) -> dict[str, str]:
    """Return the minimal HTTP liveness response."""
    response.headers["X-WeKnora-Implementation"] = IMPLEMENTATION_HEADER
    return {"status": "ok"}


app = create_app()
