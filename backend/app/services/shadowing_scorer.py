"""Pure normalization, word-level Levenshtein alignment and friend feedback."""

from __future__ import annotations

import re

from app.schemas.shadowing import (
    ShadowingMode,
    ShadowingScoreOut,
    ShadowingScoringMode,
    WordAlignment,
)

CONTRACTIONS: dict[str, tuple[str, ...]] = {
    "i'm": ("i", "am"),
    "you're": ("you", "are"),
    "we're": ("we", "are"),
    "they're": ("they", "are"),
    "he's": ("he", "is"),
    "she's": ("she", "is"),
    "it's": ("it", "is"),
    "that's": ("that", "is"),
    "there's": ("there", "is"),
    "what's": ("what", "is"),
    "who's": ("who", "is"),
    "where's": ("where", "is"),
    "here's": ("here", "is"),
    "how's": ("how", "is"),
    "i've": ("i", "have"),
    "you've": ("you", "have"),
    "we've": ("we", "have"),
    "they've": ("they", "have"),
    "i'll": ("i", "will"),
    "you'll": ("you", "will"),
    "he'll": ("he", "will"),
    "she'll": ("she", "will"),
    "we'll": ("we", "will"),
    "they'll": ("they", "will"),
    "it'll": ("it", "will"),
    "i'd": ("i", "would"),
    "you'd": ("you", "would"),
    "he'd": ("he", "would"),
    "she'd": ("she", "would"),
    "we'd": ("we", "would"),
    "they'd": ("they", "would"),
    "let's": ("let", "us"),
    "can't": ("can", "not"),
    "cannot": ("can", "not"),
    "won't": ("will", "not"),
    "shan't": ("shall", "not"),
    "don't": ("do", "not"),
    "doesn't": ("does", "not"),
    "didn't": ("did", "not"),
    "isn't": ("is", "not"),
    "aren't": ("are", "not"),
    "wasn't": ("was", "not"),
    "weren't": ("were", "not"),
    "haven't": ("have", "not"),
    "hasn't": ("has", "not"),
    "hadn't": ("had", "not"),
    "wouldn't": ("would", "not"),
    "couldn't": ("could", "not"),
    "shouldn't": ("should", "not"),
    "mustn't": ("must", "not"),
    "gonna": ("going", "to"),
    "wanna": ("want", "to"),
    "o'clock": ("oclock",),
}

# True orthographic & ordinal equivalents ONLY — strictly zero phonetic near-misses!
EQUIVALENT_CANONICAL: dict[str, str] = {
    "practise": "practice",
    "practising": "practicing",
    "practised": "practiced",
    "colour": "color",
    "colours": "colors",
    "favourite": "favorite",
    "favourites": "favorites",
    "behaviour": "behavior",
    "honour": "honor",
    "neighbour": "neighbor",
    "neighbours": "neighbors",
    "organise": "organize",
    "organised": "organized",
    "organising": "organizing",
    "organisation": "organization",
    "realise": "realize",
    "realised": "realized",
    "recognise": "recognize",
    "recognised": "recognized",
    "apologise": "apologize",
    "apologised": "apologized",
    "analyse": "analyze",
    "analysed": "analyzed",
    "centre": "center",
    "centres": "centers",
    "theatre": "theater",
    "theatres": "theaters",
    "metre": "meter",
    "metres": "meters",
    "litre": "liter",
    "travelling": "traveling",
    "travelled": "traveled",
    "traveller": "traveler",
    "cancelling": "canceling",
    "cancelled": "canceled",
    "modelling": "modeling",
    "labelled": "labeled",
    "programme": "program",
    "programmes": "programs",
    "catalogue": "catalog",
    "dialogue": "dialog",
    "grey": "gray",
    "ok": "okay",
    "mr": "mister",
    "mrs": "missus",
    "dr": "doctor",
    "1st": "first",
    "2nd": "second",
    "3rd": "third",
    "4th": "fourth",
    "5th": "fifth",
    "6th": "sixth",
    "7th": "seventh",
    "8th": "eighth",
    "9th": "ninth",
    "10th": "tenth",
    "11th": "eleventh",
    "12th": "twelfth",
    "20th": "twentieth",
}

EASY_HESITATION_FILLERS: frozenset[str] = frozenset({"um", "uh", "erm", "ah"})

ONES = (
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
)
TENS = (
    "",
    "",
    "twenty",
    "thirty",
    "forty",
    "fifty",
    "sixty",
    "seventy",
    "eighty",
    "ninety",
)


