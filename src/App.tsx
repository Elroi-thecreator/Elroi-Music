import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Disc,
  Download,
  Headphones,
  Mic,
  Pause,
  Play,
  Radio,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Video,
  Volume2,
} from 'lucide-react';
import {
  BACKGROUND_LAYERS,
  BackgroundLayerId,
  NoteName,
  PROGRESSION_PRESETS,
  ScaleMode,
  SongSection,
  WORSHIP_KEYS,
  WORSHIP_STYLES,
  WorshipStyleId,
  buildDiatonicChord,
  frequencyToMidi,
  midiToNoteName,
} from './audio/musicTheory';
import {
  Mp3VersionSegment,
  analyzeMp3Structure,
} from './audio/mp3StructureAnalyzer';
import {
  BaseAudioStemId,
  REAL_STEM_META,
  RealStemId,
  StemPlayerStatus,
  stemPlayer,
} from './audio/stemPlayer';
import {
  PitchFrame,
  VocalAnalysisResult,
  analyzeVocalWindow,
  detectPitch,
} from './audio/vocalAnalyzer';
import { EngineStatus, worshipEngine } from './audio/worshipEngine';

const LISTEN_DURATION_MS = 15000;
const SAVED_KARAOKE_KEY = 'selahflow_saved_karaoke_v1';

interface QueueJobItem {
  job_id: string;
  filename: string;
  status: 'queued' | 'processing' | 'done' | 'error';
  progress: number;
  elapsed_sec?: number;
  estimated_total_sec?: number;
  eta_sec?: number;
  error?: string;
}

interface SavedKaraokeMix {
  id: string;
  name: string;
  jobId: string;
  baseBpm: number;
  keyLabel: string;
  tempoRate: number;
  stemEnabled: Record<RealStemId, boolean>;
  stemVolumes: Record<RealStemId, number>;
  leadInstrument?: LeadInstrumentId;
  hasLeadMelody?: boolean;
  versions: Mp3VersionSegment[];
  createdAt: string;
}

const LEAD_INSTRUMENT_OPTIONS = [
  { id: 'violin', label: 'Violin' },
  { id: 'flute', label: 'Flute' },
  { id: 'saxophone', label: 'Saxophone' },
  { id: 'cello', label: 'Cello' },
  { id: 'piano', label: 'Grand Piano' },
] as const;

type LeadInstrumentId = (typeof LEAD_INSTRUMENT_OPTIONS)[number]['id'];

const SPEED_PRESETS = [0.75, 0.85, 0.95, 1.0, 1.1, 1.2];
const TEMPO_PRESETS = [
  { label: 'Slow 62', bpm: 62 },
  { label: 'Ballad 74', bpm: 74 },
  { label: 'Anthem 88', bpm: 88 },
  { label: 'Praise 118', bpm: 118 },
];

