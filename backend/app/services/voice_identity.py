"""Build bounded voice persona instructions from the selected speaker metadata."""

from pathlib import Path
from typing import Literal

from app.core.prompts import read_prompt

PROMPT_PATH = Path(__file__).resolve().parents[1] / "prompts" / "voice-identity.v1.txt"


def voice_instructions(gender: Literal["male", "female"] | None) -> str:
    """Keep Mate's friendly companion identity consistent regardless of voice gender."""
    return read_prompt(PROMPT_PATH).format(
        gender=gender or "not labeled by gender",
        name="Mate",
        pronoun="mình",
    )
