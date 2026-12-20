"""Authenticated Blaze catalog and explicit legacy native voice controls."""

import asyncio
import json
from time import monotonic
from uuid import UUID

from fastapi import (
    APIRouter,
    HTTPException,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.concurrency import run_in_threadpool
from pydantic import Field

from app.api.chat_routes import Conversations, Identity, User
from app.db.database import Record
from app.schemas.chat import Input
from app.schemas.speech import SpeechLanguage
from app.services.gemini_voice import GeminiVoiceManager
from app.services.realtime import RealtimeManager
from app.services.speech import MAI_TEACHER_VI_ID, SpeechService

router = APIRouter(prefix="/api", tags=["voice"])


class VoiceOffer(Input):
    """Bound the SDP received from an authenticated browser."""

    sdp: str | None = Field(default=None, min_length=10, max_length=64000)
    voice_id: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{1,64}$")


@router.get("/voice/voices")
async def voice_catalog(user: User, request: Request) -> Record:
    """Expose only voices from the selected speech service, never credentials."""
    manager = request.app.state.voice
    settings = request.app.state.settings
    if settings.voice_provider == "blaze":
        service = SpeechService(
            settings,
            http_client=request.app.state.speech_http,
            catalog_cache=request.app.state.speech_catalog,
        )
        vietnamese, english = await asyncio.gather(
            service.voices("vi"), service.voices("en")
        )
        catalog = {voice.id: voice for voice in [*vietnamese, *english]}
        return {
            "provider": "blaze",
            "stt_mode": settings.blaze_stt_mode,
            "default_voice": (
                MAI_TEACHER_VI_ID
                if MAI_TEACHER_VI_ID in catalog
                else next(iter(catalog), None)
            ),
            "voices": [voice.model_dump() for voice in catalog.values()],
        }
    voices = (
        manager.live.voices()
        if isinstance(manager, GeminiVoiceManager)
        else {settings.openai_voice: "Giọng mặc định"}
    )
    return {
        "provider": settings.llm_provider,
        "default_voice": (
            settings.gemini_voice
            if isinstance(manager, GeminiVoiceManager)
            else settings.openai_voice
        ),
        "voices": [
            {"id": key, "name": key + " · " + name} for key, name in voices.items()
        ],
    }


@router.post("/conversations/{identity}/speech-ticket")
async def speech_ticket(
    identity: Identity,
    user: User,
    service: Conversations,
    request: Request,
    language: SpeechLanguage = "vi",
) -> dict[str, str]:
    """Check JWT and conversation ownership before authorizing a single STT turn."""
    origin = request.headers.get("origin")
    if origin is not None and origin not in request.app.state.settings.cors_origins:
        raise HTTPException(403, "Speech request origin is not allowed.")
    conversation = await run_in_threadpool(service.detail, user["UserId"], identity)
    if conversation["status"] != "in_progress":
        raise HTTPException(409, "Study session is already closed.")
    result: dict[str, str] = request.app.state.blaze_stt.issue(user["UserId"], language)
    return result


@router.websocket("/speech/realtime/{session_id}")
async def blaze_stt_audio(websocket: WebSocket, session_id: UUID) -> None:
    """Require allowed Origin and a short-lived ticket in the first frame."""
    settings = websocket.app.state.settings
    if (
        settings.voice_provider != "blaze"
        or settings.blaze_stt_mode != "realtime"
        or websocket.headers.get("origin") not in settings.cors_origins
    ):
        await websocket.close(code=4403)
        return
    await websocket.accept()
    try:
        message = await asyncio.wait_for(websocket.receive(), 5)
        if message["type"] == "websocket.disconnect":
            return
        raw = message.get("text")
        if not isinstance(raw, str) or len(raw) > 256:
            raise ValueError("Oversized ticket")
        data = json.loads(raw)
        if not isinstance(data, dict) or set(data) != {"ticket"}:
            raise ValueError("Invalid ticket frame")
        ticket = data["ticket"]
        if not isinstance(ticket, str) or not 32 <= len(ticket) <= 128:
            raise ValueError("Invalid ticket")
        await websocket.app.state.blaze_stt.relay(str(session_id), ticket, websocket)
    except (ValueError, TypeError, TimeoutError):
        await websocket.close(code=4401)
    except WebSocketDisconnect:
        pass


@router.post("/conversations/{identity}/voice")
async def start_voice(
    identity: Identity, data: VoiceOffer, user: User, request: Request
) -> Record:
    """Check ownership/open state before any paid provider signaling call."""
    if request.app.state.settings.voice_provider == "blaze":
        raise HTTPException(
            409,
            "Mate dùng Blaze STT/TTS và chat văn bản; "
            "thoại trực tiếp của Gemini/OpenAI đã tắt.",
        )
    manager: RealtimeManager = request.app.state.voice
    if isinstance(manager, GeminiVoiceManager):
        return await manager.start(user["UserId"], identity, voice_id=data.voice_id)
    if (
        data.voice_id is not None
        and data.voice_id != request.app.state.settings.openai_voice
    ):
        raise HTTPException(422, "Giọng đối thoại không được hỗ trợ.")
    if data.sdp is None:
        raise HTTPException(422, "SDP is required for the OpenAI transport.")
    return await manager.start(user["UserId"], identity, data.sdp)


@router.websocket("/voice/{session_id}/audio")
async def gemini_audio(websocket: WebSocket, session_id: UUID) -> None:
    """Require allowed Origin and a REST-issued one-use ticket before audio relay."""
    manager = websocket.app.state.voice
    settings = websocket.app.state.settings
    if (
        settings.voice_provider != "native"
        or not isinstance(manager, GeminiVoiceManager)
        or websocket.headers.get("origin") not in settings.cors_origins
    ):
        await websocket.close(code=4403)
        return
    await websocket.accept()
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), 5)
        if len(raw) > 256:
            raise ValueError("Oversized ticket message")
        data = json.loads(raw)
        ticket = data.get("ticket")
        if not isinstance(ticket, str) or not 32 <= len(ticket) <= 128:
            raise ValueError("Invalid ticket")
        await manager.attach_browser(str(session_id), ticket, websocket)
    except (ValueError, TypeError, AttributeError, TimeoutError):
        await websocket.close(code=4401)
    except WebSocketDisconnect:
        pass


@router.post("/voice/{session_id}/heartbeat")
def heartbeat(session_id: UUID, user: User, request: Request) -> Record:
    """Keep calls alive only while the authenticated owning browser is active."""
    session = request.app.state.voice.owned(user["UserId"], str(session_id))
    session.heartbeat = monotonic()
    return {"state": session.state}


@router.delete("/voice/{session_id}", status_code=204)
async def end_voice(session_id: UUID, user: User, request: Request) -> Response:
    """Cancel pending generation and close sideband/upstream call resources."""
    await request.app.state.voice.stop(user["UserId"], str(session_id))
    return Response(status_code=204)
