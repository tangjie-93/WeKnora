"""Render the documentation page and serve its single fixed authorization asset."""

import json
from html import escape
from pathlib import Path

from fastapi import Request
from fastapi.responses import FileResponse, HTMLResponse

SWAGGER_CDN = "https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0"
AUTH_ASSET = Path(__file__).parent / "static" / "swagger_auth.js"
AUTH_STYLES = """<style>
.swagger-ui .dialog-ux .modal-ux:has(.weknora-auth) {
    width: calc(100% - 24px);
    min-width: 0;
    max-width: 460px;
    border: 0;
    border-radius: 16px;
    overflow: hidden;
}
.swagger-ui .modal-ux-inner:has(.weknora-auth) .modal-ux-header {
    padding: 8px 12px 8px 20px;
    background: #f0f8f4;
    border-color: #e1ede7;
}
.swagger-ui .modal-ux-inner:has(.weknora-auth) .modal-ux-header h3 {
    padding: 0;
    color: #173b30;
    font-size: 18px;
}
.swagger-ui .modal-ux-inner:has(.weknora-auth) .close-modal { min-width: 36px; min-height: 36px; }
.swagger-ui .modal-ux-content:has(.weknora-auth) {
    max-height: min(540px, calc(100dvh - 80px));
    padding: 16px 20px;
}
.swagger-ui .weknora-auth.auth-container { min-width: 0; padding: 0; overflow-wrap: anywhere; }
.swagger-ui .weknora-auth form { display: grid; gap: 10px; }
.swagger-ui .weknora-auth label { display: grid; gap: 6px; }
.swagger-ui .weknora-auth input {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    max-width: none;
    min-height: 40px;
    margin: 0;
    border-color: #cbd9d3;
    border-radius: 8px;
    font-size: 16px;
}
.swagger-ui .weknora-auth :is(input, button, summary):focus-visible {
    outline: 2px solid #176448;
    outline-offset: 2px;
}
.swagger-ui .weknora-auth .auth-btn-wrapper {
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    padding: 2px 0 0;
}
.swagger-ui .weknora-auth .btn {
    min-height: 36px;
    margin: 0;
    padding: 6px 12px;
    border: 1px solid #cbd9d3;
    border-radius: 8px;
    box-shadow: none;
    white-space: normal;
}
.swagger-ui .weknora-auth > form .btn[type='submit'] {
    background: #176448;
    border-color: #176448;
    color: #fff;
}
.swagger-ui .weknora-auth details { margin-top: 14px; padding-top: 12px; border-top: 1px solid #e1ede7; }
.swagger-ui .weknora-auth summary { color: #176448; cursor: pointer; font-size: 13px; font-weight: 600; }
.swagger-ui .weknora-auth details form { margin-top: 10px; }
.swagger-ui .modal-ux-content .weknora-auth p { margin: 0 0 10px; line-height: 1.5; }
.swagger-ui .modal-ux-content .weknora-auth p.weknora-auth__feedback:empty { margin: 0; }
.swagger-ui .modal-ux-content .weknora-auth p.weknora-auth__feedback:not(:empty) {
    margin: 10px 0 0;
    padding: 8px 10px;
    border-radius: 8px;
    background: #fff1eb;
    color: #8d2d19;
}
.swagger-ui .modal-ux-content .weknora-auth p.weknora-auth__note { margin: 10px 0 0; color: #53635d; }
</style>"""


def _script_json(value: object) -> str:
    """Serialize configuration without allowing HTML script terminators."""
    return (json.dumps(value, ensure_ascii=True)
            .replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026"))


def render_swagger_docs(request: Request, *, styles: str, operation_labels: str) -> HTMLResponse:
    """Use named same-origin paths, including any deployment root prefix."""
    config = _script_json({
        "url": request.url_for("openapi").path,
        "dom_id": "#swagger-ui",
        "deepLinking": True,
        "showExtensions": True,
        "showCommonExtensions": True,
        "persistAuthorization": False,
        "requestSnippetsEnabled": False,
    })
    login_config = _script_json({"loginUrl": request.url_for("login").path})
    redirect_path = _script_json(request.url_for("swagger_ui_redirect").path)
    asset_path = escape(request.url_for("swagger_auth_asset").path, quote=True)
    title = escape(f"{request.app.title} - Swagger UI")
    html = f"""<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link type="text/css" rel="stylesheet" href="{SWAGGER_CDN}/swagger-ui.css">
<link rel="shortcut icon" href="https://fastapi.tiangolo.com/img/favicon.png">
<title>{title}</title>
{styles}
{AUTH_STYLES}
</head>
<body>
<div id="swagger-ui"></div>
<script src="{SWAGGER_CDN}/swagger-ui-bundle.js"></script>
<script src="{asset_path}"></script>
<script>
const ui = SwaggerUIBundle({{
    ...{config},
    oauth2RedirectUrl: window.location.origin + {redirect_path},
    presets: [SwaggerUIBundle.presets.apis, SwaggerUIBundle.SwaggerUIStandalonePreset],
    plugins: [WeKnoraSwaggerAuthPlugin({login_config})]
}});
</script>
{operation_labels}
</body>
</html>"""
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})


def swagger_auth_asset(_request: Request) -> FileResponse:
    """Serve only the fixed plugin file; missing deployment assets fail visibly."""
    return FileResponse(AUTH_ASSET, media_type="application/javascript", headers={
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    })
