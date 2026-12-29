"""Own the browser services, a single persistent test pair, and a restart marker."""

import argparse
import json
import os
import signal
import socket
import sqlite3
import subprocess
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BACKEND = ROOT / "python/backend"
FRONTEND = ROOT / "python/frontend"


def port():
    with socket.socket() as candidate:
        candidate.bind(("127.0.0.1", 0))
        return candidate.getsockname()[1]


def check_work(work):
    work = work.resolve(strict=True)
    if not work.relative_to(Path(os.environ["TMPDIR"]).resolve(strict=True)).parts:
        raise ValueError("Expected an owned subdirectory of TMPDIR")
    if work.stat().st_uid != os.getuid() or work.stat().st_mode & 0o077:
        raise ValueError("Expected a private temporary directory")
    return work


def seed_viewer_and_restart(work):
    work = check_work(work)
    state = json.loads((work / "owned-services.json").read_text())
    if state["status"] != "running" or state["restart_count"] != 0:
        raise ValueError("Expected this test's running supervisor before restart")
    with sqlite3.connect((work / "auth.sqlite3").as_uri() + "?mode=rw", uri=True) as conn:
        tenant, = conn.execute("SELECT tenant_id FROM users WHERE email=?",
                               ("owned-upload-editor@example.com",)).fetchone()
        viewer, = conn.execute("SELECT id FROM users WHERE email=?",
                               ("owned-upload-viewer@example.com",)).fetchone()
        conn.execute("UPDATE users SET tenant_id=? WHERE id=?", (tenant, viewer))
        conn.execute("INSERT INTO tenant_members (user_id,tenant_id,role) VALUES (?,?,?)", (viewer, tenant, "viewer"))
    source = (FRONTEND / "tests/knowledge-file-upload-browser.js").read_text()
    (work / "restart-browser.js").write_text(f"async page => ({source})(page, 'restart')\n")
    (work / "restart-request").touch(exist_ok=False)


def main(work):
    work = check_work(work)
    if any(work.iterdir()):
        raise ValueError("Expected a fresh private temporary directory")
    frontend, backend = f"http://127.0.0.1:{port()}", f"http://127.0.0.1:{port()}"
    while frontend == backend:
        backend = f"http://127.0.0.1:{port()}"
    originals, env_dir, public, build = (work / name for name in ("originals", "env", "public", "build"))
    for path in (originals, env_dir, public):
        path.mkdir(mode=0o700)
    database = work / "auth.sqlite3"
    config = work / "vite.config.mjs"
    env = {key: os.environ[key] for key in ("PATH", "HOME", "TMPDIR") if key in os.environ}
    env.update(UV_NO_ENV_FILE="1", RUN_REAL_LLM="0", WEKNORA_AUTH_DB_PATH=str(database),
               JWT_SECRET=os.urandom(48).hex(), SYSTEM_AES_KEY="", MODEL_CREDENTIAL_ENCRYPTION_KEY="",
               STORAGE_ALLOW_LIST="local", WEKNORA_KNOWLEDGE_ORIGINALS_ROOT=str(originals),
               WEKNORA_KNOWLEDGE_PUBLIC_ROOTS=json.dumps(list(map(str, (FRONTEND, public, build)))))
    os.environ.clear()
    os.environ.update(env)
    # App imports happen only after all module-level defaults have owned values.
    import httpx

    from app.core.migrations import initialize_auth_database

    initialize_auth_database(database)
    (public / "owned-marker.txt").write_text("weknora-owned-browser-control\n")
    config.write_text(
        f"import vue from {json.dumps(str(FRONTEND / 'node_modules/@vitejs/plugin-vue/dist/index.mjs'))};\n"
        f"import tailwind from {json.dumps(str(FRONTEND / 'node_modules/@tailwindcss/vite/dist/index.mjs'))};\n"
        "export default " + json.dumps({
            "root": str(FRONTEND), "envDir": str(env_dir), "envPrefix": "OWNED_BROWSER_PUBLIC_",
            "publicDir": str(public), "cacheDir": str(work / "vite-cache"), "build": {"outDir": str(build)},
            "server": {"host": "127.0.0.1", "port": int(frontend.split(":")[-1]), "strictPort": True,
                       "fs": {"strict": True, "allow": [str(FRONTEND)]},
                       "proxy": {prefix: {"target": backend, "changeOrigin": True}
                                 for prefix in ("^/api/v1(?:/|$)", "^/health$")}},
        }) + ";\n"
    )
    # The Vite plugins are attached to the generated isolation-only config.
    contents = config.read_text().replace("export default ", "const config = ")
    config.write_text(contents + "export default { ...config, plugins: [vue(), tailwind()] };\n")
    commands = {
        "backend": ([str(BACKEND / ".venv/bin/python"), "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1",
                     "--port", backend.split(":")[-1], "--no-proxy-headers", "--no-access-log"], BACKEND, backend + "/health"),
        "frontend": (["node", str(FRONTEND / "node_modules/vite/bin/vite.js"), "--config", str(config)], work, frontend),
    }
    owned = []
    stopping = False
    record = work / "owned-services.json"
    state = {"status": "starting", "frontend": frontend, "backend": backend, "restart_count": 0}

    def stop(*_):
        nonlocal stopping
        stopping = True

    def write_state():
        pending = record.with_suffix(".tmp")
        pending.write_text(json.dumps(state))
        pending.replace(record)

    def start(name):
        command, cwd, url = commands[name]
        with (work / f"{name}.log").open("a") as log:
            process = subprocess.Popen(command, cwd=cwd, env=env, stdout=log, stderr=log)
        owned.append(process)
        with httpx.Client(trust_env=False, timeout=0.5) as client:
            for _ in range(200):
                if stopping or process.poll() is not None:
                    break
                try:
                    if client.get(url).status_code == 200:
                        return process
                except httpx.HTTPError:
                    pass
                time.sleep(0.05)
        raise RuntimeError(f"Owned {name} readiness failed")

    def close(process):
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        backend_process = start("backend")
        start("frontend")
        state.update(status="running", backend_pid=backend_process.pid, supervisor_pid=os.getpid())
        write_state()
        while not stopping:
            if (work / "restart-request").exists():
                (work / "restart-request").unlink()
                close(backend_process)
                backend_process = start("backend")
                state.update(backend_pid=backend_process.pid, restart_count=state["restart_count"] + 1)
                write_state()
            time.sleep(0.1)
    finally:
        for process in reversed(owned):
            close(process)
        state.update(status="stopped")
        write_state()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    parser.add_argument("--restart", action="store_true")
    args = parser.parse_args()
    if args.restart:
        seed_viewer_and_restart(args.work)
    else:
        main(args.work)
