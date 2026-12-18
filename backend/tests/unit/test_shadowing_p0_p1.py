"""Unit, integration & 24-case accuracy benchmark tests for P0/P1 Shadowing."""

from __future__ import annotations

import io
import logging
import wave
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import create_engine

from app.api.chat_routes import current_user
from app.core.config import Settings
from app.db.database import Database
from app.db.shadowing import metadata as shadowing_metadata
from app.main import create_app
from app.services.shadowing_repository import ShadowingRepository, compute_streak
from app.services.shadowing_scorer import normalize_tokens, score_shadowing_attempt

pytestmark = pytest.mark.anyio


def _wav_bytes(duration_ms: int = 2000, rate: int = 16000) -> bytes:
    import math

    frames = max(1, round((duration_ms / 1000) * rate))
    total_sec = frames / float(rate)
    pcm = bytearray(frames * 2)
    for idx in range(frames):
        t = idx / float(rate)
        # Brief ambient onset/offset + syllabic modulation so speech-band VAD passes
        if total_sec >= 0.6 and (t < 0.15 or t > total_sec - 0.15):
            val = 0
        else:
            env = math.sin(math.pi * 3.5 * t) ** 2
            val = round(
                env
                * 0.16
                * (
                    math.sin(2 * math.pi * 450 * t)
                    + 0.5 * math.sin(2 * math.pi * 900 * t)
                )
                * 32767
            )
        pcm[idx * 2 : idx * 2 + 2] = max(-32768, min(32767, val)).to_bytes(
            2, "little", signed=True
        )
    buf = io.BytesIO()
    with wave.open(buf, "wb") as writer:
        writer.setparams((1, 2, rate, frames, "NONE", "not compressed"))
        writer.writeframes(bytes(pcm))
    return buf.getvalue()


def test_prompt_canonical_example_contraction_and_missing_the() -> None:
    """'I'm going to the store' vs 'I am going to store' -> missing 'the', ~83%."""
    res = score_shadowing_attempt(
        lesson_id="L1",
        sentence_id="S1",
        mode="repeat",
        reference_text="I'm going to the store",
        transcript="I am going to store",
        learner_duration_ms=2400,
        reference_duration_ms=2400,
    )
    assert res.metric_label == "Độ khớp nội dung"
    assert res.correct_count == 5
    assert res.missing_count == 1
    assert res.extra_count == 0
    assert round(res.accuracy) == 83
    assert res.accuracy == 83.3
    assert res.passed is True
    missing = [w.expected for w in res.words if w.status == "missing"]
    assert missing == ["the"]


def test_normalization_numbers_contractions_empty_extra_and_repeats() -> None:
    """Cover empty transcript, extra words, repeated words, digits and contractions."""
    assert normalize_tokens("Wait 2 minutes, don't rush!") == [
        "wait",
        "two",
        "minutes",
        "do",
        "not",
        "rush",
    ]
    assert normalize_tokens("21st? No, 21 or twenty-one; cannot / can't!") == [
        "21st",
        "no",
        "twenty",
        "one",
        "or",
        "twenty",
        "one",
        "can",
        "not",
        "can",
        "not",
    ]

    # Empty transcript -> 0% accuracy, all missing, honest feedback.
    empty = score_shadowing_attempt(
        lesson_id="L1",
        sentence_id="S1",
        mode="repeat",
        reference_text="Please wait at the door.",
        transcript="   ...   ",
        learner_duration_ms=1500,
        reference_duration_ms=2500,
    )
    assert empty.accuracy == 0.0
    assert empty.passed is False
    assert empty.missing_count == 5
    assert empty.extra_count == 0
    assert "chưa nghe rõ" in empty.feedback_vi

    # Extra and repeated words -> reported separately without inflating accuracy > 100.
    extra = score_shadowing_attempt(
        lesson_id="L1",
        sentence_id="S1",
        mode="simultaneous",
        reference_text="Walk straight ahead for 2 blocks.",
        transcript="Um walk walk straight ahead for two blocks please",
        learner_duration_ms=4200,
        reference_duration_ms=2800,
    )
    assert extra.accuracy == 100.0
    assert extra.extra_count == 3
    assert extra.speed_ratio == 1.5
    assert "3 từ thừa" in extra.feedback_vi


