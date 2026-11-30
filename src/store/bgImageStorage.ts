/**
 * Lightweight IndexedDB persistence for user-uploaded Custom Background Image Blobs.
 * Isolates large PNG/JPG/WebP assets from `localStorage`'s 5MB quota and gracefully
 * no-ops in Node/Vitest or restricted private-browsing contexts.
 */

const DB_NAME = 'physcraft-studio-assets';
const DB_VERSION = 1;
const STORE_NAME = 'backgrounds';
const RECORD_KEY = 'active-bg';

export interface StoredBgImageRecord {
  readonly blob: Blob;
  readonly filename: string;
}

function openAssetDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => {
        resolve(req.result);
      };
      req.onerror = () => {
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

export async function saveBgImageBlob(blob: Blob, filename: string): Promise<void> {
  const db = await openAssetDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put({ blob, filename }, RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function loadBgImageBlob(): Promise<StoredBgImageRecord | null> {
  const db = await openAssetDb();
  if (!db) return null;
  return await new Promise<StoredBgImageRecord | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => {
        const raw: unknown = req.result;
        db.close();
        if (
          typeof raw === 'object' &&
          raw !== null &&
          'blob' in raw &&
          'filename' in raw &&
          (raw as { blob: unknown }).blob instanceof Blob &&
          typeof (raw as { filename: unknown }).filename === 'string'
        ) {
          resolve({
            blob: (raw as { blob: Blob }).blob,
            filename: (raw as { filename: string }).filename,
          });
          return;
        }
        resolve(null);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function clearBgImageBlob(): Promise<void> {
  const db = await openAssetDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RECORD_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
