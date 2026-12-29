"""Bounded, parameterized SQLite queries for the document slice."""

from dataclasses import dataclass
from sqlite3 import Connection, Row

from app.api.schemas.knowledge import created_at_sort_key, is_sha256
from app.domain.knowledge import MAX_FILE_SIZE, REFERENCE_PREFIX, SOURCE, failure, parse_original_binding

# CONFIG projections never return their payloads. Validate the known legacy shape in SQLite.
SUBJECT = """
SELECT id, tenant_id, creator_id, storage_backend_id,
  CASE WHEN storage_provider_config IS NULL THEN 'absent'
       WHEN NOT json_valid(storage_provider_config) THEN 'invalid'
       ELSE json_type(storage_provider_config) END AS provider_shape,
  CASE WHEN json_valid(storage_provider_config) THEN json_type(storage_provider_config, '$.provider') END AS provider_kind,
  CASE WHEN json_valid(storage_provider_config) THEN CASE WHEN
    json_type(storage_provider_config, '$.provider') = 'text' AND
    length(CAST(json_extract(storage_provider_config, '$.provider') AS BLOB)) <= 32
    THEN json_extract(storage_provider_config, '$.provider') END END AS provider,
  CASE WHEN json_valid(storage_provider_config) THEN
    (SELECT count(*) FROM json_each(storage_provider_config) WHERE key = 'provider') END AS provider_keys,
  CASE WHEN json_valid(storage_provider_config) AND json_type(storage_provider_config) = 'object' THEN
    EXISTS (SELECT 1 FROM json_each(storage_provider_config) WHERE key <> 'provider')
    ELSE 0 END AS provider_unsupported,
  CASE WHEN cos_config IS NULL THEN 'absent' WHEN NOT json_valid(cos_config) THEN 'invalid'
       ELSE json_type(cos_config) END AS legacy_shape,
  CASE WHEN json_valid(cos_config) THEN json_type(cos_config, '$.provider') END AS legacy_kind,
  CASE WHEN json_valid(cos_config) THEN CASE WHEN json_type(cos_config, '$.provider') = 'text' AND
    length(CAST(json_extract(cos_config, '$.provider') AS BLOB)) <= 32
    THEN json_extract(cos_config, '$.provider') END END AS legacy_provider,
  CASE WHEN json_valid(cos_config) THEN (SELECT count(*) FROM json_each(cos_config) WHERE key = 'provider')
    END AS legacy_provider_keys,
  CASE WHEN json_valid(cos_config) AND json_type(cos_config) = 'object' THEN EXISTS (
    SELECT 1 FROM json_each(cos_config) WHERE
      (key IN ('secret_id', 'secret_key', 'region', 'bucket_name', 'app_id', 'path_prefix', 'endpoint')
       AND type <> 'text') OR (key IN ('use_ssl', 'force_path_style') AND type NOT IN ('true', 'false'))
    ) ELSE 0 END AS legacy_invalid,
  CASE WHEN json_valid(cos_config) AND json_type(cos_config) = 'object' THEN EXISTS (
    SELECT 1 FROM json_each(cos_config) WHERE key <> 'provider' AND
        NOT (key IN ('secret_id', 'secret_key', 'region', 'bucket_name', 'app_id', 'path_prefix', 'endpoint')
             AND type = 'text' AND atom = '') AND
        NOT (key IN ('use_ssl', 'force_path_style') AND type = 'false')
    ) ELSE 0 END AS legacy_unsupported
FROM knowledge_bases WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL AND is_temporary = 0 AND type = ?
"""

# Bound text crossing SQLite's process boundary; full opaque legacy paths/hashes are never needed.
PROJECTION = """
 d.id, d.knowledge_base_id, CASE WHEN length(d.type) <= 16 THEN d.type END AS type,
 CASE WHEN length(CAST(d.title AS BLOB)) <= 1020 THEN d.title END AS title,
 CASE WHEN length(CAST(d.file_name AS BLOB)) <= 255 THEN d.file_name END AS file_name,
 CASE WHEN length(CAST(d.file_type AS BLOB)) <= 32 THEN d.file_type END AS file_type,
 d.file_size, CASE WHEN length(d.parse_status) <= 16 THEN d.parse_status END AS parse_status,
 CASE WHEN length(d.enable_status) <= 16 THEN d.enable_status END AS enable_status,
 CASE WHEN length(CAST(d.created_at AS BLOB)) <= 64 THEN d.created_at END AS created_at,
 CASE WHEN d.source = :source THEN :source END AS source,
 CASE WHEN substr(d.file_path, 1, :prefix_len) = :prefix THEN substr(d.file_path, 1, :ref_limit) END AS file_path,
 knowledge_sha256(CASE WHEN length(CAST(d.file_hash AS BLOB)) = 64 THEN d.file_hash END) AS valid_hash
"""
DOC_SCOPE = "d.knowledge_base_id = :kb AND d.tenant_id = :tenant AND d.deleted_at IS NULL"
BINDING_COLUMNS = (
    "id, tenant_id, knowledge_base_id, type, source, file_name, file_type, file_size, file_path, file_hash"
)


