"""Unit tests for per-user learner memory and persona.v9 playful banter rules."""

from collections.abc import AsyncIterator
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from app.core.prompts import read_prompt
from app.llm.base import ContextMessage
from app.schemas.ai import Level
from app.services.conversations import PROMPT_PATH, PROMPT_VERSION
from app.services.memory import (
    MAX_INTERESTS,
    LearnerMemory,
    LearnerMemoryService,
    parse_memory_patch,
)


class _FakeLLM:
    def __init__(self, output: str) -> None:
        self.generate = AsyncMock(return_value=output)

    async def stream(
        self,
        message: str,
        level: Level,
        prompt: str,
        history: list[ContextMessage],
    ) -> AsyncIterator[str]:
        yield message


def test_persona_v9_includes_playful_banter_and_memory_guidance() -> None:
    """Active persona version is v9 with friendly teasing and memory rules."""
    assert PROMPT_VERSION == "persona.v9"
    text = read_prompt(PROMPT_PATH)
    assert "Playful, warm banter" in text
    assert "Using learner memory naturally" in text
    assert "Version: 9." in text


def test_memory_merge_dedupes_and_bounds_lists() -> None:
    """Merging ignores duplicates case-insensitively and caps list lengths."""
    memory = LearnerMemory()
    assert memory.is_empty()
    changed = memory.merge(
        {
            "interests": ["football", "Football", "gaming"],
            "recurring_mistakes": ["Using 'go' instead of 'went'"],
            "learned_words": ["commute", "reschedule"],
            "notes": ["Prepares for IT interview"],
        }
    )
    assert changed is True
    assert memory.interests == ["football", "gaming"]
    assert memory.updated_at is not None

    # Adding the exact same facts again should be a no-op.
    assert (
        memory.merge(
            {
                "interests": ["FOOTBALL"],
                "learned_words": ["Commute"],
            }
        )
        is False
    )

    # Exceeding the limit keeps newest items.
    memory.merge({"interests": [f"topic-{i}" for i in range(MAX_INTERESTS + 3)]})
    assert len(memory.interests) == MAX_INTERESTS
    assert memory.interests[-1] == f"topic-{MAX_INTERESTS + 2}"


def test_memory_service_persists_formats_and_clears(tmp_path: Path) -> None:
    """Service stores memory atomically per user and emits a compact prompt block."""
    service = LearnerMemoryService(tmp_path)
    assert service.prompt_block(42) == ""

    mem = service.get(42)
    mem.merge(
        {
            "interests": ["sci-fi movies"],
            "recurring_mistakes": ["yesterday I go -> yesterday I went"],
            "learned_words": ["awesome"],
        }
    )
    service.save(42, mem)

    loaded = service.get(42)
    assert loaded.interests == ["sci-fi movies"]
    block = service.prompt_block(42)
    assert "What you remember about this learner" in block
    assert "sci-fi movies" in block
    assert "yesterday I go -> yesterday I went" in block

    # Other users do not see user 42's memory.
    assert service.get(99).is_empty()

    service.clear(42)
    assert service.get(42).is_empty()


def test_parse_memory_patch_handles_json_and_invalid_output() -> None:
    """Extractor parser tolerates surrounding markdown fences and rejects junk."""
    assert parse_memory_patch('{"interests": ["music"]}') == {"interests": ["music"]}
    fenced = '```json\n{"learned_words": ["deadline"]}\n```'
    assert parse_memory_patch(fenced) == {"learned_words": ["deadline"]}
    assert parse_memory_patch("not json at all") is None
    assert parse_memory_patch("[1, 2, 3]") is None


@pytest.mark.anyio
async def test_extract_and_merge_saves_new_facts(tmp_path: Path) -> None:
    """Background extraction saves only new structured facts from the LLM output."""
    service = LearnerMemoryService(tmp_path)
    client = _FakeLLM(
        '{"interests": ["traveling to Japan"], '
        '"recurring_mistakes": ["forgetting past tense of go"], '
        '"learned_words": ["itinerary"], "notes": []}'
    )
    updated = await service.extract_and_merge(
        7,
        "Yesterday I go to read about traveling to Japan.",
        "Nice! Quick tip: use 'went' for past tense, and 'itinerary' is great here.",
        client,  # type: ignore[arg-type]
    )
    assert updated is True
    saved = service.get(7)
    assert "traveling to Japan" in saved.interests
    assert "itinerary" in saved.learned_words
    assert "forgetting past tense of go" in saved.recurring_mistakes
