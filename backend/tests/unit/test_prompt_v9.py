"""Unit checks for persona.v9 comprehensive English-tutor scope and boundaries."""

from pathlib import Path

from app.core.prompts import read_prompt
from app.services import conversations

PROMPTS = Path(__file__).resolve().parents[2] / "app" / "prompts"


def test_v9_relaxes_scope_to_comprehensive_english_tutor() -> None:
    """Ensure study plans, roadmaps, methods and all English skills are in scope."""
    assert conversations.PROMPT_VERSION == "persona.v9"
    assert conversations.PROMPT_PATH == PROMPTS / "persona.v9.txt"
    prompt = read_prompt(conversations.PROMPT_PATH)

    for required in (
        "Act as a comprehensive personal English tutor.",
        "Every topic, question or request related to learning, studying, "
        "practicing, planning, understanding or improving English is in scope",
        "personalized daily, weekly or long-term English study plans and "
        "learning roadmaps",
        "effective study methods, schedules, habit building, memory techniques",
        "spaced repetition, shadowing and active recall",
        "phrasal verbs, idioms, collocations, slang, register",
        "TOEIC, IELTS and general English exam strategies",
        "free English role-play on any safe topic",
        "never as unrelated personal or specialist advice",
        "Do not use Markdown emphasis",
        "provide exactly N distinct English words",
        "never guess, hint at or supply an answer",
        "Safety exception",
        "Version: 9.",
    ):
        assert required in prompt

    # Old narrow whitelist wording that caused study-plan refusals must be gone.
    assert "Help only with English vocabulary, grammar" not in prompt
