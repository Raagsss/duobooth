import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { analyzeTemplateWithGemini } from './src/server/templateAnalyzer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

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
async function verifyAdminBearerToken(
  req: express.Request
): Promise<{ ok: boolean; status: number; error?: string }> {
  if (!FIREBASE_IDS) {
    return { ok: false, status: 503, error: 'Authentication service is not configured.' };
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Sign in with the admin Google account to continue.' };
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
    return { ok: false, status: 403, error: 'Only the site admin can access this endpoint.' };
  } catch {
    return { ok: false, status: 503, error: 'Unable to verify permissions right now. Please try again.' };
  }
}

// Bounded per-IP sliding-window rate limiter
interface RateBucketConfig {
  windowMs: number;
  maxRequests: number;
  buckets: Map<string, number[]>;
}

const ANALYZE_LIMITER: RateBucketConfig = {
  windowMs: 5 * 60 * 1000,
  maxRequests: 15,
  buckets: new Map(),
};

const READ_LIMITER: RateBucketConfig = {
  windowMs: 60 * 1000,
  maxRequests: 60,
  buckets: new Map(),
};

const MAX_BUCKETS = 2000;

function isRateLimited(limiter: RateBucketConfig, key: string): boolean {
  const now = Date.now();
  if (limiter.buckets.size > MAX_BUCKETS) {
    for (const [bucketKey, timestamps] of limiter.buckets) {
      const fresh = timestamps.filter((ts) => now - ts < limiter.windowMs);
      if (fresh.length === 0) {
        limiter.buckets.delete(bucketKey);
      } else {
        limiter.buckets.set(bucketKey, fresh);
      }
    }
  }
  const hits = (limiter.buckets.get(key) ?? []).filter((ts) => now - ts < limiter.windowMs);
  if (hits.length >= limiter.maxRequests) {
    limiter.buckets.set(key, hits);
    return true;
  }
  hits.push(now);
  limiter.buckets.set(key, hits);
  return false;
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

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self' https://apis.google.com https://accounts.google.com https://www.gstatic.com https://*.firebaseapp.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https://*.googleusercontent.com",
  "media-src 'self' blob: mediastream:",
  "worker-src 'self' blob:",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.firebaseapp.com https://accounts.google.com https://apis.google.com https://www.gstatic.com https://*.googleusercontent.com wss://*.firebaseio.com",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

async function startServer() {
  ensureTemplatesDir();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', PROD_CSP);
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  const httpServer = http.createServer(app);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Admin-only AI vision inspection of uploaded template outer bounds and photo placement windows
  app.post('/api/templates/analyze', express.json({ limit: '14mb' }), async (req, res) => {
    const rateKey = req.ip || 'unknown';
    if (isRateLimited(ANALYZE_LIMITER, rateKey)) {
      res.status(429).json({ error: 'Too many analysis requests. Please wait a few minutes and try again.' });
      return;
    }

    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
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

  // Admin-only read access to pre-cloud local templates for one-click migration into Firestore
  app.get('/api/templates', async (req, res) => {
    const rateKey = req.ip || 'unknown';
    if (isRateLimited(READ_LIMITER, rateKey)) {
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
      return;
    }

    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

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

  // Admin-only local template image fetch for migration
  app.get('/api/templates/:ownerId/:templateId/image', async (req, res) => {
    const rateKey = req.ip || 'unknown';
    if (isRateLimited(READ_LIMITER, rateKey)) {
      res.status(429).end();
      return;
    }

    const authCheck = await verifyAdminBearerToken(req);
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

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
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.sendFile(filePath);
    } catch {
      res.status(400).end();
    }
  });

  // Note: Duo Booth room signaling runs over serverless Firestore rooms (src/lib/roomSync.ts),
  // so legacy unauthenticated Socket.IO relay handlers and disk write routes have been retired.

  if (isProduction) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath, { dotfiles: 'deny' }));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Not found.' });
        return;
      }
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