ACCURACY_BENCHMARK_24: list[tuple[str, str, str, float, int]] = [
    # (category, reference, spoken_transcript, expected_accuracy, expected_extra)
    ("clear", "Good morning, how are you?", "Good morning how are you", 100.0, 0),
    ("clear", "I would like a cup of tea.", "I'd like a cup of tea", 100.0, 0),
    ("clear", "Please wait at the door.", "please wait at the door", 100.0, 0),
    (
        "clear",
        "The train leaves in 10 minutes.",
        "the train leaves in ten minutes",
        100.0,
        0,
    ),
    (
        "clear",
        "Let's start our English practice.",
        "let us start our english practice",
        100.0,
        0,
    ),
    ("clear", "We don't have 2 tickets.", "we do not have two tickets", 100.0, 0),
    ("noisy", "Turn left at the corner.", "uh turn left at the corner", 100.0, 1),
    (
        "noisy",
        "Please take notes during the meeting.",
        "please take notes the meeting",
        83.3,
        0,
    ),
    ("noisy", "Check in at reception.", "check in reception", 75.0, 0),
    ("noisy", "See you after lunch.", "see you after", 75.0, 0),
    ("noisy", "Take a seat by the window.", "um take seat by window", 66.7, 1),
    ("noisy", "Bring your notebook and blue pen.", "", 0.0, 0),
    ("vn_accent", "Please wait at the door.", "please way at the door", 80.0, 0),
    (
        "vn_accent",
        "Finishing small tasks reduces daily stress.",
        "finishing small task reduce daily stress",
        66.7,
        0,
    ),
    (
        "vn_accent",
        "Bright stars shine across clear skies.",
        "bright star shine across clear sky",
        66.7,
        0,
    ),
    (
        "vn_accent",
        "Thank you for your kindness.",
        "tank you for your kindness",
        80.0,
        0,
    ),
    (
        "vn_accent",
        "My sister lives near the park.",
        "my sister live near the park",
        83.3,
        0,
    ),
    (
        "vn_accent",
        "Three top priorities every morning.",
        "tree top priority every morning",
        60.0,
        0,
    ),
    ("deliberate_wrong", "I usually walk to school.", "I never drive to work", 40.0, 0),
    (
        "deliberate_wrong",
        "Hot ramen noodles taste wonderful today.",
        "cold pizza tastes terrible now",
        0.0,
        0,
    ),
    ("deliberate_wrong", "Can you help me with this bag?", "can you help", 42.9, 0),
    (
        "deliberate_wrong",
        "Simple visuals make complex insights memorable.",
        "simple visuals make things easy",
        50.0,
        0,
    ),
    (
        "deliberate_wrong",
        "We need a return ticket.",
        "we need a one way ticket please",
        80.0,
        2,
    ),
    (
        "deliberate_wrong",
        "Talk openly with trusted friends.",
        "talk talk openly with friends",
        80.0,
        1,
    ),
]


@pytest.mark.parametrize(
    ("category", "reference", "spoken", "expected_acc", "expected_extra"),
    ACCURACY_BENCHMARK_24,
)
def test_24_sample_human_vs_engine_accuracy_benchmark(
    category: str,
    reference: str,
    spoken: str,
    expected_acc: float,
    expected_extra: int,
) -> None:
    """Verify >=20 diverse benchmark samples match human word-match ground truth."""
    assert category in {"clear", "noisy", "vn_accent", "deliberate_wrong"}
    scored = score_shadowing_attempt(
        lesson_id="bench",
        sentence_id="s1",
        mode="repeat",
        reference_text=reference,
        transcript=spoken,
        learner_duration_ms=2500,
        reference_duration_ms=2500,
    )
    assert scored.accuracy == expected_acc
    assert scored.extra_count == expected_extra


