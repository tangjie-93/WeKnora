"""Bounded primary-key SQL and in-database, non-secret model classification."""

import json

from app.api.schemas.models import ZERO_EMBEDDING, validate_base_url
from app.domain.models import BODY_LIMIT, MAX_DATABASE_MODELS, MAX_MODELS, ModelFailure, storage_failure

COLUMNS = ("id", "tenant_id", "name", "display_name", "type", "source", "description",
           "is_default", "is_builtin", "managed_by", "status", "created_at", "updated_at")
COLUMN_SQL = ", ".join(COLUMNS)
VISIBLE = "tenant_id = ? AND is_builtin = 0 AND deleted_at IS NULL"
STRINGS = ("base_url", "api_key", "interface_type", "parameter_size", "provider", "app_id", "app_secret")
INTEGERS = ("context_window", "max_output_tokens", "max_concurrency")
KNOWN = (*STRINGS, *INTEGERS, "supports_vision", "embedding_parameters", "extra_config", "custom_headers", "spec")


def _scalar_types(alias, strings=(), integers=(), booleans=()):
    checks = []
    for keys, allowed in ((strings, "'text','null'"), (integers, "'integer','null'"),
                          (booleans, "'true','false','null'")):
        for key in keys:
            condition = f"{alias}.type NOT IN ({allowed})"
            if key in integers:
                condition += f" OR ({alias}.type = 'integer' AND typeof({alias}.atom) != 'integer')"
            checks.append(f"({alias}.key = '{key}' AND ({condition}))")
    return " OR ".join(checks) or "0"


# Every fragment below is generated from fixed original Go field names, never user identifiers.
TOP_BAD = _scalar_types("p", STRINGS, INTEGERS, ("supports_vision",))
EMBED_BAD = _scalar_types("e", integers=("dimension", "truncate_prompt_tokens"),
                          booleans=("supports_dimension_override",))
SPEC_BAD = _scalar_types("s", strings=("api",), integers=("context_window", "max_output_tokens"),
                         booleans=("reasoning",))
