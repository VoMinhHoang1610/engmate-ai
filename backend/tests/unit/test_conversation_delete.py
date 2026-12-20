"""Unit tests for deleting single and all conversations via API and service."""

from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import (
    BigInteger,
    Column,
    DateTime,
    Integer,
    MetaData,
    String,
    Table,
    Text,
    create_engine,
    select,
)

from app.api.chat_routes import current_user
from app.core.config import Settings
from app.db import learning as learning_db
from app.db.database import Database
from app.main import create_app


def _build_sqlite_chat_db(tmp_path: Path) -> tuple[Database, dict[str, Table]]:
    engine = create_engine(
        f"sqlite:///{tmp_path / 'chat.sqlite3'}",
        connect_args={"check_same_thread": False},
    )
    meta = MetaData()
    users = Table(
        "NguoiDung",
        meta,
        Column("UserId", Integer, primary_key=True),
        Column("Username", String(64), nullable=False),
    )
    sessions = Table(
        "PhienHoc",
        meta,
        Column("StudySessionId", Integer, primary_key=True),
        Column("UserId", BigInteger, nullable=False),
        Column("ClientRequestId", String(36), nullable=False),
        Column("ActivityType", String(32), nullable=False),
        Column("Status", String(16), nullable=False),
    )
    conversations = Table(
        "HoiThoai",
        meta,
        Column("ConversationId", Integer, primary_key=True),
        Column("StudySessionId", BigInteger, nullable=False),
        Column("UserId", BigInteger, nullable=False),
        Column("Title", String(120), nullable=False),
        Column("CefrLevel", String(8), nullable=False),
        Column("CreatedAt", DateTime, nullable=False),
    )
    messages = Table(
        "TinNhan",
        meta,
        Column("MessageId", Integer, primary_key=True),
        Column("ConversationId", BigInteger, nullable=False),
        Column("UserId", BigInteger, nullable=False),
        Column("SequenceNumber", Integer, nullable=False),
        Column("Role", String(16), nullable=False),
        Column("Content", Text, nullable=False),
        Column("Status", String(16), nullable=False),
        Column("CreatedAt", DateTime, nullable=False),
    )
    evaluations = Table(
        "DanhGiaAI",
        meta,
        Column("EvaluationId", Integer, primary_key=True),
        Column("UserId", BigInteger, nullable=False),
        Column("MessageId", BigInteger, nullable=True),
        Column("Status", String(16), nullable=False),
        Column("CompletedAt", DateTime, nullable=True),
    )
    meta.create_all(engine)
    learning_db.metadata.create_all(engine)

    tables = {
        "Users": users,
        "StudySessions": sessions,
        "Conversations": conversations,
        "Messages": messages,
        "AIEvaluations": evaluations,
    }
    settings = Settings(
        llm_provider="gemini",
        voice_provider="blaze",
        blaze_local_demo=True,
        avatar_storage_dir=tmp_path / "avatars",
    )
    db = Database(settings)
    db.mysql = True
    db.engine = engine
    db.models.table = lambda name, connection: tables[name]  # type: ignore[method-assign]
    return db, tables


def _seed_conversation(
    db: Database,
    tables: dict[str, Table],
    *,
    user_id: int,
    conv_id: int,
    session_id: int,
    msg_status: str = "completed",
    bind_lesson: str | None = None,
) -> None:
    ts = datetime.now(UTC)
    with db.get_engine().begin() as conn:
        if not conn.execute(
            select(tables["Users"]).where(tables["Users"].c.UserId == user_id)
        ).first():
            conn.execute(
                tables["Users"].insert().values(UserId=user_id, Username=f"u{user_id}")
            )
        conn.execute(
            tables["StudySessions"]
            .insert()
            .values(
                StudySessionId=session_id,
                UserId=user_id,
                ClientRequestId=f"req-{session_id}",
                ActivityType="conversation",
                Status="in_progress",
            )
        )
        conn.execute(
            tables["Conversations"]
            .insert()
            .values(
                ConversationId=conv_id,
                StudySessionId=session_id,
                UserId=user_id,
                Title=f"Chat {conv_id}",
                CefrLevel="A2",
                CreatedAt=ts,
            )
        )
        msg_base = conv_id * 10
        conn.execute(
            tables["Messages"]
            .insert()
            .values(
                [
                    {
                        "MessageId": msg_base + 1,
                        "ConversationId": conv_id,
                        "UserId": user_id,
                        "SequenceNumber": 1,
                        "Role": "user",
                        "Content": "Hello",
                        "Status": "completed",
                        "CreatedAt": ts,
                    },
                    {
                        "MessageId": msg_base + 2,
                        "ConversationId": conv_id,
                        "UserId": user_id,
                        "SequenceNumber": 2,
                        "Role": "assistant",
                        "Content": "Hi!" if msg_status == "completed" else "",
                        "Status": msg_status,
                        "CreatedAt": ts,
                    },
                ]
            )
        )
        conn.execute(
            tables["AIEvaluations"]
            .insert()
            .values(
                EvaluationId=conv_id,
                UserId=user_id,
                MessageId=msg_base + 1,
                Status=msg_status,
                CompletedAt=ts if msg_status == "completed" else None,
            )
        )
        if bind_lesson:
            conn.execute(
                learning_db.bindings.insert().values(
                    UserId=user_id, ConversationId=conv_id, LessonId=bind_lesson
                )
            )
            conn.execute(
                learning_db.progress.insert().values(
                    UserId=user_id,
                    LessonId=bind_lesson,
                    ConversationId=conv_id,
                    Phase=2,
                    Completed=True,
                    CheckCorrect=2,
                    CheckTotal=2,
                    ReviewDue=None,
                )
            )
            conn.execute(
                learning_db.receipts.insert().values(
                    UserId=user_id,
                    RequestId=f"start-{conv_id}",
                    Kind="start",
                    PayloadHash="h",
                    ResultJson="{}",
                )
            )


