"""Offline scoring tests using generated PCM and single-dispatch fake transports."""

import asyncio
import io
import math
import tempfile
import warnings
import wave
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from pydantic import SecretStr

from app.api.chat_routes import current_user
from app.core.config import Settings
from app.core.pronunciation import PronunciationSettings
from app.main import create_app
from app.schemas.pronunciation import PracticeResult
from app.services.pronunciation import AttemptRegistry, seconds
from app.services.pronunciation_catalog import (
    PHRASAL_VERBS,
    Chunk,
    content,
    tokens,
    validate,
)
from app.services.pronunciation_provider import PracticeError, assess, decode
from app.services.pronunciation_usage import InMemoryUsageStore

pytestmark = pytest.mark.anyio


def pcm(frames: int = 1000, rate: int = 16000, channels: int = 1) -> bytes:
    """Generate silence in memory without any recorded voice."""
    stream = io.BytesIO()
    with wave.open(stream, "wb") as writer:
        writer.setparams((channels, 2, rate, frames, "NONE", "unused"))
        writer.writeframes(bytes(frames * channels * 2))
    return stream.getvalue()


def config(usage_db_path: str = "synthetic-usage.sqlite3") -> PronunciationSettings:
    """Select a synthetic transport contract solely for MockTransport."""
    return PronunciationSettings(
        enabled=True,
        contract_confirmed=True,
        method="POST",
        encoding="multipart",
        url="https://fake.invalid",
        path="/mock-score",
        usage_db_path=usage_db_path,
    )


def payload() -> dict[str, Any]:
    """Generate synthetic numeric output, including a deleted sound."""
    score = len("computer") ** 2
    return {
        "ok": True,
        "retake": False,
        "model": "blaze-pronunciation-1",
        "language": "en-GB",
        "recognized_phones": "ə",
        "score": score,
        "words": [
            {
                "text": word,
                "score": score,
                "phones": [
                    {
                        "phone": "ə",
                        "score": score,
                        "deleted": i == 1,
                        "start_ms": 0,
                        "end_ms": 1,
                    }
                ],
            }
            for i, word in enumerate(("computer", "room"))
        ],
        "feedback": ["<script>example</script>"],
        "usage": {"audio_seconds": 1},
    }


def test_contract_mapping() -> None:
    """Map several words and deleted phones; preserve feedback as plain data."""
    raw = payload()
    result = decode(httpx.Response(200, json=raw).content)
    assert result.words[1].phones[0].deleted
    assert result.chunk_score == raw["score"]
    assert result.feedback == raw["feedback"]
    assert "model" not in result.model_dump()
    take = decode(b'{"ok":true,"retake":true,"message":"Too quiet"}')
    assert take.status == "retake" and take.chunk_score is None


