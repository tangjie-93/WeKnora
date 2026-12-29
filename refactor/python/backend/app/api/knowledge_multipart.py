"""Bounded streaming multipart parsing, after the route has authorized upload."""

import asyncio
import logging
import re
from collections.abc import Callable
from dataclasses import dataclass

import anyio
from fastapi import Request
from python_multipart import MultipartParser
from python_multipart.exceptions import MultipartParseError
from starlette.requests import ClientDisconnect

from app.core.knowledge_originals import OriginalStore, StagedOriginal, StagingWriter
from app.domain.knowledge import MAX_NAME_SIZE, MAX_REQUEST_SIZE, failure, safe_file_name

BODY_TIMEOUT = 30
FEED_SIZE = 65536
HEADER_LIMIT = 4096
TOKEN = r"[!#$%&'*+.^_`|~0-9A-Za-z-]+"
PARAM = re.compile(rf';[ \t]*({TOKEN})[ \t]*=[ \t]*(?:"([^"\\\r\n]*)"|({TOKEN}))[ \t]*')
MEDIA = re.compile(rf"{TOKEN}/{TOKEN}")
BOUNDARY = re.compile(r"[0-9A-Za-z'()+_,./:=? -]{1,70}")
DECIMAL = re.compile(r"[0-9]+")
# Dependency parser diagnostics can contain raw header bytes; keep them out of service logs.
PARSER_LOG = logging.getLogger(__name__ + ".parser")
PARSER_LOG.disabled = True


async def finish_worker[T](work: Callable[[], T], *, on_cancel: Callable[[T], None] | None = None) -> T:
    """Join disk work before cancellation can race ownership; also handle direct ASGI task cancellation."""
    with anyio.CancelScope(shield=True):
        worker = asyncio.create_task(anyio.to_thread.run_sync(work))
        try:
            return await asyncio.shield(worker)
        except asyncio.CancelledError:
            while not worker.done():
                try:
                    await asyncio.shield(worker)
                except asyncio.CancelledError:
                    continue
                except Exception:  # noqa: BLE001 — cancellation remains the externally visible outcome
                    break
            if not worker.cancelled() and worker.exception() is None and on_cancel is not None:
                await finish_worker(lambda: on_cancel(worker.result()))
            raise


def _parameters(value: str) -> tuple[str, dict[str, str]]:
    head, sep, tail = value.strip(" \t").partition(";")
    params: dict[str, str] = {}
    rest = sep + tail
    pos = 0
    while pos < len(rest):
        match = PARAM.match(rest, pos)
        if match is None or match[1].lower() in params:
            raise failure("multipart")
        params[match[1].lower()] = match[2] if match[2] is not None else match[3]
        pos = match.end()
    return head.rstrip(" \t").lower(), params


def _header(headers, name: str) -> str | None:
    values = headers.getlist(name)
    if len(values) > 1:
        raise failure("multipart")
    return values[0] if values else None


def parse_upload_content_type(headers) -> bytes:
    content_type = _header(headers, "content-type")
    if content_type is None or len(content_type) > HEADER_LIMIT:
        raise failure("multipart")
    head, params = _parameters(content_type)
    boundary = params.get("boundary", "")
    if head != "multipart/form-data" or set(params) != {"boundary"} or not BOUNDARY.fullmatch(boundary):
        raise failure("multipart")
    if boundary.endswith(" "):
        raise failure("multipart")
    encoding = _header(headers, "content-encoding")
    if encoding is not None and encoding.lower() != "identity":
        raise failure("multipart")
    length = _header(headers, "content-length")
    if length is not None:
        if not DECIMAL.fullmatch(length):
            raise failure("multipart")
        digits = length.lstrip("0")
        if len(digits) > len(str(MAX_REQUEST_SIZE)) or int(digits or "0") > MAX_REQUEST_SIZE:
            raise failure("body_limit")
    return boundary.encode("ascii")


@dataclass(frozen=True)
class PartDisposition:
    name: str
    filename: str | None


def parse_part_headers(fields: dict[str, str]) -> PartDisposition:
    if set(fields) - {"content-disposition", "content-type"}:
        raise failure("multipart")
    kind, params = _parameters(fields.get("content-disposition", ""))
    name = params.get("name")
    if kind != "form-data" or name not in ("file", "fileName"):
        raise failure("multipart")
    if set(params) != ({"name", "filename"} if name == "file" else {"name"}):
        raise failure("multipart")
    if "content-type" in fields:
        media, attributes = _parameters(fields["content-type"])
        if (
            not MEDIA.fullmatch(media)
            or media.startswith("multipart/")
            or (
                name == "fileName"
                and (
                    media != "text/plain"
                    or set(attributes) - {"charset"}
                    or attributes.get("charset", "utf-8").lower() != "utf-8"
                )
            )
        ):
            raise failure("multipart")
    filename = params.get("filename")
    return PartDisposition(name, validate_file_name(filename) if filename is not None else None)


def validate_file_name(name: str) -> str:
    if not safe_file_name(name):
        raise failure("name")
    return name


def file_type_for_name(name: str) -> str:
    base, dot, extension = name.rpartition(".")
    if not base or not dot or extension.lower() not in ("md", "txt"):
        raise failure("name")
    return extension.lower()


