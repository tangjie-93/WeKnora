"""Frozen document operation limits, failures and original binding."""

import re
import unicodedata
from dataclasses import dataclass
from uuid import UUID

LIBRARY_PATH = "/api/v1/knowledge-bases/{id}/knowledge"
UPLOAD_PATH = LIBRARY_PATH + "/file"
DOWNLOAD_PATH = "/api/v1/knowledge/{id}/download"
MAX_FILE_SIZE = 1048576
MAX_REQUEST_SIZE = 1064960
MAX_NAME_SIZE = 255
SOURCE = "python-original-v1"
REFERENCE_PREFIX = "weknora-original:v1:"
UUID_PATTERN = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
HEX_UUID = re.compile(r"[0-9a-f]{32}")
SHA256_PATTERN = re.compile(r"[0-9a-f]{64}")
OPERATIONS = tuple(
    (method, re.compile(path.replace("{id}", "[^/]+")))
    for method, path in (
        ("POST", UPLOAD_PATH),
        ("GET", LIBRARY_PATH),
        ("GET", DOWNLOAD_PATH),
    )
)


class KnowledgeFailure(Exception):
    def __init__(self, status: int, code: int, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


# Shared with the publication layer. No interpolated user data.
ERRORS = {
    "request": (400, 1000, "Invalid knowledge request"),
    "multipart": (400, 1000, "Invalid multipart upload"),
    "body_limit": (400, 1000, "Upload request exceeds limit"),
    "file_limit": (400, 1000, "Upload file exceeds limit"),
    "name": (400, 1000, "Invalid text file name"),
    "text": (400, 1000, "Invalid UTF-8 text file"),
    "token_length": (400, 1010, "Authentication token is too long"),
    "tenant_header": (400, 1010, "X-Tenant-ID must be a positive integer"),
    "token": (401, 1001, "Invalid or expired authentication token"),
    "membership": (403, 1002, "Current workspace or membership is unavailable"),
    "tenant_match": (403, 1002, "Current workspace does not match authentication"),
    "upload_role": (403, 1002, "Knowledge upload is not permitted"),
    "download_role": (403, 1002, "Knowledge download is not permitted"),
    "missing": (404, 1003, "Knowledge resource not found"),
    "quota": (409, 1005, "Knowledge storage quota exceeded"),
    "configuration": (409, 1005, "Knowledge storage configuration is unsupported"),
    "storage": (500, 1007, "Knowledge storage failure"),
    "unavailable": (503, 1008, "Knowledge service unavailable"),
}


def failure(key: str) -> KnowledgeFailure:
    return KnowledgeFailure(*ERRORS[key])


def is_document_operation_path(path: str, method: str) -> bool:
    return any(method == expected and pattern.fullmatch(path) for expected, pattern in OPERATIONS)


def valid_document_id(value: object) -> bool:
    return isinstance(value, str) and UUID_PATTERN.fullmatch(value) is not None


def validate_document_id(id: str) -> None:
    if not valid_document_id(id):
        raise failure("request")


def safe_file_name(value: object) -> bool:
    return (
        isinstance(value, str)
        and bool(value)
        and value == value.strip()
        and value not in (".", "..")
        and not any(ch in "/\\:" or unicodedata.category(ch) in ("Cc", "Cf", "Cs") for ch in value)
        and len(value.encode("utf-8")) <= MAX_NAME_SIZE
    )


@dataclass(frozen=True)
class OriginalBinding:
    document_id: str
    object_id: str

    @property
    def reference(self) -> str:
        return f"{REFERENCE_PREFIX}{UUID(self.document_id).hex}:{self.object_id}"

    @property
    def basename(self) -> str:
        if not valid_document_id(self.document_id) or not HEX_UUID.fullmatch(self.object_id):
            raise failure("storage")
        return f"o-{UUID(self.document_id).hex}-{self.object_id}"


def original_marked(source: object, reference: object) -> bool:
    return source == SOURCE or isinstance(reference, str) and reference.startswith(REFERENCE_PREFIX)


def parse_original_binding(document_id: str, source: str, reference: str) -> OriginalBinding | None:
    if source != SOURCE or not valid_document_id(document_id) or not isinstance(reference, str):
        return None
    if not reference.startswith(REFERENCE_PREFIX):
        return None
    parts = reference[len(REFERENCE_PREFIX) :].split(":")
    if len(parts) != 2 or parts[0] != UUID(document_id).hex or not HEX_UUID.fullmatch(parts[1]):
        return None
    return OriginalBinding(document_id, parts[1])