def _client_for(db: Database, active_user_id: int = 1) -> tuple[TestClient, Any]:
    app = create_app(db.settings, db)
    app.dependency_overrides[current_user] = lambda: {
        "UserId": active_user_id,
        "Username": f"u{active_user_id}",
    }
    return TestClient(app), app


def test_delete_single_conversation_cleans_dependents_and_preserves_other_data(
    tmp_path: Path,
) -> None:
    """DELETE /api/conversations/{id} removes owned rows and unlinks learning."""
    db, tables = _build_sqlite_chat_db(tmp_path)
    _seed_conversation(
        db, tables, user_id=1, conv_id=10, session_id=100, bind_lesson="foundation-01"
    )
    _seed_conversation(db, tables, user_id=1, conv_id=11, session_id=101)
    _seed_conversation(db, tables, user_id=2, conv_id=20, session_id=200)

    client, _ = _client_for(db, active_user_id=1)
    with client:
        # Cannot delete another user's conversation -> 404
        assert client.delete("/api/conversations/20").status_code == 404
        # Delete owned conversation 10 -> 204
        res = client.delete("/api/conversations/10")
        assert res.status_code == 204
        # Deleting again -> 404
        assert client.delete("/api/conversations/10").status_code == 404

    with db.get_engine().connect() as conn:
        remaining_convs = [
            r[0] for r in conn.execute(select(tables["Conversations"].c.ConversationId))
        ]
        assert sorted(remaining_convs) == [11, 20]
        remaining_msgs = [
            r[0] for r in conn.execute(select(tables["Messages"].c.ConversationId))
        ]
        assert 10 not in remaining_msgs
        remaining_evals = [
            r[0] for r in conn.execute(select(tables["AIEvaluations"].c.EvaluationId))
        ]
        assert sorted(remaining_evals) == [11, 20]
        remaining_sessions = [
            r[0] for r in conn.execute(select(tables["StudySessions"].c.StudySessionId))
        ]
        assert sorted(remaining_sessions) == [101, 200]
        # Learning progress kept Completed=True, only ConversationId unlinked to None
        prog = (
            conn.execute(
                select(learning_db.progress).where(learning_db.progress.c.UserId == 1)
            )
            .mappings()
            .one()
        )
        assert prog["Completed"] is True
        assert prog["ConversationId"] is None
        assert (
            conn.execute(
                select(learning_db.bindings).where(learning_db.bindings.c.UserId == 1)
            ).first()
            is None
        )
        assert (
            conn.execute(
                select(learning_db.receipts).where(learning_db.receipts.c.UserId == 1)
            ).first()
            is None
        )
    db.close()


def test_delete_rejects_active_voice_streaming_or_pending_turn(tmp_path: Path) -> None:
    """Reject single and bulk deletion with 409 while voice or chat turn is active."""
    db, tables = _build_sqlite_chat_db(tmp_path)
    _seed_conversation(db, tables, user_id=1, conv_id=10, session_id=100)
    _seed_conversation(
        db, tables, user_id=1, conv_id=12, session_id=102, msg_status="pending"
    )

    client, app = _client_for(db, active_user_id=1)
    with client:
        # Pending turn < 90s blocks single and bulk delete
        assert client.delete("/api/conversations/12").status_code == 409
        assert client.delete("/api/conversations").status_code == 409

        # Active voice session blocks single and bulk delete
        app.state.voice.sessions["v1"] = SimpleNamespace(user_id=1, conversation_id=10)
        assert client.delete("/api/conversations/10").status_code == 409
        assert client.delete("/api/conversations").status_code == 409
        app.state.voice.sessions.clear()

        # Active in-flight chat_jobs task blocks single and bulk delete
        app.state.chat_jobs[(1, 10)] = object()
        assert client.delete("/api/conversations/10").status_code == 409
        assert client.delete("/api/conversations").status_code == 409
        app.state.chat_jobs.clear()
    db.close()


def test_delete_all_conversations_clears_only_caller_history(tmp_path: Path) -> None:
    """DELETE /api/conversations deletes caller conversations and spares others."""
    db, tables = _build_sqlite_chat_db(tmp_path)
    _seed_conversation(db, tables, user_id=1, conv_id=10, session_id=100)
    _seed_conversation(db, tables, user_id=1, conv_id=11, session_id=101)
    _seed_conversation(db, tables, user_id=2, conv_id=20, session_id=200)

    client, _ = _client_for(db, active_user_id=1)
    with client:
        res = client.delete("/api/conversations")
        assert res.status_code == 200
        assert res.json() == {"deleted_count": 2}
        # Idempotent when empty
        empty_res = client.delete("/api/conversations")
        assert empty_res.status_code == 200
        assert empty_res.json() == {"deleted_count": 0}

    with db.get_engine().connect() as conn:
        remaining = [
            r[0] for r in conn.execute(select(tables["Conversations"].c.ConversationId))
        ]
        assert remaining == [20]
    db.close()
