"""Keep pronunciation guidance and input evidence consistent across rooms."""

from unittest.mock import AsyncMock

import pytest

from app.core.config import Settings
from app.core.prompts import tutor_coaching
from app.llm.gemini import GeminiLLMClient
from app.schemas.teacher import TeacherSessionSettings, TeacherTurn
from app.services.toeic_teacher import teach_toeic


def test_only_transcribed_voice_turns_receive_the_source_marker() -> None:
    """Typed and native turns share the teaching guidance without claiming STT."""
    typed_guidance = tutor_coaching()
    voice_guidance = tutor_coaching(speech_transcript=True)
    assert "Current learner input source:" not in typed_guidance
    assert (
        voice_guidance
        == typed_guidance
        + "\nCurrent learner input source: Blaze speech-to-text transcript only.\n"
    )
    assert "actual audio-based assessment" in voice_guidance


@pytest.mark.anyio
async def test_toeic_room_sends_coaching_as_system_instructions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Keep the greeting and SAY/NOTE contract while adding coaching."""
    client = GeminiLLMClient(Settings())
    reply = "[SAY]Hello Linh![/SAY][NOTE][/NOTE]"
    generate = AsyncMock(return_value=reply)
    monkeypatch.setattr(client, "generate", generate)
    turn = TeacherTurn(
        settings=TeacherSessionSettings(student_name="Linh"), message=None
    )

    assert await teach_toeic(turn, client) == reply
    call = generate.await_args
    assert call is not None
    message, _, system, _ = call.args
    assert message == "[START_SESSION]"
    assert "Model and coach pronunciation" in system
    assert "In MiniTest, confirm an ambiguous answer without hints" in system
    assert "## OUTPUT FORMAT (strict)" in system
    assert "Current learner input source:" not in system
