const DB_NAME = "ragnarok-tigris-uploads";
const DB_VERSION = 1;
const STORE_NAME = "multipart-sessions";

function openUploadDb() {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("เบราว์เซอร์นี้ไม่รองรับ IndexedDB"));
  }
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "sessionKey" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("เปิด IndexedDB สำหรับ Upload ไม่สำเร็จ"));
  });
}

function reqResult(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

export function makeUploadSessionKey(file) {
  return `${String(file.name || "file")}::${Number(file.size || 0)}::${Number(file.lastModified || 0)}`;
}

export class IndexedDbUploadStore {
  async getSession(sessionKey) {
    const db = await openUploadDb();
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const row = await reqResult(tx.objectStore(STORE_NAME).get(sessionKey));
      await txDone(tx);
      return row || null;
    } finally {
      db.close();
    }
  }

  async listSessions() {
    const db = await openUploadDb();
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const rows = await reqResult(tx.objectStore(STORE_NAME).getAll());
      await txDone(tx);
      return (rows || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } finally {
      db.close();
    }
  }

  async findByKey(key) {
    const rows = await this.listSessions();
    return rows.find(r => r.key === key) || null;
  }

  async findByUploadId(uploadId) {
    const rows = await this.listSessions();
    return rows.find(r => r.uploadId === uploadId) || null;
  }

  async saveSession(session) {
    const db = await openUploadDb();
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({
        ...session,
        updatedAt: Date.now()
      });
      await txDone(tx);
      return session;
    } finally {
      db.close();
    }
  }

  async recordPart(sessionKey, part) {
    const existing = await this.getSession(sessionKey);
    if (!existing) return null;
    const map = new Map((existing.parts || []).map(p => [Number(p.PartNumber), p]));
    map.set(Number(part.PartNumber), {
      PartNumber: Number(part.PartNumber),
      ETag: part.ETag || null,
      Size: Number(part.Size)
    });
    const parts = [...map.values()].sort((a, b) => a.PartNumber - b.PartNumber);
    return this.saveSession({
      ...existing,
      parts,
      updatedAt: Date.now()
    });
  }

  async deleteSession(sessionKey) {
    const db = await openUploadDb();
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(sessionKey);
      await txDone(tx);
    } finally {
      db.close();
    }
  }

  async deleteByUploadId(uploadId) {
    const row = await this.findByUploadId(uploadId);
    if (row) await this.deleteSession(row.sessionKey);
  }
}

export class MemoryUploadStore {
  constructor() {
    this.map = new Map();
  }
  async getSession(sessionKey) {
    return this.map.get(sessionKey) || null;
  }
  async listSessions() {
    return [...this.map.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }
  async findByKey(key) {
    return (await this.listSessions()).find(r => r.key === key) || null;
  }
  async findByUploadId(uploadId) {
    return (await this.listSessions()).find(r => r.uploadId === uploadId) || null;
  }
  async saveSession(session) {
    const next = { ...session, updatedAt: Date.now() };
    this.map.set(session.sessionKey, next);
    return next;
  }
  async recordPart(sessionKey, part) {
    const existing = await this.getSession(sessionKey);
    if (!existing) return null;
    const partsMap = new Map((existing.parts || []).map(p => [Number(p.PartNumber), p]));
    partsMap.set(Number(part.PartNumber), {
      PartNumber: Number(part.PartNumber),
      ETag: part.ETag || null,
      Size: Number(part.Size)
    });
    return this.saveSession({
      ...existing,
      parts: [...partsMap.values()].sort((a, b) => a.PartNumber - b.PartNumber)
    });
  }
  async deleteSession(sessionKey) {
    this.map.delete(sessionKey);
  }
  async deleteByUploadId(uploadId) {
    const row = await this.findByUploadId(uploadId);
    if (row) this.map.delete(row.sessionKey);
  }
}

export const defaultUploadStore = new IndexedDbUploadStore();
