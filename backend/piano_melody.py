"""Analyzes a separated vocals stem, recommends the best lead instrument,
and synthesizes expressive, rhythm-matched Violin, Flute, Saxophone, Cello,
or Grand Piano melody tracks using continuous vocal envelope & pitch tracking.
"""

import subprocess
from pathlib import Path
from typing import Dict, List, Literal, Tuple

import numpy as np
import soundfile as sf
import torch
import torchaudio

LeadInstrumentId = Literal["violin", "flute", "saxophone", "cello", "piano"]
VALID_LEAD_INSTRUMENTS: Tuple[LeadInstrumentId, ...] = (
    "violin",
    "flute",
    "saxophone",
    "cello",
    "piano",
)


def _decode_vocals_mono(vocals_mp3: Path, tmp_wav: Path) -> Tuple[np.ndarray, int]:
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(vocals_mp3),
            "-ac",
            "1",
            "-ar",
            "22050",
            str(tmp_wav),
        ],
        check=True,
        capture_output=True,
    )
    mono, sr = sf.read(str(tmp_wav), dtype="float32")
    return mono, sr


def _extract_continuous_contour(
    mono: np.ndarray, sr: int, frame_sec: float = 0.01
) -> Tuple[np.ndarray, np.ndarray]:
    """Extracts 10ms continuous pitch (Hz) and RMS loudness envelope from vocals."""
    hop = int(sr * frame_sec)
    wave_t = torch.from_numpy(mono).unsqueeze(0)
    with torch.no_grad():
        f0_t = torchaudio.functional.detect_pitch_frequency(
            wave_t,
            sample_rate=sr,
            frame_time=frame_sec,
            win_length=35,
            freq_low=75,
            freq_high=1000,
        )
    f0 = f0_t.squeeze(0).numpy().astype(np.float32)

    n_frames = len(f0)
    rms = np.zeros(n_frames, dtype=np.float32)
    win = hop * 2
    for i in range(n_frames):
        s = i * hop
        e = min(len(mono), s + win)
        if e > s:
            rms[i] = float(np.sqrt(np.mean(mono[s:e] ** 2)))

    # Normalize & apply gentle dynamic compression so soft & loud syllables both pop
    p95 = float(np.percentile(rms, 95)) if len(rms) > 0 else 0.1
    scale = max(0.04, p95)
    norm_rms = np.clip(rms / scale, 0.0, 1.35)

    # Gate silence/breaths cleanly
    gate = np.where(rms >= 0.014, 1.0, 0.0).astype(np.float32)
    env = np.sqrt(norm_rms) * gate

    # Smooth envelope lightly (preserve fast syllable rhythm, remove frame jitter)
    smooth_env = env.copy()
    for i in range(1, n_frames - 1):
        smooth_env[i] = 0.25 * env[i - 1] + 0.5 * env[i] + 0.25 * env[i + 1]

    # Fill tiny unvoiced pitch dips (< 50ms) by holding previous valid f0
    clean_f0 = f0.copy()
    last_valid = 220.0
    gap = 0
    for i in range(n_frames):
        if clean_f0[i] >= 75.0 and smooth_env[i] > 0.05:
            # Smooth octave jumps (> 1.8x) over 1 frame
            if gap == 0 and last_valid > 0 and abs(np.log2(clean_f0[i] / last_valid)) > 0.85:
                clean_f0[i] = 0.5 * last_valid + 0.5 * clean_f0[i]
            last_valid = clean_f0[i]
            gap = 0
        else:
            gap += 1
            if gap <= 6:
                clean_f0[i] = last_valid
            else:
                clean_f0[i] = last_valid
                smooth_env[i] *= 0.2

    # 3-frame median filter on f0 to kill single-frame spikes while keeping gamakas/slides
    med_f0 = clean_f0.copy()
    for i in range(1, n_frames - 1):
        med_f0[i] = float(np.median(clean_f0[i - 1 : i + 2]))

    return med_f0, smooth_env


