import { supabase } from "./supabase.js";

export const RO_ASSET_BUCKET = "ro-assets";
const GM_EMAIL = "ffsmilepay53@gmail.com";
const MAX_OBJECT_BYTES = 50 * 1024 * 1024;

function safePath(value) {
  const path = String(value || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const parts = path.split("/").filter(part => part && part !== "." && part !== "..");
  if (!parts.length || parts.some(part => /[\u0000-\u001f]/.test(part))) throw new Error("พบ path ที่ไม่ปลอดภัย");
  return parts.join("/");
}
function categoryFor(path) {
  const ext = path.split(".").pop().toLowerCase();
  if (["spr", "act"].includes(ext)) return "SPR_ACT";
  if (["rsw", "gnd", "gat"].includes(ext)) return "MAP";
  if (["rsm", "rsm2"].includes(ext)) return "MODEL";
  if (["tga", "bmp", "jpg", "jpeg", "png"].includes(ext)) return "TEXTURE_IMAGE";
  if (["lub", "txt", "ini", "xml", "json"].includes(ext)) return "TEXT_DATA";
  return "OTHER";
}

function storageKeyForPath(path) {
  // Supabase Storage object keys are kept ASCII-safe. Preserve the original
  // archive path in the manifest, but encode any non-ASCII/unsafe segment
  // deterministically so Korean and other localized filenames can upload.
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

async function unzipEntries(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(file.name + ": ไม่พบ ZIP Central Directory");
  const count = view.getUint16(eocd + 10, true);
  let cursor = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) throw new Error(file.name + ": ZIP index เสียหาย");
    const method = view.getUint16(cursor + 10, true);
    const packedSize = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = safePath(decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen)));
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
export async function importRoAssetZips(files, onProgress = () => {}) {
  if (!supabase) throw new Error("ยังไม่ได้ตั้งค่า Supabase");
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) throw new Error("กรุณาเข้าสู่ระบบก่อนนำเข้า Asset");
  if ((user.email || "").toLowerCase() !== GM_EMAIL) throw new Error("สิทธิ์นำเข้าคลังถาวรเปิดให้ GM เท่านั้น");
  if (!files?.length) throw new Error("กรุณาเลือก ZIP อย่างน้อย 1 ไฟล์");

  // Load the manifest once. Existing files with matching sizes are skipped,
  // so retrying the same ZIPs resumes instead of uploading everything again.
  const { data: existingRows, error: listError } = await supabase
    .from("ro_asset_manifest").select("path,size_bytes");
  if (listError) throw new Error("อ่าน Manifest ไม่สำเร็จ: " + listError.message);
  const known = new Map((existingRows || []).map(row => [row.path, Number(row.size_bytes)]));
  let done = 0;
  let total = 0;
  let imported = 0;
  let skipped = 0;
  let bytes = 0;

  // Process one ZIP at a time to avoid keeping all six extracted batches in RAM.
  for (const file of files) {
    if (!/\.zip$/i.test(file.name)) throw new Error(file.name + ": กรุณาเลือก ZIP เท่านั้น");
    const entries = await unzipEntries(file);
    total += entries.length;
    onProgress({ done, total, path: file.name });

    for (const item of entries) {
      const path = safePath(item.path);
      const normalizedPath = path.toLowerCase();
      const storagePath = storageKeyForPath(path);
      const size = item.data.byteLength;
      const previousSize = known.get(normalizedPath);

      if (previousSize !== undefined && previousSize === size) {
        skipped++;
        done++;
        onProgress({ done, total, path, skipped });
        continue;
      }

      const blob = new Blob([item.data], { type: "application/octet-stream" });
      onProgress({ done, total, path, stage: "uploading", skipped, imported });
      const uploadResult = await retryRequest(
        () => supabase.storage.from(RO_ASSET_BUCKET).upload(storagePath, blob, {
          contentType: "application/octet-stream", upsert: true, cacheControl: "31536000"
        }),
        path + " (Storage upload)"
      );
      if (uploadResult.error) throw new Error(path + ": อัปโหลด Storage ไม่สำเร็จ: " + uploadResult.error.message);

      // Persist each successful file immediately. A later failure cannot hide
      // earlier uploads from the game's VFS manifest.
      const row = {
        path: normalizedPath, storage_path: storagePath, file_name: path.split("/").pop(),
        extension: path.split(".").pop().toLowerCase(), category: categoryFor(path),
        size_bytes: size, source_batch: file.name, uploaded_by: user.id
      };
      onProgress({ done, total, path, stage: "manifest", skipped, imported });
      const manifestResult = await retryRequest(
        () => supabase.from("ro_asset_manifest").upsert([row], { onConflict: "path" }),
        path + " (Manifest save)"
      );
      if (manifestResult.error) throw new Error(path + ": อัปโหลดแล้วแต่บันทึก Manifest ไม่สำเร็จ: " + manifestResult.error.message);

      known.set(normalizedPath, size);
      imported++;
      bytes += size;
      done++;
      onProgress({ done, total, path, imported, skipped });
    }
  }
  return { count: imported, skipped, bytes };
}
export async function fetchRoAssetManifest() {
  if (!supabase) return [];
  const { data, error } = await supabase.from("ro_asset_manifest").select("path,storage_path,file_name,extension,category,size_bytes").order("path");
  if (error) throw error;
  return data || [];
}
export async function downloadRoAsset(storagePath) {
  const { data, error } = await supabase.storage.from(RO_ASSET_BUCKET).download(storagePath);
  if (error) throw error;
  return data.arrayBuffer();
}
