"""Blaze scoring adapter, unverified with Blaze; exercised only via fake transport."""

import asyncio
import json
import math

import httpx
from fastapi import HTTPException
from pydantic import SecretStr, ValidationError

from app.core.pronunciation import PronunciationSettings
from app.schemas.pronunciation import PracticeResult, Retake, Scored

ERRORS = {
    "catalog_unavailable": (503, "Danh mục luyện phát âm tạm không khả dụng."),
    "scoring_unavailable": (503, "Tính năng tạm không khả dụng."),
    "invalid_recording": (422, "Vui lòng thu lại bản ghi WAV hợp lệ."),
    "invalid_reference": (422, "Vui lòng chọn lại cụm."),
    "recording_too_large": (413, "Vui lòng thu đoạn ngắn hơn."),
    "scoring_input_rejected": (422, "Dịch vụ không thể xử lý bản ghi này."),
    "scoring_credentials": (503, "Tính năng tạm không khả dụng."),
    "scoring_permission": (503, "Tính năng tạm không khả dụng."),
    "provider_busy": (429, "Dịch vụ đang bận. Hãy thử lại sau."),
    "provider_failure": (502, "Chưa xác định được kết quả."),
    "scoring_timeout": (504, "Chưa xác định được kết quả do hết thời gian chờ."),
    "scoring_network": (502, "Chưa xác định được kết quả do lỗi kết nối."),
    "invalid_provider_result": (502, "Chưa xác định được kết quả."),
    "unknown_provider_state": (502, "Chưa xác định được kết quả."),
    "daily_attempts": (429, "Đã hết lượt luyện hôm nay."),
    "daily_seconds": (429, "Đã hết thời lượng luyện hôm nay."),
    "service_budget": (429, "Dịch vụ đã hết thời lượng hôm nay."),
    "credit_limit_exhausted": (
        429,
        "Ngân sách credits cho tính năng luyện phát âm đã hết.",
    ),
    "minute_limit": (429, "Bạn gửi quá nhanh. Hãy thử lại sau."),
    "attempt_busy": (429, "Vui lòng chờ lượt đang xử lý hoàn tất."),
    "attempt_conflict": (409, "Mã lượt đã được dùng cho một bản ghi khác."),
    "attempt_expired": (404, "Không tìm thấy lượt còn hiệu lực."),
    "registry_full": (429, "Đang có nhiều lượt chờ. Hãy thử lại sau."),
}


class PracticeError(HTTPException):
    """Public error without upstream text, with a billing certainty flag."""

    def __init__(
        self, code: str, *, uncertain: bool = False, retry_after: int | None = None
    ) -> None:
        """Keep only app-owned error metadata."""
        status, message = ERRORS[code]
        super().__init__(
            status,
            {"code": code, "message": message},
            headers={"Retry-After": str(retry_after)} if retry_after else {},
        )
        self.code = code
        self.uncertain = uncertain


def decode(body: bytes) -> PracticeResult:
    """Map an allowlisted upstream result without echoing arbitrary error text."""
    try:
        raw = json.loads(body)
        if not isinstance(raw, dict) or type(raw.get("ok")) is not bool:
            raise ValueError
        if raw["ok"] is False:
            raise PracticeError("unknown_provider_state", uncertain=True)
        if type(raw.get("retake")) is not bool:
            raise ValueError
        if raw["retake"]:
            Retake.model_validate(raw)
            if "score" in raw:
                raise ValueError
            return PracticeResult(status="retake", message="Hãy nghe mẫu rồi thu lại.")
        scored = Scored.model_validate(raw)
        return PracticeResult(
            status="scored",
            chunk_score=scored.score,
            recognized_ipa=scored.recognized_phones,
            feedback=[item[:240] for item in scored.feedback[:3]],
            words=scored.words,
            audio_seconds=math.ceil(scored.usage.audio_seconds),
            credits_used=scored.usage.credits,
        )
    except (ValueError, UnicodeError, ValidationError, RecursionError):
        raise PracticeError("invalid_provider_result", uncertain=True) from None


async def assess(
    client: httpx.AsyncClient,
    settings: PronunciationSettings,
    key: SecretStr,
    audio: bytes,
    text: str,
) -> PracticeResult:
    """Dispatch once using only explicitly configured transport details."""
    if not settings.ready(key) or settings.encoding != "multipart":
        raise PracticeError("scoring_unavailable")
    codes = {
        400: "scoring_input_rejected",
        401: "scoring_credentials",
        403: "scoring_permission",
        413: "recording_too_large",
        422: "scoring_input_rejected",
        429: "provider_busy",
    }
    try:
        async with asyncio.timeout(settings.timeout):
            async with client.stream(
                settings.method,
                settings.url.rstrip("/") + settings.path,
                headers={"Authorization": "Bearer " + key.get_secret_value()},
                data={
                    "text": text,
                    "model": settings.model,
                    "language": settings.language,
                    "strictness": str(settings.strictness),
                    "denoise": str(settings.denoise).lower(),
                },
                files={"file": ("practice.wav", audio, "audio/wav")},
                follow_redirects=False,
                timeout=settings.timeout,
            ) as response:
                if not response.is_success:
                    code = codes.get(response.status_code, "provider_failure")
                    raise PracticeError(code, uncertain=code == "provider_failure")
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(body) + len(chunk) > 65536:
                        raise PracticeError("invalid_provider_result", uncertain=True)
                    body.extend(chunk)
                return decode(bytes(body))
    except (httpx.TimeoutException, TimeoutError):
        raise PracticeError("scoring_timeout", uncertain=True) from None
    except httpx.RequestError:
        raise PracticeError("scoring_network", uncertain=True) from None
