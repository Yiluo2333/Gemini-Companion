import { ChatSession } from "../types";

const DB_NAME = "gemini_companion_idb_v1";
const DB_VERSION = 1;
const STORE_SESSIONS = "sessions";
const STORE_META = "meta";
const LEGACY_LS_KEY = "gemini_companion_sessions_v2";
const MIGRATED_META_KEY = "migrated_from_ls_v2";

export const MAX_STORED_SESSIONS = 200;

export interface SaveSessionsOptions {
  immediate?: boolean;
  dirtyIds?: string[];
  deletedIds?: string[];
}

let dbPromise: Promise<IDBDatabase> | null = null;
const dirtySessionIds = new Set<string>();
const deletedSessionIds = new Set<string>();
let persistedIds: Set<string> | null = null;
const lastPersistedRef = new Map<string, ChatSession>();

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

/**
 * Strip heavy Base64 `files[].dataUrl` from non-latest user turns so 25 MB PDFs
 * do not bloat IndexedDB or RAM indefinitely (historical UI & export only use `f.name` & `f.size`).
 */
export function stripOldTurnFileDataUrls(session: ChatSession): ChatSession {
  const msgs = session.messages;
  if (!msgs || msgs.length <= 1) return session;

  let lastUserIdx = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "user") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx <= 0) return session;

  let changed = false;
  const nextMessages = msgs.map((m, idx) => {
    if (idx >= lastUserIdx || !m.files || m.files.length === 0) {
      return m;
    }
    if (!m.files.some((f) => Boolean(f.dataUrl))) {
      return m;
    }
    changed = true;
    return {
      ...m,
      files: m.files.map((f) => (f.dataUrl ? { ...f, dataUrl: "" } : f)),
    };
  });

  return changed ? { ...session, messages: nextMessages } : session;
}

function shouldPersistSession(session: ChatSession): boolean {
  return (
    session.messages.length > 0 ||
    Boolean(session.pinned) ||
    Boolean(session.webUrl)
  );
}

function recordHydratedBaseline(sessions: ChatSession[]): void {
  persistedIds = new Set<string>();
  lastPersistedRef.clear();
  for (const s of sessions) {
    persistedIds.add(s.id);
    lastPersistedRef.set(s.id, s);
  }
}

export function markSessionDirty(sessionId: string): void {
  if (!sessionId) return;
  dirtySessionIds.add(sessionId);
  deletedSessionIds.delete(sessionId);
}

export function markSessionDeleted(sessionId: string): void {
  if (!sessionId) return;
  deletedSessionIds.add(sessionId);
  dirtySessionIds.delete(sessionId);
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
        if (s && s.id) mergedMap.set(s.id, stripOldTurnFileDataUrls(s));
      }
      for (const s of existing) {
        if (s && s.id) mergedMap.set(s.id, stripOldTurnFileDataUrls(s));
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

      recordHydratedBaseline(merged);
      return merged;
    }

    const pruned = sortAndCapSessions(existing.map(stripOldTurnFileDataUrls));
    recordHydratedBaseline(pruned);
    return pruned;
  } catch {
    return readLegacyLocalStorageSessions().map(stripOldTurnFileDataUrls);
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let latestPendingSessions: ChatSession[] | null = null;

async function flushSessionsToIdb(sessions: ChatSession[]): Promise<void> {
  const persistable = sortAndCapSessions(sessions.filter(shouldPersistSession));
  const keepMap = new Map<string, ChatSession>();
  for (const s of persistable) {
    keepMap.set(s.id, s);
  }

  // Detect any sessions evicted by MAX_STORED_SESSIONS cap or filtered out after previously being stored
  if (persistedIds) {
    for (const oldId of persistedIds) {
      if (!keepMap.has(oldId)) {
        deletedSessionIds.add(oldId);
      }
    }
  }

  const toWrite: Array<{ original: ChatSession; pruned: ChatSession }> = [];
  for (const [id, sess] of keepMap) {
    const isDirty =
      dirtySessionIds.has(id) ||
      lastPersistedRef.get(id) !== sess ||
      (persistedIds !== null && !persistedIds.has(id));
    if (isDirty) {
      toWrite.push({
        original: sess,
        pruned: stripOldTurnFileDataUrls(sess),
      });
    }
  }

  const toDelete: string[] = [];
  for (const delId of deletedSessionIds) {
    if (!keepMap.has(delId)) {
      toDelete.push(delId);
    }
  }

  if (toWrite.length === 0 && toDelete.length === 0) {
    dirtySessionIds.clear();
    deletedSessionIds.clear();
    return;
  }

  for (const { original } of toWrite) {
    dirtySessionIds.delete(original.id);
  }
  for (const delId of toDelete) {
    deletedSessionIds.delete(delId);
  }

  try {
    const db = await openCompanionDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_SESSIONS, "readwrite");
      const store = tx.objectStore(STORE_SESSIONS);

      for (const delId of toDelete) {
        store.delete(delId);
      }
      for (const { pruned } of toWrite) {
        store.put(pruned);
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    if (!persistedIds) {
      persistedIds = new Set<string>();
    }
    for (const delId of toDelete) {
      persistedIds.delete(delId);
      lastPersistedRef.delete(delId);
    }
    for (const { original } of toWrite) {
      persistedIds.add(original.id);
      lastPersistedRef.set(original.id, original);
    }
  } catch {
    // Re-queue dirty & deleted IDs and fallback lightweight metadata-only snapshot if IDB fails
    for (const { original } of toWrite) {
      dirtySessionIds.add(original.id);
    }
    for (const delId of toDelete) {
      deletedSessionIds.add(delId);
    }
    try {
      const slim = persistable.slice(0, 20).map((s) => ({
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
  immediateOrOptions: boolean | SaveSessionsOptions = false
): void {
  const opts: SaveSessionsOptions =
    typeof immediateOrOptions === "boolean"
      ? { immediate: immediateOrOptions }
      : immediateOrOptions;

  if (opts.dirtyIds) {
    for (const id of opts.dirtyIds) {
      markSessionDirty(id);
    }
  }
  if (opts.deletedIds) {
    for (const id of opts.deletedIds) {
      markSessionDeleted(id);
    }
  }

  latestPendingSessions = sessions;
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (opts.immediate) {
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
