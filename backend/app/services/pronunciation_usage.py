"""Durable daily attempt/second and cumulative credit counters (no audio/scores)."""

import sqlite3
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

from app.services.pronunciation_provider import PracticeError

RETENTION_DAYS = 7
CREDIT_SCOPE = "shadowing"


@dataclass
class Counter:
    """Reserved and consumed usage for one UTC dispatch day."""

    attempts: int = 0
    seconds: int = 0


@dataclass
class Day:
    """Costs attributed to the day the request was dispatched."""

    number: int
    seconds: int = 0
    users: dict[int, Counter] = field(default_factory=dict)


class UsageStore(Protocol):
    """Atomic daily and cumulative credit budget reservation/settlement."""

    def reserve(
        self,
        day_number: int,
        owner: int,
        duration: int,
        *,
        daily_attempts: int,
        daily_seconds: int,
        process_seconds: int,
        until_reset: int,
        credit_cost: int = 0,
        credit_limit: int | None = None,
    ) -> Day:
        """Reserve one attempt, rounded seconds and worst-case credits before call."""
        ...

    def settle(
        self,
        day_number: int,
        owner: int,
        *,
        duration: int,
        billed: int,
        successful: bool,
        reserved_credits: int = 0,
        billed_credits: int = 0,
    ) -> Day:
        """Reconcile actual seconds and credits after dispatch or failure."""
        ...

    def total_credits(self) -> int:
        """Return cumulative credits reserved/consumed across all days."""
        ...

    def snapshot(self, day_number: int) -> Day:
        """Return the current counts for one UTC day."""
        ...

    def close(self) -> None:
        """Release any underlying storage handle."""
        ...


class InMemoryUsageStore:
    """Ephemeral per-process counters used only in isolated unit tests."""

    def __init__(self, initial_day: int = 0) -> None:
        """Initialize empty daily and cumulative credit counters."""
        self.day = Day(initial_day)
        self._credits = 0

    def _for_day(self, day_number: int) -> Day:
        if self.day.number != day_number:
            self.day = Day(day_number)
        return self.day

    def reserve(
        self,
        day_number: int,
        owner: int,
        duration: int,
        *,
        daily_attempts: int,
        daily_seconds: int,
        process_seconds: int,
        until_reset: int,
        credit_cost: int = 0,
        credit_limit: int | None = None,
    ) -> Day:
        """Reserve one attempt, duration and cumulative credits in memory."""
        day = self._for_day(day_number)
        user = day.users.get(owner, Counter())
        if credit_limit is not None and self._credits + credit_cost > credit_limit:
            raise PracticeError("credit_limit_exhausted")
        if user.attempts >= daily_attempts:
            raise PracticeError("daily_attempts", retry_after=until_reset)
        if user.seconds + duration > daily_seconds:
            raise PracticeError("daily_seconds", retry_after=until_reset)
        if day.seconds + duration > process_seconds:
            raise PracticeError("service_budget", retry_after=until_reset)
        day.users[owner] = user
        user.attempts += 1
        user.seconds += duration
        day.seconds += duration
        self._credits += credit_cost
        return day

    def settle(
        self,
        day_number: int,
        owner: int,
        *,
        duration: int,
        billed: int,
        successful: bool,
        reserved_credits: int = 0,
        billed_credits: int = 0,
    ) -> Day:
        """Reconcile actual usage for the dispatch day and cumulative credits."""
        self._credits = max(0, self._credits + billed_credits - reserved_credits)
        if self.day.number != day_number:
            return self.day
        user = self.day.users.get(owner)
        if user is not None:
            user.attempts = max(0, user.attempts - int(not successful))
            user.seconds = max(0, user.seconds + billed - duration)
            if not user.attempts and not user.seconds:
                self.day.users.pop(owner, None)
        self.day.seconds = max(0, self.day.seconds + billed - duration)
        return self.day

    def total_credits(self) -> int:
        """Return cumulative credits in memory."""
        return self._credits

    def snapshot(self, day_number: int) -> Day:
        """Return the current day counters."""
        return self._for_day(day_number)

    def close(self) -> None:
        """No-op for in-memory store."""


