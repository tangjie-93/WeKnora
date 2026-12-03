"""Owned two-origin fault proxy: forward real PATCH, then replace committed response with 303."""
import json
import os
import signal
import socket
import subprocess
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

import httpx

from app.core.migrations import initialize_auth_database

ROOT = Path(__file__).resolve().parents[3]
BACKEND = ROOT / 'python/backend'
FRONTEND = ROOT / 'python/frontend'
EVIDENCE = ROOT / 'artifacts/weknora-knowledge-base-basic-edit/04-e2e'


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def main():
    stop = [False]
    signal.signal(signal.SIGTERM, lambda *_: stop.__setitem__(0, True))
    owned, handles = [], []
    with tempfile.TemporaryDirectory(prefix='weknora-edit-attempt2-') as temporary:
        work = Path(temporary).resolve()
        database = work / 'browser.sqlite3'
        initialize_auth_database(database)
        backend_port, frontend_port = free_port(), free_port()
        state = {'mode': 'normal', 'patches': [], 'targets': []}
        capability = os.urandom(24).hex()
        backend = f'http://127.0.0.1:{backend_port}'

        class Target(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                state['targets'].append({'origin': 'second', 'path': self.path})
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(b'{"success":true,"data":{"must_not_be_read":true}}')

        target = ThreadingHTTPServer(('127.0.0.1', 0), Target)
        second_origin = f'http://127.0.0.1:{target.server_port}'

        class Proxy(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                if self.path.startswith('/__target'):
                    state['targets'].append({'origin': 'first', 'path': self.path})
                    self.send_response(200 if 'success' in self.path else 400)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(b'{"success":true,"data":{"must_not_be_read":true}}')
                    return
                if self.path == '/__test/state' and self.headers.get('X-Test-Control') == capability:
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/json')
                    self.end_headers()
                    self.wfile.write(json.dumps(state).encode())
                    return
                self.forward()

            def do_POST(self):
                if self.path == '/__test/mode' and self.headers.get('X-Test-Control') == capability:
                    body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
                    if body.get('mode') not in ['normal', 'same-success', 'same-other', 'cross-success']:
                        self.send_error(400)
                        return
                    state['mode'] = body['mode']
                    self.send_response(200)
                    self.end_headers()
                    return
                self.forward()

            def do_PATCH(self):
                self.forward()

            def forward(self):
                body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
                headers = {k: v for k, v in self.headers.items() if k.lower() not in ('host', 'connection', 'content-length')}
                with httpx.Client(trust_env=False, follow_redirects=False, timeout=15) as client:
                    response = client.request(self.command, backend + self.path, headers=headers, content=body)
                redirected = self.command == 'PATCH' and response.status_code == 200 and state['mode'] != 'normal'
                if self.command == 'PATCH':
                    state['patches'].append({'path': self.path, 'status': response.status_code, 'mode': state['mode'],
                                             'committed_name': response.json().get('data', {}).get('name')})
                if redirected:
                    location = {'same-success': '/__target/success',
                                'same-other': '/api/v1/knowledge-bases/22222222-2222-4222-8222-222222222222',
                                'cross-success': second_origin + '/__target/success'}[state['mode']]
                    self.send_response(303)
                    self.send_header('Location', location)
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
                if self.path.endswith('22222222-2222-4222-8222-222222222222'):
                    state['targets'].append({'origin': 'first-other-resource', 'path': self.path})
                self.send_response(response.status_code)
                for key, value in response.headers.items():
                    if key.lower() in ('content-type', 'cache-control', 'allow'):
                        self.send_header(key, value)
                self.send_header('Content-Length', str(len(response.content)))
                self.end_headers()
                self.wfile.write(response.content)

        proxy = ThreadingHTTPServer(('127.0.0.1', 0), Proxy)
        for server in [target, proxy]:
            Thread(target=server.serve_forever, daemon=True).start()
        config = work / 'vite.config.mjs'
        config.write_text(
            f"import vue from {json.dumps(str(FRONTEND / 'node_modules/@vitejs/plugin-vue/dist/index.mjs'))};\n"
            f"import tailwind from {json.dumps(str(FRONTEND / 'node_modules/@tailwindcss/vite/dist/index.mjs'))};\n"
            f"export default {{root:{json.dumps(str(FRONTEND))},envDir:{json.dumps(str(work))},"
            f"css:{{preprocessorMaxWorkers:0}},plugins:[vue(),tailwind()],server:{{host:'127.0.0.1',port:{frontend_port},strictPort:true,proxy:{{"
            f"'^/(api/v1|health|__target|__test)(?:/|$)':{{target:'http://127.0.0.1:{proxy.server_port}',changeOrigin:true}}}}}}}};\n")
        env = {k: v for k, v in os.environ.items() if k not in ('JWT_SECRET', 'WEKNORA_AUTH_DB_PATH', 'STORAGE_ALLOW_LIST')}
        env.update(WEKNORA_AUTH_DB_PATH=str(database), JWT_SECRET='owned-attempt2-synthetic-jwt-secret-20261202',
                   STORAGE_ALLOW_LIST='s3,local', MODEL_CREDENTIAL_ENCRYPTION_KEY='', SYSTEM_AES_KEY='')
        info = {'supervisor_pid': os.getpid(), 'frontend': f'http://127.0.0.1:{frontend_port}',
                'second_origin': second_origin, 'backend': backend, 'database': str(database),
                'capability': capability, 'status': 'starting'}
        record = EVIDENCE / 'attempt2-owned-services.json'
        try:
            commands = [([str(BACKEND / '.venv/bin/python'), '-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1',
                          '--port', str(backend_port), '--no-proxy-headers', '--no-access-log'], BACKEND, backend + '/health'),
                        (['node', str(FRONTEND / 'node_modules/vite/bin/vite.js'), '--config', str(config)], work, info['frontend'])]
            for index, (command, cwd, url) in enumerate(commands):
                handle = (EVIDENCE / 'logs' / f'attempt2-service-{index}.log').open('w')
                handles.append(handle)
                child = subprocess.Popen(command, cwd=cwd, env=env, stdout=handle, stderr=handle)
                owned.append(child)
                with httpx.Client(trust_env=False, timeout=0.5) as client:
                    for _ in range(200):
                        if child.poll() is not None:
                            raise RuntimeError('Owned service exited')
                        try:
                            if client.get(url).status_code == 200:
                                break
                        except httpx.HTTPError:
                            pass
                        time.sleep(0.05)
                    else:
                        raise RuntimeError('Readiness failed')
            info['status'] = 'running'
            record.write_text(json.dumps(info, indent=2))
            while not stop[0]:
                time.sleep(0.1)
        finally:
            for server in [proxy, target]:
                server.shutdown()
                server.server_close()
            for child in reversed(owned):
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(timeout=5)
            for handle in handles:
                handle.close()
            (EVIDENCE / 'attempt2-http-counters.json').write_text(json.dumps(state, indent=2))
            info.pop('capability', None)
            info.update(status='stopped', private_database='deleted by TemporaryDirectory')
            record.write_text(json.dumps(info, indent=2))


if __name__ == '__main__':
    main()
