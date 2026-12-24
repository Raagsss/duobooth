import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type {
  CustomTemplate,
  CustomTemplateSlot,
  FeedbackEntry,
  FeedbackMode,
  TemplateAudience,
  TemplateLayerMode,
} from '../types/booth';
import { OperationType, auth, db, handleFirestoreError, isQuotaExceededError } from './firebase';
import { deleteCacheRecord, readCacheRecord, writeCacheRecord } from './localCache';

const MAX_CHUNK_CHARS = 220_000;
const MAX_CHUNKS = 8; // ~1.76M base64 chars (~1.3MB binary) max per template image
const MAX_TEMPLATE_DOCS = 25;
const MAX_FEEDBACK_DOCS = 25;

const TEMPLATES_CACHE_KEY = 'templates:list';
const TEMPLATES_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FEEDBACK_CACHE_KEY = 'feedback:list';
const FEEDBACK_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes

// In-memory cache keyed by `${templateId}:${updatedAt}` so switching views never re-downloads image chunks
const imageCache = new Map<string, string>();

function imageCacheStorageKey(cacheKey: string): string {
  return `tplimg:${cacheKey}`;
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${hex}`;
}

function sanitizeOwnerId(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 48);
  return clean.length >= 2 ? clean : 'admin';
}

function sanitizeSlots(raw: CustomTemplateSlot[]): CustomTemplateSlot[] {
  const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
  return raw.slice(0, 12).map((s, idx) => {
    const mode = s.mode === 'left' || s.mode === 'right' ? s.mode : 'duo';
    const x = clamp(Number(s.x) || 0, 0, 0.98);
    const y = clamp(Number(s.y) || 0, 0, 0.98);
    const w = clamp(Number(s.w) || 0.4, 0.04, 1 - x);
    const h = clamp(Number(s.h) || 0.25, 0.04, 1 - y);
    const cleanId = String(s.id || `slot-${idx + 1}`)
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 32);
    return {
      id: cleanId || `slot-${idx + 1}`,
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

function timestampToIso(val: unknown): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'string' && val) return val;
  return new Date().toISOString();
}

function parseDataUrlParts(dataUrl: string): { mime: 'image/png' | 'image/jpeg' | 'image/webp'; base64: string } {
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i);
  if (!match) {
    throw new Error('Template image must be a valid PNG, JPEG, or WebP data URL.');
  }
  const mime = match[1].toLowerCase() as 'image/png' | 'image/jpeg' | 'image/webp';
  return { mime, base64: match[2] };
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode template image.'));
    img.src = src;
  });
}

// Optimize large uploads so they store quickly and stay comfortably within MAX_CHUNKS
async function optimizeTemplateImage(
  sourceDataUrl: string,
  hasTransparency: boolean
): Promise<{ dataUrl: string; mime: 'image/png' | 'image/jpeg' | 'image/webp'; width: number; height: number }> {
  const maxAllowedChars = MAX_CHUNK_CHARS * MAX_CHUNKS;

  // If already compact and valid format, keep untouched to preserve exact pixel sharpness
  if (sourceDataUrl.startsWith('data:image/')) {
    const match = sourceDataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,/i);
    if (match && sourceDataUrl.length <= maxAllowedChars) {
      const img = await loadHtmlImage(sourceDataUrl);
      return {
        dataUrl: sourceDataUrl,
        mime: match[1].toLowerCase() as 'image/png' | 'image/jpeg' | 'image/webp',
        width: img.naturalWidth || img.width || 1200,
        height: img.naturalHeight || img.height || 1800,
      };
    }
  }

  const img = await loadHtmlImage(sourceDataUrl);
  const origW = img.naturalWidth || img.width || 1200;
  const origH = img.naturalHeight || img.height || 1800;

  const scales = [1, 0.85, 0.7, 0.55, 0.45];
  for (const scale of scales) {
    const w = Math.max(120, Math.round(origW * scale));
    const h = Math.max(120, Math.round(origH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable for image compression.');
    ctx.drawImage(img, 0, 0, w, h);

    if (hasTransparency) {
      const webpAlpha = canvas.toDataURL('image/webp', 0.9);
      if (webpAlpha.startsWith('data:image/webp') && webpAlpha.length <= maxAllowedChars) {
        return { dataUrl: webpAlpha, mime: 'image/webp', width: w, height: h };
      }
      const pngUrl = canvas.toDataURL('image/png');
      if (pngUrl.length <= maxAllowedChars) {
        return { dataUrl: pngUrl, mime: 'image/png', width: w, height: h };
      }
    } else {
      const jpgUrl = canvas.toDataURL('image/jpeg', 0.88);
      if (jpgUrl.length <= maxAllowedChars) {
        return { dataUrl: jpgUrl, mime: 'image/jpeg', width: w, height: h };
      }
    }
  }

  throw new Error('This template image is too large for cloud storage. Try a smaller PNG, JPEG, or WebP file.');
}

function splitBase64IntoChunks(base64: string): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < base64.length; i += MAX_CHUNK_CHARS) {
    chunks.push(base64.slice(i, i + MAX_CHUNK_CHARS));
  }
  if (chunks.length === 0 || chunks.length > MAX_CHUNKS) {
    throw new Error('Template image exceeds maximum allowed cloud size.');
  }
  return chunks;
}

async function fetchImageDataUrlFromChunks(
  templateId: string,
  mime: string,
  cacheKey: string
): Promise<string> {
  const cached = imageCache.get(cacheKey);
  if (cached) return cached;

  const stored = await readCacheRecord<string>(imageCacheStorageKey(cacheKey));
  if (stored?.value) {
    imageCache.set(cacheKey, stored.value);
    return stored.value;
  }

  const chunksPath = `templates/${templateId}/imageChunks`;
  try {
    const q = query(
      collection(db, chunksPath),
      where('index', '>=', 0),
      limit(MAX_CHUNKS + 2)
    );
    const snap = await getDocs(q);
    const ordered = snap.docs
      .map((d) => ({
        index: Number(d.data().index) || 0,
        data: String(d.data().data ?? ''),
      }))
      .sort((a, b) => a.index - b.index);
    const combined = ordered.map((c) => c.data).join('');
    const dataUrl = `data:${mime};base64,${combined}`;
    imageCache.set(cacheKey, dataUrl);
    await writeCacheRecord(imageCacheStorageKey(cacheKey), dataUrl);
    return dataUrl;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, chunksPath);
  }
}

export async function fetchCloudTemplates(options?: { forceRefresh?: boolean }): Promise<CustomTemplate[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const cachedList = await readCacheRecord<CustomTemplate[]>(TEMPLATES_CACHE_KEY);

  if (
    !forceRefresh &&
    cachedList &&
    Date.now() - cachedList.savedAt < TEMPLATES_CACHE_TTL_MS
  ) {
    cachedList.value.forEach((tpl) => {
      if (tpl.imageUrl) {
        imageCache.set(`${tpl.id}:${tpl.updatedAt}`, tpl.imageUrl);
      }
    });
    return cachedList.value;
  }

  const path = 'templates';
  try {
    const q = query(
      collection(db, path),
      where('chunkCount', '>=', 1),
      limit(MAX_TEMPLATE_DOCS)
    );
    const snap = await getDocs(q);

    const rawRecords = snap.docs.map((d) => {
      const data = d.data();
      const updatedAt = timestampToIso(data.updatedAt);
      const createdAt = timestampToIso(data.createdAt);
      return {
        id: d.id,
        ownerId: String(data.ownerId ?? 'admin'),
        name: String(data.name ?? 'Custom Template'),
        width: Number(data.width) || 1200,
        height: Number(data.height) || 1800,
        layerMode: (data.layerMode === 'overlay' ? 'overlay' : 'background') as TemplateLayerMode,
        audience: (data.audience === 'solo' || data.audience === 'duo'
          ? data.audience
          : 'both') as TemplateAudience,
        hasTransparency: Boolean(data.hasTransparency),
        imageMime: String(data.imageMime ?? 'image/png'),
        slots: Array.isArray(data.slots) ? (data.slots as CustomTemplateSlot[]) : [],
        createdAt,
        updatedAt,
      };
    });

    rawRecords.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const results = await Promise.all(
      rawRecords.map(async (rec) => {
        const cacheKey = `${rec.id}:${rec.updatedAt}`;
        const imageUrl = await fetchImageDataUrlFromChunks(rec.id, rec.imageMime, cacheKey);
        return {
          id: rec.id,
          ownerId: rec.ownerId,
          name: rec.name,
          width: rec.width,
          height: rec.height,
          layerMode: rec.layerMode,
          audience: rec.audience,
          hasTransparency: rec.hasTransparency,
          slots: rec.slots,
          imageUrl,
          createdAt: rec.createdAt,
          updatedAt: rec.updatedAt,
        } satisfies CustomTemplate;
      })
    );

    await writeCacheRecord(TEMPLATES_CACHE_KEY, results);
    return results;
  } catch (err) {
    // On quota exhaustion or offline blips, serve any previously cached templates cleanly
    if (cachedList && cachedList.value.length > 0) {
      return cachedList.value;
    }
    if (isQuotaExceededError(err)) {
      throw new Error(
        'Today’s free database read limit has been reached. It resets automatically at midnight Pacific.'
      );
    }
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export interface CreateTemplatePayload {
  ownerId: string;
  name: string;
  width: number;
  height: number;
  layerMode: TemplateLayerMode;
  audience: TemplateAudience;
  hasTransparency: boolean;
  slots: CustomTemplateSlot[];
  imageDataUrl: string;
  preferredId?: string;
}

export async function createCloudTemplate(payload: CreateTemplatePayload): Promise<CustomTemplate> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with the admin Google account to save templates.');

  const optimized = await optimizeTemplateImage(payload.imageDataUrl, payload.hasTransparency);
  const { mime, base64 } = parseDataUrlParts(optimized.dataUrl);
  const chunks = splitBase64IntoChunks(base64);
  const cleanSlots = sanitizeSlots(payload.slots);
  if (cleanSlots.length === 0) throw new Error('Add at least one photo slot before saving.');

  const cleanPreferred = payload.preferredId
    ? payload.preferredId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
    : '';
  const templateId = cleanPreferred || randomId('tpl');
  const cleanOwnerId = sanitizeOwnerId(payload.ownerId);
  const cleanName = payload.name.trim().slice(0, 48) || 'Custom Template';
  const cleanAudience: TemplateAudience =
    payload.audience === 'solo' || payload.audience === 'duo' ? payload.audience : 'both';
  const width = Math.max(100, Math.min(8000, Math.round(payload.width || optimized.width)));
  const height = Math.max(100, Math.min(8000, Math.round(payload.height || optimized.height)));

  const path = `templates/${templateId}`;
  try {
    const batch = writeBatch(db);
    const tplRef = doc(db, 'templates', templateId);

    batch.set(tplRef, {
      name: cleanName,
      ownerId: cleanOwnerId,
      ownerUid: user.uid,
      width,
      height,
      layerMode: payload.layerMode,
      audience: cleanAudience,
      hasTransparency: payload.hasTransparency,
      imageMime: mime,
      chunkCount: chunks.length,
      slots: cleanSlots,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    chunks.forEach((data, index) => {
      const chunkRef = doc(db, 'templates', templateId, 'imageChunks', String(index));
      batch.set(chunkRef, {
        index,
        data,
        ownerUid: user.uid,
        createdAt: serverTimestamp(),
      });
    });

    await batch.commit();

    const nowIso = new Date().toISOString();
    const created: CustomTemplate = {
      id: templateId,
      ownerId: cleanOwnerId,
      name: cleanName,
      width,
      height,
      layerMode: payload.layerMode,
      audience: cleanAudience,
      hasTransparency: payload.hasTransparency,
      slots: cleanSlots,
      imageUrl: optimized.dataUrl,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const newKey = `${templateId}:${nowIso}`;
    imageCache.set(newKey, optimized.dataUrl);
    await writeCacheRecord(imageCacheStorageKey(newKey), optimized.dataUrl);
    const prevList = await readCacheRecord<CustomTemplate[]>(TEMPLATES_CACHE_KEY);
    const nextList = [created, ...(prevList?.value ?? []).filter((t) => t.id !== templateId)];
    await writeCacheRecord(TEMPLATES_CACHE_KEY, nextList);

    return created;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export interface UpdateTemplatePayload {
  id: string;
  ownerId: string;
  name: string;
  width: number;
  height: number;
  layerMode: TemplateLayerMode;
  audience: TemplateAudience;
  hasTransparency: boolean;
  slots: CustomTemplateSlot[];
  imageDataUrl?: string;
}

export async function updateCloudTemplate(
  existing: CustomTemplate,
  payload: UpdateTemplatePayload
): Promise<CustomTemplate> {
  const user = auth.currentUser;
  if (!user) throw new Error('Sign in with the admin Google account to update templates.');

  const cleanSlots = sanitizeSlots(payload.slots);
  if (cleanSlots.length === 0) throw new Error('A template must keep at least one photo slot.');
  const cleanName = payload.name.trim().slice(0, 48) || existing.name;

  const path = `templates/${existing.id}`;
  try {
    const batch = writeBatch(db);
    const tplRef = doc(db, 'templates', existing.id);

    let nextImageUrl = existing.imageUrl;
    let nextWidth = Math.max(100, Math.min(8000, Math.round(payload.width || existing.width)));
    let nextHeight = Math.max(100, Math.min(8000, Math.round(payload.height || existing.height)));
    let nextMime = parseDataUrlParts(existing.imageUrl).mime;
    let nextChunkCount = 1;

    if (payload.imageDataUrl) {
      const optimized = await optimizeTemplateImage(payload.imageDataUrl, payload.hasTransparency);
      const parsed = parseDataUrlParts(optimized.dataUrl);
      const newChunks = splitBase64IntoChunks(parsed.base64);

      // Remove old chunks cleanly before writing replacements
      const oldChunksSnap = await getDocs(
        query(collection(db, `templates/${existing.id}/imageChunks`), where('index', '>=', 0), limit(MAX_CHUNKS + 4))
      );
      oldChunksSnap.docs.forEach((d) => batch.delete(d.ref));

      newChunks.forEach((data, index) => {
        const chunkRef = doc(db, 'templates', existing.id, 'imageChunks', String(index));
        batch.set(chunkRef, {
          index,
          data,
          ownerUid: user.uid,
          createdAt: serverTimestamp(),
        });
      });

      nextImageUrl = optimized.dataUrl;
      nextWidth = Math.max(100, Math.min(8000, Math.round(payload.width || optimized.width)));
      nextHeight = Math.max(100, Math.min(8000, Math.round(payload.height || optimized.height)));
      nextMime = parsed.mime;
      nextChunkCount = newChunks.length;
    } else {
      const existingChunksSnap = await getDocs(
        query(collection(db, `templates/${existing.id}/imageChunks`), where('index', '>=', 0), limit(MAX_CHUNKS + 4))
      );
      nextChunkCount = Math.max(1, existingChunksSnap.size);
    }

    const cleanAudience: TemplateAudience =
      payload.audience === 'solo' || payload.audience === 'duo' ? payload.audience : 'both';

    batch.update(tplRef, {
      name: cleanName,
      width: nextWidth,
      height: nextHeight,
      layerMode: payload.layerMode,
      audience: cleanAudience,
      hasTransparency: payload.hasTransparency,
      imageMime: nextMime,
      chunkCount: nextChunkCount,
      slots: cleanSlots,
      updatedAt: serverTimestamp(),
    });

    await batch.commit();

    const nowIso = new Date().toISOString();
    const updated: CustomTemplate = {
      ...existing,
      name: cleanName,
      width: nextWidth,
      height: nextHeight,
      layerMode: payload.layerMode,
      audience: cleanAudience,
      hasTransparency: payload.hasTransparency,
      slots: cleanSlots,
      imageUrl: nextImageUrl,
      updatedAt: nowIso,
    };

    const newKey = `${existing.id}:${nowIso}`;
    imageCache.set(newKey, nextImageUrl);
    await writeCacheRecord(imageCacheStorageKey(newKey), nextImageUrl);
    const prevList = await readCacheRecord<CustomTemplate[]>(TEMPLATES_CACHE_KEY);
    if (prevList) {
      const nextList = prevList.value.map((t) => (t.id === existing.id ? updated : t));
      nextList.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      await writeCacheRecord(TEMPLATES_CACHE_KEY, nextList);
    }

    return updated;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteCloudTemplate(templateId: string): Promise<void> {
  const path = `templates/${templateId}`;
  try {
    const batch = writeBatch(db);
    const oldChunksSnap = await getDocs(
      query(collection(db, `templates/${templateId}/imageChunks`), where('index', '>=', 0), limit(MAX_CHUNKS + 4))
    );
    oldChunksSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, 'templates', templateId));
    await batch.commit();

    const prevList = await readCacheRecord<CustomTemplate[]>(TEMPLATES_CACHE_KEY);
    if (prevList) {
      const removed = prevList.value.find((t) => t.id === templateId);
      if (removed) {
        await deleteCacheRecord(imageCacheStorageKey(`${removed.id}:${removed.updatedAt}`));
      }
      await writeCacheRecord(
        TEMPLATES_CACHE_KEY,
        prevList.value.filter((t) => t.id !== templateId)
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// One-click migration helper so templates uploaded before cloud storage aren't lost
export async function fetchLocalUnmigratedTemplates(existingCloudIds: Set<string>): Promise<CustomTemplate[]> {
  try {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return [];
    const res = await fetch('/api/templates?scope=all', {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) return [];
    const data = await res.json();
    const locals: CustomTemplate[] = Array.isArray(data.templates) ? data.templates : [];
    return locals.filter((t) => !existingCloudIds.has(t.id));
  } catch {
    return [];
  }
}

async function fetchUrlAsDataUrl(src: string): Promise<string> {
  const idToken = await auth.currentUser?.getIdToken();
  const headers: Record<string, string> = {};
  if (idToken && src.startsWith('/api/')) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  const res = await fetch(src, { headers });
  if (!res.ok) throw new Error(`Could not load local template image (${src}).`);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Failed to read local template file.'));
    reader.readAsDataURL(blob);
  });
}

export async function migrateLocalTemplatesToCloud(locals: CustomTemplate[]): Promise<number> {
  let migrated = 0;
  for (const tpl of locals) {
    const dataUrl = await fetchUrlAsDataUrl(tpl.imageUrl);
    await createCloudTemplate({
      preferredId: tpl.id,
      ownerId: tpl.ownerId,
      name: tpl.name,
      width: tpl.width,
      height: tpl.height,
      layerMode: tpl.layerMode,
      audience: tpl.audience === 'solo' || tpl.audience === 'duo' ? tpl.audience : 'both',
      hasTransparency: tpl.hasTransparency,
      slots: tpl.slots,
      imageDataUrl: dataUrl,
    });
    migrated += 1;
  }
  return migrated;
}

// ---------- Cloud Feedback ----------
export async function fetchCloudFeedback(options?: { forceRefresh?: boolean }): Promise<FeedbackEntry[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const cached = await readCacheRecord<FeedbackEntry[]>(FEEDBACK_CACHE_KEY);
  if (
    !forceRefresh &&
    cached &&
    Date.now() - cached.savedAt < FEEDBACK_CACHE_TTL_MS
  ) {
    return cached.value;
  }

  const path = 'feedback';
  try {
    const q = query(
      collection(db, path),
      where('rating', '>=', 1),
      limit(MAX_FEEDBACK_DOCS)
    );
    const snap = await getDocs(q);
    const entries: FeedbackEntry[] = snap.docs.map((d) => {
      const data = d.data();
      const mode: FeedbackMode =
        data.mode === 'solo' || data.mode === 'templates' ? data.mode : 'duo';
      return {
        id: d.id,
        name: String(data.name ?? 'Visitor'),
        rating: Math.max(1, Math.min(5, Math.round(Number(data.rating) || 5))),
        message: String(data.message ?? ''),
        mode,
        createdAt: timestampToIso(data.createdAt),
      };
    });
    const sorted = entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    await writeCacheRecord(FEEDBACK_CACHE_KEY, sorted);
    return sorted;
  } catch (err) {
    if (cached && cached.value.length > 0) {
      return cached.value;
    }
    if (isQuotaExceededError(err)) {
      throw new Error(
        'Today’s free database read limit has been reached. It resets automatically at midnight Pacific.'
      );
    }
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createCloudFeedback(input: {
  name: string;
  rating: number;
  message: string;
  mode: FeedbackMode;
}): Promise<FeedbackEntry> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Sign in with Google first to post your feedback.');
  }

  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 40);
  const message = input.message.replace(/\s+/g, ' ').trim().slice(0, 280);
  const rating = Math.max(1, Math.min(5, Math.round(input.rating)));
  const mode: FeedbackMode =
    input.mode === 'solo' || input.mode === 'templates' ? input.mode : 'duo';

  if (name.length < 2) throw new Error('Enter your name (at least 2 characters).');
  if (message.length < 4) throw new Error('Write a short note (at least 4 characters).');

  const feedbackId = randomId('fb');
  const path = `feedback/${feedbackId}`;
  try {
    await setDoc(doc(db, 'feedback', feedbackId), {
      name,
      rating,
      message,
      mode,
      authorUid: user.uid,
      createdAt: serverTimestamp(),
    });

    const entry: FeedbackEntry = {
      id: feedbackId,
      name,
      rating,
      message,
      mode,
      createdAt: new Date().toISOString(),
    };

    const cached = await readCacheRecord<FeedbackEntry[]>(FEEDBACK_CACHE_KEY);
    await writeCacheRecord(FEEDBACK_CACHE_KEY, [entry, ...(cached?.value ?? [])]);
    return entry;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteCloudFeedback(feedbackId: string): Promise<void> {
  const path = `feedback/${feedbackId}`;
  try {
    await deleteDoc(doc(db, 'feedback', feedbackId));
    const cached = await readCacheRecord<FeedbackEntry[]>(FEEDBACK_CACHE_KEY);
    if (cached) {
      await writeCacheRecord(
        FEEDBACK_CACHE_KEY,
        cached.value.filter((item) => item.id !== feedbackId)
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
