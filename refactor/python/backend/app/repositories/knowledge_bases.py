"""Fixed-column, bounded knowledge-base SQL; callers own connections and commits."""

import json
import sqlite3

from app.api.schemas.knowledge_bases import DEFAULT_CONFIGS, OPTIONAL_CONFIGS, rfc3339
from app.domain.knowledge_bases import MAX_KNOWLEDGE_BASES, KnowledgeBaseFailure, storage_failure

COLUMNS = (
    "id", "name", "description", "tenant_id", "type", "chunking_config", "image_processing_config",
    "embedding_model_id", "summary_model_id", "cos_config", "storage_provider_config", "vlm_config",
    "extract_config", "faq_config", "question_generation_config", "is_temporary", "asr_config",
    "vector_store_id", "storage_backend_id", "creator_id", "wiki_config", "indexing_strategy",
    "created_at", "updated_at", "deleted_at", "auto_tag_config",
)
COLUMN_SQL = ", ".join(COLUMNS)
VISIBLE = "tenant_id = ? AND deleted_at IS NULL AND is_temporary = 0"

# Fixed original StorageEngineConfig fields. Only JSON type flags leave SQLite, never field values.
_STORAGE_STRING_FIELDS = {
    "local": ("path_prefix",),
    "minio": ("mode", "endpoint", "access_key_id", "secret_access_key", "bucket_name", "path_prefix"),
    "cos": ("secret_id", "secret_key", "region", "bucket_name", "app_id", "path_prefix",
            "temp_bucket_name", "temp_region"),
    "tos": ("endpoint", "region", "access_key", "secret_key", "bucket_name", "path_prefix",
            "temp_bucket_name", "temp_region"),
    "s3": ("endpoint", "region", "access_key", "secret_key", "bucket_name", "path_prefix"),
    "oss": ("endpoint", "region", "access_key", "secret_key", "bucket_name", "path_prefix",
            "temp_bucket_name", "temp_region"),
    "ks3": ("endpoint", "region", "access_key", "secret_key", "bucket_name", "path_prefix"),
    "obs": ("endpoint", "region", "access_key", "secret_key", "bucket_name", "path_prefix"),
}
_STORAGE_BOOL_FIELDS = {
    "minio": ("use_ssl",), "s3": ("use_ssl", "force_path_style"),
    "oss": ("use_temp_bucket",), "obs": ("use_ssl",),
}
# SQL fragments are exclusively generated from the fixed field whitelist above, never request data.
_STORAGE_TYPE_CHECKS = " AND ".join(
    [f"COALESCE(json_type(storage_engine_config, '$.{provider}'), 'missing') "
     "IN ('missing', 'null', 'object')" for provider in _STORAGE_STRING_FIELDS] +
    [f"COALESCE(json_type(storage_engine_config, '$.{provider}.{field}'), 'missing') "
     "IN ('missing', 'text')" for provider, fields in _STORAGE_STRING_FIELDS.items() for field in fields] +
    [f"COALESCE(json_type(storage_engine_config, '$.{provider}.{field}'), 'missing') "
     "IN ('missing', 'true', 'false')" for provider, fields in _STORAGE_BOOL_FIELDS.items() for field in fields]
)


def probe_capacity(connection, tenant_id):
    return connection.execute(
        f"SELECT id FROM knowledge_bases WHERE {VISIBLE} LIMIT ?",
        (tenant_id, MAX_KNOWLEDGE_BASES + 1)).fetchall()


def insert_knowledge_base(connection, payload, identity, kb_id, now, provider, backend_id):
    values = {"id": kb_id, "name": payload.name, "description": payload.description,
              "tenant_id": identity.tenant["id"], "creator_id": identity.user["id"], "type": "document",
              "embedding_model_id": payload.embedding_model_id,
              "summary_model_id": payload.summary_model_id, "is_temporary": 0,
              "vector_store_id": None, "storage_backend_id": backend_id,
              "created_at": now, "updated_at": now, "deleted_at": None,
              "storage_provider_config": json.dumps({"provider": provider}) if provider else None}
    values.update({key: None for key in OPTIONAL_CONFIGS})
    values.update({key: json.dumps(value) for key, value in DEFAULT_CONFIGS.items()})
    # SetStorageProvider in the original entity leaves the legacy credential configuration zero-valued.
    connection.execute(
        f"INSERT INTO knowledge_bases ({COLUMN_SQL}) VALUES ({','.join('?' for _ in COLUMNS)})",
        tuple(values[key] for key in COLUMNS))


