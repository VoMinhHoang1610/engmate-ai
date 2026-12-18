"""Authenticated P0/P1 Shadowing API: lessons, STT content-match scoring & progress."""

from __future__ import annotations

import io
import logging
import math
import wave
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool

from app.api.chat_routes import User
from app.core.config import Settings
from app.core.request_limits import AuthLimiter
from app.schemas.shadowing import (
    ShadowingLessonDetailOut,
    ShadowingLessonsResponse,
    ShadowingLessonSummaryOut,
    ShadowingMode,
    ShadowingProgressResponse,
    ShadowingScoreOut,
    ShadowingScoringMode,
    ShadowingSentenceOut,
)
from app.services.pronunciation_catalog import Catalog, ReadingLesson, Sentence, content
from app.services.shadowing_audio import (
    TOO_LITTLE_SPEECH_VI,
    analyze_and_prepare_audio,
    is_non_speech_hallucination,
)
from app.services.shadowing_repository import ShadowingRepository
from app.services.shadowing_scorer import normalize_tokens, score_shadowing_attempt
from app.services.speech import AUDIO_TYPES, SpeechService

logger = logging.getLogger("engmate.shadowing")
router = APIRouter(prefix="/api/shadowing", tags=["shadowing"])

MAX_SHADOWING_BYTES = 2 * 1024 * 1024  # 2 MiB (~65s PCM16 16kHz, well above 15s cap)
MIN_AUDIO_BYTES = 100
MAX_DURATION_MS = 15_000
MIN_DURATION_MS = 150


def _load_catalog() -> Catalog:
    try:
        catalog, _, _ = content()
        return catalog
    except (OSError, ValueError) as exc:
        raise HTTPException(
            503,
            "Danh mục bài luyện Shadowing tạm thời không khả dụng.",
        ) from exc


def _resolve_lessons(
    catalog: Catalog,
) -> list[tuple[str, ReadingLesson, list[Sentence]]]:
    resolved: list[tuple[str, ReadingLesson, list[Sentence]]] = []
    for group in catalog.sets:
        sent_map = {s.id: s for s in group.sentences}
        for lesson in group.lessons:
            sents = [sent_map[sid] for sid in lesson.sentence_ids if sid in sent_map]
            if sents:
                resolved.append((group.level, lesson, sents))
    return resolved


def _to_summary(
    level: str, lesson: ReadingLesson, sentences: list[Sentence]
) -> ShadowingLessonSummaryOut:
    return ShadowingLessonSummaryOut(
        id=lesson.id,
        order=lesson.order,
        level=level,
        topic_vi=lesson.topic_vi,
        title=lesson.title,
        title_vi=lesson.title_vi,
        focus_vi=lesson.focus_vi,
        sentence_count=len(sentences),
        youtube_id=lesson.youtube_id,
        youtube_title=lesson.youtube_title,
        youtube_channel=lesson.youtube_channel,
        youtube_start=lesson.youtube_start,
    )


def _measure_audio_duration_ms(
    audio: bytes, mime: str, client_duration_ms: int | None
) -> int:
    """Measure WAV duration accurately in RAM or validate non-WAV duration."""
    if mime in {"audio/wav", "audio/x-wav", "audio/wave"}:
        try:
            with wave.open(io.BytesIO(audio), "rb") as wav_file:
                rate = wav_file.getframerate()
                frames = wav_file.getnframes()
                channels = wav_file.getnchannels()
                width = wav_file.getsampwidth()
                if rate <= 0 or channels not in (1, 2) or width not in (1, 2, 4):
                    raise ValueError("Invalid WAV header")
                duration_ms = round((frames / rate) * 1000)
        except (wave.Error, ValueError, EOFError) as exc:
            raise HTTPException(
                422,
                "Định dạng file WAV không hợp lệ. Vui lòng thu âm lại.",
            ) from exc
    elif client_duration_ms is not None and client_duration_ms > 0:
        duration_ms = client_duration_ms
    else:
        # Fallback estimate (~16 KB/s compressed WebM/Ogg/MP3) bounded safely.
        duration_ms = max(500, min(MAX_DURATION_MS, round((len(audio) / 16000) * 1000)))

    if duration_ms < MIN_DURATION_MS:
        raise HTTPException(
            422,
            "Bản ghi âm quá ngắn hoặc chưa có tiếng nói. Hãy nói rõ rồi thử lại.",
        )
    if duration_ms > MAX_DURATION_MS:
        raise HTTPException(
            413,
            "Bản ghi âm vượt quá giới hạn 15 giây cho một câu. Hãy thu ngắn hơn.",
        )
    return duration_ms


