import pytest
import api
import llm_client
from fastapi.testclient import TestClient
from llm_client import FixProposal, MappingSuggestion


client = TestClient(api.app)

TEST_USER_ID = "00000000-0000-0000-0000-000000000001"
TEST_SERVICE_TOKEN = "test-internal-token"

REQUEST_BODY = {
    "change_id": "change-001",
    "provider": "demo-orders-api",
    "change_type": "field_renamed",
    "diff_summary": "customer_id is now named client_id.",
    "expected_schema": {
        "type": "object",
        "properties": {
            "customer_id": {"type": "string"}
        }
    },
    "observed_schema": {
        "type": "object",
        "properties": {
            "client_id": {"type": "string"}
        }
    }
}

HEADERS = {
    "X-User-Id": TEST_USER_ID,
    "X-Internal-Token": TEST_SERVICE_TOKEN,
}
ENDPOINT = "/internal/v1/schema-fix-suggestions"


@pytest.fixture(autouse=True)
def configure_auth_env(monkeypatch):
    monkeypatch.setenv("RAG_SERVICE_TOKEN", TEST_SERVICE_TOKEN)
    monkeypatch.delenv("RAG_ALLOW_INSECURE_LOCAL", raising=False)
    monkeypatch.delenv("RAG_ALLOW_SYNTHETIC_FIXTURES", raising=False)
    monkeypatch.delenv("NODE_ENV", raising=False)
    monkeypatch.delenv("RAG_HOST", raising=False)
    monkeypatch.setattr(api, "collection", object())

SAMPLE_FIX = {
    "id": "demo-fix-001",
    "distance": 0.1,
    "metadata": {},
    "document": "A historical customer_id to client_id rename.",
    "mapping": [
        {
            "source_path": "$.client_id",
            "target_path": "$.customer_id",
            "operation": "rename"
        }
    ]
}


def test_health_endpoint(monkeypatch):
    class FakeHealthCollection:
        def count(self):
            return 5

    monkeypatch.setattr(api, "collection", FakeHealthCollection())
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    monkeypatch.setenv("GROQ_MODEL", "llama-3.3-70b-versatile")

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "indexed_fixes": 5,
        "llm_configured": True,
        "model": "llama-3.3-70b-versatile",
    }


def test_health_endpoint_returns_503_when_collection_unavailable(monkeypatch):
    monkeypatch.setattr(api, "collection", None)

    def fail_open():
        raise RuntimeError("chroma missing")

    monkeypatch.setattr(api, "open_collection", fail_open)

    response = client.get("/health")

    assert response.status_code == 503
    assert response.json()["status"] == "degraded"


def test_suggestion_includes_retrieved_evidence(monkeypatch):
    received = {}

    def fake_retrieve_fixes(**kwargs):
        received.update(kwargs)
        return [SAMPLE_FIX]

    def fake_generate_fix_proposal(change, retrieved_fixes):
        return FixProposal(
            status="suggested",
            summary="The observed field matches the expected field.",
            mappings=[
                MappingSuggestion(
                    source_path="$.client_id",
                    target_path="$.customer_id",
                    operation="rename",
                    evidence_ids=["demo-fix-001"],
                    rationale="This matches the retrieved historical fix."
                )
            ]
        )

    monkeypatch.setattr(api, "retrieve_fixes", fake_retrieve_fixes)
    monkeypatch.setattr(
        api,
        "generate_fix_proposal",
        fake_generate_fix_proposal,
    )

    response = client.post(
        ENDPOINT,
        headers=HEADERS,
        json=REQUEST_BODY,
    )

    assert response.status_code == 200
    body = response.json()

    assert body["status"] == "suggested"
    assert body["retrieved_fix_ids"] == ["demo-fix-001"]
    assert body["mappings"][0]["source_path"] == "$.client_id"
    assert body["mappings"][0]["target_path"] == "$.customer_id"
    assert body["mappings"][0]["evidence_ids"] == ["demo-fix-001"]
    assert body["requires_human_approval"] is True
    assert received["user_id"] == TEST_USER_ID


