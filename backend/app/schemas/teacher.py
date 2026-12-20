"""Inputs and replies for a TOEIC session with Mate."""

from typing import Annotated, Literal

from pydantic import Field, model_validator

from app.schemas.chat import Input

START_SESSION = "[START_SESSION]"
LessonLevel = Literal["Beginner", "Intermediate", "Advanced"]
LessonMode = Literal[
    "FreeTalk",
    "Vocabulary",
    "Grammar",
    "Part1_Photos",
    "Part2_QuestionResponse",
    "Part3_Conversations",
    "Part4_Talks",
    "Part5_IncompleteSentences",
    "Part6_TextCompletion",
    "Part7_Reading",
    "MiniTest",
]
StudentMessage = Annotated[str, Field(min_length=1, max_length=2000)]


class TeacherSessionSettings(Input):
    """Settings chosen before the first lesson turn."""

    student_name: str = Field(min_length=1, max_length=60, pattern=r"^[^\r\n{}\[\]]+$")
    level: LessonLevel = "Beginner"
    target_score: int = Field(default=650, ge=10, le=990, multiple_of=5)
    mode: LessonMode = "FreeTalk"
    explain_in_vietnamese: bool = True


class TeacherExchange(Input):
    """A completed exchange, with a hidden learner message for the opening."""

    message: StudentMessage | None
    # Gemini bounds the reply in code points. Input also checks UTF-16 units.
    reply: str = Field(min_length=1, max_length=24000)


class TeacherTurn(Input):
    """Send the active settings and up to 19 prior exchanges."""

    settings: TeacherSessionSettings
    message: StudentMessage | None
    history: list[TeacherExchange] = Field(default_factory=list, max_length=19)

    @model_validator(mode="after")
    def validate_opening(self) -> "TeacherTurn":
        """Reserve the opening for a new session."""
        if self.message is None and self.history:
            raise ValueError("A session opening requires empty history.")
        return self
