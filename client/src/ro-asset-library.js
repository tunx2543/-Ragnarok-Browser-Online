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
  const all = [];
  for (const file of files) {
    if (!/\.zip$/i.test(file.name)) throw new Error(file.name + ": กรุณาเลือก ZIP เท่านั้น");
    for (const entry of await unzipEntries(file)) all.push({ ...entry, sourceBatch: file.name });
  }
  if (!all.length) throw new Error("ไม่พบไฟล์ภายใน ZIP");
  const manifest = [];
  let done = 0;
  for (const item of all) {
    const path = safePath(item.path);
    const storagePath = "assets/" + path;
    const blob = new Blob([item.data], { type: "application/octet-stream" });
    const { error } = await supabase.storage.from(RO_ASSET_BUCKET).upload(storagePath, blob, {
      contentType: "application/octet-stream", upsert: true, cacheControl: "31536000"
    });
    if (error) throw new Error(path + ": " + error.message);
    manifest.push({
      path: path.toLowerCase(), storage_path: storagePath, file_name: path.split("/").pop(),
      extension: path.split(".").pop().toLowerCase(), category: categoryFor(path),
      size_bytes: blob.size, source_batch: item.sourceBatch, uploaded_by: user.id
    });
    onProgress({ done: ++done, total: all.length, path });
  }
  for (let i = 0; i < manifest.length; i += 100) {
    const { error } = await supabase.from("ro_asset_manifest").upsert(manifest.slice(i, i + 100), { onConflict: "path" });
    if (error) throw new Error("บันทึก Manifest ไม่สำเร็จ: " + error.message);
  }
  return { count: manifest.length, bytes: manifest.reduce((sum, item) => sum + item.size_bytes, 0) };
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