def read_knowledge_base(connection, tenant_id, kb_id):
    row = connection.execute(
        f"SELECT {COLUMN_SQL} FROM knowledge_bases WHERE {VISIBLE} AND id = ?",
        (tenant_id, kb_id)).fetchone()
    if row is None:
        raise storage_failure()
    return dict(row)


def find_visible_knowledge_base(connection, tenant_id: int, kb_id: str) -> dict | None:
    """Read one visible resource using only the caller's authorized tenant."""
    row = connection.execute(
        f"SELECT {COLUMN_SQL} FROM knowledge_bases WHERE {VISIBLE} AND id = ?",
        (tenant_id, kb_id)).fetchone()
    return dict(row) if row is not None else None


def update_knowledge_base_basics(connection, tenant_id, kb_id, payload, now):
    """Write only present basic fields and time, preserving even omitted SQL NULLs."""
    result = connection.execute(
        "UPDATE knowledge_bases SET name = CASE WHEN ? THEN ? ELSE name END, "
        "description = CASE WHEN ? THEN ? ELSE description END, "
        "embedding_model_id = CASE WHEN ? THEN ? ELSE embedding_model_id END, "
        "summary_model_id = CASE WHEN ? THEN ? ELSE summary_model_id END, updated_at = ? "
        "WHERE tenant_id = ? AND id = ? AND deleted_at IS NULL AND is_temporary = 0",
        ("name" in payload.model_fields_set, payload.name,
         "description" in payload.model_fields_set, payload.description,
         "embedding_model_id" in payload.model_fields_set, payload.embedding_model_id,
         "summary_model_id" in payload.model_fields_set, payload.summary_model_id, now, tenant_id, kb_id))
    if result.rowcount != 1:
        raise storage_failure()


def list_knowledge_bases(connection, tenant_id, user_id, creator):
    condition = ""
    parameters = [tenant_id]
    if creator == "mine":
        condition = " AND creator_id IS NOT NULL AND creator_id != '' AND creator_id = ?"
        parameters.append(user_id)
    elif creator == "others":
        condition = " AND creator_id IS NOT NULL AND creator_id != '' AND creator_id != ?"
        parameters.append(user_id)
    parameters.append(MAX_KNOWLEDGE_BASES)
    rows = connection.execute(
        f"SELECT {COLUMN_SQL} FROM knowledge_bases WHERE {VISIBLE}{condition} "
        "ORDER BY created_at DESC, id DESC LIMIT ?", parameters).fetchall()
    return [dict(row) for row in rows]


def load_authorized_model_metadata(connection, tenant_id, ids):
    """Read at most one classifier batch of authorized metadata, never parameters."""
    from app.domain.models import MAX_MODELS
    from app.repositories.models import COLUMN_SQL as MODEL_COLUMNS

    if not ids:
        return []
    if len(ids) > MAX_MODELS:
        raise storage_failure()
    slots = ",".join("?" for _ in ids)
    return [dict(row) for row in connection.execute(
        f"SELECT {MODEL_COLUMNS} FROM models WHERE tenant_id = ? AND id IN ({slots}) "
        "AND deleted_at IS NULL AND is_builtin = 0 AND managed_by = ''", (tenant_id, *ids)).fetchall()]


