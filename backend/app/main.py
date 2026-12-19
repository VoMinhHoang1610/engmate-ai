"""Application factory and ASGI entry point."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy.exc import DBAPIError, IntegrityError, NoSuchTableError

from app.api.chat_routes import router as chat_router
from app.api.learning_routes import router as learning_router
from app.api.oauth_routes import router as oauth_router
from app.api.pronunciation_routes import router as pronunciation_router
from app.api.routes import router
from app.api.shadowing_routes import router as shadowing_router
from app.api.speech_routes import router as speech_router
from app.api.vocabulary_routes import router as vocabulary_router
from app.api.voice_routes import router as voice_router
from app.core.admission import Admission
from app.core.config import Settings, get_settings
from app.core.request_limits import AuthLimiter, RequestLimits
from app.core.voice_timing import VoiceTimingMiddleware
from app.db.database import Database
from app.services.blaze_stt import BlazeSTTManager
from app.services.gemini_voice import GeminiVoiceManager
from app.services.oauth import OAuthService
from app.services.pronunciation import AttemptRegistry
from app.services.realtime import RealtimeManager
from app.services.shadowing_repository import ShadowingRepository
from app.services.speech import VoiceCatalogCache
from app.services.vocabulary_generation import (
    VocabularyGenerationService,
    VocabularyJobManager,
)


def create_app(
    settings: Settings | None = None,
    database: Database | None = None,
) -> FastAPI:
    """Create an isolated application for development and integration tests."""
    config = settings if settings is not None else get_settings()
    db = database if database is not None else Database(config)

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        """Release pools on shutdown; migrations remain an explicit operator action."""
        latency_logger = logging.getLogger("engmate.voice.latency")
        previous_level = latency_logger.level
        handler = logging.StreamHandler() if config.voice_timing_logs else None
        if handler is not None:
            handler.setFormatter(logging.Formatter("%(message)s"))
            latency_logger.addHandler(handler)
            latency_logger.setLevel(logging.INFO)
        shadowing_logger = logging.getLogger("engmate.shadowing")
        previous_shadowing_level = shadowing_logger.level
        shadowing_handler = logging.StreamHandler()
        shadowing_handler.setFormatter(logging.Formatter("INFO:     %(message)s"))
        shadowing_logger.addHandler(shadowing_handler)
        shadowing_logger.setLevel(logging.INFO)
        async with (
            httpx.AsyncClient(
                base_url="https://api.blaze.vn",
                timeout=30,
                follow_redirects=False,
                limits=httpx.Limits(
                    max_connections=32,
                    max_keepalive_connections=16,
                    keepalive_expiry=60,
                ),
            ) as speech_http,
            httpx.AsyncClient(
                timeout=httpx.Timeout(30, connect=10),
                follow_redirects=False,
                trust_env=False,
                limits=httpx.Limits(
                    max_connections=32,
                    max_keepalive_connections=16,
                    keepalive_expiry=60,
                ),
            ) as gemini_http,
        ):
            application.state.speech_http = speech_http
            application.state.gemini_http = gemini_http
            try:
                await run_in_threadpool(
                    application.state.vocabulary_generation.recover_stale_jobs
                )
            except (DBAPIError, HTTPException):
                # Readiness reports missing tables; startup must never install them.
                pass
            try:
                yield
            finally:
                try:
                    await application.state.voice.shutdown()
                finally:
                    try:
                        await application.state.vocabulary_jobs.shutdown()
                        await application.state.blaze_stt.shutdown()
                        await application.state.speech_admission.shutdown()
                        await application.state.chat_admission.shutdown()
                    finally:
                        application.state.speech_http = None
                        application.state.gemini_http = None
                        application.state.pronunciation_registry.close()
                        db.close()
                        if handler is not None:
                            latency_logger.removeHandler(handler)
                            latency_logger.setLevel(previous_level)
                            handler.close()
                        shadowing_logger.removeHandler(shadowing_handler)
                        shadowing_logger.setLevel(previous_shadowing_level)
                        shadowing_handler.close()

    application = FastAPI(title=config.app_name, version="0.2.0", lifespan=lifespan)
    application.state.settings = config
    application.state.pronunciation_registry = AttemptRegistry(config.pronunciation)
    application.state.shadowing_limiter = AuthLimiter(
        config.pronunciation.minute_limit * 2
    )
    application.state.shadowing_repository = ShadowingRepository(db)
    application.state.database = db
    application.state.chat_jobs = {}
    application.state.chat_admission = Admission(
        config.chat_max_jobs, config.chat_max_jobs_per_user
    )
    application.state.speech_admission = Admission(
        config.speech_max_jobs, config.speech_max_jobs_per_user
    )
    application.state.speech_catalog = VoiceCatalogCache()
    application.state.blaze_stt = BlazeSTTManager(config)
    application.state.speech_http = None
    application.state.gemini_http = None
    application.state.vocabulary_jobs = VocabularyJobManager(config)
    application.state.vocabulary_limiter = AuthLimiter(
        config.vocabulary_generations_per_minute
    )
    application.state.vocabulary_generation = VocabularyGenerationService(
        db,
        config,
        application.state.vocabulary_jobs,
        application.state.vocabulary_limiter,
    )
    application.state.voice = (
        GeminiVoiceManager(config, db)
        if config.voice_provider == "native" and config.llm_provider == "gemini"
        else RealtimeManager(config, db)
    )
    application.add_middleware(
        RequestLimits, auth_limit=config.auth_requests_per_minute
    )
    application.add_middleware(VoiceTimingMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=config.cors_origins,
        allow_methods=["GET", "POST", "PUT", "DELETE"],
        allow_headers=["Content-Type", "Authorization"],
    )
    application.include_router(router)
    application.include_router(chat_router)
    application.state.oauth = OAuthService(config)
    application.include_router(oauth_router)
    application.include_router(learning_router)
    application.include_router(speech_router)
    application.include_router(pronunciation_router)
    application.include_router(shadowing_router)
    application.include_router(voice_router)
    application.include_router(vocabulary_router)

    if config.static_frontend_dir is not None:
        static_root = config.static_frontend_dir.resolve()
        index_file = static_root / "index.html"
        if index_file.is_file():
            _mount_static_frontend(application, static_root, index_file)

    @application.exception_handler(RequestValidationError)
    async def validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        """Keep passwords, tokens and request bodies out of validation responses."""
        return JSONResponse(
            status_code=422,
            content={
                "detail": [
                    {key: error[key] for key in ("loc", "msg", "type")}
                    for error in exc.errors()
                ]
            },
        )

    @application.exception_handler(IntegrityError)
    async def integrity_error(request: Request, exc: IntegrityError) -> JSONResponse:
        """Translate SQL constraints without exposing statements or parameter values."""
        duplicate = (
            "2601" in str(exc.orig)
            or "2627" in str(exc.orig)
            or getattr(exc.orig, "args", (None,))[0] == 1062
        )
        return JSONResponse(
            status_code=409 if duplicate else 422,
            content={
                "detail": (
                    "Resource already exists."
                    if duplicate
                    else "Data violates a database constraint."
                )
            },
        )

    @application.exception_handler(DBAPIError)
    @application.exception_handler(NoSuchTableError)
    async def database_error(request: Request, exc: Exception) -> JSONResponse:
        """Expose an actionable but secret-free database availability error."""
        return JSONResponse(
            status_code=503,
            content={
                "detail": "Database unavailable; check connection and apply migrations."
            },
        )

    return application


_STATIC_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Permissions-Policy": "microphone=(self), camera=()",
}
_STATIC_MEDIA_TYPES = {
    ".wasm": "application/wasm",
    ".mjs": "text/javascript; charset=utf-8",
    ".onnx": "application/octet-stream",
}


def _mount_static_frontend(
    application: FastAPI, static_root: Path, index_file: Path
) -> None:
    """Serve the compiled SPA and Silero VAD assets for single-container deploys."""

    @application.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str) -> FileResponse:
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found.")
        if full_path:
            candidate = (static_root / full_path).resolve()
            if candidate.is_relative_to(static_root) and candidate.is_file():
                headers = dict(_STATIC_SECURITY_HEADERS)
                if full_path.startswith("assets/"):
                    headers["Cache-Control"] = "public, max-age=31536000, immutable"
                elif full_path.startswith("vad/"):
                    headers["Cache-Control"] = "public, max-age=86400"
                else:
                    headers["Cache-Control"] = "no-store"
                media_type = _STATIC_MEDIA_TYPES.get(candidate.suffix.lower())
                return FileResponse(
                    candidate,
                    media_type=media_type,
                    headers=headers,
                )
        headers = {**_STATIC_SECURITY_HEADERS, "Cache-Control": "no-store"}
        return FileResponse(index_file, headers=headers)


app = create_app()
