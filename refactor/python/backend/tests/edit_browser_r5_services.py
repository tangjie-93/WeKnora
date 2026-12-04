"""Owned latest edit browser services, using the existing fault-proxy supervisor."""
import os
import re
from pathlib import Path

SOURCE = Path(__file__).with_name('edit_browser_attempt2_services.py')
# Preserve historical defaults; validated prefixes isolate resume and menu-retest evidence.
prefix = os.environ.get('WEKNORA_TEST_ARTIFACT_PREFIX', 'r5-')
if not re.fullmatch(r'r5-(?:(?:resume|menu-retest)-)?', prefix):
    raise ValueError('Unsupported owned test artifact prefix')
source = SOURCE.read_text().replace('attempt2-', prefix)
if prefix in ('r5-resume-', 'r5-menu-retest-'):
    # Extend the trusted existing supervisor, not application code. The capability-only
    # gate holds real detail GET responses until explicit release, with a safety timeout.
    source = source.replace('from threading import Thread', 'from threading import Event, Thread')
    source = source.replace("state = {'mode': 'normal', 'patches': [], 'targets': []}",
                            "state = {'mode': 'normal', 'patches': [], 'targets': [], 'held_reads': 0}; "
                            "read_gate = Event(); read_gate.set()")
    source = source.replace('            def do_POST(self):\n', '''            def do_POST(self):
                if self.path == '/__test/read-gate' and self.headers.get('X-Test-Control') == capability:
                    body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))))
                    if body.get('hold') is True:
                        read_gate.clear()
                    else:
                        read_gate.set()
                    self.send_response(200)
                    self.end_headers()
                    return
''')
    source = source.replace("                redirected = self.command == 'PATCH'", '''                if (self.command == 'GET' and '/api/v1/knowledge-bases/' in self.path
                        and len(self.path.rsplit('/', 1)[-1]) == 36 and not read_gate.is_set()):
                    state['held_reads'] += 1
                    read_gate.wait(timeout=30)
                redirected = self.command == 'PATCH' ''')
    source = source.replace('        finally:\n', '        finally:\n            read_gate.set()\n', 1)
exec(compile(source, str(SOURCE), 'exec'), {'__name__': '__main__', '__file__': str(SOURCE)})  # noqa: S102 - trusted repository test supervisor, no downloaded code
