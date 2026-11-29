"""Independent model secrets and deployment-only outbound policy (no dotenv)."""

import ipaddress
import json
import logging
import os
import re
from dataclasses import dataclass, field

from app.domain.models import ModelFailure

_PRIVATE_NETWORKS = tuple(ipaddress.ip_network(value) for value in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7"))


def _unavailable():
    return ModelFailure(503, 1008, "模型部署配置不可用")


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result


def _target(entry, allow_http_mock):
    if type(entry) is not dict or set(entry) != {"host", "scheme", "port", "cidrs"}:
        raise ValueError
    host, scheme, port, cidrs = (entry[key] for key in ("host", "scheme", "port", "cidrs"))
    if (type(host) is not str or not 1 <= len(host) <= 253 or not host.isascii() or
            type(port) is not int or not 1 <= port <= 65535 or
            type(cidrs) not in (list, tuple) or not 1 <= len(cidrs) <= 16):
        raise ValueError
    host = host.lower()
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
        if ("." not in host or host.endswith((".local", ".localhost", ".internal")) or
                host in ("metadata.google.internal", "metadata.goog", "instance-data.ec2.internal") or
                any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part)
                    for part in host.split(".")) or re.fullmatch(r"[0-9.]+", host)):
            raise ValueError
    else:
        if "%" in host or getattr(address, "ipv4_mapped", None):
            raise ValueError
        host = str(address)
    mock = allow_http_mock and host in ("127.0.0.1", "::1") and scheme == "http"
    if scheme != "https" and not mock:
        raise ValueError
    networks = []
    for value in cidrs:
        if type(value) is not str or len(value) > 64:
            raise ValueError
        network = ipaddress.ip_network(value, strict=True)
        if mock:
            if network.num_addresses != 1 or network.network_address != address:
                raise ValueError
        else:
            private = any(network.version == parent.version and network.subnet_of(parent)
                          for parent in _PRIVATE_NETWORKS)
            if (network.prefixlen < (24 if network.version == 4 else 64) or
                    not (private or (network.network_address.is_global and
                                     network.broadcast_address.is_global)) or
                    network.network_address.is_multicast or network.network_address.is_reserved or
                    network.network_address.is_link_local or network.network_address.is_loopback):
                raise ValueError
            if address is not None and address not in network:
                raise ValueError
        networks.append(str(network))
    return {"host": host, "scheme": scheme, "port": port, "cidrs": tuple(networks)}


@dataclass(frozen=True)
class ModelSettings:
    """Deployment injection only; never serialize or log the settings object."""

    aes_key: str = field(default="", repr=False)
    private_targets: tuple[dict, ...] = ()
    allow_http_mock: bool = False

    def __post_init__(self):
        try:
            if (type(self.allow_http_mock) is not bool or
                    type(self.private_targets) not in (tuple, list) or len(self.private_targets) > 32):
                raise ValueError
            targets = tuple(_target(entry, self.allow_http_mock) for entry in self.private_targets)
            identities = [(entry["host"], entry["scheme"], entry["port"]) for entry in targets]
            if len(set(identities)) != len(identities):
                raise ValueError
            object.__setattr__(self, "private_targets", targets)
        except (ValueError, TypeError, OverflowError):
            raise _unavailable() from None
        if self.allow_http_mock:
            logging.getLogger(__name__).warning(
                "SECURITY: model HTTP mock enabled; isolated development and synthetic keys only")


def load_model_settings():
    """Read only explicit process variables; invalid AES keys fail only on secret use."""
    try:
        raw = os.environ.get("WEKNORA_MODEL_PRIVATE_TARGETS", "[]")
        if len(raw.encode("utf-8")) > 16384:
            raise ValueError
        targets = json.loads(raw, object_pairs_hook=_unique_object,
                             parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
        mock = os.environ.get("WEKNORA_MODEL_ALLOW_HTTP_MOCK", "false")
        if mock not in ("true", "false") or type(targets) is not list:
            raise ValueError
        return ModelSettings(aes_key=os.environ.get("SYSTEM_AES_KEY", ""),
                             private_targets=tuple(targets), allow_http_mock=mock == "true")
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise _unavailable() from None