def test_no_history_returns_without_calling_groq(monkeypatch):
    monkeypatch.setattr(
        api,
        "retrieve_fixes",
        lambda **kwargs: [],
    )

    def groq_must_not_be_called(*args, **kwargs):
        raise AssertionError("Groq should not be called when no fixes are found.")

    # The real proposal function returns early when retrieval finds no fixes.
    monkeypatch.setattr(llm_client, "Groq", groq_must_not_be_called)

    response = client.post(
        ENDPOINT,
        headers=HEADERS,
        json=REQUEST_BODY,
    )

    assert response.status_code == 200
    body = response.json()

    assert body["status"] == "insufficient_evidence"
    assert body["generation_mode"] == "not_called"
    assert body["mappings"] == []
    assert body["retrieved_fix_ids"] == []


def test_model_can_abstain_when_evidence_is_not_relevant(monkeypatch):
    monkeypatch.setattr(
        api,
        "retrieve_fixes",
        lambda **kwargs: [SAMPLE_FIX],
    )

    def fake_generate_fix_proposal(change, retrieved_fixes):
        return FixProposal(
            status="insufficient_evidence",
            summary="The retrieved fix does not support this change.",
            mappings=[],
        )

    monkeypatch.setattr(
        api,
        "generate_fix_proposal",
        fake_generate_fix_proposal,
    )

    response = client.post(
        ENDPOINT,
        headers=HEADERS,
        json=REQUEST_BODY,
    )

    assert response.status_code == 200
    body = response.json()

    assert body["status"] == "insufficient_evidence"
    assert body["mappings"] == []
    assert body["requires_human_approval"] is False


def test_model_error_returns_502(monkeypatch):
    monkeypatch.setattr(
        api,
        "retrieve_fixes",
        lambda **kwargs: [SAMPLE_FIX],
    )

    def fail_to_generate(*args, **kwargs):
        raise RuntimeError("Test model failure")

    monkeypatch.setattr(
        api,
        "generate_fix_proposal",
        fail_to_generate,
    )

    response = client.post(
        ENDPOINT,
        headers=HEADERS,
        json=REQUEST_BODY,
    )

    assert response.status_code == 502


def test_missing_service_token_config_fails_closed(monkeypatch):
    monkeypatch.delenv("RAG_SERVICE_TOKEN", raising=False)

    response = client.post(
        ENDPOINT,
        headers={"X-User-Id": TEST_USER_ID},
        json=REQUEST_BODY,
    )

    assert response.status_code == 503


def test_rejects_missing_or_invalid_internal_token():
    missing_token = client.post(
        ENDPOINT,
        headers={"X-User-Id": TEST_USER_ID},
        json=REQUEST_BODY,
    )
    wrong_token = client.post(
        ENDPOINT,
        headers={"X-User-Id": TEST_USER_ID, "X-Internal-Token": "wrong"},
        json=REQUEST_BODY,
    )

    assert missing_token.status_code == 401
    assert wrong_token.status_code == 401


def test_insecure_local_opt_in_only_in_loopback_dev(monkeypatch):
    monkeypatch.delenv("RAG_SERVICE_TOKEN", raising=False)
    monkeypatch.setenv("RAG_ALLOW_INSECURE_LOCAL", "true")
    monkeypatch.setattr(api, "retrieve_fixes", lambda **kwargs: [])

    ok_dev = client.post(
        ENDPOINT,
        headers={"X-User-Id": TEST_USER_ID},
        json=REQUEST_BODY,
    )
    assert ok_dev.status_code == 200

    monkeypatch.setenv("NODE_ENV", "production")
    blocked_prod = client.post(
        ENDPOINT,
        headers={"X-User-Id": TEST_USER_ID},
        json=REQUEST_BODY,
    )
    assert blocked_prod.status_code == 503

    monkeypatch.delenv("NODE_ENV", raising=False)
    monkeypatch.setenv("RAG_HOST", "0.0.0.0")
    blocked_non_loopback = client.post(
        ENDPOINT,
        headers={"X-User-Id": TEST_USER_ID},
        json=REQUEST_BODY,
    )
    assert blocked_non_loopback.status_code == 503


def test_rejects_non_uuid_user_id():
    response = client.post(
        ENDPOINT,
        headers={
            "X-User-Id": "demo-user-1",
            "X-Internal-Token": TEST_SERVICE_TOKEN,
        },
        json=REQUEST_BODY,
    )

    assert response.status_code == 422


