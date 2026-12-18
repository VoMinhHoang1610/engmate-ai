"""Pydantic schemas for P0/P1 Shadowing lessons, content-match scoring and progress."""

from typing import Literal

from pydantic import BaseModel, Field

WordStatus = Literal["correct", "substituted", "missing", "extra"]
ShadowingMode = Literal["repeat", "simultaneous"]
ShadowingScoringMode = Literal["standard", "easy", "strict"]


class ShadowingSentenceOut(BaseModel):
    """One timed sentence inside a shadowing lesson."""

    id: str
    index: int
    text: str
    start_ms: int
    end_ms: int
    translation_vi: str = ""


class ShadowingLessonSummaryOut(BaseModel):
    """Compact lesson metadata for filtering and list views."""

    id: str
    order: int
    level: str
    topic_vi: str
    title: str
    title_vi: str
    focus_vi: str
    sentence_count: int
    youtube_id: str | None = None
    youtube_title: str | None = None
    youtube_channel: str | None = None
    youtube_start: int = 0


class ShadowingLessonDetailOut(ShadowingLessonSummaryOut):
    """Full lesson detail including ordered timed sentences."""

    sentences: list[ShadowingSentenceOut]


class ShadowingLessonsResponse(BaseModel):
    """Filterable catalog response for /api/shadowing/lessons."""

    label: str
    pass_threshold: float
    easy_threshold: float = 75.0
    strict_threshold: float = 90.0
    levels: list[str]
    topics: list[str]
    lessons: list[ShadowingLessonSummaryOut]


class WordAlignment(BaseModel):
    """One aligned word token from Levenshtein comparison."""

    status: WordStatus
    expected: str | None = None
    spoken: str | None = None


class ShadowingScoreOut(BaseModel):
    """Honest content-match result produced from STT transcript alignment."""

    metric_label: Literal["Độ khớp nội dung"] = "Độ khớp nội dung"
    lesson_id: str
    sentence_id: str
    mode: ShadowingMode
    reference_text: str
    transcript: str
    normalized_reference: str
    normalized_transcript: str
    accuracy: float
    pass_threshold: float
    passed: bool
    correct_count: int
    substituted_count: int
    missing_count: int
    extra_count: int
    learner_duration_ms: int
    reference_duration_ms: int
    speed_ratio: float
    words: list[WordAlignment] = Field(default_factory=list)
    feedback_vi: str
    persisted: bool = False
    scoring_mode: ShadowingScoringMode = "standard"
    audio_warning_vi: str | None = None
    snr_db: float | None = None


class LessonProgressOut(BaseModel):
    """Saved per-lesson learner progress for reload persistence."""

    lesson_id: str
    last_sentence_index: int
    completed_sentences: int
    total_sentences: int
    completion_percent: float
    average_accuracy: float
    best_scores: dict[str, float] = Field(default_factory=dict)
    missed_words: list[str] = Field(default_factory=list)
    updated_at: str


class AttemptHistoryOut(BaseModel):
    """Recent attempt item in learner history."""

    attempt_id: int
    lesson_id: str
    sentence_id: str
    mode: ShadowingMode
    accuracy: float
    passed: bool
    speed_ratio: float
    audio_seconds: int
    feedback_vi: str
    created_at: str


class ShadowingProgressResponse(BaseModel):
    """Aggregate P1 progress, streak, speaking time and per-lesson state."""

    available: bool = True
    pass_threshold: float
    streak_days: int = 0
    total_speaking_seconds: int = 0
    total_attempts: int = 0
    frequent_missed_words: list[str] = Field(default_factory=list)
    lessons: list[LessonProgressOut] = Field(default_factory=list)
    recent_attempts: list[AttemptHistoryOut] = Field(default_factory=list)