@dataclass(frozen=True)
class NewDocument:
    id: str
    tenant_id: int
    knowledge_base_id: str
    type: str
    title: str
    source: str
    file_name: str
    file_type: str
    file_size: int
    file_path: str
    file_hash: str
    parse_status: str
    enable_status: str
    created_at: str
    updated_at: str


def _parameters(conn: Connection, tenant_id: int, kb_id: str = "", **parameters) -> dict:
    conn.create_function("knowledge_sha256", 1, is_sha256, deterministic=True)
    return {
        "tenant": tenant_id,
        "kb": kb_id,
        "source": SOURCE,
        "prefix": REFERENCE_PREFIX,
        "prefix_len": len(REFERENCE_PREFIX),
        "ref_limit": len(REFERENCE_PREFIX) + 66,
        **parameters,
    }


def find_subject(conn: Connection, tenant_id: int, kb_id: str) -> Row | None:
    return conn.execute(SUBJECT, (kb_id, tenant_id, "document")).fetchone()


def find_download_subject(conn: Connection, tenant_id: int, document_id: str) -> Row | None:
    return conn.execute(
        f"""
      SELECT {PROJECTION} FROM knowledges AS d JOIN knowledge_bases AS k ON k.id = d.knowledge_base_id
      WHERE d.id = :id AND d.tenant_id = :tenant AND k.tenant_id = :tenant
       AND d.deleted_at IS NULL AND k.deleted_at IS NULL AND k.is_temporary = 0 AND k.type = :kind
    """,
        _parameters(conn, tenant_id, id=document_id, kind="document"),
    ).fetchone()


def list_documents(
    conn: Connection, tenant_id: int, kb_id: str, offset: int, limit: int
) -> tuple[int, list[Row]]:
    conn.create_function("knowledge_created_time", 1, created_at_sort_key, deterministic=True)
    params = _parameters(conn, tenant_id, kb_id, offset=offset, limit=limit)
    total = conn.execute(f"SELECT count(*) FROM knowledges AS d WHERE {DOC_SCOPE}", params).fetchone()[0]
    rows = conn.execute(
        f"""
      SELECT {PROJECTION} FROM knowledges AS d WHERE {DOC_SCOPE}
      ORDER BY knowledge_created_time(CASE WHEN length(CAST(d.created_at AS BLOB)) <= 64 THEN d.created_at END)
         DESC NULLS LAST, d.id COLLATE BINARY DESC LIMIT :limit OFFSET :offset
    """,
        params,
    ).fetchall()
    return total, rows


def find_duplicate(conn: Connection, tenant_id: int, kb_id: str, file_type: str, sha256: str) -> Row | None:
    return conn.execute(
        f"""
      SELECT {PROJECTION} FROM knowledges AS d WHERE {DOC_SCOPE}
       AND d.type = :kind AND lower(d.file_type) = :format AND d.file_hash = :hash
      ORDER BY d.id COLLATE BINARY DESC LIMIT 1
    """,
        _parameters(conn, tenant_id, kb_id, kind="file", format=file_type, hash=sha256),
    ).fetchone()


def sum_unprocessed_original_bytes(conn: Connection, tenant_id: int) -> int:
    # Only current, unprocessed file candidates in this tenant count. Corrupt markers never silently disappear.
    conn.create_function(
        "is_original_binding", 3, lambda *args: parse_original_binding(*args) is not None, deterministic=True
    )
    total, invalid = conn.execute(
        """
      SELECT coalesce(sum(CASE WHEN good THEN file_size ELSE 0 END), 0),
             coalesce(sum(CASE WHEN good THEN 0 ELSE 1 END), 0)
      FROM (SELECT file_size, is_original_binding(id, source,
          CASE WHEN length(file_path) < :ref_limit THEN file_path END)
          AND typeof(file_size) = 'integer' AND file_size BETWEEN 1 AND :max AS good
        FROM knowledges WHERE tenant_id = :tenant AND deleted_at IS NULL AND type = :kind
          AND parse_status = :state AND (source = :source OR substr(file_path, 1, :prefix_len) = :prefix))
    """,
        _parameters(conn, tenant_id, max=MAX_FILE_SIZE, kind="file", state="unprocessed"),
    ).fetchone()
    if invalid or type(total) is not int or total < 0:
        raise failure("storage")
    return total


def insert_document(conn: Connection, entry: NewDocument) -> None:
    conn.execute(
        """
      INSERT INTO knowledges (id, tenant_id, knowledge_base_id, type, title, source, file_name, file_type,
        file_size, file_path, file_hash, parse_status, enable_status, created_at, updated_at)
      VALUES (:id, :tenant_id, :knowledge_base_id, :type, :title, :source, :file_name, :file_type,
        :file_size, :file_path, :file_hash, :parse_status, :enable_status, :created_at, :updated_at)
    """,
        vars(entry),
    )


def read_binding_by_id(conn: Connection, document_id: str) -> Row | None:
    return conn.execute(f"SELECT {BINDING_COLUMNS} FROM knowledges WHERE id = ?", (document_id,)).fetchone()