@router.get("/lessons", response_model=ShadowingLessonsResponse)
async def list_lessons(
    user: User,
    request: Request,
    level: Annotated[str | None, Query(max_length=8)] = None,
    topic: Annotated[str | None, Query(max_length=80)] = None,
) -> ShadowingLessonsResponse:
    """List shadowing lessons with optional CEFR level (A1-C1) and topic filters."""
    cfg: Settings = request.app.state.settings
    catalog = _load_catalog()
    all_items = _resolve_lessons(catalog)
    levels: list[str] = [str(s.level) for s in catalog.sets]
    topics = sorted({lesson.topic_vi for _, lesson, _ in all_items})

    norm_level = level.strip().upper() if level and level.strip() else None
    norm_topic = topic.strip().casefold() if topic and topic.strip() else None

    filtered = [
        _to_summary(lvl, lesson, sents)
        for lvl, lesson, sents in all_items
        if (norm_level is None or lvl.upper() == norm_level)
        and (norm_topic is None or lesson.topic_vi.casefold() == norm_topic)
    ]
    return ShadowingLessonsResponse(
        label=catalog.label,
        pass_threshold=cfg.shadowing_pass_threshold,
        easy_threshold=cfg.shadowing_easy_threshold,
        strict_threshold=cfg.shadowing_strict_threshold,
        levels=levels,
        topics=topics,
        lessons=filtered,
    )


@router.get("/lessons/{lesson_id}", response_model=ShadowingLessonDetailOut)
async def get_lesson(
    lesson_id: str,
    user: User,
) -> ShadowingLessonDetailOut:
    """Return full timed sentences for one shadowing lesson."""
    catalog = _load_catalog()
    for lvl, lesson, sents in _resolve_lessons(catalog):
        if lesson.id == lesson_id:
            summary = _to_summary(lvl, lesson, sents)
            return ShadowingLessonDetailOut(
                **summary.model_dump(),
                sentences=[
                    ShadowingSentenceOut(
                        id=s.id,
                        index=s.index,
                        text=s.sentence,
                        start_ms=s.start_ms,
                        end_ms=s.end_ms,
                        translation_vi=s.translation_vi,
                    )
                    for s in sents
                ],
            )
    raise HTTPException(404, "Không tìm thấy bài luyện Shadowing yêu cầu.")


def _extract_proper_noun_hint(reference_text: str) -> str | None:
    """Extract non-initial capitalized proper nouns only (never pass full sentence!)."""
    words = reference_text.split()
    proper = [
        w.strip(".,?!;:\"'()[]")
        for idx, w in enumerate(words)
        if idx > 0 and w[:1].isupper() and len(w.strip(".,?!;:\"'()[]")) >= 2
    ]
    return ", ".join(dict.fromkeys(proper)) if proper else None