def load_list_metadata(connection, tenant_id, user_id, rows):
    """Five constant query batches, each restricted to at most 100 selected identifiers."""
    ids = [row["id"] for row in rows]
    if not ids:
        return {}
    if len(ids) > MAX_KNOWLEDGE_BASES:
        raise storage_failure()
    slots = ",".join("?" for _ in ids)
    result = {kb_id: {"knowledge_count": 0, "chunk_count": 0, "processing_count": 0,
                      "is_processing": False, "share_count": 0, "is_pinned": False, "pinned_at": None}
              for kb_id in ids}
    counts = connection.execute(
        "SELECT knowledge_base_id, COUNT(*) AS total, "
        "SUM(CASE WHEN parse_status IN (?, ?) THEN 1 ELSE 0 END) AS processing "
        f"FROM knowledges WHERE tenant_id = ? AND knowledge_base_id IN ({slots}) "
        "AND deleted_at IS NULL GROUP BY knowledge_base_id",
        ("pending", "processing", tenant_id, *ids)).fetchall()
    for row in counts:
        result[row["knowledge_base_id"]].update(knowledge_count=row["total"],
                                                processing_count=row["processing"],
                                                is_processing=row["processing"] > 0)
    counts = connection.execute(
        f"SELECT knowledge_base_id, COUNT(*) AS total FROM chunks WHERE tenant_id = ? "
        f"AND knowledge_base_id IN ({slots}) AND deleted_at IS NULL GROUP BY knowledge_base_id",
        (tenant_id, *ids)).fetchall()
    for row in counts:
        result[row["knowledge_base_id"]]["chunk_count"] = row["total"]
    counts = connection.execute(
        f"SELECT knowledge_base_id, COUNT(*) AS total FROM kb_shares WHERE source_tenant_id = ? "
        f"AND knowledge_base_id IN ({slots}) AND deleted_at IS NULL GROUP BY knowledge_base_id",
        (tenant_id, *ids)).fetchall()
    for row in counts:
        result[row["knowledge_base_id"]]["share_count"] = row["total"]
    pins = connection.execute(
        f"SELECT kb_id, pinned_at FROM user_kb_pins WHERE tenant_id = ? AND user_id = ? AND kb_id IN ({slots})",
        (tenant_id, user_id, *ids)).fetchall()
    for row in pins:
        result[row["kb_id"]].update(is_pinned=True, pinned_at=rfc3339(row["pinned_at"]))
    creators = list({row["creator_id"] for row in rows if row["creator_id"]})
    if creators:
        names = connection.execute(
            f"SELECT id, username FROM users WHERE tenant_id = ? AND id IN ({','.join('?' for _ in creators)}) "
            "AND deleted_at IS NULL", (tenant_id, *creators)).fetchall()
        names = {row["id"]: row["username"] for row in names}
        for row in rows:
            if names.get(row["creator_id"]):
                result[row["id"]]["creator_name"] = names[row["creator_id"]]
    return result


def load_storage_metadata(connection, tenant_id):
    """Project only the default provider, never retrieve a tenant credential object."""
    row = connection.execute(
        "SELECT default_storage_backend_id, "
        "CASE WHEN storage_engine_config IS NULL THEN 1 ELSE json_valid(storage_engine_config) END AS valid, "
        f"CASE WHEN json_valid(storage_engine_config) THEN ({_STORAGE_TYPE_CHECKS}) "
        "ELSE storage_engine_config IS NULL END AS nested_types_valid, "
        "CASE WHEN json_valid(storage_engine_config) THEN json_type(storage_engine_config) END AS shape, "
        "CASE WHEN json_valid(storage_engine_config) THEN "
        "json_type(storage_engine_config, '$.default_provider') END AS provider_type, "
        "CASE WHEN json_valid(storage_engine_config) THEN "
        "CASE WHEN json_type(storage_engine_config, '$.default_provider') = 'text' THEN "
        "json_extract(storage_engine_config, '$.default_provider') END END AS default_provider "
        "FROM tenants WHERE id = ?", (tenant_id,)).fetchone()
    if (row is None or not row["valid"] or not row["nested_types_valid"] or
            row["shape"] not in (None, "object") or
            row["provider_type"] not in (None, "text")):
        raise storage_failure()
    return dict(row)


def find_storage_backend(connection, tenant_id, *, backend_id=None, provider=None):
    columns = "id, tenant_id, provider, status, deleted_at, legacy_alias"
    if backend_id is not None:
        return connection.execute(
            f"SELECT {columns} FROM storage_backends WHERE id = ? AND tenant_id = ?",
            (backend_id, tenant_id)).fetchone()
    return connection.execute(
        f"SELECT {columns} FROM storage_backends WHERE tenant_id = ? AND provider = ? "
        "AND legacy_alias = 1 AND deleted_at IS NULL", (tenant_id, provider)).fetchone()


