"""Unit tests for single-container Render static SPA serving and MySQL SSL config."""

from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.core.config import Settings
from app.db.database import Database
from app.main import create_app


def _make_settings(tmp_path: Path, **overrides: Any) -> Settings:
    data: dict[str, Any] = {
        "llm_provider": "gemini",
        "voice_provider": "blaze",
        "blaze_local_demo": True,
        "avatar_storage_dir": tmp_path / "avatars",
        "static_frontend_dir": tmp_path / "dist",
    }
    data.update(overrides)
    return Settings(**data)


def test_static_frontend_serves_spa_vad_mime_and_keeps_api_404(tmp_path: Path) -> None:
    """Serve SPA, VAD MIME types, and JSON 404 for unknown API paths."""
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "vad").mkdir(parents=True)
    (dist / "index.html").write_text("<html><body>EngMate SPA</body></html>", "utf-8")
    (dist / "assets" / "app.js").write_text("console.log('ok');", "utf-8")
    (dist / "vad" / "ort.wasm").write_bytes(b"\x00asm")
    (dist / "vad" / "ort.mjs").write_text("export default {};", "utf-8")
    (dist / "vad" / "silero.onnx").write_bytes(b"ONNX")

    app = create_app(settings=_make_settings(tmp_path, static_frontend_dir=dist))
    with TestClient(app) as client:
        root = client.get("/")
        assert root.status_code == 200
        assert "EngMate SPA" in root.text
        assert root.headers["cache-control"] == "no-store"
        assert root.headers["x-content-type-options"] == "nosniff"
        assert "microphone=(self)" in root.headers["permissions-policy"]

        # SPA client-side route falls back to index.html
        spa_route = client.get("/vocabulary/stories")
        assert spa_route.status_code == 200
        assert "EngMate SPA" in spa_route.text

        # Immutable cache for hashed assets
        asset = client.get("/assets/app.js")
        assert asset.status_code == 200
        assert "immutable" in asset.headers["cache-control"]

        # Self-hosted Silero VAD assets get exact MIME types
        wasm = client.get("/vad/ort.wasm")
        assert wasm.status_code == 200
        assert wasm.headers["content-type"].startswith("application/wasm")
        assert "max-age=86400" in wasm.headers["cache-control"]

        mjs = client.get("/vad/ort.mjs")
        assert mjs.status_code == 200
        assert mjs.headers["content-type"].startswith("text/javascript")

        onnx = client.get("/vad/silero.onnx")
        assert onnx.status_code == 200
        assert onnx.headers["content-type"].startswith("application/octet-stream")

        # Unknown /api/* still returns JSON 404, never index.html
        missing_api = client.get("/api/does-not-exist")
        assert missing_api.status_code == 404
        assert missing_api.json()["detail"] == "Not found."

        # Existing /api/health remains routed to API
        health = client.get("/api/health")
        assert health.status_code == 200


def test_mysql_ssl_strips_ssl_mode_query_and_sets_ssl_context(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """Strip ?ssl-mode=REQUIRED from URL query and attach SSLContext."""
    captured: dict[str, Any] = {}

    def _raise_key_error(fkeys: Any, conn: Any) -> None:
        raise KeyError("TABLENAME")

    def fake_create_engine(url: Any, **kwargs: Any) -> Any:
        captured["url"] = url
        captured["kwargs"] = kwargs
        dialect = SimpleNamespace(_correct_for_mysql_bugs_88718_96365=_raise_key_error)
        return SimpleNamespace(dispose=lambda: None, dialect=dialect)

    monkeypatch.setattr("app.db.database.create_engine", fake_create_engine)
    settings = Settings(
        llm_provider="gemini",
        voice_provider="blaze",
        database_mysql_url=SecretStr(
            "mysql+pymysql://user:pass@cloud.example.com:25060/"
            "EngMateAI?charset=utf8mb4&ssl-mode=REQUIRED"
        ),
        database_mysql_ssl="no-verify",
        jwt_secret=SecretStr("x" * 32),
        avatar_storage_dir=tmp_path / "avatars",
    )
    db = Database(settings)
    engine = db.get_engine()

    assert "ssl-mode" not in captured["url"].query
    assert "ssl_mode" not in captured["url"].query
    ssl_ctx = captured["kwargs"]["connect_args"]["ssl"]
    assert ssl_ctx.check_hostname is False
    # TiDB reflection KeyError('TABLENAME') is safely suppressed on the dialect.
    engine.dialect._correct_for_mysql_bugs_88718_96365([], None)  # type: ignore[attr-defined]


def test_repository_update_increments_version_when_no_triggers_enabled(
    tmp_path: Path,
) -> None:
    """TiDB no-trigger mode adds Version = Version + 1 in UPDATE statements."""
    from sqlalchemy import Column, Integer, MetaData, String, Table, create_engine

    from app.db.repository import Repository

    engine = create_engine("sqlite:///:memory:")
    meta = MetaData()
    table = Table(
        "HoSoNguoiHoc",
        meta,
        Column("UserId", Integer, primary_key=True),
        Column("DisplayName", String(60), nullable=False),
        Column("Version", Integer, nullable=False),
    )
    meta.create_all(engine)

    settings = Settings(
        llm_provider="gemini",
        voice_provider="blaze",
        blaze_local_demo=True,
        database_mysql_no_triggers=True,
        avatar_storage_dir=tmp_path / "avatars",
    )
    with engine.begin() as conn:
        conn.execute(table.insert().values(UserId=1, DisplayName="Old", Version=1))
        db = Database(settings, connection=conn)
        db.mysql = True
        db.models.table = lambda name, connection: table  # type: ignore[method-assign]
        repo = Repository(db, conn)
        updated = repo.update(
            "LearnerProfiles",
            {"UserId": 1, "Version": 1},
            {"DisplayName": "New"},
        )
        assert updated["DisplayName"] == "New"
        assert updated["Version"] == 2
    engine.dispose()