def _number_to_words(value: int) -> list[str]:
    """Convert non-negative integers 0..9999 into canonical English number words."""
    if value < 20:
        return [ONES[value]]
    if value < 100:
        q, r = divmod(value, 10)
        return [TENS[q]] if r == 0 else [TENS[q], ONES[r]]
    if value < 1000:
        q, r = divmod(value, 100)
        head = [ONES[q], "hundred"]
        return head if r == 0 else head + _number_to_words(r)
    if value < 10000:
        q, r = divmod(value, 1000)
        head = [ONES[q], "thousand"]
        return head if r == 0 else head + _number_to_words(r)
    return [str(value)]


def normalize_tokens(
    text: str,
    *,
    equivalences: bool = True,
    strip_fillers: bool = False,
) -> list[str]:
    """Lowercase, strip punctuation, unify contractions, digits and equivalents."""
    src = text
    if equivalences:
        src = re.sub(r"\be-mail(s?)\b", r"email\1", src, flags=re.IGNORECASE)
        src = re.sub(r"\bper\s+cent\b", "percent", src, flags=re.IGNORECASE)
    cleaned = src.lower().replace("’", "'").replace("‘", "'").replace("-", " ")
    raw_tokens = re.findall(r"[a-z0-9]+(?:'[a-z0-9]+)*", cleaned)
    out: list[str] = []
    for tok in raw_tokens:
        if tok in CONTRACTIONS:
            expanded = list(CONTRACTIONS[tok])
        elif tok.isdigit() and len(tok) <= 4:
            expanded = _number_to_words(int(tok))
        else:
            stripped = tok.replace("'", "")
            expanded = [stripped] if stripped else []
        for item in expanded:
            canon = EQUIVALENT_CANONICAL.get(item, item) if equivalences else item
            if strip_fillers and canon in EASY_HESITATION_FILLERS:
                continue
            out.append(canon)
    return out


def align_tokens(ref: list[str], hyp: list[str]) -> list[WordAlignment]:
    """Align spoken tokens to reference via Levenshtein DP maximizing exact matches."""
    m, n = len(ref), len(hyp)
    # Each cell stores (edit_distance, -matched_count) so ties maximize matches.
    dp: list[list[tuple[int, int]]] = [[(0, 0)] * (n + 1) for _ in range(m + 1)]
    for i in range(1, m + 1):
        dp[i][0] = (i, 0)
    for j in range(1, n + 1):
        dp[0][j] = (j, 0)

    for i in range(1, m + 1):
        r_tok = ref[i - 1]
        for j in range(1, n + 1):
            prev_d, prev_neg_m = dp[i - 1][j - 1]
            if r_tok == hyp[j - 1]:
                diag = (prev_d, prev_neg_m - 1)
            else:
                diag = (prev_d + 1, prev_neg_m)
            delete = (dp[i - 1][j][0] + 1, dp[i - 1][j][1])
            insert = (dp[i][j - 1][0] + 1, dp[i][j - 1][1])
            dp[i][j] = min(diag, delete, insert)

    aligned: list[WordAlignment] = []
    i, j = m, n
    while i > 0 or j > 0:
        cur = dp[i][j]
        if (
            i > 0
            and j > 0
            and ref[i - 1] == hyp[j - 1]
            and cur == (dp[i - 1][j - 1][0], dp[i - 1][j - 1][1] - 1)
        ):
            aligned.append(
                WordAlignment(status="correct", expected=ref[i - 1], spoken=hyp[j - 1])
            )
            i -= 1
            j -= 1
        elif (
            i > 0
            and j > 0
            and ref[i - 1] != hyp[j - 1]
            and cur == (dp[i - 1][j - 1][0] + 1, dp[i - 1][j - 1][1])
        ):
            aligned.append(
                WordAlignment(
                    status="substituted", expected=ref[i - 1], spoken=hyp[j - 1]
                )
            )
            i -= 1
            j -= 1
        elif i > 0 and cur == (dp[i - 1][j][0] + 1, dp[i - 1][j][1]):
            aligned.append(
                WordAlignment(status="missing", expected=ref[i - 1], spoken=None)
            )
            i -= 1
        else:
            aligned.append(
                WordAlignment(status="extra", expected=None, spoken=hyp[j - 1])
            )
            j -= 1
    aligned.reverse()
    return aligned