# Frozen prefix-v7 metadata only: these names never originate in a request or stored payload.
_DELETE_COLUMNS = {
    "knowledge_bases": " ".join((*COLUMNS, "is_pinned", "pinned_at")),
    "knowledges": (
        "id tenant_id knowledge_base_id type title description source parse_status enable_status "
        "embedding_model_id file_name file_type file_size file_path file_hash storage_size metadata "
        "custom_metadata tag_id summary_status last_faq_import_result channel created_at updated_at "
        "processed_at error_message deleted_at folder_path"),
    "chunks": (
        "id tenant_id knowledge_base_id knowledge_id content source_content content_revision "
        "index_status last_editor_id context_header chunk_index is_enabled start_at end_at pre_chunk_id "
        "next_chunk_id chunk_type parent_chunk_id image_info video_info relation_chunks "
        "indirect_relation_chunks metadata tag_id status content_hash flags seq_id created_at updated_at deleted_at"),
    "data_sources": (
        "id tenant_id knowledge_base_id name type config sync_schedule sync_mode status conflict_strategy "
        "sync_deletions last_sync_at last_sync_cursor last_sync_result error_message sync_log_retention_days "
        "created_at updated_at deleted_at"),
    "kb_shares": (
        "id knowledge_base_id organization_id shared_by_user_id source_tenant_id permission "
        "created_at updated_at deleted_at"),
    "wiki_pages": (
        "id tenant_id knowledge_base_id slug title page_type status content summary parent_slug folder_id "
        "category_path wiki_path depth sort_order source_refs chunk_refs in_links out_links page_metadata "
        "aliases version last_edit_source last_editor_id created_at updated_at deleted_at"),
    "wiki_folders": (
        "id tenant_id knowledge_base_id parent_id name path depth sort_order created_at updated_at deleted_at"),
    "wiki_page_issues": (
        "id tenant_id knowledge_base_id slug issue_type description suspected_knowledge_ids status "
        "reported_by created_at updated_at deleted_at"),
    "wiki_page_revisions": (
        "id tenant_id knowledge_base_id page_id slug version title page_type status content summary aliases "
        "edit_source editor_id edited_at created_at"),
    "chunk_revisions": (
        "id tenant_id knowledge_base_id knowledge_id chunk_id revision content is_enabled editor_id "
        "edit_source edited_at created_at"),
    "knowledge_tags": (
        "id tenant_id knowledge_base_id name color sort_order seq_id created_at updated_at deleted_at"),
    "user_kb_pins": "tenant_id user_id kb_id pinned_at",
    "user_resource_favorites": "user_id tenant_id resource_type resource_id created_at",
    "memory_doc_affinity": (
        "id tenant_id subject_id knowledge_id knowledge_base_id title hits last_used_at created_at updated_at"),
    "task_pending_ops": (
        "id tenant_id task_type scope scope_id op dedup_key payload fail_count enqueued_at claimed_at"),
    "task_dead_letters": (
        "id tenant_id task_type scope scope_id related_id payload last_error fail_count failed_at"),
    "sessions": (
        "id tenant_id title description knowledge_base_id max_rounds enable_rewrite fallback_strategy "
        "fallback_response keyword_threshold vector_threshold rerank_model_id embedding_top_k rerank_top_k "
        "rerank_threshold summary_model_id summary_parameters agent_config context_config agent_id user_id "
        "is_pinned pinned_at sandbox_config_id created_at updated_at deleted_at"),
    "messages": (
        "id request_id session_id role content rendered_content knowledge_references agent_steps "
        "mentioned_items images artifacts is_completed is_fallback channel agent_id agent_tenant_id "
        "model_id execution_context agent_duration_ms knowledge_id created_at updated_at deleted_at "
        "used_memories attachments"),
    "custom_agents": (
        "id name description avatar is_builtin tenant_id created_by runnable_by_viewer config "
        "created_at updated_at deleted_at"),
    "tenant_api_keys": (
        "id tenant_id scope_type name key_hash api_key full_access knowledge_base_ids capabilities "
        "last_used_at expires_at revoked_at created_at updated_at"),
    "im_channels": (
        "id tenant_id agent_id platform name enabled mode output_mode credentials knowledge_base_id "
        "bot_identity session_mode created_at updated_at deleted_at"),
    "embed_channels": (
        "id tenant_id agent_id name enabled publish_token allowed_origins welcome_message rate_limit_per_minute "
        "rate_limit_per_day primary_color page_title header_title_mode show_suggested_questions widget_position "
        "allow_web_search allow_file_upload default_locale webhook_url webhook_secret created_at updated_at deleted_at"),
    "im_channel_sessions": (
        "id platform user_id chat_id session_id tenant_id agent_id im_channel_id thread_id status "
        "metadata created_at updated_at deleted_at"),
    "resources": (
        "id handle tenant_id storage_backend_id provider physical_path location_hash kind mime_type "
        "original_name size content_hash lifecycle expires_at state created_at updated_at deleted_at"),
    "resource_bindings": "id resource_id tenant_id owner_type owner_id relation created_at",
    "resource_access_grants": "id token_hash resource_id access_scope expires_at revoked_at created_at",
    "temporary_documents": (
        "id tenant_id session_id resource_ref file_name file_type mime_type file_size status content chunks "
        "image_refs metadata processing_options token_count chunk_count error_message expires_at started_at "
        "ready_at created_at updated_at deleted_at"),
    "tenants": (
        "id name description retriever_engines status business storage_quota storage_used agent_config "
        "context_config conversation_config web_search_config parser_engine_config storage_engine_config "
        "default_storage_backend_id credentials chat_history_config retrieval_config created_at "
        "updated_at deleted_at memory_config"),
}
# These are not KB children (§4.2): shared config, identity, historical derivatives, or modules
# whose active KB entry points are already blocked by the guards below. Never clean them up.
_DELETE_OTHER_COLUMNS = {
    "models": (
        "id tenant_id name display_name type source description parameters is_default is_builtin managed_by "
        "status created_at updated_at deleted_at"),
    "message_suggestion_sets": (
        "id tenant_id session_id assistant_message_id agent_id agent_tenant_id placement config_hash locale "
        "status allow_regenerate suppression_reason questions model_id prompt_tokens completion_tokens latency_ms "
        "error_code lease_until generated_at created_at updated_at"),
    "message_suggestion_events": (
        "id tenant_id session_id suggestion_set_id question_id event_type actor_id created_at"),
    "users": (
        "id username email password_hash avatar tenant_id is_active can_access_all_tenants preferences "
        "created_at updated_at deleted_at is_system_admin"),
    "auth_tokens": "id user_id token token_type expires_at is_revoked created_at updated_at",
    "tenant_members": (
        "id user_id tenant_id role status invited_by joined_at created_at updated_at deleted_at"),
    "audit_logs": (
        "id tenant_id actor_user_id actor_role action target_type target_id target_user_id request_path "
        "request_method outcome details scope_type scope_id created_at"),
    "tenant_invitations": (
        "id tenant_id invitee_user_id invited_by role status message expires_at responded_at created_at "
        "updated_at deleted_at token accepted_count"),
    "mcp_services": (
        "id tenant_id name description enabled transport_type url headers auth_config advanced_config "
        "stdio_config env_vars is_builtin created_at updated_at deleted_at"),
    "mcp_tool_approvals": "id tenant_id service_id tool_name require_approval created_at updated_at",
    "mcp_oauth_clients": "id tenant_id service_id client_id client_secret redirect_uri created_at updated_at",
    "mcp_oauth_tokens": (
        "id tenant_id user_id service_id access_token refresh_token token_type expires_at refresh_lease_id "
        "refresh_lease_until created_at updated_at"),
    "tenant_sandbox_configs": (
        "id tenant_id name description sandbox_type config cordoned_at created_at updated_at deleted_at"),
    "organizations": (
        "id name description owner_id owner_tenant_id invite_code require_approval invite_code_expires_at "
        "invite_code_validity_days avatar searchable member_limit created_at updated_at deleted_at"),
    "organization_tenant_members": (
        "id organization_id tenant_id role representative_user_id joined_at created_at updated_at"),
    "organization_join_requests": (
        "id organization_id user_id tenant_id status requested_role request_type prev_role message reviewed_by "
        "reviewed_at review_message created_at updated_at"),
    "agent_shares": (
        "id agent_id organization_id shared_by_user_id source_tenant_id permission created_at updated_at deleted_at"),
    "tenant_disabled_shared_agents": "tenant_id agent_id source_tenant_id created_at",
    "sync_logs": (
        "id data_source_id tenant_id status started_at finished_at items_total items_created items_updated "
        "items_deleted items_skipped items_failed error_message result created_at updated_at"),
    "web_search_providers": "id tenant_id name provider description parameters is_default created_at updated_at deleted_at",
    "vector_stores": "id name engine_type connection_config index_config tenant_id created_at updated_at deleted_at",
    "storage_backends": (
        "id tenant_id name provider config source status legacy_alias created_at updated_at deleted_at"),
    "memory_subjects": (
        "id tenant_id subject_id enabled block_text block_updated_at item_count last_extracted_at extract_cursor "
        "pending_sessions extract_scheduled_at created_at updated_at consolidated_at forced_consolidated_at"),
    "memory_items": (
        "id tenant_id subject_id kind content topic normalized_key importance origin status source_session_id "
        "source_message_id valid_from invalid_at expires_at superseded_by last_used_at use_count created_at updated_at"),
    "memory_tombstones": "id tenant_id subject_id topic fingerprint source_message_id created_at",
    "memory_topic_stats": (
        "id tenant_id subject_id normalized_key topic hits last_seen_at promoted_at created_at updated_at aliases"),
    "memory_item_embeddings": "item_id tenant_id subject_id model_id dims vector created_at updated_at",
    "system_settings": (
        "id key value value_type category description is_secret requires_restart last_modified_by created_at updated_at"),
}
_DELETE_INDEXES = (
    ("knowledges", "idx_knowledges_base_id", ("knowledge_base_id",)),
    ("chunks", "idx_chunks_kb_tenant", ("knowledge_base_id", "tenant_id")),
    ("data_sources", "idx_data_sources_knowledge_base_id", ("knowledge_base_id",)),
    ("kb_shares", "idx_kb_shares_kb_id", ("knowledge_base_id",)),
    ("wiki_pages", "idx_wiki_pages_kb_id", ("knowledge_base_id",)),
    ("wiki_folders", "idx_wiki_folders_parent", ("knowledge_base_id", "parent_id")),
    ("wiki_page_issues", "idx_wiki_page_issues_knowledge_base_id", ("knowledge_base_id",)),
    ("wiki_page_revisions", "idx_wiki_page_revisions_kb_slug", ("knowledge_base_id", "slug")),
)
_DELETE_BOUNDED = (
    ("chunk_revisions", "knowledge_base_id"), ("knowledge_tags", "knowledge_base_id"),
    ("user_kb_pins", "kb_id"), ("user_resource_favorites", "resource_id, resource_type"),
    ("memory_doc_affinity", "knowledge_base_id"),
)
_DELETE_COLD_TABLES = (
    "task_pending_ops", "task_dead_letters", "sessions", "messages", "custom_agents", "tenant_api_keys",
    "im_channels", "embed_channels", "im_channel_sessions", "resources", "resource_bindings",
    "resource_access_grants", "temporary_documents",
)
_DELETE_PROBE_LIMIT = 100


