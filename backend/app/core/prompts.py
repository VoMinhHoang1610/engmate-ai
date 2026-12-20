"""Cache immutable versioned prompt files within the running application."""

from functools import lru_cache
from pathlib import Path

TUTOR_COACHING_PATH = (
    Path(__file__).resolve().parents[1] / "prompts" / "tutor-coaching.v1.txt"
)


@lru_cache(maxsize=8)
def read_prompt(path: Path) -> str:
    """Reload on process restart/version change, never cache user-authored content."""
    return path.read_text(encoding="utf-8")


def tutor_coaching(*, speech_transcript: bool = False) -> str:
    """Add shared teaching rules and identify transcript-only turns when applicable."""
    guidance = "\n\n" + read_prompt(TUTOR_COACHING_PATH)
    if speech_transcript:
        guidance += (
            "\nCurrent learner input source: Blaze speech-to-text transcript only.\n"
        )
    return guidance
