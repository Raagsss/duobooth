import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDocs,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import type { PeerRole } from '../types/booth';
import { db } from './firebase';

export interface RoomDocState {
  hostId: string;
  guestId: string;
  swapped: boolean;
  timerSeconds: 3 | 5;
  totalShots: number;
  templateLabel: string;
  shootId: string;
  shootStatus: 'idle' | 'shooting' | 'retake';
  shootStartedAt: number;
  shootTotalShots: number;
  shootTimerSeconds: 3 | 5;
  retakeSeq: number;
  updatedAt?: Timestamp;
}

export interface RoomSignalMessage {
  id: string;
  from: string;
  to: string;
  type: 'offer' | 'answer' | 'candidate';
  payload: RTCSessionDescriptionInit | RTCIceCandidateInit;
}

const STALE_ROOM_MS = 15 * 60 * 1000;
const PEER_ID_KEY = 'duobooth.peerId';

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function getOrCreatePeerId(): string {
  if (typeof window === 'undefined') return `peer-${randomHex(8)}`;
  try {
    const existing = window.sessionStorage.getItem(PEER_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const created = `peer-${randomHex(8)}`;
    window.sessionStorage.setItem(PEER_ID_KEY, created);
    return created;
  } catch {
    return `peer-${randomHex(8)}`;
  }
}

export interface JoinRoomResult {
  role: PeerRole;
  state: RoomDocState;
  partnerId: string;
}

export class RoomFullError extends Error {
  constructor() {
    super('That booth room already has two people inside. Create a new room instead.');
    this.name = 'RoomFullError';
  }
}

export async function joinCloudRoom(
  roomId: string,
  peerId: string,
  initial: { timerSeconds: 3 | 5; totalShots: number; templateLabel: string }
): Promise<JoinRoomResult> {
  const cleanLabel = (initial.templateLabel.trim() || 'Standard Strip').slice(0, 48);
  const clampedShots = Math.max(1, Math.min(12, Math.round(initial.totalShots || 4)));
  const safeTimer: 3 | 5 = initial.timerSeconds === 5 ? 5 : 3;
  const roomRef = doc(db, 'rooms', roomId);

  return runTransaction(db, async (tx) => {
    const snap = await tx.get(roomRef);
    const nowMs = Date.now();

    if (!snap.exists()) {
      const fresh: Omit<RoomDocState, 'updatedAt'> = {
        hostId: peerId,
        guestId: '',
        swapped: false,
        timerSeconds: safeTimer,
        totalShots: clampedShots,
        templateLabel: cleanLabel,
        shootId: '',
        shootStatus: 'idle',
        shootStartedAt: 0,
        shootTotalShots: clampedShots,
        shootTimerSeconds: safeTimer,
        retakeSeq: 0,
      };
      tx.set(roomRef, { ...fresh, updatedAt: serverTimestamp() });
      return { role: 'host' as PeerRole, state: fresh, partnerId: '' };
    }

    const data = snap.data() as RoomDocState;
    const updatedMs = data.updatedAt instanceof Timestamp ? data.updatedAt.toMillis() : 0;
    const isStale = updatedMs > 0 && nowMs - updatedMs > STALE_ROOM_MS;

    if (isStale) {
      const resetState: Omit<RoomDocState, 'updatedAt'> = {
        hostId: peerId,
        guestId: '',
        swapped: false,
        timerSeconds: safeTimer,
        totalShots: clampedShots,
        templateLabel: cleanLabel,
        shootId: '',
        shootStatus: 'idle',
        shootStartedAt: 0,
        shootTotalShots: clampedShots,
        shootTimerSeconds: safeTimer,
        retakeSeq: 0,
      };
      tx.set(roomRef, { ...resetState, updatedAt: serverTimestamp() });
      return { role: 'host' as PeerRole, state: resetState, partnerId: '' };
    }

    let role: PeerRole;
    let nextHostId = data.hostId || '';
    let nextGuestId = data.guestId || '';
    let nextShots = Math.max(1, Math.min(12, Math.round(data.totalShots || 4)));
    let nextLabel = (String(data.templateLabel || 'Standard Strip').trim() || 'Standard Strip').slice(0, 48);
    let nextTimer: 3 | 5 = data.timerSeconds === 5 ? 5 : 3;

    if (nextHostId === peerId) {
      role = 'host';
      nextShots = clampedShots;
      nextLabel = cleanLabel;
      nextTimer = safeTimer;
    } else if (nextGuestId === peerId) {
      role = 'guest';
    } else if (!nextHostId) {
      role = 'host';
      nextHostId = peerId;
      nextShots = clampedShots;
      nextLabel = cleanLabel;
      nextTimer = safeTimer;
    } else if (!nextGuestId) {
      role = 'guest';
      nextGuestId = peerId;
    } else {
      throw new RoomFullError();
    }

    const merged: Omit<RoomDocState, 'updatedAt'> = {
      hostId: nextHostId,
      guestId: nextGuestId,
      swapped: Boolean(data.swapped),
      timerSeconds: nextTimer,
      totalShots: nextShots,
      templateLabel: nextLabel,
      shootId: typeof data.shootId === 'string' ? data.shootId.slice(0, 32) : '',
      shootStatus:
        data.shootStatus === 'shooting' || data.shootStatus === 'retake'
          ? data.shootStatus
          : 'idle',
      shootStartedAt: Math.max(0, Math.round(Number(data.shootStartedAt) || 0)),
      shootTotalShots: Math.max(1, Math.min(12, Math.round(Number(data.shootTotalShots) || nextShots))),
      shootTimerSeconds: data.shootTimerSeconds === 5 ? 5 : 3,
      retakeSeq: Math.max(0, Math.round(Number(data.retakeSeq) || 0)),
    };

    tx.set(roomRef, { ...merged, updatedAt: serverTimestamp() });
    const partnerId = role === 'host' ? nextGuestId : nextHostId;
    return { role, state: merged, partnerId };
  });
}

export async function leaveCloudRoom(roomId: string, peerId: string): Promise<void> {
  const roomRef = doc(db, 'rooms', roomId);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(roomRef);
      if (!snap.exists()) return;
      const data = snap.data() as RoomDocState;

      let nextHostId = data.hostId || '';
      let nextGuestId = data.guestId || '';

      if (nextHostId === peerId) {
        // Promote guest to host if still inside
        nextHostId = nextGuestId;
        nextGuestId = '';
      } else if (nextGuestId === peerId) {
        nextGuestId = '';
      } else {
        return;
      }

      if (!nextHostId && !nextGuestId) {
        tx.delete(roomRef);
      } else {
        tx.update(roomRef, {
          hostId: nextHostId,
          guestId: nextGuestId,
          shootStatus: 'idle',
          shootId: '',
          shootStartedAt: 0,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch {
    // Ignore transient errors during unload/cleanup
  }
}

export async function updateCloudRoomFields(
  roomId: string,
  partial: Partial<
    Pick<
      RoomDocState,
      | 'swapped'
      | 'timerSeconds'
      | 'totalShots'
      | 'templateLabel'
      | 'shootId'
      | 'shootStatus'
      | 'shootStartedAt'
      | 'shootTotalShots'
      | 'shootTimerSeconds'
      | 'retakeSeq'
    >
  >
): Promise<void> {
  const roomRef = doc(db, 'rooms', roomId);
  const safe: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (partial.swapped !== undefined) safe.swapped = Boolean(partial.swapped);
  if (partial.timerSeconds !== undefined) safe.timerSeconds = partial.timerSeconds === 5 ? 5 : 3;
  if (partial.totalShots !== undefined) safe.totalShots = Math.max(1, Math.min(12, Math.round(partial.totalShots)));
  if (partial.templateLabel !== undefined) {
    safe.templateLabel = (partial.templateLabel.trim() || 'Standard Strip').slice(0, 48);
  }
  if (partial.shootId !== undefined) safe.shootId = partial.shootId.slice(0, 32);
  if (partial.shootStatus !== undefined) safe.shootStatus = partial.shootStatus;
  if (partial.shootStartedAt !== undefined) safe.shootStartedAt = Math.max(0, Math.round(partial.shootStartedAt));
  if (partial.shootTotalShots !== undefined) {
    safe.shootTotalShots = Math.max(1, Math.min(12, Math.round(partial.shootTotalShots)));
  }
  if (partial.shootTimerSeconds !== undefined) {
    safe.shootTimerSeconds = partial.shootTimerSeconds === 5 ? 5 : 3;
  }
  if (partial.retakeSeq !== undefined) safe.retakeSeq = Math.max(0, Math.round(partial.retakeSeq));

  await updateDoc(roomRef, safe);
}

export async function sendRoomSignal(
  roomId: string,
  from: string,
  to: string,
  type: 'offer' | 'answer' | 'candidate',
  payload: RTCSessionDescriptionInit | RTCIceCandidateInit
): Promise<void> {
  const signalId = `sig-${randomHex(8)}`;
  const serialized = JSON.stringify(payload);
  if (!serialized || serialized.length > 16000) return;
  await setDoc(doc(db, 'rooms', roomId, 'signals', signalId), {
    from,
    to,
    type,
    payload: serialized,
    createdAt: serverTimestamp(),
  });
}

export async function deleteRoomSignal(roomId: string, signalId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'rooms', roomId, 'signals', signalId));
  } catch {
    // Already removed or room closed
  }
}

export async function clearRoomSignalsForPeer(roomId: string, peerId: string): Promise<void> {
  try {
    const q = query(collection(db, 'rooms', roomId, 'signals'), where('to', '==', peerId));
    const snap = await getDocs(q);
    await Promise.all(snap.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
  } catch {
    // Safe to ignore
  }
}

export async function uploadRoomFrame(
  roomId: string,
  shootId: string,
  from: string,
  shotIndex: number,
  dataUrl: string
): Promise<void> {
  if (dataUrl.length > 440_000) return;
  const frameId = `${shootId}_${from}_${shotIndex}`;
  await setDoc(doc(db, 'rooms', roomId, 'frames', frameId), {
    shootId,
    from,
    shotIndex,
    dataUrl,
    createdAt: serverTimestamp(),
  });
}

export async function deleteRoomFramesForShoot(roomId: string, shootId: string): Promise<void> {
  if (!shootId) return;
  try {
    const q = query(collection(db, 'rooms', roomId, 'frames'), where('shootId', '==', shootId));
    const snap = await getDocs(q);
    await Promise.all(snap.docs.map((d) => deleteDoc(d.ref).catch(() => {})));
  } catch {
    // Safe to ignore
  }
}

export function subscribeToCloudRoom(
  roomId: string,
  onState: (state: RoomDocState | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, 'rooms', roomId),
    (snap) => {
      onState(snap.exists() ? (snap.data() as RoomDocState) : null);
    },
    (err) => {
      onError?.(err);
    }
  );
}

export function subscribeToRoomSignals(
  roomId: string,
  myPeerId: string,
  onSignal: (signal: RoomSignalMessage) => void
): Unsubscribe {
  const q = query(collection(db, 'rooms', roomId, 'signals'), where('to', '==', myPeerId));
  return onSnapshot(
    q,
    (snap) => {
      snap.docChanges().forEach((change) => {
        if (change.type !== 'added') return;
        const data = change.doc.data();
        try {
          const parsed = JSON.parse(String(data.payload ?? '{}'));
          onSignal({
            id: change.doc.id,
            from: String(data.from ?? ''),
            to: String(data.to ?? ''),
            type:
              data.type === 'offer' || data.type === 'answer' ? data.type : 'candidate',
            payload: parsed,
          });
        } catch {
          void deleteRoomSignal(roomId, change.doc.id);
        }
      });
    },
    () => {
      // Ignore transient listener disconnect
    }
  );
}

export function subscribeToRoomFrames(
  roomId: string,
  shootId: string,
  myPeerId: string,
  onPartnerFrame: (shotIndex: number, dataUrl: string) => void
): Unsubscribe {
  const q = query(collection(db, 'rooms', roomId, 'frames'), where('shootId', '==', shootId));
  return onSnapshot(
    q,
    (snap) => {
      snap.docChanges().forEach((change) => {
        if (change.type !== 'added') return;
        const data = change.doc.data();
        if (data.from === myPeerId) return;
        const idx = Number(data.shotIndex);
        const url = typeof data.dataUrl === 'string' ? data.dataUrl : '';
        if (Number.isInteger(idx) && idx >= 0 && idx < 12 && url.startsWith('data:image/')) {
          onPartnerFrame(idx, url);
        }
      });
    },
    () => {
      // Ignore transient listener disconnect
    }
  );
}

export function buildShootId(): string {
  return `sh-${randomHex(6)}`;
}
