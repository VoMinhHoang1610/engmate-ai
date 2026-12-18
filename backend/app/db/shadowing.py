"""Additive MySQL tables for P1 Shadowing attempts and per-lesson progress."""

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    DateTime,
    Float,
    Index,
    Integer,
    MetaData,
    String,
    Table,
    UnicodeText,
)

metadata = MetaData()

attempts = Table(
    "engmate_shadowing_attempts",
    metadata,
    Column("AttemptId", Integer, primary_key=True, autoincrement=True),
    Column("UserId", BigInteger, nullable=False),
    Column("LessonId", String(64), nullable=False),
    Column("SentenceId", String(64), nullable=False),
    Column("Mode", String(16), nullable=False),
    Column("Accuracy", Float, nullable=False),
    Column("Passed", Boolean, nullable=False),
    Column("SpeedRatio", Float, nullable=False),
    Column("AudioSeconds", Integer, nullable=False),
    Column("MissedWordsJson", UnicodeText, nullable=False),
    Column("FeedbackVi", UnicodeText, nullable=False),
    Column("CreatedAt", DateTime, nullable=False),
    Index("IX_ShadowingAttempts_UserCreated", "UserId", "CreatedAt"),
)

progress = Table(
    "engmate_shadowing_progress",
    metadata,
    Column("UserId", BigInteger, primary_key=True, autoincrement=False),
    Column("LessonId", String(64), primary_key=True),
    Column("LastSentenceIndex", Integer, nullable=False),
    Column("TotalSentences", Integer, nullable=False),
    Column("BestScoresJson", UnicodeText, nullable=False),
    Column("MissedCountsJson", UnicodeText, nullable=False),
    Column("UpdatedAt", DateTime, nullable=False),
)

SHADOWING_TABLE_NAMES = tuple(sorted(metadata.tables))
