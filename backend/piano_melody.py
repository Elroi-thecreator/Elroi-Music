"""Analyzes a separated vocals stem, recommends the best lead instrument,
and synthesizes Violin, Flute, Saxophone, Cello, or Grand Piano melody tracks.
"""

import subprocess
from pathlib import Path
from typing import Dict, List, Literal, Tuple

import numpy as np
import soundfile as sf

LeadInstrumentId = Literal["violin", "flute", "saxophone", "cello", "piano"]
VALID_LEAD_INSTRUMENTS: Tuple[LeadInstrumentId, ...] = (
    "violin",
    "flute",
    "saxophone",
    "cello",
    "piano",
)


def _detect_pitch_frames(
    mono: np.ndarray, sr: int, hop_sec: float = 0.02, win_sec: float = 0.045
) -> Tuple[np.ndarray, np.ndarray]:
    """Detects fundamental MIDI pitch and RMS energy per frame using autocorrelation."""
    hop = int(sr * hop_sec)
    win = int(sr * win_sec)
    min_lag = max(1, int(sr / 950.0))
    max_lag = min(win // 2, int(sr / 75.0))

    n_frames = max(0, (len(mono) - win) // hop)
    midis = np.zeros(n_frames, dtype=np.int32)
    rms_arr = np.zeros(n_frames, dtype=np.float32)

    for idx in range(n_frames):
        start = idx * hop
        frame = mono[start : start + win]
        rms = float(np.sqrt(np.mean(frame * frame)))
        rms_arr[idx] = rms
        if rms < 0.015:
            continue

        f_fft = np.fft.rfft(frame, n=win * 2)
        acf = np.fft.irfft(f_fft * np.conj(f_fft))[: max_lag + 1]
        energy0 = float(acf[0])
        if energy0 <= 1e-8:
            continue

        seg = acf[min_lag : max_lag + 1] / energy0
        best_rel = int(np.argmax(seg))
        if seg[best_rel] < 0.52:
            continue

        lag = min_lag + best_rel
        freq = sr / float(lag)
        midi = int(round(69.0 + 12.0 * np.log2(freq / 440.0)))
        if 36 <= midi <= 88:
            midis[idx] = midi

    return midis, rms_arr


def _smooth_and_extract_notes(
    midis: np.ndarray, rms_arr: np.ndarray, hop_sec: float = 0.02
) -> List[Tuple[float, float, int, float]]:
    """Median-smooths pitch frames and merges contiguous frames into melody notes."""
    n = len(midis)
    if n < 5:
        return []

    smoothed = midis.copy()
    for i in range(2, n - 2):
        window = midis[i - 2 : i + 3]
        voiced = window[window > 0]
        if len(voiced) >= 3:
            smoothed[i] = int(np.median(voiced))
        else:
            smoothed[i] = 0

    notes: List[Tuple[float, float, int, float]] = []
    cur_midi = 0
    cur_start = 0
    cur_rms: List[float] = []

    for i in range(n):
        m = int(smoothed[i])
        if m > 0 and m == cur_midi:
            cur_rms.append(float(rms_arr[i]))
        else:
            if cur_midi > 0:
                dur = (i - cur_start) * hop_sec
                if dur >= 0.09:
                    vel = min(1.0, max(0.35, float(np.mean(cur_rms)) * 5.0))
                    notes.append((cur_start * hop_sec, dur, cur_midi, vel))
            cur_midi = m
            cur_start = i
            cur_rms = [float(rms_arr[i])] if m > 0 else []

    if cur_midi > 0:
        dur = (n - cur_start) * hop_sec
        if dur >= 0.09:
            vel = min(1.0, max(0.35, float(np.mean(cur_rms)) * 5.0))
            notes.append((cur_start * hop_sec, dur, cur_midi, vel))

    return notes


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


def recommend_lead_instrument(vocals_mp3: Path) -> Dict[str, object]:
    """Analyzes the vocals stem to recommend the best-suiting lead instrument."""
    tmp_wav = vocals_mp3.with_suffix(".tmp_rec.wav")
    try:
        mono, sr = _decode_vocals_mono(vocals_mp3, tmp_wav)
        # Analyze up to first 60 seconds for fast recommendation
        sample = mono[: min(len(mono), sr * 60)]
        midis, rms_arr = _detect_pitch_frames(sample, sr)
        notes = _smooth_and_extract_notes(midis, rms_arr)

        if not notes:
            return {
                "recommended": "violin",
                "reason": "Expressive sustained Violin suits worship ballads naturally.",
                "median_midi": 62,
                "avg_note_sec": 0.35,
            }

        median_midi = float(np.median([n[2] for n in notes]))
        avg_dur = float(np.mean([n[1] for n in notes]))
        avg_vel = float(np.mean([n[3] for n in notes]))

        if avg_dur < 0.22:
            rec = "piano"
            reason = "Crisp rhythmic vocal phrasing suits Grand Piano clearly."
        elif median_midi < 55:
            rec = "cello"
            reason = "Deep, warm vocal register pairs richly with bowed Cello."
        elif avg_vel < 0.50 and median_midi >= 60:
            rec = "flute"
            reason = "Gentle, airy vocal dynamics suit peaceful Flute."
        elif 55 <= median_midi <= 61 and avg_dur >= 0.28:
            rec = "saxophone"
            reason = "Warm mid-range phrases suit soulful Saxophone."
        else:
            rec = "violin"
            reason = "Soaring, sustained worship melody suits expressive Violin."

        return {
            "recommended": rec,
            "reason": reason,
            "median_midi": round(median_midi, 1),
            "avg_note_sec": round(avg_dur, 2),
        }
    finally:
        tmp_wav.unlink(missing_ok=True)


def _render_sustained_instrument(
    notes: List[Tuple[float, float, int, float]],
    total_samples: int,
    sr: int,
    harmonics: List[Tuple[float, float]],
    attack_sec: float,
    vib_hz: float,
    vib_depth: float,
    gain: float,
    octave_shift: int = 0,
    breath_amount: float = 0.0,
) -> np.ndarray:
    out = np.zeros(total_samples, dtype=np.float32)
    rng = np.random.default_rng(42)

    for start_sec, dur_sec, midi, vel in notes:
        shifted_midi = max(36, min(88, midi + octave_shift * 12))
        freq = 440.0 * (2.0 ** ((shifted_midi - 69) / 12.0))
        render_sec = dur_sec + 0.18
        n_samp = int(render_sec * sr)
        start_idx = int(start_sec * sr)
        if start_idx >= total_samples or n_samp <= 0:
            continue
        n_samp = min(n_samp, total_samples - start_idx)

        t = np.arange(n_samp, dtype=np.float32) / float(sr)
        env = np.minimum(1.0, t / attack_sec)
        rel_start = int(dur_sec * sr)
        if rel_start < n_samp:
            rel_len = n_samp - rel_start
            env[rel_start:] *= np.linspace(1.0, 0.0, rel_len, dtype=np.float32)

        vib = vib_depth * np.minimum(1.0, np.maximum(0.0, (t - 0.10) / 0.12))
        inst_freq = freq * (1.0 + vib * np.sin(2.0 * np.pi * vib_hz * t))
        phase = 2.0 * np.pi * np.cumsum(inst_freq) / float(sr)

        tone = np.zeros(n_samp, dtype=np.float32)
        for mult, amp in harmonics:
            if freq * mult < sr * 0.45:
                tone += amp * np.sin(mult * phase)

        if breath_amount > 0.0:
            noise = rng.normal(0.0, 1.0, n_samp).astype(np.float32)
            tone += noise * breath_amount * np.exp(-t * 3.5)

        out[start_idx : start_idx + n_samp] += tone * env * (gain * vel)

    peak = float(np.max(np.abs(out)))
    if peak > 0.9:
        out *= 0.88 / peak
    return out


def _render_piano_notes(
    notes: List[Tuple[float, float, int, float]],
    total_samples: int,
    sr: int,
) -> np.ndarray:
    out = np.zeros(total_samples, dtype=np.float32)
    harmonics = [
        (1.0, 1.00, 1.8),
        (2.0, 0.42, 2.6),
        (3.0, 0.22, 3.6),
        (4.0, 0.12, 4.8),
        (5.0, 0.06, 6.2),
    ]
    for start_sec, dur_sec, midi, vel in notes:
        freq = 440.0 * (2.0 ** ((midi - 69) / 12.0))
        render_sec = min(dur_sec + 0.55, max(0.35, dur_sec + 0.45))
        n_samp = int(render_sec * sr)
        start_idx = int(start_sec * sr)
        if start_idx >= total_samples or n_samp <= 0:
            continue
        n_samp = min(n_samp, total_samples - start_idx)

        t = np.arange(n_samp, dtype=np.float32) / float(sr)
        attack = np.minimum(1.0, t / 0.012)
        tone = np.zeros(n_samp, dtype=np.float32)
        for mult, amp, decay_rate in harmonics:
            if freq * mult < sr * 0.45:
                tone += amp * np.sin(2.0 * np.pi * freq * mult * t) * np.exp(-decay_rate * t)

        rel_start = int(dur_sec * sr)
        if rel_start < n_samp:
            rel_len = n_samp - rel_start
            tone[rel_start:] *= np.linspace(1.0, 0.0, rel_len, dtype=np.float32)

        out[start_idx : start_idx + n_samp] += tone * attack * (0.28 * vel)

    peak = float(np.max(np.abs(out)))
    if peak > 0.9:
        out *= 0.88 / peak
    return out


def generate_lead_from_vocals(
    vocals_mp3: Path, out_mp3: Path, instrument: LeadInstrumentId = "violin"
) -> None:
    """Converts a separated vocals MP3 into the chosen lead instrument melody MP3."""
    tmp_wav = out_mp3.with_suffix(".tmp_vox.wav")
    tmp_inst_wav = out_mp3.with_suffix(".tmp_lead.wav")

    try:
        mono, sr = _decode_vocals_mono(vocals_mp3, tmp_wav)
        midis, rms_arr = _detect_pitch_frames(mono, sr)
        notes = _smooth_and_extract_notes(midis, rms_arr)

        if instrument == "piano":
            audio = _render_piano_notes(notes, len(mono), sr)
        elif instrument == "flute":
            audio = _render_sustained_instrument(
                notes,
                len(mono),
                sr,
                harmonics=[(1.0, 1.0), (2.0, 0.22), (3.0, 0.06)],
                attack_sec=0.055,
                vib_hz=4.8,
                vib_depth=0.0022,
                gain=0.25,
                octave_shift=1 if notes and np.median([n[2] for n in notes]) < 60 else 0,
                breath_amount=0.06,
            )
        elif instrument == "saxophone":
            audio = _render_sustained_instrument(
                notes,
                len(mono),
                sr,
                harmonics=[(1.0, 1.0), (2.0, 0.55), (3.0, 0.65), (4.0, 0.30), (5.0, 0.22)],
                attack_sec=0.035,
                vib_hz=5.0,
                vib_depth=0.0032,
                gain=0.19,
            )
        elif instrument == "cello":
            audio = _render_sustained_instrument(
                notes,
                len(mono),
                sr,
                harmonics=[(1.0, 1.0), (2.0, 0.65), (3.0, 0.35), (4.0, 0.16)],
                attack_sec=0.065,
                vib_hz=4.5,
                vib_depth=0.0025,
                gain=0.23,
                octave_shift=-1 if notes and np.median([n[2] for n in notes]) > 60 else 0,
            )
        else:  # violin
            audio = _render_sustained_instrument(
                notes,
                len(mono),
                sr,
                harmonics=[(1.0, 1.0), (2.0, 0.68), (3.0, 0.42), (4.0, 0.24), (5.0, 0.14), (6.0, 0.07)],
                attack_sec=0.045,
                vib_hz=5.4,
                vib_depth=0.0028,
                gain=0.20,
            )

        sf.write(str(tmp_inst_wav), audio, sr)
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                str(tmp_inst_wav),
                "-af",
                "aecho=0.8:0.88:55|90:0.28|0.20",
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

        # Merge contiguous blocks and absorb tiny <14s blips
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

        # Cap to at most 6 clean sections by merging shortest adjacent pairs if needed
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