class SqliteUsageStore:
    """SQLite usage counters storing only counts (daily attempts/seconds, credits)."""

    def __init__(self, path: Path) -> None:
        """Defer opening SQLite until the first budget operation."""
        self.path = path
        self._conn: sqlite3.Connection | None = None

    def _connect(self) -> sqlite3.Connection:
        if self._conn is not None:
            return self._conn
        self.path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(
            str(self.path),
            timeout=5.0,
            isolation_level=None,
            check_same_thread=False,
        )
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS pronunciation_daily_user (
                day_number INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                attempts INTEGER NOT NULL,
                seconds INTEGER NOT NULL,
                PRIMARY KEY (day_number, user_id)
            )
            """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS pronunciation_daily_process (
                day_number INTEGER PRIMARY KEY,
                seconds INTEGER NOT NULL
            )
            """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS pronunciation_total_credits (
                scope TEXT PRIMARY KEY,
                credits INTEGER NOT NULL
            )
            """)
        self._conn = conn
        return conn

    def _load_day(self, conn: sqlite3.Connection, day_number: int) -> Day:
        row = conn.execute(
            "SELECT seconds FROM pronunciation_daily_process WHERE day_number = ?",
            (day_number,),
        ).fetchone()
        total_seconds = int(row[0]) if row is not None else 0
        users: dict[int, Counter] = {}
        for user_id, attempts, secs in conn.execute(
            """
            SELECT user_id, attempts, seconds
            FROM pronunciation_daily_user
            WHERE day_number = ?
            """,
            (day_number,),
        ):
            users[int(user_id)] = Counter(attempts=int(attempts), seconds=int(secs))
        return Day(number=day_number, seconds=total_seconds, users=users)

    def _load_credits(self, conn: sqlite3.Connection) -> int:
        row = conn.execute(
            "SELECT credits FROM pronunciation_total_credits WHERE scope = ?",
            (CREDIT_SCOPE,),
        ).fetchone()
        return int(row[0]) if row is not None else 0

    def reserve(
        self,
        day_number: int,
        owner: int,
        duration: int,
        *,
        daily_attempts: int,
        daily_seconds: int,
        process_seconds: int,
        until_reset: int,
        credit_cost: int = 0,
        credit_limit: int | None = None,
    ) -> Day:
        """Atomically check and persist daily + cumulative credit reservation."""
        conn = self._connect()
        conn.execute("BEGIN IMMEDIATE")
        try:
            cutoff = day_number - RETENTION_DAYS
            conn.execute(
                "DELETE FROM pronunciation_daily_user WHERE day_number < ?", (cutoff,)
            )
            conn.execute(
                "DELETE FROM pronunciation_daily_process WHERE day_number < ?",
                (cutoff,),
            )
            used_credits = self._load_credits(conn)
            if credit_limit is not None and used_credits + credit_cost > credit_limit:
                conn.execute("ROLLBACK")
                raise PracticeError("credit_limit_exhausted")
            user_row = conn.execute(
                """
                SELECT attempts, seconds
                FROM pronunciation_daily_user
                WHERE day_number = ? AND user_id = ?
                """,
                (day_number, owner),
            ).fetchone()
            attempts = int(user_row[0]) if user_row is not None else 0
            user_secs = int(user_row[1]) if user_row is not None else 0
            proc_row = conn.execute(
                "SELECT seconds FROM pronunciation_daily_process WHERE day_number = ?",
                (day_number,),
            ).fetchone()
            proc_secs = int(proc_row[0]) if proc_row is not None else 0
            if attempts >= daily_attempts:
                conn.execute("ROLLBACK")
                raise PracticeError("daily_attempts", retry_after=until_reset)
            if user_secs + duration > daily_seconds:
                conn.execute("ROLLBACK")
                raise PracticeError("daily_seconds", retry_after=until_reset)
            if proc_secs + duration > process_seconds:
                conn.execute("ROLLBACK")
                raise PracticeError("service_budget", retry_after=until_reset)
            conn.execute(
                """
                INSERT INTO pronunciation_daily_user
                    (day_number, user_id, attempts, seconds)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(day_number, user_id) DO UPDATE SET
                    attempts = excluded.attempts,
                    seconds = excluded.seconds
                """,
                (day_number, owner, attempts + 1, user_secs + duration),
            )
            conn.execute(
                """
                INSERT INTO pronunciation_daily_process (day_number, seconds)
                VALUES (?, ?)
                ON CONFLICT(day_number) DO UPDATE SET
                    seconds = excluded.seconds
                """,
                (day_number, proc_secs + duration),
            )
            if credit_cost:
                conn.execute(
                    """
                    INSERT INTO pronunciation_total_credits (scope, credits)
                    VALUES (?, ?)
                    ON CONFLICT(scope) DO UPDATE SET
                        credits = excluded.credits
                    """,
                    (CREDIT_SCOPE, used_credits + credit_cost),
                )
            day = self._load_day(conn, day_number)
            conn.execute("COMMIT")
            return day
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise

    def settle(
        self,
        day_number: int,
        owner: int,
        *,
        duration: int,
        billed: int,
        successful: bool,
        reserved_credits: int = 0,
        billed_credits: int = 0,
    ) -> Day:
        """Atomically reconcile actual billed seconds, attempts and total credits."""
        conn = self._connect()
        conn.execute("BEGIN IMMEDIATE")
        try:
            user_row = conn.execute(
                """
                SELECT attempts, seconds
                FROM pronunciation_daily_user
                WHERE day_number = ? AND user_id = ?
                """,
                (day_number, owner),
            ).fetchone()
            if user_row is not None:
                attempts = max(0, int(user_row[0]) - int(not successful))
                user_secs = max(0, int(user_row[1]) + billed - duration)
                if attempts == 0 and user_secs == 0:
                    conn.execute(
                        """
                        DELETE FROM pronunciation_daily_user
                        WHERE day_number = ? AND user_id = ?
                        """,
                        (day_number, owner),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE pronunciation_daily_user
                        SET attempts = ?, seconds = ?
                        WHERE day_number = ? AND user_id = ?
                        """,
                        (attempts, user_secs, day_number, owner),
                    )
            proc_row = conn.execute(
                "SELECT seconds FROM pronunciation_daily_process WHERE day_number = ?",
                (day_number,),
            ).fetchone()
            if proc_row is not None:
                proc_secs = max(0, int(proc_row[0]) + billed - duration)
                if proc_secs == 0:
                    conn.execute(
                        "DELETE FROM pronunciation_daily_process WHERE day_number = ?",
                        (day_number,),
                    )
                else:
                    conn.execute(
                        """
                        UPDATE pronunciation_daily_process
                        SET seconds = ?
                        WHERE day_number = ?
                        """,
                        (proc_secs, day_number),
                    )
            if reserved_credits or billed_credits:
                used_credits = self._load_credits(conn)
                new_credits = max(0, used_credits + billed_credits - reserved_credits)
                conn.execute(
                    """
                    INSERT INTO pronunciation_total_credits (scope, credits)
                    VALUES (?, ?)
                    ON CONFLICT(scope) DO UPDATE SET
                        credits = excluded.credits
                    """,
                    (CREDIT_SCOPE, new_credits),
                )
            day = self._load_day(conn, day_number)
            conn.execute("COMMIT")
            return day
        except Exception:
            if conn.in_transaction:
                conn.execute("ROLLBACK")
            raise

    def total_credits(self) -> int:
        """Read cumulative credits used across all days."""
        conn = self._connect()
        return self._load_credits(conn)

    def snapshot(self, day_number: int) -> Day:
        """Read current counts for one UTC day without mutating state."""
        conn = self._connect()
        return self._load_day(conn, day_number)

    def close(self) -> None:
        """Close the SQLite connection if opened."""
        if self._conn is not None:
            self._conn.close()
            self._conn = None
