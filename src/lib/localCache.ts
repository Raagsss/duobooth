// Lightweight IndexedDB cache with safe in-memory fallback.
// Keeps full base64 template images cached locally across refreshes so Firestore
// stays well inside its free daily read-unit quota.

interface CacheRecord<T> {
  value: T;
  savedAt: number;
}

const DB_NAME = 'duobooth-cache';
const DB_VERSION = 1;
const STORE_NAME = 'kv';

const memoryCache = new Map<string, CacheRecord<unknown>>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

export async function readCacheRecord<T>(key: string): Promise<CacheRecord<T> | null> {
  const mem = memoryCache.get(key) as CacheRecord<T> | undefined;
  if (mem) return mem;

  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const rec = req.result as CacheRecord<T> | undefined;
        if (rec && typeof rec.savedAt === 'number') {
          memoryCache.set(key, rec);
          resolve(rec);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function writeCacheRecord<T>(key: string, value: T): Promise<void> {
  const rec: CacheRecord<T> = { value, savedAt: Date.now() };
  memoryCache.set(key, rec);

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(rec, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteCacheRecord(key: string): Promise<void> {
  memoryCache.delete(key);

  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