const SECTIONS: { id: SongSection; label: string }[] = [
  { id: 'intro', label: 'Intro (Soft)' },
  { id: 'verse', label: 'Verse' },
  { id: 'chorus', label: 'Chorus (Full)' },
  { id: 'bridge', label: 'Bridge' },
];

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<'karaoke' | 'creator'>('karaoke');

  // --- AI STEM KARAOKE STATE ---
  const [stemStatus, setStemStatus] = useState<StemPlayerStatus>(
    stemPlayer.getStatus()
  );
  const [stemEnabled, setStemEnabled] = useState<Record<RealStemId, boolean>>({
    piano: true,
    guitar_rhythm: true,
    guitar_lead: true,
    other_pad: true,
    other_strings: true,
    other_synth: true,
    bass: true,
    drums_kick: true,
    drums_snare: true,
    drums_cymbals: true,
    lead_melody: false,
  });
  const [stemVolumes, setStemVolumes] = useState<Record<RealStemId, number>>({
    piano: 1.0,
    guitar_rhythm: 1.0,
    guitar_lead: 1.0,
    other_pad: 1.0,
    other_strings: 1.0,
    other_synth: 1.0,
    bass: 1.0,
    drums_kick: 1.0,
    drums_snare: 1.0,
    drums_cymbals: 1.0,
    lead_melody: 1.15,
  });
  const [selectedLeadInst, setSelectedLeadInst] =
    useState<LeadInstrumentId>('violin');
  const [recommendedLead, setRecommendedLead] = useState<{
    recommended: LeadInstrumentId;
    reason: string;
  } | null>(null);
  const [hasLeadMelody, setHasLeadMelody] = useState(false);
  const [isBuildingLeadMelody, setIsBuildingLeadMelody] = useState(false);
  const [isUploadingQueue, setIsUploadingQueue] = useState(false);

  const [mp3FileName, setMp3FileName] = useState<string | null>(null);
  const [currentJobId, setCurrentJobId] = useState<string | null>(null);
  const [sepStatus, setSepStatus] = useState<'idle' | 'processing' | 'done'>(
    'idle'
  );
  const [sepProgress, setSepProgress] = useState(0);
  const [sepEtaSec, setSepEtaSec] = useState<number | null>(null);
  const [sepEstTotalSec, setSepEstTotalSec] = useState<number | null>(null);
  const [sepElapsedSec, setSepElapsedSec] = useState<number>(0);
  const [mp3BaseBpm, setMp3BaseBpm] = useState(72);
  const [mp3KeyLabel, setMp3KeyLabel] = useState('—');
  const [mp3Versions, setMp3Versions] = useState<Mp3VersionSegment[]>([]);
  const [activeVersionId, setActiveVersionId] = useState('full-song');
  const [loopSection, setLoopSection] = useState(false);

  const [karaokeNameInput, setKaraokeNameInput] = useState('');
  const [savedKaraoke, setSavedKaraoke] = useState<SavedKaraokeMix[]>(() => {
    try {
      const raw = localStorage.getItem(SAVED_KARAOKE_KEY);
      return raw ? (JSON.parse(raw) as SavedKaraokeMix[]) : [];
    } catch {
      return [];
    }
  });
  const [queueItems, setQueueItems] = useState<QueueJobItem[]>([]);
  const [isSingleInstrumental, setIsSingleInstrumental] = useState(false);

  // --- 15s SING CREATOR STATE ---
  const [keyRoot, setKeyRoot] = useState<NoteName>('G');
  const [mode, setMode] = useState<ScaleMode>('major');
  const [bpm, setBpm] = useState<number>(74);
  const [styleId, setStyleId] = useState<WorshipStyleId>('power-ballad');
  const [progressionId, setProgressionId] = useState<string>('anthem');
  const [section, setSection] = useState<SongSection>('chorus');
  const [enabledLayers, setEnabledLayers] = useState<BackgroundLayerId[]>([
    'grand-piano',
    'strings',
    'shimmer-pad',
    'lead-guitar',
    'bass',
    'drums',
  ]);
  const [engineStatus, setEngineStatus] = useState<EngineStatus>(
    worshipEngine.getStatus()
  );

  // --- SHARED MIXER & RECORDING STATE ---
  const [musicVolume, setMusicVolume] = useState(0.9);
  const [micVolume, setMicVolume] = useState(0.95);
  const [vocalReverb, setVocalReverb] = useState(0.25);

  const [isListening, setIsListening] = useState(false);
  const [listenSecondsLeft, setListenSecondsLeft] = useState(15.0);
  const [liveMicLevel, setLiveMicLevel] = useState(0);
  const [liveNoteLabel, setLiveNoteLabel] = useState<string>('—');
  const [lastAnalysis, setLastAnalysis] = useState<VocalAnalysisResult | null>(
    null
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [isRecording, setIsRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [micConnected, setMicConnected] = useState(false);

  // MP4 Video Export state
  const [videoTitle, setVideoTitle] = useState('Elroi Music');
  const [videoSubtitle, setVideoSubtitle] = useState(
    'Live Instrumental & Worship'
  );
  const [videoTheme, setVideoTheme] = useState<
    'sanctuary-gold' | 'heavenly-blue' | 'night-worship' | 'warm-sunrise'
  >('sanctuary-gold');
  const [isExportingMp4, setIsExportingMp4] = useState(false);

  const micStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const listenRafRef = useRef<number | null>(null);
  const listenCtxRef = useRef<AudioContext | null>(null);
  const mp3InputRef = useRef<HTMLInputElement | null>(null);
  const instInputRef = useRef<HTMLInputElement | null>(null);
  const mp4AudioInputRef = useRef<HTMLInputElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const refreshQueue = async () => {
    try {
      const res = await fetch('/music/api/queue', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { items: QueueJobItem[] };
        setQueueItems(data.items ?? []);
      }
    } catch {
      // ignore
    }
  };

  const refreshSavedMixesFromDb = async () => {
    try {
      const res = await fetch('/music/api/saved-mixes', { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as { items: SavedKaraokeMix[] };
        if (Array.isArray(data.items) && data.items.length > 0) {
          setSavedKaraoke(data.items);
          try {
            localStorage.setItem(SAVED_KARAOKE_KEY, JSON.stringify(data.items));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void refreshQueue();
    void refreshSavedMixesFromDb();
    const u1 = stemPlayer.subscribe(setStemStatus);
    const u2 = worshipEngine.subscribe(setEngineStatus);
    return () => {
      u1();
      u2();
    };
  }, []);

  const activeQueueJob = useMemo(
    () => queueItems.find((q) => q.status === 'processing') ?? null,
    [queueItems]
  );

  const hasPendingQueue = useMemo(
    () =>
      queueItems.some(
        (q) => q.status === 'queued' || q.status === 'processing'
      ),
    [queueItems]
  );

  useEffect(() => {
    if (!hasPendingQueue) {
      if (sepStatus === 'processing') setSepStatus('idle');
      return;
    }
    setSepStatus('processing');
    if (activeQueueJob) {
      setSepProgress(activeQueueJob.progress ?? 5);
      if (typeof activeQueueJob.elapsed_sec === 'number') {
        setSepElapsedSec(activeQueueJob.elapsed_sec);
      }
      if (typeof activeQueueJob.estimated_total_sec === 'number') {
        setSepEstTotalSec(activeQueueJob.estimated_total_sec);
      }
      if (typeof activeQueueJob.eta_sec === 'number') {
        setSepEtaSec(activeQueueJob.eta_sec);
      }
    }
  }, [hasPendingQueue, activeQueueJob, sepStatus]);

  useEffect(() => {
    if (!hasPendingQueue) return;
    const timer = window.setInterval(() => {
      void refreshQueue();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [hasPendingQueue]);

  useEffect(() => {
    stemPlayer.setMasterVolume(musicVolume);
    worshipEngine.updateConfig({
      key: keyRoot,
      mode,
      bpm,
      styleId,
      progressionId,
      section,
      musicVolume,
      enabledLayers,
    });
  }, [
    keyRoot,
    mode,
    bpm,
    styleId,
    progressionId,
    section,
    musicVolume,
    enabledLayers,
  ]);

  useEffect(() => {
    stemPlayer.updateMicVolume(micVolume);
    worshipEngine.updateMicMix(micVolume, vocalReverb);
  }, [micVolume, vocalReverb]);

  useEffect(() => {
    if (sepStatus !== 'processing') return;
    const timer = window.setInterval(() => {
      setSepElapsedSec((prev) => prev + 1);
      setSepEtaSec((prev) => (prev !== null && prev > 1 ? prev - 1 : prev));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sepStatus]);

  useEffect(() => {
    return () => {
      if (listenRafRef.current) cancelAnimationFrame(listenRafRef.current);
      if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
      stemPlayer.stop();
      worshipEngine.stop();
    };
  }, []);

  const currentProgression = useMemo(
    () =>
      PROGRESSION_PRESETS.find((p) => p.id === progressionId) ??
      PROGRESSION_PRESETS[0],
    [progressionId]
  );

  const chordTiles = useMemo(() => {
    return currentProgression.degrees.map((deg, idx) => {
      const voicing = buildDiatonicChord(keyRoot, mode, deg);
      return {
        roman: currentProgression.roman[idx],
        symbol: voicing.symbol,
      };
    });
  }, [currentProgression, keyRoot, mode]);

  const ensureMicStream = async (): Promise<MediaStream> => {
    if (micStreamRef.current && micStreamRef.current.active) {
      return micStreamRef.current;
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
      },
    });
    micStreamRef.current = stream;
    setMicConnected(true);
    stemPlayer.attachMic(stream, micVolume);
    await worshipEngine.attachMicToBroadcastMix(stream, micVolume, vocalReverb);
    return stream;
  };

  // --- UPLOAD MP3 & SEPARATE INTO REAL INSTRUMENT STEMS ---
  const fetchLeadRecommendation = async (jobId: string) => {
    try {
      const res = await fetch(`/music/api/recommend-lead/${jobId}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const rec = (await res.json()) as {
          recommended: LeadInstrumentId;
          reason: string;
        };
        setRecommendedLead(rec);
        if (!hasLeadMelody) {
          setSelectedLeadInst(rec.recommended);
        }
      }
    } catch {
      // ignore
    }
  };

  const fetchSongSections = async (jobId: string) => {
    try {
      const res = await fetch(`/music/api/sections/${jobId}`, {
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as {
          sections: Mp3VersionSegment[];
        };
        if (data.sections && data.sections.length > 0) {
          setMp3Versions(data.sections);
          setActiveVersionId(data.sections[0].id);
        }
      }
    } catch {
      // ignore
    }
  };

  const loadJobStemsAndPlay = async (
    jobId: string,
    filename?: string,
    leadInstrument?: LeadInstrumentId
  ) => {
    setIsSingleInstrumental(false);
    setCurrentJobId(jobId);
    if (filename) setMp3FileName(filename);
    const stemUrls: Partial<Record<BaseAudioStemId, string>> = {
      piano: `/music/api/stems/${jobId}/piano.mp3`,
      guitar: `/music/api/stems/${jobId}/guitar.mp3`,
      other: `/music/api/stems/${jobId}/other.mp3`,
      bass: `/music/api/stems/${jobId}/bass.mp3`,
      drums: `/music/api/stems/${jobId}/drums.mp3`,
    };
    if (leadInstrument) {
      stemUrls.lead_melody = `/music/api/stems/${jobId}/melody_${leadInstrument}.mp3`;
      setHasLeadMelody(true);
    } else {
      setHasLeadMelody(false);
      void fetchLeadRecommendation(jobId);
      void fetchSongSections(jobId);
    }
    await stemPlayer.loadStems(stemUrls);
    void refreshQueue();
    await stemPlayer.play();
  };

  const handleCreateLeadInsteadOfVoice = async (
    instOverride?: LeadInstrumentId
  ) => {
    if (!currentJobId) return;
    const inst = instOverride ?? selectedLeadInst;
    setSelectedLeadInst(inst);
    setErrorMsg(null);
    setIsBuildingLeadMelody(true);
    try {
      const res = await fetch(
        `/music/api/lead-melody/${currentJobId}?instrument=${inst}`,
        { method: 'POST' }
      );
      if (!res.ok) {
        throw new Error(`Failed to generate ${inst} melody (${res.status})`);
      }
      setStemEnabled((prev) => ({ ...prev, lead_melody: true }));
      stemPlayer.setStemEnabled('lead_melody', true);
      stemPlayer.setStemVolume('lead_melody', stemVolumes.lead_melody);
      await loadJobStemsAndPlay(
        currentJobId,
        mp3FileName ?? undefined,
        inst
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : `Could not generate ${inst} melody.`
      );
    } finally {
      setIsBuildingLeadMelody(false);
    }
  };

  const handleUploadInstrumentalDirect = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
    stemPlayer.stop();
    worshipEngine.stop();

    setMp3FileName(file.name);
    setCurrentJobId(null);
    setIsSingleInstrumental(true);
    setSepStatus('done');
    setSepProgress(100);

    try {
      await stemPlayer.loadSingleInstrumental(file);
      await stemPlayer.play();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Could not play instrumental file: ${err.message}`
          : 'Could not play instrumental file.'
      );
    }
  };

  const getBaseStemMixWeights = () => {
    const avg = (ids: RealStemId[]) => {
      const vals = ids.map((id) => (stemEnabled[id] ? stemVolumes[id] : 0));
      return Number(
        (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)
      );
    };
    return {
      piano: stemEnabled.piano ? stemVolumes.piano : 0,
      guitar: avg(['guitar_rhythm', 'guitar_lead']),
      other: avg(['other_pad', 'other_strings', 'other_synth']),
      bass: stemEnabled.bass ? stemVolumes.bass : 0,
      drums: avg(['drums_kick', 'drums_snare', 'drums_cymbals']),
    };
  };

  const getDownloadMixUrl = (jobId: string) => {
    const w = getBaseStemMixWeights();
    const lv =
      hasLeadMelody && stemEnabled.lead_melody
        ? stemVolumes.lead_melody
        : 0;
    return `/music/api/mix/${jobId}.mp3?piano=${w.piano}&guitar=${w.guitar}&other=${w.other}&bass=${w.bass}&drums=${w.drums}&lead_instrument=${selectedLeadInst}&lead_volume=${lv}`;
  };

  const handleUploadMp3 = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setErrorMsg(null);
    setIsUploadingQueue(true);

    try {
      // Queue all selected files sequentially onto the server
      let lastDoneJob: { job_id: string; filename: string } | null = null;
      for (const file of files) {
        const form = new FormData();
        form.append('file', file);
        const res = await fetch('/music/api/separate', {
          method: 'POST',
          body: form,
        });
        if (!res.ok) {
          throw new Error(`Upload failed for ${file.name} (${res.status})`);
        }
        const job = (await res.json()) as QueueJobItem;
        if (job.status === 'done') {
          lastDoneJob = { job_id: job.job_id, filename: file.name };
        }
        await refreshQueue();
      }

      // If a single already-cached song was uploaded and nothing is playing, play it right away
      if (files.length === 1 && lastDoneJob && !stemStatus.isPlaying) {
        await loadJobStemsAndPlay(lastDoneJob.job_id, lastDoneJob.filename);
      }

      // Analyze first file locally for Key/BPM/Versions if needed
      if (files.length === 1) {
        try {
          const arrayBuffer = await files[0].arrayBuffer();
          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          const ctx = listenCtxRef.current ?? new AudioCtx();
          listenCtxRef.current = ctx;
          const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
          const structure = analyzeMp3Structure(audioBuffer);
          setMp3BaseBpm(structure.musical.bpm);
          setMp3KeyLabel(`${structure.musical.key} ${structure.musical.mode}`);
          setMp3Versions(structure.versions);
          setActiveVersionId(structure.versions[0]?.id ?? 'full-song');
          setKaraokeNameInput(files[0].name.replace(/\.[^/.]+$/, ''));
        } catch {
          // Non-fatal metadata extraction error
        }
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Upload error: ${err.message}`
          : 'Could not queue MP3 files.'
      );
    } finally {
      setIsUploadingQueue(false);
    }
  };

  const handleToggleRealStem = (id: RealStemId) => {
    const next = !stemEnabled[id];
    setStemEnabled((prev) => ({ ...prev, [id]: next }));
    stemPlayer.setStemEnabled(id, next);
  };

  const handleRealStemVolume = (id: RealStemId, vol: number) => {
    setStemVolumes((prev) => ({ ...prev, [id]: vol }));
    stemPlayer.setStemVolume(id, vol);
    if (vol > 0 && !stemEnabled[id]) {
      setStemEnabled((prev) => ({ ...prev, [id]: true }));
      stemPlayer.setStemEnabled(id, true);
    }
  };

  const handleSelectMp3Version = (ver: Mp3VersionSegment) => {
    setActiveVersionId(ver.id);
    const shouldLoop = loopSection && ver.id !== 'full-song';
    stemPlayer.setSectionLoop(ver.startSec, ver.endSec, shouldLoop, true);
  };

  const handleToggleLoopSection = () => {
    const next = !loopSection;
    setLoopSection(next);
    const activeVer = mp3Versions.find((v) => v.id === activeVersionId);
    if (activeVer) {
      stemPlayer.setSectionLoop(
        activeVer.startSec,
        activeVer.endSec,
        next && activeVer.id !== 'full-song',
        false
      );
    }
  };

  const handleSaveKaraokeMix = async () => {
    if (!currentJobId) return;
    const name =
      karaokeNameInput.trim() ||
      mp3FileName?.replace(/\.[^/.]+$/, '') ||
      `Worship Track (${mp3KeyLabel})`;
    const item: SavedKaraokeMix = {
      id: `${Date.now()}`,
      name,
      jobId: currentJobId,
      baseBpm: mp3BaseBpm,
      keyLabel: mp3KeyLabel,
      tempoRate: stemStatus.tempoRate,
      stemEnabled,
      stemVolumes,
      leadInstrument: selectedLeadInst,
      hasLeadMelody,
      versions: mp3Versions,
      createdAt: new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
    };
    const next = [item, ...savedKaraoke];
    setSavedKaraoke(next);
    try {
      localStorage.setItem(SAVED_KARAOKE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    try {
      await fetch('/music/api/saved-mixes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });
    } catch {
      // ignore
    }
  };

  const handleReplaySavedKaraoke = async (item: SavedKaraokeMix) => {
    setErrorMsg(null);
    setCurrentJobId(item.jobId);
    setMp3FileName(item.name);
    setMp3BaseBpm(item.baseBpm);
    setMp3KeyLabel(item.keyLabel);
    setMp3Versions(item.versions);
    setActiveVersionId(item.versions[0]?.id ?? 'full-song');
    const mergedEnabled = { ...stemEnabled, ...item.stemEnabled };
    const mergedVolumes = { ...stemVolumes, ...item.stemVolumes };
    setStemEnabled(mergedEnabled);
    setStemVolumes(mergedVolumes);
    stemPlayer.setTempoRate(item.tempoRate);
    (Object.keys(mergedEnabled) as RealStemId[]).forEach((id) => {
      stemPlayer.setStemEnabled(id, mergedEnabled[id]);
      stemPlayer.setStemVolume(id, mergedVolumes[id]);
    });
    if (item.leadInstrument) {
      setSelectedLeadInst(item.leadInstrument);
    }
    await loadJobStemsAndPlay(
      item.jobId,
      item.name,
      item.hasLeadMelody ? item.leadInstrument : undefined
    );
  };

  const handleDeleteSavedKaraoke = async (id: string) => {
    const next = savedKaraoke.filter((x) => x.id !== id);
    setSavedKaraoke(next);
    try {
      localStorage.setItem(SAVED_KARAOKE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    try {
      await fetch(`/music/api/saved-mixes/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
    } catch {
      // ignore
    }
  };

  // --- 15-SECOND SING CREATOR HANDLERS ---
  const handleListenFifteenSeconds = async () => {
    if (isListening) return;
    setErrorMsg(null);

    try {
      stemPlayer.pause();
      if (engineStatus.isPlaying) worshipEngine.pause();

      const stream = await ensureMicStream();
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = listenCtxRef.current ?? new AudioCtx();
      listenCtxRef.current = ctx;
      if (ctx.state === 'suspended') await ctx.resume();

      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      const buffer = new Float32Array(analyser.fftSize);
      const frames: PitchFrame[] = [];
      const startMs = performance.now();

      setIsListening(true);
      setListenSecondsLeft(15.0);

      const sampleLoop = () => {
        const elapsed = performance.now() - startMs;
        setListenSecondsLeft(Math.max(0, (LISTEN_DURATION_MS - elapsed) / 1000));

        analyser.getFloatTimeDomainData(buffer);
        const { frequency, rms } = detectPitch(buffer, ctx.sampleRate);
        frames.push({ frequency, rms, timestampMs: elapsed });

        setLiveMicLevel(Math.min(100, Math.round(rms * 420)));
        if (frequency) {
          setLiveNoteLabel(midiToNoteName(frequencyToMidi(frequency)));
        }

        if (elapsed < LISTEN_DURATION_MS) {
          listenRafRef.current = requestAnimationFrame(sampleLoop);
        } else {
          source.disconnect();
          setIsListening(false);
          setLiveMicLevel(0);

          const result = analyzeVocalWindow(frames);
          const matchedStyle = WORSHIP_STYLES.find(
            (s) => s.id === result.suggestedStyle
          );
          const nextLayers =
            matchedStyle?.defaultLayers ?? [
              'grand-piano',
              'shimmer-pad',
              'bass',
            ];

          setLastAnalysis(result);
          setKeyRoot(result.key);
          setMode(result.mode);
          setBpm(result.bpm);
          setStyleId(result.suggestedStyle);
          setProgressionId(result.suggestedProgressionId);
          setEnabledLayers(nextLayers);

          worshipEngine.updateConfig({
            key: result.key,
            mode: result.mode,
            bpm: result.bpm,
            styleId: result.suggestedStyle,
            progressionId: result.suggestedProgressionId,
            enabledLayers: nextLayers,
          });
          void worshipEngine.play();
        }
      };

      listenRafRef.current = requestAnimationFrame(sampleLoop);
    } catch (err) {
      setIsListening(false);
      setErrorMsg(
        err instanceof Error
          ? `Microphone access needed: ${err.message}`
          : 'Could not access microphone.'
      );
    }
  };

  const handleToggleRecord = async () => {
    setErrorMsg(null);
    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    try {
      await ensureMicStream();
      const stream =
        activeTab === 'karaoke'
          ? stemPlayer.getBroadcastStream()
          : (await worshipEngine.init(), worshipEngine.getBroadcastStream());

      if (!stream) {
        setErrorMsg('Load an instrumental track first before recording.');
        return;
      }

      if (recordedUrl) {
        URL.revokeObjectURL(recordedUrl);
        setRecordedUrl(null);
      }

      recordedChunksRef.current = [];
      const recorder = new MediaRecorder(stream, {
        mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm',
      });

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) recordedChunksRef.current.push(e.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: 'audio/webm' });
        setRecordedBlob(blob);
        setRecordedUrl(URL.createObjectURL(blob));
      };

      recorder.start(250);
      mediaRecorderRef.current = recorder;
      setIsRecording(true);

      if (activeTab === 'karaoke' && stemStatus.hasStems && !stemStatus.isPlaying) {
        await stemPlayer.play();
      } else if (activeTab === 'creator' && !engineStatus.isPlaying) {
        await worshipEngine.play();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? `Recording error: ${err.message}`
          : 'Could not start live recording.'
      );
    }
  };

  const handleExportMp4 = async (
    mode: 'stems' | 'recording' | 'file',
    uploadedFile?: File
  ) => {
    setErrorMsg(null);
    setIsExportingMp4(true);
    try {
      const form = new FormData();
      const titleToUse =
        videoTitle.trim() ||
        mp3FileName?.replace(/\.[^/.]+$/, '') ||
        'Elroi Music';
      form.append('title', titleToUse);
      form.append('subtitle', videoSubtitle.trim() || 'Live Instrumental Worship');
      form.append('theme', videoTheme);

      if (mode === 'stems' && currentJobId) {
        const w = getBaseStemMixWeights();
        form.append('job_id', currentJobId);
        form.append('piano', String(w.piano));
        form.append('guitar', String(w.guitar));
        form.append('other', String(w.other));
        form.append('bass', String(w.bass));
        form.append('drums', String(w.drums));
        form.append('lead_instrument', selectedLeadInst);
        form.append(
          'lead_volume',
          String(
            hasLeadMelody && stemEnabled.lead_melody
              ? stemVolumes.lead_melody
              : 0
          )
        );
      } else if (mode === 'recording' && recordedBlob) {
        form.append('file', recordedBlob, 'live-recording.webm');
      } else if (mode === 'file' && uploadedFile) {
        form.append('file', uploadedFile);
      } else {
        throw new Error('No audio source selected for MP4 export.');
      }

      const res = await fetch('/music/api/export-mp4', {
        method: 'POST',
        body: form,
      });
      if (!res.ok) {
        const msg = await res.text();
        throw new Error(`MP4 export failed (${res.status}): ${msg}`);
      }
      const mp4Blob = await res.blob();
      const url = URL.createObjectURL(mp4Blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${titleToUse.replace(/[^a-zA-Z0-9_-]+/g, '-')}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to create MP4 video.'
      );
    } finally {
      setIsExportingMp4(false);
    }
  };

  const effectiveBpm = Math.round(mp3BaseBpm * stemStatus.tempoRate);

  return (
    <div className="app-shell">
      <header className="header">
        <div className="brand">
          <div className="brand-icon">
            <Sparkles size={22} />
          </div>
          <div>
            <h1>Elroi Music</h1>
            <p>
              AI Instrumental Karaoke (Vocals Removed • Control Every
              Instrument)
            </p>
          </div>
        </div>

        <div className="mode-tabs">
          <button
            type="button"
            className={`mode-tab ${activeTab === 'karaoke' ? 'active' : ''}`}
            onClick={() => {
              worshipEngine.pause();
              setActiveTab('karaoke');
            }}
          >
            Instrumental Karaoke
          </button>
          <button
            type="button"
            className={`mode-tab ${activeTab === 'creator' ? 'active' : ''}`}
            onClick={() => {
              stemPlayer.pause();
              setActiveTab('creator');
            }}
          >
            15s Sing Creator
          </button>
        </div>
      </header>

      {errorMsg && (
        <div
          className="card"
          style={{
            borderColor: 'rgba(244, 63, 94, 0.5)',
            background: 'rgba(244, 63, 94, 0.12)',
            padding: '12px 16px',
          }}
        >
          {errorMsg}
        </div>
      )}

      {/* ==================== TAB 1: AI INSTRUMENTAL KARAOKE ==================== */}
      {activeTab === 'karaoke' && (
        <>
          <section className="card hero-card">
            <div>
              <input
                ref={mp3InputRef}
                type="file"
                multiple
                accept="audio/*,video/mpeg,.mp3,.mpeg,.mpg,.wav,.m4a,.ogg"
                style={{ display: 'none' }}
                onChange={handleUploadMp3}
              />
              <button
                type="button"
                className="listen-btn"
                disabled={isUploadingQueue}
                onClick={() => mp3InputRef.current?.click()}
              >
                <Upload size={20} />
                {isUploadingQueue
                  ? 'Uploading Songs to Queue...'
                  : hasPendingQueue && activeQueueJob
                    ? `Queue Active: ${activeQueueJob.filename} (${sepProgress}% • ~${formatSec(sepEtaSec ?? 0)} left) — Add More`
                    : 'Upload MP3 / MPEG Songs to Queue (Select Multiple)'}
              </button>

              <input
                ref={instInputRef}
                type="file"
                accept="audio/*,video/mpeg,.mp3,.mpeg,.mpg,.wav,.m4a,.ogg"
                style={{ display: 'none' }}
                onChange={handleUploadInstrumentalDirect}
              />
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  style={{ flex: 1 }}
                  onClick={() => instInputRef.current?.click()}
                  disabled={sepStatus === 'processing'}
                >
                  <Upload size={16} /> Upload &amp; Play Instrumental (.mp3)
                </button>
                {currentJobId && sepStatus === 'done' && (
                  <a
                    href={getDownloadMixUrl(currentJobId)}
                    download={`${mp3FileName?.replace(/\.[^/.]+$/, '') ?? 'worship'}-instrumental.mp3`}
                    className="btn btn-primary"
                    style={{ flex: '0 0 auto', textDecoration: 'none' }}
                  >
                    <Download size={16} /> Download Instrumental (.mp3)
                  </a>
                )}
              </div>

              <div className="transport-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!stemStatus.hasStems}
                  onClick={() =>
                    stemStatus.isPlaying
                      ? stemPlayer.pause()
                      : stemPlayer.play()
                  }
                >
                  {stemStatus.isPlaying ? (
                    <>
                      <Pause size={18} /> Pause
                    </>
                  ) : (
                    <>
                      <Play size={18} /> Play
                    </>
                  )}
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={!stemStatus.hasStems}
                  onClick={() => stemPlayer.stop()}
                >
                  <Square size={16} /> Stop
                </button>

                <button
                  type="button"
                  className={`btn btn-record ${isRecording ? 'recording' : ''}`}
                  disabled={!stemStatus.hasStems}
                  onClick={handleToggleRecord}
                >
                  <Disc size={17} />
                  {isRecording ? 'Stop Rec' : 'Record Live'}
                </button>
              </div>

              {/* Quick Master Volume (- / Slider / +) */}
              <div className="meter-wrap" style={{ marginTop: 10 }}>
                <div className="slider-label">
                  <span>
                    <Volume2
                      size={14}
                      style={{ marginRight: 5, verticalAlign: -2 }}
                    />
                    Master Volume
                  </span>
                  <strong>{Math.round(musicVolume * 100)}%</strong>
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    marginTop: 4,
                  }}
                >
                  <button
                    type="button"
                    className="pill"
                    style={{ padding: '4px 10px' }}
                    onClick={() =>
                      setMusicVolume((v) =>
                        Math.max(0, Number((v - 0.1).toFixed(2)))
                      )
                    }
                    title="Decrease master volume"
                  >
                    −
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.02}
                    value={musicVolume}
                    onChange={(e) => setMusicVolume(Number(e.target.value))}
                  />
                  <button
                    type="button"
                    className="pill"
                    style={{ padding: '4px 10px' }}
                    onClick={() =>
                      setMusicVolume((v) =>
                        Math.min(1.5, Number((v + 0.1).toFixed(2)))
                      )
                    }
                    title="Increase master volume"
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="meter-wrap">
                <div className="slider-label">
                  <span>
                    {sepStatus === 'processing'
                      ? `AI separating Piano, Guitar, Strings, Bass & Drums • Est: ~${formatSec(
                          sepEstTotalSec ?? 0
                        )} • Elapsed: ${formatSec(sepElapsedSec)}`
                      : stemStatus.hasStems
                        ? `Instrumental Ready • ${mp3KeyLabel} • ${effectiveBpm} BPM (${stemStatus.tempoRate.toFixed(
                            2
                          )}x)`
                        : 'Upload any MP3 to get clean instrumental stems with 0 vocals'}
                  </span>
                  <strong>
                    {sepStatus === 'processing'
                      ? `${sepProgress}% • ${sepEtaSec !== null ? `${formatSec(sepEtaSec)} left` : ''}`
                      : `${formatSec(stemStatus.currentTime)} / ${formatSec(
                          stemStatus.duration
                        )}`}
                  </strong>
                </div>
                {sepStatus === 'processing' ? (
                  <div className="meter-bar-bg">
                    <div
                      className="meter-bar-fill"
                      style={{ width: `${sepProgress}%` }}
                    />
                  </div>
                ) : (
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, stemStatus.duration)}
                    step={0.5}
                    value={stemStatus.currentTime}
                    disabled={!stemStatus.hasStems}
                    onChange={(e) => stemPlayer.seek(Number(e.target.value))}
                  />
                )}
              </div>
            </div>

            {/* Per-Instrument Real Stem Mixer (10 Real Instrument Sounds) */}
            <div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  marginBottom: 10,
                }}
              >
                <h2 className="section-title" style={{ margin: 0 }}>
                  <Sliders
                    size={14}
                    style={{ marginRight: 6, verticalAlign: -2 }}
                  />
                  Control Each Sound (10 Real Instruments • Vocals Removed)
                </h2>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="pill"
                    style={{ padding: '3px 8px', fontSize: '0.73rem' }}
                    onClick={() => {
                      const next = { ...stemEnabled };
                      REAL_STEM_META.forEach((s) => {
                        next[s.id] = true;
                        stemPlayer.setStemEnabled(s.id, true);
                      });
                      setStemEnabled(next);
                    }}
                  >
                    All On
                  </button>
                  <button
                    type="button"
                    className="pill"
                    style={{ padding: '3px 8px', fontSize: '0.73rem' }}
                    onClick={() => {
                      const next = { ...stemEnabled };
                      (['drums_kick', 'drums_snare', 'drums_cymbals'] as RealStemId[]).forEach(
                        (id) => {
                          next[id] = false;
                          stemPlayer.setStemEnabled(id, false);
                        }
                      );
                      setStemEnabled(next);
                    }}
                  >
                    Drums Off
                  </button>
                </div>
              </div>
              <div className="mixer-grid-2">
                {REAL_STEM_META.map((stem) => {
                  const isOn = stemEnabled[stem.id];
                  const vol = stemVolumes[stem.id];
                  const baseFile = stem.id.startsWith('guitar')
                    ? 'guitar'
                    : stem.id.startsWith('other')
                      ? 'other'
                      : stem.id.startsWith('drums')
                        ? 'drums'
                        : stem.id;
                  return (
                    <div
                      key={stem.id}
                      className={`inst-card ${isOn ? 'active' : ''}`}
                    >
                      <div className="inst-top">
                        <button
                          type="button"
                          className="inst-toggle"
                          disabled={isSingleInstrumental}
                          onClick={() => handleToggleRealStem(stem.id)}
                        >
                          {isOn ? '● ' : '○ '}
                          {stem.label}
                        </button>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="inst-vol">
                            {isOn ? `${Math.round(vol * 100)}%` : 'OFF'}
                          </span>
                          {currentJobId && (
                            <a
                              href={`/music/api/stems/${currentJobId}/${baseFile}.mp3`}
                              download={`${baseFile}.mp3`}
                              title={`Download ${baseFile}.mp3`}
                              style={{ color: 'var(--muted)', display: 'inline-flex' }}
                            >
                              <Download size={13} />
                            </a>
                          )}
                        </div>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.5}
                        step={0.05}
                        value={isOn ? vol : 0}
                        onChange={(e) =>
                          handleRealStemVolume(stem.id, Number(e.target.value))
                        }
                      />
                    </div>
                  );
                })}
              </div>

              {/* Separate Option: Fully Modified Instrumental (Lead Instrument Replaces Voice) */}
              <div
                style={{
                  marginTop: 12,
                  padding: '12px 14px',
                  borderRadius: 12,
                  background: 'rgba(99, 102, 241, 0.12)',
                  border: '1px solid rgba(99, 102, 241, 0.35)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <strong style={{ fontSize: '0.9rem' }}>
                      Fully Modified Instrumental (Replace Voice with Instrument)
                    </strong>
                    <div style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>
                      {recommendedLead
                        ? `Best match for this song: ${
                            LEAD_INSTRUMENT_OPTIONS.find(
                              (o) => o.id === recommendedLead.recommended
                            )?.label ?? recommendedLead.recommended
                          } — ${recommendedLead.reason}`
                        : 'Select an instrument to play the original singing melody over the band'}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ flex: '0 0 auto', padding: '8px 14px' }}
                    disabled={
                      !currentJobId ||
                      isBuildingLeadMelody ||
                      isSingleInstrumental
                    }
                    onClick={() => void handleCreateLeadInsteadOfVoice()}
                  >
                    <Sparkles size={15} />
                    {isBuildingLeadMelody
                      ? `Creating ${selectedLeadInst}...`
                      : `Add ${
                          LEAD_INSTRUMENT_OPTIONS.find(
                            (o) => o.id === selectedLeadInst
                          )?.label ?? 'Lead'
                        } Instead of Voice`}
                  </button>
                </div>

                <div className="pill-group" style={{ marginTop: 10 }}>
                  {LEAD_INSTRUMENT_OPTIONS.map((opt) => {
                    const isRec = recommendedLead?.recommended === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`pill ${
                          selectedLeadInst === opt.id ? 'selected' : ''
                        }`}
                        style={{ padding: '6px 11px', fontSize: '0.8rem' }}
                        onClick={() => {
                          setSelectedLeadInst(opt.id);
                          if (hasLeadMelody && currentJobId) {
                            void handleCreateLeadInsteadOfVoice(opt.id);
                          }
                        }}
                      >
                        {opt.label}
                        {isRec ? ' ★ Best Fit' : ''}
                      </button>
                    );
                  })}
                </div>

                {hasLeadMelody && (
                  <div
                    className={`inst-card ${
                      stemEnabled.lead_melody ? 'active' : ''
                    }`}
                    style={{ marginTop: 10 }}
                  >
                    <div className="inst-top">
                      <button
                        type="button"
                        className="inst-toggle"
                        onClick={() => handleToggleRealStem('lead_melody')}
                      >
                        {stemEnabled.lead_melody ? '● ' : '○ '}
                        Lead{' '}
                        {LEAD_INSTRUMENT_OPTIONS.find(
                          (o) => o.id === selectedLeadInst
                        )?.label ?? 'Melody'}{' '}
                        (Replaces Voice)
                      </button>
                      <div
                        style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                      >
                        <span className="inst-vol">
                          {stemEnabled.lead_melody
                            ? `${Math.round(stemVolumes.lead_melody * 100)}%`
                            : 'OFF'}
                        </span>
                        {currentJobId && (
                          <a
                            href={`/music/api/stems/${currentJobId}/melody_${selectedLeadInst}.mp3`}
                            download={`melody_${selectedLeadInst}.mp3`}
                            title={`Download Lead ${selectedLeadInst} (.mp3)`}
                            style={{
                              color: 'var(--muted)',
                              display: 'inline-flex',
                            }}
                          >
                            <Download size={13} />
                          </a>
                        )}
                      </div>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={
                        stemEnabled.lead_melody ? stemVolumes.lead_melody : 0
                      }
                      onChange={(e) =>
                        handleRealStemVolume(
                          'lead_melody',
                          Number(e.target.value)
                        )
                      }
                    />
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* Tempo & Detected Versions */}
          <section className="options-grid">
            <div className="card">
              <h2 className="section-title">Tempo Control (Pitch Preserved)</h2>
              <div className="slider-row">
                <div className="slider-label">
                  <span>Playback Tempo</span>
                  <strong>
                    {stemStatus.tempoRate.toFixed(2)}x ({effectiveBpm} BPM)
                  </strong>
                </div>
                <input
                  type="range"
                  min={0.65}
                  max={1.35}
                  step={0.01}
                  value={stemStatus.tempoRate}
                  onChange={(e) =>
                    stemPlayer.setTempoRate(Number(e.target.value))
                  }
                />
              </div>

              <div className="pill-group">
                {SPEED_PRESETS.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    className={`pill ${
                      Math.abs(stemStatus.tempoRate - rate) < 0.015
                        ? 'selected'
                        : ''
                    }`}
                    onClick={() => stemPlayer.setTempoRate(rate)}
                  >
                    {rate === 1.0 ? '1.00x (Original)' : `${rate.toFixed(2)}x`}
                  </button>
                ))}
              </div>
            </div>

            <div className="card">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                  marginBottom: 12,
                }}
              >
                <h2 className="section-title" style={{ margin: 0 }}>
                  Sections Found in Song
                </h2>
                <button
                  type="button"
                  className={`pill ${loopSection ? 'selected' : ''}`}
                  style={{ padding: '4px 10px', fontSize: '0.76rem' }}
                  onClick={handleToggleLoopSection}
                >
                  {loopSection ? 'Loop Section: ON' : 'Loop Section: OFF'}
                </button>
              </div>
              {mp3Versions.length === 0 ? (
                <p
                  style={{
                    margin: 0,
                    fontSize: '0.88rem',
                    color: 'var(--muted)',
                  }}
                >
                  Play any separated song to jump to its Intro, Verse, Chorus,
                  or Instrumental sections.
                </p>
              ) : (
                <div className="style-grid" style={{ maxHeight: 210 }}>
                  {mp3Versions.map((ver) => (
                    <button
                      key={ver.id}
                      type="button"
                      className={`style-card ${
                        activeVersionId === ver.id ? 'selected' : ''
                      }`}
                      onClick={() => handleSelectMp3Version(ver)}
                    >
                      <strong>{ver.label}</strong>
                      <span>
                        {ver.description}
                        {loopSection && ver.id !== 'full-song'
                          ? ' • Looping'
                          : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Separation Queue & Completed Instrumental Library */}
          <section className="card">
            <h2 className="section-title">
              Song Separation Queue &amp; Completed Instrumentals (Select Any
              Completed Song to Play)
            </h2>
            {queueItems.length > 0 && (
              <div className="queue-grid" style={{ marginBottom: 16 }}>
                {queueItems.map((item, idx) => (
                  <div
                    key={item.job_id}
                    className={`saved-item ${
                      currentJobId === item.job_id ? 'active' : ''
                    }`}
                    style={{
                      flexDirection: 'column',
                      alignItems: 'stretch',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: 10,
                      }}
                    >
                      <div className="saved-meta" style={{ flex: 1 }}>
                        <strong>{item.filename}</strong>
                        <span>
                          {item.status === 'done'
                            ? 'Completed • AI 5-Stem Instrumental Ready'
                            : item.status === 'processing'
                              ? `Separating: ${item.progress}% • Elapsed ${formatSec(
                                  item.elapsed_sec ?? 0
                                )} • ~${formatSec(item.eta_sec ?? 0)} left`
                              : item.status === 'queued'
                                ? `Queued (#${idx + 1}) • Waiting in queue...`
                                : `Error: ${item.error ?? 'Failed'}`}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        {item.status === 'done' && (
                          <>
                            <button
                              type="button"
                              className="btn btn-primary"
                              style={{ flex: '0 0 auto', padding: '7px 12px' }}
                              onClick={() =>
                                void loadJobStemsAndPlay(
                                  item.job_id,
                                  item.filename
                                )
                              }
                            >
                              <Play size={14} /> Play
                            </button>
                            <a
                              href={getDownloadMixUrl(item.job_id)}
                              download={`${item.filename.replace(/\.[^/.]+$/, '')}-instrumental.mp3`}
                              className="btn"
                              style={{
                                textDecoration: 'none',
                                padding: '7px 10px',
                              }}
                              title="Download Instrumental MP3"
                            >
                              <Download size={14} />
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                    {(item.status === 'processing' ||
                      item.status === 'queued') && (
                      <div className="meter-bar-bg" style={{ marginTop: 8 }}>
                        <div
                          className="meter-bar-fill"
                          style={{
                            width: `${
                              item.status === 'processing'
                                ? Math.max(5, item.progress)
                                : 3
                            }%`,
                          }}
                        />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <h2 className="section-title">
              Saved Instrumental Mixes (With Your Custom Volumes &amp; Tempo)
            </h2>
            <div className="save-row">
              <input
                type="text"
                className="text-input"
                placeholder="Name this instrumental track..."
                value={karaokeNameInput}
                onChange={(e) => setKaraokeNameInput(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary"
                style={{ flex: '0 0 auto' }}
                disabled={!currentJobId}
                onClick={handleSaveKaraokeMix}
              >
                <BookmarkPlus size={17} /> Save Instrumental
              </button>
            </div>

            {savedKaraoke.length === 0 ? (
              <p
                style={{
                  margin: 0,
                  fontSize: '0.88rem',
                  color: 'var(--muted)',
                }}
              >
                Save your separated instrumental track so you can replay it
                instantly next time without waiting.
              </p>
            ) : (
              <div className="saved-list">
                {savedKaraoke.map((item) => (
                  <div
                    key={item.id}
                    className={`saved-item ${
                      currentJobId === item.jobId ? 'active' : ''
                    }`}
                  >
                    <div className="saved-meta">
                      <strong>{item.name}</strong>
                      <span>
                        {item.keyLabel} •{' '}
                        {Math.round(item.baseBpm * item.tempoRate)} BPM (
                        {item.tempoRate.toFixed(2)}x) • Saved {item.createdAt}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        style={{ flex: '0 0 auto', padding: '8px 14px' }}
                        onClick={() => handleReplaySavedKaraoke(item)}
                      >
                        <Play size={15} /> Replay &amp; Sing
                      </button>
                      <button
                        type="button"
                        className="btn"
                        style={{ padding: '8px 10px' }}
                        onClick={() => handleDeleteSavedKaraoke(item.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* ==================== TAB 2: 15s SING CREATOR ==================== */}
      {activeTab === 'creator' && (
        <>
          <section className="card hero-card">
            <div>
              <button
                type="button"
                className={`listen-btn ${isListening ? 'active' : ''}`}
                onClick={handleListenFifteenSeconds}
                disabled={isListening}
              >
                <Mic size={20} />
                {isListening
                  ? `Sing or Hum Now... ${listenSecondsLeft.toFixed(1)}s`
                  : 'Listen 15 Seconds & Create Music'}
              </button>

              <div className="transport-row">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    engineStatus.isPlaying
                      ? worshipEngine.pause()
                      : worshipEngine.play()
                  }
                >
                  {engineStatus.isPlaying ? (
                    <>
                      <Pause size={18} /> Pause
                    </>
                  ) : (
                    <>
                      <Play size={18} />{' '}
                      {engineStatus.isPaused ? 'Resume' : 'Play'}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => worshipEngine.stop()}
                  disabled={!engineStatus.isPlaying && !engineStatus.isPaused}
                >
                  <Square size={16} /> Stop
                </button>
                <button
                  type="button"
                  className={`btn btn-record ${isRecording ? 'recording' : ''}`}
                  onClick={handleToggleRecord}
                >
                  <Disc size={17} />
                  {isRecording ? 'Stop Rec' : 'Record Live'}
                </button>
              </div>

              <div className="meter-wrap">
                <div className="slider-label">
                  <span>
                    {isListening
                      ? `Detecting pitch: ${liveNoteLabel}`
                      : lastAnalysis
                        ? `Detected: ${lastAnalysis.key} ${lastAnalysis.mode} • ${lastAnalysis.bpm} BPM`
                        : 'Tap "Listen 15 Seconds" or press Play'}
                  </span>
                  <span>{liveNoteLabel}</span>
                </div>
                <div className="meter-bar-bg">
                  <div
                    className="meter-bar-fill"
                    style={{ width: `${liveMicLevel}%` }}
                  />
                </div>
              </div>
            </div>

            <div>
              <h2 className="section-title">
                Live Chord Progression ({currentProgression.name})
              </h2>
              <div className="chord-grid">
                {chordTiles.map((chord, idx) => {
                  const isActive =
                    engineStatus.isPlaying &&
                    engineStatus.currentStepIndex === idx;
                  return (
                    <button
                      key={`${chord.roman}-${idx}`}
                      type="button"
                      className={`chord-tile ${isActive ? 'active' : ''}`}
                      onClick={() => worshipEngine.jumpToChordStep(idx)}
                    >
                      <div className="chord-roman">{chord.roman}</div>
                      <div className="chord-symbol">{chord.symbol}</div>
                    </button>
                  );
                })}
              </div>

              <div style={{ marginTop: 14 }}>
                <h2 className="section-title">Song Section</h2>
                <div className="pill-group">
                  {SECTIONS.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className={`pill ${section === s.id ? 'selected' : ''}`}
                      onClick={() => setSection(s.id)}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section className="options-grid">
            <div className="card">
              <h2 className="section-title">Keyboard Arranger Style</h2>
              <div className="style-grid">
                {WORSHIP_STYLES.map((style) => (
                  <button
                    key={style.id}
                    type="button"
                    className={`style-card ${
                      styleId === style.id ? 'selected' : ''
                    }`}
                    onClick={() => {
                      setStyleId(style.id);
                      setBpm(style.defaultBpm);
                      setEnabledLayers(style.defaultLayers);
                    }}
                  >
                    <strong>{style.name}</strong>
                    <span>{style.subtitle}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="card">
              <h2 className="section-title">Key, Tempo &amp; Layers</h2>
              <div className="pill-group" style={{ marginBottom: 10 }}>
                {WORSHIP_KEYS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={`pill ${keyRoot === k ? 'selected' : ''}`}
                    onClick={() => setKeyRoot(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>

              <div className="pill-group" style={{ marginBottom: 12 }}>
                {(['major', 'minor'] as ScaleMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`pill ${mode === m ? 'selected' : ''}`}
                    onClick={() => setMode(m)}
                  >
                    {m === 'major' ? 'Major' : 'Minor'}
                  </button>
                ))}
                {PROGRESSION_PRESETS.map((prog) => (
                  <button
                    key={prog.id}
                    type="button"
                    className={`pill ${
                      progressionId === prog.id ? 'selected' : ''
                    }`}
                    onClick={() => setProgressionId(prog.id)}
                  >
                    {prog.roman.join('–')}
                  </button>
                ))}
              </div>

              <div className="slider-row">
                <div className="slider-label">
                  <span>Tempo</span>
                  <strong>{bpm} BPM</strong>
                </div>
                <input
                  type="range"
                  min={50}
                  max={145}
                  value={bpm}
                  onChange={(e) => setBpm(Number(e.target.value))}
                />
                <div className="pill-group" style={{ marginTop: 6 }}>
                  {TEMPO_PRESETS.map((preset) => (
                    <button
                      key={preset.bpm}
                      type="button"
                      className={`pill ${bpm === preset.bpm ? 'selected' : ''}`}
                      style={{ padding: '5px 10px', fontSize: '0.78rem' }}
                      onClick={() => setBpm(preset.bpm)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pill-group">
                {BACKGROUND_LAYERS.map((layer) => (
                  <button
                    key={layer.id}
                    type="button"
                    className={`pill ${
                      enabledLayers.includes(layer.id) ? 'selected' : ''
                    }`}
                    onClick={() =>
                      setEnabledLayers((prev) =>
                        prev.includes(layer.id)
                          ? prev.filter((l) => l !== layer.id)
                          : [...prev, layer.id]
                      )
                    }
                  >
                    {layer.label}
                  </button>
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      {/* ==================== SHARED LIVE MIXER ==================== */}
      <section className="card">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            marginBottom: 14,
          }}
        >
          <h2 className="section-title" style={{ margin: 0 }}>
            <Radio size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
            Live Recording &amp; Broadcast Mixer
          </h2>
          <span style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
            {micConnected
              ? 'Mic linked to live mix'
              : 'Mic links when you record or listen'}
          </span>
        </div>

        <div className="options-grid">
          <div>
            <div className="slider-row">
              <div className="slider-label">
                <span>
                  <Volume2
                    size={14}
                    style={{ marginRight: 5, verticalAlign: -2 }}
                  />
                  Master Music Volume
                </span>
                <strong>{Math.round(musicVolume * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.02}
                value={musicVolume}
                onChange={(e) => setMusicVolume(Number(e.target.value))}
              />
            </div>

            <div className="slider-row" style={{ marginBottom: 0 }}>
              <div className="slider-label">
                <span>
                  <Mic
                    size={14}
                    style={{ marginRight: 5, verticalAlign: -2 }}
                  />
                  Vocal Mic Level (in Recording Mix)
                </span>
                <strong>{Math.round(micVolume * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={micVolume}
                onChange={(e) => setMicVolume(Number(e.target.value))}
              />
            </div>

            {activeTab === 'creator' && (
              <div className="slider-row" style={{ marginTop: 12, marginBottom: 0 }}>
                <div className="slider-label">
                  <span>Vocal Warmth / Ambience</span>
                  <strong>{Math.round(vocalReverb * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.8}
                  step={0.05}
                  value={vocalReverb}
                  onChange={(e) => setVocalReverb(Number(e.target.value))}
                />
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="hint-banner">
              <Headphones
                size={15}
                style={{ marginRight: 6, verticalAlign: -2 }}
              />
              <strong>Live Broadcast Tip:</strong> Wear headphones while singing
              so your microphone captures only your voice cleanly. Use{' '}
              <strong>Record Live</strong> to save your combined vocal +
              instrumental performance.
            </div>

            {recordedUrl && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 12px',
                  borderRadius: 12,
                  background: 'rgba(16, 185, 129, 0.12)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                }}
              >
                <audio
                  controls
                  src={recordedUrl}
                  style={{ height: 34, flex: 1 }}
                />
                <a
                  href={recordedUrl}
                  download={`elroi-music-live-${Date.now()}.webm`}
                  className="btn"
                  style={{ textDecoration: 'none', padding: '8px 12px' }}
                >
                  <Download size={15} /> Save
                </a>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ==================== MP4 VIDEO EXPORT STUDIO ==================== */}
      <section className="card">
        <h2 className="section-title">
          <Video size={14} style={{ marginRight: 6, verticalAlign: -2 }} />
          Convert to HD MP4 Video (Animated Worship Background + Live Waveform)
        </h2>

        <div className="options-grid">
          <div>
            <div className="save-row" style={{ marginBottom: 10 }}>
              <input
                type="text"
                className="text-input"
                placeholder="Video Title (shown on screen)..."
                value={videoTitle}
                onChange={(e) => setVideoTitle(e.target.value)}
              />
            </div>
            <div className="save-row" style={{ marginBottom: 12 }}>
              <input
                type="text"
                className="text-input"
                placeholder="Subtitle / Scripture / Artist..."
                value={videoSubtitle}
                onChange={(e) => setVideoSubtitle(e.target.value)}
              />
            </div>
            <div className="pill-group">
              {(
                [
                  { id: 'sanctuary-gold', label: 'Sanctuary Gold' },
                  { id: 'heavenly-blue', label: 'Heavenly Blue' },
                  { id: 'night-worship', label: 'Night Worship' },
                  { id: 'warm-sunrise', label: 'Warm Sunrise' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`pill ${videoTheme === t.id ? 'selected' : ''}`}
                  onClick={() => setVideoTheme(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!currentJobId || isExportingMp4}
              onClick={() => void handleExportMp4('stems')}
            >
              <Video size={16} />
              {isExportingMp4
                ? 'Rendering HD MP4 Video...'
                : 'Export Separated Instrumental as MP4'}
            </button>

            <button
              type="button"
              className="btn"
              disabled={!recordedBlob || isExportingMp4}
              onClick={() => void handleExportMp4('recording')}
            >
              <Video size={16} /> Export My Live Recording as MP4
            </button>

            <input
              ref={mp4AudioInputRef}
              type="file"
              accept="audio/*,video/mpeg,.mp3,.mpeg,.mpg,.wav,.m4a,.ogg,.webm"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void handleExportMp4('file', f);
              }}
            />
            <button
              type="button"
              className="btn"
              disabled={isExportingMp4}
              onClick={() => mp4AudioInputRef.current?.click()}
            >
              <Upload size={16} /> Upload Any Audio &amp; Convert to MP4
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
