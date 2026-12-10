import { supabase } from "./supabase.js";

export const RO_ASSET_BUCKET = "ro-assets";
export const GM_EMAIL = "ffsmilepay53@gmail.com";
const MAX_OBJECT_BYTES = 50 * 1024 * 1024;
const TIGRIS_ASSET_PREFIX = "tigris/";
const MANIFEST_PAGE_SIZE = 1000;


async function getApiSession(client = supabase) {
  if (!client?.auth) throw new Error("Supabase Auth ยังไม่พร้อมใช้งาน");
  const { data: { session }, error } = await client.auth.getSession();
  if (error || !session?.access_token) throw new Error("กรุณาเข้าสู่ระบบใหม่ก่อนเชื่อม Tigris");
  return session;
}
async function tigrisFetch(path, options = {}, client = supabase) {
  const session = await getApiSession(client);
  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${session.access_token}`);
  const response = await fetch(path, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || `Tigris API ตอบกลับ HTTP ${response.status}`);
  }
  return response;
}
export async function fetchTigrisObjects(prefix = "archives/", client = supabase) {
  const objects = [];
  let continuationToken = null;
  do {
    const query = new URLSearchParams({ prefix });
    if (continuationToken) query.set("continuationToken", continuationToken);
    const response = await tigrisFetch(`/api/storage/objects?${query}`, {}, client);
    const data = await response.json();
    objects.push(...(data.objects || []));
    continuationToken = data.nextToken || null;
  } while (continuationToken);
  return objects;
}
export async function readTigrisRange(key, start, endExclusive, client = supabase) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endExclusive) || start < 0 || endExclusive <= start) throw new Error("ตำแหน่งอ่านไฟล์ Tigris ไม่ถูกต้อง");
  const query = new URLSearchParams({ key, start: String(start), end: String(endExclusive - 1) });
  const response = await tigrisFetch(`/api/storage/range?${query}`, {}, client);
  return response.arrayBuffer();
}

export function safePath(value) {
  const path = String(value || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = path.split("/").filter(part => part && part !== "." && part !== "..");
  if (!parts.length || parts.some(part => /[\u0000-\u001f]/.test(part))) throw new Error("พบ path ที่ไม่ปลอดภัย");
  return parts.join("/");
}

export function categoryFor(path) {
  const ext = path.split(".").pop().toLowerCase();
  if (["spr", "act"].includes(ext)) return "SPR_ACT";
  if (["rsw", "gnd", "gat"].includes(ext)) return "MAP";
  if (["rsm", "rsm2"].includes(ext)) return "MODEL";
  if (["tga", "bmp", "jpg", "jpeg", "png"].includes(ext)) return "TEXTURE_IMAGE";
  if (["lub", "txt", "ini", "xml", "json"].includes(ext)) return "TEXT_DATA";
  return "OTHER";
}

export function storageKeyForPath(path) {
  // Supabase Storage object keys are kept ASCII-safe. Preserve the original
  // archive path in the manifest, but encode any non-ASCII/unsafe segment
  // deterministically so Thai, Korean, and Unicode filenames can upload.
  const encoder = new TextEncoder();
  const segments = path.split("/").map(segment => {
    if (/^[A-Za-z0-9._-]+$/.test(segment)) return segment;
    const hex = Array.from(encoder.encode(segment), byte => byte.toString(16).padStart(2, "0")).join("");
    return "u-" + hex;
  });
  return "assets/" + segments.join("/");
}

const REQUEST_TIMEOUT_MS = 45000;
const MAX_REQUEST_ATTEMPTS = 2;

async function withTimeout(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ": ใช้เวลาเกิน 45 วินาที เครือข่ายหรือ Storage อาจไม่ตอบสนอง")), REQUEST_TIMEOUT_MS);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function retryRequest(run, label) {
  let lastError;
  for (let attempt = 1; attempt <= MAX_REQUEST_ATTEMPTS; attempt++) {
    try {
      return await withTimeout(run(), label);
    } catch (error) {
      lastError = error;
      if (attempt < MAX_REQUEST_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, 1200));
    }
  }
  throw lastError;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const eucKrDecoder = (() => {
  try {
    return new TextDecoder("euc-kr");
  } catch {
    return new TextDecoder("utf-8");
  }
})();

function decodeZipEntryName(bytes, flags) {
  if (flags & 0x0800) {
    return new TextDecoder("utf-8").decode(bytes);
  }
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return eucKrDecoder.decode(bytes);
  }
}

export async function unzipEntries(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error(file.name + ": ไม่พบ ZIP Central Directory");
  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) throw new Error(file.name + ": ZIP index เสียหาย");
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const packedSize = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = safePath(decodeZipEntryName(bytes.subarray(cursor + 46, cursor + 46 + nameLen), flags));
    cursor += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (size > MAX_OBJECT_BYTES) throw new Error(name + ": ใหญ่เกินขีดจำกัด Storage 50 MB");
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error(name + ": local ZIP header ไม่ถูกต้อง");
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const packed = bytes.slice(dataStart, dataStart + packedSize);
    let data;
    if (method === 0) data = packed;
    else if (method === 8 && typeof DecompressionStream !== "undefined") {
      const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error(name + ": ZIP compression method " + method + " ไม่รองรับ");
    if (data.length !== size) throw new Error(name + ": ขนาดไฟล์หลังแตก ZIP ไม่ตรงกัน");
    entries.push({ path: name, data });
  }
  return entries;
}

/**
 * Fetches ALL rows from ro_asset_manifest using range pagination so manifests > 1,000 rows are never truncated.
 */
export async function fetchRoAssetManifest(client = supabase) {
  if (!client) return [];
  const rows = [];
  for (let from = 0; ; from += MANIFEST_PAGE_SIZE) {
    const to = from + MANIFEST_PAGE_SIZE - 1;
    const { data, error } = await client
      .from("ro_asset_manifest")
      .select("path,storage_path,file_name,extension,category,size_bytes")
      .order("path")
      .range(from, to);
    if (error) throw error;
    const batch = data || [];
    rows.push(...batch);
    if (batch.length < MANIFEST_PAGE_SIZE) break;
  }
  return rows;
}

/**
 * Checks the Supabase Storage bucket `ro-assets` (bounded BFS listing) to verify bucket reachability
 * and object existence without risking timeouts on huge buckets or failing when listing is restricted.
 */
export async function fetchRoBucketInventory(client = supabase, { maxFolders = 60 } = {}) {
  const objectPaths = new Set();
  if (!client?.storage) {
    return { reachable: false, complete: false, objectPaths, scannedCount: 0, error: "Supabase ยังไม่พร้อมใช้งาน" };
  }
  try {
    const queue = ["assets"];
    let folderVisits = 0;
    let complete = true;
    while (queue.length > 0) {
      if (folderVisits >= maxFolders) {
        complete = false;
        break;
      }
      const prefix = queue.shift();
      folderVisits++;
      let offset = 0;
      while (true) {
        const { data, error } = await client.storage.from(RO_ASSET_BUCKET).list(prefix, { limit: 1000, offset });
        if (error) {
          return { reachable: false, complete: false, objectPaths, scannedCount: objectPaths.size, error: error.message };
        }
        const items = data || [];
        for (const item of items) {
          if (!item?.name) continue;
          const fullPath = prefix ? `${prefix}/${item.name}` : item.name;
          // Supabase Storage list returns folder placeholders with id === null and metadata === null
          if (item.id === null && !item.metadata) {
            queue.push(fullPath);
          } else {
            objectPaths.add(fullPath);
          }
        }
        if (items.length < 1000) break;
        offset += items.length;
      }
    }
    try {
      const tigrisObjects = await fetchTigrisObjects("tigris/assets/", client);
      for (const item of tigrisObjects) objectPaths.add(item.key);
    } catch {
      // The legacy Supabase inventory remains available if Tigris is not configured.
    }
    return { reachable: true, complete, objectPaths, scannedCount: objectPaths.size, error: null };
  } catch (err) {
    return { reachable: false, complete: false, objectPaths, scannedCount: objectPaths.size, error: err?.message || String(err) };
  }
}

export async function uploadSingleRoAsset({
  client = supabase,
  path: rawPath,
  data,
  sourceBatch = "grf-direct",
  known,
  userId,
  onStage = () => {}
}) {
  const path = safePath(rawPath);
  const normalizedPath = path.toLowerCase();
  const storagePath = TIGRIS_ASSET_PREFIX + storageKeyForPath(path);
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const size = bytes.byteLength;
  if (size > MAX_OBJECT_BYTES) throw new Error(path + ": ใหญ่เกินขีดจำกัด Storage 50 MB");

  const previous = known?.get(normalizedPath);
  const previousSize = typeof previous === "number" ? previous : previous?.size_bytes;
  if (previousSize !== undefined && Number(previousSize) === size) {
    return { status: "skipped", path: normalizedPath, size };
  }

  const blob = new Blob([bytes], { type: "application/octet-stream" });
  onStage("uploading", path);
  await retryRequest(async () => {
    const response = await tigrisFetch(`/api/storage/upload?key=${encodeURIComponent(storagePath)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: blob
    }, client);
    return response.json();
  }, path + " (Tigris upload)");

  const fileName = path.split("/").pop();
  const ext = fileName.includes(".") ? fileName.split(".").pop().toLowerCase() : "";
  const row = {
    path: normalizedPath,
    storage_path: storagePath,
    file_name: fileName,
    extension: ext,
    category: categoryFor(path),
    size_bytes: size,
    source_batch: sourceBatch,
    uploaded_by: userId
  };

  onStage("manifest", path);
  await retryRequest(async () => {
    const manifestResult = await client.from("ro_asset_manifest").upsert([row], { onConflict: "path" });
    if (manifestResult?.error) throw new Error(path + ": อัปโหลดแล้วแต่บันทึก Manifest ไม่สำเร็จ: " + manifestResult.error.message);
    return manifestResult;
  }, path + " (Manifest save)");

  known?.set(normalizedPath, size);
  return { status: "imported", path: normalizedPath, size, row };
}

