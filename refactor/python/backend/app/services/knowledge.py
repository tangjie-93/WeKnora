"""Document authorization, short write transactions and conservative commit reconciliation."""

import logging
import sqlite3
from contextlib import contextmanager
from dataclasses import dataclass
from enum import Enum, auto
from pathlib import Path
from uuid import uuid4

from app.api.schemas.knowledge import DocumentView, make_attachment_headers, project_document
from app.core.config import check_owned_file, checked_path
from app.core.database import connect_auth_database
from app.core.knowledge_originals import OriginalStore, StagedOriginal
from app.core.security import decode_token, timestamp
from app.domain.auth import AuthFailure
from app.domain.knowledge import SOURCE, KnowledgeFailure, OriginalBinding, failure, parse_original_binding
from app.domain.knowledge_bases import KnowledgeBaseFailure
from app.repositories import knowledge as repository
from app.repositories.knowledge_bases import find_storage_backend, load_storage_metadata
from app.services.knowledge_bases import allowed_storage_providers

logger = logging.getLogger(__name__)
CONTRIBUTORS = ("owner", "admin", "contributor")


@dataclass(frozen=True)
class Committed:
    document: DocumentView


@dataclass(frozen=True)
class Duplicate:
    document: DocumentView


UploadResult = Committed | Duplicate


@dataclass(frozen=True)
class DocumentPage:
    items: list[DocumentView]
    total: int
    page: int
    page_size: int
    can_upload: bool


@dataclass(frozen=True)
class Attachment:
    headers: dict[str, str]
    content: bytes


class CommitOutcome(Enum):
    CONFIRMED_COMMITTED = auto()
    CONFIRMED_ROLLBACK = auto()
    UNKNOWN = auto()


class DatabasePathGuard:
    """Observations can veto a probe, never prove physical connection identity."""

    def __init__(self, path: Path):
        self.path = path
        self.original = self._observe()
        self.valid = self.original is not None
        self.proven_rollback = False

    def _observe(self) -> tuple[int, int] | None:
        try:
            info = check_owned_file(checked_path(self.path))
            return info.st_dev, info.st_ino
        except (OSError, ValueError):
            return None

    def check(self) -> bool:
        self.valid = self.valid and self._observe() == self.original
        return self.valid


def _role(identity) -> str:
    # AuthIdentity selects the active membership for its own tenant first.
    return identity.memberships[0]["role"]


def _upload_role(identity, subject) -> bool:
    role = _role(identity)
    return role in ("owner", "admin") or (
        role == "contributor" and bool(subject["creator_id"]) and subject["creator_id"] == identity.user["id"]
    )


def _is_local_backend(row) -> bool:
    return row is not None and row["provider"] == "local" and row["status"] == "active"


def _declared_provider(subject, *, legacy: bool) -> str:
    shape, kind, value, count = (
        (
            subject["legacy_shape"],
            subject["legacy_kind"],
            subject["legacy_provider"],
            subject["legacy_provider_keys"],
        )
        if legacy
        else (
            subject["provider_shape"],
            subject["provider_kind"],
            subject["provider"],
            subject["provider_keys"],
        )
    )
    if (
        shape not in ("absent", "null", "object")
        or kind not in (None, "text")
        or (kind == "text" and value is None)
        or (count is not None and count > 1)
    ):
        raise failure("storage")
    return (value or "").strip().lower()


def _local_configuration(conn, identity, subject) -> bool:
    tenant_id = identity.tenant["id"]
    provider = _declared_provider(subject, legacy=False)
    legacy = _declared_provider(subject, legacy=True)
    if subject["legacy_invalid"]:
        raise failure("storage")
    if (
        subject["legacy_unsupported"]
        or subject["provider_unsupported"]
        or (provider or "local") != "local"
        or (legacy or "local") != "local"
    ):
        return False
    if "local" not in allowed_storage_providers():
        return False
    provider = provider or legacy
    backend_id = subject["storage_backend_id"]
    if backend_id is not None:
        if not isinstance(backend_id, str):
            raise failure("storage")
        backend = find_storage_backend(conn, tenant_id, backend_id=backend_id)
        return _is_local_backend(backend) and backend["deleted_at"] is None
    if provider:
        alias = find_storage_backend(conn, tenant_id, provider=provider)
        if alias is not None and alias["status"] == "active":
            return _is_local_backend(alias)
    try:
        defaults = load_storage_metadata(conn, tenant_id)
    except KnowledgeBaseFailure:
        raise failure("storage") from None
    default_provider = (defaults["default_provider"] or "").strip().lower()
    default_backend_id = defaults["default_storage_backend_id"]
    if default_backend_id is not None:
        if not isinstance(default_backend_id, str):
            raise failure("storage")
        backend = find_storage_backend(conn, tenant_id, backend_id=default_backend_id)
        return (
            _is_local_backend(backend) and backend["deleted_at"] is None and default_provider in ("", "local")
        )
    return default_provider in ("", "local")


