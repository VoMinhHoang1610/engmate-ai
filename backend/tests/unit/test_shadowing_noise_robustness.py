"""Unit & API tests for Shadowing noise robustness, VAD gates and Easy/Strict."""

from __future__ import annotations

import io
import math
import random
import wave

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import create_engine

from app.api.chat_routes import current_user
from app.core.config import Settings
from app.db.database import Database
from app.db.shadowing import metadata as shadowing_metadata
from app.main import create_app
from app.services.shadowing_audio import (
    analyze_and_prepare_audio,
    encode_16k_mono_wav,
    is_non_speech_hallucination,
)
from app.services.shadowing_scorer import score_shadowing_attempt

pytestmark = pytest.mark.anyio
RATE = 16_000


def _make_speech_in_noise_wav(
    *,
    total_sec: float = 6.0,
    speech_start_sec: float | None = 0.5,
    speech_dur_sec: float = 1.8,
    speech_amp: float = 0.14,
    fan_amp: float = 0.0,
    room_chatter_amp: float = 0.0,
    clip: bool = False,
) -> bytes:
    rng = random.Random(20261215)
    n = int(total_sec * RATE)
    samples: list[int] = []
    s0 = int(speech_start_sec * RATE) if speech_start_sec is not None else -1
    s1 = s0 + int(speech_dur_sec * RATE) if s0 >= 0 else -1
    lp = 0.0

    for i in range(n):
        t = i / float(RATE)
        val = rng.uniform(-1.0, 1.0) * 0.0015
        if fan_amp > 0:
            lp = 0.88 * lp + 0.12 * rng.uniform(-1.0, 1.0)
            val += fan_amp * (
                0.6 * math.sin(2 * math.pi * 60 * t)
                + 0.3 * math.sin(2 * math.pi * 120 * t)
                + 1.4 * lp
            )
        if room_chatter_amp > 0:
            mod = 0.55 + 0.45 * (math.sin(math.pi * 3.8 * t) ** 2)
            val += (
                room_chatter_amp
                * mod
                * (
                    math.sin(2 * math.pi * 240 * t)
                    + 0.5 * math.sin(2 * math.pi * 480 * t)
                    + rng.uniform(-1.0, 1.0) * 0.25
                )
            )
        if s0 <= i < s1:
            st = (i - s0) / float(RATE)
            env = 0.28 + 0.72 * (math.sin(math.pi * 4.2 * st) ** 2)
            amp = 1.35 if clip else speech_amp
            val += (
                env
                * amp
                * (
                    math.sin(2 * math.pi * 420 * st)
                    + 0.55 * math.sin(2 * math.pi * 840 * st)
                    + 0.25 * math.sin(2 * math.pi * 1450 * st)
                )
            )
        samples.append(max(-32768, min(32767, int(round(val * 32767)))))
    return encode_16k_mono_wav(samples)


def test_backend_vad_rejects_silence_fan_and_distant_tv_noise() -> None:
    """Silence and pure background noise must be rejected before calling STT."""
    silence_wav = encode_16k_mono_wav([0] * (3 * RATE))
    res_sil = analyze_and_prepare_audio(silence_wav, "audio/wav", 3000)
    assert res_sil.status == "no_speech"
    assert res_sil.reject_detail_vi is not None

    fan_only_wav = _make_speech_in_noise_wav(speech_start_sec=None, fan_amp=0.028)
    res_fan = analyze_and_prepare_audio(fan_only_wav, "audio/wav", 6000)
    assert res_fan.status in {"no_speech", "unclear_noise"}

    tv_only_wav = _make_speech_in_noise_wav(
        speech_start_sec=None, room_chatter_amp=0.025
    )
    res_tv = analyze_and_prepare_audio(tv_only_wav, "audio/wav", 6000)
    assert res_tv.status in {"no_speech", "unclear_noise"}


def test_backend_vad_trims_trailing_noise_and_detects_clipping() -> None:
    """Foreground speech in a 6s noisy buffer is trimmed and flags clipping."""
    noisy_speech = _make_speech_in_noise_wav(
        total_sec=6.0, speech_start_sec=0.5, speech_dur_sec=1.8, fan_amp=0.022
    )
    res = analyze_and_prepare_audio(noisy_speech, "audio/wav", 6000)
    assert res.status == "ok"
    # Trimmed from 6000 ms down to ~2300 ms (1800ms speech + head/tail pad)
    assert 1800 <= res.duration_ms <= 2800
    with wave.open(io.BytesIO(res.prepared_bytes), "rb") as wf:
        assert wf.getframerate() == 16000
        assert wf.getnchannels() == 1

    clipped_speech = _make_speech_in_noise_wav(
        total_sec=2.5, speech_start_sec=0.3, speech_dur_sec=1.5, clip=True
    )
    res_clip = analyze_and_prepare_audio(clipped_speech, "audio/wav", 2500)
    assert res_clip.status == "ok"
    assert res_clip.clip_ratio >= 0.01
    assert res_clip.warning_vi is not None
    assert "clipping" in res_clip.warning_vi