def test_streak_calculation() -> None:
    """Consecutive practice days ending today or yesterday count toward streak."""
    today = date(2026, 12, 15)
    assert compute_streak(set(), today) == 0
    assert compute_streak({today - timedelta(days=2)}, today) == 0
    assert compute_streak({today, today - timedelta(days=1)}, today) == 2
    assert (
        compute_streak(
            {
                today - timedelta(days=1),
                today - timedelta(days=2),
                today - timedelta(days=3),
            },
            today,
        )
        == 3
    )


async def test_shadowing_api_lessons_scoring_progress_ownership_and_error_safety(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Exercise /api/shadowing endpoints with mocked STT, SQLite DB and owner checks."""
    dedicated_secret = "synthetic-dedicated-shadowing-key"
    cfg = Settings(
        blaze_api_key=SecretStr("other-general-key"),
        shadowing_api_key=SecretStr(dedicated_secret),
        shadowing_pass_threshold=80.0,
    )

    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
    )
    shadowing_metadata.create_all(engine)

    with engine.connect() as conn:
        db = Database(cfg, connection=conn)
        app = create_app(cfg, database=db)

        active_user = [101]
        app.dependency_overrides[current_user] = lambda: {"UserId": active_user[0]}

        stt_mode = ["ok"]
        seen_auth: list[str] = []

        def mock_stt(req: httpx.Request) -> httpx.Response:
            seen_auth.append(req.headers.get("Authorization", ""))
            assert req.url.path == "/v1/stt/execute"
            if stt_mode[0] == "fail_500":
                return httpx.Response(500, json={"error": "upstream down"})
            if stt_mode[0] == "timeout":
                raise httpx.ReadTimeout("timed out")
            return httpx.Response(
                200,
                json={"result": {"data": {"transcription": "Good morning how are"}}},
            )

        caplog.set_level(logging.INFO, logger="engmate.shadowing")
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

            # 1. List & filter lessons across A1-C1 and topics.
            all_res = await api.get("/api/shadowing/lessons")
            assert all_res.status_code == 200
            body = all_res.json()
            assert body["levels"] == ["A1", "A2", "B1", "B2", "C1"]
            assert len(body["lessons"]) == 50
            assert len(body["topics"]) >= 10

            c1_res = await api.get("/api/shadowing/lessons", params={"level": "C1"})
            assert c1_res.status_code == 200
            assert len(c1_res.json()["lessons"]) == 10

            detail = await api.get("/api/shadowing/lessons/a1-lesson-1")
            assert detail.status_code == 200
            sents = detail.json()["sentences"]
            assert len(sents) == 3
            assert sents[0]["id"] == "daily-1"
            assert sents[0]["end_ms"] > sents[0]["start_ms"]

            # 2. Submit attempt -> dedicated SHADOWING_API_KEY, 80% (4/5 words).
            wav_data = _wav_bytes(2200)
            scored_res = await api.post(
                "/api/shadowing/attempts",
                data={
                    "lesson_id": "a1-lesson-1",
                    "sentence_id": "daily-1",
                    "mode": "simultaneous",
                },
                files={"audio": ("take.wav", wav_data, "audio/wav")},
            )
            assert scored_res.status_code == 200
            scored = scored_res.json()
            assert seen_auth[-1] == f"Bearer {dedicated_secret}"
            assert scored["metric_label"] == "Độ khớp nội dung"
            assert scored["accuracy"] == 80.0
            assert scored["passed"] is True
            assert scored["missing_count"] == 1
            assert scored["persisted"] is True
            assert "shadowing_stt_usage" in caplog.text
            assert dedicated_secret not in caplog.text

            # 3. System/STT errors (500 / timeout) MUST NOT store a 0-score attempt!
            stt_mode[0] = "fail_500"
            err_res = await api.post(
                "/api/shadowing/attempts",
                data={"lesson_id": "a1-lesson-1", "sentence_id": "a1-1-b"},
                files={"audio": ("take.wav", wav_data, "audio/wav")},
            )
            assert err_res.status_code == 502
            assert "không tính điểm" in err_res.json()["detail"]

            stt_mode[0] = "timeout"
            to_res = await api.post(
                "/api/shadowing/attempts",
                data={"lesson_id": "a1-lesson-1", "sentence_id": "a1-1-b"},
                files={"audio": ("take.wav", wav_data, "audio/wav")},
            )
            assert to_res.status_code == 504

            # 4. Input validation: tiny/corrupt audio -> 422, >15s WAV -> 413.
            bad_res = await api.post(
                "/api/shadowing/attempts",
                data={"lesson_id": "a1-lesson-1", "sentence_id": "daily-1"},
                files={"audio": ("tiny.wav", b"123", "audio/wav")},
            )
            assert bad_res.status_code == 422

            long_res = await api.post(
                "/api/shadowing/attempts",
                data={"lesson_id": "a1-lesson-1", "sentence_id": "daily-1"},
                files={"audio": ("long.wav", _wav_bytes(16000), "audio/wav")},
            )
            assert long_res.status_code == 413

            # 5. Progress for User 101 reflects ONLY the 1 valid attempt (no 502/504).
            prog_101 = (await api.get("/api/shadowing/progress")).json()
            assert prog_101["available"] is True
            assert prog_101["total_attempts"] == 1
            assert prog_101["total_speaking_seconds"] == 3
            assert prog_101["streak_days"] == 1
            assert prog_101["frequent_missed_words"] == ["you"]
            lesson_prog = prog_101["lessons"][0]
            assert lesson_prog["lesson_id"] == "a1-lesson-1"
            assert (
                lesson_prog["last_sentence_index"] == 1
            )  # advanced after passing index 0!
            assert lesson_prog["best_scores"] == {"daily-1": 80.0}

            # 6. Strict ownership: User 202 sees zero data from User 101!
            active_user[0] = 202
            prog_202 = (await api.get("/api/shadowing/progress")).json()
            assert prog_202["total_attempts"] == 0
            assert prog_202["lessons"] == []
            assert prog_202["recent_attempts"] == []

    engine.dispose()


def test_repository_retains_highest_score_across_lower_retakes() -> None:
    """Retaking a sentence with a lower score must preserve the highest score."""
    cfg = Settings()
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
    )
    shadowing_metadata.create_all(engine)
    with engine.connect() as conn:
        repo = ShadowingRepository(Database(cfg, connection=conn))
        high = score_shadowing_attempt(
            lesson_id="a1-lesson-1",
            sentence_id="daily-1",
            mode="repeat",
            reference_text="Good morning, how are you?",
            transcript="Good morning how are you",
            learner_duration_ms=2000,
            reference_duration_ms=2000,
        )
        low = score_shadowing_attempt(
            lesson_id="a1-lesson-1",
            sentence_id="daily-1",
            mode="repeat",
            reference_text="Good morning, how are you?",
            transcript="Good morning",
            learner_duration_ms=1200,
            reference_duration_ms=2000,
        )
        now = datetime.now(UTC)
        assert repo.record_attempt(
            user_id=7,
            score=high,
            sentence_index=0,
            total_sentences=3,
            audio_seconds=2,
            now=now,
        )
        assert repo.record_attempt(
            user_id=7,
            score=low,
            sentence_index=0,
            total_sentences=3,
            audio_seconds=2,
            now=now + timedelta(seconds=10),
        )
        prog = repo.get_progress(user_id=7, pass_threshold=80.0, today=now.date())
        assert prog.total_attempts == 2
        assert prog.lessons[0].best_scores["daily-1"] == 100.0
    engine.dispose()
