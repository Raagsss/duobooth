import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Unsubscribe } from 'firebase/firestore';
import { BoothView } from './components/BoothView';
import { Header } from './components/Header';
import { LandingView } from './components/LandingView';
import { StudioView } from './components/StudioView';
import { useAuth } from './context/AuthContext';

const TemplateManagerModal = lazy(() =>
  import('./components/TemplateManagerModal').then((m) => ({
    default: m.TemplateManagerModal,
  }))
);
import {
  RoomFullError,
  buildShootId,
  clearRoomSignalsForPeer,
  deleteRoomFramesForShoot,
  deleteRoomSignal,
  getOrCreatePeerId,
  joinCloudRoom,
  leaveCloudRoom,
  sendRoomSignal,
  subscribeToCloudRoom,
  subscribeToRoomFrames,
  subscribeToRoomSignals,
  updateCloudRoomFields,
  uploadRoomFrame,
  type RoomDocState,
  type RoomSignalMessage,
} from './lib/roomSync';
import { fetchCloudTemplates } from './lib/templateCloud';
import {
  DEFAULT_STUDIO_OPTIONS,
  TOTAL_SHOTS,
  extractRoomCode,
  generateRoomCode,
  getRequiredShotCount,
  getSlotShotBreakdown,
  getTemplateAudience,
  isTemplateCompatible,
  type CustomTemplate,
  type PeerRole,
  type StudioOptions,
  type ViewMode,
} from './types/booth';
import { playCountdownTick, playShutterSound } from './utils/audio';
import { captureMirroredHalfFrame, captureMirroredSoloFrame } from './utils/stripRenderer';

function buildIceConfig(): RTCConfiguration {
  const iceServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ];
  const turnUrl = import.meta.env.VITE_TURN_URL;
  if (typeof turnUrl === 'string' && turnUrl.trim()) {
    const server: RTCIceServer = { urls: turnUrl.trim() };
    const turnUser = import.meta.env.VITE_TURN_USERNAME;
    const turnCred = import.meta.env.VITE_TURN_CREDENTIAL;
    if (typeof turnUser === 'string' && turnUser.trim()) server.username = turnUser.trim();
    if (typeof turnCred === 'string' && turnCred.trim()) server.credential = turnCred.trim();
    iceServers.push(server);
  }
  return { iceServers };
}

const ICE_CONFIG = buildIceConfig();