export async function importRoAssetZips(files, onProgress = () => {}, client = supabase) {
  if (!client) throw new Error("ยังไม่ได้ตั้งค่า Supabase");
  const { data: { user }, error: userError } = await client.auth.getUser();
  if (userError || !user) throw new Error("กรุณาเข้าสู่ระบบก่อนนำเข้า Asset");
  if ((user.email || "").toLowerCase() !== GM_EMAIL) throw new Error("สิทธิ์นำเข้าคลังถาวรเปิดให้ GM เท่านั้น");
  if (!files?.length) throw new Error("กรุณาเลือก ZIP อย่างน้อย 1 ไฟล์");

  const existingRows = await fetchRoAssetManifest(client);
  const known = new Map(existingRows.map(row => [row.path.toLowerCase(), Number(row.size_bytes)]));
  let done = 0;
  let total = 0;
  let imported = 0;
  let skipped = 0;
  let bytes = 0;

  // Process one ZIP at a time to avoid keeping all extracted batches in RAM.
  for (const file of files) {
    if (!/\.zip$/i.test(file.name)) throw new Error(file.name + ": กรุณาเลือก ZIP เท่านั้น");
    const entries = await unzipEntries(file);
    total += entries.length;
    onProgress({ done, total, path: file.name });

    for (const item of entries) {
      const res = await uploadSingleRoAsset({
        client,
        path: item.path,
        data: item.data,
        sourceBatch: file.name,
        known,
        userId: user.id,
        onStage: (stage, path) => onProgress({ done, total, path, stage, skipped, imported })
      });
      if (res.status === "skipped") skipped++;
      else {
        imported++;
        bytes += res.size;
      }
      done++;
      onProgress({ done, total, path: item.path, imported, skipped });
    }
  }
  return { count: imported, skipped, bytes };
}