def test_normalizes_uppercase_uuid_user_id(monkeypatch):
    received = {}

    def fake_retrieve_fixes(**kwargs):
        received.update(kwargs)
        return []

    monkeypatch.setattr(api, "retrieve_fixes", fake_retrieve_fixes)

    response = client.post(
        ENDPOINT,
        headers={
            "X-User-Id": "00000000-0000-0000-0000-0000000000AB",
            "X-Internal-Token": TEST_SERVICE_TOKEN,
        },
        json=REQUEST_BODY,
    )

    assert response.status_code == 200
    assert received["user_id"] == "00000000-0000-0000-0000-0000000000ab"


def test_synthetic_fixtures_on_by_default_in_dev_and_env_opts_out(monkeypatch):
    """Dev default is ON (the shipped seed is synthetic) and the env var wins.

    Matches README / .env.example / start-rag.sh: RAG_ALLOW_SYNTHETIC_FIXTURES
    is ON by default outside production. A request may opt out, but it can
    never turn fixtures on when the environment forbids them.
    """
    received = {}

    def fake_retrieve_fixes(**kwargs):
        received.clear()
        received.update(kwargs)
        return []

    monkeypatch.setattr(api, "retrieve_fixes", fake_retrieve_fixes)

    dev_default = client.post(ENDPOINT, headers=HEADERS, json=REQUEST_BODY)
    assert dev_default.status_code == 200
    assert received["include_synthetic"] is True

    monkeypatch.setenv("RAG_ALLOW_SYNTHETIC_FIXTURES", "false")
    env_opted_out = client.post(
        ENDPOINT,
        headers=HEADERS,
        json={**REQUEST_BODY, "allow_synthetic_fixtures": True},
    )
    assert env_opted_out.status_code == 200
    assert received["include_synthetic"] is False
    assert env_opted_out.json()["contains_synthetic_evidence"] is False
    assert env_opted_out.json()["evidence_origin"] == "none"


def test_synthetic_fixtures_allowed_only_in_non_prod_when_enabled(monkeypatch):
    monkeypatch.setenv("RAG_ALLOW_SYNTHETIC_FIXTURES", "true")
    received = {}

    synthetic_match = {
        **SAMPLE_FIX,
        "metadata": {"record_origin": "synthetic_generated"},
    }

    def fake_retrieve_fixes(**kwargs):
        received.clear()
        received.update(kwargs)
        return [synthetic_match] if kwargs["include_synthetic"] else []

    def fake_generate(change, retrieved_fixes):
        return FixProposal(
            status="suggested",
            summary="Synthetic match used in dev.",
            mappings=[
                MappingSuggestion(
                    source_path="$.client_id",
                    target_path="$.customer_id",
                    operation="rename",
                    evidence_ids=["demo-fix-001"],
                    rationale="Matches synthetic fixture.",
                )
            ],
        )

    monkeypatch.setattr(api, "retrieve_fixes", fake_retrieve_fixes)
    monkeypatch.setattr(api, "generate_fix_proposal", fake_generate)

    dev_allowed = client.post(ENDPOINT, headers=HEADERS, json=REQUEST_BODY)
    assert dev_allowed.status_code == 200
    assert received["include_synthetic"] is True
    assert dev_allowed.json()["contains_synthetic_evidence"] is True
    assert dev_allowed.json()["evidence_origin"] == "synthetic_only"

    dev_opted_out = client.post(
        ENDPOINT,
        headers=HEADERS,
        json={**REQUEST_BODY, "allow_synthetic_fixtures": False},
    )
    assert dev_opted_out.status_code == 200
    assert received["include_synthetic"] is False
    assert dev_opted_out.json()["evidence_origin"] == "none"

    monkeypatch.setenv("NODE_ENV", "production")
    prod_blocked = client.post(
        ENDPOINT,
        headers=HEADERS,
        json={**REQUEST_BODY, "allow_synthetic_fixtures": True},
    )
    assert prod_blocked.status_code == 200
    assert received["include_synthetic"] is False
    assert prod_blocked.json()["contains_synthetic_evidence"] is False