def _quota(conn, tenant, size: int) -> None:
    used, quota = tenant["storage_used"], tenant["storage_quota"]
    if any(type(value) is not int or value < 0 for value in (used, quota)):
        raise failure("storage")
    if used + repository.sum_unprocessed_original_bytes(conn, tenant["id"]) + size > quota:
        raise failure("quota")


def _normalized_failure(exc: Exception) -> Exception:
    if isinstance(exc, KnowledgeFailure):
        return exc
    if isinstance(exc, AuthFailure):
        if exc.code not in (1007, 1008):
            return exc
        if exc.code == 1008:
            return failure("unavailable")
    if isinstance(exc, sqlite3.Error) and getattr(exc, "sqlite_errorcode", 0) & 255 in (
        sqlite3.SQLITE_BUSY,
        sqlite3.SQLITE_LOCKED,
        sqlite3.SQLITE_CANTOPEN,
    ):
        return failure("unavailable")
    return failure("storage")


class KnowledgeService:
    def __init__(self, auth_service, originals: OriginalStore):
        self.auth = auth_service
        self.originals = originals

    def _authenticate(self, raw: str) -> None:
        self.auth.require_available()
        decode_token(raw, self.auth.secret, "access")

    @contextmanager
    def _snapshot(self, raw: str, tenant_id: int | None):
        try:
            self._authenticate(raw)
            with connect_auth_database(self.auth.settings) as conn:
                conn.execute("BEGIN")
                yield conn, self.auth.current_identity_in_connection(conn, raw, tenant_id)
        except Exception as exc:  # noqa: BLE001 — normalize untrusted boundary failures
            raise _normalized_failure(exc) from None

    @staticmethod
    def _subject(conn, identity, kb_id: str):
        subject = repository.find_subject(conn, identity.tenant["id"], kb_id)
        if subject is None:
            raise failure("missing")
        return subject

    def allows_upload(self, conn, identity, subject) -> bool:
        return (
            _upload_role(identity, subject)
            and _local_configuration(conn, identity, subject)
            and self.originals.root is not None
        )

    def _require_upload(self, conn, identity, kb_id: str) -> None:
        subject = self._subject(conn, identity, kb_id)
        if not _upload_role(identity, subject):
            raise failure("upload_role")
        if not _local_configuration(conn, identity, subject):
            raise failure("configuration")
        self.originals.require_configured()

    def preflight_upload(self, raw: str, tenant_id: int | None, kb_id: str) -> None:
        with self._snapshot(raw, tenant_id) as (conn, identity):
            self._require_upload(conn, identity, kb_id)

    def list(self, raw: str, tenant_id: int | None, kb_id: str, page: int, page_size: int) -> DocumentPage:
        with self._snapshot(raw, tenant_id) as (conn, identity):
            subject = self._subject(conn, identity, kb_id)
            can_upload = self.allows_upload(conn, identity, subject)
            total, rows = repository.list_documents(
                conn, identity.tenant["id"], kb_id, (page - 1) * page_size, page_size
            )
            return DocumentPage(
                [project_document(row, may_download=_role(identity) in CONTRIBUTORS) for row in rows],
                total,
                page,
                page_size,
                can_upload,
            )

    def download(self, raw: str, tenant_id: int | None, document_id: str) -> Attachment:
        with self._snapshot(raw, tenant_id) as (conn, identity):
            row = repository.find_download_subject(conn, identity.tenant["id"], document_id)
            if row is None:
                raise failure("missing")
            if _role(identity) not in CONTRIBUTORS:
                raise failure("download_role")
            document = project_document(row, may_download=True)
            if not document.can_download:
                raise failure("missing")
            binding = parse_original_binding(document_id, row["source"], row["file_path"])
        content = self.originals.read(binding, document.file_size)
        return Attachment(
            make_attachment_headers(document.file_name, document.file_type, len(content)), content
        )

    def reconcile_commit(
        self, binding, expected_row, writer_closed: bool, path_guard: DatabasePathGuard
    ) -> CommitOutcome:
        if not writer_closed or not path_guard.check():
            return CommitOutcome.UNKNOWN
        try:
            with connect_auth_database(self.auth.settings) as conn:
                if not path_guard.check():
                    return CommitOutcome.UNKNOWN
                observed = repository.read_binding_by_id(conn, binding.document_id)
            if not path_guard.check():
                return CommitOutcome.UNKNOWN
            if observed is None:
                return (
                    CommitOutcome.CONFIRMED_ROLLBACK if path_guard.proven_rollback else CommitOutcome.UNKNOWN
                )
            keys = (
                "id",
                "tenant_id",
                "knowledge_base_id",
                "type",
                "source",
                "file_name",
                "file_type",
                "file_size",
                "file_path",
                "file_hash",
            )
            if all(observed[key] == getattr(expected_row, key) for key in keys):
                return CommitOutcome.CONFIRMED_COMMITTED
        except Exception:  # noqa: BLE001 — unreadable probe is never evidence
            logger.warning("knowledge_storage operation=probe outcome=failed")
        return CommitOutcome.UNKNOWN

    def commit_upload(self, raw, tenant_id, kb_id, staged: StagedOriginal) -> UploadResult:
        conn = manager = None
        attempted = confirmed = False
        outcome = None
        error = None
        writer_closed = False
        remove_published = True
        result = entry = None
        try:
            self._authenticate(raw)
            guard = DatabasePathGuard(self.auth.settings.db_path)
            binding = OriginalBinding(str(uuid4()), uuid4().hex)
            manager = connect_auth_database(self.auth.settings)
            conn = manager.__enter__()
            guard.check()
            conn.execute("BEGIN IMMEDIATE")
            identity = self.auth.current_identity_in_connection(conn, raw, tenant_id)
            self._require_upload(conn, identity, kb_id)
            tenant = identity.tenant
            prior = repository.find_duplicate(conn, tenant["id"], kb_id, staged.file_type, staged.sha256)
            if prior is not None:
                result = Duplicate(project_document(prior, may_download=True))
            else:
                _quota(conn, tenant, staged.size)
                now = timestamp()
                entry = repository.NewDocument(
                    binding.document_id,
                    tenant["id"],
                    kb_id,
                    "file",
                    staged.name,
                    SOURCE,
                    staged.name,
                    staged.file_type,
                    staged.size,
                    binding.reference,
                    staged.sha256,
                    "unprocessed",
                    "disabled",
                    now,
                    now,
                )
                repository.insert_document(conn, entry)
                result = Committed(project_document({**vars(entry), "valid_hash": 1}, may_download=True))
                self.originals.publish(staged, binding)
                attempted = True
                remove_published = False
                conn.commit()
                confirmed = True
        except BaseException as exc:  # noqa: BLE001 — commit interruption is ambiguous
            error = exc
        finally:
            try:
                if conn is not None:
                    try:
                        if not confirmed and conn.in_transaction:
                            conn.rollback()
                            guard.proven_rollback = not conn.in_transaction
                    except Exception:  # noqa: BLE001 — cannot claim rollback
                        logger.warning("knowledge_storage operation=rollback outcome=failed")
                    try:
                        manager.__exit__(None, None, None)
                        writer_closed = True
                    except Exception as exc:  # noqa: BLE001 — normalize untrusted boundary failures
                        logger.warning("knowledge_storage operation=writer_close outcome=failed")
                        if error is None and not confirmed:
                            error = exc
                if attempted and not confirmed:
                    outcome = self.reconcile_commit(binding, entry, writer_closed, guard)
                    remove_published = outcome is CommitOutcome.CONFIRMED_ROLLBACK
                    logger.warning("knowledge_storage operation=reconcile outcome=%s", outcome.name)
            finally:
                self.originals.discard(staged, remove_published=remove_published)
        if confirmed or outcome is CommitOutcome.CONFIRMED_COMMITTED:
            return result
        if error is not None:
            if not isinstance(error, Exception):
                raise error
            raise (failure("storage") if attempted else _normalized_failure(error)) from None
        return result