def test_true_equivalences_vs_strict_near_homophone_rejection() -> None:
    """UK/US spellings & ordinals match 100%, while near-homophones are rejected."""
    ref_uk = (
        "Mr. Brown will organise the 1st theatre programme "
        "and favourite colour e-mail."
    )
    hyp_us = (
        "Mister Brown will organize the first theater program "
        "and favorite color email"
    )
    uk_us = score_shadowing_attempt(
        lesson_id="l1",
        sentence_id="s1",
        mode="repeat",
        reference_text=ref_uk,
        transcript=hyp_us,
        learner_duration_ms=3500,
        reference_duration_ms=3500,
    )
    assert uk_us.accuracy == 100.0
    assert uk_us.substituted_count == 0
    assert uk_us.missing_count == 0

    # Near-homophones MUST NEVER be accepted as correct
    for ref, wrong_spoken in [
        ("The ship left early.", "The sheep left early."),
        ("Three trees grew here.", "Tree trees grew here."),
        ("I walk every morning.", "I work every morning."),
        ("Please think carefully.", "Please sink carefully."),
        ("Wait thirty minutes.", "Wait thirteen minutes."),
    ]:
        bad = score_shadowing_attempt(
            lesson_id="l1",
            sentence_id="s1",
            mode="repeat",
            reference_text=ref,
            transcript=wrong_spoken,
            learner_duration_ms=2000,
            reference_duration_ms=2000,
        )
        assert (
            bad.substituted_count == 1
        ), f"Must reject near-homophone: {ref} vs {wrong_spoken}"
        assert bad.accuracy < 100.0


def test_easy_vs_strict_scoring_modes_and_non_speech_hallucinations() -> None:
    """Easy mode strips hesitation fillers; Strict mode rejects extra words."""
    ref = "Can we reschedule our call tomorrow?"
    hyp = "Um can we reschedule our call tomorrow"

    easy = score_shadowing_attempt(
        lesson_id="l1",
        sentence_id="s1",
        mode="repeat",
        reference_text=ref,
        transcript=hyp,
        learner_duration_ms=2400,
        reference_duration_ms=2400,
        pass_threshold=75.0,
        scoring_mode="easy",
    )
    assert easy.accuracy == 100.0
    assert easy.extra_count == 0
    assert easy.passed is True

    strict = score_shadowing_attempt(
        lesson_id="l1",
        sentence_id="s1",
        mode="repeat",
        reference_text=ref,
        transcript=hyp,
        learner_duration_ms=2400,
        reference_duration_ms=2400,
        pass_threshold=90.0,
        scoring_mode="strict",
    )
    assert strict.accuracy == 100.0
    assert strict.extra_count == 1
    assert strict.passed is False
    assert "Nghiêm ngặt" in strict.feedback_vi

    assert is_non_speech_hallucination(["good", "morning"], []) is True
    assert is_non_speech_hallucination(["good", "morning"], ["mm", "hmm"]) is True
    assert is_non_speech_hallucination(["good", "morning"], ["good"]) is False