TYPE_CHECK = f"""
 json_type(parameters) IN ('object','null')
 AND NOT EXISTS (SELECT 1 FROM json_each(parameters) p WHERE {TOP_BAD}
   OR (p.key IN ('embedding_parameters','extra_config','custom_headers','spec')
       AND p.type NOT IN ('object','null'))
   OR (p.key = 'embedding_parameters' AND p.type = 'object' AND EXISTS (
       SELECT 1 FROM json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{{}}' END) e WHERE {EMBED_BAD}))
   OR (p.key IN ('extra_config','custom_headers') AND p.type = 'object' AND EXISTS (
       SELECT 1 FROM json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{{}}' END) e WHERE e.type NOT IN ('text','null')))
   OR (p.key = 'spec' AND p.type = 'object' AND EXISTS (
       SELECT 1 FROM json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{{}}' END) s WHERE {SPEC_BAD}
       OR (s.key IN ('thinking_levels','compat') AND s.type NOT IN ('object','null'))
       OR (s.key = 'input' AND (s.type NOT IN ('array','null') OR
           CASE WHEN s.type = 'array' THEN EXISTS (
               SELECT 1 FROM json_each(CASE WHEN s.type IN ('array','object') THEN s.value ELSE '{{}}' END) e WHERE e.type NOT IN ('text','null')) ELSE 0 END))
       OR (s.key = 'thinking_levels' AND s.type = 'object' AND EXISTS (
           SELECT 1 FROM json_each(CASE WHEN s.type IN ('array','object') THEN s.value ELSE '{{}}' END) e WHERE e.type NOT IN ('text','null'))))))
"""
# SQLite accepts escaped lone surrogates in JSON. Inspect their decoded UTF-8 bytes only
# inside SQLite, on byte boundaries; valid paired surrogates decode to ordinary UTF-8.
UNICODE_CHECK = """
 NOT EXISTS (
   WITH RECURSIVE strings(h) AS (
     SELECT hex(CAST(atom AS BLOB)) FROM json_tree(parameters) WHERE type = 'text'
     UNION ALL SELECT hex(CAST(key AS BLOB)) FROM json_tree(parameters) WHERE typeof(key) = 'text'
   ), bytes(h, n) AS (
     SELECT h, 1 FROM strings WHERE instr(h, 'ED') > 0
     UNION ALL SELECT h, n + 2 FROM bytes WHERE n + 2 <= length(h)
   ) SELECT 1 FROM bytes WHERE substr(h, n, 6) GLOB 'ED[A-B][0-9A-F][89AB][0-9A-F]'
 )
"""
KNOWN_SQL = ",".join(f"'{key}'" for key in KNOWN)
ZERO_STRINGS_SQL = ",".join(f"'{key}'" for key in STRINGS if key not in ("base_url", "provider", "api_key"))
SUBSET_CHECK = f"""
 json_type(parameters) = 'object'
 AND json_type(parameters, '$.provider') = 'text'
 AND json_extract(parameters, '$.provider') IN ('generic','openai','deepseek','aliyun','siliconflow')
 AND CASE WHEN json_type(parameters, '$.base_url') = 'text'
          THEN model_base_url_supported(json_extract(parameters, '$.base_url')) ELSE 0 END
 AND NOT EXISTS (SELECT 1 FROM json_each(parameters) p WHERE
     p.key NOT IN ({KNOWN_SQL})
     OR (p.key IN ({ZERO_STRINGS_SQL}) AND p.type != 'null' AND p.value != '')
     OR (p.key IN ('context_window','max_output_tokens','max_concurrency','supports_vision')
         AND p.type != 'null' AND p.value != 0)
     OR (p.key IN ('extra_config','custom_headers') AND p.type = 'object'
         AND EXISTS (SELECT 1 FROM json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{{}}' END)))
     OR (p.key = 'spec' AND p.type != 'null')
     OR (p.key = 'embedding_parameters' AND p.type = 'object' AND (
         EXISTS (SELECT 1 FROM json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{{}}' END) e WHERE
             e.key NOT IN ('dimension','truncate_prompt_tokens','supports_dimension_override')
             OR (e.type != 'null' AND e.value != 0))
         OR EXISTS (SELECT 1 FROM json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{{}}' END) GROUP BY key HAVING count(*) > 1))))
 AND NOT EXISTS (SELECT 1 FROM json_each(parameters) GROUP BY key HAVING count(*) > 1)
"""
# json_valid guards every JSON evaluator, and overlarge objects are never traversed.
FLAGS_SQL = f"""
 CASE WHEN json_valid(parameters) THEN
   CASE WHEN length(CAST(parameters AS BLOB)) > {BODY_LIMIT} THEN 1
        ELSE ({TYPE_CHECK}) AND ({UNICODE_CHECK}) END ELSE 0 END AS parameters_valid,
 CASE WHEN json_valid(parameters) THEN
   CASE WHEN length(CAST(parameters AS BLOB)) > {BODY_LIMIT} THEN 0
        WHEN ({TYPE_CHECK}) AND ({UNICODE_CHECK}) THEN ({SUBSET_CHECK}) ELSE 0 END
   ELSE 0 END AS parameters_supported
"""


def model_base_url_supported(value):
    """Only the fixed non-secret base_url scalar may reach this boolean callback."""
    try:
        validate_base_url(value)
        return 1
    except ModelFailure:
        return 0


def probe_database_capacity(connection):
    ids = [row["id"] for row in connection.execute(
        "SELECT id FROM models ORDER BY id LIMIT 1001").fetchall()]
    if len(ids) > MAX_DATABASE_MODELS:
        raise ModelFailure(503, 1008, "Model database exceeds supported capacity")
    # SQLite text PRIMARY KEY permits NULL. Validate before IN can silently drop
    # such a row; never turn corrupt identifiers into an empty or partial list.
    if any(type(model_id) is not str or not model_id for model_id in ids):
        raise storage_failure()
    return ids


def list_model_metadata(connection, ids, tenant_id):
    rows = []
    for start in range(0, len(ids), 500):
        batch = ids[start:start + 500]
        slots = ",".join("?" for _ in batch)
        rows.extend(dict(row) for row in connection.execute(
            f"SELECT {COLUMN_SQL} FROM models WHERE id IN ({slots}) AND {VISIBLE}",
            (*batch, tenant_id)).fetchall())
    return rows


