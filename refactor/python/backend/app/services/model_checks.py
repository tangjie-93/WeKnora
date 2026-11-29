"""Authorized, ephemeral probe orchestration; no persistence and no router types."""

import time

from app.core.model_check_limits import DEFAULT_CHECK_LIMITS, TOTAL_SECONDS
from app.domain.models import ModelFailure
from app.integrations.model_protocols import build_probe, check_result, map_upstream_result
from app.integrations.model_transport import ProbeTransportError, remaining, send_bounded_json


class ModelCheckService:
    """Consume the frozen ModelService 8.6 contract, never reach into its database."""

    def __init__(self, model_service, settings, transport_factory=None, limits=None):
        self.model_service = model_service
        self.settings = settings
        self.transport_factory = transport_factory
        self.limits = limits if limits is not None else DEFAULT_CHECK_LIMITS

    def check(self, model_type, payload, raw, tenant_id=None):
        """Called in the route's threadpool; admission precedes snapshot decryption."""
        deadline = time.monotonic() + TOTAL_SECONDS
        identity = self.model_service.authorize_check(raw, tenant_id)
        with self.limits.acquire(identity):
            snapshot = self.model_service.load_check_snapshot(payload, raw, tenant_id, model_type)
            # Both service calls return only after their short DB contexts have closed.
            current = self.model_service.authorize_check(raw, tenant_id)
            if (current["actor_id"] != identity["actor_id"] or current["tenant_id"] != identity["tenant_id"]
                    or snapshot["actor_id"] != identity["actor_id"]
                    or snapshot["tenant_id"] != identity["tenant_id"]):
                raise ModelFailure(403, 1002, "Model check is not permitted")
            try:
                remaining(deadline)
                probe = build_probe(snapshot)
                status, value = send_bounded_json(
                    probe, self.settings, deadline, transport_factory=self.transport_factory,
                )
                return map_upstream_result(status, model_type, snapshot["provider"], value)
            except ProbeTransportError as exc:
                return check_result(exc.reason, model_type)