def recommend_lead_instrument(vocals_mp3: Path) -> Dict[str, object]:
    """Analyzes the vocals stem to recommend the best-suiting lead instrument."""
    tmp_wav = vocals_mp3.with_suffix(".tmp_rec.wav")
    try:
        mono, sr = _decode_vocals_mono(vocals_mp3, tmp_wav)
        sample = mono[: min(len(mono), sr * 60)]
        f0, env = _extract_continuous_contour(sample, sr)
        voiced_f0 = f0[env > 0.18]

        if len(voiced_f0) < 20:
            return {
                "recommended": "violin",
                "reason": "Expressive sustained Violin suits worship ballads naturally.",
                "median_midi": 62,
                "avg_note_sec": 0.35,
            }

        med_hz = float(np.median(voiced_f0))
        median_midi = float(69.0 + 12.0 * np.log2(med_hz / 440.0))
        # Estimate rhythmic syllable rate from envelope peaks
        diffs = np.diff(env)
        onsets = int(np.sum((diffs[:-1] > 0.08) & (diffs[1:] <= 0.08)))
        dur_sec = len(sample) / float(sr)
        syllables_per_sec = onsets / max(1.0, dur_sec)

        if syllables_per_sec > 3.2:
            rec = "piano"
            reason = "Fast rhythmic vocal syllables suit crisp Grand Piano."
        elif median_midi < 55:
            rec = "cello"
            reason = "Deep, warm vocal register pairs richly with bowed Cello."
        elif float(np.mean(env[env > 0.1])) < 0.45 and median_midi >= 60:
            rec = "flute"
            reason = "Gentle, airy vocal phrasing suits peaceful Flute."
        elif 55 <= median_midi <= 61:
            rec = "saxophone"
            reason = "Warm mid-range phrases suit soulful Saxophone."
        else:
            rec = "violin"
            reason = "Soaring, expressive worship melody suits bowed Violin."

        return {
            "recommended": rec,
            "reason": reason,
            "median_midi": round(median_midi, 1),
            "avg_note_sec": round(1.0 / max(0.5, syllables_per_sec), 2),
        }
    finally:
        tmp_wav.unlink(missing_ok=True)


def _render_continuous_instrument(
    f0_frames: np.ndarray,
    env_frames: np.ndarray,
    total_samples: int,
    sr: int,
    harmonics: List[Tuple[float, float]],
    octave_mult: float = 1.0,
    vib_hz: float = 5.4,
    vib_depth: float = 0.003,
    shimmer_oct_amp: float = 0.0,
    breath_amp: float = 0.0,
    master_gain: float = 0.34,
) -> np.ndarray:
    """Synthesizes a continuous, dynamic, rhythm-locked instrument following f0(t) and env(t)."""
    n_frames = len(f0_frames)
    if n_frames < 2:
        return np.zeros(total_samples, dtype=np.float32)

    x_frames = np.linspace(0, total_samples - 1, n_frames, dtype=np.float32)
    x_samp = np.arange(total_samples, dtype=np.float32)

    f0_s = np.interp(x_samp, x_frames, f0_frames).astype(np.float32) * octave_mult
    env_s = np.interp(x_samp, x_frames, env_frames).astype(np.float32)

    t_sec = x_samp / float(sr)
    inst_freq = f0_s * (1.0 + vib_depth * np.sin(2.0 * np.pi * vib_hz * t_sec))
    phase = (2.0 * np.pi * np.cumsum(inst_freq) / float(sr)).astype(np.float32)

    out = np.zeros(total_samples, dtype=np.float32)
    for mult, amp in harmonics:
        # Dynamic brightness: upper harmonics bloom louder on accented vocal syllables
        dyn = np.clip(0.55 + 0.45 * env_s, 0.3, 1.1) if mult >= 3.0 else 1.0
        out += amp * dyn * np.sin(mult * phase)

    if shimmer_oct_amp > 0.0:
        out += shimmer_oct_amp * (0.5 + 0.5 * env_s) * np.sin(2.0 * phase)

    if breath_amp > 0.0:
        rng = np.random.default_rng(7)
        noise = rng.normal(0.0, 1.0, total_samples).astype(np.float32)
        out += noise * breath_amp * env_s

    out *= env_s * master_gain

    peak = float(np.max(np.abs(out)))
    if peak > 0.92:
        out *= 0.90 / peak
    return out