def build_friend_feedback(
    *,
    accuracy: float,
    passed: bool,
    missing_words: list[str],
    substituted_pairs: list[tuple[str, str]],
    extra_count: int,
    speed_ratio: float,
    has_speech: bool,
    scoring_mode: ShadowingScoringMode = "standard",
) -> str:
    """Write concise, honest Vietnamese feedback strictly from real scoring metrics."""
    if not has_speech:
        return (
            "Mình chưa nghe rõ chữ nào trong bản thu này. Bạn thử nói gần micro hơn "
            "và đọc rõ từng từ nhé."
        )
    parts: list[str] = []
    if accuracy == 100.0 and extra_count == 0:
        parts.append("Bạn đọc khớp trọn vẹn tất cả các từ trong câu mẫu.")
    elif passed:
        parts.append(f"Độ khớp nội dung đạt {accuracy}% (vượt ngưỡng đạt).")
    elif scoring_mode == "strict" and accuracy >= 90.0 and extra_count > 0:
        parts.append(
            f"Độ khớp từ gốc đạt {accuracy}%, nhưng ở chế độ Nghiêm ngặt "
            "chưa đạt do có từ thừa."
        )
    else:
        parts.append(f"Độ khớp nội dung hiện ở mức {accuracy}%, chưa tới ngưỡng đạt.")

    if substituted_pairs:
        sample = ", ".join(
            f"'{exp}' (nghe thành '{spk}')" for exp, spk in substituted_pairs[:3]
        )
        parts.append(f"Cần chỉnh lại: {sample}.")
    if missing_words:
        sample = ", ".join(f"'{w}'" for w in missing_words[:3])
        parts.append(f"Bạn còn bỏ sót: {sample}.")
    if extra_count > 0:
        parts.append(f"Có {extra_count} từ thừa ngoài câu mẫu.")

    if speed_ratio > 1.35:
        parts.append(
            f"Tốc độ nói hơi chậm so với mẫu ({speed_ratio:.2f}x), "
            "thử nối liền mạch hơn nhé."
        )
    elif 0 < speed_ratio < 0.65:
        parts.append(
            f"Bạn đang nói khá vội ({speed_ratio:.2f}x), "
            "thử đọc thong thả để rõ chữ hơn."
        )
    return " ".join(parts)


def score_shadowing_attempt(
    *,
    lesson_id: str,
    sentence_id: str,
    mode: ShadowingMode,
    reference_text: str,
    transcript: str,
    learner_duration_ms: int,
    reference_duration_ms: int,
    pass_threshold: float = 80.0,
    scoring_mode: ShadowingScoringMode = "standard",
    equivalences_enabled: bool = True,
    audio_warning_vi: str | None = None,
    snr_db: float | None = None,
) -> ShadowingScoreOut:
    """Compute normalized Levenshtein alignment, accuracy, speed ratio & feedback."""
    strip_fillers = scoring_mode == "easy"
    ref_tokens = normalize_tokens(reference_text, equivalences=equivalences_enabled)
    hyp_tokens = normalize_tokens(
        transcript, equivalences=equivalences_enabled, strip_fillers=strip_fillers
    )
    aligned = align_tokens(ref_tokens, hyp_tokens)

    correct_count = sum(1 for item in aligned if item.status == "correct")
    substituted_count = sum(1 for item in aligned if item.status == "substituted")
    missing_count = sum(1 for item in aligned if item.status == "missing")
    extra_count = sum(1 for item in aligned if item.status == "extra")

    accuracy = (
        round((correct_count / len(ref_tokens)) * 100.0, 1) if ref_tokens else 0.0
    )
    if scoring_mode == "strict":
        passed = accuracy >= pass_threshold and extra_count == 0
    else:
        passed = accuracy >= pass_threshold
    safe_ref_ms = max(reference_duration_ms, 1)
    speed_ratio = round(max(learner_duration_ms, 0) / safe_ref_ms, 2)

    missing_words = [
        item.expected for item in aligned if item.status == "missing" and item.expected
    ]
    substituted_pairs = [
        (item.expected, item.spoken)
        for item in aligned
        if item.status == "substituted" and item.expected and item.spoken
    ]
    feedback_vi = build_friend_feedback(
        accuracy=accuracy,
        passed=passed,
        missing_words=missing_words,
        substituted_pairs=substituted_pairs,
        extra_count=extra_count,
        speed_ratio=speed_ratio,
        has_speech=bool(hyp_tokens),
        scoring_mode=scoring_mode,
    )

    return ShadowingScoreOut(
        lesson_id=lesson_id,
        sentence_id=sentence_id,
        mode=mode,
        reference_text=reference_text,
        transcript=transcript.strip(),
        normalized_reference=" ".join(ref_tokens),
        normalized_transcript=" ".join(hyp_tokens),
        accuracy=accuracy,
        pass_threshold=pass_threshold,
        passed=passed,
        correct_count=correct_count,
        substituted_count=substituted_count,
        missing_count=missing_count,
        extra_count=extra_count,
        learner_duration_ms=max(learner_duration_ms, 0),
        reference_duration_ms=safe_ref_ms,
        speed_ratio=speed_ratio,
        words=aligned,
        feedback_vi=feedback_vi,
        scoring_mode=scoring_mode,
        audio_warning_vi=audio_warning_vi,
        snr_db=snr_db,
    )
