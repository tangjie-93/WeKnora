"""Private originals, with descriptor-relative ownership and publication."""

import codecs
import hashlib
import json
import logging
import os
import stat
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from uuid import uuid4

from app.core.config import BACKEND_ROOT
from app.domain.knowledge import MAX_FILE_SIZE, KnowledgeFailure, OriginalBinding, failure

logger = logging.getLogger(__name__)


def _absolute(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute() or path.anchor != "/" or ".." in path.parts or "\0" in value:
        raise ValueError("Invalid storage location")
    return path


def _scope_identity(path: Path) -> tuple[set[tuple[int, int]], tuple[int, int] | None]:
    """Identify the real ancestor chain and, if present, the scope itself."""
    scopes = set()
    real = Path("/")
    current = _identity(real.stat())
    scopes.add(current)
    for component in path.parts[1:]:
        entry = real / component
        try:
            info = entry.lstat()
        except FileNotFoundError:
            # A future directory can only be created beneath its existing ancestors.
            return scopes, None
        if stat.S_ISLNK(info.st_mode):
            # Dangling or otherwise unobservable aliases are not a confirmed public scope.
            real = entry.resolve(strict=True)
            for ancestor in real.parents:
                scopes.add(_identity(ancestor.stat()))
            info = real.stat()
        else:
            real = entry
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError("Configured scope is not a directory")
        current = _identity(info)
        scopes.add(current)
    return scopes, current


def _public_scopes() -> tuple[Path, ...]:
    project = BACKEND_ROOT.parents[1]
    checkout = next((p for p in (project, *project.parents) if (p / ".git").exists()), project)
    frontend = BACKEND_ROOT.parent / "frontend"
    declared = json.loads(os.environ.get("WEKNORA_KNOWLEDGE_PUBLIC_ROOTS", "null"))
    if not isinstance(declared, list) or not declared or any(not isinstance(p, str) for p in declared):
        raise ValueError("Public locations must be explicitly configured")
    legacy = _absolute(os.environ.get("LOCAL_STORAGE_BASE_DIR") or "/data/files")
    return (
        checkout,
        project,
        frontend,
        frontend / "public",
        frontend / "dist",
        BACKEND_ROOT / "static",
        legacy,
        *(_absolute(p) for p in declared),
    )


def _check_isolation(
    root: tuple[int, int], ancestors: set[tuple[int, int]], public: tuple[Path, ...], db_directory: Path
) -> None:
    for scope in public:
        observed, endpoint = _scope_identity(scope)
        if root in observed or endpoint in ancestors:
            raise ValueError("Original location overlaps a public scope")
    if root in _scope_identity(db_directory)[0]:
        raise ValueError("Original location contains the database directory")


def validate_original_root(root: Path, db_path: Path) -> None:
    store = OriginalStore(_absolute(str(root)), _public_scopes(), db_path.parent)
    os.close(store.open_root())


def load_original_store(db_path: Path) -> "OriginalStore":
    try:
        root = _absolute(os.environ.get("WEKNORA_KNOWLEDGE_ORIGINALS_ROOT", ""))
        if (
            not all(
                hasattr(os, name)
                for name in ("O_NOFOLLOW", "O_DIRECTORY", "O_CLOEXEC", "O_NONBLOCK", "getuid")
            )
            or not {os.open, os.link, os.unlink, os.stat}.issubset(os.supports_dir_fd)
            or not {os.link, os.stat}.issubset(os.supports_follow_symlinks)
        ):
            raise ValueError("Private file operations are not supported")
        store = OriginalStore(root, _public_scopes(), db_path.parent)
        os.close(store.open_root())
        return store
    except (OSError, ValueError, RuntimeError, KnowledgeFailure):
        return OriginalStore(None)


def _identity(info: os.stat_result) -> tuple[int, int]:
    return info.st_dev, info.st_ino


def _private_regular(info: os.stat_result) -> bool:
    return stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077


def _close(fd: int) -> None:
    try:
        os.close(fd)
    except OSError:
        logger.warning("knowledge_original operation=close outcome=failed")


def _unlink_owned(root_fd: int, name: str, identity: tuple[int, int]) -> None:
    try:
        info = os.stat(name, dir_fd=root_fd, follow_symlinks=False)
        if _identity(info) != identity or not _private_regular(info):
            raise OSError("Identity changed")
        os.unlink(name, dir_fd=root_fd)
    except FileNotFoundError:
        return


@dataclass
class StagedOriginal:
    root_fd: int
    temp_name: str | None
    identity: tuple[int, int]
    name: str
    file_type: str
    size: int
    sha256: str
    published_name: str | None = None


class StagingWriter:
    def __init__(self, root_fd: int, fd: int, temp_name: str, identity: tuple[int, int]):
        self.root_fd = root_fd
        self.fd = fd
        self.temp_name = temp_name
        self.identity = identity
        self.size = 0
        self.digest = hashlib.sha256()
        self.decoder = codecs.getincrementaldecoder("utf-8")("strict")
        self.at_start = True
        self.non_whitespace = False

    def _validate_text(self, chunk: bytes, *, final: bool) -> None:
        try:
            text = self.decoder.decode(chunk, final=final)
        except UnicodeDecodeError:
            raise failure("text") from None
        if self.at_start and text:
            self.at_start = False
            text = text.removeprefix("﻿")
        for char in text:
            if char not in "\r\n\t" and unicodedata.category(char) == "Cc":
                raise failure("text")
            if not char.isspace():
                self.non_whitespace = True

    def write(self, chunk: bytes) -> None:
        if self.size + len(chunk) > MAX_FILE_SIZE:
            raise failure("file_limit")
        self._validate_text(chunk, final=False)
        pending = memoryview(chunk)
        while pending:
            count = os.write(self.fd, pending)
            if count <= 0:
                raise OSError("Incomplete write")
            pending = pending[count:]
        self.digest.update(chunk)
        self.size += len(chunk)

    def seal(self, name: str, file_type: str) -> StagedOriginal:
        self._validate_text(b"", final=True)
        if not self.non_whitespace:
            raise failure("text")
        os.fsync(self.fd)
        fd, self.fd = self.fd, -1
        os.close(fd)
        stage = StagedOriginal(
            self.root_fd, self.temp_name, self.identity, name, file_type, self.size, self.digest.hexdigest()
        )
        self.root_fd = -1
        return stage

    def abort(self) -> None:
        if self.fd != -1:
            fd, self.fd = self.fd, -1
            _close(fd)
        if self.root_fd != -1:
            fd, self.root_fd = self.root_fd, -1
            try:
                _unlink_owned(fd, self.temp_name, self.identity)
                os.fsync(fd)
            except OSError:
                logger.warning("knowledge_original operation=discard outcome=failed")
            finally:
                _close(fd)


class OriginalStore:
    def __init__(self, root: Path | None, public: tuple[Path, ...] = (), db_directory: Path | None = None):
        self.root = root
        self.public = public
        self.db_directory = db_directory

    def require_configured(self) -> None:
        if self.root is None:
            raise failure("unavailable")

    def open_root(self) -> int:
        self.require_configured()
        flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_RDONLY
        fd = -1
        try:
            if self.root == Path("/"):
                raise ValueError("Root directory is not private storage")
            fd = os.open("/", flags)
            ancestors = {_identity(os.fstat(fd))}
            for component in self.root.parts[1:]:
                child = os.open(component, flags, dir_fd=fd)
                parent, fd = fd, child
                os.close(parent)
                ancestors.add(_identity(os.fstat(fd)))
            info = os.fstat(fd)
            if self.db_directory is not None:
                _check_isolation(_identity(info), ancestors, self.public, self.db_directory)
            if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
                raise OSError("Directory is not private")
            os.fsync(fd)
            return fd
        except (OSError, ValueError, RuntimeError):
            if fd != -1:
                _close(fd)
            raise failure("unavailable") from None

    def create_stage(self) -> StagingWriter:
        root = self.open_root()
        name = f"t-{uuid4().hex}"
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
        fd = -1
        identity = None
        try:
            fd = os.open(name, flags, 0o600, dir_fd=root)
            info = os.fstat(fd)
            identity = _identity(info)
            if not _private_regular(info) or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1:
                raise OSError("Staging file is not private")
            return StagingWriter(root, fd, name, identity)
        except OSError:
            if fd != -1:
                _close(fd)
            try:
                if identity is not None:
                    _unlink_owned(root, name, identity)
            except OSError:
                logger.warning("knowledge_original operation=create outcome=cleanup_failed")
            finally:
                _close(root)
            raise failure("storage") from None

    def publish(self, stage: StagedOriginal, binding: OriginalBinding) -> None:
        fd, temp, final = stage.root_fd, stage.temp_name, binding.basename
        if temp is None:
            raise OSError("Staging file unavailable")
        info = os.stat(temp, dir_fd=fd, follow_symlinks=False)
        if _identity(info) != stage.identity or not _private_regular(info) or info.st_nlink != 1:
            raise OSError("Staging identity changed")
        os.link(temp, final, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        stage.published_name = final
        _unlink_owned(fd, temp, stage.identity)
        stage.temp_name = None
        os.fsync(fd)

    def discard(self, stage: StagedOriginal, *, remove_published: bool) -> None:
        fd, stage.root_fd = stage.root_fd, -1
        if fd == -1:
            return
        names = stage.temp_name, stage.published_name if remove_published else None
        try:
            for name in filter(None, names):
                try:
                    _unlink_owned(fd, name, stage.identity)
                except OSError:
                    logger.warning("knowledge_original operation=discard outcome=failed")
            if any(names):
                os.fsync(fd)
        except OSError:
            logger.warning("knowledge_original operation=sync outcome=failed")
        finally:
            _close(fd)

    def read(self, binding: OriginalBinding, expected_size: int) -> bytes:
        if type(expected_size) is not int or not 1 <= expected_size <= MAX_FILE_SIZE:
            raise failure("storage")
        root = self.open_root()
        fd = -1
        try:
            fd = os.open(
                binding.basename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=root
            )
            info = os.fstat(fd)
            if not _private_regular(info) or info.st_nlink != 1 or info.st_size != expected_size:
                raise OSError("Invalid original file")
            content = bytearray()
            while len(content) <= expected_size:
                chunk = os.read(fd, min(65536, expected_size + 1 - len(content)))
                if not chunk:
                    break
                content.extend(chunk)
            if len(content) != expected_size:
                raise OSError("Original file changed")
            owned, fd = fd, -1
            os.close(owned)
            owned, root = root, -1
            os.close(owned)
            return bytes(content)
        except OSError:
            raise failure("storage") from None
        finally:
            if fd != -1:
                _close(fd)
            if root != -1:
                _close(root)
