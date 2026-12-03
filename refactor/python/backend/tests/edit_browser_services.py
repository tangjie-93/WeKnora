"""Owned temporary KB browser services; private envDir, no user env files or existing ports."""

import json
import os
import signal
import socket
import subprocess
import tempfile
import time
from pathlib import Path

import httpx

from app.core.migrations import initialize_auth_database

ROOT = Path(__file__).resolve().parents[3]
BACKEND = ROOT / "python/backend"
FRONTEND = ROOT / "python/frontend"
EVIDENCE = ROOT / "artifacts/weknora-knowledge-base-basic-edit/04-e2e"


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def main():
    stop = [False]
    signal.signal(signal.SIGTERM, lambda *_: stop.__setitem__(0, True))
    signal.signal(signal.SIGINT, lambda *_: stop.__setitem__(0, True))
    owned = []
    with tempfile.TemporaryDirectory(prefix="weknora-kb-independent-") as temporary:
        work = Path(temporary).resolve()
        database = work / "browser.sqlite3"
        initialize_auth_database(database)
        backend_port, frontend_port = free_port(), free_port()
        env = {key: value for key, value in os.environ.items()
               if key not in ("JWT_SECRET", "WEKNORA_AUTH_DB_PATH", "STORAGE_ALLOW_LIST")}
        env.update(WEKNORA_AUTH_DB_PATH=str(database), STORAGE_ALLOW_LIST="s3,local",
                   JWT_SECRET="owned-detail-browser-synthetic-secret-32", MODEL_CREDENTIAL_ENCRYPTION_KEY="")
        backend_command = [str(BACKEND / ".venv/bin/python"), "-m", "uvicorn", "app.main:app",
                           "--host", "127.0.0.1", "--port", str(backend_port),
                           "--no-proxy-headers", "--no-access-log"]
        # Import existing pure plugins only, never the user Vite config that calls loadEnv(cwd).
        config = work / "vite.config.mjs"
        config.write_text(
            f"import vue from {json.dumps(str(FRONTEND / 'node_modules/@vitejs/plugin-vue/dist/index.mjs'))};\n"
            f"import tailwind from {json.dumps(str(FRONTEND / 'node_modules/@tailwindcss/vite/dist/index.mjs'))};\n"
            f"import fs from 'node:fs';\n"
            f"const faultFile={json.dumps(str(work / 'fault.json'))};\n"
            "const faultPlugin={name:'owned-patch-fault',configureServer(server){server.middlewares.use((req,res,next)=>{"
            "let mode='normal';try{mode=JSON.parse(fs.readFileSync(faultFile)).mode}catch{};"
            "if(req.url==='/__owned_redirect_target'){fs.appendFileSync(faultFile+'.hits','target\\n');res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({success:false,error:{code:1000,message:'Invalid knowledge base request',details:null}}));return;}"
            "if(req.method==='PATCH' && req.url.startsWith('/api/v1/knowledge-bases/') && mode!=='normal'){"
            "fs.appendFileSync(faultFile+'.writes','patch\\n');"
            "if(mode==='redirect'){res.writeHead(303,{Location:'/__owned_redirect_target'});res.end();return;}"
            "res.writeHead(mode==='refusal'?400:503,{'Content-Type':'application/json','Cache-Control':'no-store'});"
            "res.end(JSON.stringify({success:false,error:{code:mode==='refusal'?1000:1008,message:mode==='refusal'?'Invalid knowledge base request':'Knowledge base service unavailable',details:null}}));return;}next();});}};\n"
            f"export default {{root:{json.dumps(str(FRONTEND))},envDir:{json.dumps(str(work))},"
            f"css:{{preprocessorMaxWorkers:0}},plugins:[faultPlugin,vue(),tailwind()],build:{{outDir:{json.dumps(str(work / 'build'))}}},"
            f"server:{{host:'127.0.0.1',port:{frontend_port},strictPort:true,proxy:{{"
            f"'^/api/v1(?:/|$)':{{target:'http://127.0.0.1:{backend_port}',changeOrigin:true}},"
            f"'^/health$':{{target:'http://127.0.0.1:{backend_port}',changeOrigin:true}}}}}}}};\n"
        )
        frontend_command = ["node", str(FRONTEND / "node_modules/vite/bin/vite.js"), "--config", str(config)]
        info = {"supervisor_pid": os.getpid(), "backend": f"http://127.0.0.1:{backend_port}",
                "frontend": f"http://127.0.0.1:{frontend_port}", "restart_count": 0,
                "backend_command": backend_command, "frontend_command": frontend_command,
                "private_env_config": str(config), "status": "starting"}
        record = EVIDENCE / "owned-services.json"
        (EVIDENCE / "logs").mkdir(parents=True, exist_ok=True)
        (EVIDENCE / "output/playwright").mkdir(parents=True, exist_ok=True)
        logs = []
        # Synthetic browser-only authorization control. Never accept an arbitrary database path or SQL.
        import sqlite3
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from threading import Thread
        control_key = os.urandom(24).hex()

        class Control(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                if self.headers.get("X-Test-Control") == control_key and self.path == "/fault":
                    body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", "0"))))
                    if body.get("mode") not in ("normal", "redirect", "refusal", "unavailable"):
                        self.send_error(400)
                        return
                    (work / 'fault.json').write_text(json.dumps(body))
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b"{}")
                    return
                if self.headers.get("X-Test-Control") != control_key or self.path != "/membership":
                    self.send_error(403)
                    return
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 1024:
                    self.send_error(400)
                    return
                body = json.loads(self.rfile.read(length))
                email, tenant, status = body.get("email", ""), body.get("tenant"), body.get("status")
                if not email.startswith("edit-member-") or status not in ("active", "inactive"):
                    self.send_error(400)
                    return
                with sqlite3.connect(database) as connection:
                    user = connection.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
                    if user is None:
                        self.send_error(404)
                        return
                    if status == "active":
                        connection.execute("UPDATE users SET tenant_id = ? WHERE id = ?", (tenant, user[0]))
                        connection.execute("INSERT OR REPLACE INTO tenant_members "
                                           "(user_id,tenant_id,role,status) VALUES (?,?,?,?)",
                                           (user[0], tenant, "viewer", status))
                    else:
                        connection.execute("UPDATE tenant_members SET status = ? WHERE user_id = ? AND tenant_id = ?",
                                           (status, user[0], tenant))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"{}")

        control = ThreadingHTTPServer(("127.0.0.1", 0), Control)
        Thread(target=control.serve_forever, daemon=True).start()
        info.update(control=f"http://127.0.0.1:{control.server_port}", control_key=control_key)

        info["fault_file"] = str(work / "fault.json")

        def start(command, name, url):
            log = (EVIDENCE / "logs" / f"{name}-service.log").open("a")
            logs.append(log)
            child = subprocess.Popen(command, cwd=BACKEND if name == "backend" else work,
                                     env=env, stdout=log, stderr=log)
            owned.append(child)
            with httpx.Client(trust_env=False, timeout=0.5) as client:
                for _ in range(200):
                    if child.poll() is not None:
                        raise RuntimeError(f"Owned {name} process exited")
                    try:
                        if client.get(url).status_code == 200:
                            return child
                    except httpx.HTTPError:
                        pass
                    time.sleep(0.05)
            raise RuntimeError(f"Owned {name} readiness failed")

        try:
            backend = start(backend_command, "backend", info["backend"] + "/health")
            frontend = start(frontend_command, "frontend", info["frontend"])
            info.update(backend_pid=backend.pid, frontend_pid=frontend.pid, status="running")
            record.write_text(json.dumps(info, indent=2))
            while not stop[0]:
                restart = EVIDENCE / "restart-request"
                if restart.exists():
                    restart.unlink()
                    backend.terminate()
                    backend.wait(timeout=5)
                    backend = start(backend_command, "backend", info["backend"] + "/health")
                    info.update(backend_pid=backend.pid, restart_count=info["restart_count"] + 1)
                    record.write_text(json.dumps(info, indent=2))
                time.sleep(0.1)
        finally:
            control.shutdown()
            control.server_close()
            info.pop("control_key", None)
            for child in reversed(owned):
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=5)
            for log in logs:
                log.close()
            info.update(status="stopped", private_database_and_secret="deleted by TemporaryDirectory")
            record.write_text(json.dumps(info, indent=2))


if __name__ == "__main__":
    main()
