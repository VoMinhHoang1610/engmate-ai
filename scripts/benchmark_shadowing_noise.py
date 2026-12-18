"""Reproducible 32-sentence x 5-environment Shadowing noise benchmark & comparison tool.

Generates or loads a 170-WAV corpus (32 utterances x 5 environments + 10
silence/noise-only clips at 16 kHz mono PCM16), runs configurable client-VAD +
backend-audio/STT/matcher pipelines (each improvement independently toggleable),
caches live Blaze STT responses by SHA-256 audio digest with a strict credit cap, and
outputs Markdown/JSON comparison tables.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import random
import subprocess
import sys
import time
import wave
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Literal

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.core.config import get_settings
from app.services.shadowing_audio import (
    analyze_and_prepare_audio,
    is_non_speech_hallucination,
)
from app.services.shadowing_scorer import (
    align_tokens,
    normalize_tokens,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
SAMPLE_RATE = 16_000
FRAME_SAMPLES = 1_600  # 100 ms
ENVIRONMENTS = ("quiet", "fan", "street", "talking", "tv")
UtteranceKind = Literal[
    "correct", "missing_word", "substituted_word", "extra_word", "silence", "noise_only"
]


@dataclass(frozen=True)
class UtteranceSpec:
    """A reference sentence and its intended spoken variant."""

    id: str
    kind: UtteranceKind
    reference_text: str
    spoken_truth: str
    live_subset: bool = False


# 32 spoken utterances (>=30 required) + non-speech templates across 5 environments =
# 170 WAVs.
UTTERANCES: tuple[UtteranceSpec, ...] = (
    # --- 18 Read-Correctly Sentences (A1-C1, contractions, numerals, proper nouns,
    # UK/US spelling) ---
    UtteranceSpec(
        "u01",
        "correct",
        "Good morning, how are you doing today?",
        "Good morning, how are you doing today?",
        live_subset=True,
    ),
    UtteranceSpec(
        "u02",
        "correct",
        "I'm going to meet 2 friends at 5 o'clock.",
        "I am going to meet two friends at five o'clock.",
        live_subset=True,
    ),
    UtteranceSpec(
        "u03",
        "correct",
        "Doctor Smith flew from London to Tokyo on Tuesday.",
        "Doctor Smith flew from London to Tokyo on Tuesday.",
    ),
    UtteranceSpec(
        "u04",
        "correct",
        "I need to practise my favourite colour today.",
        "I need to practice my favorite color today.",
        live_subset=True,
    ),
    UtteranceSpec(
        "u05",
        "correct",
        "We will organise the theatre centre tomorrow.",
        "We will organize the theater center tomorrow.",
    ),
    UtteranceSpec(
        "u06",
        "correct",
        "She is travelling with a 50 percent discount.",
        "She is traveling with a fifty percent discount.",
    ),
    UtteranceSpec(
        "u07",
        "correct",
        "Okay, please check the 1st e-mail this morning.",
        "OK please check the first email this morning.",
    ),
    UtteranceSpec(
        "u08",
        "correct",
        "Six ships sailed safely across the deep sea.",
        "Six ships sailed safely across the deep sea.",
    ),
    UtteranceSpec(
        "u09",
        "correct",
        "Fresh coffee helps focus before difficult tasks.",
        "Fresh coffee helps focus before difficult tasks.",
    ),
    UtteranceSpec(
        "u10",
        "correct",
        "Could you repeat the last question more slowly?",
        "Could you repeat the last question more slowly?",
    ),
    UtteranceSpec(
        "u11",
        "correct",
        "They haven't finished reviewing the quarterly budget yet.",
        "They have not finished reviewing the quarterly budget yet.",
    ),
    UtteranceSpec(
        "u12",
        "correct",
        "Public transport reduces traffic congestion in big cities.",
        "Public transport reduces traffic congestion in big cities.",
    ),
    UtteranceSpec(
        "u13",
        "correct",
        "Effective presentation slides highlight one idea at a time.",
        "Effective presentation slides highlight one idea at a time.",
    ),
    UtteranceSpec(
        "u14",
        "correct",
        "Remote teams rely on clear written communication.",
        "Remote teams rely on clear written communication.",
    ),
    UtteranceSpec(
        "u15",
        "correct",
        "Sustainable energy investments grew by 15 percent last year.",
        "Sustainable energy investments grew by fifteen percent last year.",
    ),
    UtteranceSpec(
        "u16",
        "correct",
        "Genuine conversation begins only when we suspend judgment.",
        "Genuine conversation begins only when we suspend judgment.",
    ),
    UtteranceSpec(
        "u17",
        "correct",
        "Mr. Brown apologised for the unexpected delay.",
        "Mister Brown apologized for the unexpected delay.",
    ),
    UtteranceSpec(
        "u18",
        "correct",
        "We shouldn't ignore small security warnings in production.",
        "We should not ignore small security warnings in production.",
    ),
    # --- 5 Deliberate Missing-Word Utterances ---
    UtteranceSpec(
        "u19",
        "missing_word",
        "I'm going to the store after work.",
        "I am going to store after work.",
        live_subset=True,
    ),
    UtteranceSpec(
        "u20",
        "missing_word",
        "She has been working here since January.",
        "She been working here since January.",
    ),
    UtteranceSpec(
        "u21",
        "missing_word",
        "Please remember to lock the front door.",
        "Please remember lock front door.",
    ),
    UtteranceSpec(
        "u22",
        "missing_word",
        "We do not have enough time today.",
        "We do have enough time today.",
    ),
    UtteranceSpec(
        "u23",
        "missing_word",
        "Take a deep breath before speaking.",
        "Take deep breath before speaking.",
    ),
    # --- 6 Deliberate Substituted / Near-Homophone Utterances (must NOT be marked
    # correct!) ---
    UtteranceSpec(
        "u24",
        "substituted_word",
        "The ship left the port early this morning.",
        "The sheep left the port early this morning.",
        live_subset=True,
    ),
    UtteranceSpec(
        "u25",
        "substituted_word",
        "Three tall trees grew near the river.",
        "Tree tall trees grew near the river.",
    ),
    UtteranceSpec(
        "u26",
        "substituted_word",
        "I walk to my office every single day.",
        "I work to my office every single day.",
    ),
    UtteranceSpec(
        "u27",
        "substituted_word",
        "Please think carefully before you answer.",
        "Please sink carefully before you answer.",
    ),
    UtteranceSpec(
        "u28",
        "substituted_word",
        "Our meeting starts at thirty minutes past nine.",
        "Our meeting starts at thirteen minutes past nine.",
    ),
    UtteranceSpec(
        "u29",
        "substituted_word",
        "He lived in Seattle for four years.",
        "He live in Seattle for four years.",
    ),
    # --- 3 Deliberate Extra-Word Utterances ---
    UtteranceSpec(
        "u30",
        "extra_word",
        "Please send me the final report.",
        "Please actually send me the very final report.",
        live_subset=True,
    ),
    UtteranceSpec(
        "u31",
        "extra_word",
        "Can we reschedule our call tomorrow?",
        "Um can we please reschedule our call tomorrow?",
    ),
    UtteranceSpec(
        "u32",
        "extra_word",
        "The train arrives at platform four.",
        "The train always arrives at the platform four.",
    ),
)

TV_CHATTER_LINES: tuple[str, ...] = (
    "Breaking news tonight, weather forecasts show heavy rain across the valley.",
    "Welcome back to the Championship final, what an incredible match so far.",
    "Stock markets closed slightly higher following the central bank announcement.",
)


@dataclass
class SampleManifestItem:
    """Describe one WAV file and its expected speech."""

    sample_id: str
    utterance_id: str
    kind: UtteranceKind
    environment: str
    wav_file: str
    reference_text: str
    spoken_truth: str
    speech_start_ms: int | None
    speech_end_ms: int | None
    live_subset: bool


@dataclass
class PipelineFlags:
    """Select processing steps for one benchmark run."""

    name: str
    client_vad: Literal["energy", "adaptive_spectral", "silero"] = "energy"
    backend_vad_gate: bool = False
    denoise: Literal["none", "bandpass", "afftdn"] = "none"
    context_hint: bool = False
    confidence_gate: bool = False
    equivalences: bool = False
    scoring_mode: Literal["standard", "easy", "strict"] = "standard"


@dataclass
class VadCaptureOutput:
    """Store captured samples and VAD timing."""

    pcm: list[int]
    auto_stopped: bool
    transitions: int
    start_ms: int | None
    end_ms: int | None


@dataclass
class EnvMetrics:
    """Accumulate recognition and timing metrics for one environment."""

    environment: str
    total_samples: int = 0
    speech_samples: int = 0
    non_speech_samples: int = 0
    auto_stop_count: int = 0
    avg_sent_ms: float = 0.0
    wer_errors: int = 0
    wer_ref_words: int = 0
    false_reject_words: int = 0
    true_correct_words: int = 0
    false_accept_words: int = 0
    true_wrong_words: int = 0
    non_speech_rejected: int = 0
    noise_leak_to_stt: int = 0
    total_transitions: int = 0
    clipped_head_tail_count: int = 0
    unclear_retry_count: int = 0
    latencies_ms: list[float] = field(default_factory=list)

    def summary_dict(self) -> dict[str, Any]:
        """Compute summary statistics for this environment."""
        wer = (
            round(self.wer_errors / self.wer_ref_words * 100.0, 2)
            if self.wer_ref_words
            else 0.0
        )
        frr = (
            round(self.false_reject_words / self.true_correct_words * 100.0, 2)
            if self.true_correct_words
            else 0.0
        )
        far = (
            round(self.false_accept_words / self.true_wrong_words * 100.0, 2)
            if self.true_wrong_words
            else 0.0
        )
        ns_rej = (
            round(self.non_speech_rejected / self.non_speech_samples * 100.0, 1)
            if self.non_speech_samples
            else 100.0
        )
        noise_leak = (
            round(self.noise_leak_to_stt / self.non_speech_samples * 100.0, 1)
            if self.non_speech_samples
            else 0.0
        )
        auto_stop = (
            round(self.auto_stop_count / self.speech_samples * 100.0, 1)
            if self.speech_samples
            else 0.0
        )
        avg_transitions = (
            round(self.total_transitions / self.total_samples, 2)
            if self.total_samples
            else 0.0
        )
        clip_pct = (
            round(self.clipped_head_tail_count / self.speech_samples * 100.0, 1)
            if self.speech_samples
            else 0.0
        )
        lats = sorted(self.latencies_ms)
        p50 = round(lats[len(lats) // 2], 1) if lats else 0.0
        return {
            "environment": self.environment,
            "samples": self.total_samples,
            "auto_stop_pct": auto_stop,
            "avg_sent_ms": round(self.avg_sent_ms, 0),
            "noise_leak_stt_pct": noise_leak,
            "avg_transitions": avg_transitions,
            "clip_head_tail_pct": clip_pct,
            "wer_pct": wer,
            "false_reject_pct": frr,
            "false_accept_pct": far,
            "non_speech_reject_pct": ns_rej,
            "unclear_retries": self.unclear_retry_count,
            "p50_ms": p50,
        }


def read_wav_pcm16(wav_bytes: bytes) -> list[int]:
    """Decode mono PCM16 samples from a WAV file."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        assert wf.getnchannels() == 1 and wf.getsampwidth() == 2
        assert wf.getframerate() == SAMPLE_RATE
        raw = wf.readframes(wf.getnframes())
    return [
        int.from_bytes(raw[i : i + 2], "little", signed=True)
        for i in range(0, len(raw), 2)
    ]


