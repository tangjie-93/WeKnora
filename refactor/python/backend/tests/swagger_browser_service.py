"""Explicitly run an owned v7 Swagger test service; never load dotenv or user storage."""

import json
import os
import socket
import sys
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.responses import RedirectResponse

from app.core.config import AuthSettings
from app.core.migrations import initialize_auth_database
from app.main import create_app


def main():
    work = Path(sys.argv[1]).resolve()
    work.mkdir(parents=True, exist_ok=False)
    database = work / "owned-v7.sqlite3"
    initialize_auth_database(database)
    application = create_app(AuthSettings(database))
    hits = {"count": 0}

    @application.post("/test-only/login-redirect", include_in_schema=False)
    def redirect_login():
        return RedirectResponse("/sandbox/test-only/redirect-destination", status_code=307)

    @application.post("/test-only/redirect-destination", include_in_schema=False)
    def redirect_destination():
        hits["count"] += 1
        return {"unexpected": True}

    @application.get("/test-only/redirect-hits", include_in_schema=False)
    def redirect_hits():
        return hits

    proxy = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
    proxy.mount("/sandbox", application)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        info = {"pid": os.getpid(), "base_url": f"http://127.0.0.1:{sock.getsockname()[1]}/sandbox",
                "root_path": "/sandbox", "database": str(database),
                "schema_version": 7, "proxy_headers": False, "access_log": False}
        (work / "owned-service.json").write_text(json.dumps(info, indent=2))
        uvicorn.Server(uvicorn.Config(proxy, proxy_headers=False,
                                      access_log=False, log_level="critical")).run(sockets=[sock])


if __name__ == "__main__":
    main()
