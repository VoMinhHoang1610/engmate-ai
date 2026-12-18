"""16 kHz speech-band VAD gate, head/tail trimming and optional ffmpeg denoise."""

from __future__ import annotations

import io
import math
import subprocess
import wave
from dataclasses import dataclass
from typing import Literal

SAMPLE_RATE = 16_000
FRAME_SAMPLES = 1_600  # 100 ms at 16 kHz
FRAME_MS = 100
CLIP_SAMPLE_THRESHOLD = 32_100
DenoiseMode = Literal["none", "bandpass", "afftdn"]
AudioGateStatus = Literal["ok", "no_speech", "unclear_noise"]
TOO_LITTLE_SPEECH_VI = (
    "Giọng nói trong bản ghi quá ngắn nên máy chưa chấm được. "
    "Lượt này không tính điểm, bạn hãy đọc lại cả câu nhé."
)

NON_LEXICAL_NOISE_TOKENS: frozenset[str] = frozenset(
    {"mm", "hmm", "mhm", "mmhmm", "uhhuh", "huh", "ah", "oh", "um", "uh", "erm"}
)


@dataclass(frozen=True)
class FrameFeatures:
    """Per-100ms frame energy, speech-band energy, ZCR and clipping count."""

    total_rms: float
    band_rms: float
    zcr: float
    clipped_count: int


@dataclass
class AudioAnalysisResult:
    """Outcome of server-side VAD check, silence/noise trimming and optional filter."""

    status: AudioGateStatus
    prepared_bytes: bytes
    prepared_mime: str
    duration_ms: int
    ambient_rms: float
    peak_rms: float
    snr_db: float
    clip_ratio: float
    warning_vi: str | None = None
    reject_detail_vi: str | None = None


def extract_frame_features(frame: list[int]) -> FrameFeatures:
    """Compute total RMS, 300-3400 Hz speech-band RMS, ZCR and clipping in O(N)."""
    n = len(frame)
    if n == 0:
        return FrameFeatures(0.0, 0.0, 0.0, 0)
    hp_prev_x = 0.0
    hp_prev_y = 0.0
    lp_prev_y = 0.0
    sum_total = 0.0
    sum_band = 0.0
    zero_crossings = 0
    prev_sign = 0
    clipped = 0

    for raw in frame:
        if abs(raw) >= CLIP_SAMPLE_THRESHOLD:
            clipped += 1
        x = raw / 32768.0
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

    return FrameFeatures(
        total_rms=math.sqrt(sum_total / n),
        band_rms=math.sqrt(sum_band / n),
        zcr=zero_crossings / float(n),
        clipped_count=clipped,
    )


