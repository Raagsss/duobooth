import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import type { Socket } from 'socket.io';
import { analyzeTemplateWithGemini } from './src/server/templateAnalyzer.ts';

interface RoomUser {
  id: string;
  role: 'host' | 'guest';
}

interface RoomState {
  users: RoomUser[];
  swapped: boolean;
  timerSeconds: 3 | 5;
  totalShots: number;
  templateLabel: string;
  shooting: boolean;
  timerHandle: ReturnType<typeof setTimeout> | null;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

function sanitizeRoomId(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24);
}

function isValidImageDataUrl(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  if (val.length > 5_000_000) return false;
  return val.startsWith('data:image/jpeg;base64,') || val.startsWith('data:image/png;base64,');
}

const TEMPLATES_DIR = path.resolve(__dirname, 'data', 'templates');
const TEMPLATES_INDEX_FILE = path.join(TEMPLATES_DIR, 'index.json');
const FIREBASE_CONFIG_FILE = path.resolve(__dirname, 'firebase-applet-config.json');

interface FirebaseProjectIds {
  projectId: string;
  firestoreDatabaseId: string;
}

function loadFirebaseProjectIds(): FirebaseProjectIds | null {
  try {
    const raw = fs.readFileSync(FIREBASE_CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const projectId = typeof parsed.projectId === 'string' ? parsed.projectId.trim() : '';
    const firestoreDatabaseId =
      typeof parsed.firestoreDatabaseId === 'string' && parsed.firestoreDatabaseId.trim()
        ? parsed.firestoreDatabaseId.trim()
        : '(default)';
    if (!projectId) return null;
    return { projectId, firestoreDatabaseId };
  } catch {
    return null;
  }
}

const FIREBASE_IDS = loadFirebaseProjectIds();

// Verify the caller holds a valid Firebase ID token that satisfies the Firestore isAdmin() rule
async function verifyAdminBearerToken(req: express.Request): Promise<{ ok: boolean; status: number; error?: string }> {
  if (!FIREBASE_IDS) {
    return { ok: false, status: 503, error: 'Authentication service is not configured.' };
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Sign in with the admin Google account to analyze templates.' };
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096 || !/^[A-Za-z0-9._-]+$/.test(idToken)) {
    return { ok: false, status: 401, error: 'Invalid authentication token.' };
  }

  const checkUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_IDS.projectId
  )}/databases/${encodeURIComponent(FIREBASE_IDS.firestoreDatabaseId)}/documents/admins?pageSize=1`;

  try {
    const resp = await fetch(checkUrl, {
      method: 'GET',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (resp.ok) return { ok: true, status: 200 };
    if (resp.status === 401) {
      return { ok: false, status: 401, error: 'Your session expired. Sign in again to continue.' };
    }
    return { ok: false, status: 403, error: 'Only the site admin can use template analysis.' };
  } catch {
    return { ok: false, status: 503, error: 'Unable to verify permissions right now. Please try again.' };
  }
}

// Lightweight per-key sliding window rate limiter for the vision API route
const ANALYZE_WINDOW_MS = 5 * 60 * 1000;
const ANALYZE_MAX_REQUESTS = 15;
const analyzeBuckets = new Map<string, number[]>();

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const hits = (analyzeBuckets.get(key) ?? []).filter((ts) => now - ts < ANALYZE_WINDOW_MS);
  if (hits.length >= ANALYZE_MAX_REQUESTS) {
    analyzeBuckets.set(key, hits);
    return true;
  }
  hits.push(now);
  analyzeBuckets.set(key, hits);
  return false;
}

function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // Same-origin / non-browser clients without Origin header
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') return true;
    const configuredUrl = process.env.APP_URL;
    if (configuredUrl) {
      try {
        if (new URL(configuredUrl).origin === parsed.origin) return true;
      } catch {
        // Ignore malformed APP_URL
      }
    }
    if (host.endsWith('.run.app') && parsed.protocol === 'https:') return true;
    return false;
  } catch {
    return false;
  }
}

interface StoredTemplateSlot {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
  rotation: number;
  mode: 'duo' | 'left' | 'right';
  zIndex?: number;
  borderPad?: number;
}

interface StoredTemplateRecord {
  id: string;
  ownerId: string;
  name: string;
  ext: 'png' | 'jpg' | 'webp';
  width: number;
  height: number;
  layerMode: 'overlay' | 'background';
  hasTransparency: boolean;
  slots: StoredTemplateSlot[];
  createdAt: string;
  updatedAt: string;
}

function ensureTemplatesDir(): void {
  if (!fs.existsSync(TEMPLATES_DIR)) {
    fs.mkdirSync(TEMPLATES_DIR, { recursive: true });
  }
}

function sanitizeOwnerId(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 32);
}

function sanitizeTemplateId(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 48);
}

function readTemplatesIndex(): StoredTemplateRecord[] {
  ensureTemplatesDir();
  if (!fs.existsSync(TEMPLATES_INDEX_FILE)) return [];
  try {
    const raw = fs.readFileSync(TEMPLATES_INDEX_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function toPublicTemplate(rec: StoredTemplateRecord) {
  return {
    id: rec.id,
    ownerId: rec.ownerId,
    name: rec.name,
    width: rec.width,
    height: rec.height,
    layerMode: rec.layerMode,
    hasTransparency: rec.hasTransparency,
    slots: rec.slots,
    imageUrl: `/api/templates/${encodeURIComponent(rec.ownerId)}/${encodeURIComponent(rec.id)}/image?v=${encodeURIComponent(rec.updatedAt)}`,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

function resolveTemplateImagePath(ownerId: string, templateId: string, ext: string): string {
  const safeOwnerDir = path.resolve(TEMPLATES_DIR, ownerId);
  if (!safeOwnerDir.startsWith(TEMPLATES_DIR + path.sep)) {
    throw new Error('Invalid owner path');
  }
  const safeFile = path.resolve(safeOwnerDir, `${templateId}.${ext}`);
  if (!safeFile.startsWith(safeOwnerDir + path.sep)) {
    throw new Error('Invalid template path');
  }
  return safeFile;
}

async function startServer() {
  ensureTemplatesDir();
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '14mb' }));
  const httpServer = http.createServer(app);

  const io = new Server(httpServer, {
    maxHttpBufferSize: 6_000_000,
    cors: {
      origin: (origin, callback) => {
        if (isAllowedOrigin(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Origin not allowed'));
        }
      },
    },
  });

  // In-memory room tracking (no database, zero saved photos)
  const rooms = new Map<string, RoomState>();

  function getRoom(roomId: string): RoomState {
    let existing = rooms.get(roomId);
    if (!existing) {
      existing = {
        users: [],
        swapped: false,
        timerSeconds: 3,
        totalShots: 4,
        templateLabel: 'Standard Strip',
        shooting: false,
        timerHandle: null,
      };
      rooms.set(roomId, existing);
    }
    return existing;
  }

  function clearShootTimer(room: RoomState | undefined): void {
    if (!room) return;
    if (room.timerHandle) {
      clearTimeout(room.timerHandle);
      room.timerHandle = null;
    }
    room.shooting = false;
  }

  function removeSocketFromRoom(socket: Socket, roomId: string | null): void {
    if (!roomId) return;
    socket.leave(roomId);

    const room = rooms.get(roomId);
    if (!room) return;

    const wasMember = room.users.some((u) => u.id === socket.id);
    if (!wasMember) return;

    clearShootTimer(room);
    room.users = room.users.filter((u) => u.id !== socket.id);

    if (room.users.length === 0) {
      rooms.delete(roomId);
    } else {
      room.users[0].role = 'host';
      io.to(roomId).emit('peer-left', {
        promotedRole: 'host',
        peerCount: room.users.length,
      });
    }
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Admin-only AI vision inspection of uploaded template outer bounds and photo placement windows
  app.post('/api/templates/analyze', async (req, res) => {
    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

    const rateKey = req.ip || 'unknown';
    if (isRateLimited(rateKey)) {
      res.status(429).json({ error: 'Too many analysis requests. Please wait a few minutes and try again.' });
      return;
    }

    const imageDataUrl = req.body?.imageDataUrl;
    if (
      typeof imageDataUrl !== 'string' ||
      imageDataUrl.length > 12_000_000 ||
      !/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/.test(imageDataUrl)
    ) {
      res.status(400).json({ error: 'Upload a valid PNG, JPEG, or WebP image (max 8 MB).' });
      return;
    }
    const hasTransparency = Boolean(req.body?.hasTransparency);

    try {
      const analysis = await analyzeTemplateWithGemini(imageDataUrl, hasTransparency);
      res.json(analysis);
    } catch (err) {
      console.error('Template vision analysis error:', err instanceof Error ? err.message : 'Unknown error');
      const message =
        err instanceof Error
          ? err.message
          : 'Could not analyze template boundaries. Please try again.';
      res.status(502).json({ error: message });
    }
  });

  // List uploaded templates — pass ?scope=all (or omit ownerId) to return all templates available to users
  app.get('/api/templates', (req, res) => {
    const scope = String(req.query.scope ?? '').trim().toLowerCase();
    const ownerId = sanitizeOwnerId(req.query.ownerId);
    const allRecords = readTemplatesIndex().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (scope === 'all' || !ownerId) {
      res.json({ ownerId: ownerId || null, templates: allRecords.map(toPublicTemplate) });
      return;
    }
    const records = allRecords.filter((r) => r.ownerId === ownerId);
    res.json({ ownerId, templates: records.map(toPublicTemplate) });
  });

  // Serve stored template image file
  app.get('/api/templates/:ownerId/:templateId/image', (req, res) => {
    const ownerId = sanitizeOwnerId(req.params.ownerId);
    const templateId = sanitizeTemplateId(req.params.templateId);
    if (!ownerId || !templateId) {
      res.status(400).end();
      return;
    }
    const record = readTemplatesIndex().find(
      (r) => r.ownerId === ownerId && r.id === templateId
    );
    if (!record) {
      res.status(404).end();
      return;
    }
    try {
      const filePath = resolveTemplateImagePath(ownerId, templateId, record.ext);
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      const mime =
        record.ext === 'png'
          ? 'image/png'
          : record.ext === 'webp'
            ? 'image/webp'
            : 'image/jpeg';
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.sendFile(filePath);
    } catch {
      res.status(400).end();
    }
  });

  // Legacy local-disk write/feedback endpoints were retired when templates and feedback moved to Firestore.
  // Read-only GET /api/templates and image routes remain only for one-click admin migration of pre-cloud templates.

  io.on('connection', (socket) => {
    let currentRoomId: string | null = null;

    socket.on('join-room', (rawRoomId: unknown) => {
      const roomId = sanitizeRoomId(rawRoomId);
      if (!roomId) {
        socket.emit('room-error', { message: 'Enter a valid room code to join.' });
        return;
      }

      if (currentRoomId && currentRoomId !== roomId) {
        removeSocketFromRoom(socket, currentRoomId);
        currentRoomId = null;
      }

      const room = getRoom(roomId);
      const alreadyInRoom = room.users.find((u) => u.id === socket.id);

      if (!alreadyInRoom && room.users.length >= 2) {
        socket.emit('room-full', { roomId });
        return;
      }

      currentRoomId = roomId;
      socket.join(roomId);

      let role: 'host' | 'guest';
      if (alreadyInRoom) {
        role = alreadyInRoom.role;
      } else {
        role = room.users.length === 0 ? 'host' : 'guest';
        room.users.push({ id: socket.id, role });
      }

      socket.emit('room-joined', {
        roomId,
        role,
        peerCount: room.users.length,
        swapped: room.swapped,
        timerSeconds: room.timerSeconds,
        totalShots: room.totalShots,
        templateLabel: room.templateLabel,
      });

      if (room.users.length === 2) {
        const hostUser = room.users.find((u) => u.id !== socket.id);
        if (hostUser) {
          io.to(hostUser.id).emit('peer-ready', { initiator: true });
          socket.emit('peer-ready', { initiator: false });
        }
      }
    });

    socket.on('leave-room', () => {
      removeSocketFromRoom(socket, currentRoomId);
      currentRoomId = null;
    });

    // WebRTC signaling relay (offer / answer / ice candidate)
    socket.on('signal', (payload: unknown) => {
      if (!currentRoomId || !payload || typeof payload !== 'object') return;
      socket.to(currentRoomId).emit('signal', payload);
    });

    // Sync left/right side swap
    socket.on('sync-swap', (rawSwapped: unknown) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      if (!room || room.shooting) return;
      room.swapped = Boolean(rawSwapped);
      io.to(currentRoomId).emit('sync-swap', room.swapped);
    });

    // Sync countdown duration (3s or 5s)
    socket.on('sync-timer', (rawSeconds: unknown) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      if (!room || room.shooting) return;
      const nextTimer: 3 | 5 = Number(rawSeconds) === 5 ? 5 : 3;
      room.timerSeconds = nextTimer;
      io.to(currentRoomId).emit('sync-timer', nextTimer);
    });

    // Sync selected template's required photo count across both partners
    socket.on('sync-shots', (payload?: { totalShots?: unknown; label?: unknown }) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      if (!room || room.shooting) return;
      const rawCount = Math.round(Number(payload?.totalShots) || 4);
      room.totalShots = Math.max(1, Math.min(12, rawCount));
      if (typeof payload?.label === 'string' && payload.label.trim()) {
        room.templateLabel = payload.label.trim().slice(0, 32);
      }
      io.to(currentRoomId).emit('sync-shots', {
        totalShots: room.totalShots,
        templateLabel: room.templateLabel,
      });
    });

    // Server-authoritative synchronized countdown loop matching template slot count
    socket.on('start-shoot', (payload?: { timerSeconds?: number; totalShots?: number }) => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      if (!room || room.shooting || room.users.length < 2) return;

      const requestedShots = Number(payload?.totalShots ?? room.totalShots);
      const totalShots = Math.max(1, Math.min(12, Math.round(requestedShots || 4)));
      const requested = payload?.timerSeconds ?? room.timerSeconds;
      const countdownStart: 3 | 5 = Number(requested) === 5 ? 5 : 3;
      room.timerSeconds = countdownStart;
      room.totalShots = totalShots;
      room.shooting = true;

      io.to(currentRoomId).emit('shoot-started', {
        totalShots,
        timerSeconds: countdownStart,
      });

      let shotIndex = 0;

      const runShot = () => {
        if (!currentRoomId || !rooms.has(currentRoomId) || !room.shooting) return;
        let secondsLeft = countdownStart;

        const tick = () => {
          if (!currentRoomId || !rooms.has(currentRoomId) || !room.shooting) return;

          if (secondsLeft > 0) {
            io.to(currentRoomId).emit('shot-countdown', {
              shotIndex,
              totalShots,
              secondsLeft,
            });
            secondsLeft -= 1;
            room.timerHandle = setTimeout(tick, 1000);
          } else {
            io.to(currentRoomId).emit('shot-snap', { shotIndex, totalShots });
            shotIndex += 1;

            if (shotIndex < totalShots) {
              room.timerHandle = setTimeout(runShot, 1300);
            } else {
              room.shooting = false;
              room.timerHandle = setTimeout(() => {
                if (currentRoomId && rooms.has(currentRoomId)) {
                  io.to(currentRoomId).emit('shoot-complete', { totalShots });
                }
              }, 600);
            }
          }
        };

        tick();
      };

      runShot();
    });

    // Relay crisp captured local half-frame directly to partner (no storage)
    socket.on('photo-frame', (payload: { shotIndex?: unknown; dataUrl?: unknown }) => {
      if (!currentRoomId || !payload) return;
      const shotIndex = Number(payload.shotIndex);
      if (!Number.isInteger(shotIndex) || shotIndex < 0 || shotIndex >= 12) return;
      if (!isValidImageDataUrl(payload.dataUrl)) return;

      socket.to(currentRoomId).emit('partner-frame', {
        shotIndex,
        dataUrl: payload.dataUrl,
      });
    });

    // Sync returning to live booth for retake
    socket.on('retake-session', () => {
      if (!currentRoomId) return;
      const room = rooms.get(currentRoomId);
      clearShootTimer(room);
      io.to(currentRoomId).emit('retake-session');
    });

    socket.on('disconnect', () => {
      removeSocketFromRoom(socket, currentRoomId);
      currentRoomId = null;
    });
  });

  if (isProduction) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Duo Booth server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
