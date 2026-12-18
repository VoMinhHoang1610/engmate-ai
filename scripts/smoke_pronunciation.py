"""Manual, budget-capped pronunciation smoke runner (never run in CI/tests).

Validates the entire WAV manifest before dispatching any request, reserves
worst-case cost before each call, reconciles actual billed seconds, never
retries, and halts immediately on any uncertain billing state.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import httpx
from pydantic import SecretStr

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.core.config import get_settings
from app.core.pronunciation import PronunciationSettings
from app.services.pronunciation import seconds
from app.services.pronunciation_provider import PracticeError, assess


class SmokeValidationError(ValueError):
    """Raised when preflight validation fails before any paid call is sent."""


@dataclass(frozen=True)
class SmokeSample:
    """One validated manifest entry held in RAM for the smoke run."""

    sample_id: str
    reference_text: str
    audio_path: Path
    audio_bytes: bytes
    duration_seconds: int


@dataclass
class SmokeItemReport:
    """Sanitized per-sample outcome without secrets or raw upstream bodies."""

    sample_id: str
    duration_seconds: int
    status: str
    latency_ms: int
    audio_seconds: int = 0
    chunk_score: float | None = None
    word_count: int = 0
    feedback_count: int = 0
    error_code: str | None = None
    uncertain: bool = False


@dataclass
class SmokeSummary:
    """Aggregate report for preflight or live smoke execution."""

    dry_run: bool
    total_samples: int
    total_rounded_seconds: int
    worst_case_cost: float
    dispatched_calls: int
    committed_cost: float
    aborted_uncertain: bool
    items: list[SmokeItemReport]


def load_and_validate_manifest(
    manifest_path: Path,
    settings: PronunciationSettings,
    *,
    max_calls: int,
    max_seconds: int,
    unit_price_per_second: float,
    max_budget: float,
    max_credits: int = 1000,
) -> tuple[list[SmokeSample], int, float]:
    """Validate every manifest item and WAV file before any network call."""
    if max_calls < 1:
        raise SmokeValidationError("max_calls must be >= 1.")
    if max_seconds < 1:
        raise SmokeValidationError("max_seconds must be >= 1.")
    if max_credits < 1:
        raise SmokeValidationError("max_credits must be >= 1.")
    if unit_price_per_second < 0 or max_budget < 0:
        raise SmokeValidationError("unit_price_per_second and max_budget must be >= 0.")
    if not manifest_path.is_file():
        raise SmokeValidationError(f"Manifest not found: {manifest_path}")
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SmokeValidationError(f"Invalid manifest JSON: {exc}") from None
    entries = raw.get("samples") if isinstance(raw, dict) else raw
    if not isinstance(entries, list) or not entries:
        raise SmokeValidationError("Manifest must contain a non-empty list of samples.")

    seen_ids: set[str] = set()
    samples: list[SmokeSample] = []
    total_seconds = 0
    base_dir = manifest_path.parent
    for idx, entry in enumerate(entries):
        if not isinstance(entry, dict):
            raise SmokeValidationError(f"Sample #{idx} must be a JSON object.")
        sample_id = str(entry.get("id", "")).strip()
        reference_text = str(entry.get("reference_text", "")).strip()
        audio_raw = str(entry.get("audio_path", "")).strip()
        if not sample_id or sample_id in seen_ids:
            raise SmokeValidationError(f"Missing or duplicate sample id at #{idx}.")
        if not reference_text:
            raise SmokeValidationError(f"Sample '{sample_id}' missing reference_text.")
        if not audio_raw:
            raise SmokeValidationError(f"Sample '{sample_id}' missing audio_path.")
        seen_ids.add(sample_id)
        audio_path = Path(audio_raw)
        if not audio_path.is_absolute():
            audio_path = (base_dir / audio_path).resolve()
        if not audio_path.is_file():
            raise SmokeValidationError(
                f"Audio file not found for '{sample_id}': {audio_path}"
            )
        audio_bytes = audio_path.read_bytes()
        try:
            duration = seconds(audio_bytes, settings)
        except PracticeError as exc:
            raise SmokeValidationError(
                f"Sample '{sample_id}' failed WAV validation: {exc.code}"
            ) from None
        total_seconds += duration
        samples.append(
            SmokeSample(
                sample_id=sample_id,
                reference_text=reference_text,
                audio_path=audio_path,
                audio_bytes=audio_bytes,
                duration_seconds=duration,
            )
        )

    worst_case_cost = round(total_seconds * unit_price_per_second, 6)
    worst_case_credits = total_seconds * settings.credits_per_second
    if len(samples) > max_calls:
        raise SmokeValidationError(
            f"Manifest has {len(samples)} calls, exceeding --max-calls={max_calls}."
        )
    if total_seconds > max_seconds:
        raise SmokeValidationError(
            f"Manifest totals {total_seconds}s, exceeding --max-seconds={max_seconds}."
        )
    if worst_case_credits > max_credits:
        raise SmokeValidationError(
            f"Worst-case credits {worst_case_credits} exceed "
            f"--max-credits={max_credits}."
        )
    if worst_case_cost > max_budget + 1e-9:
        raise SmokeValidationError(
            f"Worst-case cost {worst_case_cost:.6f} exceeds "
            f"--max-budget={max_budget:.6f}."
        )
    return samples, total_seconds, worst_case_cost


async def run_smoke(
    *,
    manifest_path: Path,
    settings: PronunciationSettings,
    api_key: SecretStr | None,
    max_calls: int,
    max_seconds: int,
    unit_price_per_second: float,
    max_budget: float,
    dry_run: bool,
    confirm_paid_calls: bool,
    max_credits: int = 1000,
    stop_on_error: bool = False,
    transport: httpx.AsyncBaseTransport | None = None,
) -> SmokeSummary:
    """Execute preflight validation and, when explicitly confirmed, sequential calls."""
    samples, total_seconds, worst_case_cost = load_and_validate_manifest(
        manifest_path,
        settings,
        max_calls=max_calls,
        max_seconds=max_seconds,
        unit_price_per_second=unit_price_per_second,
        max_budget=max_budget,
        max_credits=max_credits,
    )
    if dry_run:
        return SmokeSummary(
            dry_run=True,
            total_samples=len(samples),
            total_rounded_seconds=total_seconds,
            worst_case_cost=worst_case_cost,
            dispatched_calls=0,
            committed_cost=0.0,
            aborted_uncertain=False,
            items=[
                SmokeItemReport(
                    sample_id=s.sample_id,
                    duration_seconds=s.duration_seconds,
                    status="dry_run_ok",
                    latency_ms=0,
                )
                for s in samples
            ],
        )
    if not confirm_paid_calls:
        raise SmokeValidationError(
            "Refusing to send paid calls without --confirm-paid-calls."
        )
    if not settings.ready(api_key) or api_key is None:
        raise SmokeValidationError(
            "Pronunciation settings are not ready (check enabled, contract_confirmed, "
            "usage_db_path, HTTPS url/path/method/encoding and BLAZE_API_KEY)."
        )

    reports: list[SmokeItemReport] = []
    committed_cost = 0.0
    dispatched = 0
    aborted_uncertain = False

    client_kwargs: dict[str, Any] = {"follow_redirects": False}
    if transport is not None:
        client_kwargs["transport"] = transport

    async with httpx.AsyncClient(**client_kwargs) as client:
        for sample in samples:
            item_worst_cost = sample.duration_seconds * unit_price_per_second
            if committed_cost + item_worst_cost > max_budget + 1e-9:
                raise SmokeValidationError(
                    "Remaining budget exhausted before dispatch."
                )
            committed_cost = round(committed_cost + item_worst_cost, 6)
            dispatched += 1
            started = time.monotonic()
            try:
                result = await assess(
                    client,
                    settings,
                    api_key,
                    sample.audio_bytes,
                    sample.reference_text,
                )
                elapsed_ms = int((time.monotonic() - started) * 1000)
                if result.status == "scored":
                    actual_cost = result.audio_seconds * unit_price_per_second
                    committed_cost = round(
                        max(0.0, committed_cost - item_worst_cost + actual_cost), 6
                    )
                else:
                    committed_cost = round(
                        max(0.0, committed_cost - item_worst_cost), 6
                    )
                reports.append(
                    SmokeItemReport(
                        sample_id=sample.sample_id,
                        duration_seconds=sample.duration_seconds,
                        status=result.status,
                        latency_ms=elapsed_ms,
                        audio_seconds=result.audio_seconds,
                        chunk_score=result.chunk_score,
                        word_count=len(result.words),
                        feedback_count=len(result.feedback),
                    )
                )
            except PracticeError as exc:
                elapsed_ms = int((time.monotonic() - started) * 1000)
                if not exc.uncertain:
                    committed_cost = round(
                        max(0.0, committed_cost - item_worst_cost), 6
                    )
                reports.append(
                    SmokeItemReport(
                        sample_id=sample.sample_id,
                        duration_seconds=sample.duration_seconds,
                        status="error",
                        latency_ms=elapsed_ms,
                        error_code=exc.code,
                        uncertain=exc.uncertain,
                    )
                )
                if exc.uncertain:
                    aborted_uncertain = True
                    break
                if stop_on_error:
                    break
            except (httpx.HTTPError, OSError, RuntimeError, ValueError):
                elapsed_ms = int((time.monotonic() - started) * 1000)
                reports.append(
                    SmokeItemReport(
                        sample_id=sample.sample_id,
                        duration_seconds=sample.duration_seconds,
                        status="error",
                        latency_ms=elapsed_ms,
                        error_code="unknown_provider_state",
                        uncertain=True,
                    )
                )
                aborted_uncertain = True
                break

    return SmokeSummary(
        dry_run=False,
        total_samples=len(samples),
        total_rounded_seconds=total_seconds,
        worst_case_cost=worst_case_cost,
        dispatched_calls=dispatched,
        committed_cost=committed_cost,
        aborted_uncertain=aborted_uncertain,
        items=reports,
    )


def build_parser() -> argparse.ArgumentParser:
    """Build CLI parser requiring explicit cost and paid-call confirmation."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--manifest", type=Path, required=True, help="Path to local JSON manifest."
    )
    parser.add_argument(
        "--max-calls", type=int, required=True, help="Maximum calls allowed."
    )
    parser.add_argument(
        "--max-seconds",
        type=int,
        required=True,
        help="Maximum sum of ceiling-rounded seconds across all samples.",
    )
    parser.add_argument(
        "--unit-price-per-second",
        type=float,
        required=True,
        help="Confirmed provider unit price per billed second.",
    )
    parser.add_argument(
        "--max-budget",
        type=float,
        required=True,
        help="Maximum total worst-case budget allowed for this run.",
    )
    parser.add_argument(
        "--max-credits",
        type=int,
        default=1000,
        help="Maximum total worst-case credits allowed (default: 1000).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Validate manifest and budget caps without sending any request.",
    )
    parser.add_argument(
        "--confirm-paid-calls",
        action="store_true",
        help="Explicitly authorize paid upstream calls after written approval.",
    )
    parser.add_argument(
        "--stop-on-error",
        action="store_true",
        help="Stop after any confirmed provider error (uncertain errors always stop).",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Optional path to write the sanitized JSON summary.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    """CLI entry point."""
    args = build_parser().parse_args(argv)
    cfg = get_settings()
    try:
        summary = asyncio.run(
            run_smoke(
                manifest_path=args.manifest,
                settings=cfg.pronunciation,
                api_key=cfg.blaze_api_key,
                max_calls=args.max_calls,
                max_seconds=args.max_seconds,
                unit_price_per_second=args.unit_price_per_second,
                max_budget=args.max_budget,
                max_credits=args.max_credits,
                dry_run=args.dry_run,
                confirm_paid_calls=args.confirm_paid_calls,
                stop_on_error=args.stop_on_error,
            )
        )
    except SmokeValidationError as exc:
        print(f"SMOKE VALIDATION FAILED: {exc}", file=sys.stderr)
        return 2
    payload = asdict(summary)
    text = json.dumps(payload, indent=2, ensure_ascii=False)
    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text + "\n", encoding="utf-8")
    print(text)
    return 1 if summary.aborted_uncertain else 0


if __name__ == "__main__":
    raise SystemExit(main())