def _delete_safety_failure():
    return KnowledgeBaseFailure(503, 1008, "Knowledge base deletion safety cannot be established")


def _delete_conflict():
    return KnowledgeBaseFailure(409, 1005, "Knowledge base is not empty or has unsupported associations")


def _check_delete_index(connection, table, index, columns, table_columns):
    """Verify the complete real keys, not just the index name or its leading column."""
    if index["partial"]:
        raise _delete_safety_failure()
    keys = connection.execute(
        'SELECT seqno, cid, name, "desc", coll FROM pragma_index_xinfo(?) WHERE "key" = ? ORDER BY seqno',
        (index["name"], 1)).fetchall()
    expected = [(position, table_columns[name], name, 0, "BINARY")
                for position, name in enumerate(columns)]
    if [tuple(key) for key in keys] != expected:
        raise _delete_safety_failure()


def check_delete_subject_key(connection):
    """Before the first target lookup, validate the subject's actual single-column primary key."""
    try:
        columns = connection.execute("SELECT cid, name, pk FROM pragma_table_info(?)",
                                     ("knowledge_bases",)).fetchall()
        names = {row["name"]: row["cid"] for row in columns}
        if not set(_DELETE_COLUMNS["knowledge_bases"].split()) <= names.keys():
            raise storage_failure()
        if [(row["name"], row["pk"]) for row in columns if row["pk"]] != [("id", 1)]:
            raise _delete_safety_failure()
        indexes = connection.execute(
            'SELECT name, "unique", origin, partial FROM pragma_index_list(?)',
            ("knowledge_bases",)).fetchall()
        primary = [index for index in indexes if index["origin"] == "pk"]
        if len(primary) != 1 or primary[0]["unique"] != 1:
            raise _delete_safety_failure()
        _check_delete_index(connection, "knowledge_bases", primary[0], ("id",), names)
    except sqlite3.Error:
        # Metadata errors (even lock errors here) are not an empty/inapplicable table.
        raise storage_failure() from None


