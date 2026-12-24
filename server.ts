import 'dotenv/config';
import crypto from 'crypto';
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
const FEEDBACK_DIR = path.resolve(__dirname, 'data');
const FEEDBACK_FILE = path.join(FEEDBACK_DIR, 'feedback.json');
const MAX_TEMPLATE_BYTES = 8_000_000;
const MAX_TEMPLATES_PER_OWNER = 40;
const MAX_FEEDBACK_ENTRIES = 200;

interface StoredFeedbackEntry {
  id: string;
  name: string;
  rating: number;
  message: string;
  mode: 'solo' | 'duo' | 'templates';
  createdAt: string;
}

function readFeedbackEntries(): StoredFeedbackEntry[] {
  if (!fs.existsSync(FEEDBACK_DIR)) {
    fs.mkdirSync(FEEDBACK_DIR, { recursive: true });
  }
  if (!fs.existsSync(FEEDBACK_FILE)) return [];
  try {
    const raw = fs.readFileSync(FEEDBACK_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeFeedbackEntries(entries: StoredFeedbackEntry[]): void {
  if (!fs.existsSync(FEEDBACK_DIR)) {
    fs.mkdirSync(FEEDBACK_DIR, { recursive: true });
  }
  const tmpFile = `${FEEDBACK_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(entries, null, 2), 'utf8');
  fs.renameSync(tmpFile, FEEDBACK_FILE);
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

function sanitizeSlots(raw: unknown): StoredTemplateSlot[] {
  if (!Array.isArray(raw)) return [];
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
  return raw.slice(0, 12).map((item, idx) => {
    const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const mode = s.mode === 'left' || s.mode === 'right' ? s.mode : 'duo';
    const x = clamp(Number(s.x) || 0, 0, 0.98);
    const y = clamp(Number(s.y) || 0, 0, 0.98);
    const w = clamp(Number(s.w) || 0.4, 0.04, 1 - x);
    const h = clamp(Number(s.h) || 0.25, 0.04, 1 - y);
    return {
      id: typeof s.id === 'string' && s.id.trim() ? s.id.trim().slice(0, 32) : `slot-${idx + 1}`,
      x: Number(x.toFixed(5)),
      y: Number(y.toFixed(5)),
      w: Number(w.toFixed(5)),
      h: Number(h.toFixed(5)),
      radius: clamp(Math.round(Number(s.radius) || 0), 0, 80),
      rotation: clamp(Number(s.rotation) || 0, -45, 45),
      mode,
      zIndex: clamp(Math.round(Number(s.zIndex) || 0), 0, 10),
      borderPad: Number(clamp(Number(s.borderPad) || 0, 0, 0.45).toFixed(3)),
    };
  });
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

function writeTemplatesIndex(records: StoredTemplateRecord[]): void {
  ensureTemplatesDir();
  const tmpFile = `${TEMPLATES_INDEX_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(records, null, 2), 'utf8');
  fs.renameSync(tmpFile, TEMPLATES_INDEX_FILE);
}

function parseTemplateDataUrl(
  val: unknown
): { buffer: Buffer; ext: 'png' | 'jpg' | 'webp' } | null {
  if (typeof val !== 'string') return null;
  const match = val.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const mimeSubtype = match[1].toLowerCase();
  const ext: 'png' | 'jpg' | 'webp' =
    mimeSubtype === 'png' ? 'png' : mimeSubtype === 'webp' ? 'webp' : 'jpg';
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length === 0 || buffer.length > MAX_TEMPLATE_BYTES) return null;
  return { buffer, ext };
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
  app.use(express.json({ limit: '14mb' }));
  const httpServer = http.createServer(app);

  const io = new Server(httpServer, {
    maxHttpBufferSize: 6_000_000,
    cors: {
      origin: true,
      credentials: true,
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

  // AI vision inspection of uploaded template outer bounds and photo placement windows
  app.post('/api/templates/analyze', async (req, res) => {
    const imageDataUrl = req.body?.imageDataUrl;
    if (typeof imageDataUrl !== 'string' || imageDataUrl.length > 12_000_000) {
      res.status(400).json({ error: 'Upload a valid PNG, JPEG, or WebP image (max 8 MB).' });
      return;
    }
    const hasTransparency = Boolean(req.body?.hasTransparency);

    try {
      const analysis = await analyzeTemplateWithGemini(imageDataUrl, hasTransparency);
      res.json(analysis);
    } catch (err) {
      console.error('Template vision analysis error:', err);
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

  // Upload & save a new converted custom template
  app.post('/api/templates', (req, res) => {
    const ownerId = sanitizeOwnerId(req.body?.ownerId);
    if (!ownerId || ownerId.length < 2) {
      res.status(400).json({ error: 'Enter a Template ID (at least 2 letters or numbers).' });
      return;
    }
    const name = String(req.body?.name ?? '').trim().slice(0, 48) || 'Custom Template';
    const parsedImage = parseTemplateDataUrl(req.body?.imageDataUrl);
    if (!parsedImage) {
      res.status(400).json({ error: 'Upload a valid PNG, JPEG, or WebP image (max 8 MB).' });
      return;
    }
    const slots = sanitizeSlots(req.body?.slots);
    if (slots.length === 0) {
      res.status(400).json({ error: 'Add at least one photo slot before saving.' });
      return;
    }
    const width = Math.max(100, Math.min(8000, Math.round(Number(req.body?.width) || 1200)));
    const height = Math.max(100, Math.min(8000, Math.round(Number(req.body?.height) || 1800)));
    const layerMode: 'overlay' | 'background' =
      req.body?.layerMode === 'overlay' ? 'overlay' : 'background';
    const hasTransparency = Boolean(req.body?.hasTransparency);

    const records = readTemplatesIndex();
    const ownerCount = records.filter((r) => r.ownerId === ownerId).length;
    if (ownerCount >= MAX_TEMPLATES_PER_OWNER) {
      res.status(400).json({
        error: `This Template ID already has ${MAX_TEMPLATES_PER_OWNER} saved templates. Delete one first.`,
      });
      return;
    }

    const templateId = `tpl-${crypto.randomBytes(5).toString('hex')}`;
    const now = new Date().toISOString();
    const ownerDir = path.resolve(TEMPLATES_DIR, ownerId);
    if (!ownerDir.startsWith(TEMPLATES_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid Template ID.' });
      return;
    }
    fs.mkdirSync(ownerDir, { recursive: true });
    const filePath = resolveTemplateImagePath(ownerId, templateId, parsedImage.ext);
    fs.writeFileSync(filePath, parsedImage.buffer);

    const record: StoredTemplateRecord = {
      id: templateId,
      ownerId,
      name,
      ext: parsedImage.ext,
      width,
      height,
      layerMode,
      hasTransparency,
      slots,
      createdAt: now,
      updatedAt: now,
    };

    records.push(record);
    writeTemplatesIndex(records);
    res.status(201).json({ template: toPublicTemplate(record) });
  });

  // Update metadata / slot layout / optional updated cutout image
  app.patch('/api/templates/:ownerId/:templateId', (req, res) => {
    const ownerId = sanitizeOwnerId(req.params.ownerId);
    const templateId = sanitizeTemplateId(req.params.templateId);
    if (!ownerId || !templateId) {
      res.status(400).json({ error: 'Invalid template identifier.' });
      return;
    }

    const records = readTemplatesIndex();
    const idx = records.findIndex((r) => r.ownerId === ownerId && r.id === templateId);
    if (idx === -1) {
      res.status(404).json({ error: 'Template not found for this ID.' });
      return;
    }

    const current = records[idx];
    const nextName =
      typeof req.body?.name === 'string' && req.body.name.trim()
        ? req.body.name.trim().slice(0, 48)
        : current.name;
    const nextSlots = req.body?.slots ? sanitizeSlots(req.body.slots) : current.slots;
    if (nextSlots.length === 0) {
      res.status(400).json({ error: 'A template must keep at least one photo slot.' });
      return;
    }
    const nextLayerMode: 'overlay' | 'background' =
      req.body?.layerMode === 'overlay' || req.body?.layerMode === 'background'
        ? req.body.layerMode
        : current.layerMode;
    let nextExt = current.ext;
    let nextTransparency =
      typeof req.body?.hasTransparency === 'boolean'
        ? req.body.hasTransparency
        : current.hasTransparency;

    if (req.body?.imageDataUrl) {
      const parsedImage = parseTemplateDataUrl(req.body.imageDataUrl);
      if (!parsedImage) {
        res.status(400).json({ error: 'Updated image must be PNG, JPEG, or WebP (max 8 MB).' });
        return;
      }
      const oldPath = resolveTemplateImagePath(ownerId, templateId, current.ext);
      const newPath = resolveTemplateImagePath(ownerId, templateId, parsedImage.ext);
      fs.writeFileSync(newPath, parsedImage.buffer);
      if (oldPath !== newPath && fs.existsSync(oldPath)) {
        fs.unlinkSync(oldPath);
      }
      nextExt = parsedImage.ext;
    }

    const updated: StoredTemplateRecord = {
      ...current,
      name: nextName,
      ext: nextExt,
      layerMode: nextLayerMode,
      hasTransparency: nextTransparency,
      slots: nextSlots,
      updatedAt: new Date().toISOString(),
    };
    records[idx] = updated;
    writeTemplatesIndex(records);
    res.json({ template: toPublicTemplate(updated) });
  });

  // Delete a custom template
  app.delete('/api/templates/:ownerId/:templateId', (req, res) => {
    const ownerId = sanitizeOwnerId(req.params.ownerId);
    const templateId = sanitizeTemplateId(req.params.templateId);
    if (!ownerId || !templateId) {
      res.status(400).json({ error: 'Invalid template identifier.' });
      return;
    }

    const records = readTemplatesIndex();
    const target = records.find((r) => r.ownerId === ownerId && r.id === templateId);
    if (!target) {
      res.status(404).json({ error: 'Template not found.' });
      return;
    }

    try {
      const filePath = resolveTemplateImagePath(ownerId, templateId, target.ext);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Proceed removing metadata even if file already missing
    }

    writeTemplatesIndex(records.filter((r) => !(r.ownerId === ownerId && r.id === templateId)));
    res.json({ ok: true });
  });

  // List persisted user feedback entries (newest first)
  app.get('/api/feedback', (_req, res) => {
    const entries = readFeedbackEntries().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ feedback: entries });
  });

  // Save a new user feedback submission
  app.post('/api/feedback', (req, res) => {
    const name = String(req.body?.name ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40);
    const message = String(req.body?.message ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 280);
    const rawRating = Number(req.body?.rating);
    const rating = Number.isFinite(rawRating) ? Math.round(rawRating) : 0;
    const rawMode = String(req.body?.mode ?? '').trim().toLowerCase();
    const mode: 'solo' | 'duo' | 'templates' =
      rawMode === 'solo' ? 'solo' : rawMode === 'templates' ? 'templates' : 'duo';

    if (name.length < 2) {
      res.status(400).json({ error: 'Enter your name (at least 2 characters).' });
      return;
    }
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'Select a star rating from 1 to 5.' });
      return;
    }
    if (message.length < 4) {
      res.status(400).json({ error: 'Write a short note (at least 4 characters).' });
      return;
    }

    const entry: StoredFeedbackEntry = {
      id: `fb-${crypto.randomBytes(6).toString('hex')}`,
      name,
      rating,
      message,
      mode,
      createdAt: new Date().toISOString(),
    };

    const existing = readFeedbackEntries();
    const next = [entry, ...existing].slice(0, MAX_FEEDBACK_ENTRIES);
    writeFeedbackEntries(next);
    res.status(201).json({ entry });
  });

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