def write_wav_pcm16(samples: list[int]) -> bytes:
    """Encode samples as a mono PCM16 WAV file."""
    buf = io.BytesIO()
    raw = bytearray(len(samples) * 2)
    for idx, val in enumerate(samples):
        clamped = max(-32768, min(32767, val))
        raw[idx * 2 : idx * 2 + 2] = int(clamped).to_bytes(2, "little", signed=True)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(bytes(raw))
    return buf.getvalue()


def _scale_to_rms(samples: list[int], target_rms: float) -> list[float]:
    if not samples:
        return []
    cur = math.sqrt(sum((s / 32768.0) ** 2 for s in samples) / len(samples))
    if cur < 1e-7:
        return [0.0] * len(samples)
    gain = target_rms / cur
    return [(s / 32768.0) * gain for s in samples]


def _synthesize_windows_tts_batch(
    texts: dict[str, tuple[str, str]], out_dir: Path
) -> None:
    """Synthesize 16 kHz mono PCM16 speech with Windows SAPI."""
    out_dir.mkdir(parents=True, exist_ok=True)
    todo = {k: v for k, v in texts.items() if not (out_dir / f"{k}.wav").exists()}
    if not todo:
        return

    spec_path = out_dir / "_tts_jobs.json"
    jobs = [
        {"path": str((out_dir / f"{k}.wav").resolve()), "text": txt, "voice": voice}
        for k, (txt, voice) in todo.items()
    ]
    spec_path.write_text(json.dumps(jobs, ensure_ascii=False), encoding="utf-8")

    ps_script = f"""
Add-Type -AssemblyName System.Speech
$jobs = Get-Content -Raw -Encoding UTF8 '{spec_path}' | ConvertFrom-Json
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
    16000,
    [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono
)
foreach ($job in $jobs) {{
    $synth.SelectVoice($job.voice)
    $synth.Rate = 0
    $synth.SetOutputToWaveFile($job.path, $fmt)
    $synth.Speak($job.text)
}}
$synth.SetOutputToNull()
$synth.Dispose()
"""
    subprocess.run(
        ["powershell", "-NoProfile", "-Command", ps_script],
        check=True,
        capture_output=True,
    )
    spec_path.unlink(missing_ok=True)


def _trim_tts_silence(samples: list[int]) -> list[int]:
    """Strip leading/trailing digital zero padding from SAPI TTS output."""
    win = 160  # 10ms
    thresh = 220
    first = 0
    last = len(samples)
    for i in range(0, len(samples) - win, win):
        peak = max(abs(s) for s in samples[i : i + win])
        if peak > thresh:
            first = max(0, i - win * 2)
            break
    for i in range(len(samples) - win, win, -win):
        peak = max(abs(s) for s in samples[i : i + win])
        if peak > thresh:
            last = min(len(samples), i + win * 3)
            break
    return samples[first:last] if last > first else samples