def check_delete_capability(connection):
    """Validate fixed physical structure and all eight indexes in this write transaction."""
    try:
        tables = {row["name"] for row in connection.execute(
            "SELECT name FROM sqlite_schema WHERE type = ?", ("table",)).fetchall()
            if not row["name"].startswith("sqlite_") and row["name"] != "_python_auth_schema"}
        required = _DELETE_COLUMNS.keys() | _DELETE_OTHER_COLUMNS.keys()
        if required - tables:
            raise storage_failure()
        if tables - required:
            raise _delete_safety_failure()
        table_columns = {}
        for table, expected in (_DELETE_COLUMNS | _DELETE_OTHER_COLUMNS).items():
            columns = connection.execute("SELECT cid, name FROM pragma_table_info(?)", (table,)).fetchall()
            names = {row["name"]: row["cid"] for row in columns}
            expected = set(expected.split())
            if expected - names.keys():
                raise storage_failure()
            # table_xinfo additionally detects generated/hidden extras, without reading values.
            all_columns = connection.execute("SELECT name FROM pragma_table_xinfo(?)", (table,)).fetchall()
            if {row["name"] for row in all_columns} - expected:
                raise _delete_safety_failure()
            table_columns[table] = names
        for table, index_name, columns in _DELETE_INDEXES:
            indexes = connection.execute(
                'SELECT name, "unique", origin, partial FROM pragma_index_list(?)', (table,)).fetchall()
            index = next((item for item in indexes if item["name"] == index_name), None)
            if index is None:
                raise _delete_safety_failure()
            _check_delete_index(connection, table, index, columns, table_columns[table])
    except sqlite3.Error:
        raise storage_failure() from None


