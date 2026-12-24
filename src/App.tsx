import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { BoothView } from './components/BoothView';
import { Header } from './components/Header';
import { LandingView } from './components/LandingView';
import { StudioView } from './components/StudioView';
import { TemplateManagerModal } from './components/TemplateManagerModal';
import { useAuth } from './context/AuthContext';
import { fetchCloudTemplates } from './lib/templateCloud';
import {
  DEFAULT_STUDIO_OPTIONS,
  TOTAL_SHOTS,
  extractRoomCode,
  generateRoomCode,
  getRequiredShotCount,
  getTemplateAudience,
  isTemplateCompatible,
  type CustomTemplate,
  type PeerRole,
  type StudioOptions,
  type ViewMode,
} from './types/booth';
import { playCountdownTick, playShutterSound } from './utils/audio';
import { captureMirroredHalfFrame, captureMirroredSoloFrame } from './utils/stripRenderer';

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

interface SignalPayload {
  type: 'offer' | 'answer' | 'candidate';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export default function App() {
  const { isAdmin } = useAuth();
  const [view, setView] = useState<ViewMode>('landing');
  const [roomId, setRoomId] = useState<string | null>(null);
  const [isSolo, setIsSolo] = useState(false);
  const [role, setRole] = useState<PeerRole>('host');
  const [swapped, setSwapped] = useState(false);
  const [timerSeconds, setTimerSeconds] = useState<3 | 5>(3);
  const [muted, setMuted] = useState(false);
  const [copied, setCopied] = useState(false);

  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [partnerConnected, setPartnerConnected] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [roomError, setRoomError] = useState<string | null>(null);

  const [shooting, setShooting] = useState(false);
  const [developing, setDeveloping] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [shotIndex, setShotIndex] = useState(0);
  const [flashKey, setFlashKey] = useState(0);

  const [localFrames, setLocalFrames] = useState<string[]>([]);
  const [partnerFrames, setPartnerFrames] = useState<string[]>([]);
  const [studioOptions, setStudioOptions] = useState<StudioOptions>(DEFAULT_STUDIO_OPTIONS);
  const [syncedTotalShots, setSyncedTotalShots] = useState<number>(TOTAL_SHOTS);
  const [syncedTemplateLabel, setSyncedTemplateLabel] = useState<string>('Standard Strip');

  const [templateManagerOpen, setTemplateManagerOpen] = useState(false);
  const [templateOwnerId, setTemplateOwnerId] = useState<string>(() => {
    if (typeof window === 'undefined') return 'my-templates';
    const saved = window.localStorage.getItem('duobooth.templateOwnerId');
    return saved && saved.trim().length >= 2 ? saved.trim() : 'my-templates';
  });
  const [customTemplates, setCustomTemplates] = useState<CustomTemplate[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);

  // Refs for socket/WebRTC callbacks (prevents stale closures)
  const socketRef = useRef<Socket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const localFramesRef = useRef<(string | undefined)[]>([]);
  const partnerFramesRef = useRef<(string | undefined)[]>([]);
  const expectedShotsRef = useRef(TOTAL_SHOTS);
  const mutedRef = useRef(muted);
  const roomIdRef = useRef<string | null>(null);
  const studioOptionsRef = useRef<StudioOptions>(studioOptions);
  const customTemplatesRef = useRef<CustomTemplate[]>(customTemplates);
  const isSoloRef = useRef(isSolo);
  const viewRef = useRef<ViewMode>(view);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soloTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soloActiveRef = useRef(false);

  useEffect(() => {
    studioOptionsRef.current = studioOptions;
  }, [studioOptions]);

  useEffect(() => {
    customTemplatesRef.current = customTemplates;
  }, [customTemplates]);

  useEffect(() => {
    isSoloRef.current = isSolo;
  }, [isSolo]);

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    roomIdRef.current = roomId;
  }, [roomId]);

  const localOnLeft = useMemo(
    () => (role === 'host' && !swapped) || (role === 'guest' && swapped),
    [role, swapped]
  );

  const inviteUrl = useMemo(() => {
    if (!roomId || typeof window === 'undefined') return '';
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('room', roomId);
    return url.toString();
  }, [roomId]);

  const closePeerConnection = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.ontrack = null;
      pcRef.current.onicecandidate = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    pendingCandidatesRef.current = [];
    setRemoteStream(null);
    setPartnerConnected(false);
  }, []);

  const attachLocalTracks = useCallback((pc: RTCPeerConnection, stream: MediaStream | null) => {
    if (!stream) return;
    const existingSenders = pc.getSenders();
    stream.getTracks().forEach((track) => {
      const hasTrack = existingSenders.some((s) => s.track?.id === track.id);
      if (!hasTrack) {
        pc.addTrack(track, stream);
      }
    });
  }, []);

  const createPeerConnection = useCallback(() => {
    closePeerConnection();
    const pc = new RTCPeerConnection(ICE_CONFIG);
    pcRef.current = pc;

    attachLocalTracks(pc, localStreamRef.current);

    pc.ontrack = (event) => {
      const incoming = event.streams[0];
      if (incoming) {
        setRemoteStream(incoming);
        setPartnerConnected(true);
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate && socketRef.current) {
        socketRef.current.emit('signal', {
          type: 'candidate',
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        setPartnerConnected(false);
      }
    };

    return pc;
  }, [attachLocalTracks, closePeerConnection]);

  const initCamera = useCallback(async (): Promise<MediaStream | null> => {
    if (localStreamRef.current) {
      setCameraError(null);
      return localStreamRef.current;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera access requires a supported browser over HTTPS or localhost.');
      return null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 960 },
          facingMode: 'user',
        },
        audio: false,
      });

      localStreamRef.current = stream;
      setLocalStream(stream);
      setCameraError(null);

      // If a peer connection is already open (e.g. user retried camera inside room), attach & renegotiate
      const pc = pcRef.current;
      if (pc && socketRef.current) {
        attachLocalTracks(pc, stream);
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socketRef.current.emit('signal', { type: 'offer', sdp: pc.localDescription });
        } catch {
          // Safe to ignore if negotiation is already in progress
        }
      }

      return stream;
    } catch {
      setCameraError(
        'Allow camera access in your browser settings to appear in the booth. HTTPS is required on mobile devices.'
      );
      return null;
    }
  }, [attachLocalTracks]);

  const checkAllFramesReady = useCallback(() => {
    const needed = expectedShotsRef.current;
    const localCount = localFramesRef.current.filter(Boolean).length;
    const partnerCount = partnerFramesRef.current.filter(Boolean).length;

    if (localCount === needed && partnerCount === needed) {
      setLocalFrames(localFramesRef.current.slice(0, needed) as string[]);
      setPartnerFrames(partnerFramesRef.current.slice(0, needed) as string[]);
      setShooting(false);
      setDeveloping(false);
      setCountdown(null);
      setView('studio');
    }
  }, []);

  const clearSoloTimer = useCallback(() => {
    soloActiveRef.current = false;
    if (soloTimerRef.current) {
      clearTimeout(soloTimerRef.current);
      soloTimerRef.current = null;
    }
  }, []);

  const resetShootState = useCallback(() => {
    clearSoloTimer();
    localFramesRef.current = [];
    partnerFramesRef.current = [];
    setLocalFrames([]);
    setPartnerFrames([]);
    setShooting(false);
    setDeveloping(false);
    setCountdown(null);
    setShotIndex(0);
  }, [clearSoloTimer]);

  const updateUrlRoom = useCallback((code: string | null) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    if (code) {
      url.searchParams.set('room', code);
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  const enterRoom = useCallback(
    async (rawCode: string) => {
      const cleanCode = extractRoomCode(rawCode);
      if (!cleanCode) {
        setRoomError('Enter a valid room code or invite link.');
        return;
      }

      // Ensure the selected custom template is compatible with Duo mode
      const currentOpts = studioOptionsRef.current;
      if (currentOpts.layout === 'custom' && currentOpts.customTemplateId) {
        const selectedTpl = customTemplatesRef.current.find((t) => t.id === currentOpts.customTemplateId);
        if (selectedTpl && !isTemplateCompatible(selectedTpl, false)) {
          const fallbackTpl = customTemplatesRef.current.find((t) => isTemplateCompatible(t, false)) ?? null;
          if (fallbackTpl) {
            const nextOpts: StudioOptions = {
              ...currentOpts,
              layout: 'custom',
              customTemplateId: fallbackTpl.id,
            };
            studioOptionsRef.current = nextOpts;
            setStudioOptions(nextOpts);
            const shots = Math.max(1, Math.min(12, fallbackTpl.slots.length || TOTAL_SHOTS));
            expectedShotsRef.current = shots;
            setSyncedTotalShots(shots);
            setSyncedTemplateLabel(fallbackTpl.name);
          } else {
            const nextOpts: StudioOptions = {
              ...currentOpts,
              layout: 'strip',
              customTemplateId: null,
            };
            studioOptionsRef.current = nextOpts;
            setStudioOptions(nextOpts);
            const shots = getRequiredShotCount(nextOpts, null);
            expectedShotsRef.current = shots;
            setSyncedTotalShots(shots);
            setSyncedTemplateLabel('Standard Strip');
          }
        }
      }

      setRoomError(null);
      resetShootState();
      isSoloRef.current = false;
      setIsSolo(false);
      setRoomId(cleanCode);
      roomIdRef.current = cleanCode;
      updateUrlRoom(cleanCode);
      viewRef.current = 'booth';
      setView('booth');

      // Start camera (non-blocking if denied so user still sees waiting room & retry button)
      await initCamera();
      socketRef.current?.emit('join-room', cleanCode);
    },
    [initCamera, resetShootState, updateUrlRoom]
  );

  // Initialize Socket.IO once
  useEffect(() => {
    const socket = io({
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      if (roomIdRef.current) {
        socket.emit('join-room', roomIdRef.current);
      }
    });

    socket.on(
      'room-joined',
      (payload: {
        roomId: string;
        role: PeerRole;
        swapped: boolean;
        timerSeconds?: 3 | 5;
        totalShots?: number;
        templateLabel?: string;
      }) => {
        setRoomId(payload.roomId);
        roomIdRef.current = payload.roomId;
        setRole(payload.role);
        setSwapped(Boolean(payload.swapped));
        if (payload.timerSeconds === 3 || payload.timerSeconds === 5) {
          setTimerSeconds(payload.timerSeconds);
        }
        const hostOptions = studioOptionsRef.current;
        const hostSelectedTpl =
          payload.role === 'host' && hostOptions.layout === 'custom' && hostOptions.customTemplateId
            ? customTemplatesRef.current.find((t) => t.id === hostOptions.customTemplateId) ?? null
            : null;

        if (hostSelectedTpl && hostSelectedTpl.slots.length > 0) {
          const tplShots = Math.max(1, Math.min(12, hostSelectedTpl.slots.length));
          setSyncedTotalShots(tplShots);
          expectedShotsRef.current = tplShots;
          setSyncedTemplateLabel(hostSelectedTpl.name);
          socket.emit('sync-shots', { totalShots: tplShots, label: hostSelectedTpl.name });
        } else {
          if (typeof payload.totalShots === 'number' && payload.totalShots >= 1) {
            const clamped = Math.max(1, Math.min(12, Math.round(payload.totalShots)));
            setSyncedTotalShots(clamped);
            expectedShotsRef.current = clamped;
          }
          if (typeof payload.templateLabel === 'string' && payload.templateLabel.trim()) {
            setSyncedTemplateLabel(payload.templateLabel.trim());
          }
        }
        setRoomError(null);
      }
    );

    socket.on('room-error', (payload: { message?: string }) => {
      setRoomError(payload?.message || 'Unable to join room.');
      setView('landing');
      setRoomId(null);
      roomIdRef.current = null;
      updateUrlRoom(null);
    });

    socket.on('room-full', () => {
      closePeerConnection();
      setRoomError('That booth room already has two people inside. Create a new room instead.');
      setView('landing');
      setRoomId(null);
      roomIdRef.current = null;
      updateUrlRoom(null);
    });

    socket.on('peer-ready', async ({ initiator }: { initiator: boolean }) => {
      const pc = createPeerConnection();
      if (initiator) {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          socket.emit('signal', { type: 'offer', sdp: pc.localDescription });
        } catch (err) {
          console.error('WebRTC offer failed:', err);
        }
      }
    });

    socket.on('signal', async (payload: SignalPayload) => {
      try {
        const pc = pcRef.current ?? createPeerConnection();

        if (payload.type === 'offer' && payload.sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          for (const candidate of pendingCandidatesRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
          }
          pendingCandidatesRef.current = [];

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('signal', { type: 'answer', sdp: pc.localDescription });
        } else if (payload.type === 'answer' && payload.sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
          for (const candidate of pendingCandidatesRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
          }
          pendingCandidatesRef.current = [];
        } else if (payload.type === 'candidate' && payload.candidate) {
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)).catch(() => {});
          } else {
            pendingCandidatesRef.current.push(payload.candidate);
          }
        }
      } catch (err) {
        console.error('WebRTC signaling error:', err);
      }
    });

    socket.on('peer-left', () => {
      closePeerConnection();
      resetShootState();
      setRole('host');
      setView('booth');
    });

    socket.on('sync-swap', (nextSwapped: boolean) => {
      setSwapped(Boolean(nextSwapped));
    });

    socket.on('sync-timer', (nextTimer: number) => {
      setTimerSeconds(nextTimer === 5 ? 5 : 3);
    });

    socket.on(
      'sync-shots',
      ({ totalShots: nextShots, templateLabel }: { totalShots?: number; templateLabel?: string }) => {
        if (typeof nextShots === 'number' && nextShots >= 1) {
          const clamped = Math.max(1, Math.min(12, Math.round(nextShots)));
          setSyncedTotalShots(clamped);
          expectedShotsRef.current = clamped;
        }
        if (typeof templateLabel === 'string' && templateLabel.trim()) {
          setSyncedTemplateLabel(templateLabel.trim());
        }
      }
    );

    socket.on('shoot-started', ({ totalShots }: { totalShots: number }) => {
      const resolved = Math.max(1, Math.min(12, Math.round(totalShots || TOTAL_SHOTS)));
      expectedShotsRef.current = resolved;
      setSyncedTotalShots(resolved);
      localFramesRef.current = [];
      partnerFramesRef.current = [];
      setLocalFrames([]);
      setPartnerFrames([]);
      setShooting(true);
      setDeveloping(false);
      setCountdown(null);
      setShotIndex(0);
    });

    socket.on(
      'shot-countdown',
      ({
        shotIndex: currentIdx,
        secondsLeft,
      }: {
        shotIndex: number;
        totalShots: number;
        secondsLeft: number;
      }) => {
        setShotIndex(currentIdx);
        setCountdown(secondsLeft);
        playCountdownTick(secondsLeft, mutedRef.current);
      }
    );

    socket.on('shot-snap', ({ shotIndex: currentIdx }: { shotIndex: number }) => {
      setCountdown(null);
      setFlashKey((prev) => prev + 1);
      playShutterSound(mutedRef.current);

      const localVideo = document.querySelector('video[data-role="local"]') as HTMLVideoElement | null;
      const dataUrl = captureMirroredHalfFrame(localVideo);

      if (dataUrl) {
        localFramesRef.current[currentIdx] = dataUrl;
        socket.emit('photo-frame', { shotIndex: currentIdx, dataUrl });
        checkAllFramesReady();
      }
    });

    socket.on('partner-frame', ({ shotIndex: currentIdx, dataUrl }: { shotIndex: number; dataUrl: string }) => {
      partnerFramesRef.current[currentIdx] = dataUrl;
      checkAllFramesReady();
    });

    socket.on('shoot-complete', () => {
      setCountdown(null);
      setDeveloping(true);
      checkAllFramesReady();
    });

    socket.on('retake-session', () => {
      resetShootState();
      setView('booth');
    });

    return () => {
      closePeerConnection();
      socket.disconnect();
      socketRef.current = null;
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      clearSoloTimer();
    };
  }, [checkAllFramesReady, clearSoloTimer, closePeerConnection, createPeerConnection, resetShootState, updateUrlRoom]);

  // Boot: auto-join if ?room= is present, otherwise preview local camera
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialRoom = params.get('room');
    if (initialRoom) {
      enterRoom(initialRoom);
    } else {
      initCamera();
    }

    return () => {
      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => track.stop());
        localStreamRef.current = null;
      }
    };
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCreateRoom = () => {
    enterRoom(generateRoomCode());
  };

  const enterSolo = useCallback(
    async (overrideTpl?: CustomTemplate) => {
      socketRef.current?.emit('leave-room');
      closePeerConnection();
      resetShootState();
      setRoomId(null);
      roomIdRef.current = null;
      setRoomError(null);
      updateUrlRoom(null);

      const currentOpts = studioOptionsRef.current;
      let targetTpl: CustomTemplate | null = overrideTpl ?? null;

      if (!targetTpl && currentOpts.layout === 'custom' && currentOpts.customTemplateId) {
        const currentTpl =
          customTemplatesRef.current.find((t) => t.id === currentOpts.customTemplateId) ?? null;
        if (currentTpl && isTemplateCompatible(currentTpl, true)) {
          targetTpl = currentTpl;
        } else if (currentTpl) {
          // Current template is Duo-only; pick first compatible Solo/Both template or Standard Strip
          targetTpl = customTemplatesRef.current.find((t) => isTemplateCompatible(t, true)) ?? null;
          const nextOpts: StudioOptions = targetTpl
            ? { ...currentOpts, layout: 'custom', customTemplateId: targetTpl.id }
            : { ...currentOpts, layout: 'strip', customTemplateId: null };
          studioOptionsRef.current = nextOpts;
          setStudioOptions(nextOpts);
        }
      }

      const nextShots = targetTpl
        ? Math.max(1, Math.min(12, targetTpl.slots.length || TOTAL_SHOTS))
        : getRequiredShotCount(studioOptionsRef.current, null);
      expectedShotsRef.current = nextShots;
      setSyncedTotalShots(nextShots);
      setSyncedTemplateLabel(targetTpl?.name ?? 'Standard Strip');

      isSoloRef.current = true;
      setIsSolo(true);
      viewRef.current = 'booth';
      setView('booth');
      await initCamera();
    },
    [closePeerConnection, initCamera, resetShootState, updateUrlRoom]
  );

  const handleStartSolo = useCallback(() => {
    void enterSolo();
  }, [enterSolo]);

  const handleLeaveRoom = () => {
    socketRef.current?.emit('leave-room');
    closePeerConnection();
    resetShootState();
    isSoloRef.current = false;
    setIsSolo(false);
    setRoomId(null);
    roomIdRef.current = null;
    setRole('host');
    setSwapped(false);
    setRoomError(null);
    updateUrlRoom(null);
    viewRef.current = 'landing';
    setView('landing');
  };

  const handleCopyLink = async () => {
    if (!inviteUrl) return;
    let success = false;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      success = true;
    } catch {
      try {
        const helper = document.createElement('textarea');
        helper.value = inviteUrl;
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.focus();
        helper.select();
        success = document.execCommand('copy');
        document.body.removeChild(helper);
      } catch {
        success = false;
      }
    }

    if (success) {
      setCopied(true);
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      copyTimeoutRef.current = setTimeout(() => setCopied(false), 1800);
    }
  };

  const handleSwapSides = () => {
    socketRef.current?.emit('sync-swap', !swapped);
  };

  const handleToggleTimer = () => {
    const next: 3 | 5 = timerSeconds === 3 ? 5 : 3;
    setTimerSeconds(next);
    socketRef.current?.emit('sync-timer', next);
  };

  const activeCustomTemplate = useMemo(
    () =>
      studioOptions.layout === 'custom' && studioOptions.customTemplateId
        ? customTemplates.find((t) => t.id === studioOptions.customTemplateId) ?? null
        : null,
    [studioOptions.layout, studioOptions.customTemplateId, customTemplates]
  );

  const selectedTemplateShots = useMemo(
    () => getRequiredShotCount(studioOptions, activeCustomTemplate),
    [studioOptions, activeCustomTemplate]
  );

  const runSoloShoot = useCallback(() => {
    if (!localStreamRef.current || shooting || developing) return;
    const total = Math.max(1, Math.min(12, selectedTemplateShots));
    const startSeconds = timerSeconds;

    expectedShotsRef.current = total;
    setSyncedTotalShots(total);
    clearSoloTimer();
    localFramesRef.current = [];
    partnerFramesRef.current = [];
    setLocalFrames([]);
    setPartnerFrames([]);
    setShooting(true);
    setDeveloping(false);
    setCountdown(null);
    setShotIndex(0);
    soloActiveRef.current = true;

    let currentIdx = 0;

    const runShot = () => {
      if (!soloActiveRef.current) return;
      let secondsLeft = startSeconds;

      const tick = () => {
        if (!soloActiveRef.current) return;
        if (secondsLeft > 0) {
          setShotIndex(currentIdx);
          setCountdown(secondsLeft);
          playCountdownTick(secondsLeft, mutedRef.current);
          secondsLeft -= 1;
          soloTimerRef.current = setTimeout(tick, 1000);
        } else {
          setCountdown(null);
          setFlashKey((prev) => prev + 1);
          playShutterSound(mutedRef.current);

          const localVideo = document.querySelector('video[data-role="local"]') as HTMLVideoElement | null;
          const dataUrl = captureMirroredSoloFrame(localVideo);
          if (dataUrl) {
            localFramesRef.current[currentIdx] = dataUrl;
          }

          currentIdx += 1;
          if (currentIdx < total) {
            soloTimerRef.current = setTimeout(runShot, 1300);
          } else {
            setShooting(false);
            setDeveloping(true);
            soloTimerRef.current = setTimeout(() => {
              if (!soloActiveRef.current) return;
              const captured = localFramesRef.current.filter(Boolean) as string[];
              setLocalFrames(captured);
              setPartnerFrames([]);
              setDeveloping(false);
              setCountdown(null);
              soloActiveRef.current = false;
              setView('studio');
            }, 600);
          }
        }
      };

      tick();
    };

    runShot();
  }, [clearSoloTimer, developing, selectedTemplateShots, shooting, timerSeconds]);

  const handleStartShoot = () => {
    if (isSolo) {
      runSoloShoot();
      return;
    }
    if (!partnerConnected || shooting || developing) return;
    socketRef.current?.emit('start-shoot', {
      timerSeconds,
      totalShots: syncedTotalShots || selectedTemplateShots,
    });
  };

  const handleRetake = () => {
    if (isSolo) {
      resetShootState();
      setView('booth');
      return;
    }
    socketRef.current?.emit('retake-session');
  };

  const fetchCustomTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    try {
      const loaded = await fetchCloudTemplates();
      customTemplatesRef.current = loaded;
      setCustomTemplates(loaded);

      // Automatically select the newest compatible template if none is currently valid,
      // and always re-sync slot count if the active template was edited
      const prev = studioOptionsRef.current;
      const enforceMode = viewRef.current !== 'landing';
      const activeIsSolo = isSoloRef.current;
      const pool = enforceMode
        ? loaded.filter((t) => isTemplateCompatible(t, activeIsSolo))
        : loaded;

      const stillExists =
        prev.layout === 'custom' && prev.customTemplateId
          ? loaded.find((t) => t.id === prev.customTemplateId)
          : undefined;
      const stillValid =
        stillExists && (!enforceMode || isTemplateCompatible(stillExists, activeIsSolo))
          ? stillExists
          : undefined;

      if (stillValid) {
        const shots = Math.max(1, Math.min(12, stillValid.slots.length || TOTAL_SHOTS));
        expectedShotsRef.current = shots;
        setSyncedTotalShots(shots);
        setSyncedTemplateLabel(stillValid.name);
        if (roomIdRef.current) {
          socketRef.current?.emit('sync-shots', { totalShots: shots, label: stillValid.name });
        }
      } else if (pool.length > 0) {
        const first = pool[0];
        const shots = Math.max(1, Math.min(12, first.slots.length || TOTAL_SHOTS));
        expectedShotsRef.current = shots;
        setSyncedTotalShots(shots);
        setSyncedTemplateLabel(first.name);
        const nextOpts: StudioOptions = {
          ...prev,
          layout: 'custom',
          customTemplateId: first.id,
        };
        studioOptionsRef.current = nextOpts;
        setStudioOptions(nextOpts);
        if (roomIdRef.current) {
          socketRef.current?.emit('sync-shots', { totalShots: shots, label: first.name });
        }
      } else {
        const nextOpts: StudioOptions = {
          ...prev,
          layout: 'strip',
          customTemplateId: null,
        };
        studioOptionsRef.current = nextOpts;
        setStudioOptions(nextOpts);
        const shots = getRequiredShotCount(nextOpts, null);
        expectedShotsRef.current = shots;
        setSyncedTotalShots(shots);
        setSyncedTemplateLabel('Standard Strip');
        if (roomIdRef.current) {
          socketRef.current?.emit('sync-shots', { totalShots: shots, label: 'Standard Strip' });
        }
      }
    } catch {
      // Keep existing templates on transient network errors
    } finally {
      setTemplatesLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCustomTemplates();
  }, [fetchCustomTemplates]);

  const handleChangeTemplateOwnerId = useCallback((nextId: string) => {
    setTemplateOwnerId(nextId);
    try {
      window.localStorage.setItem('duobooth.templateOwnerId', nextId);
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, []);

  const handleSelectCustomTemplate = useCallback((tpl: CustomTemplate) => {
    const nextShots = Math.max(1, Math.min(12, tpl.slots.length || TOTAL_SHOTS));
    const nextOpts: StudioOptions = {
      ...studioOptionsRef.current,
      layout: 'custom',
      customTemplateId: tpl.id,
    };
    studioOptionsRef.current = nextOpts;
    setStudioOptions(nextOpts);
    setSyncedTotalShots(nextShots);
    setSyncedTemplateLabel(tpl.name);
    expectedShotsRef.current = nextShots;
    if (roomIdRef.current) {
      socketRef.current?.emit('sync-shots', { totalShots: nextShots, label: tpl.name });
    }
  }, []);

  const handleStartWithTemplate = useCallback(
    async (tpl: CustomTemplate) => {
      const nextOpts: StudioOptions = {
        ...studioOptionsRef.current,
        layout: 'custom',
        customTemplateId: tpl.id,
      };
      const nextShots = Math.max(1, Math.min(12, tpl.slots.length || TOTAL_SHOTS));
      studioOptionsRef.current = nextOpts;
      setStudioOptions(nextOpts);
      expectedShotsRef.current = nextShots;
      setSyncedTotalShots(nextShots);
      setSyncedTemplateLabel(tpl.name);

      if (getTemplateAudience(tpl) === 'duo') {
        await enterRoom(generateRoomCode());
      } else {
        await enterSolo(tpl);
      }
    },
    [enterRoom, enterSolo]
  );

  const handleUpdateStudio = (partial: Partial<StudioOptions>) => {
    const next: StudioOptions = { ...studioOptions, ...partial };
    if (partial.layout && partial.layout !== 'custom' && partial.customTemplateId === undefined) {
      next.customTemplateId = null;
    }
    setStudioOptions(next);

    if (
      partial.layout !== undefined ||
      partial.cutCount !== undefined ||
      partial.customTemplateId !== undefined
    ) {
      const nextTpl =
        next.layout === 'custom' && next.customTemplateId
          ? customTemplates.find((t) => t.id === next.customTemplateId) ?? null
          : null;
      const nextShots = getRequiredShotCount(next, nextTpl);
      setSyncedTotalShots(nextShots);
      expectedShotsRef.current = nextShots;
      if (nextTpl) {
        setSyncedTemplateLabel(nextTpl.name);
        if (roomIdRef.current) {
          socketRef.current?.emit('sync-shots', { totalShots: nextShots, label: nextTpl.name });
        }
      } else if (roomIdRef.current) {
        socketRef.current?.emit('sync-shots', { totalShots: nextShots });
      }
    }
  };

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--ink)]">
      <Header
        view={view}
        roomId={roomId}
        isSolo={isSolo}
        isAdmin={isAdmin}
        partnerConnected={partnerConnected}
        copied={copied}
        onGoHome={handleLeaveRoom}
        onCreateRoom={handleCreateRoom}
        onCopyLink={handleCopyLink}
        onOpenTemplates={() => setTemplateManagerOpen(true)}
      />

      {view === 'landing' && (
        <LandingView
          localStream={localStream}
          cameraError={cameraError}
          roomError={roomError}
          isAdmin={isAdmin}
          templates={customTemplates}
          templatesLoading={templatesLoading}
          onCreateRoom={handleCreateRoom}
          onStartSolo={handleStartSolo}
          onStartWithTemplate={handleStartWithTemplate}
          onJoinRoom={enterRoom}
          onRetryCamera={initCamera}
          onOpenTemplates={() => setTemplateManagerOpen(true)}
        />
      )}

      {view === 'booth' && (isSolo || roomId) && (
        <BoothView
          roomId={roomId || ''}
          isSolo={isSolo}
          isAdmin={isAdmin}
          inviteUrl={inviteUrl}
          localOnLeft={localOnLeft}
          localStream={localStream}
          remoteStream={remoteStream}
          partnerConnected={partnerConnected}
          cameraError={cameraError}
          timerSeconds={timerSeconds}
          totalShots={isSolo ? selectedTemplateShots : syncedTotalShots}
          selectedTemplateLabel={
            isSolo ? (activeCustomTemplate?.name ?? 'Standard Strip') : syncedTemplateLabel
          }
          studioOptions={studioOptions}
          customTemplates={customTemplates}
          ownerId={templateOwnerId}
          shooting={shooting}
          developing={developing}
          countdown={countdown}
          shotIndex={shotIndex}
          flashKey={flashKey}
          muted={muted}
          copied={copied}
          onSwapSides={handleSwapSides}
          onToggleTimer={handleToggleTimer}
          onStartShoot={handleStartShoot}
          onSwitchToSolo={handleStartSolo}
          onInvitePartner={handleCreateRoom}
          onToggleMute={() => setMuted((prev) => !prev)}
          onCopyLink={handleCopyLink}
          onRetryCamera={initCamera}
          onLeaveRoom={handleLeaveRoom}
          onSelectCustomTemplate={handleSelectCustomTemplate}
          onOpenTemplateManager={() => setTemplateManagerOpen(true)}
        />
      )}

      {view === 'studio' && (isSolo || roomId) && (
        <StudioView
          roomId={roomId || ''}
          isSolo={isSolo}
          isAdmin={isAdmin}
          localFrames={localFrames}
          partnerFrames={partnerFrames}
          localOnLeft={localOnLeft}
          options={studioOptions}
          customTemplates={customTemplates}
          onChangeOptions={handleUpdateStudio}
          onOpenTemplateManager={() => setTemplateManagerOpen(true)}
          onRetake={handleRetake}
          onLeaveRoom={handleLeaveRoom}
        />
      )}

      <TemplateManagerModal
        open={templateManagerOpen}
        ownerId={templateOwnerId}
        templates={customTemplates}
        loading={templatesLoading}
        studioOptions={studioOptions}
        localFrames={localFrames}
        partnerFrames={partnerFrames}
        localOnLeft={localOnLeft}
        canApplyToStudio={view === 'studio' || view === 'booth'}
        onClose={() => setTemplateManagerOpen(false)}
        onChangeOwnerId={handleChangeTemplateOwnerId}
        onTemplatesChanged={fetchCustomTemplates}
        onSelectTemplate={handleSelectCustomTemplate}
      />
    </div>
  );
}