@pytest.mark.parametrize(
    "case",
    [
        "missing",
        "numeric_string",
        "range",
        "interval",
        "retake_score",
        "retake_no_message",
        "unknown",
        "bad_json",
        "bad_ok",
        "bad_retake",
    ],
)
def test_invalid_response(case: str) -> None:
    """Reject malformed success, retake and unknown provider state."""
    raw = payload()
    if case == "missing":
        del raw["usage"]
    elif case == "numeric_string":
        raw["score"] = str(raw["score"])
    elif case == "range":
        raw["words"][0]["score"] = 101
    elif case == "interval":
        raw["words"][0]["phones"][0]["start_ms"] = 2
    elif case.startswith("retake"):
        raw["retake"] = True
        if case == "retake_score":
            raw["message"] = "quiet"
    elif case == "unknown":
        raw["ok"] = False
    elif case == "bad_ok":
        raw["ok"] = 1
    elif case == "bad_retake":
        raw["retake"] = 0
    body = b"{" if case == "bad_json" else httpx.Response(200, json=raw).content
    with pytest.raises(PracticeError) as exc:
        decode(body)
    assert exc.value.uncertain


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (400, "scoring_input_rejected"),
        (401, "scoring_credentials"),
        (403, "scoring_permission"),
        (413, "recording_too_large"),
        (429, "provider_busy"),
        (500, "provider_failure"),
        (0, "scoring_timeout"),
        (-1, "scoring_network"),
        (-2, "invalid_provider_result"),
    ],
)
async def test_provider_errors(status: int, code: str) -> None:
    """Map provider errors without exposing its body or replaying requests."""
    calls = 0

    def handler(req: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if status == 0:
            raise httpx.ReadTimeout("internal")
        if status == -1:
            raise httpx.ConnectError("internal")
        if status == -2:
            return httpx.Response(200, content=bytes(65537))
        return httpx.Response(status, json={"error": {"message": "internal"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(PracticeError) as exc:
            await assess(client, config(), SecretStr("test-only"), pcm(), "computer")
    assert exc.value.code == code and calls == 1
    assert "internal" not in str(exc.value.detail)


@pytest.mark.parametrize(
    "case",
    [
        "empty",
        "stereo",
        "rate",
        "bit_depth",
        "truncated",
        "odd",
        "header",
        "over_six",
        "over_fifteen",
        "too_large",
    ],
)
def test_wave_validation(case: str) -> None:
    """Reject invalid header, channel layout, size and duration before dispatch."""
    cfg = config()
    audio = pcm()
    if case == "empty":
        audio = pcm(0)
    elif case == "stereo":
        audio = pcm(channels=2)
    elif case == "rate":
        audio = pcm(rate=48000)
    elif case == "bit_depth":
        audio = audio[:34] + bytes((8, 0)) + audio[36:]
    elif case == "truncated":
        audio = audio[:-2]
    elif case == "odd":
        audio = audio[:-1]
    elif case == "header":
        audio = bytes(44) + audio[44:]
    elif case == "over_six":
        cfg.max_bytes = 480044
        audio = pcm(6 * 16000 + 1)
    elif case == "over_fifteen":
        cfg.record_seconds = 15
        cfg.max_bytes = 480044
        audio = pcm(15 * 16000 + 1)
    else:
        cfg.max_bytes = 45
    with pytest.raises(PracticeError):
        seconds(audio, cfg)
    assert seconds(pcm(16001), config()) == 2


async def test_concurrent_replay_and_cancel() -> None:
    """Reserve before await; canceled dispatch keeps its budget without replay."""
    reg = AttemptRegistry(config(), usage_store=InMemoryUsageStore())
    ref = ("ref", "chunk")
    identity = reg.create(1, ref)
    started = asyncio.Event()
    calls = 0

    async def slow() -> PracticeResult:
        nonlocal calls
        calls += 1
        started.set()
        await asyncio.Event().wait()
        return PracticeResult(status="scored")

    task = asyncio.create_task(reg.submit(identity, 1, pcm(), slow))
    await started.wait()
    assert (await reg.submit(identity, 1, pcm(), slow)).status == "processing"
    with pytest.raises(PracticeError, match="attempt_conflict"):
        await reg.submit(identity, 1, pcm(123), slow)
    with pytest.raises(PracticeError, match="attempt_busy"):
        await reg.submit(reg.create(1, ref), 1, pcm(), slow)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    with pytest.raises(PracticeError, match="unknown_provider_state"):
        await reg.submit(identity, 1, pcm(), slow)
    assert reg.day.seconds == 1 and reg.day.users[1].attempts == 0 and calls == 1
    assert not reg.active


async def test_daily_limits_retake_and_rollover() -> None:
    """Settle usage, refund retakes, count minute sends and roll UTC days."""
    cfg = config()
    cfg.minute_limit = 2
    cfg.daily_attempts = 1
    cfg.daily_seconds = 2
    cfg.process_seconds = 2
    now = [0.0]
    reg = AttemptRegistry(
        cfg, lambda: now[0], lambda: now[0], usage_store=InMemoryUsageStore()
    )
    ref = ("sentence", "chunk")

    async def retake() -> PracticeResult:
        return PracticeResult(status="retake")

    async def success() -> PracticeResult:
        return PracticeResult(status="scored", audio_seconds=1)

    for _ in range(2):
        await reg.submit(reg.create(1, ref), 1, pcm(), retake)
    assert reg.day.seconds == 0
    with pytest.raises(PracticeError, match="minute_limit"):
        await reg.submit(reg.create(1, ref), 1, pcm(), success)
    now[0] += 61
    identity = reg.create(1, ref)
    result = await reg.submit(identity, 1, pcm(16001), success)
    assert await reg.submit(identity, 1, pcm(16001), success) == result
    assert reg.day.seconds == 1
    with pytest.raises(PracticeError, match="daily_attempts"):
        await reg.submit(reg.create(1, ref), 1, pcm(), success)
    with pytest.raises(PracticeError, match="service_budget"):
        await reg.submit(reg.create(2, ref), 2, pcm(16001), success)
    cfg.daily_attempts = 2
    with pytest.raises(PracticeError, match="daily_seconds"):
        await reg.submit(reg.create(1, ref), 1, pcm(16001), success)
    now[0] = 86401
    await reg.submit(reg.create(1, ref), 1, pcm(), success)
    assert reg.day.seconds == 1


async def test_attempt_ownership_expiry_restart_and_rejection() -> None:
    """Unknown IDs, local rejects and confirmed upstream rejects never replay."""
    now = [0.0]
    reg = AttemptRegistry(
        config(), monotonic=lambda: now[0], usage_store=InMemoryUsageStore()
    )
    identity = reg.create(1, ("ref", "chunk"))
    with pytest.raises(PracticeError, match="attempt_expired"):
        reg.lookup(identity, 2)
    with pytest.raises(PracticeError, match="attempt_expired"):
        AttemptRegistry(config()).lookup(identity, 1)
    called = 0

    async def reject() -> PracticeResult:
        nonlocal called
        called += 1
        raise PracticeError("scoring_input_rejected")

    with pytest.raises(PracticeError, match="invalid_recording"):
        await reg.submit(identity, 1, b"", reject)
    for _ in range(2):
        with pytest.raises(PracticeError, match="scoring_input_rejected"):
            await reg.submit(identity, 1, pcm(), reject)
    assert called == 1 and reg.day.seconds == 0
    now[0] += 601
    with pytest.raises(PracticeError, match="attempt_expired"):
        reg.lookup(identity, 1)


@pytest.mark.parametrize("case", ["collocation", "boundary", "duplicate", "ipa"])
def test_catalog(case: str) -> None:
    """Reject split fixed expressions, stranded articles and duplicate IDs/IPA."""
    catalog, tips, refs = content()
    assert refs["word-computer", "word-computer"] == "computer"
    lessons = catalog.model_copy(deep=True)
    sounds = tips.model_copy(deep=True)
    row = lessons.sets[0].sentences[0]
    if case == "collocation":
        row.collocations = ["morning how"]
    elif case == "boundary":
        row.chunks[0].text = "Near the"
        row.sentence = " ".join(c.text for c in row.chunks)
    elif case == "duplicate":
        row.chunks[0].id = row.id
    else:
        sounds.tips.append(sounds.tips[0])
    with pytest.raises(ValueError):
        validate(lessons, sounds)


def test_full_catalog_and_closed_list() -> None:
    """Exercise all content and warn when an exception loses its example."""
    catalog, _, refs = content()
    assert len(catalog.sets) == 5 and catalog.words
    assert [s.level for s in catalog.sets] == ["A1", "A2", "B1", "B2", "C1"]
    assert all(len(s.lessons) == 10 for s in catalog.sets)
    assert refs["work-6", "work-6-1"] == "Check in"
    assert refs["work-6", "work-6"] == "Check in at reception."
    unused = PHRASAL_VERBS - {" ".join(tokens(text)) for text in refs.values()}
    if unused:
        warnings.warn(f"Unused phrasal verbs: {sorted(unused)}", stacklevel=1)


@pytest.mark.parametrize(
    "parts",
    [
        ("at the", "station"),
        ("please check in", "now"),
        ("check", "in here"),
        ("stand up", "now"),
        ("near my", "house"),
    ],
)
def test_closed_phrase_boundaries(parts: tuple[str, str]) -> None:
    """Reject stranded words and protected splits without author annotations."""
    catalog, tips, _ = content()
    copy = catalog.model_copy(deep=True)
    row = copy.sets[0].sentences[0]
    row.collocations = []
    row.sentence = " ".join(parts)
    for chunk, part in zip(row.chunks, parts, strict=True):
        chunk.text = part
    with pytest.raises(ValueError):
        validate(copy, tips)
    with pytest.raises(ValueError):
        Chunk.model_validate({"text": parts[0], "id": "x", "allow_particle": True})


async def test_catalog_failure_is_local(monkeypatch: pytest.MonkeyPatch) -> None:
    """Missing authored data must not prevent startup or expose local paths."""

    def broken() -> None:
        raise ValueError("private diagnostic")

    monkeypatch.setattr("app.api.pronunciation_routes.content", broken)
    app = create_app(Settings(pronunciation=config(), blaze_api_key=SecretStr("fake")))
    app.dependency_overrides[current_user] = lambda: {"UserId": 1}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://local"
    ) as api:
        assert (await api.get("/api/health")).status_code == 200
        result = await api.get("/api/pronunciation/catalog")
        assert result.status_code == 503
        assert result.headers["Cache-Control"] == "no-store"
        assert result.json()["detail"]["code"] == "catalog_unavailable"
        assert "private diagnostic" not in result.text


async def test_capability_gate(client: httpx.AsyncClient) -> None:
    """Disabled feature is private and requires all transport prerequisites."""
    flags = (await client.get("/api/capabilities")).json()
    assert flags["pronunciation_scoring"] is False
    assert (await client.get("/api/pronunciation/catalog")).status_code == 503
    key = SecretStr("fake")
    assert not config().ready(None)
    for field, value in [
        ("enabled", False),
        ("contract_confirmed", False),
        ("usage_db_path", ""),
        ("usage_db_path", ":memory:"),
        ("url", ""),
        ("path", ""),
        ("method", ""),
        ("encoding", ""),
    ]:
        assert not config().model_copy(update={field: value}).ready(key)


async def test_routes_binary_authentication_and_privacy(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    tmp_path: Path,
) -> None:
    """Exercise authenticated catalog/init/upload with no temp file or real I/O."""
    secret = "synthetic-credential-for-transport"
    app: FastAPI = create_app(
        Settings(
            pronunciation=config(str(tmp_path / "usage.sqlite3")),
            blaze_api_key=SecretStr(secret),
        )
    )
    calls = 0
    audio = pcm()

    def provider(req: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        assert req.url.host == "fake.invalid" and req.method == "POST"
        assert req.headers["Authorization"] == "Bearer " + secret
        assert audio in req.content and b"computer" in req.content
        return httpx.Response(200, json=payload())

    def forbid(*args: Any, **kwargs: Any) -> None:
        raise AssertionError("Temporary file opened")

    monkeypatch.setattr(tempfile, "TemporaryFile", forbid)
    monkeypatch.setattr(tempfile, "NamedTemporaryFile", forbid)
    monkeypatch.setattr(tempfile, "mkstemp", forbid)
    monkeypatch.setattr(tempfile, "SpooledTemporaryFile", forbid)
    owner = [11]

    def account() -> dict[str, int]:
        return {"UserId": owner[0]}

    async with (
        httpx.AsyncClient(transport=httpx.MockTransport(provider)) as upstream,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app), base_url="http://local"
        ) as api,
    ):
        app.state.speech_http = upstream
        base = "/api/pronunciation"
        unauthenticated = await api.get(base + "/catalog")
        assert unauthenticated.status_code in (401, 503)
        assert unauthenticated.headers["Cache-Control"] == "no-store"
        app.dependency_overrides[current_user] = account
        catalog = await api.get(base + "/catalog")
        assert catalog.status_code == 200
        assert catalog.headers["Cache-Control"] == "no-store"
        init = base + "/attempts"
        ref = {"reference_id": "word-computer", "chunk_id": "word-computer"}
        assert (await api.post(init, json={**ref, "user": 88})).status_code == 422
        assert (
            await api.post(init, json={**ref, "chunk_id": "unknown"})
        ).status_code == 422
        created = await api.post(init, json=ref)
        assert created.status_code == 201
        assert created.headers["Cache-Control"] == "no-store"
        url = init + "/" + str(UUID(created.json()["attempt_id"]))
        headers = {"Content-Type": "audio/wav"}
        owner[0] += 1
        assert (await api.post(url, headers=headers, content=audio)).status_code == 404
        owner[0] -= 1
        assert (await api.post(url, content=audio)).status_code == 422

        assert calls == 0
        for _ in range(2):
            scored = await api.post(url, headers=headers, content=audio)
            assert scored.status_code == 200
            assert scored.headers["Cache-Control"] == "no-store"
            assert scored.json()["status"] == "scored"
        conflict = await api.post(url, headers=headers, content=pcm(2))
        assert conflict.status_code == 409
        assert conflict.headers["Cache-Control"] == "no-store"
        app.state.settings.pronunciation.daily_attempts = 1
        another = await api.post(init, json=ref)
        exhausted = await api.post(
            init + "/" + another.json()["attempt_id"], headers=headers, content=audio
        )
        assert exhausted.status_code == 429
        assert exhausted.headers["Cache-Control"] == "no-store"
        assert int(exhausted.headers["Retry-After"]) > 0
    app.state.pronunciation_registry.close()
    assert calls == 1
    assert secret not in caplog.text and repr(audio) not in caplog.text
    assert "chunk_score" not in caplog.text and "<script>" not in caplog.text
    assert "computer" not in caplog.text and "feedback" not in caplog.text


@pytest.mark.parametrize("length", [None, "1", "192045", "10485761", "bad", "-1"])
async def test_upload_limits(length: str | None) -> None:
    """Separate chunked, underdeclared and early middleware rejections."""
    app = create_app(Settings(pronunciation=config(), blaze_api_key=SecretStr("fake")))
    authenticated = 0

    def owner() -> dict[str, int]:
        nonlocal authenticated
        authenticated += 1
        return {"UserId": 1}

    def forbidden(req: httpx.Request) -> httpx.Response:
        raise AssertionError("Unexpected dispatch")

    async def stream() -> AsyncIterator[bytes]:
        for _ in range(math.ceil(192045 / 4096)):
            yield bytes(4096)

    app.dependency_overrides[current_user] = owner
    registry = app.state.pronunciation_registry
    identity = registry.create(1, ("word-computer", "word-computer"))
    headers = {"Content-Type": "audio/wav"}
    if length is not None:
        headers["Content-Length"] = length
    async with (
        httpx.AsyncClient(transport=httpx.MockTransport(forbidden)) as upstream,
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app), base_url="http://local"
        ) as api,
    ):
        app.state.speech_http = upstream
        result = await api.post(
            f"/api/pronunciation/attempts/{identity}", content=stream(), headers=headers
        )
    assert result.status_code == 413
    if length in ("10485761", "bad", "-1"):
        assert result.json() == {"detail": "Request body exceeds 10 MiB."}
        assert authenticated == 0
    else:
        assert authenticated == 1
        assert result.json()["detail"]["code"] == "recording_too_large"
        assert result.headers["Cache-Control"] == "no-store"
    assert registry.day.seconds == 0 and not registry.day.users and not registry.minute


@pytest.mark.parametrize("status", [400, 401, 403])
async def test_dependency_error_headers(status: int) -> None:
    """Exercise exception responses from a controlled authentication dependency."""
    app = create_app(Settings(pronunciation=config(), blaze_api_key=SecretStr("fake")))

    def denied() -> None:
        raise HTTPException(status)

    app.dependency_overrides[current_user] = denied
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url="http://local"
    ) as api:
        result = await api.get("/api/pronunciation/catalog")
    assert (
        result.status_code == status and result.headers["Cache-Control"] == "no-store"
    )
