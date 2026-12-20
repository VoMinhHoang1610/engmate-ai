"""Verify speech contracts, failure handling and access without paid calls."""

import io
import json
import wave
from collections.abc import Callable
from unittest.mock import AsyncMock, patch

import httpx
import pytest
from fastapi import HTTPException
from pydantic import SecretStr

from app.api.speech_routes import speech_service
from app.core.config import Settings
from app.main import create_app
from app.schemas.speech import TTSRequest
from app.services.speech import MAX_AUDIO, SpeechService, poll_delay

pytestmark = pytest.mark.anyio
MP3 = b"\xff\xfb\x94\xc4" + b"\0" * 32


async def test_dialogue_tts_preserves_voice_and_joins_only_a_finished_stream() -> None:
    """Keep the token separate and collect the ordered MP3 frames once."""
    socket = AsyncMock()
    socket.recv.side_effect = [
        '{"type":"successful-connection"}',
        '{"type":"successful-authentication"}',
        '{"type":"processing-request"}',
        '{"status":"success","message":"audio","contentType":"audio/mpeg"}',
        MP3[:2],
        MP3[2:],
        '{"type":"finished-byte-stream"}',
    ]
    settings = Settings(
        blaze_api_key=SecretStr("test-secret"), blaze_stt_mode="realtime"
    )
    with patch("app.services.speech.connect") as connect:
        connect.return_value.__aenter__.return_value = socket
        data = TTSRequest(
            text="Hello", speaker_id="UK-Nu-1-TM", speed=1.2, realtime=True
        )
        assert await SpeechService(settings).synthesize(data) == MP3
    auth, query = [json.loads(call.args[0]) for call in socket.send.await_args_list]
    assert auth == {"token": "test-secret"}
    assert query == {
        "query": "Hello",
        "language": "en",
        "audio_speed": "1.2",
        "speaker_id": "Female-MaiTeacher",
        "audio_format": "mp3",
        "normalization": "basic",
        "audio_quality": 64,
        "model": "2.0-realtime",
    }


@pytest.mark.parametrize(
    "failure", [OSError(), TimeoutError(), "invalid", b"bad", "{}", '{"type":"error"}']
)
async def test_no_paid_replay_after_realtime_submission(failure: object) -> None:
    """A lost response is not proof the paid query failed."""
    socket = AsyncMock()
    socket.recv.side_effect = [
        '{"type":"successful-connection"}',
        '{"type":"successful-authentication"}',
        failure,
        '{"type":"finished-byte-stream"}',
    ]
    settings = Settings(
        blaze_api_key=SecretStr("test-secret"), blaze_stt_mode="realtime"
    )
    provider = SpeechService(settings)
    with (
        patch("app.services.speech.connect") as connect,
        patch.object(provider, "create_tts_job") as batch,
        pytest.raises(HTTPException) as exc,
    ):
        connect.return_value.__aenter__.return_value = socket
        await provider.synthesize(TTSRequest(text="Hello", realtime=True))
    assert exc.value.status_code in (502, 504)
    assert socket.send.await_count == 2
    batch.assert_not_called()


async def test_realtime_setup_failure_can_use_batch_before_sending_text() -> None:
    """Only a failed handshake can safely switch transports."""
    provider = service(lambda _: httpx.Response(500))
    provider.settings = provider.settings.model_copy(
        update={"blaze_stt_mode": "realtime"}
    )
    with (
        patch("app.services.speech.connect", side_effect=OSError()),
        patch.object(
            provider, "create_tts_job", side_effect=HTTPException(503)
        ) as batch,
        pytest.raises(HTTPException),
    ):
        await provider.synthesize(TTSRequest(text="Hello", realtime=True))
    batch.assert_awaited_once()


def wav_bytes() -> bytes:
    """Build a short actual WAV fixture rather than a fake provider URL."""
    output = io.BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(16000)
        audio.writeframes(b"\0\0" * 160)
    return output.getvalue()


