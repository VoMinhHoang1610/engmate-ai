"""Authenticated, RAM-only routes for optional phrase scoring."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field

from app.api.chat_routes import User
from app.api.speech_routes import connected_job
from app.core.config import Settings
from app.schemas.pronunciation import PracticeResult
from app.services.pronunciation import AttemptRegistry
from app.services.pronunciation_catalog import Catalog, Tips, content
from app.services.pronunciation_provider import PracticeError, assess


def available(request: Request) -> None:
    """Enforce feature readiness even for a direct request."""
    cfg: Settings = request.app.state.settings
    if not cfg.pronunciation.ready(cfg.effective_shadowing_key):
        raise PracticeError("scoring_unavailable")


router = APIRouter(
    prefix="/api/pronunciation",
    tags=["pronunciation"],
    dependencies=[Depends(available)],
)
Identity = Annotated[str, Field(min_length=1, max_length=80)]


class Reference(BaseModel):
    """Only server-authored IDs may be submitted."""

    model_config = ConfigDict(extra="forbid")
    reference_id: Identity
    chunk_id: Identity


def loaded_content() -> tuple[Catalog, Tips, dict[tuple[str, str], str]]:
    """Keep catalog failures local and redact filesystem/validation details."""
    try:
        return content()
    except (OSError, ValueError):
        raise PracticeError("catalog_unavailable") from None


@router.get("/catalog")
async def catalog(user: User) -> dict[str, Catalog | Tips]:
    """List translated content and IPA cues for a signed-in learner."""
    lessons, tips, _ = loaded_content()
    return {"catalog": lessons, "ipa_tips": tips}


@router.post("/attempts", status_code=201)
async def create(reference: Reference, user: User, request: Request) -> dict[str, UUID]:
    """Bind an opaque attempt to the session and an immutable reference."""
    pair = (reference.reference_id, reference.chunk_id)
    if pair not in loaded_content()[2]:
        raise PracticeError("invalid_reference")
    registry: AttemptRegistry = request.app.state.pronunciation_registry
    return {"attempt_id": registry.create(user["UserId"], pair)}


@router.post("/attempts/{identity}", response_model_exclude_none=True)
async def submit(identity: UUID, user: User, request: Request) -> PracticeResult:
    """Consume a bounded WAV stream directly into volatile memory."""
    cfg: Settings = request.app.state.settings
    registry: AttemptRegistry = request.app.state.pronunciation_registry
    owner = user["UserId"]
    record = registry.lookup(identity, owner)
    if request.query_params or request.headers.get("content-type") != "audio/wav":
        raise PracticeError("invalid_recording")
    length = request.headers.get("content-length")
    limit = min(
        cfg.pronunciation.max_bytes, 44 + cfg.pronunciation.record_seconds * 32000
    )
    if length is not None and (not length.isdecimal() or int(length) > limit):
        raise PracticeError("recording_too_large")
    key = cfg.effective_shadowing_key
    client = request.app.state.speech_http
    if key is None or client is None:
        raise PracticeError("scoring_unavailable")
    buffer = bytearray()
    async for chunk in request.stream():
        if len(buffer) + len(chunk) > limit:
            raise PracticeError("recording_too_large")
        buffer.extend(chunk)
    audio = bytes(buffer)
    buffer.clear()
    text = loaded_content()[2][record.reference]

    async def score() -> PracticeResult:
        return await assess(client, cfg.pronunciation, key, audio, text)

    return await connected_job(request, registry.submit(identity, owner, audio, score))