def find_deletable_knowledge_base(connection, tenant_id, kb_id):
    """Match the verified BINARY primary key without changing existing GET/PATCH queries."""
    row = connection.execute(
        f"SELECT {COLUMN_SQL} FROM knowledge_bases WHERE {VISIBLE} AND id COLLATE BINARY = ?",
        (tenant_id, kb_id)).fetchone()
    return dict(row) if row is not None else None


def assert_deletable_empty(connection, tenant_id, kb_id):
    """Check indexed target rows, bounded global identifiers, then conservative cold guards."""
    for table, index, _ in _DELETE_INDEXES:
        # Both SQL identifiers are fixed above. Include every tenant and soft-deleted residue.
        if connection.execute(
                f"SELECT 1 FROM {table} INDEXED BY {index} "
                "WHERE knowledge_base_id COLLATE BINARY = ? LIMIT 1",
                (kb_id,)).fetchone() is not None:
            raise _delete_conflict()
    legacy = connection.execute(
        "SELECT is_pinned, pinned_at FROM knowledge_bases WHERE id COLLATE BINARY = ? AND tenant_id = ?",
        (kb_id, tenant_id)).fetchone()
    if legacy is None:
        raise storage_failure()
    if legacy["is_pinned"] != 0 or legacy["pinned_at"] is not None:
        raise _delete_conflict()
    for table, projection in _DELETE_BOUNDED:
        rows = connection.execute(f"SELECT {projection} FROM {table} LIMIT ?",
                                  (_DELETE_PROBE_LIMIT + 1,)).fetchall()
        if any(row[0] == kb_id and (table != "user_resource_favorites" or row[1] == "kb") for row in rows):
            raise _delete_conflict()
        if len(rows) > _DELETE_PROBE_LIMIT:
            raise _delete_safety_failure()
    for table in _DELETE_COLD_TABLES:
        if connection.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() is not None:
            raise _delete_safety_failure()
    tenants = connection.execute(
        "SELECT agent_config IS NOT NULL OR conversation_config IS NOT NULL OR "
        "chat_history_config IS NOT NULL OR retrieval_config IS NOT NULL FROM tenants LIMIT ?",
        (_DELETE_PROBE_LIMIT + 1,)).fetchall()
    if len(tenants) > _DELETE_PROBE_LIMIT or any(row[0] for row in tenants):
        raise _delete_safety_failure()
    # data_sources already blocks sync_logs' only parent link. No log payload is inspected.


