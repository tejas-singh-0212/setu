from contextlib import asynccontextmanager
import hmac
import json
import logging
import os
import re
from typing import Any, Dict, Literal, Optional

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from index_fixes import build_document, build_metadata, validate_records
from llm_client import MappingSuggestion, generate_fix_proposal
from retrieve_fixes import (
    SYNTHETIC_ORIGIN,
    VERIFIED_ORIGIN,
    open_collection,
    retrieve_fixes,
)


logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

collection = None


def get_collection():
    global collection
    if collection is None:
        collection = open_collection()
    return collection


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        get_collection()
    except Exception as exc:
        logger.warning(
            "ChromaDB collection not ready at startup (%s). "
            "Service will report degraded on /health until indexed.",
            exc.__class__.__name__,
        )
    yield


app = FastAPI(title="Setu RAG Service", lifespan=lifespan)

UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)
REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
MAX_SCHEMA_BYTES = 65536
MAX_SCHEMA_DEPTH = 8

# Shared secret between the Express server and this service (server/.env,
# loaded by llm_client on import). X-User-Id is only trustworthy when the
# caller is our own backend, so suggestion requests fail closed unless
# RAG_SERVICE_TOKEN is set (or RAG_ALLOW_INSECURE_LOCAL=true in local dev).
if not os.getenv("RAG_SERVICE_TOKEN", "").strip():
    if os.getenv("RAG_ALLOW_INSECURE_LOCAL", "").strip().lower() == "true":
        logger.warning(
            "RAG_SERVICE_TOKEN is not set and RAG_ALLOW_INSECURE_LOCAL=true — "
            "suggestion endpoint is unauthenticated for local loopback dev only."
        )
    elif os.getenv("NODE_ENV", "").strip().lower() == "production":
        logger.error(
            "RAG_SERVICE_TOKEN is not set — suggestion endpoint will fail closed "
            "(503) until configured."
        )
    else:
        logger.warning(
            "RAG_SERVICE_TOKEN is not set — running unauthenticated on a "
            "loopback bind (dev default). Set RAG_SERVICE_TOKEN before exposing "
            "this service or running in production."
        )


def _is_production() -> bool:
    # NODE_ENV is shared with the Express app (both read server/.env); honour the
    # Python-native names too for standalone/docker runs. Any one of them saying
    # "production" wins — never let a stray ENVIRONMENT=development mask it.
    values = {
        (os.getenv(name) or "").strip().lower()
        for name in ("NODE_ENV", "ENVIRONMENT", "APP_ENV")
    }
    return bool(values & {"production", "prod"})


def _allow_insecure_local() -> bool:
    """True only for a loopback bind outside production.

    The service refuses to run unauthenticated in production; in local dev the
    default ./start-rag.sh bind (127.0.0.1) keeps it reachable only from this
    machine, which is the documented dev setup.
    """
    if _is_production():
        return False
    # Loopback is a hard requirement: the flag can only *disable* the dev
    # shortcut, never widen it to a public bind.
    host = os.getenv("RAG_HOST", "127.0.0.1").strip().lower()
    if host not in LOOPBACK_HOSTS:
        return False
    flag = os.getenv("RAG_ALLOW_INSECURE_LOCAL", "").strip().lower()
    if flag in {"false", "0", "no"}:
        return False
    return True


def require_service_token(token: Optional[str]) -> None:
    service_token = os.getenv("RAG_SERVICE_TOKEN", "").strip()
    if not service_token:
        if _allow_insecure_local():
            return
        raise HTTPException(
            status_code=503,
            detail=(
                "RAG service authentication is not configured. Set "
                "RAG_SERVICE_TOKEN (production) or bind to loopback for dev."
            ),
        )
    if not token or not hmac.compare_digest(token, service_token):
        raise HTTPException(status_code=401, detail="Unauthorized")


def validate_user_id(user_id: str) -> str:
    candidate = user_id.strip()
    if not UUID_RE.match(candidate):
        raise HTTPException(
            status_code=422,
            detail="X-User-Id must be a valid UUID.",
        )
    return candidate.lower()


def _allow_synthetic_fixtures(requested: Optional[bool]) -> bool:
    """Synthetic fixtures are dev/demo data.

    Policy: always excluded in production; in dev they are ON by default
    (the shipped seed is synthetic) and can be turned off with
    RAG_ALLOW_SYNTHETIC_FIXTURES=false. A request may also opt out per call.
    """
    if _is_production():
        return False
    if requested is False:
        return False
    flag = os.getenv("RAG_ALLOW_SYNTHETIC_FIXTURES", "").strip().lower()
    if flag in {"false", "0", "no"}:
        return False
    return True


