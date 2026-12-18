"""Authored shadowing content and semantic-boundary checks."""

import re
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

ROOT = Path(__file__).resolve().parents[1] / "content"
FUNCTION_WORDS = frozenset(
    "a an the at in on of with from by near to during up out "
    "my your their our its i we he she they".split()
)
PHRASAL_VERBS = frozenset({"check in"})


class Content(BaseModel):
    """Strict authored content with no unspecified fields."""

    model_config = ConfigDict(extra="forbid", strict=True, str_min_length=1)


class Chunk(Content):
    """Canonical practice reference."""

    id: str
    text: str


class SingleWord(Chunk):
    """Independent single-word practice."""

    translation_vi: str


class Sentence(Content):
    """A translated sentence split into authored groups."""

    id: str
    index: int = Field(default=0, ge=0)
    sentence: str
    translation_vi: str
    start_ms: int = Field(default=0, ge=0)
    end_ms: int = Field(default=3000, gt=0)
    chunks: list[Chunk] = Field(min_length=1)
    tips: list[str]
    collocations: list[str]


class ReadingLesson(Content):
    """A cohesive multi-sentence reading passage paired with a video source."""

    id: str
    order: int = Field(ge=1, le=10)
    title: str
    title_vi: str
    topic_vi: str
    focus_vi: str
    youtube_id: str = Field(pattern=r"^[A-Za-z0-9_-]{11}$")
    youtube_title: str
    youtube_channel: str
    youtube_start: int = Field(default=0, ge=0)
    sentence_ids: list[str] = Field(min_length=2, max_length=6)


class LessonSet(Content):
    """One CEFR practice set."""

    id: str
    level: Literal["A1", "A2", "B1", "B2", "C1"]
    title_vi: str = "Luyện đọc Shadowing"
    description_vi: str = "Nghe mẫu, nhại theo từng cụm hoặc cả câu."
    lessons: list[ReadingLesson] = Field(default_factory=list, max_length=10)
    sentences: list[Sentence] = Field(min_length=1, max_length=60)


class Catalog(Content):
    """Versioned multi-level catalog."""

    label: Literal["AI tạo, chưa thẩm định"]
    sets: list[LessonSet] = Field(min_length=1, max_length=5)
    words: list[SingleWord]


class Tip(Content):
    """An IPA key and a Vietnamese practice cue."""

    phone: str
    tip_vi: str = Field(max_length=240)


class Tips(Content):
    """Annotated learner tips."""

    label: Literal["AI tạo, chưa thẩm định"]
    tips: list[Tip]


def tokens(text: str) -> list[str]:
    """Ignore edge punctuation for boundary checks only."""
    return re.findall(r"[\w]+(?:['’-][\w]+)*", text.casefold())


def validate(catalog: Catalog, tips: Tips) -> dict[tuple[str, str], str]:
    """Validate references, literal reconstruction and protected word groups."""
    refs: dict[tuple[str, str], str] = {}
    errors: list[str] = []
    ids: list[str] = []
    sounds = {tip.phone for tip in tips.tips}
    if len(sounds) != len(tips.tips):
        errors.append("Duplicate IPA key")
    for group in catalog.sets:
        ids.append(group.id)
        group_sentence_ids = {row.id for row in group.sentences}
        for lesson in group.lessons:
            ids.append(lesson.id)
            if not set(lesson.sentence_ids).issubset(group_sentence_ids):
                errors.append(f"{lesson.id}: unknown sentence_ids")
        for row in group.sentences:
            ids.append(row.id)
            refs[row.id, row.id] = row.sentence
            parts = [c.text for c in row.chunks]
            if " ".join(parts) != row.sentence or not sounds.issuperset(row.tips):
                errors.append(f"{row.id}: invalid sentence or tip reference")
            boundaries: set[int] = set()
            flattened: list[str] = []
            for chunk in row.chunks:
                words = tokens(chunk.text)
                if not 1 <= len(words) <= 4 or (
                    words[-1] in FUNCTION_WORDS and " ".join(words) not in PHRASAL_VERBS
                ):
                    errors.append(f"{chunk.id}: invalid boundary in {chunk.text!r}")
                flattened.extend(words)
                boundaries.add(len(flattened))
                refs[row.id, chunk.id] = chunk.text
                ids.append(chunk.id)
            for phrase in set(row.collocations) | PHRASAL_VERBS:
                phrase_words = tokens(phrase)
                starts = [
                    i
                    for i in range(len(flattened))
                    if flattened[i : i + len(phrase_words)] == phrase_words
                ]
                if (
                    not phrase_words
                    or (not starts and phrase in row.collocations)
                    or any(
                        i < b < i + len(phrase_words)
                        for i in starts
                        for b in boundaries
                    )
                ):
                    errors.append(f"{row.id}: broken collocation {phrase!r}")
    for word in catalog.words:
        if len(tokens(word.text)) != 1:
            errors.append(f"{word.id}: invalid single word")
        ids.append(word.id)
        refs[word.id, word.id] = word.text
    if len(ids) != len(set(ids)):
        errors.append("Duplicate content ID")
    if errors:
        raise ValueError("\n".join(errors))
    return refs


@lru_cache(maxsize=1)
def content() -> tuple[Catalog, Tips, dict[tuple[str, str], str]]:
    """Load local UTF-8 assets once per worker."""
    catalog = Catalog.model_validate_json((ROOT / "shadowing.v1.json").read_bytes())
    tips = Tips.model_validate_json((ROOT / "pronunciation-tips.v1.json").read_bytes())
    return catalog, tips, validate(catalog, tips)
