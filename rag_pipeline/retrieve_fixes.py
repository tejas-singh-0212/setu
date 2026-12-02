import json
from typing import Any, Dict, List
from pathlib import Path

import chromadb
from chromadb.utils.embedding_functions import (
    SentenceTransformerEmbeddingFunction,
)


BASE_DIR = Path(__file__).resolve().parent
CHROMA_DIR = BASE_DIR / "chroma_db"

# Must match COLLECTION_NAME in index_fixes.py.
COLLECTION_NAME = "setu_approved_fixes"
EMBEDDING_MODEL = "sentence-transformers/all-MiniLM-L6-v2"

VERIFIED_ORIGIN = "verified_production"
SYNTHETIC_ORIGIN = "synthetic_generated"


def open_collection():
    """Open the local ChromaDB collection created by index_fixes.py."""
    embedding_function = SentenceTransformerEmbeddingFunction(
        model_name=EMBEDDING_MODEL
    )

    client = chromadb.PersistentClient(path=str(CHROMA_DIR))

    return client.get_collection(
        name=COLLECTION_NAME,
        embedding_function=embedding_function,
    )


def normalize_schema_fields(schema: Any) -> Dict[str, str]:
    """Extract a canonical {field_name: type} map from Setu or JSON Schema objects."""
    if not isinstance(schema, dict):
        return {}

    fields = schema.get("fields")
    if isinstance(fields, dict):
        return {
            str(key): str(value)
            for key, value in sorted(fields.items())
        }
    if isinstance(fields, list):
        return {str(name): "any" for name in sorted(fields, key=str)}

    properties = schema.get("properties")
    if isinstance(properties, dict):
        normalized: Dict[str, str] = {}
        for key, value in sorted(properties.items()):
            if isinstance(value, dict):
                field_type = value.get("type", "any")
            else:
                field_type = "any"
            normalized[str(key)] = str(field_type)
        return normalized

    return {}


def make_query_text(change: Dict[str, Any]) -> str:
    """Build searchable text from a detected schema change."""
    parts = [
        f"Provider: {change.get('provider', 'unknown')}",
        f"Change type: {change.get('change_type', 'unknown')}",
        f"Change summary: {change.get('diff_summary', '')}",
    ]

    for label, key in (
        ("Expected", "expected_schema"),
        ("Observed", "observed_schema"),
    ):
        schema = change.get(key)
        if schema is not None:
            fields = normalize_schema_fields(schema)
            if fields:
                parts.append(
                    f"{label} fields:\n"
                    + json.dumps(fields, sort_keys=True)
                )
            else:
                parts.append(
                    f"{label} schema:\n"
                    + json.dumps(schema, sort_keys=True)
                )

    return "\n".join(parts)


def retrieve_fixes(
    collection,
    change: Dict[str, Any],
    user_id: str,
    top_k: int = 3,
    include_synthetic: bool = False,
) -> List[Dict[str, Any]]:
    """Retrieve eligible fixes belonging to this user.

    By default only ``verified_production`` records are eligible so synthetic
    test fixtures can never be treated as real historical fixes.
    """
    if not isinstance(user_id, str) or not user_id.strip():
        raise ValueError("user_id is required")

    if top_k <= 0:
        return []

    collection_size = collection.count()
    if collection_size == 0:
        return []

    allowed_origins = (
        [VERIFIED_ORIGIN, SYNTHETIC_ORIGIN]
        if include_synthetic
        else [VERIFIED_ORIGIN]
    )
    origin_filter: Dict[str, Any] = (
        {"record_origin": {"$in": allowed_origins}}
        if include_synthetic
        else {"record_origin": VERIFIED_ORIGIN}
    )

    filters = [
        {"user_id": user_id.strip()},
        {"status": "approved"},
        {"outcome": "verified"},
        origin_filter,
    ]

    # Restrict retrieval to the provider when one is supplied. This is an
    # ADDITIONAL narrowing on top of the user_id filter above — never a
    # replacement — so a shared provider string can't widen the result set
    # beyond rows the caller owns.
    provider = change.get("provider")
    if provider is not None and str(provider).strip():
        filters.append({"provider": str(provider).strip()})

    results = collection.query(
        query_texts=[make_query_text(change)],
        n_results=min(top_k, collection_size),
        where={"$and": filters},
        include=["documents", "metadatas", "distances"],
    )

    ids = results.get("ids", [[]])[0]
    documents = results.get("documents", [[]])[0]
    metadatas = results.get("metadatas", [[]])[0]
    distances = results.get("distances", [[]])[0]

    matches = []

    for index, record_id in enumerate(ids):
        metadata = metadatas[index] or {}
        if metadata.get("record_origin") not in allowed_origins:
            continue
        # Defence in depth: never return a row another account owns, even if a
        # future filter change accidentally widens the where-clause.
        if str(metadata.get("user_id", "")).strip() != user_id.strip():
            continue

        try:
            mapping = json.loads(metadata.get("mapping_json", "[]"))
        except (TypeError, json.JSONDecodeError):
            mapping = []

        if not isinstance(mapping, list):
            mapping = []

        matches.append(
            {
                "id": record_id,
                "distance": float(distances[index]),
                "metadata": metadata,
                "document": documents[index],
                "mapping": mapping,
            }
        )

    return matches
