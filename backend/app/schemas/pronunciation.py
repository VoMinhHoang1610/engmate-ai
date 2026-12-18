"""Strict upstream contract and learner-facing response types."""

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

Score = Annotated[float, Field(ge=0, le=100, allow_inf_nan=False)]
Millis = Annotated[int, Field(ge=0)]
ShortText = Annotated[str, Field(min_length=1, max_length=256)]


class Strict(BaseModel):
    """Reject coercion of upstream values."""

    model_config = ConfigDict(strict=True)


class Phone(Strict):
    """One aligned sound in the provider response."""

    phone: ShortText
    score: Score
    deleted: bool = False
    start_ms: Millis | None = None
    end_ms: Millis | None = None

    @model_validator(mode="after")
    def check_interval(self) -> Self:
        """Reject reversed sound intervals when both bounds are reported."""
        if (
            self.start_ms is not None
            and self.end_ms is not None
            and self.end_ms < self.start_ms
        ):
            raise ValueError("Invalid interval")
        return self


class Word(Strict):
    """One scored reference word."""

    text: ShortText
    score: Score
    phones: list[Phone]


class Usage(Strict):
    """Reported billed duration and optional provider credit count."""

    audio_seconds: Annotated[int | float, Field(ge=0, allow_inf_nan=False)]
    credits: Annotated[int, Field(ge=0)] | None = None


class Scored(Strict):
    """A successful provider assessment."""

    ok: Literal[True] = True
    retake: Literal[False]
    score: Score
    model: ShortText = "blaze-pronunciation-1"
    language: ShortText = "en-GB"
    recognized_phones: str = ""
    feedback: list[str] = Field(default_factory=list)
    words: Annotated[list[Word], Field(min_length=1)]
    usage: Usage


class Retake(Strict):
    """A provider request for another recording."""

    ok: Literal[True]
    retake: Literal[True]
    message: Annotated[str, Field(min_length=1)]


class PracticeResult(Strict):
    """Allowlisted application data returned to the authenticated learner."""

    status: Literal["scored", "retake", "processing"]
    message: str = ""
    chunk_score: Score | None = None
    recognized_ipa: str = ""
    feedback: list[str] = Field(default_factory=list)
    words: list[Word] = Field(default_factory=list)
    audio_seconds: int = 0
    credits_used: int | None = None