@router.post("/attempts", response_model=ShadowingScoreOut)
async def submit_attempt(
    request: Request,
    user: User,
    audio: Annotated[UploadFile, File()],
    sentence_id: Annotated[str, Form(min_length=1, max_length=80)],
    lesson_id: Annotated[str | None, Form(max_length=80)] = None,
    mode: Annotated[ShadowingMode, Form()] = "repeat",
    duration_ms: Annotated[int | None, Form(ge=0, le=60000)] = None,
    scoring_mode: Annotated[ShadowingScoringMode, Form()] = "standard",
    pass_threshold: Annotated[float | None, Form(ge=40.0, le=100.0)] = None,
    client_voiced_ms: Annotated[int | None, Form(ge=0, le=60000)] = None,
) -> ShadowingScoreOut:
    """Transcribe spoken audio via Blaze STT, score content match, and discard audio."""
    cfg: Settings = request.app.state.settings
    user_id = int(user["UserId"])
    limiter: AuthLimiter = request.app.state.shadowing_limiter
    if not limiter.allow(f"user:{user_id}"):
        raise HTTPException(
            429,
            "Bạn gửi yêu cầu chấm quá nhanh. Vui lòng chờ ít giây rồi thử lại.",
        )

    key = cfg.effective_shadowing_key
    if key is None or not key.get_secret_value():
        raise HTTPException(
            503,
            "Dịch vụ nhận dạng giọng nói chưa được cấu hình khóa API.",
        )

    catalog = _load_catalog()
    matched_lesson: ReadingLesson | None = None
    matched_sentences: list[Sentence] = []
    matched_sentence: Sentence | None = None
    for _, lesson, sents in _resolve_lessons(catalog):
        if lesson_id and lesson.id != lesson_id:
            continue
        for sent in sents:
            if sent.id == sentence_id:
                matched_lesson = lesson
                matched_sentences = sents
                matched_sentence = sent
                break
        if matched_sentence is not None:
            break

    if matched_lesson is None or matched_sentence is None:
        raise HTTPException(404, "Không tìm thấy câu luyện tương ứng trong bài học.")

    mime = (audio.content_type or "").split(";", 1)[0].strip().lower()
    if mime not in AUDIO_TYPES:
        raise HTTPException(
            422,
            "Trình duyệt gửi định dạng âm thanh chưa hỗ trợ (dùng WAV, WebM, MP3).",
        )

    raw_bytes = await audio.read(MAX_SHADOWING_BYTES + 1)
    try:
        if len(raw_bytes) > MAX_SHADOWING_BYTES:
            raise HTTPException(
                413,
                "Dung lượng bản ghi quá lớn (tối đa 2 MB). Hãy thu âm ngắn gọn hơn.",
            )
        if len(raw_bytes) < MIN_AUDIO_BYTES:
            raise HTTPException(
                422,
                "Bản ghi âm rỗng hoặc quá nhỏ. Hãy kiểm tra micro rồi thu lại.",
            )

        raw_ms = _measure_audio_duration_ms(raw_bytes, mime, duration_ms)
        # Double gate (client + server): reject takes with too little speech
        # before any STT call or DB write; the server re-checks the audio below.
        if (
            cfg.shadowing_vad_gate_enabled
            and client_voiced_ms is not None
            and client_voiced_ms < cfg.shadowing_min_voiced_ms
        ):
            raise HTTPException(422, TOO_LITTLE_SPEECH_VI)
        analysis = await run_in_threadpool(
            analyze_and_prepare_audio,
            raw_bytes,
            mime,
            raw_ms,
            vad_gate_enabled=cfg.shadowing_vad_gate_enabled,
            vad_trim_enabled=cfg.shadowing_vad_trim_enabled,
            denoise_mode=cfg.shadowing_denoise_mode,
            min_voiced_ms=cfg.shadowing_min_voiced_ms,
        )
        if analysis.status != "ok":
            default_reject = (
                "Chưa phát hiện giọng nói rõ ràng. Lượt này không tính điểm, "
                "hãy đọc lại."
            )
            raise HTTPException(422, analysis.reject_detail_vi or default_reject)

        learner_ms = analysis.duration_ms
        audio_seconds = max(1, math.ceil(learner_ms / 1000))
        context_prompt = (
            _extract_proper_noun_hint(matched_sentence.sentence)
            if cfg.shadowing_context_hint_enabled
            else None
        )

        shadow_cfg = cfg.model_copy(update={"blaze_api_key": key})
        speech = SpeechService(
            shadow_cfg,
            http_client=request.app.state.speech_http,
            catalog_cache=request.app.state.speech_catalog,
        )
        try:
            async with request.app.state.speech_admission.slot(user_id):
                stt_text, stt_confidence = await speech.transcribe_with_confidence(
                    analysis.prepared_bytes,
                    analysis.prepared_mime,
                    "en",
                    prompt=context_prompt,
                )
        except HTTPException as exc:
            # System/STT failures must NEVER be scored or stored as 0 accuracy.
            if exc.status_code == 504:
                raise HTTPException(
                    504,
                    "Hệ thống nhận dạng giọng nói quá thời gian chờ. Hãy bấm Thử lại.",
                ) from exc
            if exc.status_code in (429, 503):
                raise HTTPException(
                    503,
                    "Dịch vụ nhận dạng đang bận hoặc hết hạn mức. Hãy thử lại sau.",
                ) from exc
            if exc.status_code in (413, 422):
                raise HTTPException(
                    exc.status_code,
                    "Bản ghi âm chưa hợp lệ để nhận dạng. Hãy kiểm tra micro.",
                ) from exc
            raise HTTPException(
                502,
                "Lỗi kết nối dịch vụ nhận dạng. Lượt này không tính điểm, hãy thử lại.",
            ) from exc
    finally:
        # Default privacy guarantee: release raw audio bytes immediately after STT.
        raw_bytes = b""
        await audio.close()

    logger.info(
        "shadowing_stt_usage user_id=%d lesson_id=%s "
        "sentence_id=%s mode=%s audio_seconds=%d stt_calls=1",
        user_id,
        matched_lesson.id,
        matched_sentence.id,
        mode,
        audio_seconds,
    )

    ref_check_tokens = normalize_tokens(
        matched_sentence.sentence, equivalences=cfg.shadowing_equivalences_enabled
    )
    hyp_check_tokens = normalize_tokens(
        stt_text, equivalences=cfg.shadowing_equivalences_enabled
    )
    if cfg.shadowing_vad_gate_enabled and is_non_speech_hallucination(
        ref_check_tokens, hyp_check_tokens
    ):
        raise HTTPException(
            422,
            "Mình chưa nghe rõ câu bạn đọc (chỉ nhận được khoảng lặng hoặc tạp âm). "
            "Lượt này không tính điểm, bạn hãy bấm Đọc lại nhé.",
        )

    if (
        cfg.shadowing_confidence_gate_enabled
        and stt_confidence is not None
        and stt_confidence < 0.45
    ):
        raise HTTPException(
            422,
            "Độ tin cậy nhận dạng thấp do tạp âm xung quanh "
            "(chưa nghe rõ, không tính là sai). "
            "Bạn hãy nói gần micro hơn rồi đọc lại nhé.",
        )

    if pass_threshold is not None:
        effective_threshold = pass_threshold
    elif scoring_mode == "easy":
        effective_threshold = cfg.shadowing_easy_threshold
    elif scoring_mode == "strict":
        effective_threshold = cfg.shadowing_strict_threshold
    else:
        effective_threshold = cfg.shadowing_pass_threshold

    ref_duration_ms = max(500, matched_sentence.end_ms - matched_sentence.start_ms)
    scored = score_shadowing_attempt(
        lesson_id=matched_lesson.id,
        sentence_id=matched_sentence.id,
        mode=mode,
        reference_text=matched_sentence.sentence,
        transcript=stt_text,
        learner_duration_ms=learner_ms,
        reference_duration_ms=ref_duration_ms,
        pass_threshold=effective_threshold,
        scoring_mode=scoring_mode,
        equivalences_enabled=cfg.shadowing_equivalences_enabled,
        audio_warning_vi=analysis.warning_vi,
        snr_db=analysis.snr_db,
    )

    repo: ShadowingRepository = request.app.state.shadowing_repository
    persisted = await run_in_threadpool(
        repo.record_attempt,
        user_id=user_id,
        score=scored,
        sentence_index=matched_sentence.index,
        total_sentences=len(matched_sentences),
        audio_seconds=audio_seconds,
    )
    scored.persisted = persisted
    return scored


@router.get("/progress", response_model=ShadowingProgressResponse)
async def get_progress(
    request: Request,
    user: User,
) -> ShadowingProgressResponse:
    """Return owner-scoped P1 lesson progress, streak, speaking time and history."""
    cfg: Settings = request.app.state.settings
    repo: ShadowingRepository = request.app.state.shadowing_repository
    return await run_in_threadpool(
        repo.get_progress,
        user_id=int(user["UserId"]),
        pass_threshold=cfg.shadowing_pass_threshold,
    )