export default function App() {
  const { user, isAdmin, adminChecking, adminError, authError, authBusy, signOutUser } = useAuth();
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
  const [reconnecting, setReconnecting] = useState(false);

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

  // Refs for Firestore room & WebRTC callbacks (prevents stale closures)
  const myPeerIdRef = useRef<string>(getOrCreatePeerId());
  const partnerIdRef = useRef<string>('');
  const roleRef = useRef<PeerRole>('host');
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceRestartTriedRef = useRef(false);
  const makingOfferRef = useRef(false);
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
  const syncedTotalShotsRef = useRef(syncedTotalShots);
  const syncedTemplateLabelRef = useRef(syncedTemplateLabel);
  const timerSecondsRef = useRef<3 | 5>(timerSeconds);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shootTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shootActiveRef = useRef(false);
  const activeShootIdRef = useRef<string>('');
  const lastRetakeSeqRef = useRef<number>(0);
  const roomUnsubRef = useRef<Unsubscribe | null>(null);
  const signalsUnsubRef = useRef<Unsubscribe | null>(null);
  const framesUnsubRef = useRef<Unsubscribe | null>(null);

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
    roleRef.current = role;
  }, [role]);

  useEffect(() => {
    syncedTotalShotsRef.current = syncedTotalShots;
  }, [syncedTotalShots]);

  useEffect(() => {
    syncedTemplateLabelRef.current = syncedTemplateLabel;
  }, [syncedTemplateLabel]);

  useEffect(() => {
    timerSecondsRef.current = timerSeconds;
  }, [timerSeconds]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    roomIdRef.current = roomId;
  }, [roomId]);

  // Keep canonical & og:url aligned with the active deployment origin (Vercel, preview, custom domain)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const canonicalUrl = `${window.location.origin}${window.location.pathname}`;
    let canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.appendChild(canonical);
    }
    canonical.href = canonicalUrl;

    const ogUrl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (ogUrl) {
      ogUrl.content = canonicalUrl;
    }
  }, []);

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

  const detachRoomListeners = useCallback(() => {
    if (roomUnsubRef.current) {
      roomUnsubRef.current();
      roomUnsubRef.current = null;
    }
    if (signalsUnsubRef.current) {
      signalsUnsubRef.current();
      signalsUnsubRef.current = null;
    }
    if (framesUnsubRef.current) {
      framesUnsubRef.current();
      framesUnsubRef.current = null;
    }
  }, []);

  const closePeerConnection = useCallback(() => {
    if (pcRef.current) {
      pcRef.current.ontrack = null;
      pcRef.current.onicecandidate = null;
      pcRef.current.onconnectionstatechange = null;
      pcRef.current.close();
      pcRef.current = null;
    }
    pendingCandidatesRef.current = [];
    iceRestartTriedRef.current = false;
    makingOfferRef.current = false;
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

  const sendOfferWith = useCallback(
    async (pc: RTCPeerConnection, opts?: { iceRestart?: boolean }) => {
      const activeRoom = roomIdRef.current;
      const partnerId = partnerIdRef.current;
      if (!activeRoom || !partnerId || makingOfferRef.current) return;
      makingOfferRef.current = true;
      try {
        const offer = await pc.createOffer(opts);
        if (pc.signalingState !== 'stable') return;
        await pc.setLocalDescription(offer);
        if (pc.localDescription) {
          await sendRoomSignal(activeRoom, myPeerIdRef.current, partnerId, 'offer', {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp,
          });
        }
      } catch {
        // Ignore transient offer race; polite/impolite flow resolves cleanly
      } finally {
        makingOfferRef.current = false;
      }
    },
    []
  );

  const createPeerConnection = useCallback(() => {
    closePeerConnection();
    const pc = new RTCPeerConnection(ICE_CONFIG);
    pcRef.current = pc;

    attachLocalTracks(pc, localStreamRef.current);

    pc.ontrack = (event) => {
      const incoming = event.streams[0] ?? new MediaStream([event.track]);
      setRemoteStream(incoming);
      setPartnerConnected(true);
      iceRestartTriedRef.current = false;
    };

    pc.onicecandidate = (event) => {
      const activeRoom = roomIdRef.current;
      const partnerId = partnerIdRef.current;
      if (event.candidate && activeRoom && partnerId) {
        void sendRoomSignal(
          activeRoom,
          myPeerIdRef.current,
          partnerId,
          'candidate',
          event.candidate.toJSON()
        );
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        setPartnerConnected(true);
        iceRestartTriedRef.current = false;
      } else if (pc.connectionState === 'failed') {
        setPartnerConnected(false);
        if (roleRef.current === 'host' && !iceRestartTriedRef.current) {
          iceRestartTriedRef.current = true;
          void sendOfferWith(pc, { iceRestart: true });
        }
      } else if (pc.connectionState === 'closed') {
        setPartnerConnected(false);
      }
    };

    return pc;
  }, [attachLocalTracks, closePeerConnection, sendOfferWith]);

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

      // If already paired inside a room (e.g. user retried camera), attach & renegotiate
      const pc = pcRef.current;
      if (pc && roomIdRef.current && partnerIdRef.current) {
        attachLocalTracks(pc, stream);
        void sendOfferWith(pc);
      }

      return stream;
    } catch {
      setCameraError(
        'Allow camera access in your browser settings to appear in the booth. HTTPS is required on mobile devices.'
      );
      return null;
    }
  }, [attachLocalTracks, sendOfferWith]);

  const checkAllFramesReady = useCallback(() => {
    const needed = expectedShotsRef.current;
    const localCount = localFramesRef.current.filter(Boolean).length;
    const partnerCount = partnerFramesRef.current.filter(Boolean).length;

    if (localCount === needed && partnerCount === needed) {
      const finishedShootId = activeShootIdRef.current;
      const activeRoom = roomIdRef.current;
      if (framesUnsubRef.current) {
        framesUnsubRef.current();
        framesUnsubRef.current = null;
      }
      shootActiveRef.current = false;
      setLocalFrames(localFramesRef.current.slice(0, needed) as string[]);
      setPartnerFrames(partnerFramesRef.current.slice(0, needed) as string[]);
      setShooting(false);
      setDeveloping(false);
      setCountdown(null);
      setView('studio');
      if (activeRoom && finishedShootId && roleRef.current === 'host') {
        void deleteRoomFramesForShoot(activeRoom, finishedShootId);
      }
    }
  }, []);

  const clearShootTimer = useCallback(() => {
    shootActiveRef.current = false;
    if (shootTimerRef.current) {
      clearTimeout(shootTimerRef.current);
      shootTimerRef.current = null;
    }
  }, []);

  const resetShootState = useCallback(() => {
    clearShootTimer();
    if (framesUnsubRef.current) {
      framesUnsubRef.current();
      framesUnsubRef.current = null;
    }
    localFramesRef.current = [];
    partnerFramesRef.current = [];
    setLocalFrames([]);
    setPartnerFrames([]);
    setShooting(false);
    setDeveloping(false);
    setCountdown(null);
    setShotIndex(0);
  }, [clearShootTimer]);

  const updateUrlRoom = useCallback((code: string | null) => {
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    if (code) {
      url.searchParams.set('room', code);
    }
    window.history.replaceState({}, '', url.toString());
  }, []);

  const startSynchronizedDuoShoot = useCallback(
    (roomCode: string, shootId: string, totalShots: number, startSeconds: 3 | 5, shootStartedAt: number) => {
      const resolved = Math.max(1, Math.min(12, Math.round(totalShots || TOTAL_SHOTS)));
      activeShootIdRef.current = shootId;
      expectedShotsRef.current = resolved;
      setSyncedTotalShots(resolved);
      clearShootTimer();
      if (framesUnsubRef.current) {
        framesUnsubRef.current();
        framesUnsubRef.current = null;
      }
      localFramesRef.current = [];
      partnerFramesRef.current = [];
      setLocalFrames([]);
      setPartnerFrames([]);
      setShooting(true);
      setDeveloping(false);
      setCountdown(null);
      setShotIndex(0);
      shootActiveRef.current = true;

      framesUnsubRef.current = subscribeToRoomFrames(
        roomCode,
        shootId,
        myPeerIdRef.current,
        (idx, dataUrl) => {
          if (activeShootIdRef.current !== shootId) return;
          partnerFramesRef.current[idx] = dataUrl;
          checkAllFramesReady();
        }
      );

      let currentIdx = 0;

      const runShot = () => {
        if (!shootActiveRef.current || activeShootIdRef.current !== shootId) return;
        let secondsLeft = startSeconds;

        const tick = () => {
          if (!shootActiveRef.current || activeShootIdRef.current !== shootId) return;
          if (secondsLeft > 0) {
            setShotIndex(currentIdx);
            setCountdown(secondsLeft);
            playCountdownTick(secondsLeft, mutedRef.current);
            secondsLeft -= 1;
            shootTimerRef.current = setTimeout(tick, 1000);
          } else {
            setCountdown(null);
            setFlashKey((prev) => prev + 1);
            playShutterSound(mutedRef.current);

            const localVideo = document.querySelector('video[data-role="local"]') as HTMLVideoElement | null;
            const dataUrl = captureMirroredHalfFrame(localVideo);
            if (dataUrl) {
              localFramesRef.current[currentIdx] = dataUrl;
              void uploadRoomFrame(roomCode, shootId, myPeerIdRef.current, currentIdx, dataUrl);
              checkAllFramesReady();
            }

            currentIdx += 1;
            if (currentIdx < resolved) {
              shootTimerRef.current = setTimeout(runShot, 1300);
            } else {
              setCountdown(null);
              setDeveloping(true);
              checkAllFramesReady();
            }
          }
        };

        tick();
      };

      const startDelay = Math.max(0, Math.min(2000, shootStartedAt - Date.now()));
      shootTimerRef.current = setTimeout(runShot, startDelay);
    },
    [checkAllFramesReady, clearShootTimer]
  );

  const handleIncomingSignal = useCallback(
    async (roomCode: string, signal: RoomSignalMessage) => {
      void deleteRoomSignal(roomCode, signal.id);
      if (roomIdRef.current !== roomCode || !signal.from) return;
      if (!partnerIdRef.current) {
        partnerIdRef.current = signal.from;
      } else if (signal.from !== partnerIdRef.current) {
        return;
      }

      try {
        const pc = pcRef.current ?? createPeerConnection();

        if (signal.type === 'offer') {
          const offer = signal.payload as RTCSessionDescriptionInit;
          const isPolite = roleRef.current === 'guest';
          const offerCollision = makingOfferRef.current || pc.signalingState !== 'stable';
          if (offerCollision && !isPolite) {
            return;
          }
          if (offerCollision && isPolite) {
            await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
          }
          await pc.setRemoteDescription(new RTCSessionDescription(offer));
          for (const candidate of pendingCandidatesRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
          }
          pendingCandidatesRef.current = [];

          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (pc.localDescription) {
            await sendRoomSignal(roomCode, myPeerIdRef.current, signal.from, 'answer', {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp,
            });
          }
        } else if (signal.type === 'answer') {
          if (pc.signalingState !== 'have-local-offer') return;
          const answer = signal.payload as RTCSessionDescriptionInit;
          await pc.setRemoteDescription(new RTCSessionDescription(answer));
          for (const candidate of pendingCandidatesRef.current) {
            await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(() => {});
          }
          pendingCandidatesRef.current = [];
        } else if (signal.type === 'candidate') {
          const cand = signal.payload as RTCIceCandidateInit;
          if (pc.remoteDescription) {
            await pc.addIceCandidate(new RTCIceCandidate(cand)).catch(() => {});
          } else {
            pendingCandidatesRef.current.push(cand);
          }
        }
      } catch (err) {
        console.error('WebRTC signaling error:', err);
      }
    },
    [createPeerConnection]
  );

  const handleRoomSnapshot = useCallback(
    (roomCode: string, state: RoomDocState | null) => {
      if (roomIdRef.current !== roomCode || !state) return;

      const myId = myPeerIdRef.current;
      const nextRole: PeerRole = state.hostId === myId ? 'host' : 'guest';
      const nextPartnerId = nextRole === 'host' ? state.guestId || '' : state.hostId || '';

      roleRef.current = nextRole;
      setRole(nextRole);
      setSwapped(Boolean(state.swapped));
      if (state.timerSeconds === 3 || state.timerSeconds === 5) {
        setTimerSeconds(state.timerSeconds);
      }
      if (typeof state.totalShots === 'number' && state.totalShots >= 1) {
        const clamped = Math.max(1, Math.min(12, Math.round(state.totalShots)));
        setSyncedTotalShots(clamped);
        expectedShotsRef.current = clamped;
      }
      if (typeof state.templateLabel === 'string' && state.templateLabel.trim()) {
        setSyncedTemplateLabel(state.templateLabel.trim());
      }

      // Partner presence transitions
      if (nextPartnerId && nextPartnerId !== partnerIdRef.current) {
        partnerIdRef.current = nextPartnerId;
        const pc = createPeerConnection();
        if (nextRole === 'host') {
          void sendOfferWith(pc);
        }
      } else if (!nextPartnerId && partnerIdRef.current) {
        partnerIdRef.current = '';
        activeShootIdRef.current = '';
        closePeerConnection();
        resetShootState();
        roleRef.current = 'host';
        setRole('host');
        viewRef.current = 'booth';
        setView('booth');
      }

      // Sync retake
      if (typeof state.retakeSeq === 'number' && state.retakeSeq > lastRetakeSeqRef.current) {
        lastRetakeSeqRef.current = state.retakeSeq;
        activeShootIdRef.current = '';
        resetShootState();
        viewRef.current = 'booth';
        setView('booth');
      }

      // Sync countdown shoot
      if (
        state.shootStatus === 'shooting' &&
        state.shootId &&
        state.shootId !== activeShootIdRef.current
      ) {
        startSynchronizedDuoShoot(
          roomCode,
          state.shootId,
          state.shootTotalShots || state.totalShots,
          state.shootTimerSeconds === 5 ? 5 : 3,
          state.shootStartedAt || Date.now()
        );
      }
    },
    [closePeerConnection, createPeerConnection, resetShootState, sendOfferWith, startSynchronizedDuoShoot]
  );

  const leaveActiveCloudRoom = useCallback(() => {
    const prevRoom = roomIdRef.current;
    detachRoomListeners();
    partnerIdRef.current = '';
    activeShootIdRef.current = '';
    if (prevRoom) {
      void clearRoomSignalsForPeer(prevRoom, myPeerIdRef.current);
      void leaveCloudRoom(prevRoom, myPeerIdRef.current);
    }
  }, [detachRoomListeners]);

  const enterRoom = useCallback(
    async (rawCode: string) => {
      const cleanCode = extractRoomCode(rawCode);
      if (!cleanCode) {
        setRoomError('Enter a valid room code or invite link.');
        return;
      }

      // Ensure the selected custom template is compatible with Duo mode
      let initialShots = syncedTotalShotsRef.current || TOTAL_SHOTS;
      let initialLabel = syncedTemplateLabelRef.current || 'Standard Strip';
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
            initialShots = getSlotShotBreakdown(fallbackTpl.slots).duoClicks || TOTAL_SHOTS;
            initialLabel = fallbackTpl.name;
          } else {
            const nextOpts: StudioOptions = {
              ...currentOpts,
              layout: 'strip',
              customTemplateId: null,
            };
            studioOptionsRef.current = nextOpts;
            setStudioOptions(nextOpts);
            initialShots = getRequiredShotCount(nextOpts, null, false);
            initialLabel = 'Standard Strip';
          }
        } else if (selectedTpl) {
          initialShots = getSlotShotBreakdown(selectedTpl.slots).duoClicks || TOTAL_SHOTS;
          initialLabel = selectedTpl.name;
        }
      }

      if (roomIdRef.current && roomIdRef.current !== cleanCode) {
        leaveActiveCloudRoom();
      } else {
        detachRoomListeners();
      }
      closePeerConnection();
      resetShootState();
      partnerIdRef.current = '';
      activeShootIdRef.current = '';
      expectedShotsRef.current = initialShots;
      setSyncedTotalShots(initialShots);
      setSyncedTemplateLabel(initialLabel);
      setRoomError(null);
      isSoloRef.current = false;
      setIsSolo(false);
      setRoomId(cleanCode);
      roomIdRef.current = cleanCode;
      updateUrlRoom(cleanCode);
      viewRef.current = 'booth';
      setView('booth');

      const myId = myPeerIdRef.current;

      try {
        // Start camera & claim room seat in parallel so tracks are attached before signaling
        const [, joined] = await Promise.all([
          initCamera(),
          joinCloudRoom(cleanCode, myId, {
            timerSeconds: timerSecondsRef.current,
            totalShots: initialShots,
            templateLabel: initialLabel,
          }),
        ]);

        if (roomIdRef.current !== cleanCode) {
          void leaveCloudRoom(cleanCode, myId);
          return;
        }

        roleRef.current = joined.role;
        setRole(joined.role);
        setSwapped(Boolean(joined.state.swapped));
        setTimerSeconds(joined.state.timerSeconds === 5 ? 5 : 3);
        setSyncedTotalShots(joined.state.totalShots);
        expectedShotsRef.current = joined.state.totalShots;
        setSyncedTemplateLabel(joined.state.templateLabel);
        lastRetakeSeqRef.current = joined.state.retakeSeq || 0;

        signalsUnsubRef.current = subscribeToRoomSignals(cleanCode, myId, (sig) => {
          void handleIncomingSignal(cleanCode, sig);
        });

        roomUnsubRef.current = subscribeToCloudRoom(
          cleanCode,
          (state) => handleRoomSnapshot(cleanCode, state),
          () => {
            setRoomError('Lost connection to the room service. Please try rejoining.');
          }
        );

        if (joined.partnerId) {
          partnerIdRef.current = joined.partnerId;
          const pc = createPeerConnection();
          if (joined.role === 'host') {
            void sendOfferWith(pc);
          }
        }
      } catch (err) {
        detachRoomListeners();
        closePeerConnection();
        roomIdRef.current = null;
        setRoomId(null);
        updateUrlRoom(null);
        viewRef.current = 'landing';
        setView('landing');
        if (err instanceof RoomFullError) {
          setRoomError(err.message);
        } else {
          setRoomError('Could not connect to the booth room right now. Please try again.');
        }
      }
    },
    [
      closePeerConnection,
      createPeerConnection,
      detachRoomListeners,
      handleIncomingSignal,
      handleRoomSnapshot,
      initCamera,
      leaveActiveCloudRoom,
      resetShootState,
      sendOfferWith,
      updateUrlRoom,
    ]
  );

  // Release room seat cleanly on tab close / reload
  useEffect(() => {
    const onExit = () => {
      const activeRoom = roomIdRef.current;
      if (activeRoom) {
        void leaveCloudRoom(activeRoom, myPeerIdRef.current);
      }
    };
    window.addEventListener('pagehide', onExit);
    window.addEventListener('beforeunload', onExit);
    return () => {
      window.removeEventListener('pagehide', onExit);
      window.removeEventListener('beforeunload', onExit);
      detachRoomListeners();
      closePeerConnection();
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      clearShootTimer();
    };
  }, [clearShootTimer, closePeerConnection, detachRoomListeners]);

  // Boot: auto-join if ?room= is present, otherwise preview local camera
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialRoom = params.get('room');
    if (initialRoom) {
      void enterRoom(initialRoom);
    } else {
      void initCamera();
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
    void enterRoom(generateRoomCode());
  };

  const enterSolo = useCallback(
    async (overrideTpl?: CustomTemplate) => {
      leaveActiveCloudRoom();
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
        ? getSlotShotBreakdown(targetTpl.slots).soloClicks || TOTAL_SHOTS
        : getRequiredShotCount(studioOptionsRef.current, null, true);
      expectedShotsRef.current = nextShots;
      setSyncedTotalShots(nextShots);
      setSyncedTemplateLabel(targetTpl?.name ?? 'Standard Strip');

      isSoloRef.current = true;
      setIsSolo(true);
      viewRef.current = 'booth';
      setView('booth');
      await initCamera();
    },
    [closePeerConnection, initCamera, leaveActiveCloudRoom, resetShootState, updateUrlRoom]
  );

  const handleStartSolo = useCallback(() => {
    void enterSolo();
  }, [enterSolo]);

  const handleLeaveRoom = () => {
    leaveActiveCloudRoom();
    closePeerConnection();
    resetShootState();
    isSoloRef.current = false;
    setIsSolo(false);
    setRoomId(null);
    roomIdRef.current = null;
    roleRef.current = 'host';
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
    const next = !swapped;
    setSwapped(next);
    if (roomIdRef.current) {
      void updateCloudRoomFields(roomIdRef.current, { swapped: next });
    }
  };

  const handleToggleTimer = () => {
    const next: 3 | 5 = timerSeconds === 3 ? 5 : 3;
    setTimerSeconds(next);
    if (roomIdRef.current) {
      void updateCloudRoomFields(roomIdRef.current, { timerSeconds: next });
    }
  };

  const activeCustomTemplate = useMemo(
    () =>
      studioOptions.layout === 'custom' && studioOptions.customTemplateId
        ? customTemplates.find((t) => t.id === studioOptions.customTemplateId) ?? null
        : null,
    [studioOptions.layout, studioOptions.customTemplateId, customTemplates]
  );

  const selectedTemplateShots = useMemo(
    () => getRequiredShotCount(studioOptions, activeCustomTemplate, isSolo),
    [studioOptions, activeCustomTemplate, isSolo]
  );

  const runSoloShoot = useCallback(() => {
    if (!localStreamRef.current || shooting || developing) return;
    const total = Math.max(1, Math.min(12, selectedTemplateShots));
    const startSeconds = timerSeconds;

    expectedShotsRef.current = total;
    setSyncedTotalShots(total);
    clearShootTimer();
    localFramesRef.current = [];
    partnerFramesRef.current = [];
    setLocalFrames([]);
    setPartnerFrames([]);
    setShooting(true);
    setDeveloping(false);
    setCountdown(null);
    setShotIndex(0);
    shootActiveRef.current = true;

    let currentIdx = 0;

    const runShot = () => {
      if (!shootActiveRef.current) return;
      let secondsLeft = startSeconds;

      const tick = () => {
        if (!shootActiveRef.current) return;
        if (secondsLeft > 0) {
          setShotIndex(currentIdx);
          setCountdown(secondsLeft);
          playCountdownTick(secondsLeft, mutedRef.current);
          secondsLeft -= 1;
          shootTimerRef.current = setTimeout(tick, 1000);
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
            shootTimerRef.current = setTimeout(runShot, 1300);
          } else {
            setShooting(false);
            setDeveloping(true);
            shootTimerRef.current = setTimeout(() => {
              if (!shootActiveRef.current) return;
              const captured = localFramesRef.current.filter(Boolean) as string[];
              setLocalFrames(captured);
              setPartnerFrames([]);
              setDeveloping(false);
              setCountdown(null);
              shootActiveRef.current = false;
              setView('studio');
            }, 600);
          }
        }
      };

      tick();
    };

    runShot();
  }, [clearShootTimer, developing, selectedTemplateShots, shooting, timerSeconds]);

  const handleStartShoot = () => {
    if (isSolo) {
      runSoloShoot();
      return;
    }
    const activeRoom = roomIdRef.current;
    if (!activeRoom || !partnerConnected || shooting || developing) return;
    const totalShots = Math.max(1, Math.min(12, syncedTotalShots || selectedTemplateShots));
    const shootId = buildShootId();
    const shootStartedAt = Date.now() + 900;
    void updateCloudRoomFields(activeRoom, {
      shootId,
      shootStatus: 'shooting',
      shootStartedAt,
      shootTotalShots: totalShots,
      shootTimerSeconds: timerSeconds,
    });
  };

  const handleRetake = () => {
    if (isSolo) {
      resetShootState();
      setView('booth');
      return;
    }
    const activeRoom = roomIdRef.current;
    const oldShoot = activeShootIdRef.current;
    activeShootIdRef.current = '';
    resetShootState();
    setView('booth');
    if (activeRoom) {
      const nextRetakeSeq = lastRetakeSeqRef.current + 1;
      lastRetakeSeqRef.current = nextRetakeSeq;
      if (oldShoot) {
        void deleteRoomFramesForShoot(activeRoom, oldShoot);
      }
      void updateCloudRoomFields(activeRoom, {
        shootId: '',
        shootStatus: 'retake',
        shootStartedAt: 0,
        retakeSeq: nextRetakeSeq,
      });
    }
  };

  const handleReconnectRoom = useCallback(async () => {
    const activeRoom = roomIdRef.current;
    if (!activeRoom || isSoloRef.current || reconnecting) return;

    setReconnecting(true);
    setRoomError(null);
    try {
      // Restart camera if track was stopped/muted by OS switching apps
      const tracks = localStreamRef.current?.getVideoTracks() ?? [];
      if (tracks.length === 0 || tracks.every((t) => t.readyState === 'ended')) {
        localStreamRef.current = null;
        await initCamera();
      }

      const myId = myPeerIdRef.current;
      detachRoomListeners();
      closePeerConnection();
      partnerIdRef.current = '';
      await clearRoomSignalsForPeer(activeRoom, myId);

      const joined = await joinCloudRoom(activeRoom, myId, {
        timerSeconds: timerSecondsRef.current,
        totalShots: syncedTotalShotsRef.current || TOTAL_SHOTS,
        templateLabel: syncedTemplateLabelRef.current || 'Standard Strip',
      });

      if (roomIdRef.current !== activeRoom) return;

      roleRef.current = joined.role;
      setRole(joined.role);
      setSwapped(Boolean(joined.state.swapped));
      setTimerSeconds(joined.state.timerSeconds === 5 ? 5 : 3);
      setSyncedTotalShots(joined.state.totalShots);
      expectedShotsRef.current = joined.state.totalShots;
      setSyncedTemplateLabel(joined.state.templateLabel);
      lastRetakeSeqRef.current = joined.state.retakeSeq || 0;

      signalsUnsubRef.current = subscribeToRoomSignals(activeRoom, myId, (sig) => {
        void handleIncomingSignal(activeRoom, sig);
      });

      roomUnsubRef.current = subscribeToCloudRoom(
        activeRoom,
        (state) => handleRoomSnapshot(activeRoom, state),
        () => {
          setRoomError('Lost connection to the room service. Tap Reconnect to try again.');
        }
      );

      if (joined.partnerId) {
        partnerIdRef.current = joined.partnerId;
        const pc = createPeerConnection();
        if (joined.role === 'host') {
          void sendOfferWith(pc, { iceRestart: true });
        } else {
          // Ask host's connection to renegotiate cleanly by sending a polite offer
          void sendOfferWith(pc, { iceRestart: true });
        }
      }
    } catch {
      setRoomError('Could not reconnect right now. Try again or start a new room.');
    } finally {
      setTimeout(() => setReconnecting(false), 900);
    }
  }, [
    closePeerConnection,
    createPeerConnection,
    detachRoomListeners,
    handleIncomingSignal,
    handleRoomSnapshot,
    initCamera,
    reconnecting,
    sendOfferWith,
  ]);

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
        const useSoloCount = enforceMode
          ? activeIsSolo
          : getTemplateAudience(stillValid) === 'solo';
        const { duoClicks, soloClicks } = getSlotShotBreakdown(stillValid.slots);
        const shots = (useSoloCount ? soloClicks : duoClicks) || TOTAL_SHOTS;
        expectedShotsRef.current = shots;
        setSyncedTotalShots(shots);
        setSyncedTemplateLabel(stillValid.name);
        if (roomIdRef.current) {
          void updateCloudRoomFields(roomIdRef.current, { totalShots: shots, templateLabel: stillValid.name });
        }
      } else if (pool.length > 0) {
        const first = pool[0];
        const useSoloCount = enforceMode
          ? activeIsSolo
          : getTemplateAudience(first) === 'solo';
        const { duoClicks, soloClicks } = getSlotShotBreakdown(first.slots);
        const shots = (useSoloCount ? soloClicks : duoClicks) || TOTAL_SHOTS;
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
          void updateCloudRoomFields(roomIdRef.current, { totalShots: shots, templateLabel: first.name });
        }
      } else {
        const nextOpts: StudioOptions = {
          ...prev,
          layout: 'strip',
          customTemplateId: null,
        };
        studioOptionsRef.current = nextOpts;
        setStudioOptions(nextOpts);
        const shots = getRequiredShotCount(nextOpts, null, activeIsSolo);
        expectedShotsRef.current = shots;
        setSyncedTotalShots(shots);
        setSyncedTemplateLabel('Standard Strip');
        if (roomIdRef.current) {
          void updateCloudRoomFields(roomIdRef.current, { totalShots: shots, templateLabel: 'Standard Strip' });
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
    const { duoClicks, soloClicks } = getSlotShotBreakdown(tpl.slots);
    const nextShots = (isSoloRef.current ? soloClicks : duoClicks) || TOTAL_SHOTS;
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
      void updateCloudRoomFields(roomIdRef.current, { totalShots: nextShots, templateLabel: tpl.name });
    }
  }, []);

  const handleStartWithTemplate = useCallback(
    async (tpl: CustomTemplate) => {
      const nextOpts: StudioOptions = {
        ...studioOptionsRef.current,
        layout: 'custom',
        customTemplateId: tpl.id,
      };
      const isDuoTarget = getTemplateAudience(tpl) === 'duo';
      const { duoClicks, soloClicks } = getSlotShotBreakdown(tpl.slots);
      const nextShots = (isDuoTarget ? duoClicks : soloClicks) || TOTAL_SHOTS;
      studioOptionsRef.current = nextOpts;
      setStudioOptions(nextOpts);
      expectedShotsRef.current = nextShots;
      setSyncedTotalShots(nextShots);
      setSyncedTemplateLabel(tpl.name);

      if (isDuoTarget) {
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
      const nextShots = getRequiredShotCount(next, nextTpl, isSoloRef.current);
      setSyncedTotalShots(nextShots);
      expectedShotsRef.current = nextShots;
      if (nextTpl) {
        setSyncedTemplateLabel(nextTpl.name);
        if (roomIdRef.current) {
          void updateCloudRoomFields(roomIdRef.current, { totalShots: nextShots, templateLabel: nextTpl.name });
        }
      } else if (roomIdRef.current) {
        void updateCloudRoomFields(roomIdRef.current, { totalShots: nextShots, templateLabel: 'Standard Strip' });
      }
    }
  };

  return (
    <div className="min-h-[100dvh] bg-[var(--bg)] text-[var(--ink)]">
      <Header
        view={view}
        roomId={roomId}
        isSolo={isSolo}
        isSignedIn={Boolean(user)}
        userEmail={user?.email ?? null}
        isAdmin={isAdmin}
        adminChecking={adminChecking}
        partnerConnected={partnerConnected}
        copied={copied}
        onGoHome={handleLeaveRoom}
        onDisconnectRoom={handleLeaveRoom}
        onCreateRoom={handleCreateRoom}
        onCopyLink={handleCopyLink}
        onOpenTemplates={() => setTemplateManagerOpen(true)}
        onSignOut={() => {
          void signOutUser();
        }}
      />

      {view === 'landing' && (
        <LandingView
          localStream={localStream}
          cameraError={cameraError}
          roomError={roomError}
          isSignedIn={Boolean(user)}
          userEmail={user?.email ?? null}
          isAdmin={isAdmin}
          adminChecking={adminChecking}
          adminError={adminError}
          authError={authError}
          authBusy={authBusy}
          templates={customTemplates}
          templatesLoading={templatesLoading}
          onCreateRoom={handleCreateRoom}
          onStartSolo={handleStartSolo}
          onStartWithTemplate={handleStartWithTemplate}
          onJoinRoom={enterRoom}
          onRetryCamera={initCamera}
          onOpenTemplates={() => setTemplateManagerOpen(true)}
          onSignOut={() => {
            void signOutUser();
          }}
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
          reconnecting={reconnecting}
          onSwapSides={handleSwapSides}
          onToggleTimer={handleToggleTimer}
          onStartShoot={handleStartShoot}
          onSwitchToSolo={handleStartSolo}
          onInvitePartner={handleCreateRoom}
          onToggleMute={() => setMuted((prev) => !prev)}
          onCopyLink={handleCopyLink}
          onRetryCamera={initCamera}
          onReconnect={() => {
            void handleReconnectRoom();
          }}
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

      {templateManagerOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}
    </div>
  );
}
