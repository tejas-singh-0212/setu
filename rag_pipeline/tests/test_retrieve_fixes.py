import pytest
import index_fixes
from retrieve_fixes import (
    SYNTHETIC_ORIGIN,
    VERIFIED_ORIGIN,
    make_query_text,
    normalize_schema_fields,
    retrieve_fixes,
)


class FakeCollection:
    def __init__(self, rows):
        self.rows = rows
        self.last_where = None

    def count(self):
        return len(self.rows)

    def query(self, query_texts, n_results, where, include):
        self.last_where = where
        return {
            "ids": [[row["id"] for row in self.rows]],
            "documents": [[row["document"] for row in self.rows]],
            "metadatas": [[row["metadata"] for row in self.rows]],
            "distances": [[row["distance"] for row in self.rows]],
        }


SAMPLE_CHANGE = {
    "provider": "restcountries.com",
    "change_type": "field_renamed",
    "diff_summary": "capital renamed to capital_city",
    "expected_schema": {"fields": {"capital": "string"}},
    "observed_schema": {"fields": {"capital_city": "string"}},
}


USER_ID = "00000000-0000-0000-0000-000000000001"
OTHER_USER_ID = "00000000-0000-0000-0000-0000000000ff"


def make_collection():
    """Rows shaped like index_fixes.build_metadata output.

    Every indexed record carries user_id (validate_records requires it), and a
    row owned by another account is included so the ownership guard is exercised
    even though FakeCollection ignores the where-clause.
    """
    return FakeCollection(
        [
            {
                "id": "synthetic-1",
                "document": "synthetic doc",
                "metadata": {
                    "record_origin": SYNTHETIC_ORIGIN,
                    "user_id": USER_ID,
                    "mapping_json": "[]",
                },
                "distance": 0.1,
            },
            {
                "id": "real-1",
                "document": "real doc",
                "metadata": {
                    "record_origin": VERIFIED_ORIGIN,
                    "user_id": USER_ID,
                    "mapping_json": "[]",
                },
                "distance": 0.2,
            },
            {
                "id": "foreign-1",
                "document": "another account's doc",
                "metadata": {
                    "record_origin": VERIFIED_ORIGIN,
                    "user_id": OTHER_USER_ID,
                    "mapping_json": "[]",
                },
                "distance": 0.05,
            },
            {
                "id": "unowned-1",
                "document": "doc with no owner metadata",
                "metadata": {
                    "record_origin": VERIFIED_ORIGIN,
                    "mapping_json": "[]",
                },
                "distance": 0.15,
            },
        ]
    )


def test_retrieve_fixes_excludes_synthetic_by_default():
    collection = make_collection()

    matches = retrieve_fixes(
        collection=collection,
        change=SAMPLE_CHANGE,
        user_id=USER_ID,
    )

    assert {"record_origin": VERIFIED_ORIGIN} in collection.last_where["$and"]
    assert [m["id"] for m in matches] == ["real-1"]


def test_retrieve_fixes_includes_synthetic_when_enabled():
    collection = make_collection()

    matches = retrieve_fixes(
        collection=collection,
        change=SAMPLE_CHANGE,
        user_id=USER_ID,
        include_synthetic=True,
    )

    assert {
        "record_origin": {"$in": [VERIFIED_ORIGIN, SYNTHETIC_ORIGIN]}
    } in collection.last_where["$and"]
    assert [m["id"] for m in matches] == ["synthetic-1", "real-1"]


def test_retrieve_fixes_never_returns_rows_the_caller_does_not_own():
    """Defence in depth: a widened where-clause must not leak another account."""
    collection = make_collection()

    matches = retrieve_fixes(
        collection=collection,
        change=SAMPLE_CHANGE,
        user_id=USER_ID,
        include_synthetic=True,
    )

    returned = {m["id"] for m in matches}
    assert "foreign-1" not in returned
    assert "unowned-1" not in returned
    assert all(m["metadata"]["user_id"] == USER_ID for m in matches)


def test_index_fixes_refuses_synthetic_seed_in_production(monkeypatch):
    monkeypatch.setenv("NODE_ENV", "production")

    with pytest.raises(RuntimeError, match="NODE_ENV=production"):
        index_fixes.main()


def test_validate_records_supports_verified_origin_when_explicitly_allowed():
    record = {
        "id": "fix-1",
        "record_origin": VERIFIED_ORIGIN,
        "status": "approved",
        "outcome": "verified",
        "user_id": "00000000-0000-0000-0000-000000000001",
        "expected_schema": {"fields": {"capital": "string"}},
        "observed_schema": {"fields": {"capital_city": "string"}},
        "mapping": [
            {
                "source_path": "$.capital_city",
                "target_path": "$.capital",
                "operation": "rename",
            }
        ],
    }

    with pytest.raises(ValueError):
        index_fixes.validate_records([record])

    validated = index_fixes.validate_records(
        [record], allowed_origins=(VERIFIED_ORIGIN,)
    )
    assert len(validated) == 1


def test_normalize_schema_fields_aligns_setu_and_json_schema():
    setu_schema = {"fields": {"capital": "string", "population": "number"}}
    json_schema = {
        "type": "object",
        "properties": {
            "capital": {"type": "string"},
            "population": {"type": "number"},
        },
        "required": ["capital"],
    }

    assert normalize_schema_fields(setu_schema) == {
        "capital": "string",
        "population": "number",
    }
    assert normalize_schema_fields(json_schema) == normalize_schema_fields(setu_schema)
    assert normalize_schema_fields({"fields": ["capital", "population"]}) == {
        "capital": "any",
        "population": "any",
    }

    query_text = make_query_text(
        {
            "provider": "restcountries.com",
            "change_type": "field_renamed",
            "diff_summary": "capital renamed",
            "expected_schema": setu_schema,
            "observed_schema": {"fields": {"capital_city": "string"}},
        }
    )
    assert "Expected fields:" in query_text
    assert '"capital": "string"' in query_text
