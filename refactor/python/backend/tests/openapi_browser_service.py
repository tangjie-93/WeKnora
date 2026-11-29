"""Serve current Swagger on an owned ephemeral socket, without database or credentials."""

import json
import os
import socket
import sys
import tempfile
from pathlib import Path

import uvicorn

from app.core.config import AuthSettings
from app.main import create_app


def main():
    evidence = Path(sys.argv[1]).resolve()
    with tempfile.TemporaryDirectory(prefix="weknora-openapi-task04-") as temporary:
        application = create_app(AuthSettings(Path(temporary) / "absent.sqlite3"))
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            address = f"http://127.0.0.1:{sock.getsockname()[1]}"
            (evidence / "owned-service.json").write_text(json.dumps({
                "pid": os.getpid(), "base_url": address, "database_initialized": False,
                "credentials_configured": False, "temporary_directory": temporary,
            }, indent=2), encoding="utf-8")
            uvicorn.Server(uvicorn.Config(application, log_level="info", proxy_headers=False)).run(sockets=[sock])


if __name__ == "__main__":
    main()