def _render_syllable_piano(
    f0_frames: np.ndarray,
    env_frames: np.ndarray,
    total_samples: int,
    sr: int,
    frame_sec: float = 0.01,
) -> np.ndarray:
    """Detects vocal syllable onsets and strikes crisp, bright Grand Piano notes."""
    out = np.zeros(total_samples, dtype=np.float32)
    n_frames = len(env_frames)
    min_gap_frames = int(0.075 / frame_sec)  # >= 75ms between strikes

    onsets: List[Tuple[int, float, float]] = []
    last_idx = -min_gap_frames
    for i in range(2, n_frames - 2):
        slope = env_frames[i] - env_frames[i - 2]
        if (
            env_frames[i] > 0.16
            and slope > 0.055
            and env_frames[i] >= env_frames[i - 1]
            and (i - last_idx) >= min_gap_frames
        ):
            hz = float(np.median(f0_frames[i : min(n_frames, i + 4)]))
            if hz >= 75.0:
                midi = int(round(69.0 + 12.0 * np.log2(hz / 440.0)))
                vel = min(1.0, max(0.35, float(env_frames[i])))
                onsets.append((i, 440.0 * (2.0 ** ((midi - 69) / 12.0)), vel))
                last_idx = i

    harmonics = [
        (1.0, 1.00, 1.7),
        (2.0, 0.48, 2.5),
        (3.0, 0.28, 3.4),
        (4.0, 0.16, 4.5),
        (5.0, 0.09, 5.8),
        (6.0, 0.05, 7.2),
    ]

    for idx, freq, vel in onsets:
        start_idx = int(idx * frame_sec * sr)
        n_samp = min(int(0.85 * sr), total_samples - start_idx)
        if n_samp <= 0:
            continue
        t = np.arange(n_samp, dtype=np.float32) / float(sr)
        attack = np.minimum(1.0, t / 0.008)
        tone = np.zeros(n_samp, dtype=np.float32)
        for mult, amp, decay in harmonics:
            if freq * mult < sr * 0.45:
                tone += amp * np.sin(2.0 * np.pi * freq * mult * t) * np.exp(-decay * t)
        out[start_idx : start_idx + n_samp] += tone * attack * (0.32 * vel)

    peak = float(np.max(np.abs(out)))
    if peak > 0.92:
        out *= 0.90 / peak
    return out


def generate_lead_from_vocals(
    vocals_mp3: Path, out_mp3: Path, instrument: LeadInstrumentId = "violin"
) -> None:
    """Converts a separated vocals MP3 into a rhythm-matched expressive lead instrument."""
    tmp_wav = out_mp3.with_suffix(".tmp_vox.wav")
    tmp_inst_wav = out_mp3.with_suffix(".tmp_lead.wav")

    try:
        mono, sr = _decode_vocals_mono(vocals_mp3, tmp_wav)
        f0_frames, env_frames = _extract_continuous_contour(mono, sr, frame_sec=0.01)
        voiced = f0_frames[env_frames > 0.15]
        med_hz = float(np.median(voiced)) if len(voiced) > 0 else 260.0

        if instrument == "piano":
            audio = _render_syllable_piano(f0_frames, env_frames, len(mono), sr)
        elif instrument == "flute":
            oct_mult = 2.0 if med_hz < 240.0 else 1.0
            audio = _render_continuous_instrument(
                f0_frames,
                env_frames,
                len(mono),
                sr,
                harmonics=[(1.0, 1.0), (2.0, 0.28), (3.0, 0.10), (4.0, 0.04)],
                octave_mult=oct_mult,
                vib_hz=4.9,
                vib_depth=0.0025,
                breath_amp=0.045,
                master_gain=0.38,
            )
        elif instrument == "saxophone":
            audio = _render_continuous_instrument(
                f0_frames,
                env_frames,
                len(mono),
                sr,
                harmonics=[
                    (1.0, 1.0),
                    (2.0, 0.62),
                    (3.0, 0.70),
                    (4.0, 0.38),
                    (5.0, 0.26),
                    (6.0, 0.14),
                    (7.0, 0.08),
                ],
                octave_mult=1.0,
                vib_hz=5.1,
                vib_depth=0.0036,
                master_gain=0.28,
            )
        elif instrument == "cello":
            oct_mult = 0.5 if med_hz > 280.0 else 1.0
            audio = _render_continuous_instrument(
                f0_frames,
                env_frames,
                len(mono),
                sr,
                harmonics=[
                    (1.0, 1.0),
                    (2.0, 0.72),
                    (3.0, 0.44),
                    (4.0, 0.26),
                    (5.0, 0.15),
                    (6.0, 0.08),
                ],
                octave_mult=oct_mult,
                vib_hz=4.6,
                vib_depth=0.0028,
                master_gain=0.32,
            )
        else:  # violin
            oct_mult = 2.0 if med_hz < 200.0 else 1.0
            audio = _render_continuous_instrument(
                f0_frames,
                env_frames,
                len(mono),
                sr,
                harmonics=[
                    (1.0, 1.0),
                    (2.0, 0.74),
                    (3.0, 0.52),
                    (4.0, 0.34),
                    (5.0, 0.22),
                    (6.0, 0.14),
                    (7.0, 0.09),
                    (8.0, 0.05),
                ],
                octave_mult=oct_mult,
                vib_hz=5.5,
                vib_depth=0.0032,
                shimmer_oct_amp=0.18,
                master_gain=0.28,
            )

        sf.write(str(tmp_inst_wav), audio, sr)
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(tmp_inst_wav),
                "-af",
                "highpass=f=120,treble=g=2.5,aecho=0.8:0.88:50|85:0.26|0.18",
                "-ac",
                "2",
                "-c:a",
                "libmp3lame",
                "-b:a",
                "192k",
                str(out_mp3),
            ],
            check=True,
            capture_output=True,
        )
    finally:
        tmp_wav.unlink(missing_ok=True)
        tmp_inst_wav.unlink(missing_ok=True)


