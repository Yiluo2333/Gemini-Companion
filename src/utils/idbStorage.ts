import { ChatSession } from "../types";

const DB_NAME = "gemini_companion_idb_v1";
const DB_VERSION = 1;
const STORE_SESSIONS = "sessions";
const STORE_META = "meta";
const LEGACY_LS_KEY = "gemini_companion_sessions_v2";
const MIGRATED_META_KEY = "migrated_from_ls_v2";

export const MAX_STORED_SESSIONS = 200;

let dbPromise: Promise<IDBDatabase> | null = null;

function openCompanionDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }

    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
        const store = db.createObjectStore(STORE_SESSIONS, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error("Failed to open IndexedDB"));
    };
  });

  return dbPromise;
}

function readLegacyLocalStorageSessions(): ChatSession[] {
  try {
    const raw = localStorage.getItem(LEGACY_LS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function sortAndCapSessions(sessions: ChatSession[]): ChatSession[] {
  const sorted = [...sessions].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
  return sorted.slice(0, MAX_STORED_SESSIONS);
}

export async function loadSessionsFromIdb(): Promise<ChatSession[]> {
  try {
    const db = await openCompanionDb();

    const migrated = await new Promise<boolean>((resolve) => {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(MIGRATED_META_KEY);
      req.onsuccess = () => resolve(Boolean(req.result?.value));
      req.onerror = () => resolve(false);
    });

    const existing = await new Promise<ChatSession[]>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSIONS, "readonly");
      const req = tx.objectStore(STORE_SESSIONS).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error);
    });

    if (!migrated) {
      const legacy = readLegacyLocalStorageSessions();
      const mergedMap = new Map<string, ChatSession>();
      for (const s of legacy) {
        if (s && s.id) mergedMap.set(s.id, s);
      }
      for (const s of existing) {
        if (s && s.id) mergedMap.set(s.id, s);
      }
      const merged = sortAndCapSessions(Array.from(mergedMap.values()));

      await new Promise<void>((resolve) => {
        const tx = db.transaction([STORE_SESSIONS, STORE_META], "readwrite");
        const sessStore = tx.objectStore(STORE_SESSIONS);
        for (const item of merged) {
          sessStore.put(item);
        }
        tx.objectStore(STORE_META).put({ key: MIGRATED_META_KEY, value: true });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });

      try {
        localStorage.removeItem(LEGACY_LS_KEY);
      } catch {
        // ignore
      }

      return merged;
    }

    return sortAndCapSessions(existing);
  } catch {
    return readLegacyLocalStorageSessions();
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let latestPendingSessions: ChatSession[] | null = null;

async function flushSessionsToIdb(sessions: ChatSession[]): Promise<void> {
  const capped = sortAndCapSessions(sessions);
  try {
    const db = await openCompanionDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSIONS, "readwrite");
      const store = tx.objectStore(STORE_SESSIONS);

      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const keepIds = new Set(capped.map((s) => s.id));
        const existingKeys = keysReq.result || [];
        for (const k of existingKeys) {
          if (typeof k === "string" && !keepIds.has(k)) {
            store.delete(k);
          }
        }
        for (const item of capped) {
          store.put(item);
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Fallback lightweight metadata-only snapshot if IDB ever fails
    try {
      const slim = capped.slice(0, 20).map((s) => ({
        ...s,
        messages: s.messages.map((m) => ({
          ...m,
          images: undefined,
          generatedImages: undefined,
          files: undefined,
        })),
      }));
      localStorage.setItem(LEGACY_LS_KEY, JSON.stringify(slim));
    } catch {
      // ignore
    }
  }
}

export function scheduleSaveSessionsToIdb(
  sessions: ChatSession[],
  immediate = false
): void {
  latestPendingSessions = sessions;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (immediate) {
    const toSave = latestPendingSessions;
    latestPendingSessions = null;
    if (toSave) {
      void flushSessionsToIdb(toSave);
    }
    return;
  }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const toSave = latestPendingSessions;
    latestPendingSessions = null;
    if (toSave) {
      void flushSessionsToIdb(toSave);
    }
  }, 240);
}
