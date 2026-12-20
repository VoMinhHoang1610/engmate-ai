"""Build Mate's TOEIC turns on the shared Gemini client."""

from asyncio import timeout
from pathlib import Path

from fastapi import HTTPException

from app.core.prompts import read_prompt, tutor_coaching
from app.llm.base import ContextMessage, LLMClient
from app.llm.gemini import GeminiLLMClient
from app.schemas.ai import Level
from app.schemas.teacher import START_SESSION, LessonLevel, TeacherTurn

PROMPT_PATH = Path(__file__).resolve().parents[1] / "prompts" / "toeic-teacher.v1.txt"
CEFR_LEVEL: dict[LessonLevel, Level] = {
    "Beginner": "A2",
    "Intermediate": "B1",
    "Advanced": "B2",
}


async def teach_toeic(data: TeacherTurn, client: LLMClient) -> str:
    """Send the versioned instructions and an ordered window of complete exchanges."""
    if not isinstance(client, GeminiLLMClient):
        raise HTTPException(503, "Mate cần nhà cung cấp Gemini để luyện TOEIC.")
    settings = data.settings
    replacements = {
        "StudentName": settings.student_name,
        "Level": settings.level,
        "TargetScore": str(settings.target_score),
        "Mode": settings.mode,
        "ExplainInVietnamese": str(settings.explain_in_vietnamese).lower(),
    }
    prompt = read_prompt(PROMPT_PATH)
    for name, value in replacements.items():
        prompt = prompt.replace("{" + name + "}", value)

    history: list[ContextMessage] = []
    for exchange in data.history:
        history.extend(
            [
                {"role": "user", "content": exchange.message or START_SESSION},
                {"role": "assistant", "content": exchange.reply},
            ]
        )

    try:
        async with timeout(30):
            reply = await client.generate(
                data.message or START_SESSION,
                CEFR_LEVEL[settings.level],
                prompt + tutor_coaching(),
                history,
                temperature=0.7,
            )
    except TimeoutError:
        raise HTTPException(504, "Gemini phản hồi quá thời gian cho phép.") from None
    if not reply.strip():
        raise HTTPException(502, "Gemini chưa gửi câu trả lời.")
    return reply