def _fmt_time(sec: float) -> str:
    m = int(sec // 60)
    s = int(sec % 60)
    return f"{m}:{s:02d}"


def detect_song_sections(vocals_mp3: Path, band_mp3: Path) -> List[Dict[str, object]]:
    """Detects real full-song sections (Intro, Verse, Chorus, Interlude, Outro)
    across the entire song using vocal activity + band energy."""
    tmp_v = vocals_mp3.with_suffix(".tmp_sec_v.wav")
    tmp_b = band_mp3.with_suffix(".tmp_sec_b.wav")
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(vocals_mp3), "-ac", "1", "-ar", "4000", str(tmp_v)],
            check=True,
            capture_output=True,
        )
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(band_mp3), "-ac", "1", "-ar", "4000", str(tmp_b)],
            check=True,
            capture_output=True,
        )
        v_mono, sr = sf.read(str(tmp_v), dtype="float32")
        b_mono, _ = sf.read(str(tmp_b), dtype="float32")
        n_samp = min(len(v_mono), len(b_mono))
        duration = n_samp / float(sr)

        step = sr * 2  # 2-second blocks
        n_blocks = max(1, n_samp // step)
        v_rms = np.array(
            [float(np.sqrt(np.mean(v_mono[i * step : (i + 1) * step] ** 2))) for i in range(n_blocks)]
        )
        b_rms = np.array(
            [float(np.sqrt(np.mean(b_mono[i * step : (i + 1) * step] ** 2))) for i in range(n_blocks)]
        )

        v_thresh = max(0.012, float(np.percentile(v_rms, 35)) * 1.1)
        b_high = float(np.percentile(b_rms, 65))

        labels: List[str] = []
        for i in range(n_blocks):
            has_vox = v_rms[i] >= v_thresh
            if not has_vox:
                labels.append("inst")
            elif b_rms[i] >= b_high:
                labels.append("chorus")
            else:
                labels.append("verse")

        segs: List[Dict[str, object]] = []
        for i, lbl in enumerate(labels):
            s_sec = float(i * 2)
            e_sec = min(duration, float((i + 1) * 2))
            if segs and segs[-1]["kind"] == lbl:
                segs[-1]["endSec"] = e_sec
            else:
                segs.append({"kind": lbl, "startSec": s_sec, "endSec": e_sec})

        merged: List[Dict[str, object]] = []
        for seg in segs:
            dur = float(seg["endSec"]) - float(seg["startSec"])
            if merged and dur < 14.0 and seg["startSec"] > 0:
                merged[-1]["endSec"] = seg["endSec"]
            else:
                merged.append(seg)

        while len(merged) > 6:
            min_idx = min(
                range(1, len(merged)),
                key=lambda idx: float(merged[idx]["endSec"]) - float(merged[idx]["startSec"]),
            )
            merged[min_idx - 1]["endSec"] = merged[min_idx]["endSec"]
            merged.pop(min_idx)

        sections: List[Dict[str, object]] = [
            {
                "id": "full-song",
                "label": "Full Song (Play All)",
                "description": f"0:00 – {_fmt_time(duration)}",
                "startSec": 0.0,
                "endSec": round(duration, 1),
                "energyLevel": "full",
            }
        ]

        v_count = 0
        c_count = 0
        i_count = 0
        for idx, seg in enumerate(merged):
            s_sec = float(seg["startSec"])
            e_sec = float(seg["endSec"])
            kind = str(seg["kind"])
            if kind == "inst":
                if idx == 0:
                    title = "Intro (Instrumental)"
                elif idx == len(merged) - 1:
                    title = "Outro (Instrumental)"
                else:
                    i_count += 1
                    title = f"Instrumental Interlude {i_count}" if i_count > 1 else "Instrumental Interlude"
                lvl = "soft"
            elif kind == "chorus":
                c_count += 1
                title = f"Chorus / Full Band {c_count}" if c_count > 1 else "Chorus / Full Band"
                lvl = "full"
            else:
                v_count += 1
                title = f"Verse / Worship {v_count}" if v_count > 1 else "Verse / Worship"
                lvl = "medium"

            sections.append(
                {
                    "id": f"sec-{idx + 1}",
                    "label": title,
                    "description": f"{_fmt_time(s_sec)} – {_fmt_time(e_sec)}",
                    "startSec": round(s_sec, 1),
                    "endSec": round(e_sec, 1),
                    "energyLevel": lvl,
                }
            )

        return sections
    finally:
        tmp_v.unlink(missing_ok=True)
        tmp_b.unlink(missing_ok=True)