def service(handler: Callable[[httpx.Request], httpx.Response]) -> SpeechService:
    """Use a dummy secret and an HTTP mock transport."""
    return SpeechService(
        Settings(blaze_api_key=SecretStr("test-secret")),
        httpx.MockTransport(handler),
    )


async def test_tts_job_and_audio() -> None:
    """Submit once, poll pending/completed, then download at the fixed origin."""
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer test-secret"
        assert request.url.host == "api.blaze.vn"
        calls.append(request.url.path)
        if request.method == "POST":
            payload = json.loads(request.content)
            assert payload["query"] == "Hello"
            assert payload["language"] == "en"
            assert payload["speaker_id"] == "Female-MaiTeacher"
            assert payload["audio_format"] == "mp3"
            assert "media_type" not in payload
            return httpx.Response(202, json={"id": "job-1"})
        if request.url.path.endswith("info"):
            status = "pending" if calls.count(request.url.path) == 1 else "completed"
            return httpx.Response(200, json={"status": status})
        return httpx.Response(200, content=MP3)

    assert await service(handler).synthesize(TTSRequest(text="Hello")) == MP3
    assert calls.count("/v1/tts") == 1
    assert calls[-1] == "/v1/tts/job-1/download"


async def test_tts_rate_limit_retries_create(monkeypatch: pytest.MonkeyPatch) -> None:
    """A short provider burst limit must not fail the learner's first clip."""
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr("app.services.speech.asyncio.sleep", fake_sleep)
    posts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal posts
        if request.method == "POST":
            posts += 1
            if posts == 1:
                return httpx.Response(429)
            return httpx.Response(202, json={"id": "job-1"})
        if request.url.path.endswith("info"):
            return httpx.Response(200, json={"status": "completed"})
        return httpx.Response(200, content=MP3)

    assert await service(handler).synthesize(TTSRequest(text="Hello")) == MP3
    assert posts == 2
    assert sleeps == [0.6]


async def test_tts_rate_limit_stops_after_bounded_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A persistent quota still returns a clean, non-provider error."""
    sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    monkeypatch.setattr("app.services.speech.asyncio.sleep", fake_sleep)
    posts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal posts
        if request.method == "POST":
            posts += 1
        return httpx.Response(429)

    with pytest.raises(HTTPException) as error:
        await service(handler).synthesize(TTSRequest(text="Hello"))
    assert error.value.status_code == 503
    assert posts == 3
    assert sleeps == [0.6, 1.2]


def test_tts_poll_backoff_starts_fast_and_stays_bounded() -> None:
    """Do not add a fixed half-second to every short TTS job."""
    assert [poll_delay(attempt) for attempt in (0, 4, 5, 9, 10, 100)] == [
        0.2,
        0.2,
        0.35,
        0.35,
        0.5,
        0.5,
    ]


async def test_stt_multipart() -> None:
    """Send the documented multipart field and synchronous English parameters."""

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/stt/execute"
        assert request.url.params["language"] == "en"
        assert request.url.params["lazy_process"] == "false"
        assert b'name="audio_file"' in request.content
        assert wav_bytes() in request.content
        return httpx.Response(
            200, json={"result": {"data": {"transcription": "Hello"}}}
        )

    result = await service(handler).transcribe(wav_bytes(), "audio/wav", "en")
    assert result.model_dump() == {
        "text": "Hello",
        "language": "en",
        "provider": "blaze",
    }


@pytest.mark.parametrize(
    "status,expected", [(401, 502), (500, 502), (429, 503), (302, 502)]
)
async def test_provider_errors(status: int, expected: int) -> None:
    """Do not expose provider credentials, bodies or redirects on failure."""
    adapter = service(lambda _: httpx.Response(status, text="test-secret private data"))
    with pytest.raises(HTTPException) as error:
        await adapter.transcribe(wav_bytes(), "audio/wav", "en")
    assert error.value.status_code == expected
    assert "test-secret" not in error.value.detail
    assert "private data" not in error.value.detail


async def test_timeout() -> None:
    """Translate network timeouts without leaking the request."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("private data", request=request)

    with pytest.raises(HTTPException) as error:
        await service(handler).synthesize(TTSRequest(text="Hello"))
    assert error.value.status_code == 504


