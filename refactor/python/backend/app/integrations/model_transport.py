"""One pinned POST; locked httpx 0.28.1/httpcore 1.0.9, no DNS fallback.

Static prerequisite inspected in this workspace's python/backend/.venv/lib/python3.13/site-packages:
httpx/_transports/default.py:237-248 preserves extensions; httpcore/_sync/connection.py:105-156
passes sni_hostname into start_tls(server_hostname); httpcore/_backends/sync.py:144-171
passes that name to SSLContext.wrap_socket. httpx/_config.py:33-40 uses a verified context.
CPython ssl.py:708-712 enables CERT_REQUIRED/check_hostname; :1079-1088 wraps and handshakes.
This is static evidence ONLY. Real controlled TLS/final-dial evidence is a TASK-04 release gate.
"""

import ipaddress
import json
import logging
import re
import socket
import ssl
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from contextvars import ContextVar
from dataclasses import dataclass
from importlib.metadata import version
from urllib.parse import urlsplit

import certifi
import httpcore
import httpx
from httpcore._backends.sync import SyncBackend, SyncStream

from app.core.model_check_limits import BODY_BYTES, DNS_SECONDS, IO_SECONDS, RESOLVER_WORKERS
from app.domain.models import ModelFailure, invalid

_PRIVATE = tuple(ipaddress.ip_network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"))
_METADATA = {"metadata.google.internal", "metadata.goog", "instance-data.ec2.internal", "metadata.azure.internal"}
# Globally routable-looking metadata/platform service and transition destinations are not usable targets.
_DENIED = tuple(ipaddress.ip_network(net) for net in (
    "169.254.0.0/16", "100.64.0.0/10", "168.63.129.16/32", "192.0.0.0/24",
    "64:ff9b::/96", "64:ff9b:1::/48", "2001::/32", "2002::/16",
))
_RESOLVER = ThreadPoolExecutor(max_workers=RESOLVER_WORKERS, thread_name_prefix="model-dns")
_RESOLVER_SLOTS = threading.BoundedSemaphore(RESOLVER_WORKERS)
_LOG = logging.getLogger(__name__)
_PROBE_LOG_SCOPE = ContextVar("model_probe_log_scope", default=False)


class _ProbeLogFilter(logging.Filter):
    def filter(self, record):
        # httpcore DEBUG traces contain response headers and exception reprs; upstream may echo secrets.
        return not _PROBE_LOG_SCOPE.get()


for _logger_name in ("httpcore.connection", "httpcore.http11", "httpcore.connection_pool"):
    logging.getLogger(_logger_name).addFilter(_ProbeLogFilter())


class ProbeTransportError(Exception):
    """A fixed reason only: never attach the original exception or upstream bytes."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def remaining(deadline, maximum=IO_SECONDS):
    value = min(maximum, deadline - time.monotonic())
    if value <= 0:
        raise ProbeTransportError("timeout")
    return value


@dataclass(frozen=True, repr=False)
class Destination:
    url: httpx.URL
    host: str
    port: int
    entry: dict | None
    mock: bool


def _literal(host):
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return None
    if getattr(address, "ipv4_mapped", None) is not None or host != address.compressed:
        raise invalid("Unsafe model destination")
    return address


def _entries(settings):
    entries = settings.private_targets
    if not isinstance(entries, (tuple, list)) or len(entries) > 32:
        raise ModelFailure(503, 1008, "Invalid model network configuration")
    # Fail closed even for programmatically injected settings, not just the env loader.
    checked = []
    for entry in entries:
        if (not isinstance(entry, dict) or set(entry) != {"host", "scheme", "port", "cidrs"}
                or not isinstance(entry["host"], str) or not 1 <= len(entry["host"]) <= 253
                or entry["host"] != entry["host"].lower() or entry["scheme"] not in ("http", "https")
                or type(entry["port"]) is not int or not 1 <= entry["port"] <= 65535
                or not isinstance(entry["cidrs"], (tuple, list)) or not 1 <= len(entry["cidrs"]) <= 16
                or any(char in entry["host"] for char in "*%/@\\?#")):
            raise ModelFailure(503, 1008, "Invalid model network configuration")
        try:
            networks = [ipaddress.ip_network(value, strict=True) for value in entry["cidrs"]]
        except (ValueError, TypeError):
            raise ModelFailure(503, 1008, "Invalid model network configuration") from None
        for network in networks:
            if entry["scheme"] == "http":
                valid = (entry["host"] in ("127.0.0.1", "::1")
                         and network == ipaddress.ip_network(entry["host"]))
            else:
                # Public nonstandard ports need exact bounded ranges too.
                valid = network.prefixlen >= (24 if network.version == 4 else 64)
                valid = valid and not any(network.overlaps(bad) for bad in _DENIED
                                          if bad.version == network.version)
                valid = valid and (network.network_address.is_global or any(
                    network.subnet_of(private) for private in _PRIVATE if private.version == network.version))
            if not valid:
                raise ModelFailure(503, 1008, "Invalid model network configuration")
        if any((entry["host"], entry["scheme"], entry["port"]) ==
               (old["host"], old["scheme"], old["port"]) for old in checked):
            raise ModelFailure(503, 1008, "Invalid model network configuration")
        checked.append(entry)
    return checked


def validate_destination(url, settings):
    """Validate syntax and deployment-only exact rules before resolving anything."""
    if (not isinstance(url, str) or not 1 <= len(url) <= 2200 or not url.isascii()
            or any(ord(char) <= 32 or ord(char) == 127 for char in url)
            or any(char in url for char in ("%", "\\", "?", "#"))):
        raise invalid("Unsafe model destination")
    try:
        split = urlsplit(url)
        host, port = split.hostname, split.port
        parsed = httpx.URL(url)
    except (ValueError, httpx.InvalidURL):
        raise invalid("Unsafe model destination") from None
    if (split.scheme not in ("http", "https") or not host or split.username is not None
            or split.password is not None or not split.netloc or split.netloc.endswith(":")):
        raise invalid("Unsafe model destination")
    host = host.lower()
    address = _literal(host)
    if address is None:
        labels = host.split(".")
        if (len(labels) < 2 or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", item)
                                  for item in labels)
                or host in _METADATA or host.endswith((".localhost", ".local", ".internal"))
                or labels[-1].isdigit() or host.startswith("0x")):
            raise invalid("Unsafe model destination")
    port = port or (443 if split.scheme == "https" else 80)
    entries = _entries(settings)
    entry = next((item for item in entries if (item["host"], item["port"], item["scheme"]) ==
                  (host, port, split.scheme)), None)
    mock = (settings.allow_http_mock is True and split.scheme == "http" and
            host in ("127.0.0.1", "::1") and entry is not None)
    if split.scheme != "https" and not mock:
        raise invalid("HTTPS is required for model checks")
    if split.scheme == "https" and port != 443 and entry is None:
        raise invalid("Model destination port is not allowed")
    return Destination(parsed, host, port, entry, mock)


def _validate_address(address, target):
    if target.mock:
        if address != ipaddress.ip_address(target.host):
            raise invalid("Unsafe model destination")
        return
    if (getattr(address, "ipv4_mapped", None) is not None or address.is_loopback
            or address.is_link_local or address.is_multicast or address.is_reserved
            or address.is_unspecified or any(address in net for net in _DENIED if net.version == address.version)):
        raise invalid("Unsafe model destination")
    if target.entry is not None:
        if not any(address in ipaddress.ip_network(cidr) for cidr in target.entry["cidrs"]
                   if ipaddress.ip_network(cidr).version == address.version):
            raise invalid("Model destination is outside the deployment allowlist")
    elif not address.is_global:
        raise invalid("Unsafe model destination")


def resolve_and_pin(target, deadline):
    """Validate every A/AAAA answer; capacity remains held by timed-out DNS work."""
    address = _literal(target.host)
    if address is not None:
        _validate_address(address, target)
        return address.compressed
    if not _RESOLVER_SLOTS.acquire(blocking=False):
        raise ModelFailure(429, 1009, "Model resolver capacity reached")

    def resolve():
        try:
            return socket.getaddrinfo(target.host, target.port, socket.AF_UNSPEC, socket.SOCK_STREAM)
        finally:
            _RESOLVER_SLOTS.release()

    try:
        future = _RESOLVER.submit(resolve)
    except RuntimeError:
        _RESOLVER_SLOTS.release()
        raise ProbeTransportError("upstream_unavailable") from None
    try:
        answers = future.result(timeout=remaining(deadline, DNS_SECONDS))
    except FutureTimeout:
        # No cancellation/release here: a stuck libc call still owns its worker slot.
        raise ProbeTransportError("timeout") from None
    except OSError:
        raise ProbeTransportError("upstream_unavailable") from None
    if not answers or len(answers) > 256:
        raise ProbeTransportError("upstream_unavailable")
    addresses = []
    for family, _, _, _, sockaddr in answers:
        if family not in (socket.AF_INET, socket.AF_INET6):
            raise invalid("Unsafe model destination")
        try:
            address = ipaddress.ip_address(sockaddr[0])
        except ValueError:
            raise invalid("Unsafe model destination") from None
        _validate_address(address, target)
        addresses.append(address.compressed)
    remaining(deadline)
    return addresses[0]


class _DeadlineStream(SyncStream):
    """Clamp every socket operation, including repeated header reads and TLS."""

    def __init__(self, sock, deadline):
        super().__init__(sock)
        self.deadline = deadline

    def read(self, max_bytes, timeout=None):
        return super().read(max_bytes, remaining(self.deadline))

    def write(self, buffer, timeout=None):
        try:
            while buffer:
                self._sock.settimeout(remaining(self.deadline))
                sent = self._sock.send(buffer)
                if sent <= 0:
                    raise ProbeTransportError("upstream_unavailable")
                buffer = buffer[sent:]
        except TimeoutError:
            raise httpcore.WriteTimeout() from None
        except OSError:
            raise httpcore.WriteError() from None

    def start_tls(self, ssl_context, server_hostname=None, timeout=None):
        self._sock.settimeout(remaining(self.deadline))
        try:
            sock = ssl_context.wrap_socket(self._sock, server_hostname=server_hostname)
        except TimeoutError:
            self.close()
            raise httpcore.ConnectTimeout() from None
        except OSError:
            self.close()
            raise httpcore.ConnectError() from None
        try:
            remaining(self.deadline)
        except ProbeTransportError:
            sock.close()
            raise
        return _DeadlineStream(sock, self.deadline)


class _PinnedBackend(SyncBackend):
    """Numeric socket.connect only: never socket.create_connection/getaddrinfo."""

    def __init__(self, address, port, deadline):
        self.address, self.port, self.deadline = address, port, deadline

    def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        if host != self.address or port != self.port or local_address is not None:
            raise ProbeTransportError("upstream_unavailable")
        address = ipaddress.ip_address(host)
        family = socket.AF_INET if address.version == 4 else socket.AF_INET6
        sock = socket.socket(family, socket.SOCK_STREAM)
        try:
            sock.settimeout(remaining(self.deadline))
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            sock.connect((host, port) if family == socket.AF_INET else (host, port, 0, 0))
            remaining(self.deadline)
            return _DeadlineStream(sock, self.deadline)
        except BaseException:
            sock.close()
            raise


class PinnedModelTransport(httpx.BaseTransport):
    """A single-use, single-IP transport with original Host and verified TLS name."""

    def __init__(self, settings, deadline):
        if version("httpx") != "0.28.1" or version("httpcore") != "1.0.9":
            raise ModelFailure(503, 1008, "Unsupported model transport version")
        self.settings, self.deadline = settings, deadline
        self._transport = None
        self._used = False

    def handle_request(self, request):
        if self._used or request.method != "POST":
            raise invalid("Only one model probe POST is permitted")
        self._used = True
        target = validate_destination(str(request.url), self.settings)
        if target.mock:
            authorization = request.headers.get("authorization", "")
            # A real-looking credential must never be sent over the explicit HTTP exception.
            if authorization and not re.fullmatch(r"Bearer mock-[A-Za-z0-9_-]{1,80}", authorization):
                raise invalid("HTTP mock accepts synthetic mock- credentials only")
            _LOG.warning("MODEL HTTP MOCK ENABLED: synthetic credentials only; never use in production")
        address = resolve_and_pin(target, self.deadline)
        # Explicit context avoids environment CA/client certificates AND SSLKEYLOGFILE.
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.verify_mode = ssl.CERT_REQUIRED
        context.check_hostname = True
        context.load_verify_locations(cafile=certifi.where())
        self._transport = httpx.HTTPTransport(
            verify=context, trust_env=False, retries=0, http2=False,
            limits=httpx.Limits(max_connections=1, max_keepalive_connections=0),
        )
        # Private hook is deliberately confined to the statically audited, exact locked versions.
        self._transport._pool._network_backend = _PinnedBackend(address, target.port, self.deadline)
        headers = dict(request.headers)
        host = f"[{target.host}]" if ":" in target.host else target.host
        default_port = 443 if target.url.scheme == "https" else 80
        headers["host"] = host if target.port == default_port else f"{host}:{target.port}"
        pinned = httpx.Request(
            "POST", target.url.copy_with(host=address), headers=headers, stream=request.stream,
            extensions={"sni_hostname": target.host, "timeout": {
                key: remaining(self.deadline) for key in ("connect", "read", "write", "pool")
            }},
        )
        return self._transport.handle_request(pinned)

    def close(self):
        if self._transport is not None:
            self._transport.close()


def _json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _reject_constant(value):
    raise ValueError("Non-finite JSON value")


def _parse_json(body):
    # Check nesting before invoking the recursive parser; ignore delimiters in strings.
    depth, quoted, escaped = 0, False, False
    text = body.decode("utf-8", errors="strict")
    for char in text:
        if quoted:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                quoted = False
        elif char == '"':
            quoted = True
        elif char in "[{":
            depth += 1
            if depth > 32:
                raise ValueError("JSON too deep")
        elif char in "]}":
            depth -= 1
    value = json.loads(text, object_pairs_hook=_json_object, parse_constant=_reject_constant)
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, str) and any(0xD800 <= ord(char) <= 0xDFFF for char in item):
            raise ValueError("Invalid JSON string")
        if isinstance(item, float) and not (-float("inf") < item < float("inf")):
            raise ValueError("Non-finite JSON value")
        if isinstance(item, dict):
            stack.extend(item.keys())
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
    return value


def _send_bounded_json(probe, settings, deadline, transport_factory=None):
    """Send directly through a transport: no client redirects, proxies or HTTPX URL logging.

    The optional factory(settings, deadline) is local dependency injection, never request input.
    Even an injected transport must pass destination syntax rules; only real transport resolves.
    """
    validate_destination(probe.url, settings)
    remaining(deadline)
    headers = {"Content-Type": "application/json", "Accept": "application/json", "Accept-Encoding": "identity"}
    if probe.api_key:
        headers["Authorization"] = "Bearer " + probe.api_key
    request = httpx.Request("POST", probe.url, headers=headers, json=probe.body)
    factory = transport_factory or PinnedModelTransport
    response = None
    with factory(settings, deadline) as transport:
        try:
            response = transport.handle_request(request)
            remaining(deadline)
            status = response.status_code
            # Non-200 statuses are mapped without consuming or retaining upstream bodies.
            if status != 200:
                return status, None
            encoding = response.headers.get("content-encoding", "identity").strip().lower()
            if encoding != "identity":
                raise ProbeTransportError("invalid_response")
            length = response.headers.get("content-length")
            if length is not None and (not length.isascii() or not length.isdigit()
                                       or len(length) > 10 or int(length) > BODY_BYTES):
                raise ProbeTransportError("invalid_response")
            body = bytearray()
            # Raw stream, not iter_bytes(): no decompression and support local preloaded mocks.
            for chunk in response.stream:
                remaining(deadline)
                if len(body) + len(chunk) > BODY_BYTES:
                    raise ProbeTransportError("invalid_response")
                body.extend(chunk)
            remaining(deadline)
            try:
                value = _parse_json(body)
            except (ValueError, UnicodeError, RecursionError):
                raise ProbeTransportError("invalid_response") from None
            remaining(deadline)
            return status, value
        except (httpx.TimeoutException, httpcore.TimeoutException, TimeoutError):
            raise ProbeTransportError("timeout") from None
        except (httpx.RemoteProtocolError, httpcore.RemoteProtocolError):
            raise ProbeTransportError("invalid_response") from None
        except (httpx.TransportError, httpcore.NetworkError, httpcore.ProtocolError, OSError):
            raise ProbeTransportError("upstream_unavailable") from None
        finally:
            if response is not None:
                response.close()


def send_bounded_json(probe, settings, deadline, transport_factory=None):
    """Scope dependency log suppression to this probe, without touching other requests."""
    token = _PROBE_LOG_SCOPE.set(True)
    try:
        return _send_bounded_json(probe, settings, deadline, transport_factory)
    finally:
        _PROBE_LOG_SCOPE.reset(token)
