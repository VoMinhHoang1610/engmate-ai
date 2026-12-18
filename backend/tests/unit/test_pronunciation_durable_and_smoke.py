"""Offline tests for durable SQLite pronunciation usage counters and smoke runner."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import json
import sqlite3
import sys
import wave
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import SecretStr

from app.core.pronunciation import PronunciationSettings
from app.schemas.pronunciation import PracticeResult
from app.services.pronunciation import AttemptRegistry
from app.services.pronunciation_catalog import content
from app.services.pronunciation_provider import PracticeError, assess, decode
from app.services.pronunciation_usage import RETENTION_DAYS, SqliteUsageStore

pytestmark = pytest.mark.anyio


def _load_smoke_module() -> Any:
    script = Path(__file__).resolve().parents[3] / "scripts" / "smoke_pronunciation.py"
    spec = importlib.util.spec_from_file_location("smoke_pronunciation", script)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["smoke_pronunciation"] = module
    spec.loader.exec_module(module)
    return module


def _pcm(frames: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as writer:
        writer.setparams((1, 2, 16000, frames, "NONE", "unused"))
        writer.writeframes(bytes(frames * 2))
    return buf.getvalue()


def _settings(db_path: Path, **overrides: Any) -> PronunciationSettings:
    base: dict[str, Any] = {
        "enabled": True,
        "contract_confirmed": True,
        "method": "POST",
        "encoding": "multipart",
        "url": "https://fake.invalid",
        "path": "/mock-score",
        "usage_db_path": str(db_path),
    }
    base.update(overrides)
    return PronunciationSettings(**base)


def _scored_payload(audio_seconds: int = 1) -> dict[str, Any]:
    return {
        "ok": True,
        "retake": False,
        "model": "blaze-pronunciation-1",
        "language": "en-GB",
        "recognized_phones": "ə",
        "score": 82.5,
        "words": [
            {
                "text": "hello",
                "score": 82.5,
                "phones": [
                    {
                        "phone": "ə",
                        "score": 82.5,
                        "deleted": False,
                        "start_ms": 0,
                        "end_ms": 100,
                    }
                ],
            }
        ],
        "feedback": ["Clear vowel sound."],
        "usage": {"audio_seconds": audio_seconds},
    }


async def test_durable_usage_persists_across_restart_and_schema_is_minimal(
    tmp_path: Path,
) -> None:
    """Daily attempts and seconds survive restart; SQLite stores only counts."""
    db_path = tmp_path / "nested" / "usage.sqlite3"
    now = [86400.0 * 20000 + 100.0]
    cfg = _settings(db_path, daily_attempts=2, daily_seconds=3, process_seconds=4)

    async def scored_2s() -> PracticeResult:
        return PracticeResult(status="scored", audio_seconds=2)

    reg1 = AttemptRegistry(cfg, clock=lambda: now[0], monotonic=lambda: now[0])
    try:
        id1 = reg1.create(10, ("ref", "c1"))
        await reg1.submit(id1, 10, _pcm(32000), scored_2s)
        assert reg1.day.seconds == 2
        assert reg1.day.users[10].attempts == 1
        assert reg1.day.users[10].seconds == 2
    finally:
        reg1.close()

    # Simulate process restart with a brand-new AttemptRegistry on the same DB.
    reg2 = AttemptRegistry(cfg, clock=lambda: now[0], monotonic=lambda: now[0])
    try:
        # User 10 already spent 2s; another 2s exceeds daily_seconds=3.
        with pytest.raises(PracticeError, match="daily_seconds"):
            await reg2.submit(
                reg2.create(10, ("ref", "c2")), 10, _pcm(32000), scored_2s
            )

        # User 10 can spend 1s (hits daily_attempts=2 and daily_seconds=3).
        async def scored_1s() -> PracticeResult:
            return PracticeResult(status="scored", audio_seconds=1)

        await reg2.submit(reg2.create(10, ("ref", "c2")), 10, _pcm(16000), scored_1s)
        with pytest.raises(PracticeError, match="daily_attempts"):
            await reg2.submit(
                reg2.create(10, ("ref", "c3")), 10, _pcm(16000), scored_1s
            )

        # Process total is now 3s; user 20 asking for 2s exceeds process_seconds=4.
        with pytest.raises(PracticeError, match="service_budget"):
            await reg2.submit(
                reg2.create(20, ("ref", "c1")), 20, _pcm(32000), scored_2s
            )
    finally:
        reg2.close()

    # Verify SQLite schema holds ONLY count columns (no audio, scores, IPA, text).
    conn = sqlite3.connect(str(db_path))
    try:
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        assert tables == {
            "pronunciation_daily_user",
            "pronunciation_daily_process",
            "pronunciation_total_credits",
        }
        user_cols = [
            row[1]
            for row in conn.execute(
                "PRAGMA table_info(pronunciation_daily_user)"
            ).fetchall()
        ]
        proc_cols = [
            row[1]
            for row in conn.execute(
                "PRAGMA table_info(pronunciation_daily_process)"
            ).fetchall()
        ]
        credit_cols = [
            row[1]
            for row in conn.execute(
                "PRAGMA table_info(pronunciation_total_credits)"
            ).fetchall()
        ]
        assert user_cols == ["day_number", "user_id", "attempts", "seconds"]
        assert proc_cols == ["day_number", "seconds"]
        assert credit_cols == ["scope", "credits"]
    finally:
        conn.close()


async def test_durable_usage_retains_uncertain_and_refunds_retake_and_prunes_old_days(
    tmp_path: Path,
) -> None:
    """Uncertain failures keep reserved seconds; retakes refund; old days prune."""
    db_path = tmp_path / "usage.sqlite3"
    day0 = 20000
    now = [86400.0 * day0 + 50.0]
    cfg = _settings(db_path, daily_attempts=5, daily_seconds=10, process_seconds=10)

    reg = AttemptRegistry(cfg, clock=lambda: now[0], monotonic=lambda: now[0])
    try:
        # Retake refunds both attempts and seconds.
        async def retake() -> PracticeResult:
            return PracticeResult(status="retake", message="Try again")

        await reg.submit(reg.create(1, ("r", "c")), 1, _pcm(32000), retake)
        assert reg.day.seconds == 0 and not reg.day.users

        # Uncertain provider failure retains worst-case 2s reservation.
        async def uncertain_fail() -> PracticeResult:
            raise PracticeError("provider_failure", uncertain=True)

        with pytest.raises(PracticeError, match="provider_failure"):
            await reg.submit(reg.create(1, ("r", "c")), 1, _pcm(32000), uncertain_fail)
        assert reg.day.seconds == 2
        assert reg.day.users[1].attempts == 0
        assert reg.day.users[1].seconds == 2

        # Cancellation mid-dispatch also retains worst-case reservation.
        started = asyncio.Event()

        async def hang() -> PracticeResult:
            started.set()
            await asyncio.Event().wait()
            return PracticeResult(status="scored", audio_seconds=1)

        task = asyncio.create_task(
            reg.submit(reg.create(2, ("r", "c")), 2, _pcm(16000), hang)
        )
        await started.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert reg.day.seconds == 3
    finally:
        reg.close()

    # Advance past RETENTION_DAYS + 1 and verify old rows are pruned on next reserve.
    now[0] = 86400.0 * (day0 + RETENTION_DAYS + 2) + 10.0
    reg2 = AttemptRegistry(cfg, clock=lambda: now[0], monotonic=lambda: now[0])
    try:

        async def scored_1s() -> PracticeResult:
            return PracticeResult(status="scored", audio_seconds=1)

        await reg2.submit(reg2.create(3, ("r", "c")), 3, _pcm(16000), scored_1s)
        assert reg2.day.seconds == 1
        store = reg2.usage
        assert isinstance(store, SqliteUsageStore)
        assert store.snapshot(day0).seconds == 0
    finally:
        reg2.close()


def test_ready_rejects_missing_or_ephemeral_usage_db_path() -> None:
    """ready() requires a concrete non-memory SQLite path."""
    key = SecretStr("test-key")
    base = PronunciationSettings(
        enabled=True,
        contract_confirmed=True,
        method="POST",
        encoding="multipart",
        url="https://fake.invalid",
        path="/mock-score",
        usage_db_path="data/pronunciation-usage.sqlite3",
    )
    assert base.ready(key)
    for bad_path in ("", "   ", ":memory:", "bad\x00path.sqlite3"):
        assert not base.model_copy(update={"usage_db_path": bad_path}).ready(key)


async def test_smoke_preflight_dry_run_and_budget_guards(tmp_path: Path) -> None:
    """Smoke runner validates all WAVs and budget caps before any call is sent."""
    smoke = _load_smoke_module()
    wav1 = tmp_path / "s1.wav"
    wav2 = tmp_path / "s2.wav"
    wav1.write_bytes(_pcm(16000))  # 1s
    wav2.write_bytes(_pcm(32000))  # 2s
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps(
            {
                "samples": [
                    {"id": "s1", "audio_path": "s1.wav", "reference_text": "hello"},
                    {"id": "s2", "audio_path": "s2.wav", "reference_text": "world"},
                ]
            }
        ),
        encoding="utf-8",
    )
    cfg = _settings(tmp_path / "usage.sqlite3")

    # Dry run succeeds with 0 dispatched calls and accurate totals.
    summary = await smoke.run_smoke(
        manifest_path=manifest,
        settings=cfg,
        api_key=None,
        max_calls=2,
        max_seconds=3,
        unit_price_per_second=0.01,
        max_budget=0.03,
        dry_run=True,
        confirm_paid_calls=False,
    )
    assert summary.dry_run is True
    assert summary.total_samples == 2
    assert summary.total_rounded_seconds == 3
    assert summary.worst_case_cost == 0.03
    assert summary.dispatched_calls == 0

    # Refuses live run without --confirm-paid-calls.
    with pytest.raises(smoke.SmokeValidationError, match="confirm-paid-calls"):
        await smoke.run_smoke(
            manifest_path=manifest,
            settings=cfg,
            api_key=SecretStr("key"),
            max_calls=2,
            max_seconds=3,
            unit_price_per_second=0.01,
            max_budget=0.03,
            dry_run=False,
            confirm_paid_calls=False,
        )

    # Exceeding max_calls, max_seconds or max_budget fails before dispatch.
    with pytest.raises(smoke.SmokeValidationError, match="max-calls"):
        await smoke.run_smoke(
            manifest_path=manifest,
            settings=cfg,
            api_key=SecretStr("key"),
            max_calls=1,
            max_seconds=3,
            unit_price_per_second=0.01,
            max_budget=0.03,
            dry_run=True,
            confirm_paid_calls=False,
        )
    with pytest.raises(smoke.SmokeValidationError, match="max-seconds"):
        await smoke.run_smoke(
            manifest_path=manifest,
            settings=cfg,
            api_key=SecretStr("key"),
            max_calls=2,
            max_seconds=2,
            unit_price_per_second=0.01,
            max_budget=0.03,
            dry_run=True,
            confirm_paid_calls=False,
        )
    with pytest.raises(smoke.SmokeValidationError, match="max-budget"):
        await smoke.run_smoke(
            manifest_path=manifest,
            settings=cfg,
            api_key=SecretStr("key"),
            max_calls=2,
            max_seconds=3,
            unit_price_per_second=0.01,
            max_budget=0.02,
            dry_run=True,
            confirm_paid_calls=False,
        )

    # Invalid WAV rejects the entire run preflight.
    wav2.write_bytes(b"not-a-wav")
    with pytest.raises(smoke.SmokeValidationError, match="WAV validation"):
        await smoke.run_smoke(
            manifest_path=manifest,
            settings=cfg,
            api_key=SecretStr("key"),
            max_calls=2,
            max_seconds=3,
            unit_price_per_second=0.01,
            max_budget=0.03,
            dry_run=True,
            confirm_paid_calls=False,
        )


async def test_smoke_live_mock_transport_reconciles_and_halts_on_uncertain(
    tmp_path: Path,
) -> None:
    """Reconcile scored/retake/400 costs; halt immediately on uncertain 500."""
    smoke = _load_smoke_module()
    for name in ("s1.wav", "s2.wav", "s3.wav", "s4.wav"):
        (tmp_path / name).write_bytes(_pcm(32000))  # 2s each
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps(
            [
                {"id": "s1", "audio_path": "s1.wav", "reference_text": "one"},
                {"id": "s2", "audio_path": "s2.wav", "reference_text": "two"},
                {"id": "s3", "audio_path": "s3.wav", "reference_text": "three"},
                {"id": "s4", "audio_path": "s4.wav", "reference_text": "four"},
            ]
        ),
        encoding="utf-8",
    )
    cfg = _settings(tmp_path / "usage.sqlite3")
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            # Billed 1s instead of 2s worst-case.
            return httpx.Response(200, json=_scored_payload(audio_seconds=1))
        if calls == 2:
            # Confirmed 400 -> refunded.
            return httpx.Response(400, json={"error": "bad"})
        if calls == 3:
            # Uncertain 500 -> keeps 2s worst-case and aborts immediately (no s4).
            return httpx.Response(500, json={"error": "boom"})
        raise AssertionError("Must not dispatch s4 after uncertain error")

    summary = await smoke.run_smoke(
        manifest_path=manifest,
        settings=cfg,
        api_key=SecretStr("synthetic-key"),
        max_calls=4,
        max_seconds=8,
        unit_price_per_second=0.01,
        max_budget=0.08,
        dry_run=False,
        confirm_paid_calls=True,
        transport=httpx.MockTransport(handler),
    )
    assert calls == 3
    assert summary.dispatched_calls == 3
    assert summary.aborted_uncertain is True
    # s1 billed 1s (0.01) + s2 refunded (0.00) + s3 uncertain kept worst-case 2s (0.02)
    assert summary.committed_cost == 0.03
    assert [item.status for item in summary.items] == ["scored", "error", "error"]
    assert summary.items[1].error_code == "scoring_input_rejected"
    assert summary.items[1].uncertain is False
    assert summary.items[2].error_code == "provider_failure"
    assert summary.items[2].uncertain is True


async def test_cumulative_1000_credit_cap_persists_across_days_and_restarts(
    tmp_path: Path,
) -> None:
    """Enforce default 1000-credit hard ceiling across UTC day rollovers & restarts."""
    assert PronunciationSettings().credit_limit == 1000
    assert PronunciationSettings().credits_per_second == 1

    db_path = tmp_path / "credits.sqlite3"
    day0 = 20000
    now = [86400.0 * day0 + 10.0]
    # 500 credits/second so 2s = 1000 credits exactly (tests the 1000 ceiling fast).
    cfg = _settings(
        db_path,
        credit_limit=1000,
        credits_per_second=500,
        daily_attempts=10,
        daily_seconds=30,
        process_seconds=60,
    )

    async def scored_1s() -> PracticeResult:
        return PracticeResult(status="scored", audio_seconds=1)

    async def retake() -> PracticeResult:
        return PracticeResult(status="retake", message="Try again")

    reg1 = AttemptRegistry(cfg, clock=lambda: now[0], monotonic=lambda: now[0])
    try:
        assert reg1.remaining_credits() == 1000
        # 1s scored consumes 500 credits.
        await reg1.submit(reg1.create(1, ("r", "c1")), 1, _pcm(16000), scored_1s)
        assert reg1.remaining_credits() == 500
        # Retake refunds its reserved 500 credits.
        await reg1.submit(reg1.create(1, ("r", "c2")), 1, _pcm(16000), retake)
        assert reg1.remaining_credits() == 500
        # Next 2s recording needs 1000 credits -> exceeds remaining 500 -> blocked.
        with pytest.raises(PracticeError) as exc_info:
            await reg1.submit(reg1.create(1, ("r", "c3")), 1, _pcm(32000), scored_1s)
        assert exc_info.value.code == "credit_limit_exhausted"
        assert exc_info.value.status_code == 429
        assert "Retry-After" not in (exc_info.value.headers or {})
    finally:
        reg1.close()

    # Roll forward 30 UTC days and restart process: 500 credits used must persist!
    now[0] = 86400.0 * (day0 + 30) + 10.0
    reg2 = AttemptRegistry(cfg, clock=lambda: now[0], monotonic=lambda: now[0])
    try:
        assert reg2.remaining_credits() == 500

        # Spend the final 500 credits via provider-reported usage.credits.
        async def scored_provider_credits() -> PracticeResult:
            return PracticeResult(status="scored", audio_seconds=1, credits_used=500)

        await reg2.submit(
            reg2.create(2, ("r", "c4")), 2, _pcm(16000), scored_provider_credits
        )
        assert reg2.remaining_credits() == 0
        # Even 1s (500 credits) is now permanently blocked until limit is raised.
        with pytest.raises(PracticeError, match="credit_limit_exhausted"):
            await reg2.submit(reg2.create(2, ("r", "c5")), 2, _pcm(16000), scored_1s)
    finally:
        reg2.close()


async def test_smoke_rejects_manifest_exceeding_max_credits(tmp_path: Path) -> None:
    """Smoke preflight rejects manifests whose worst-case credits exceed max_credits."""
    smoke = _load_smoke_module()
    (tmp_path / "s1.wav").write_bytes(_pcm(32000))  # 2s
    manifest = tmp_path / "manifest.json"
    manifest.write_text(
        json.dumps([{"id": "s1", "audio_path": "s1.wav", "reference_text": "hi"}]),
        encoding="utf-8",
    )
    cfg = _settings(tmp_path / "usage.sqlite3", credits_per_second=600)
    with pytest.raises(smoke.SmokeValidationError, match="max-credits"):
        await smoke.run_smoke(
            manifest_path=manifest,
            settings=cfg,
            api_key=None,
            max_calls=1,
            max_seconds=2,
            unit_price_per_second=0.01,
            max_budget=1.0,
            max_credits=1000,
            dry_run=True,
            confirm_paid_calls=False,
        )


async def test_real_blaze_response_tolerance_and_expanded_ipa_tips(
    tmp_path: Path,
) -> None:
    """Accept null deleted-phone timestamps, float usage, >3 feedback & 422 errors."""
    content.cache_clear()
    _, tips, _ = content()
    assert len(tips.tips) >= 40

    raw = {
        "ok": True,
        "retake": False,
        "score": 76.4,
        "model": "blaze-pronunciation-1",
        "language": "en-US",
        "recognized_phones": "w eɪ",
        "feedback": ["Tip 1", "Tip 2", "Tip 3", "Tip 4"],
        "words": [
            {
                "text": "wait",
                "score": 68.0,
                "phones": [
                    {
                        "phone": "w",
                        "score": 95.0,
                        "deleted": False,
                        "start_ms": 20,
                        "end_ms": 60,
                    },
                    {
                        "phone": "t",
                        "score": 0.0,
                        "deleted": True,
                        "start_ms": None,
                        "end_ms": None,
                    },
                ],
            }
        ],
        "usage": {"audio_seconds": 1.35},
    }
    decoded = decode(json.dumps(raw).encode("utf-8"))
    assert decoded.status == "scored"
    assert decoded.audio_seconds == 2
    assert len(decoded.feedback) == 3
    assert decoded.words[0].phones[1].deleted is True

    cfg = _settings(tmp_path / "usage.sqlite3")
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _req: httpx.Response(422, json={"detail": "bad wav"})
        )
    ) as client:
        with pytest.raises(PracticeError) as exc_info:
            await assess(client, cfg, SecretStr("test-key"), _pcm(16000), "wait")
    assert exc_info.value.code == "scoring_input_rejected"
    assert exc_info.value.uncertain is False
