"""Pronunciation attempts, durable daily usage counters and bounded WAV validation."""

import asyncio
import hashlib
import math
import struct
import time
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID, uuid4

from app.core.pronunciation import PronunciationSettings
from app.schemas.pronunciation import PracticeResult
from app.services.pronunciation_provider import PracticeError
from app.services.pronunciation_usage import (
    Counter,
    Day,
    InMemoryUsageStore,
    SqliteUsageStore,
    UsageStore,
)


def seconds(audio: bytes, settings: PronunciationSettings) -> int:
    """Validate canonical 44-byte PCM WAV and round actual duration up."""
    if len(audio) > settings.max_bytes:
        raise PracticeError("recording_too_large")
    size = len(audio) - 44
    if size <= 0 or size % 2:
        raise PracticeError("invalid_recording")
    header = struct.unpack_from("<4sI8sIHHIIHH4sI", audio)
    if header != (
        b"RIFF",
        len(audio) - 8,
        b"WAVEfmt ",
        16,
        1,
        1,
        16000,
        32000,
        2,
        16,
        b"data",
        size,
    ):
        raise PracticeError("invalid_recording")
    duration = (size + 31999) // 32000
    if duration > settings.record_seconds:
        raise PracticeError("recording_too_large")
    return duration


@dataclass
class Attempt:
    """Short-lived owner-bound record without audio."""

    owner: int
    reference: tuple[str, str]
    expires: float
    digest: bytes | None = None
    pending: bool = False
    result: PracticeResult | None = None
    error: str | None = None


class AttemptRegistry:
    """Single-event-loop service; admission and settlement contain no await."""

    def __init__(
        self,
        settings: PronunciationSettings,
        clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
        usage_store: UsageStore | None = None,
    ) -> None:
        """Scope attempts to one app instance and daily counts to the usage store."""
        self.settings = settings
        self.clock = clock
        self.monotonic = monotonic
        initial_day = int(clock() // 86400)
        if usage_store is not None:
            self.usage: UsageStore = usage_store
        elif (
            settings.usage_db_path.strip()
            and settings.usage_db_path.strip() != ":memory:"
        ):
            self.usage = SqliteUsageStore(Path(settings.usage_db_path.strip()))
        else:
            self.usage = InMemoryUsageStore(initial_day)
        self.day = Day(initial_day)
        self.records: dict[UUID, Attempt] = {}
        self.minute: dict[int, deque[float]] = {}
        self.active: dict[int, int] = {}

    def close(self) -> None:
        """Close the underlying usage store handle."""
        self.usage.close()

    def remaining_credits(self) -> int:
        """Return remaining cumulative credits for shadowing."""
        return max(0, self.settings.credit_limit - self.usage.total_credits())

    def create(self, owner: int, reference: tuple[str, str]) -> UUID:
        """Issue an unguessable ID and bound outstanding registrations."""
        now = self.monotonic()
        self.records = {
            k: v for k, v in self.records.items() if v.pending or v.expires > now
        }
        if (
            len(self.records) >= 4096
            or sum(v.owner == owner and v.digest is None for v in self.records.values())
            >= 16
        ):
            raise PracticeError("registry_full")
        identity = uuid4()
        self.records[identity] = Attempt(owner, reference, now + 120)
        return identity

    def lookup(self, identity: UUID, owner: int) -> Attempt:
        """Mask expired and other-owner attempts identically."""
        record = self.records.get(identity)
        if (
            record is None
            or record.owner != owner
            or (not record.pending and record.expires <= self.monotonic())
        ):
            raise PracticeError("attempt_expired")
        return record

    def reserve(self, owner: int, duration: int) -> tuple[Day, Counter]:
        """Atomically claim a slot, a request and ceiling-rounded seconds."""
        now = self.monotonic()
        self.minute = {k: q for k, q in self.minute.items() if q[-1] > now - 60}
        recent = self.minute.get(owner, deque())
        while recent and recent[0] <= now - 60:
            recent.popleft()
        cfg = self.settings
        if len(recent) >= cfg.minute_limit:
            raise PracticeError(
                "minute_limit", retry_after=math.ceil(recent[0] + 60 - now)
            )
        if self.active.get(owner, 0) >= cfg.concurrency:
            raise PracticeError("attempt_busy")
        wall = self.clock()
        number = int(wall // 86400)
        until_reset = math.ceil((number + 1) * 86400 - wall)
        reserved_credits = duration * cfg.credits_per_second
        self.day = self.usage.reserve(
            number,
            owner,
            duration,
            daily_attempts=cfg.daily_attempts,
            daily_seconds=cfg.daily_seconds,
            process_seconds=cfg.process_seconds,
            until_reset=until_reset,
            credit_cost=reserved_credits,
            credit_limit=cfg.credit_limit,
        )
        recent.append(now)
        self.minute[owner] = recent
        self.active[owner] = self.active.get(owner, 0) + 1
        return self.day, self.day.users[owner]

    async def submit(
        self,
        identity: UUID,
        owner: int,
        audio: bytes,
        dispatch: Callable[[], Awaitable[PracticeResult]],
    ) -> PracticeResult:
        """Validate then dispatch exactly once for this server-issued UUID."""
        record = self.lookup(identity, owner)
        duration = seconds(audio, self.settings)
        digest = hashlib.sha256(audio).digest()
        if record.digest is not None:
            if record.digest != digest:
                raise PracticeError("attempt_conflict")
            if record.error:
                raise PracticeError(record.error)
            return record.result or PracticeResult(status="processing")
        day, _ = self.reserve(owner, duration)
        dispatch_day = day.number
        record.digest = digest
        record.pending = True
        reserved_credits = duration * self.settings.credits_per_second
        billed = duration
        billed_credits = reserved_credits
        successful = False
        try:
            result = await dispatch()
            successful = result.status == "scored"
            if successful:
                billed = result.audio_seconds
                billed_credits = (
                    result.credits_used
                    if result.credits_used is not None
                    else billed * self.settings.credits_per_second
                )
            else:
                billed = 0
                billed_credits = 0
            record.result = result
            return result
        except PracticeError as exc:
            record.error = exc.code
            if not exc.uncertain:
                billed = 0
                billed_credits = 0
            raise
        except (Exception, asyncio.CancelledError):
            record.error = "unknown_provider_state"
            raise
        finally:
            self.day = self.usage.settle(
                dispatch_day,
                owner,
                duration=duration,
                billed=billed,
                successful=successful,
                reserved_credits=reserved_credits,
                billed_credits=billed_credits,
            )
            self.active[owner] -= 1
            if not self.active[owner]:
                del self.active[owner]
            record.pending = False
            record.expires = self.monotonic() + 600