def load_safe_parameters(connection, tenant_id, ids, *, can_manage=False, supported_ids=()):
    if not ids:
        return {}
    if len(ids) > MAX_MODELS:
        raise storage_failure()
    connection.create_function("model_base_url_supported", 1, model_base_url_supported, deterministic=True)
    slots = ",".join("?" for _ in ids)
    # Only rows whose complete metadata is supported may project an address. The role
    # controls SQL shape, not just Python redaction; viewers have no extraction expression.
    address = "NULL AS base_url"
    arguments = []
    if can_manage and supported_ids:
        safe_slots = ",".join("?" for _ in supported_ids)
        address = (f"CASE WHEN parameters_supported AND classified.id IN ({safe_slots}) "
                   "THEN json_extract(m.parameters, '$.base_url') END AS base_url")
        arguments.extend(supported_ids)
    # The inner query returns flags only: parameters never crosses the SQLite boundary.
    sql = (f"WITH classified AS (SELECT id, {FLAGS_SQL} FROM models "
           f"WHERE id IN ({slots}) AND {VISIBLE}) "
           f"SELECT classified.id, parameters_valid, parameters_supported, {address}, "
           "CASE WHEN parameters_supported THEN json_extract(m.parameters, '$.provider') END AS provider, "
           "CASE WHEN parameters_supported THEN EXISTS (SELECT 1 FROM json_each(m.parameters) p "
           "WHERE p.key = 'api_key' AND p.type = 'text' AND substr(p.value, 1, 7) = 'enc:v1:' "
           "AND length(p.value) > 7) ELSE 0 END AS api_key_configured "
           "FROM classified JOIN models m ON m.id = classified.id")
    rows = connection.execute(sql, (*ids, tenant_id, *arguments)).fetchall()
    return {row["id"]: dict(row) for row in rows}


def insert_model(connection, payload, tenant_id, model_id, now, encrypted_api_key=""):
    parameters = {"base_url": payload.parameters.base_url, "provider": payload.parameters.provider,
                  "api_key": encrypted_api_key,
                  "interface_type": "", "embedding_parameters": ZERO_EMBEDDING, "parameter_size": "",
                  "extra_config": None, "supports_vision": False}
    connection.execute(
        "INSERT INTO models (id, tenant_id, name, display_name, type, source, description, parameters, "
        "is_default, is_builtin, managed_by, status, created_at, updated_at, deleted_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (model_id, tenant_id, payload.name, payload.display_name, payload.type, "remote", payload.description,
         json.dumps(parameters, ensure_ascii=False), 0, 0, "", "active", now, now, None))


def read_model(connection, tenant_id, model_id):
    row = connection.execute(f"SELECT {COLUMN_SQL} FROM models WHERE id = ? AND {VISIBLE}",
                             (model_id, tenant_id)).fetchone()
    if row is None:
        raise storage_failure()
    return dict(row)


def read_authorized_model(connection, tenant_id, model_id):
    """Read metadata only after service authorization; hide managed and foreign resources."""
    row = connection.execute(
        f"SELECT {COLUMN_SQL} FROM models WHERE id = ? AND {VISIBLE} AND managed_by = ''",
        (model_id, tenant_id)).fetchone()
    if row is None:
        raise ModelFailure(404, 1003, "Model not found")
    return dict(row)


def load_credential_for_use(connection, tenant_id, model_id):
    """Only the authorized, fully matched single-model use path may call this."""
    row = connection.execute(
        "SELECT json_extract(parameters, '$.api_key') AS api_key FROM models "
        f"WHERE id = ? AND {VISIBLE} AND managed_by = ''", (model_id, tenant_id)).fetchone()
    if row is None:
        raise ModelFailure(404, 1003, "Model not found")
    return row["api_key"] if row["api_key"] is not None else ""


def patch_credential(connection, tenant_id, model_id, field, encrypted_value, now):
    """Keep all other JSON fields; identifiers and JSON paths are fixed allowlisted SQL."""
    if field not in ("api_key", "app_secret"):
        raise ModelFailure(400, 1000, "Invalid credential field")
    sql = {
        "api_key": "UPDATE models SET parameters = json_set(parameters, '$.api_key', ?), updated_at = ? ",
        "app_secret": "UPDATE models SET parameters = json_set(parameters, '$.app_secret', ?), updated_at = ? ",
    }[field]
    cursor = connection.execute(sql + f"WHERE id = ? AND {VISIBLE} AND managed_by = ''",
                                (encrypted_value, now, model_id, tenant_id))
    if cursor.rowcount != 1:
        raise ModelFailure(404, 1003, "Model not found")