async def test_api_never_scores_silence_noise_or_low_confidence_as_zero() -> None:
    """API rejects silent, pure-noise and low-confidence clips with 422."""
    cfg = Settings(
        shadowing_api_key=SecretStr("synthetic-noise-test-key"),
    )
    engine = create_engine(
        "sqlite:///:memory:", connect_args={"check_same_thread": False}
    )
    shadowing_metadata.create_all(engine)

    stt_calls = 0
    mock_payload: dict[str, object] = {
        "transcription": "Good morning, how are you?",
    }

    def mock_stt(_: httpx.Request) -> httpx.Response:
        nonlocal stt_calls
        stt_calls += 1
        return httpx.Response(200, json={"result": {"data": mock_payload}})

    with engine.connect() as conn:
        db = Database(cfg, connection=conn)
        app = create_app(cfg, database=db)
        app.dependency_overrides[current_user] = lambda: {"UserId": 505}

        async with (
            httpx.AsyncClient(
                base_url="https://api.blaze.vn",
                transport=httpx.MockTransport(mock_stt),
            ) as stt_http,
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app), base_url="http://local"
            ) as api,
        ):
            app.state.speech_http = stt_http

            # 1. Pure silence WAV -> blocked BEFORE STT (0 STT calls, 422)
            sil_wav = encode_16k_mono_wav([0] * (2 * RATE))
            r_sil = await api.post(
                "/api/shadowing/attempts",
                data={"lesson_id": "a1-lesson-1", "sentence_id": "daily-1"},
                files={"audio": ("sil.wav", sil_wav, "audio/wav")},
            )
            assert r_sil.status_code == 422
            assert stt_calls == 0

            # 2. Pure fan noise WAV -> blocked BEFORE STT (0 STT calls, 422)
            fan_wav = _make_speech_in_noise_wav(speech_start_sec=None, fan_amp=0.028)
            r_fan = await api.post(
                "/api/shadowing/attempts",
                data={"lesson_id": "a1-lesson-1", "sentence_id": "daily-1"},
                files={"audio": ("fan.wav", fan_wav, "audio/wav")},
            )
            assert r_fan.status_code == 422
            assert stt_calls == 0

            # 3. Low STT confidence -> 422 "chưa nghe rõ", 0 DB rows
            speech_wav = _make_speech_in_noise_wav(total_sec=3.0)
            mock_payload = {"transcription": "Good morning", "confidence": 0.30}
            r_low = await api.post(
                "/api/shadowing/attempts",
                data={"lesson_id": "a1-lesson-1", "sentence_id": "daily-1"},
                files={"audio": ("low.wav", speech_wav, "audio/wav")},
            )
            assert r_low.status_code == 422
            assert "chưa nghe rõ" in r_low.json()["detail"].lower()
            assert stt_calls == 1

            # Verify ZERO attempts were persisted from silence/noise/low confidence
            prog = (await api.get("/api/shadowing/progress")).json()
            assert prog["total_attempts"] == 0

            # 4. Valid foreground speech in Strict mode -> 200 OK & persisted
            mock_payload = {
                "transcription": "Good morning, how are you?",
                "confidence": 0.94,
            }
            r_ok = await api.post(
                "/api/shadowing/attempts",
                data={
                    "lesson_id": "a1-lesson-1",
                    "sentence_id": "daily-1",
                    "scoring_mode": "strict",
                    "pass_threshold": "92",
                },
                files={"audio": ("ok.wav", speech_wav, "audio/wav")},
            )
            assert r_ok.status_code == 200
            body = r_ok.json()
            assert body["accuracy"] == 100.0
            assert body["scoring_mode"] == "strict"
            assert body["pass_threshold"] == 92.0
            assert body["passed"] is True

    engine.dispose()


def test_backend_min_voiced_gate_rejects_too_short_speech() -> None:
    """A 200 ms blip is rejected as too little speech; a full phrase passes."""
    blip = _make_speech_in_noise_wav(
        total_sec=2.0, speech_start_sec=0.5, speech_dur_sec=0.2
    )
    res_blip = analyze_and_prepare_audio(blip, "audio/wav", 2000, min_voiced_ms=300)
    assert res_blip.status == "no_speech"
    assert res_blip.prepared_bytes == b""

    phrase = _make_speech_in_noise_wav(total_sec=3.0)
    res_ok = analyze_and_prepare_audio(phrase, "audio/wav", 3000, min_voiced_ms=300)
    assert res_ok.status == "ok"


async def test_api_rejects_client_reported_short_speech_before_stt() -> None:
    """client_voiced_ms below SHADOWING_MIN_VOICED_MS → 422, no STT, no DB row."""
    cfg = Settings(shadowing_api_key=SecretStr("synthetic-noise-test-key"))
    engine = create_engine(
        "sqlite:///:memory:", connect_args={"check_same_thread": False}
    )
    shadowing_metadata.create_all(engine)
    stt_calls = 0

    def mock_stt(_: httpx.Request) -> httpx.Response:
        nonlocal stt_calls
        stt_calls += 1
        return httpx.Response(
            200, json={"result": {"data": {"transcription": "Good morning"}}}
        )

    with engine.connect() as conn:
        db = Database(cfg, connection=conn)
        app = create_app(cfg, database=db)
        app.dependency_overrides[current_user] = lambda: {"UserId": 506}
        async with (
            httpx.AsyncClient(
                base_url="https://api.blaze.vn",
                transport=httpx.MockTransport(mock_stt),
            ) as stt_http,
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app), base_url="http://local"
            ) as api,
        ):
            app.state.speech_http = stt_http
            speech_wav = _make_speech_in_noise_wav(total_sec=3.0)
            r = await api.post(
                "/api/shadowing/attempts",
                data={
                    "lesson_id": "a1-lesson-1",
                    "sentence_id": "daily-1",
                    "client_voiced_ms": "120",
                },
                files={"audio": ("short.wav", speech_wav, "audio/wav")},
            )
            assert r.status_code == 422
            assert "không tính điểm" in r.json()["detail"]
            assert stt_calls == 0
            prog = (await api.get("/api/shadowing/progress")).json()
            assert prog["total_attempts"] == 0
