"""Single-worker, non-waiting check permits and bounded monotonic rate windows."""

import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass

from app.domain.models import ModelFailure

TOTAL_SECONDS = 12.0
DNS_SECONDS = 2.0
IO_SECONDS = 3.0
BODY_BYTES = 1024 * 1024
RESOLVER_WORKERS = 4
WINDOW_SECONDS = 60.0
MAX_WINDOWS = 2048


def limited():
    return ModelFailure(429, 1009, "Model check limit reached")


@dataclass
class _Window:
    started: float
    count: int = 0
    active: int = 0


class ModelCheckLimits:
    """Atomic actor/tenant/global admission; failed attempts consume their rate."""

    def __init__(self):
        self._lock = threading.Lock()
        self._windows = {}
        self._active = 0

    @contextmanager
    def acquire(self, identity):
        actor, tenant = identity["actor_id"], identity["tenant_id"]
        keys = (("actor", tenant, actor), ("tenant", tenant))
        now = time.monotonic()
        with self._lock:
            for key in list(self._windows):
                window = self._windows[key]
                if now - window.started >= WINDOW_SECONDS and not window.active:
                    del self._windows[key]
            if len(self._windows) + sum(key not in self._windows for key in keys) > MAX_WINDOWS:
                raise limited()
            windows = [self._windows.setdefault(key, _Window(now)) for key in keys]
            for window in windows:
                if now - window.started >= WINDOW_SECONDS:
                    window.started, window.count = now, 0
            if windows[0].count >= 6 or windows[1].count >= 20:
                raise limited()
            # Concurrency rejections count too: polling cannot escape the rate window.
            for window in windows:
                window.count += 1
            if self._active >= 4 or windows[0].active >= 1 or windows[1].active >= 2:
                raise limited()
            self._active += 1
            for window in windows:
                window.active += 1
        try:
            yield
        finally:
            with self._lock:
                self._active -= 1
                for window in windows:
                    window.active -= 1


DEFAULT_CHECK_LIMITS = ModelCheckLimits()