def _generate_background_bed(
    env: str, total_samples: int, seed: int, bg_voice_norm: list[float]
) -> list[float]:
    """Generate 16 kHz background audio for the selected environment."""
    rng = random.Random(seed)
    bed = [0.0] * total_samples
    if env == "quiet":
        for i in range(total_samples):
            bed[i] = rng.uniform(-1.0, 1.0) * 0.0022
        return bed

    if env == "fan":
        # Blade hum (60/120/180 Hz) + low-pass filtered airflow rumble (RMS ~0.026)
        lp = 0.0
        for i in range(total_samples):
            t = i / SAMPLE_RATE
            white = rng.uniform(-1.0, 1.0)
            lp = 0.88 * lp + 0.12 * white
            hum = (
                0.015 * math.sin(2 * math.pi * 60 * t)
                + 0.007 * math.sin(2 * math.pi * 120 * t)
                + 0.004 * math.sin(2 * math.pi * 180 * t)
            )
            bed[i] = hum + lp * 0.052
        return bed

    if env == "street":
        # Low-frequency traffic rumble + vehicle pass-by + brief horn burst (RMS ~0.032)
        lp = 0.0
        for i in range(total_samples):
            t = i / SAMPLE_RATE
            lp = 0.92 * lp + 0.08 * rng.uniform(-1.0, 1.0)
            passby = (0.5 + 0.5 * math.sin(2 * math.pi * 0.25 * t)) * lp * 0.075
            rumble = 0.016 * math.sin(2 * math.pi * 78 * t)
            horn = (
                0.038
                * (
                    math.sin(2 * math.pi * 410 * t)
                    + 0.6 * math.sin(2 * math.pi * 515 * t)
                )
                if 4.15 <= t <= 4.45
                else 0.0
            )
            bed[i] = rumble + passby + horn
        return bed

    if env == "talking":
        # Competing human speaker (David) talking softly in the room + cafe room murmur
        lp = 0.0
        bg_len = len(bg_voice_norm)
        offset = (seed * 3700) % max(1, bg_len)
        for i in range(total_samples):
            lp = 0.85 * lp + 0.15 * rng.uniform(-1.0, 1.0)
            competing = bg_voice_norm[(i + offset) % bg_len] * 0.26 if bg_len else 0.0
            bed[i] = competing + lp * 0.025
        return bed

    if env == "tv":
        # Continuous TV announcer voice + background music chords (RMS ~0.034)
        bg_len = len(bg_voice_norm)
        offset = (seed * 5300) % max(1, bg_len)
        for i in range(total_samples):
            t = i / SAMPLE_RATE
            music = (
                0.012 * math.sin(2 * math.pi * 220 * t)
                + 0.009 * math.sin(2 * math.pi * 277.18 * t)
                + 0.008 * math.sin(2 * math.pi * 329.63 * t)
            )
            tv_voice = bg_voice_norm[(i + offset) % bg_len] * 0.30 if bg_len else 0.0
            bed[i] = tv_voice + music + rng.uniform(-1.0, 1.0) * 0.008
        return bed

    raise ValueError(f"Unknown environment: {env}")