class _UploadParser:
    def __init__(self, boundary: bytes, store: OriginalStore):
        self.store = store
        self.writer: StagingWriter | None = None
        self.fields: dict[str, str] = {}
        self.header_name = bytearray()
        self.header_value = bytearray()
        self.header_bytes = 0
        self.fed = 0
        self.field_end = 0
        self.value_started = False
        self.part: PartDisposition | None = None
        self.parts = 0
        self.seen: set[str] = set()
        self.filename: str | None = None
        self.override = bytearray()
        self.ended = False
        self.marker = b"--" + boundary + b"--"
        self.pending = b""
        self.tail = b""
        self.started = False
        self.parser = MultipartParser(
            boundary,
            {
                "on_part_begin": self._part_begin,
                "on_header_begin": self._header_begin,
                "on_header_field": self._header_field,
                "on_header_value": self._header_value,
                "on_header_end": self._header_end,
                "on_headers_finished": self._headers_done,
                "on_part_data": self._data,
                "on_part_end": self._part_end,
                "on_end": self._end,
            },
            max_header_count=8,
            max_header_size=HEADER_LIMIT,
        )
        self.parser.logger = PARSER_LOG

    def _part_begin(self) -> None:
        self.parts += 1
        if self.parts > 2:
            raise failure("multipart")
        self.fields.clear()
        self.header_bytes = 0
        self.part = None

    def _header_begin(self) -> None:
        self.header_name.clear()
        self.header_value.clear()
        self.value_started = False

    def _header_data(self, target: bytearray, data: bytes, start: int, end: int) -> None:
        self.header_bytes += end - start
        if self.header_bytes > HEADER_LIMIT:
            raise failure("multipart")
        target.extend(data[start:end])

    def _header_field(self, data: bytes, start: int, end: int) -> None:
        self.field_end = self.fed + end
        self._header_data(self.header_name, data, start, end)

    def _header_value(self, data: bytes, start: int, end: int) -> None:
        if not self.value_started:
            # The parser skips spaces after the colon. Account for those raw
            # bytes using offsets before appending to the bounded value buffer.
            self.header_bytes += self.fed + start - self.field_end
            self.value_started = True
        self._header_data(self.header_value, data, start, end)

    def _header_end(self) -> None:
        self.header_bytes += 2
        # Empty optional headers are not meaningful for either supported part.
        if not self.value_started:
            raise failure("multipart")
        key = self.header_name.decode("ascii").lower()
        value = self.header_value.decode("utf-8")
        if (
            self.header_bytes > HEADER_LIMIT
            or len(self.fields) >= 8
            or key in self.fields
            or any((ord(ch) < 32 and ch != "\t") or ord(ch) == 127 for ch in value)
        ):
            raise failure("multipart")
        self.fields[key] = value

    def _headers_done(self) -> None:
        self.part = parse_part_headers(self.fields)
        if self.part.name in self.seen:
            raise failure("multipart")
        self.seen.add(self.part.name)
        if self.part.name == "file":
            self.filename = self.part.filename
            self.writer = self.store.create_stage()

    def _data(self, data: bytes, start: int, end: int) -> None:
        if self.part is None:
            raise failure("multipart")
        if self.part.name == "file":
            self.writer.write(data[start:end])
        else:
            if len(self.override) + end - start > MAX_NAME_SIZE:
                raise failure("name")
            self.override.extend(data[start:end])

    def _part_end(self) -> None:
        if self.part is None:
            raise failure("multipart")

    def _end(self) -> None:
        self.ended = True

    def _feed(self, data: bytes) -> None:
        for start in range(0, len(data), FEED_SIZE):
            chunk = data[start : start + FEED_SIZE]
            if self.parser.write(chunk) != len(chunk):
                raise failure("multipart")
            self.fed += len(chunk)

    def push(self, data: bytes) -> None:
        buffer = self.pending + data
        self.pending = b""
        pos = 0
        if buffer and not self.started:
            self.started = True
            if buffer[0] != ord("-"):
                raise failure("multipart")
        while not self.ended:
            index = buffer.find(self.marker, pos)
            if index < 0:
                stop = max(pos, len(buffer) - len(self.marker) + 1)
                self._feed(buffer[pos:stop])
                self.pending = buffer[stop:]
                return
            stop = index + len(self.marker)
            self._feed(buffer[pos:stop])
            pos = stop
        if len(self.tail) + len(buffer) - pos > 2:
            raise failure("multipart")
        self.tail += buffer[pos:]
        if not b"\r\n".startswith(self.tail):
            raise failure("multipart")

    def finish(self) -> StagedOriginal:
        if not self.ended or self.tail not in (b"", b"\r\n") or self.writer is None or self.filename is None:
            raise failure("multipart")
        self.parser.finalize()
        try:
            override = self.override.decode("utf-8")
        except UnicodeDecodeError:
            raise failure("name") from None
        name = validate_file_name(override) if override else self.filename
        return self.writer.seal(name, file_type_for_name(name))

    def abort(self) -> None:
        if self.writer is not None:
            self.writer.abort()


async def read_text_upload(request: Request, store: OriginalStore) -> StagedOriginal:
    parser = _UploadParser(parse_upload_content_type(request.headers), store)
    stage = None
    handed_off = False
    try:
        size = 0
        with anyio.fail_after(BODY_TIMEOUT):
            async for data in request.stream():
                size += len(data)
                if size > MAX_REQUEST_SIZE:
                    raise failure("body_limit")
                for start in range(0, len(data), FEED_SIZE):
                    chunk = data[start : start + FEED_SIZE]
                    await finish_worker(lambda chunk=chunk: parser.push(chunk))
            stage = await finish_worker(
                parser.finish, on_cancel=lambda result: store.discard(result, remove_published=False)
            )
            await anyio.lowlevel.checkpoint()
        handed_off = True
        return stage
    except (TimeoutError, MultipartParseError, UnicodeError):
        raise failure("multipart") from None
    except ClientDisconnect:
        raise
    except OSError:
        raise failure("storage") from None
    finally:
        if stage is None:
            await finish_worker(parser.abort)
        elif not handed_off:
            await finish_worker(lambda: store.discard(stage, remove_published=False))