def test_verified_production_evidence_origin(monkeypatch):
    verified_match = {
        **SAMPLE_FIX,
        "metadata": {"record_origin": "verified_production"},
    }
    monkeypatch.setattr(api, "retrieve_fixes", lambda **kwargs: [verified_match])
    monkeypatch.setattr(
        api,
        "generate_fix_proposal",
        lambda change, retrieved_fixes: FixProposal(
            status="suggested",
            summary="Verified fix.",
            mappings=[
                MappingSuggestion(
                    source_path="$.client_id",
                    target_path="$.customer_id",
                    operation="rename",
                    evidence_ids=["demo-fix-001"],
                    rationale="Verified fix match.",
                )
            ],
        ),
    )

    response = client.post(ENDPOINT, headers=HEADERS, json=REQUEST_BODY)

    assert response.status_code == 200
    body = response.json()
    assert body["contains_synthetic_evidence"] is False
    assert body["evidence_origin"] == "verified_production"


def test_index_verified_fix_enforces_auth_uuid_and_verified_origin(monkeypatch):
    upserted = {}

    class FakeCollection:
        def upsert(self, ids, documents, metadatas):
            upserted["ids"] = ids
            upserted["documents"] = documents
            upserted["metadatas"] = metadatas

    monkeypatch.setattr(api, "collection", FakeCollection())

    payload = {
        "fix_id": "verified-fix-001",
        "provider": "restcountries.com",
        "change_type": "field_renamed",
        "diff_summary": "capital renamed to capital_city",
        "expected_schema": {"fields": {"capital": "string"}},
        "observed_schema": {"fields": {"capital_city": "string"}},
        "mappings": [
            {
                "source_path": "$.capital_city",
                "target_path": "$.capital",
                "operation": "rename",
            }
        ],
    }

    unauth = client.post(
        "/internal/v1/fixes",
        headers={"X-User-Id": TEST_USER_ID},
        json=payload,
    )
    assert unauth.status_code == 401

    bad_user = client.post(
        "/internal/v1/fixes",
        headers={"X-User-Id": "not-a-uuid", "X-Internal-Token": TEST_SERVICE_TOKEN},
        json=payload,
    )
    assert bad_user.status_code == 422

    ok = client.post("/internal/v1/fixes", headers=HEADERS, json=payload)
    assert ok.status_code == 200
    assert ok.json() == {
        "status": "indexed",
        "fix_id": "verified-fix-001",
        "record_origin": "verified_production",
    }
    assert upserted["ids"] == ["verified-fix-001"]
    assert upserted["metadatas"][0]["record_origin"] == "verified_production"
    assert upserted["metadatas"][0]["user_id"] == TEST_USER_ID


def test_generation_mode_and_model_reflects_configured_groq_model(monkeypatch):
    monkeypatch.setattr(api, "retrieve_fixes", lambda **kwargs: [SAMPLE_FIX])
    monkeypatch.setattr(
        api,
        "generate_fix_proposal",
        lambda change, retrieved_fixes: FixProposal(
            status="suggested",
            summary="Matched.",
            mappings=[
                MappingSuggestion(
                    source_path="$.client_id",
                    target_path="$.customer_id",
                    operation="rename",
                    evidence_ids=["demo-fix-001"],
                    rationale="Matches retrieved fix.",
                )
            ],
        ),
    )

    monkeypatch.setenv("GROQ_MODEL", "llama-3.3-70b-versatile")
    llama_res = client.post(ENDPOINT, headers=HEADERS, json=REQUEST_BODY)
    assert llama_res.status_code == 200
    assert llama_res.json()["generation_mode"] == "llm_via_groq"
    assert llama_res.json()["model"] == "llama-3.3-70b-versatile"

    monkeypatch.setenv("GROQ_MODEL", "qwen/qwen3-32b")
    qwen_res = client.post(ENDPOINT, headers=HEADERS, json=REQUEST_BODY)
    assert qwen_res.status_code == 200
    assert qwen_res.json()["generation_mode"] == "qwen_via_groq"
    assert qwen_res.json()["model"] == "qwen/qwen3-32b"


def test_rejects_oversized_or_deeply_nested_schema():
    nested = {"a": "b"}
    for _ in range(10):
        nested = {"child": nested}

    deep_res = client.post(
        ENDPOINT,
        headers=HEADERS,
        json={**REQUEST_BODY, "observed_schema": nested},
    )
    assert deep_res.status_code == 422

    huge_schema = {"fields": {f"field_{i}": "string" for i in range(4000)}}
    huge_res = client.post(
        ENDPOINT,
        headers=HEADERS,
        json={**REQUEST_BODY, "observed_schema": huge_schema},
    )
    assert huge_res.status_code == 422