def generate_corpus(corpus_dir: Path) -> list[SampleManifestItem]:
    """Generate 170 deterministic 16 kHz mono WAVs + manifest.json."""
    raw_tts_dir = corpus_dir / "_clean_tts"
    tts_texts: dict[str, tuple[str, str]] = {}
    for u in UTTERANCES:
        tts_texts[u.id] = (u.spoken_truth, "Microsoft Zira Desktop")
    for idx, line in enumerate(TV_CHATTER_LINES):
        tts_texts[f"bg_{idx}"] = (line, "Microsoft David Desktop")

    _synthesize_windows_tts_batch(tts_texts, raw_tts_dir)

    # Concatenate background David speech normalized to RMS 0.08
    bg_concat: list[int] = []
    for idx in range(len(TV_CHATTER_LINES)):
        raw_bytes = (raw_tts_dir / f"bg_{idx}.wav").read_bytes()
        bg_concat.extend(_trim_tts_silence(read_wav_pcm16(raw_bytes)))
        bg_concat.extend([0] * int(0.15 * SAMPLE_RATE))
    bg_voice_norm = _scale_to_rms(bg_concat, 0.085)

    wavs_dir = corpus_dir / "wavs"
    wavs_dir.mkdir(parents=True, exist_ok=True)
    manifest: list[SampleManifestItem] = []

    window_sec = 6.0
    total_samples = int(window_sec * SAMPLE_RATE)
    lead_in_samples = int(0.55 * SAMPLE_RATE)

    # 1. 32 utterances x 5 environments = 160 spoken samples
    for u_idx, u in enumerate(UTTERANCES):
        clean_pcm = _trim_tts_silence(
            read_wav_pcm16((raw_tts_dir / f"{u.id}.wav").read_bytes())
        )
        fg_norm = _scale_to_rms(clean_pcm, 0.095)
        needed = max(
            total_samples, lead_in_samples + len(fg_norm) + int(1.6 * SAMPLE_RATE)
        )

        for e_idx, env in enumerate(ENVIRONMENTS):
            seed = 20261215 + u_idx * 17 + e_idx
            bed = _generate_background_bed(env, needed, seed, bg_voice_norm)
            mixed = list(bed)
            for i, val in enumerate(fg_norm):
                mixed[lead_in_samples + i] += val

            pcm_out = [max(-32768, min(32767, round(x * 32767))) for x in mixed]
            sample_id = f"{u.id}_{env}"
            fname = f"{sample_id}.wav"
            (wavs_dir / fname).write_bytes(write_wav_pcm16(pcm_out))
            manifest.append(
                SampleManifestItem(
                    sample_id=sample_id,
                    utterance_id=u.id,
                    kind=u.kind,
                    environment=env,
                    wav_file=f"wavs/{fname}",
                    reference_text=u.reference_text,
                    spoken_truth=u.spoken_truth,
                    speech_start_ms=550,
                    speech_end_ms=550 + int(len(fg_norm) / SAMPLE_RATE * 1000),
                    live_subset=u.live_subset,
                )
            )

    # 2. 10 non-speech samples (2 silence + 2 per noisy environment)
    for k in range(2):
        sample_id = f"nonspeech_silence_{k + 1}"
        fname = f"{sample_id}.wav"
        (wavs_dir / fname).write_bytes(write_wav_pcm16([0] * total_samples))
        manifest.append(
            SampleManifestItem(
                sample_id=sample_id,
                utterance_id=sample_id,
                kind="silence",
                environment="quiet",
                wav_file=f"wavs/{fname}",
                reference_text=UTTERANCES[k].reference_text,
                spoken_truth="",
                speech_start_ms=None,
                speech_end_ms=None,
                live_subset=(k == 0),
            )
        )

    for e_idx, env in enumerate(("fan", "street", "talking", "tv")):
        for k in range(2):
            seed = 99000 + e_idx * 11 + k
            bed = _generate_background_bed(env, total_samples, seed, bg_voice_norm)
            pcm_out = [max(-32768, min(32767, round(x * 32767))) for x in bed]
            sample_id = f"nonspeech_{env}_{k + 1}"
            fname = f"{sample_id}.wav"
            (wavs_dir / fname).write_bytes(write_wav_pcm16(pcm_out))
            manifest.append(
                SampleManifestItem(
                    sample_id=sample_id,
                    utterance_id=sample_id,
                    kind="noise_only",
                    environment=env,
                    wav_file=f"wavs/{fname}",
                    reference_text=UTTERANCES[e_idx + 2].reference_text,
                    spoken_truth="",
                    speech_start_ms=None,
                    speech_end_ms=None,
                    live_subset=(k == 0),
                )
            )

    manifest_path = corpus_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps([asdict(m) for m in manifest], ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    return manifest


def load_manifest(corpus_dir: Path) -> list[SampleManifestItem]:
    """Read the corpus manifest from disk."""
    raw = json.loads((corpus_dir / "manifest.json").read_text(encoding="utf-8"))
    return [SampleManifestItem(**item) for item in raw]


def run_client_energy_vad(pcm: list[int], cap_sec: int = 12) -> VadCaptureOutput:
    """Exact baseline client capture (capture.ts + EnergyVad RMS >= 0.018)."""
    pre_roll: list[list[int]] = []
    frames: list[list[int]] = []
    voiced = 0
    silence = 0
    last_voice = 0
    auto_stopped = False
    cap_frames = cap_sec * 10
    start_frame_idx: int | None = None
    prev_speaking = False
    transitions = 0

    for f_idx in range(len(pcm) // FRAME_SAMPLES):
        frame = pcm[f_idx * FRAME_SAMPLES : (f_idx + 1) * FRAME_SAMPLES]
        rms = math.sqrt(sum((s / 32768.0) ** 2 for s in frame) / FRAME_SAMPLES)
        speaking = rms >= 0.018
        if speaking != prev_speaking:
            transitions += 1
            prev_speaking = speaking
        if not frames:
            pre_roll.append(frame)
            if len(pre_roll) > 3:
                pre_roll.pop(0)
            voiced = voiced + 1 if speaking else 0
            if voiced < 2:
                continue
            frames = list(pre_roll)
            start_frame_idx = max(0, f_idx - len(pre_roll) + 1)
            pre_roll = []
            silence = 0
            last_voice = len(frames)
            continue

        frames.append(frame)
        silence = 0 if speaking else silence + 1
        if speaking:
            last_voice = len(frames)
        if silence >= 9:
            auto_stopped = True
            break
        if len(frames) >= cap_frames:
            break

    recorded = frames[: min(last_voice + 2, cap_frames)] if frames else []
    flat = [s for fr in recorded for s in fr]
    start_ms = (
        start_frame_idx * 100 if start_frame_idx is not None and recorded else None
    )
    end_ms = (
        start_ms + len(recorded) * 100 if start_ms is not None and recorded else None
    )
    return VadCaptureOutput(flat, auto_stopped, transitions, start_ms, end_ms)


def _frame_speech_features(frame: list[int]) -> tuple[float, float, float]:
    """Compute (total_rms, speech_band_rms_300_3400Hz, zcr) in O(N) time."""
    n = len(frame)
    if n == 0:
        return 0.0, 0.0, 0.0
    # 1st-order high-pass (~300 Hz at 16 kHz, alpha=0.89) + low-pass (~3400 Hz,
    # beta=0.58)
    hp_prev_x = 0.0
    hp_prev_y = 0.0
    lp_prev_y = 0.0
    sum_total = 0.0
    sum_band = 0.0
    zero_crossings = 0
    prev_sign = 0
    for s in frame:
        x = s / 32768.0
        sum_total += x * x
        hp_y = 0.89 * (hp_prev_y + x - hp_prev_x)
        hp_prev_x = x
        hp_prev_y = hp_y
        lp_y = 0.42 * lp_prev_y + 0.58 * hp_y
        lp_prev_y = lp_y
        sum_band += lp_y * lp_y
        sign = 1 if lp_y >= 0.001 else (-1 if lp_y <= -0.001 else 0)
        if sign != 0 and prev_sign != 0 and sign != prev_sign:
            zero_crossings += 1
        if sign != 0:
            prev_sign = sign
    return (
        math.sqrt(sum_total / n),
        math.sqrt(sum_band / n),
        zero_crossings / float(n),
    )


def run_client_adaptive_spectral_vad(
    pcm: list[int], cap_sec: int = 12
) -> VadCaptureOutput:
    """Detect foreground speech with 200 ms of pre-roll and a 300 ms tail."""
    pre_roll: list[list[int]] = []
    frames: list[list[int]] = []
    ambient_mean = 0.004
    ambient_peak = 0.006
    calibrated_frames = 0
    onset = 0
    voiced_count = 0
    peak_band = 0.0
    silence = 0
    last_voice = 0
    auto_stopped = False
    cap_frames = cap_sec * 10
    start_frame_idx: int | None = None
    prev_speaking = False
    transitions = 0

    for f_idx in range(len(pcm) // FRAME_SAMPLES):
        frame = pcm[f_idx * FRAME_SAMPLES : (f_idx + 1) * FRAME_SAMPLES]
        total_rms, band_rms, zcr = _frame_speech_features(frame)
        band_ratio = band_rms / max(total_rms, 1e-6)
        speech_plausible = band_ratio >= 0.42 and 0.015 <= zcr <= 0.45

        if not frames:
            # First 300ms (3 frames) measure ambient room floor & background TV/chatter
            # peaks
            if calibrated_frames < 3:
                if calibrated_frames == 0:
                    ambient_mean = band_rms
                    ambient_peak = band_rms
                else:
                    ambient_mean = (ambient_mean * calibrated_frames + band_rms) / (
                        calibrated_frames + 1
                    )
                    ambient_peak = max(ambient_peak, band_rms)
                calibrated_frames += 1
                pre_roll.append(frame)
                if len(pre_roll) > 2:
                    pre_roll.pop(0)
                continue

            start_thresh = max(0.020, ambient_mean * 2.15, ambient_peak * 1.55)
            speaking = speech_plausible and band_rms >= start_thresh
            if speaking != prev_speaking:
                transitions += 1
                prev_speaking = speaking
            if not speaking:
                ambient_mean = 0.88 * ambient_mean + 0.12 * band_rms
                ambient_peak = max(
                    ambient_peak * 0.992, min(band_rms, ambient_mean * 1.65)
                )
            pre_roll.append(frame)
            if (
                len(pre_roll) > 2
            ):  # 200 ms head padding (avoids dragging background words)
                pre_roll.pop(0)
            onset = onset + 1 if speaking else 0
            if onset < 2:
                continue
            frames = list(pre_roll)
            start_frame_idx = max(0, f_idx - len(pre_roll) + 1)
            pre_roll = []
            voiced_count = onset
            peak_band = band_rms
            silence = 0
            last_voice = len(frames)
            continue

        # Continuation threshold sits above background TV/chatter using both
        # ambient_peak and foreground peak
        cont_thresh = max(
            0.015, ambient_mean * 1.70, ambient_peak * 1.32, peak_band * 0.36
        )
        speaking = speech_plausible and band_rms >= cont_thresh
        if speaking != prev_speaking:
            transitions += 1
            prev_speaking = speaking
        frames.append(frame)
        if speaking:
            voiced_count += 1
            peak_band = max(peak_band, band_rms)
            last_voice = len(frames)
            silence = 0
        else:
            silence += 1

        if silence >= 6:  # 600 ms silence endpoint
            auto_stopped = True
            break
        if len(frames) >= cap_frames:
            break

    if not frames or voiced_count < 3:
        return VadCaptureOutput([], False, transitions, None, None)

    # Require clear foreground speech contrast above calibrated ambient environment
    min_fg_peak = max(0.026, ambient_peak * 1.62, ambient_mean * 2.25)
    if peak_band < min_fg_peak:
        return VadCaptureOutput([], False, transitions, None, None)

    # Keep 3 frames (300 ms) tail padding after last foreground-voiced frame
    recorded = frames[: min(last_voice + 3, len(frames), cap_frames)]
    flat = [s for fr in recorded for s in fr]
    start_ms = (
        start_frame_idx * 100 if start_frame_idx is not None and recorded else None
    )
    end_ms = (
        start_ms + len(recorded) * 100 if start_ms is not None and recorded else None
    )
    return VadCaptureOutput(flat, auto_stopped, transitions, start_ms, end_ms)


_SILERO_SESSION: Any = None


def _get_silero_session() -> Any:
    global _SILERO_SESSION
    if _SILERO_SESSION is not None:
        return _SILERO_SESSION
    import onnxruntime as ort  # type: ignore[import-untyped]

    candidates = [
        REPO_ROOT / "frontend" / "public" / "vad" / "silero_vad_v5.onnx",
        REPO_ROOT
        / "frontend"
        / "node_modules"
        / "@ricky0123"
        / "vad-web"
        / "dist"
        / "silero_vad_v5.onnx",
    ]
    model_path = next((p for p in candidates if p.exists()), None)
    if model_path is None:
        raise FileNotFoundError(
            "Missing silero_vad_v5.onnx. "
            "Run `node frontend/scripts/copy-vad-assets.mjs`."
        )
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    _SILERO_SESSION = ort.InferenceSession(
        str(model_path), sess_options=opts, providers=["CPUExecutionProvider"]
    )
    return _SILERO_SESSION


def run_client_silero_vad(
    pcm: list[int],
    cap_sec: int = 12,
    *,
    start_threshold: float = 0.5,
    continue_threshold: float = 0.35,
    min_speech_ms: int = 250,
    silence_ms: int = 900,
    pre_roll_ms: int = 300,
    post_roll_ms: int = 350,
    min_voiced_ms: int = 300,
) -> VadCaptureOutput:
    """Run Silero VAD v5 with hysteresis matching the browser runtime."""
    import numpy as np

    session = _get_silero_session()
    state = np.zeros((2, 1, 128), dtype=np.float32)
    sr = np.array([SAMPLE_RATE], dtype=np.int64)
    context = np.zeros(64, dtype=np.float32)

    window = 512
    chunk_ms = 32  # 512 / 16000 * 1000
    max_ms = cap_sec * 1000
    audio = np.asarray(pcm, dtype=np.float32) / 32768.0

    phase: Literal["waiting", "listening", "stopped"] = "waiting"
    elapsed = 0
    candidate_start = -1
    candidate_strong_ms = 0
    candidate_voiced_ms = 0
    speech_start = -1
    last_voiced_end = -1
    silence_run = 0
    voiced = 0
    transitions = 0
    auto_stopped = False

    n_windows = len(audio) // window
    for w_idx in range(n_windows):
        if phase == "stopped":
            break
        frame = audio[w_idx * window : (w_idx + 1) * window]
        with_ctx = np.concatenate([context, frame])[None, :]
        context = frame[-64:]
        out, state = session.run(None, {"input": with_ctx, "state": state, "sr": sr})
        prob = float(out[0][0])

        chunk_start = elapsed
        elapsed += chunk_ms
        if phase == "waiting":
            if prob >= continue_threshold and (
                candidate_start >= 0 or prob >= start_threshold
            ):
                if candidate_start < 0:
                    candidate_start = chunk_start
                candidate_voiced_ms += chunk_ms
                if prob >= start_threshold:
                    candidate_strong_ms += chunk_ms
                last_voiced_end = elapsed
                if candidate_strong_ms >= min_speech_ms:
                    speech_start = candidate_start
                    voiced = candidate_voiced_ms
                    silence_run = 0
                    phase = "listening"
                    transitions += 1
            else:
                candidate_start = -1
                candidate_strong_ms = 0
                candidate_voiced_ms = 0
        elif prob >= continue_threshold:
            voiced += chunk_ms
            silence_run = 0
            last_voiced_end = elapsed
        else:
            silence_run += chunk_ms
            if silence_run >= silence_ms:
                phase = "stopped"
                transitions += 1
                auto_stopped = True
                break

        if elapsed >= max_ms:
            phase = "stopped"
            transitions += 1
            break

    if speech_start < 0 or voiced < min_voiced_ms:
        return VadCaptureOutput([], False, transitions, None, None)

    start_ms = max(0, speech_start - pre_roll_ms)
    end_ms = min(elapsed, max(last_voiced_end, speech_start) + post_roll_ms)
    s0 = int(start_ms * SAMPLE_RATE / 1000)
    s1 = int(end_ms * SAMPLE_RATE / 1000)
    return VadCaptureOutput(pcm[s0:s1], auto_stopped, transitions, start_ms, end_ms)


def backend_has_foreground_speech(pcm: list[int]) -> bool:
    """Reject silence and distant background noise before scoring."""
    n_frames = len(pcm) // FRAME_SAMPLES
    if n_frames < 2:
        return False
    bands: list[float] = []
    totals: list[float] = []
    plausible_frames = 0
    for i in range(n_frames):
        fr = pcm[i * FRAME_SAMPLES : (i + 1) * FRAME_SAMPLES]
        tot, band, zcr = _frame_speech_features(fr)
        bands.append(band)
        totals.append(tot)
        if (band / max(tot, 1e-6)) >= 0.40 and 0.012 <= zcr <= 0.46 and band >= 0.018:
            plausible_frames += 1
    if plausible_frames < 3:
        return False
    sorted_b = sorted(bands)
    sorted_t = sorted(totals)
    floor_b = sorted_b[max(0, int(len(sorted_b) * 0.20))]
    peak_b = sorted_b[min(len(sorted_b) - 1, int(len(sorted_b) * 0.92))]
    peak_t = sorted_t[min(len(sorted_t) - 1, int(len(sorted_t) * 0.92))]
    # Distant TV/room chatter without near-field speaker stays below foreground speech
    # peak (~0.042+)
    if peak_b < 0.025 or peak_t < 0.032:
        return False
    # Stationary noise / continuous constant-level TV bed check
    return not (floor_b > 0.012 and (peak_b / max(floor_b, 1e-5)) < 1.85)


def apply_denoise_ffmpeg(
    wav_bytes: bytes, mode: Literal["none", "bandpass", "afftdn"]
) -> bytes:
    """Optional audio filter before STT (off by default unless empirically better)."""
    if mode == "none":
        return wav_bytes
    af = (
        "highpass=f=90,lowpass=f=7200"
        if mode == "bandpass"
        else "highpass=f=90,afftdn=nr=12:nf=-35,lowpass=f=7200"
    )
    # Try local ffmpeg first, else docker exec engmate-ai-backend-1
    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-af",
        af,
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
        "pipe:1",
    ]
    try:
        proc = subprocess.run(cmd, input=wav_bytes, capture_output=True, check=True)
    except FileNotFoundError:
        proc = subprocess.run(
            ["docker", "exec", "-i", "engmate-ai-backend-1", *cmd],
            input=wav_bytes,
            capture_output=True,
            check=True,
        )
    raw = proc.stdout
    samples = [
        int.from_bytes(raw[i : i + 2], "little", signed=True)
        for i in range(0, len(raw) - (len(raw) % 2), 2)
    ]
    return write_wav_pcm16(samples)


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
}


def normalize_with_options(
    text: str, *, equivalences: bool, strip_fillers: bool = False
) -> list[str]:
    """Delegate directly to production normalize_tokens with explicit flags."""
    return normalize_tokens(
        text, equivalences=equivalences, strip_fillers=strip_fillers
    )


def compute_word_error_metrics(
    reference_text: str,
    spoken_truth: str,
    stt_transcript: str,
    *,
    equivalences: bool,
    scoring_mode: Literal["standard", "easy", "strict"],
) -> tuple[int, int, int, int, int, int]:
    """Return word error counts and false rejection and acceptance counts."""
    truth_toks = normalize_with_options(spoken_truth, equivalences=True)
    hyp_for_wer = normalize_with_options(stt_transcript, equivalences=True)
    wer_aligned = align_tokens(truth_toks, hyp_for_wer)
    wer_errs = sum(1 for a in wer_aligned if a.status != "correct")
    wer_ref_n = len(truth_toks)

    # Ground-truth alignment between reference_text and what learner ACTUALLY spoke:
    ref_canon = normalize_with_options(reference_text, equivalences=True)
    ground_align = align_tokens(ref_canon, truth_toks)
    # Map each ref index [0..len(ref_canon)-1] to whether learner truly spoke it right:
    ref_is_truly_correct: list[bool] = []
    for item in ground_align:
        if item.expected is not None:
            ref_is_truly_correct.append(item.status == "correct")

    # System alignment under active flags:
    strip_fill = scoring_mode == "easy"
    sys_ref = normalize_with_options(reference_text, equivalences=equivalences)
    sys_hyp = normalize_with_options(
        stt_transcript, equivalences=equivalences, strip_fillers=strip_fill
    )
    sys_align = align_tokens(sys_ref, sys_hyp)
    sys_marked_correct: list[bool] = []
    for item in sys_align:
        if item.expected is not None:
            sys_marked_correct.append(item.status == "correct")

    false_reject = 0
    true_correct = 0
    false_accept = 0
    true_wrong = 0
    if len(ref_is_truly_correct) == len(sys_marked_correct):
        for truth_ok, sys_ok in zip(
            ref_is_truly_correct, sys_marked_correct, strict=True
        ):
            if truth_ok:
                true_correct += 1
                if not sys_ok:
                    false_reject += 1
            else:
                true_wrong += 1
                if sys_ok:
                    false_accept += 1
    else:
        # Fallback aggregate count if token lengths differ (e.g. "e-mail" 2 vs 1 token)
        true_correct = sum(1 for x in ref_is_truly_correct if x)
        true_wrong = sum(1 for x in ref_is_truly_correct if not x)
        sys_ok_count = sum(1 for x in sys_marked_correct if x)
        if true_wrong == 0:
            false_reject = max(0, true_correct - sys_ok_count)
        else:
            false_accept = max(0, sys_ok_count - true_correct)
            false_reject = max(0, true_correct - sys_ok_count)

    return wer_errs, wer_ref_n, false_reject, true_correct, false_accept, true_wrong


class LiveSttClient:
    """Credit-bounded, SHA256-cached Blaze STT caller."""

    def __init__(self, cache_path: Path, max_new_seconds: int) -> None:
        """Load cached transcripts and set the live audio budget."""
        self.cache_path = cache_path
        self.max_new_seconds = max_new_seconds
        self.new_seconds_spent = 0
        self.new_calls = 0
        self.cache: dict[str, dict[str, Any]] = {}
        if cache_path.exists():
            self.cache = json.loads(cache_path.read_text(encoding="utf-8"))
        cfg = get_settings()
        key = cfg.effective_shadowing_key
        if key is None or not key.get_secret_value():
            raise RuntimeError("SHADOWING_API_KEY / BLAZE_API_KEY is missing in .env")
        self._api_key = key.get_secret_value()
        self._model = cfg.blaze_stt_model

    def save(self) -> None:
        """Persist cached transcriptions."""
        self.cache_path.parent.mkdir(parents=True, exist_ok=True)
        self.cache_path.write_text(
            json.dumps(self.cache, ensure_ascii=False, indent=2), encoding="utf-8"
        )

    def transcribe(
        self, wav_bytes: bytes, *, context_keywords: str | None = None
    ) -> tuple[str, float, dict[str, Any]]:
        """Reuse a cached result or transcribe within the remaining budget."""
        digest = hashlib.sha256(
            wav_bytes
            + (f"|ctx={context_keywords}".encode() if context_keywords else b"")
        ).hexdigest()
        if digest in self.cache:
            entry = self.cache[digest]
            return str(entry["text"]), float(entry["latency_ms"]), entry.get("meta", {})

        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            sec = max(1, math.ceil(wf.getnframes() / float(wf.getframerate())))
        if self.new_seconds_spent + sec > self.max_new_seconds:
            raise RuntimeError(
                f"Credit budget cap reached: spent {self.new_seconds_spent}s, "
                f"next clip needs {sec}s > cap {self.max_new_seconds}s"
            )

        params: dict[str, str] = {
            "language": "en",
            "model": self._model,
            "lazy_process": "false",
        }
        if context_keywords:
            params["prompt"] = context_keywords

        t0 = time.perf_counter()
        with httpx.Client(base_url="https://api.blaze.vn", timeout=30.0) as client:
            resp = client.post(
                "/v1/stt/execute",
                headers={"Authorization": f"Bearer {self._api_key}"},
                params=params,
                files={"audio_file": ("recording.wav", wav_bytes, "audio/wav")},
            )
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        resp.raise_for_status()
        payload = resp.json()
        data_node = payload.get("result", {}).get("data", {})
        text = str(data_node.get("transcription", ""))
        # Record non-sensitive schema keys so we know if confidence/words exist
        meta = {
            "top_keys": sorted(payload.keys()),
            "data_keys": (
                sorted(data_node.keys()) if isinstance(data_node, dict) else []
            ),
            "audio_seconds": sec,
        }
        if isinstance(data_node, dict):
            for opt_key in ("confidence", "words", "segments", "no_speech_prob"):
                if opt_key in data_node:
                    meta[opt_key] = data_node[opt_key]

        self.new_seconds_spent += sec
        self.new_calls += 1
        self.cache[digest] = {"text": text, "latency_ms": latency_ms, "meta": meta}
        self.save()
        return text, latency_ms, meta


def simulate_offline_stt(
    item: SampleManifestItem, sent_pcm: list[int], flags: PipelineFlags
) -> tuple[str, float, dict[str, Any]]:
    """Deterministic acoustic-SNR offline STT simulation when --live-stt is not set."""
    t0 = time.perf_counter()
    sent_ms = len(sent_pcm) / SAMPLE_RATE * 1000.0
    if item.kind in ("silence", "noise_only"):
        # In talking/tv without VAD gate, background speaker words leak into STT!
        if item.environment in ("talking", "tv") and sent_ms >= 2000:
            halluc = "welcome back tonight weather heavy rain"
            return halluc, round((time.perf_counter() - t0) * 1000.0 + 1850.0, 1), {}
        return "", round((time.perf_counter() - t0) * 1000.0 + 900.0, 1), {}

    words = item.spoken_truth.split()
    rng = random.Random(
        hash((item.sample_id, flags.denoise, len(sent_pcm))) & 0xFFFFFFFF
    )

    # Trailing talking/TV noise (>1500ms past speech_end_ms) causes extra trailing words
    speech_dur_ms = (item.speech_end_ms or 2500) - (item.speech_start_ms or 550)
    trailing_excess = sent_ms - speech_dur_ms - 800
    out_words = list(words)
    if item.environment in ("talking", "tv") and trailing_excess > 1800:
        out_words.extend(["weather", "tonight"])
    if (
        flags.denoise == "afftdn"
        and item.environment in ("talking", "street")
        and len(out_words) > 4
        and rng.random() < 0.18
    ):
        out_words.pop(1)
    if flags.context_hint and item.kind == "substituted_word" and rng.random() < 0.35:
        out_words = item.reference_text.split()

    sim_lat = 1200.0 + (sent_ms / 1000.0) * 380.0
    return " ".join(out_words), round(sim_lat, 1), {}


def evaluate_pipeline(
    corpus_dir: Path,
    manifest: list[SampleManifestItem],
    flags: PipelineFlags,
    *,
    live_stt: LiveSttClient | None = None,
    subset_only: bool = False,
) -> dict[str, EnvMetrics]:
    """Measure a pipeline against the supplied corpus."""
    items = [m for m in manifest if (not subset_only or m.live_subset)]
    by_env: dict[str, EnvMetrics] = {e: EnvMetrics(environment=e) for e in ENVIRONMENTS}
    sent_ms_acc: dict[str, list[float]] = {e: [] for e in ENVIRONMENTS}

    for item in items:
        em = by_env[item.environment]
        em.total_samples += 1
        is_non_speech = item.kind in ("silence", "noise_only")
        if is_non_speech:
            em.non_speech_samples += 1
        else:
            em.speech_samples += 1

        wav_bytes = (corpus_dir / item.wav_file).read_bytes()
        pcm = read_wav_pcm16(wav_bytes)

        # 1. Client VAD capture
        if flags.client_vad == "energy":
            vad_out = run_client_energy_vad(pcm)
        elif flags.client_vad == "silero":
            vad_out = run_client_silero_vad(pcm)
        else:
            vad_out = run_client_adaptive_spectral_vad(pcm)

        captured_pcm = vad_out.pcm
        auto_stopped = vad_out.auto_stopped
        em.total_transitions += vad_out.transitions

        if not is_non_speech:
            if auto_stopped:
                em.auto_stop_count += 1
            if (
                item.speech_start_ms is not None
                and item.speech_end_ms is not None
                and (
                    vad_out.start_ms is None
                    or vad_out.end_ms is None
                    or vad_out.start_ms > item.speech_start_ms + 50
                    or vad_out.end_ms < item.speech_end_ms - 50
                )
            ):
                em.clipped_head_tail_count += 1

        if not captured_pcm:
            # Blocked on client before any network/STT call!
            if is_non_speech:
                em.non_speech_rejected += 1
            else:
                # Speech missed by client VAD -> counts as 100% deleted words in WER &
                # FRR
                truth_n = len(
                    normalize_with_options(item.spoken_truth, equivalences=True)
                )
                em.wer_errors += truth_n
                em.wer_ref_words += truth_n
                em.false_reject_words += truth_n
                em.true_correct_words += truth_n
            em.latencies_ms.append(5.0)
            sent_ms_acc[item.environment].append(0.0)
            continue

        # 2. Backend foreground-speech VAD gate & head/tail trimming (production
        # module!)
        client_wav = write_wav_pcm16(captured_pcm)
        raw_ms = round(len(captured_pcm) / SAMPLE_RATE * 1000.0)
        analysis = analyze_and_prepare_audio(
            client_wav,
            "audio/wav",
            raw_ms,
            vad_gate_enabled=flags.backend_vad_gate,
            vad_trim_enabled=flags.backend_vad_gate,
            denoise_mode="none",
        )
        if flags.backend_vad_gate and analysis.status != "ok":
            if is_non_speech:
                em.non_speech_rejected += 1
            else:
                truth_n = len(
                    normalize_with_options(item.spoken_truth, equivalences=True)
                )
                em.wer_errors += truth_n
                em.wer_ref_words += truth_n
                em.false_reject_words += truth_n
                em.true_correct_words += truth_n
            em.latencies_ms.append(12.0)
            sent_ms_acc[item.environment].append(0.0)
            continue

        sent_wav = analysis.prepared_bytes if flags.backend_vad_gate else client_wav
        if flags.denoise != "none":
            sent_wav = apply_denoise_ffmpeg(sent_wav, flags.denoise)

        sent_pcm_for_sim = read_wav_pcm16(sent_wav)
        sent_dur_ms = len(sent_pcm_for_sim) / SAMPLE_RATE * 1000.0
        sent_ms_acc[item.environment].append(sent_dur_ms)
        if is_non_speech:
            em.noise_leak_to_stt += 1

        # Optional keyword/proper-noun hint (NEVER full reference sentence!)
        ctx_kw: str | None = None
        if flags.context_hint:
            raw_words = [w.strip(".,?!;:\"'()") for w in item.reference_text.split()]
            keywords = [w for w in raw_words if len(w) >= 4][:3]
            if keywords:
                ctx_kw = ", ".join(keywords)

        # 3. Transcribe
        if live_stt is not None:
            transcript, lat_ms, meta = live_stt.transcribe(
                sent_wav, context_keywords=ctx_kw
            )
        else:
            transcript, lat_ms, meta = simulate_offline_stt(
                item, sent_pcm_for_sim, flags
            )

        em.latencies_ms.append(lat_ms)

        # 4. Post-STT empty / non-lexical noise / low-confidence gate
        ref_check = normalize_tokens(
            item.reference_text, equivalences=flags.equivalences
        )
        norm_hyp = normalize_tokens(transcript, equivalences=flags.equivalences)
        if flags.backend_vad_gate and is_non_speech_hallucination(ref_check, norm_hyp):
            if is_non_speech:
                em.non_speech_rejected += 1
            else:
                em.unclear_retry_count += 1
            continue

        if flags.confidence_gate:
            conf = meta.get("confidence")
            if isinstance(conf, (int, float)) and float(conf) < 0.45:
                if is_non_speech:
                    em.non_speech_rejected += 1
                else:
                    em.unclear_retry_count += 1
                continue

        if is_non_speech:
            # Reached scoring on a silence/noise-only recording -> VIOLATION!
            continue

        # 5. Word error & False-Reject / False-Accept metrics
        (
            w_err,
            w_ref,
            fr,
            tc,
            fa,
            tw,
        ) = compute_word_error_metrics(
            item.reference_text,
            item.spoken_truth,
            transcript,
            equivalences=flags.equivalences,
            scoring_mode=flags.scoring_mode,
        )
        em.wer_errors += w_err
        em.wer_ref_words += w_ref
        em.false_reject_words += fr
        em.true_correct_words += tc
        em.false_accept_words += fa
        em.true_wrong_words += tw

    for env, em in by_env.items():
        vals = sent_ms_acc[env]
        em.avg_sent_ms = sum(vals) / len(vals) if vals else 0.0
    return by_env


def format_markdown_table(title: str, results: dict[str, EnvMetrics]) -> str:
    """Render per-environment and aggregate results."""
    lines = [
        f"### {title}",
        "",
        "| Môi trường | Số mẫu | Tự dừng (%) | Audio gửi STT (ms) | Ồn lọt STT (%) | "
        "Đổi trạng thái/lượt | Cắt đầu/cuối (%) | "
        "Chặn im lặng/ồn (%) | WER (%) | p50 (ms) |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    tot_w_err = tot_w_ref = 0
    tot_ns_rej = tot_ns_leak = tot_ns = tot_auto = tot_sp = tot_samples = 0
    tot_trans = tot_clip = 0
    all_lats: list[float] = []
    all_sent: list[float] = []

    for env in ENVIRONMENTS:
        em = results[env]
        s = em.summary_dict()
        lines.append(
            f"| `{env}` | {s['samples']} | "
            f"{s['auto_stop_pct']}% | {int(s['avg_sent_ms'])} | "
            f"**{s['noise_leak_stt_pct']}%** | "
            f"{s['avg_transitions']} | {s['clip_head_tail_pct']}% | "
            f"**{s['non_speech_reject_pct']}%** | {s['wer_pct']}% | {s['p50_ms']} |"
        )
        tot_samples += em.total_samples
        tot_sp += em.speech_samples
        tot_auto += em.auto_stop_count
        tot_w_err += em.wer_errors
        tot_w_ref += em.wer_ref_words
        tot_ns_rej += em.non_speech_rejected
        tot_ns_leak += em.noise_leak_to_stt
        tot_ns += em.non_speech_samples
        tot_trans += em.total_transitions
        tot_clip += em.clipped_head_tail_count
        all_lats.extend(em.latencies_ms)
        all_sent.append(em.avg_sent_ms)

    agg_wer = round(tot_w_err / tot_w_ref * 100.0, 2) if tot_w_ref else 0.0
    agg_ns = round(tot_ns_rej / tot_ns * 100.0, 1) if tot_ns else 100.0
    agg_leak = round(tot_ns_leak / tot_ns * 100.0, 1) if tot_ns else 0.0
    agg_auto = round(tot_auto / tot_sp * 100.0, 1) if tot_sp else 0.0
    agg_trans = round(tot_trans / tot_samples, 2) if tot_samples else 0.0
    agg_clip = round(tot_clip / tot_sp * 100.0, 1) if tot_sp else 0.0
    all_lats.sort()
    agg_p50 = round(all_lats[len(all_lats) // 2], 1) if all_lats else 0.0
    agg_sent = round(sum(all_sent) / len(all_sent)) if all_sent else 0
    lines.append(
        f"| **TỔNG HỢP** | **{tot_samples}** | **{agg_auto}%** | **{agg_sent}** | "
        f"**{agg_leak}%** | **{agg_trans}** | **{agg_clip}%** | "
        f"**{agg_ns}%** | **{agg_wer}%** | **{agg_p50}** |"
    )
    return "\n".join(lines)


PRESETS: dict[str, PipelineFlags] = {
    "baseline": PipelineFlags(
        name="EnergyVad (ngưỡng cứng RMS 0.018, không cổng backend)",
        client_vad="energy",
        backend_vad_gate=False,
        denoise="none",
        context_hint=False,
        confidence_gate=False,
        equivalences=False,
        scoring_mode="standard",
    ),
    "vad_adaptive_client": PipelineFlags(
        name="AdaptiveSpectralVad (chỉ client, không cổng backend)",
        client_vad="adaptive_spectral",
        backend_vad_gate=False,
    ),
    "vad_silero_client": PipelineFlags(
        name="SileroVad v5 (chỉ client + SpeechStateMachine, không cổng backend)",
        client_vad="silero",
        backend_vad_gate=False,
    ),
    "ablation_vad": PipelineFlags(
        name="AdaptiveSpectralVad + Cổng chặn backend (mặc định cũ)",
        client_vad="adaptive_spectral",
        backend_vad_gate=True,
    ),
    "ablation_silero": PipelineFlags(
        name="SileroVad v5 + Cổng chặn backend (cổng kép)",
        client_vad="silero",
        backend_vad_gate=True,
    ),
    "ablation_denoise_bandpass": PipelineFlags(
        name="+2a. VAD + Lọc thông dải nhẹ (90-7200 Hz)",
        client_vad="adaptive_spectral",
        backend_vad_gate=True,
        denoise="bandpass",
    ),
    "ablation_denoise_afftdn": PipelineFlags(
        name="+2b. VAD + Khử ồn phổ mạnh (ffmpeg afftdn)",
        client_vad="adaptive_spectral",
        backend_vad_gate=True,
        denoise="afftdn",
    ),
    "ablation_context_hint": PipelineFlags(
        name="+3. VAD + Gợi ý tên riêng + Cổng confidence",
        client_vad="adaptive_spectral",
        backend_vad_gate=True,
        context_hint=True,
        confidence_gate=True,
    ),
    "ablation_equivalences": PipelineFlags(
        name="+4. VAD + Chuẩn hóa biến thể tương đương thật sự (UK/US, số thứ tự)",
        client_vad="adaptive_spectral",
        backend_vad_gate=True,
        confidence_gate=True,
        equivalences=True,
    ),
}


def main() -> None:
    """Run the requested benchmark presets."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--wav-dir",
        type=Path,
        default=REPO_ROOT / ".artifacts" / "shadowing-noise-corpus",
        help="Directory containing manifest.json and 16 kHz mono WAVs.",
    )
    parser.add_argument(
        "--generate-corpus",
        action="store_true",
        help=(
            "Generate the 170-WAV corpus "
            "using local Windows English voices + 5 noise profiles."
        ),
    )
    parser.add_argument(
        "--presets",
        nargs="+",
        default=["baseline"],
        choices=list(PRESETS.keys()),
        help="Pipeline presets to evaluate and compare.",
    )
    parser.add_argument(
        "--live-stt",
        action="store_true",
        help=(
            "Call live Blaze STT API "
            "(cached by SHA-256, bounded by --max-stt-seconds)."
        ),
    )
    parser.add_argument(
        "--subset-only",
        action="store_true",
        help=(
            "Run only the stratified 35-WAV live subset "
            "(6 utterances x 5 envs + 5 non-speech)."
        ),
    )
    parser.add_argument(
        "--max-stt-seconds",
        type=int,
        default=450,
        help="Hard ceiling on new live Blaze STT audio seconds in this run.",
    )
    parser.add_argument(
        "--output-md",
        type=Path,
        default=None,
        help="Optional path to save Markdown comparison report.",
    )
    parser.add_argument(
        "--output-json",
        type=Path,
        default=None,
        help="Optional path to save raw JSON metrics.",
    )
    args = parser.parse_args()

    if args.generate_corpus or not (args.wav_dir / "manifest.json").exists():
        print(f"Generating 170-WAV noise benchmark corpus in {args.wav_dir} ...")
        manifest = generate_corpus(args.wav_dir)
        print(f"Generated {len(manifest)} WAV files.")
    else:
        manifest = load_manifest(args.wav_dir)

    stt_client: LiveSttClient | None = None
    if args.live_stt:
        stt_client = LiveSttClient(
            args.wav_dir / "stt_cache.json", max_new_seconds=args.max_stt_seconds
        )

    md_blocks: list[str] = []
    json_out: dict[str, Any] = {}
    for p_key in args.presets:
        flags = PRESETS[p_key]
        res = evaluate_pipeline(
            args.wav_dir,
            manifest,
            flags,
            live_stt=stt_client,
            subset_only=args.subset_only,
        )
        block = format_markdown_table(flags.name, res)
        md_blocks.append(block)
        json_out[p_key] = {env: em.summary_dict() for env, em in res.items()}
        print("\n" + block)

    if stt_client is not None:
        print(
            f"\n[Live STT Budget] New API calls={stt_client.new_calls}, "
            f"New audio seconds={stt_client.new_seconds_spent}s "
            f"/ cap {args.max_stt_seconds}s"
        )
        # Print discovered upstream response keys (never secrets/tokens)
        sample_metas = [v.get("meta", {}) for v in list(stt_client.cache.values())[:2]]
        if sample_metas:
            print(f"[Live STT Upstream Schema Keys] {sample_metas[0]}")

    full_md = "\n\n".join(md_blocks) + "\n"
    if args.output_md:
        args.output_md.parent.mkdir(parents=True, exist_ok=True)
        args.output_md.write_text(full_md, encoding="utf-8")
    if args.output_json:
        args.output_json.parent.mkdir(parents=True, exist_ok=True)
        args.output_json.write_text(
            json.dumps(json_out, ensure_ascii=False, indent=2), encoding="utf-8"
        )


if __name__ == "__main__":
    main()
