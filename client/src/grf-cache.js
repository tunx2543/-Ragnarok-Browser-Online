const DB_NAME = "ragnarok-browser-assets";
const DB_VERSION = 1;
const INDEX_STORE = "archive-indexes";
const ASSET_STORE = "extracted-assets";
const MAX_CACHED_ASSET_BYTES = 16 * 1024 * 1024;

function openDatabase() {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("เบราว์เซอร์นี้ไม่รองรับ IndexedDB"));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(INDEX_STORE)) db.createObjectStore(INDEX_STORE, { keyPath: "key" });
      if (!db.objectStoreNames.contains(ASSET_STORE)) db.createObjectStore(ASSET_STORE, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("เปิดฐานข้อมูล Asset Cache ไม่สำเร็จ"));
    request.onblocked = () => reject(new Error("ฐานข้อมูลถูกเปิดค้างในแท็บอื่น กรุณาปิดแท็บเกมซ้ำ"));
  });
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB transaction failed"));
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB transaction aborted"));
  });
}

export async function makeArchiveCacheKey(file) {
  if (!file || typeof file.slice !== "function" || !Number.isFinite(file.size)) throw new Error("ไฟล์ GRF ไม่ถูกต้อง");
  const header = new Uint8Array(await file.slice(0, 46).arrayBuffer());
  if (header.byteLength !== 46) throw new Error("อ่าน GRF header ไม่ครบ 46 ไบต์");
  const headerHex = Array.from(header, value => value.toString(16).padStart(2, "0")).join("");
  return [String(file.name || "archive.grf"), file.size, file.lastModified || 0, headerHex].join(":");
}

export async function getCachedArchiveIndex(key) {
  const db = await openDatabase();
  try {
    const tx = db.transaction(INDEX_STORE, "readonly");
    const result = await requestResult(tx.objectStore(INDEX_STORE).get(key));
    await transactionDone(tx);
    if (!result || !Array.isArray(result.entries)) return null;
    return {
      ...result,
      entries: result.entries.map(entry => ({ ...entry, dataOffset: BigInt(entry.dataOffset) }))
    };
  } finally { db.close(); }
}

async function hasStorageHeadroom(neededBytes) {
  if (!navigator.storage?.estimate) return true;
  try {
    const est = await navigator.storage.estimate();
    if (!est?.quota) return true;
    const remaining = est.quota - (est.usage || 0);
    return remaining > neededBytes + 1024 * 1024;
  } catch {
    return true;
  }
}

export async function putCachedArchiveIndex(key, metadata) {
  const estimatedBytes = Math.max(4096, (metadata.entries?.length || 0) * 140);
  if (!(await hasStorageHeadroom(estimatedBytes))) {
    return { cached: false, reason: "พื้นที่จัดเก็บเบราว์เซอร์เหลือน้อยเกินไปสำหรับการบันทึก GRF Index" };
  }
  const db = await openDatabase();
  try {
    const tx = db.transaction(INDEX_STORE, "readwrite");
    tx.objectStore(INDEX_STORE).put({
      key,
      savedAt: Date.now(),
      fileName: metadata.fileName,
      fileSize: metadata.fileSize,
      version: metadata.version,
      compressedSize: metadata.compressedSize,
      decompressedSize: metadata.decompressedSize,
      tableStart: metadata.tableStart,
      entries: metadata.entries.map(entry => ({ ...entry, dataOffset: String(entry.dataOffset) }))
    });
    await transactionDone(tx);
    return { cached: true };
  } catch (error) {
    if (error?.name === "QuotaExceededError") return { cached: false, reason: "พื้นที่จัดเก็บเบราว์เซอร์เต็ม" };
    throw error;
  } finally { db.close(); }
}

export async function getCachedAsset(archiveKey, path) {
  const db = await openDatabase();
  try {
    const tx = db.transaction(ASSET_STORE, "readonly");
    const record = await requestResult(tx.objectStore(ASSET_STORE).get(archiveKey + "::" + path.toLowerCase()));
    await transactionDone(tx);
    return record?.data || null;
  } finally { db.close(); }
}

export async function putCachedAsset(archiveKey, path, data) {
  const bytes = data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  if (bytes.byteLength > MAX_CACHED_ASSET_BYTES) return { cached: false, reason: "ไฟล์ใหญ่เกิน 16 MB จึงไม่เก็บลง Cache" };
  if (!(await hasStorageHeadroom(bytes.byteLength))) {
    return { cached: false, reason: "พื้นที่จัดเก็บเบราว์เซอร์ไม่เพียงพอสำหรับบันทึก Asset เพิ่ม" };
  }
  const db = await openDatabase();
  try {
    const tx = db.transaction(ASSET_STORE, "readwrite");
    tx.objectStore(ASSET_STORE).put({
      key: archiveKey + "::" + path.toLowerCase(),
      archiveKey,
      path,
      size: bytes.byteLength,
      savedAt: Date.now(),
      data: bytes
    });
    await transactionDone(tx);
    return { cached: true, size: bytes.byteLength };
  } catch (error) {
    if (error?.name === "QuotaExceededError") return { cached: false, reason: "พื้นที่จัดเก็บเบราว์เซอร์เต็ม" };
    throw error;
  } finally { db.close(); }
}

export async function getAssetCacheStats() {
  const db = await openDatabase();
  try {
    const tx = db.transaction([INDEX_STORE, ASSET_STORE], "readonly");
    const indexes = await requestResult(tx.objectStore(INDEX_STORE).getAll());
    const assets = await requestResult(tx.objectStore(ASSET_STORE).getAll());
    await transactionDone(tx);
    return {
      archiveCount: indexes.length,
      entryCount: indexes.reduce((sum, item) => sum + (item.entries?.length || 0), 0),
      cachedAssetCount: assets.length,
      cachedBytes: assets.reduce((sum, item) => sum + (item.size || 0), 0)
    };
  } finally { db.close(); }
}

export async function clearAssetCache() {
  const db = await openDatabase();
  try {
    const tx = db.transaction([INDEX_STORE, ASSET_STORE], "readwrite");
    tx.objectStore(INDEX_STORE).clear();
    tx.objectStore(ASSET_STORE).clear();
    await transactionDone(tx);
  } finally { db.close(); }
}

export async function requestPersistentStorage() {
  if (!navigator.storage?.persist) return { persisted: false, supported: false };
  try { return { persisted: await navigator.storage.persist(), supported: true }; }
  catch { return { persisted: false, supported: true }; }
}

export async function getStorageEstimate() {
  if (!navigator.storage?.estimate) return null;
  try {
    const estimate = await navigator.storage.estimate();
    return { usage: estimate.usage || 0, quota: estimate.quota || 0 };
  } catch { return null; }
}