/**
 * Resumably imports selected GRF entries directly into Supabase Storage + ro_asset_manifest
 * using Blob.slice() one file at a time (never deletes existing assets).
 */
export async function importGrfEntriesToLibrary(refs, vfs, onProgress = () => {}, client = supabase) {
  if (!client) throw new Error("ยังไม่ได้ตั้งค่า Supabase");
  const { data: { user }, error: userError } = await client.auth.getUser();
  if (userError || !user) throw new Error("กรุณาเข้าสู่ระบบก่อนนำเข้า Asset");
  if ((user.email || "").toLowerCase() !== GM_EMAIL) throw new Error("สิทธิ์นำเข้าคลังถาวรเปิดให้ GM เท่านั้น");
  if (!refs?.length) throw new Error("ไม่มีไฟล์ที่ต้องนำเข้า");

  const existingRows = await fetchRoAssetManifest(client);
  const known = new Map(existingRows.map(row => [row.path.toLowerCase(), Number(row.size_bytes)]));
  const seen = new Set();
  const total = refs.length;
  let done = 0;
  let imported = 0;
  let skipped = 0;
  let bytes = 0;

  for (const { archive, entry } of refs) {
    const clean = safePath(entry.name);
    const norm = clean.toLowerCase();
    if (seen.has(norm)) {
      skipped++;
      done++;
      onProgress({ done, total, path: clean, skipped, imported });
      continue;
    }
    seen.add(norm);

    const prevSize = known.get(norm);
    if (prevSize !== undefined && prevSize === Number(entry.realSize)) {
      skipped++;
      done++;
      onProgress({ done, total, path: clean, skipped, imported });
      continue;
    }

    onProgress({ done, total, path: clean, stage: "extracting", skipped, imported });
    const data = await vfs.readEntry(archive, entry, { skipCache: true });
    const res = await uploadSingleRoAsset({
      client,
      path: clean,
      data,
      sourceBatch: archive.file?.name || "grf-direct",
      known,
      userId: user.id,
      onStage: (stage, path) => onProgress({ done, total, path, stage, skipped, imported })
    });
    if (res.status === "skipped") skipped++;
    else {
      imported++;
      bytes += res.size;
    }
    done++;
    onProgress({ done, total, path: clean, imported, skipped });
  }
  return { count: imported, skipped, bytes };
}

export async function downloadRoAsset(storagePath, client = supabase) {
  if (!client) throw new Error("ยังไม่ได้ตั้งค่า Supabase");
  if (String(storagePath).startsWith(TIGRIS_ASSET_PREFIX)) {
    const metaResponse = await tigrisFetch(`/api/storage/object?key=${encodeURIComponent(storagePath)}`, {}, client);
    const meta = await metaResponse.json();
    if (!meta.size) return new ArrayBuffer(0);
    return readTigrisRange(storagePath, 0, meta.size, client);
  }
  // Existing objects in the old Supabase Storage bucket remain readable.
  const { data, error } = await client.storage.from(RO_ASSET_BUCKET).download(storagePath);
  if (error) throw error;
  return data.arrayBuffer();
}