def _classify_evidence_origin(
    matches: list[Dict[str, Any]],
) -> tuple[bool, Literal["verified_production", "synthetic_only", "mixed", "unknown", "none"]]:
    if not matches:
        return False, "none"
    origins = {
        str((match.get("metadata") or {}).get("record_origin") or "")
        for match in matches
    }
    has_synthetic = SYNTHETIC_ORIGIN in origins
    has_verified = VERIFIED_ORIGIN in origins
    if has_synthetic and has_verified:
        return True, "mixed"
    if has_synthetic:
        return True, "synthetic_only"
    if has_verified:
        return False, "verified_production"
    return False, "unknown"


def _schema_depth(value: Any, depth: int = 0) -> int:
    if depth > MAX_SCHEMA_DEPTH:
        return depth
    if isinstance(value, dict):
        return max((_schema_depth(v, depth + 1) for v in value.values()), default=depth + 1)
    if isinstance(value, list):
        return max((_schema_depth(v, depth + 1) for v in value), default=depth + 1)
    return depth


def _validate_schema_bounds(schema: Dict[str, Any]) -> Dict[str, Any]:
    if _schema_depth(schema) > MAX_SCHEMA_DEPTH:
        raise ValueError(f"Schema nesting exceeds max depth ({MAX_SCHEMA_DEPTH}).")
    encoded = json.dumps(schema, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_SCHEMA_BYTES:
        raise ValueError(f"Schema payload exceeds {MAX_SCHEMA_BYTES} bytes.")
    return schema


def _sanitize_request_id(request_id: Optional[str]) -> Optional[str]:
    if not request_id:
        return None
    candidate = request_id.strip()
    return candidate if REQUEST_ID_RE.match(candidate) else None


def _llm_config_summary() -> tuple[bool, Optional[str]]:
    api_key = bool(os.getenv("GROQ_API_KEY", "").strip())
    model = os.getenv("GROQ_MODEL", "").strip() or None
    return (api_key and bool(model)), model


def _generation_mode_for(model: Optional[str]) -> Literal["llm_via_groq", "qwen_via_groq"]:
    if model and "qwen" in model.lower():
        return "qwen_via_groq"
    return "llm_via_groq"


class SchemaChangeRequest(BaseModel):
    change_id: str = Field(min_length=1, max_length=200)
    provider: Optional[str] = Field(default=None, max_length=200)
    change_type: str = Field(max_length=100)
    diff_summary: str = Field(max_length=4000)
    expected_schema: Dict[str, Any]
    observed_schema: Dict[str, Any]
    allow_synthetic_fixtures: Optional[bool] = None

    @field_validator("expected_schema", "observed_schema")
    @classmethod
    def check_schema_bounds(cls, value: Dict[str, Any]) -> Dict[str, Any]:
        return _validate_schema_bounds(value)


class VerifiedMappingInput(BaseModel):
    source_path: str = Field(min_length=1, max_length=300)
    target_path: str = Field(min_length=1, max_length=300)
    operation: Literal[
        "rename",
        "path_remap",
        "parse_number_if_valid",
    ]


class VerifiedFixRequest(BaseModel):
    fix_id: str = Field(min_length=1, max_length=200)
    provider: str = Field(min_length=1, max_length=200)
    change_type: str = Field(min_length=1, max_length=100)
    diff_summary: str = Field(default="", max_length=4000)
    expected_schema: Dict[str, Any]
    observed_schema: Dict[str, Any]
    mappings: list[VerifiedMappingInput] = Field(min_length=1, max_length=50)

    @field_validator("expected_schema", "observed_schema")
    @classmethod
    def check_schema_bounds(cls, value: Dict[str, Any]) -> Dict[str, Any]:
        return _validate_schema_bounds(value)


class SuggestionResponse(BaseModel):
    change_id: str
    status: Literal["suggested", "insufficient_evidence"]
    generation_mode: Literal["llm_via_groq", "qwen_via_groq", "not_called"]
    model: Optional[str] = None
    summary: str
    mappings: list[MappingSuggestion]
    retrieved_fix_ids: list[str]
    contains_synthetic_evidence: bool = False
    evidence_origin: Literal[
        "verified_production",
        "synthetic_only",
        "mixed",
        "unknown",
        "none",
    ] = "none"
    requires_human_approval: bool


@app.get("/health")
def health():
    llm_configured, model = _llm_config_summary()
    try:
        count = get_collection().count()
    except Exception:
        return JSONResponse(
            status_code=503,
            content={
                "status": "degraded",
                "indexed_fixes": None,
                "llm_configured": llm_configured,
                "model": model,
                "detail": "ChromaDB collection unavailable.",
            },
        )
    return {
        "status": "ok",
        "indexed_fixes": count,
        "llm_configured": llm_configured,
        "model": model,
    }


@app.post(
    "/internal/v1/schema-fix-suggestions",
    response_model=SuggestionResponse,
)
def suggest_fix(
    request: SchemaChangeRequest,
    user_id: str = Header(..., alias="X-User-Id"),
    internal_token: Optional[str] = Header(None, alias="X-Internal-Token"),
    request_id: Optional[str] = Header(None, alias="X-Request-Id"),
):
    require_service_token(internal_token)
    normalized_user_id = validate_user_id(user_id)
    corr_id = _sanitize_request_id(request_id)
    include_synthetic = _allow_synthetic_fixtures(
        request.allow_synthetic_fixtures
    )
    try:
        active_collection = get_collection()
        matches = retrieve_fixes(
            collection=active_collection,
            change=request.model_dump(exclude={"allow_synthetic_fixtures"}),
            user_id=normalized_user_id,
            top_k=3,
            include_synthetic=include_synthetic,
        )
    except Exception as exc:
        logger.exception("Historical-fix retrieval failed (request_id=%s).", corr_id)
        raise HTTPException(
            status_code=503,
            detail="Could not retrieve historical fixes.",
        ) from exc

    retrieved_ids = [match["id"] for match in matches]
    contains_synthetic, evidence_origin = _classify_evidence_origin(matches)

    try:
        proposal = generate_fix_proposal(
            change=request.model_dump(exclude={"allow_synthetic_fixtures"}),
            retrieved_fixes=matches,
        )
    except Exception as exc:
        logger.exception("LLM proposal generation or validation failed (request_id=%s).", corr_id)
        raise HTTPException(
            status_code=502,
            detail="Could not generate or validate a fix suggestion.",
        ) from exc

    _, configured_model = _llm_config_summary()
    return SuggestionResponse(
        change_id=request.change_id,
        status=proposal.status,
        generation_mode=_generation_mode_for(configured_model) if matches else "not_called",
        model=configured_model if matches else None,
        summary=proposal.summary,
        mappings=proposal.mappings,
        retrieved_fix_ids=retrieved_ids,
        contains_synthetic_evidence=contains_synthetic,
        evidence_origin=evidence_origin,
        requires_human_approval=(proposal.status == "suggested"),
    )


@app.post("/internal/v1/fixes")
def index_verified_fix(
    request: VerifiedFixRequest,
    user_id: str = Header(..., alias="X-User-Id"),
    internal_token: Optional[str] = Header(None, alias="X-Internal-Token"),
    request_id: Optional[str] = Header(None, alias="X-Request-Id"),
):
    require_service_token(internal_token)
    normalized_user_id = validate_user_id(user_id)
    corr_id = _sanitize_request_id(request_id)

    record = {
        "id": request.fix_id.strip(),
        "record_origin": VERIFIED_ORIGIN,
        "status": "approved",
        "outcome": "verified",
        "user_id": normalized_user_id,
        "provider": request.provider.strip(),
        "change_type": request.change_type.strip(),
        "diff_summary": request.diff_summary.strip(),
        "expected_schema": request.expected_schema,
        "observed_schema": request.observed_schema,
        "mapping": [m.model_dump() for m in request.mappings],
    }

    try:
        validate_records(
            [record],
            allowed_origins=(VERIFIED_ORIGIN,),
            source_name="verified_fix_request",
        )
        get_collection().upsert(
            ids=[record["id"]],
            documents=[build_document(record)],
            metadatas=[build_metadata(record)],
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Failed to index verified fix (request_id=%s).", corr_id)
        raise HTTPException(
            status_code=503,
            detail="Could not index verified fix.",
        ) from exc

    return {
        "status": "indexed",
        "fix_id": record["id"],
        "record_origin": VERIFIED_ORIGIN,
    }