def soft_delete_knowledge_base(connection, tenant_id, kb_id, now):
    """Only mark one still-visible subject; never mutate timestamps/configs or child records."""
    result = connection.execute(
        f"UPDATE knowledge_bases SET deleted_at = ? WHERE id COLLATE BINARY = ? AND {VISIBLE}",
        (now, kb_id, tenant_id))
    if result.rowcount != 1:
        raise storage_failure()


def insert_delete_activity(connection, identity, kb, now):
    """Append only minimal deletion evidence, using the actual matching workspace role."""
    role = next(member["role"] for member in identity.memberships
                if member["tenant_id"] == identity.tenant["id"])
    connection.execute(
        "INSERT INTO audit_logs (tenant_id, actor_user_id, actor_role, action, target_type, target_id, "
        "request_path, request_method, outcome, details, scope_type, scope_id, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (identity.tenant["id"], identity.user["id"], role, "kb.deleted", "knowledge_base", kb["id"],
         f"/api/v1/knowledge-bases/{kb['id']}", "DELETE", "success", json.dumps({"name": kb["name"][:255]}),
         "knowledge_base", kb["id"], now))


def insert_update_activity(connection, identity, kb, changed_fields):
    """Insert a bounded update-only audit without descriptions, configs or request bodies."""
    role = next(member["role"] for member in identity.memberships
                if member["tenant_id"] == identity.tenant["id"])
    fields = [field for field in ("name", "description", "embedding_model_id", "summary_model_id")
              if field in changed_fields]
    connection.execute(
        "INSERT INTO audit_logs (tenant_id, actor_user_id, actor_role, action, target_type, target_id, "
        "request_path, request_method, outcome, details, scope_type, scope_id, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (identity.tenant["id"], identity.user["id"], role, "kb.updated", "knowledge_base", kb["id"],
         f"/api/v1/knowledge-bases/{kb['id']}", "PATCH", "success",
         json.dumps({"name": kb["name"][:255], "changed_fields": fields}), "knowledge_base", kb["id"],
         kb["updated_at"]))


def insert_activity(connection, identity, kb):
    connection.execute(
        "INSERT INTO audit_logs (tenant_id, actor_user_id, actor_role, action, target_type, target_id, "
        "request_path, request_method, outcome, details, scope_type, scope_id, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (identity.tenant["id"], identity.user["id"], identity.memberships[0]["role"], "kb.created",
         "knowledge_base", kb["id"], "/api/v1/knowledge-bases", "POST", "success",
         json.dumps({"name": kb["name"][:255], "type": "document"}), "knowledge_base", kb["id"],
         kb["created_at"]))