def decode_wav_to_16k_mono(raw_bytes: bytes) -> list[int] | None:
    """Decode PCM16 WAV (any channel count or rate) to 16 kHz mono Int16 samples."""
    try:
        with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            rate = wf.getframerate()
            nframes = wf.getnframes()
            if sampwidth != 2 or channels < 1 or rate <= 0 or nframes <= 0:
                return None
            pcm_bytes = wf.readframes(nframes)
    except (wave.Error, EOFError):
        return None

    step = channels * 2
    mono: list[int] = []
    for offset in range(0, len(pcm_bytes) - step + 1, step):
        if channels == 1:
            mono.append(
                int.from_bytes(pcm_bytes[offset : offset + 2], "little", signed=True)
            )
        else:
            acc = 0
            for ch in range(channels):
                s_off = offset + ch * 2
                acc += int.from_bytes(
                    pcm_bytes[s_off : s_off + 2], "little", signed=True
                )
            mono.append(acc // channels)

    if rate == SAMPLE_RATE:
        return mono

    # Boxcar resample to 16 kHz (matches capture.worklet.js)
    ratio = rate / float(SAMPLE_RATE)
    out: list[int] = []
    phase = 0.0
    acc_sum = 0
    acc_cnt = 0
    for sample in mono:
        acc_sum += sample
        acc_cnt += 1
        phase += 1.0
        if phase >= ratio:
            out.append(max(-32768, min(32767, round(acc_sum / acc_cnt))))
            phase -= ratio
            acc_sum = 0
            acc_cnt = 0
    return out


def encode_16k_mono_wav(samples: list[int]) -> bytes:
    """Pack 16 kHz mono Int16 samples into a canonical RIFF WAV container."""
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


def _apply_ffmpeg_denoise(wav_bytes: bytes, mode: DenoiseMode) -> bytes:
    """Apply optional ffmpeg audio filter; fall back safely if ffmpeg is unavailable."""
    if mode == "none":
        return wav_bytes
    af = (
        "highpass=f=90,lowpass=f=7200"
        if mode == "bandpass"
        else "highpass=f=90,afftdn=nr=12:nf=-35,lowpass=f=7200"
    )
    try:
        proc = subprocess.run(
            [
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
                "-f",
                "s16le",
                "pipe:1",
            ],
            input=wav_bytes,
            capture_output=True,
            check=True,
            timeout=5.0,
        )
    except (FileNotFoundError, subprocess.SubprocessError):
        return wav_bytes

    raw = proc.stdout
    filtered = [
        int.from_bytes(raw[i : i + 2], "little", signed=True)
        for i in range(0, len(raw) - (len(raw) % 2), 2)
    ]
    return encode_16k_mono_wav(filtered) if filtered else wav_bytes


def analyze_and_prepare_audio(
    raw_bytes: bytes,
    mime: str,
    fallback_duration_ms: int,
    *,
    vad_gate_enabled: bool = True,
    vad_trim_enabled: bool = True,
    denoise_mode: DenoiseMode = "none",
    min_voiced_ms: int = 0,
) -> AudioAnalysisResult:
    """Run server-side VAD check, foreground silence trimming and optional denoise.

    ``min_voiced_ms`` rejects takes whose speech-plausible frames total less than
    this duration (server half of the client + server double gate).
    """
    samples: list[int] | None = None
    if mime in {"audio/wav", "audio/x-wav"}:
        samples = decode_wav_to_16k_mono(raw_bytes)

    if samples is None:
        return AudioAnalysisResult(
            status="ok",
            prepared_bytes=raw_bytes,
            prepared_mime=mime,
            duration_ms=fallback_duration_ms,
            ambient_rms=0.0,
            peak_rms=0.08,
            snr_db=20.0,
            clip_ratio=0.0,
        )

    n_frames = len(samples) // FRAME_SAMPLES
    if n_frames < 2:
        if vad_gate_enabled:
            return AudioAnalysisResult(
                status="no_speech",
                prepared_bytes=b"",
                prepared_mime=mime,
                duration_ms=0,
                ambient_rms=0.0,
                peak_rms=0.0,
                snr_db=0.0,
                clip_ratio=0.0,
                reject_detail_vi=(
                    "Bản ghi quá ngắn hoặc chưa có giọng nói. "
                    "Lượt này không tính điểm, bạn hãy bấm Đọc lại nhé."
                ),
            )
        return AudioAnalysisResult(
            status="ok",
            prepared_bytes=raw_bytes,
            prepared_mime=mime,
            duration_ms=fallback_duration_ms,
            ambient_rms=0.0,
            peak_rms=0.0,
            snr_db=0.0,
            clip_ratio=0.0,
        )

    feats: list[FrameFeatures] = []
    plausible_flags: list[bool] = []
    clipped_total = 0
    for idx in range(n_frames):
        fr = samples[idx * FRAME_SAMPLES : (idx + 1) * FRAME_SAMPLES]
        ft = extract_frame_features(fr)
        feats.append(ft)
        clipped_total += ft.clipped_count
        band_ratio = ft.band_rms / max(ft.total_rms, 1e-6)
        plausible_flags.append(
            band_ratio >= 0.40 and 0.012 <= ft.zcr <= 0.46 and ft.band_rms >= 0.016
        )

    sorted_band = sorted(f.band_rms for f in feats)
    sorted_tot = sorted(f.total_rms for f in feats)
    floor_band = sorted_band[max(0, int(len(sorted_band) * 0.20))]
    peak_band = sorted_band[min(len(sorted_band) - 1, int(len(sorted_band) * 0.92))]
    floor_tot = sorted_tot[max(0, int(len(sorted_tot) * 0.20))]
    peak_tot = sorted_tot[min(len(sorted_tot) - 1, int(len(sorted_tot) * 0.92))]

    snr_db = round(20.0 * math.log10(max(peak_band, 1e-5) / max(floor_band, 0.0015)), 1)
    clip_ratio = round(clipped_total / max(1, n_frames * FRAME_SAMPLES), 4)
    plausible_count = sum(1 for ok in plausible_flags if ok)

    if vad_gate_enabled:
        if plausible_count * FRAME_MS < min_voiced_ms:
            return AudioAnalysisResult(
                status="no_speech",
                prepared_bytes=b"",
                prepared_mime="audio/wav",
                duration_ms=0,
                ambient_rms=round(floor_tot, 4),
                peak_rms=round(peak_tot, 4),
                snr_db=snr_db,
                clip_ratio=clip_ratio,
                reject_detail_vi=TOO_LITTLE_SPEECH_VI,
            )
        if (
            plausible_count < 2
            or peak_band < 0.022
            or (floor_band > 0.012 and (peak_band / max(floor_band, 1e-5)) < 1.80)
        ):
            return AudioAnalysisResult(
                status="no_speech",
                prepared_bytes=b"",
                prepared_mime="audio/wav",
                duration_ms=0,
                ambient_rms=round(floor_tot, 4),
                peak_rms=round(peak_tot, 4),
                snr_db=snr_db,
                clip_ratio=clip_ratio,
                reject_detail_vi=(
                    "Chưa phát hiện giọng nói trong bản ghi "
                    "(chỉ có im lặng hoặc tiếng ồn nền). "
                    "Lượt này không tính điểm, bạn hãy thử đọc lại nhé."
                ),
            )
        # Elevated room noise (TV/talking) without distinct near-field voice
        if floor_tot >= 0.011 and (peak_band < 0.042 or snr_db < 5.5):
            return AudioAnalysisResult(
                status="unclear_noise",
                prepared_bytes=b"",
                prepared_mime="audio/wav",
                duration_ms=0,
                ambient_rms=round(floor_tot, 4),
                peak_rms=round(peak_tot, 4),
                snr_db=snr_db,
                clip_ratio=clip_ratio,
                reject_detail_vi=(
                    "Môi trường xung quanh khá ồn nên máy chưa nghe rõ giọng bạn "
                    "(lượt này không tính là sai). "
                    "Bạn hãy nói sát micro hơn hoặc đeo tai nghe có mic nhé."
                ),
            )

    warning_vi: str | None = None
    if clip_ratio >= 0.01:
        warning_vi = (
            "Âm thanh micro hơi lớn dẫn đến vỡ tiếng (clipping). "
            "Hãy để micro xa miệng hơn một chút."
        )
    elif floor_tot >= 0.032:
        warning_vi = (
            "Xung quanh đang có tạp âm lớn; đeo tai nghe có mic "
            "sẽ giúp nhận dạng chính xác hơn."
        )
    elif peak_tot < 0.030:
        warning_vi = (
            "Giọng thu hơi nhỏ; bạn nói to hoặc đưa micro lại gần hơn "
            "để máy nghe chuẩn nhất."
        )

    out_samples = samples
    if vad_trim_enabled:
        fg_thresh = max(0.016, floor_band * 1.70, peak_band * 0.34)
        fg_indices = [
            idx
            for idx, ft in enumerate(feats)
            if plausible_flags[idx] and ft.band_rms >= fg_thresh
        ]
        if fg_indices:
            # Pad 2 frames (200 ms) at start and 3 frames (300 ms) at end
            start_frame = max(0, fg_indices[0] - 2)
            end_frame = min(n_frames, fg_indices[-1] + 4)
            out_samples = samples[
                start_frame * FRAME_SAMPLES : end_frame * FRAME_SAMPLES
            ]

    prepared_wav = encode_16k_mono_wav(out_samples)
    if denoise_mode != "none":
        prepared_wav = _apply_ffmpeg_denoise(prepared_wav, denoise_mode)

    duration_ms = max(150, round((len(out_samples) / SAMPLE_RATE) * 1000))
    return AudioAnalysisResult(
        status="ok",
        prepared_bytes=prepared_wav,
        prepared_mime="audio/wav",
        duration_ms=duration_ms,
        ambient_rms=round(floor_tot, 4),
        peak_rms=round(peak_tot, 4),
        snr_db=snr_db,
        clip_ratio=clip_ratio,
        warning_vi=warning_vi,
    )


def is_non_speech_hallucination(ref_tokens: list[str], hyp_tokens: list[str]) -> bool:
    """Detect empty transcripts or single non-lexical noise vocalizations ('mm-hmm')."""
    if not hyp_tokens:
        return True
    if len(hyp_tokens) <= 2 and all(
        tok in NON_LEXICAL_NOISE_TOKENS and tok not in ref_tokens for tok in hyp_tokens
    ):
        return True
    return False
