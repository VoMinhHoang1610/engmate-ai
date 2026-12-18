"""Owner-scoped P1 persistence for Shadowing attempts, progress, streak & stats."""

from __future__ import annotations

import json
from collections import Counter
from datetime import UTC, date, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import desc, func, select
from sqlalchemy.exc import DBAPIError, NoSuchTableError

from app.db.database import Database
from app.db.shadowing import attempts, progress
from app.schemas.shadowing import (
    AttemptHistoryOut,
    LessonProgressOut,
    ShadowingProgressResponse,
    ShadowingScoreOut,
)


def compute_streak(practice_days: set[date], today: date) -> int:
    """Count consecutive practice days ending today or yesterday."""
    if not practice_days:
        return 0
    cursor = today if today in practice_days else today - timedelta(days=1)
    if cursor not in practice_days:
        return 0
    streak = 0
    while cursor in practice_days:
        streak += 1
        cursor -= timedelta(days=1)
    return streak


class ShadowingRepository:
    """Persist and query learner-owned Shadowing attempts and lesson progress."""

    def __init__(self, database: Database) -> None:
        """Bind to the shared Database wrapper."""
        self.db = database

    def record_attempt(
        self,
        *,
        user_id: int,
        score: ShadowingScoreOut,
        sentence_index: int,
        total_sentences: int,
        audio_seconds: int,
        now: datetime | None = None,
    ) -> bool:
        """Save one scored attempt and upsert best per-sentence lesson progress."""
        timestamp = (now or datetime.now(UTC)).replace(tzinfo=None)
        missed = [
            item.expected
            for item in score.words
            if item.status in ("missing", "substituted") and item.expected
        ]
        try:
            with self.db.transaction() as conn:
                conn.execute(
                    attempts.insert().values(
                        UserId=user_id,
                        LessonId=score.lesson_id,
                        SentenceId=score.sentence_id,
                        Mode=score.mode,
                        Accuracy=score.accuracy,
                        Passed=score.passed,
                        SpeedRatio=score.speed_ratio,
                        AudioSeconds=max(audio_seconds, 1),
                        MissedWordsJson=json.dumps(missed, ensure_ascii=False),
                        FeedbackVi=score.feedback_vi,
                        CreatedAt=timestamp,
                    )
                )
                existing = (
                    conn.execute(
                        select(progress).where(
                            progress.c.UserId == user_id,
                            progress.c.LessonId == score.lesson_id,
                        )
                    )
                    .mappings()
                    .first()
                )
                best_scores: dict[str, float] = (
                    json.loads(existing["BestScoresJson"]) if existing else {}
                )
                missed_counts: dict[str, int] = (
                    json.loads(existing["MissedCountsJson"]) if existing else {}
                )
                prev_best = best_scores.get(score.sentence_id, -1.0)
                if score.accuracy > prev_best:
                    best_scores[score.sentence_id] = score.accuracy
                for word in missed:
                    missed_counts[word] = int(missed_counts.get(word, 0)) + 1

                next_index = (
                    min(sentence_index + 1, max(total_sentences - 1, 0))
                    if score.passed
                    else sentence_index
                )
                payload = {
                    "LastSentenceIndex": next_index,
                    "TotalSentences": max(total_sentences, 1),
                    "BestScoresJson": json.dumps(best_scores, ensure_ascii=False),
                    "MissedCountsJson": json.dumps(missed_counts, ensure_ascii=False),
                    "UpdatedAt": timestamp,
                }
                if existing is None:
                    conn.execute(
                        progress.insert().values(
                            UserId=user_id,
                            LessonId=score.lesson_id,
                            **payload,
                        )
                    )
                else:
                    conn.execute(
                        progress.update()
                        .where(
                            progress.c.UserId == user_id,
                            progress.c.LessonId == score.lesson_id,
                        )
                        .values(**payload)
                    )
            return True
        except (DBAPIError, NoSuchTableError, HTTPException):
            return False

    def get_progress(
        self,
        *,
        user_id: int,
        pass_threshold: float,
        today: date | None = None,
    ) -> ShadowingProgressResponse:
        """Read owner-scoped lesson progress, streak, speaking time and history."""
        ref_today = today or datetime.now(UTC).date()
        try:
            with self.db.transaction() as conn:
                prog_rows = (
                    conn.execute(
                        select(progress)
                        .where(progress.c.UserId == user_id)
                        .order_by(desc(progress.c.UpdatedAt))
                    )
                    .mappings()
                    .all()
                )
                totals_row = conn.execute(
                    select(
                        func.count(attempts.c.AttemptId),
                        func.coalesce(func.sum(attempts.c.AudioSeconds), 0),
                    ).where(attempts.c.UserId == user_id)
                ).one()
                total_attempts = int(totals_row[0] or 0)
                total_seconds = int(totals_row[1] or 0)

                recent_rows = (
                    conn.execute(
                        select(attempts)
                        .where(attempts.c.UserId == user_id)
                        .order_by(
                            desc(attempts.c.CreatedAt), desc(attempts.c.AttemptId)
                        )
                        .limit(20)
                    )
                    .mappings()
                    .all()
                )
                date_rows = conn.execute(
                    select(attempts.c.CreatedAt).where(attempts.c.UserId == user_id)
                ).all()
        except (DBAPIError, NoSuchTableError, HTTPException):
            return ShadowingProgressResponse(
                available=False,
                pass_threshold=pass_threshold,
            )

        practice_days = {
            row[0].date() if isinstance(row[0], datetime) else ref_today
            for row in date_rows
            if row[0] is not None
        }
        streak = compute_streak(practice_days, ref_today)

        global_missed: Counter[str] = Counter()
        lessons_out: list[LessonProgressOut] = []
        for row in prog_rows:
            best_scores: dict[str, float] = json.loads(row["BestScoresJson"])
            missed_counts: dict[str, int] = json.loads(row["MissedCountsJson"])
            for w, cnt in missed_counts.items():
                global_missed[w] += int(cnt)
            total_s = max(int(row["TotalSentences"]), 1)
            passed_s = sum(1 for sc in best_scores.values() if sc >= pass_threshold)
            completion_pct = round(min(100.0, (passed_s / total_s) * 100.0), 1)
            avg_acc = (
                round(sum(best_scores.values()) / len(best_scores), 1)
                if best_scores
                else 0.0
            )
            top_lesson_missed = [
                w
                for w, _ in sorted(
                    missed_counts.items(), key=lambda kv: (-int(kv[1]), kv[0])
                )[:8]
            ]
            updated = row["UpdatedAt"]
            lessons_out.append(
                LessonProgressOut(
                    lesson_id=str(row["LessonId"]),
                    last_sentence_index=int(row["LastSentenceIndex"]),
                    completed_sentences=passed_s,
                    total_sentences=total_s,
                    completion_percent=completion_pct,
                    average_accuracy=avg_acc,
                    best_scores={k: float(v) for k, v in best_scores.items()},
                    missed_words=top_lesson_missed,
                    updated_at=(
                        updated.isoformat()
                        if isinstance(updated, datetime)
                        else str(updated)
                    ),
                )
            )

        recent_out = [
            AttemptHistoryOut(
                attempt_id=int(r["AttemptId"]),
                lesson_id=str(r["LessonId"]),
                sentence_id=str(r["SentenceId"]),
                mode=("simultaneous" if r["Mode"] == "simultaneous" else "repeat"),
                accuracy=float(r["Accuracy"]),
                passed=bool(r["Passed"]),
                speed_ratio=float(r["SpeedRatio"]),
                audio_seconds=int(r["AudioSeconds"]),
                feedback_vi=str(r["FeedbackVi"]),
                created_at=(
                    r["CreatedAt"].isoformat()
                    if isinstance(r["CreatedAt"], datetime)
                    else str(r["CreatedAt"])
                ),
            )
            for r in recent_rows
        ]
        top_global_missed = [w for w, _ in global_missed.most_common(12)]
        return ShadowingProgressResponse(
            available=True,
            pass_threshold=pass_threshold,
            streak_days=streak,
            total_speaking_seconds=total_seconds,
            total_attempts=total_attempts,
            frequent_missed_words=top_global_missed,
            lessons=lessons_out,
            recent_attempts=recent_out,
        )
