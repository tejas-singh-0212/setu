import json
import os
from pathlib import Path
from typing import Iterable

import chromadb
from chromadb.utils.embedding_functions import (
    SentenceTransformerEmbeddingFunction,
)

from retrieve_fixes import normalize_schema_fields


BASE_DIR = Path(__file__).resolve().parent
DATA_FILE = BASE_DIR / "data" / "approved_synthetic_fixes.json"
CHROMA_DIR = BASE_DIR / "chroma_db"

# Keep this name consistent with retrieve_fixes.py.
COLLECTION_NAME = "setu_approved_fixes"
EMBEDDING_MODEL = "sentence-transformers/all-MiniLM-L6-v2"

VERIFIED_ORIGIN = "verified_production"
SYNTHETIC_ORIGIN = "synthetic_generated"


def build_document(record: dict) -> str:
    """Turn a fix record into searchable text using canonical field shapes."""
    expected_fields = normalize_schema_fields(record.get("expected_schema", {}))
    observed_fields = normalize_schema_fields(record.get("observed_schema", {}))
    expected_text = json.dumps(
        expected_fields or record.get("expected_schema", {}),
        indent=2,
        sort_keys=True,
    )
    observed_text = json.dumps(
        observed_fields or record.get("observed_schema", {}),
        indent=2,
        sort_keys=True,
    )

    return "\n".join(
        [
            f"Record ID: {record['id']}",
            f"Provider: {record.get('provider', 'unknown')}",
            f"Change type: {record.get('change_type', 'unknown')}",
            f"Change summary: {record.get('diff_summary', '')}",
            f"Expected fields:\n{expected_text}",
            f"Observed fields:\n{observed_text}",
            "Mapping:\n"
            + json.dumps(
                record["mapping"],
                indent=2,
                sort_keys=True,
            ),
        ]
    )


def validate_records(
    records: object,
    allowed_origins: Iterable[str] = (SYNTHETIC_ORIGIN,),
    source_name: str = DATA_FILE.name,
) -> list[dict]:
    """Validate fix records before indexing into ChromaDB."""
    allowed = tuple(allowed_origins)
    if not isinstance(records, list) or not records:
        raise ValueError(
            f"{source_name} must contain a non-empty JSON list."
        )

    seen_ids = set()

    for index, record in enumerate(records):
        if not isinstance(record, dict):
            raise ValueError(
                f"Record at position {index} must be a JSON object."
            )

        record_id = record.get("id")

        if not isinstance(record_id, str) or not record_id.strip():
            raise ValueError(
                f"Record at position {index} must have a non-empty string id."
            )

        if record_id in seen_ids:
            raise ValueError(f"Duplicate record ID found: {record_id}")
        seen_ids.add(record_id)

        if record.get("record_origin") not in allowed:
            raise ValueError(
                f"Record {record_id} must have record_origin in {allowed}."
            )

        if record.get("status") != "approved":
            raise ValueError(
                f"Record {record_id} must have status='approved'."
            )

        if record.get("outcome") != "verified":
            raise ValueError(
                f"Record {record_id} must have outcome='verified'."
            )

        user_id = record.get("user_id")
        if not isinstance(user_id, str) or not user_id.strip():
            raise ValueError(
                f"Record {record_id} must have a non-empty string user_id."
            )

        for schema_name in ("expected_schema", "observed_schema"):
            if not isinstance(record.get(schema_name), dict):
                raise ValueError(
                    f"Record {record_id} must have {schema_name} as a JSON object."
                )

        mappings = record.get("mapping")
        if not isinstance(mappings, list) or not mappings:
            raise ValueError(
                f"Record {record_id} must have a non-empty mapping list."
            )

        for mapping_index, mapping in enumerate(mappings):
            if not isinstance(mapping, dict):
                raise ValueError(
                    f"Mapping {mapping_index} in record {record_id} "
                    "must be a JSON object."
                )

            for field in ("source_path", "target_path", "operation"):
                value = mapping.get(field)
                if not isinstance(value, str) or not value.strip():
                    raise ValueError(
                        f"Mapping {mapping_index} in record {record_id} "
                        f"must have a non-empty string '{field}'."
                    )

    return records


def load_and_validate_records() -> list[dict]:
    """Load and validate the synthetic records file."""
    if not DATA_FILE.exists():
        raise FileNotFoundError(f"Could not find records file: {DATA_FILE}")

    try:
        with DATA_FILE.open("r", encoding="utf-8") as file:
            records = json.load(file)
    except json.JSONDecodeError as error:
        raise ValueError(
            f"{DATA_FILE.name} is not valid JSON: {error}"
        ) from error

    return validate_records(
        records,
        allowed_origins=(SYNTHETIC_ORIGIN,),
        source_name=DATA_FILE.name,
    )


def build_metadata(record: dict) -> dict[str, str]:
    return {
        "user_id": record["user_id"],
        "provider": str(record.get("provider", "unknown")),
        "change_type": str(record.get("change_type", "unknown")),
        "status": record["status"],
        "outcome": record["outcome"],
        "record_origin": record["record_origin"],
        "mapping_json": json.dumps(
            record["mapping"],
            separators=(",", ":"),
        ),
    }


def main() -> None:
    if os.getenv("NODE_ENV", "").strip().lower() == "production":
        raise RuntimeError(
            "Refusing to index synthetic fixtures when NODE_ENV=production."
        )

    records = load_and_validate_records()

    embedding_function = SentenceTransformerEmbeddingFunction(
        model_name=EMBEDDING_MODEL
    )

    client = chromadb.PersistentClient(path=str(CHROMA_DIR))

    collection = client.get_or_create_collection(
        name=COLLECTION_NAME,
        embedding_function=embedding_function,
        metadata={"hnsw:space": "cosine"},
    )

    # Adds new records or updates records with matching IDs.
    # This does not remove older records from ChromaDB.
    collection.upsert(
        ids=[record["id"] for record in records],
        documents=[build_document(record) for record in records],
        metadatas=[build_metadata(record) for record in records],
    )

    print(f"Indexed {len(records)} synthetic fixes.")
    print(f"ChromaDB collection: {COLLECTION_NAME}")
    print(f"Local ChromaDB directory: {CHROMA_DIR}")
    print("These synthetic records are for local testing only.")


if __name__ == "__main__":
    main()