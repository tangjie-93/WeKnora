"""Reuse trusted owned fault-proxy supervisor with a fresh private database and task-local evidence."""
from pathlib import Path

source_path = Path(__file__).with_name('edit_browser_attempt2_services.py')
source = source_path.read_text()
source = source.replace('artifacts/weknora-knowledge-base-basic-edit/04-e2e',
                        'artifacts/weknora-knowledge-base-model-association/04-e2e')
source = source.replace('attempt2-', 'recheck-bindings-')
# Strict environment allowlist; no inherited credential or build variables.
start = source.index('        env = {k: v for k, v in os.environ.items()')
end = source.index('        info = ', start)
source = source[:start] + '''        env = {key: os.environ[key] for key in ('PATH', 'HOME', 'TMPDIR') if key in os.environ}
        env.update(WEKNORA_AUTH_DB_PATH=str(database), JWT_SECRET=os.urandom(48).hex(),
                   STORAGE_ALLOW_LIST='s3,local', MODEL_CREDENTIAL_ENCRYPTION_KEY='', SYSTEM_AES_KEY='')
''' + source[end:]
# Frontend config never imports loadEnv and only reads a fresh empty envDir.
source = source.replace("envDir:{json.dumps(str(work))},", "envDir:{json.dumps(str(work))},envPrefix:'OWNED_TEST_PUBLIC_',")
if __name__ == '__main__':
    exec(compile(source, str(source_path), 'exec'), {'__name__': '__main__', '__file__': str(source_path)})  # noqa: S102 - trusted repository test supervisor
