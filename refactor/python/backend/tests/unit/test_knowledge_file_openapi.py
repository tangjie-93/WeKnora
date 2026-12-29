"""Public runtime schema and exact operation boundaries for original documents."""

from fastapi.testclient import TestClient
from test_knowledge_file_upload import DOCUMENT_KEYS

from app.core.config import AuthSettings
from app.main import create_app

LIBRARY = "/api/v1/knowledge-bases/{id}/knowledge"
UPLOAD = LIBRARY + "/file"
DOWNLOAD = "/api/v1/knowledge/{id}/download"


def test_runtime_openapi_publishes_only_document_operations_and_preserves_legacy(tmp_path):
    app = create_app(AuthSettings(tmp_path / "absent.sqlite3"))
    with TestClient(app) as client:
        response = client.get("/openapi.json")
        assert response.status_code == 200
        spec = response.json()
        assert client.get("/openapi.json").json() == spec
    paths = spec["paths"]
    assert spec["components"]["securitySchemes"]["BearerAuth"]["scheme"] == "bearer"
    expected_codes = {"200", "400", "401", "403", "404", "500", "503"}
    for path, method in ((UPLOAD, "post"), (LIBRARY, "get"), (DOWNLOAD, "get")):
        assert set(paths[path]) == {method}
        operation = paths[path][method]
        assert operation["security"] == [{"BearerAuth": []}]
        assert set(operation["responses"]) == (expected_codes | {"409"} if method == "post" else expected_codes)
        params = {param["name"]: param for param in operation["parameters"]}
        assert set(params) == ({"id", "X-Tenant-ID", "page", "page_size"} if path == LIBRARY else {
            "id", "X-Tenant-ID"})
        assert params["id"]["required"] and params["id"]["schema"]["format"] == "uuid"
        assert params["X-Tenant-ID"]["in"] == "header" and not params["X-Tenant-ID"]["required"]
    form = paths[UPLOAD]["post"]["requestBody"]
    assert form["required"] and set(form["content"]) == {"multipart/form-data"}
    schema = form["content"]["multipart/form-data"]["schema"]
    assert schema["required"] == ["file"] and schema["additionalProperties"] is False
    assert set(schema["properties"]) == {"file", "fileName"}
    assert schema["properties"]["file"]["format"] == "binary"
    assert "upload.txt" in schema["properties"]["fileName"]["description"]
    conflict = paths[UPLOAD]["post"]["responses"]["409"]["content"]["application/json"]["schema"]["oneOf"]
    assert len(conflict) == 2 and all(branch["description"] for branch in conflict)
    assert conflict[0]["$ref"] == "#/components/schemas/KnowledgeDuplicate"
    assert set(conflict[1]["properties"]["error"]["properties"]["message"]["enum"]) == {
        "Knowledge storage quota exceeded", "Knowledge storage configuration is unsupported"}
    list_op = paths[LIBRARY]["get"]
    params = {param["name"]: param["schema"] for param in list_op["parameters"]}
    assert (params["page"]["default"], params["page"]["maximum"]) == (1, 10001)
    assert (params["page_size"]["default"], params["page_size"]["maximum"]) == (20, 100)
    assert list_op["responses"]["200"]["headers"]["X-WeKnora-Can-Upload"]["schema"]["enum"] == ["true", "false"]
    attachment = paths[DOWNLOAD]["get"]["responses"]["200"]
    assert set(attachment["content"]) == {"application/octet-stream"}
    assert attachment["content"]["application/octet-stream"]["schema"]["format"] == "binary"
    assert set(attachment["headers"]) == {"Cache-Control", "X-Content-Type-Options", "Content-Disposition", "Content-Length"}
    doc = spec["components"]["schemas"]["DocumentView"]
    assert set(doc["required"]) == set(doc["properties"]) == DOCUMENT_KEYS
    assert doc["additionalProperties"] is False
    assert all(property_schema["description"] for property_schema in doc["properties"].values())
    assert {"get", "patch", "delete"} <= set(paths["/api/v1/knowledge-bases/{id}"])
    assert {"/health", "/api/v1/models", "/api/v1/auth/me"} <= set(paths)


def test_runtime_document_route_shape_does_not_change_legacy_method_guard(tmp_path):
    with TestClient(create_app(AuthSettings(tmp_path / "absent.sqlite3")), follow_redirects=False) as client:
        identifier = "11111111-1111-4111-8111-111111111111"
        path = LIBRARY.format(id=identifier)
        assert client.get(path + "/").status_code == 404
        assert client.get(path + "/other").status_code == 404
        for method, url, expected in (("post", path, "GET"), ("get", path + "/file", "POST"),
                                      ("head", DOWNLOAD.format(id=identifier), "GET"),
                                      ("get", "/api/v1/knowledge-bases/create", "POST")):
            response = client.request(method, url)
            assert response.status_code == 405 and response.headers["allow"] == expected