@pytest.mark.parametrize(
    "kind", ["bad-id", "failed", "bad-audio", "bad-json", "network"]
)
async def test_tts_bad_results(kind: str) -> None:
    """Invalid jobs, provider failures and non-audio output remain errors."""
    posts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal posts
        if request.method == "POST":
            posts += 1
            if kind == "network":
                raise httpx.ConnectError("private data", request=request)
            if kind == "bad-json":
                return httpx.Response(202, text="invalid-json")
            return httpx.Response(
                202, json={"id": "../other" if kind == "bad-id" else "job-1"}
            )
        if request.url.path.endswith("info"):
            return httpx.Response(
                200, json={"status": "failed" if kind == "failed" else "completed"}
            )
        return httpx.Response(200, content=b"not audio")

    with pytest.raises(HTTPException) as error:
        await service(handler).synthesize(TTSRequest(text="Hello"))
    assert error.value.status_code == 502
    # Only rate limiting may retry; a failed generation/audio job is never replayed.
    assert posts == 1


@pytest.mark.parametrize(
    "payload", [{}, {"result": {"data": {"transcription": 123}}}, ["invalid"]]
)
async def test_invalid_stt_response(payload: object) -> None:
    """Malformed responses cannot become successful empty transcripts."""
    with pytest.raises(HTTPException) as error:
        await service(lambda _: httpx.Response(200, json=payload)).transcribe(
            wav_bytes(), "audio/wav", "en"
        )
    assert error.value.status_code == 502


@pytest.mark.parametrize(
    "content,mime,status",
    [
        (b"", "audio/wav", 422),
        (b"x", "text/plain", 422),
        (b"x" * (MAX_AUDIO + 1), "audio/wav", 413),
    ],
    ids=["empty", "unsupported", "oversized"],
)
async def test_invalid_upload(content: bytes, mime: str, status: int) -> None:
    """Reject invalid or oversized uploads before any provider request."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("Provider must not be called")

    with pytest.raises(HTTPException) as error:
        await service(handler).transcribe(content, mime, "en")
    assert error.value.status_code == status


async def test_missing_key() -> None:
    """An unconfigured provider fails explicitly."""
    with pytest.raises(HTTPException) as error:
        await SpeechService(Settings()).synthesize(TTSRequest(text="Hello"))
    assert error.value.status_code == 503


@pytest.mark.parametrize(
    "demo,peer,expected",
    [(False, "127.0.0.1", 401), (True, "203.0.113.1", 401), (True, "127.0.0.1", 503)],
)
async def test_speech_access(demo: bool, peer: str, expected: int) -> None:
    """Anonymous use requires an explicit demo flag and a loopback peer."""
    app = create_app(Settings(blaze_local_demo=demo))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=(peer, 1234)),
        base_url="http://test",
    ) as client:
        response = await client.post("/api/speech/tts", json={"text": "Hello"})
    assert response.status_code == expected


async def test_speech_routes() -> None:
    """Return playable audio and a stable transcript through the HTTP surface."""
    app = create_app(Settings())

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/tts":
            return httpx.Response(202, json={"id": "job-1"})
        if request.url.path.endswith("info"):
            return httpx.Response(200, json={"status": "completed"})
        if request.url.path.endswith("download"):
            return httpx.Response(200, content=MP3)
        return httpx.Response(
            200, json={"result": {"data": {"transcription": "Hello"}}}
        )

    app.dependency_overrides[speech_service] = lambda: service(handler)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        tts = await client.post("/api/speech/tts", json={"text": "Hello"})
        assert tts.status_code == 200
        assert tts.headers["content-type"] == "audio/mpeg"
        assert tts.content == MP3
        stt = await client.post(
            "/api/speech/stt", files={"file": ("test.wav", wav_bytes(), "audio/wav")}
        )
        assert stt.status_code == 200
        assert stt.json()["text"] == "Hello"
        invalid = await client.post("/api/speech/tts", json={"text": " "})
        assert invalid.status_code == 422


async def test_local_demo_rejects_foreign_origin() -> None:
    """A foreign website cannot spend the local demo's speech credits."""
    app = create_app(Settings(blaze_local_demo=True))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("127.0.0.1", 1234)),
        base_url="http://test",
    ) as client:
        response = await client.post(
            "/api/speech/stt",
            headers={"Origin": "https://untrusted.example"},
            files={"file": ("test.wav", wav_bytes(), "audio/wav")},
        )
    assert response.status_code == 403


