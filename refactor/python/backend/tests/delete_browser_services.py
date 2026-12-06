"""Run owned delete browser journey: private DB, empty envDir, loopback fault proxy, cleanup."""
import json
import os
import socket
import sqlite3
import subprocess
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

import httpx

from app.core.migrations import initialize_auth_database

ROOT = Path(__file__).resolve().parents[3]
BACKEND = ROOT / 'python/backend'
FRONTEND = ROOT / 'python/frontend'
EVIDENCE = ROOT / 'artifacts/weknora-knowledge-base-empty-delete/04-e2e' / os.environ.get(
    'WEKNORA_DELETE_TEST_ATTEMPT', f'attempt-{time.time_ns()}')
if not EVIDENCE.name.startswith('attempt-') or EVIDENCE.parent != ROOT / 'artifacts/weknora-knowledge-base-empty-delete/04-e2e':
    raise ValueError('Evidence must stay inside this task')
CLI = Path.home() / '.claude/skills/playwright/scripts/playwright_cli.sh'


def free_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def main():
    EVIDENCE.mkdir(parents=True, exist_ok=False)
    (EVIDENCE / 'output/playwright').mkdir(parents=True, exist_ok=True)
    handles, children = [], []
    state = {'mode': 'normal', 'deletes': [], 'restarts': 0, 'result': None}
    capability = os.urandom(24).hex()
    with tempfile.TemporaryDirectory(prefix='weknora-delete-browser-') as temporary:
        work = Path(temporary).resolve()
        database = work / 'browser.sqlite3'
        initialize_auth_database(database)
        bp, fp = free_port(), free_port()
        backend = f'http://127.0.0.1:{bp}'
        frontend = f'http://127.0.0.1:{fp}'
        env = {k: v for k, v in os.environ.items() if k not in (
            'JWT_SECRET', 'WEKNORA_AUTH_DB_PATH', 'STORAGE_ALLOW_LIST', 'MODEL_CREDENTIAL_ENCRYPTION_KEY', 'SYSTEM_AES_KEY')}
        env.update(WEKNORA_AUTH_DB_PATH=str(database), STORAGE_ALLOW_LIST='local',
                   MODEL_CREDENTIAL_ENCRYPTION_KEY='', SYSTEM_AES_KEY='')
        backend_command = [str(BACKEND / '.venv/bin/python'), '-m', 'uvicorn', 'app.main:app', '--host',
                           '127.0.0.1', '--port', str(bp), '--no-proxy-headers', '--no-access-log']

        def launch(command, cwd, url, name):
            handle = (EVIDENCE / f'{name}.log').open('w')
            handles.append(handle)
            child = subprocess.Popen(command, cwd=cwd, env=env, stdout=handle, stderr=handle)
            children.append(child)
            with httpx.Client(trust_env=False, timeout=0.5) as client:
                for _ in range(200):
                    if child.poll() is not None:
                        raise RuntimeError('Owned child exited')
                    try:
                        if client.get(url).status_code == 200:
                            return child
                    except httpx.HTTPError:
                        pass
                    time.sleep(0.05)
            raise RuntimeError('Owned child readiness timeout')

        backend_child = launch(backend_command, BACKEND, backend + '/health', 'backend-0')
        stale_list = [None]

        class Proxy(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def send_json(self, status, value):
                data = json.dumps(value).encode()
                self.send_response(status)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Cache-Control', 'no-store')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                self.forward()

            def do_DELETE(self):
                self.forward()

            def do_PATCH(self):
                self.forward()

            def do_POST(self):
                nonlocal backend_child
                if self.path.startswith('/__test/'):
                    if self.headers.get('X-Test-Control') != capability:
                        self.send_error(403)
                        return
                    body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
                    if self.path == '/__test/mode':
                        if body['mode'] not in ('normal', 'unknown404', 'unread'):
                            self.send_error(400)
                            return
                        state['mode'] = body['mode']
                    elif self.path == '/__test/pin':
                        with sqlite3.connect(database) as connection:
                            connection.execute('UPDATE knowledge_bases SET is_pinned=? WHERE id=?',
                                               (int(body['pinned']), body['id']))
                    elif self.path == '/__test/restart':
                        backend_child.terminate()
                        backend_child.wait(10)
                        state['restarts'] += 1
                        backend_child = launch(backend_command, BACKEND, backend + '/health',
                                               f"backend-{state['restarts']}")
                    elif self.path == '/__test/result':
                        state['result'] = body
                    self.send_json(200, {'ok': True})
                    return
                self.forward()

            def forward(self):
                body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
                headers = {k: v for k, v in self.headers.items()
                           if k.lower() not in ('host', 'connection', 'content-length')}
                is_list = self.command == 'GET' and urlsplit(self.path).path == '/api/v1/knowledge-bases'
                if is_list and state['mode'] == 'unknown404' and stale_list[0] is not None:
                    self.send_json(200, stale_list[0])  # explicit stale-list fault, never real absence proof
                    return
                if is_list and state['mode'] == 'unread' and state['deletes'] and state['deletes'][-1]['mode'] == 'unread':
                    self.send_json(503, {'success': False, 'error': {'code': 1008, 'message': 'controlled read fault', 'details': None}})
                    return
                with httpx.Client(trust_env=False, follow_redirects=False, timeout=15) as client:
                    response = client.request(self.command, backend + self.path, headers=headers, content=body)
                if is_list and response.status_code == 200:
                    stale_list[0] = response.json()
                if self.command == 'DELETE':
                    state['deletes'].append({'path': self.path, 'status': response.status_code, 'mode': state['mode']})
                    if response.status_code == 200 and state['mode'] == 'unknown404':
                        self.send_json(503, {'success': False, 'error': {'code': 1008, 'message': 'controlled lost success', 'details': None}})
                        return
                self.send_response(response.status_code)
                for key, value in response.headers.items():
                    if key.lower() in ('content-type', 'cache-control', 'allow'):
                        self.send_header(key, value)
                self.send_header('Content-Length', str(len(response.content)))
                self.end_headers()
                try:
                    self.wfile.write(response.content)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        proxy = ThreadingHTTPServer(('127.0.0.1', 0), Proxy)
        Thread(target=proxy.serve_forever, daemon=True).start()
        config = work / 'vite.config.mjs'
        config.write_text(
            f"import vue from {json.dumps(str(FRONTEND / 'node_modules/@vitejs/plugin-vue/dist/index.mjs'))};\n"
            f"import tailwind from {json.dumps(str(FRONTEND / 'node_modules/@tailwindcss/vite/dist/index.mjs'))};\n"
            f"export default {{root:{json.dumps(str(FRONTEND))},envDir:{json.dumps(str(work))},"
            f"css:{{preprocessorMaxWorkers:0}},plugins:[vue(),tailwind()],server:{{host:'127.0.0.1',port:{fp},strictPort:true,proxy:{{"
            f"'^/(api/v1|health|__test)(?:/|$)':{{target:'http://127.0.0.1:{proxy.server_port}',changeOrigin:true}}}}}}}};\n")
        session = f'delete-task04-{os.getpid()}'
        try:
            launch(['node', str(FRONTEND / 'node_modules/vite/bin/vite.js'), '--config', str(config)],
                   work, frontend, 'frontend')
            bootstrap = work / 'bootstrap.js'
            bootstrap.write_text('async page => {page.context().__deleteControl=' + json.dumps({
                'frontend': frontend, 'capability': capability, 'evidence': str(EVIDENCE)}) + ';return "owned context ready";}')
            commands = [('open', frontend), ('run-code', '--filename=' + str(bootstrap)),
                        ('run-code', '--filename=' + str(FRONTEND / 'tests/knowledge-delete-browser.js'))]
            for index, command in enumerate(commands):
                result = subprocess.run([str(CLI), '-s=' + session, *command], cwd=EVIDENCE, check=False,
                                        capture_output=True, text=True, timeout=240)
                (EVIDENCE / f'browser-cli-{index}.log').write_text(result.stdout + result.stderr)
                if result.returncode:
                    raise RuntimeError(f'Browser CLI step {index} failed')
            if state['result'] is None:
                raise RuntimeError('Browser did not deliver result')
        finally:
            subprocess.run([str(CLI), '-s=' + session, 'close'], cwd=EVIDENCE, check=False,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
            proxy.shutdown()
            proxy.server_close()
            for child in reversed(children):
                if child.poll() is None:
                    child.terminate()
                    try:
                        child.wait(5)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait(5)
            for handle in handles:
                handle.close()
            (EVIDENCE / 'browser-result.json').write_text(json.dumps(state, ensure_ascii=False, indent=2) + '\n')
    (EVIDENCE / 'browser-cleanup.json').write_text(json.dumps({
        'private_directory_removed': not work.exists(), 'children_stopped': all(c.poll() is not None for c in children),
        'browser_session_closed': session, 'real_model_calls': 0}, indent=2) + '\n')
    if state['result'].get('failed') or state['result'].get('error'):
        raise RuntimeError('Browser journey failed; see owned browser-result.json')


if __name__ == '__main__':
    main()