async def test_voice_catalog() -> None:
    """Restrict exposed catalog to Mai Teacher for both languages and strip extras."""

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/v1/tts/options"
        return httpx.Response(
            200,
            json={
                "speakers": [
                    {
                        "id": "Female-MaiTeacher",
                        "name": " Mai Teacher ",
                        "language": "en",
                        "gender": "Female",
                        "audio_preview": "https://private.example/clip",
                    },
                    {
                        "id": "voice-2",
                        "name": "Brian",
                        "language": "en",
                        "gender": "Male",
                    },
                    {
                        "id": "Female-MaiTeacher-Vi",
                        "name": "Mai Teacher",
                        "language": "vi",
                        "gender": "Female",
                    },
                    {"id": "HN-Nam-1-BL", "name": "Vietnamese", "language": "vi"},
                ]
            },
        )

    adapter = service(handler)
    en_result = await adapter.voices("en")
    vi_result = await adapter.voices("vi")
    assert [voice.model_dump() for voice in en_result] == [
        {
            "id": "Female-MaiTeacher",
            "name": "Mai Teacher",
            "language": "en",
            "gender": "female",
        }
    ]
    assert [voice.model_dump() for voice in vi_result] == [
        {
            "id": "Female-MaiTeacher-Vi",
            "name": "Mai Teacher",
            "language": "vi",
            "gender": "female",
        }
    ]


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"speakers": "bad"},
        {"speakers": [{"id": "../invalid", "name": "Bad", "language": "en"}]},
    ],
)
async def test_invalid_voice_catalog(payload: object) -> None:
    """Malformed catalogs fail without returning unsafe voice identifiers."""
    with pytest.raises(HTTPException) as error:
        await service(lambda _: httpx.Response(200, json=payload)).voices("en")
    assert error.value.status_code == 502


async def test_voice_route() -> None:
    """Expose only Mai Teacher through the protected speech catalog route."""
    app = create_app(Settings())
    app.dependency_overrides[speech_service] = lambda: service(
        lambda _: httpx.Response(
            200,
            json={
                "speakers": [
                    {
                        "id": "Female-MaiTeacher",
                        "name": "Mai Teacher",
                        "language": "en",
                    },
                    {"id": "other-en", "name": "Alice", "language": "en"},
                ]
            },
        )
    )
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/speech/voices?language=en")
        assert response.status_code == 200
        assert [v["id"] for v in response.json()] == ["Female-MaiTeacher"]
        assert (await client.get("/api/speech/voices?language=bad")).status_code == 422


async def test_tts_clamps_non_mai_speaker_for_vietnamese_and_english() -> None:
    """Even explicit non-Mai speaker IDs are clamped to Mai Teacher."""
    seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            payload = json.loads(request.content)
            seen.append((payload["language"], payload["speaker_id"]))
            return httpx.Response(202, json={"id": "job-1"})
        if request.url.path.endswith("info"):
            return httpx.Response(200, json={"status": "completed"})
        return httpx.Response(200, content=MP3)

    adapter = service(handler)
    await adapter.synthesize(
        TTSRequest(text="Xin chào", language="vi", speaker_id="HN-Nam-1-BL")
    )
    await adapter.synthesize(
        TTSRequest(text="Hello", language="vi", speaker_id="Female-MaiTeacher-Vi")
    )
    assert seen == [("vi", "Female-MaiTeacher-Vi"), ("vi", "Female-MaiTeacher-Vi")]
