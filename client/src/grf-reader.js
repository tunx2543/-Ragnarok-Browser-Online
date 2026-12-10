import { decodeGrfEntryPayload } from "./grf-crypto.js";
import { decodeLzma, isLzmaStream } from "./lzma-decode.js";

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
const eucKrDecoder = (() => {
  try {
    return new TextDecoder("euc-kr");
  } catch {
    return new TextDecoder("utf-8");
  }
})();

function isLikelyUtf8(bytes) {
  let hasMultiByte = false;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) continue;
    hasMultiByte = true;
    // Thai (E0 B8/B9), Hangul/CJK (E1..EF), or 4-byte Unicode (F0..F4)
    if ((b & 0xe0) === 0xc0) {
      if (i + 1 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80 || b < 0xc2) return false;
      i += 1;
    } else if ((b & 0xf0) === 0xe0) {
      if (i + 2 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80 || (bytes[i + 2] & 0xc0) !== 0x80) return false;
      i += 2;
    } else if ((b & 0xf8) === 0xf0) {
      if (i + 3 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80 || (bytes[i + 2] & 0xc0) !== 0x80 || (bytes[i + 3] & 0xc0) !== 0x80) return false;
      i += 3;
    } else {
      return false;
    }
  }
  return hasMultiByte;
}

export function decodeGrfName(bytes) {
  // Prefer strict UTF-8 when multi-byte sequences match valid UTF-8 (preserves Thai/Korean/Unicode in modern GRFs);
  // otherwise decode classic Ragnarok CP949/EUC-KR filenames.
  if (isLikelyUtf8(bytes)) {
    try {
      // Check if it contains 3+ byte UTF-8 (Thai/Hangul/CJK) or non-CP949-ambiguous sequences
      let hasThreePlus = false;
      for (let i = 0; i < bytes.length; i++) {
        if ((bytes[i] & 0xf0) === 0xe0 || (bytes[i] & 0xf8) === 0xf0) {
          hasThreePlus = true;
          break;
        }
      }
      if (hasThreePlus) return utf8FatalDecoder.decode(bytes);
    } catch {
      // Fall through to EUC-KR
    }
  }
  try {
    return eucKrDecoder.decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function normalizeGrfPath(value) {
  return String(value || "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .toLowerCase();
}

export async function inspectGrfHeader(file) {
  if (!file || file.size < 46) {
    throw new Error("ไฟล์เล็กเกินไป ไม่ใช่ GRF header ที่สมบูรณ์");
  }
  const header = await file.slice(0, 46).arrayBuffer();
  const bytes = new Uint8Array(header);
  const signature = Array.from(bytes.slice(0, 15), b => String.fromCharCode(b)).join("");
  const eventSignature = Array.from(bytes.slice(0, 13), b => String.fromCharCode(b)).join("");
  const view = new DataView(header);
  const version = view.getUint32(42, true);
  const versionLabel = "0x" + version.toString(16).padStart(3, "0");

  if (eventSignature === "Event Horizon" && version === 0x300) {
    const tableOffset = view.getBigUint64(30, true);
    const tableStart = tableOffset + 46n;
    const fileCount = view.getUint32(38, true);
    if (tableStart >= BigInt(file.size) || fileCount === 0 || fileCount > 2_000_000) {
      throw new Error("ค่า File Table offset หรือจำนวนรายการใน Header ไม่สมเหตุสมผล");
    }
    return { kind: "event-horizon", version: 0x300, versionLabel, tableOffset, fileCount };
  }

  if (signature === "Master of Magic") {
    const tableOffset = view.getUint32(30, true);
    const seed = view.getUint32(34, true);
    const scrambledCount = view.getUint32(38, true);
    const fileCount = scrambledCount - seed - 7;
    if (tableOffset + 46 >= file.size || fileCount < 0 || fileCount > 2_000_000) {
      throw new Error("ค่า offset หรือจำนวนไฟล์ใน Header ไม่สมเหตุสมผล");
    }
    return { kind: "master-of-magic", version, versionLabel, tableOffset, fileCount };
  }

  const hexPreview = Array.from(bytes.slice(0, 16), b => b.toString(16).padStart(2, "0")).join(" ");
  throw new Error(`ไม่รู้จักลายเซ็น GRF · HEX: ${hexPreview}`);
}

async function decompressTableBuffer(compressed, expectedSize) {
  const bytes = new Uint8Array(compressed);
  if (typeof DecompressionStream !== "undefined") {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
      const buf = await new Response(stream).arrayBuffer();
      if (buf.byteLength === expectedSize) return buf;
    } catch {
      // Fallback to LZMA if table was compressed with LZMA
    }
  }
  if (isLzmaStream(bytes)) {
    const buf = decodeLzma(bytes, expectedSize);
    if (buf.byteLength === expectedSize) return buf;
  }
  throw new Error("คลายบีบอัด File Table ไม่สำเร็จ (ต้องการเบราว์เซอร์ที่รองรับ DecompressionStream หรือ LZMA)");
}

export async function readGrf300Table(file, onProgress) {
  onProgress?.({ stage: "header", progress: 0.1, message: "กำลังอ่าน Header GRF 0x300..." });
  const headerBuffer = await file.slice(0, 46).arrayBuffer();
  const header = new DataView(headerBuffer);
  const tableOffset = header.getBigUint64(30, true);
  const fileCount = header.getUint32(38, true);
  const tableStartBig = tableOffset + 46n;
  if (tableStartBig > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("ตำแหน่ง File Table เกินขอบเขตที่เบราว์เซอร์อ่านได้");
  }
  const tableStart = Number(tableStartBig);
  if (tableStart < 46 || tableStart + 12 > file.size) throw new Error("ตำแหน่ง File Table อยู่นอกไฟล์");
  if (fileCount === 0 || fileCount > 2_000_000) {
    throw new Error(`จำนวนรายการใน Header ผิดปกติ: ${fileCount.toLocaleString()}`);
  }

  const tableHeaderBuffer = await file.slice(tableStart, tableStart + 12).arrayBuffer();
  const tableHeader = new DataView(tableHeaderBuffer);
  const prefix = tableHeader.getUint32(0, true);
  const compressedSize = tableHeader.getUint32(4, true);
  const decompressedSize = tableHeader.getUint32(8, true);
  if (prefix !== 0) throw new Error(`ค่า prefix ของ File Table ไม่ถูกต้อง: ${prefix}`);
  if (!compressedSize || compressedSize > 256 * 1024 * 1024) throw new Error("ขนาดข้อมูลบีบอัดของ File Table ผิดปกติ");
  if (!decompressedSize || decompressedSize > 512 * 1024 * 1024) throw new Error("ขนาด File Table หลังคลายบีบอัดเกินขีดจำกัด");
  if (tableStart + 12 + compressedSize > file.size) throw new Error("ข้อมูล File Table ถูกตัดหรืออยู่นอกไฟล์");

  onProgress?.({ stage: "decompress", progress: 0.35, message: "กำลังคลายบีบอัด File Table..." });
  const compressed = await file.slice(tableStart + 12, tableStart + 12 + compressedSize).arrayBuffer();
  const tableBuffer = await decompressTableBuffer(compressed, decompressedSize);

  const bytes = new Uint8Array(tableBuffer);
  const view = new DataView(tableBuffer);
  const entries = new Array(fileCount);
  let pos = 0;
  for (let index = 0; index < fileCount; index++) {
    const nameStart = pos;
    while (pos < bytes.length && bytes[pos] !== 0) pos++;
    if (pos >= bytes.length) throw new Error(`File Table จบก่อนครบรายการที่ ${index + 1}`);
    const name = decodeGrfName(bytes.subarray(nameStart, pos));
    pos++;
    if (pos + 21 > bytes.length) throw new Error(`ข้อมูล Entry ที่ ${index + 1} ไม่ครบ 21 ไบต์`);
    entries[index] = {
      name,
      packedSize: view.getUint32(pos, true),
      alignedSize: view.getUint32(pos + 4, true),
      realSize: view.getUint32(pos + 8, true),
      flags: bytes[pos + 12],
      dataOffset: view.getBigUint64(pos + 13, true)
    };
    pos += 21;
    if (index % 25000 === 0) {
      onProgress?.({ stage: "index", progress: 0.4 + 0.6 * (index / fileCount), message: `กำลังสร้างดัชนี ${index.toLocaleString()}/${fileCount.toLocaleString()}...` });
      if (index > 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  onProgress?.({ stage: "done", progress: 1, message: `สร้างดัชนีสำเร็จ ${fileCount.toLocaleString()} รายการ` });
  return { entries, fileCount, compressedSize, decompressedSize, tableStart };
}

export async function readGrf200Table(file, onProgress) {
  onProgress?.({ stage: "header", progress: 0.1, message: "กำลังอ่าน Header GRF 0x200..." });
  const headerBuffer = await file.slice(0, 46).arrayBuffer();
  const header = new DataView(headerBuffer);
  const tableOffset = header.getUint32(30, true);
  const seed = header.getUint32(34, true);
  const scrambledCount = header.getUint32(38, true);
  const fileCount = scrambledCount - seed - 7;
  const tableStart = tableOffset + 46;
  if (!Number.isSafeInteger(tableStart) || tableStart < 46 || tableStart + 8 > file.size) {
    throw new Error("ตำแหน่ง File Table อยู่นอกไฟล์");
  }
  if (!fileCount || fileCount > 2_000_000) {
    throw new Error(`จำนวนรายการใน Header ผิดปกติ: ${fileCount.toLocaleString()}`);
  }
  const tableHeaderBuffer = await file.slice(tableStart, tableStart + 8).arrayBuffer();
  const tableHeader = new DataView(tableHeaderBuffer);
  const compressedSize = tableHeader.getUint32(0, true);
  const decompressedSize = tableHeader.getUint32(4, true);
  if (!compressedSize || compressedSize > 256 * 1024 * 1024) throw new Error("ขนาดข้อมูลบีบอัดของ File Table ผิดปกติ");
  if (!decompressedSize || decompressedSize > 512 * 1024 * 1024) throw new Error("ขนาด File Table หลังคลายบีบอัดเกินขีดจำกัด");
  if (tableStart + 8 + compressedSize > file.size) throw new Error("ข้อมูล File Table ถูกตัดหรืออยู่นอกไฟล์");

  onProgress?.({ stage: "decompress", progress: 0.35, message: "กำลังคลายบีบอัด File Table..." });
  const compressed = await file.slice(tableStart + 8, tableStart + 8 + compressedSize).arrayBuffer();
  const tableBuffer = await decompressTableBuffer(compressed, decompressedSize);

  const bytes = new Uint8Array(tableBuffer);
  const view = new DataView(tableBuffer);
  const entries = new Array(fileCount);
  let pos = 0;
  for (let index = 0; index < fileCount; index++) {
    const nameStart = pos;
    while (pos < bytes.length && bytes[pos] !== 0) pos++;
    if (pos >= bytes.length) throw new Error(`File Table จบก่อนครบรายการที่ ${index + 1}`);
    const name = decodeGrfName(bytes.subarray(nameStart, pos));
    pos++;
    if (pos + 17 > bytes.length) throw new Error(`ข้อมูล Entry ที่ ${index + 1} ไม่ครบ 17 ไบต์`);
    entries[index] = {
      name,
      packedSize: view.getUint32(pos, true),
      alignedSize: view.getUint32(pos + 4, true),
      realSize: view.getUint32(pos + 8, true),
      flags: bytes[pos + 12],
      dataOffset: BigInt(view.getUint32(pos + 13, true))
    };
    pos += 17;
    if (index % 25000 === 0) {
      onProgress?.({ stage: "index", progress: 0.4 + 0.6 * (index / fileCount), message: `กำลังสร้างดัชนี ${index.toLocaleString()}/${fileCount.toLocaleString()}...` });
      if (index > 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  onProgress?.({ stage: "done", progress: 1, message: `สร้างดัชนีสำเร็จ ${fileCount.toLocaleString()} รายการ` });
  return { entries, fileCount, compressedSize, decompressedSize, tableStart };
}

export async function readGrfTable(file, onProgress) {
  const info = await inspectGrfHeader(file);
  if (info.version === 0x300) return { ...(await readGrf300Table(file, onProgress)), version: 0x300 };
  if (info.version === 0x200) return { ...(await readGrf200Table(file, onProgress)), version: 0x200 };
  throw new Error(`GRF เวอร์ชัน ${info.versionLabel} ยังไม่รองรับการอ่านตาราง (รองรับ 0x200 และ 0x300)`);
}

export async function extractGrfEntry(file, entry) {
  if (!(entry.flags & 0x01)) throw new Error("รายการนี้ไม่ใช่ไฟล์ข้อมูล");
  if (!entry.realSize) return new ArrayBuffer(0);
  if (!entry.packedSize || entry.packedSize > 256 * 1024 * 1024) throw new Error("ขนาดไฟล์บีบอัดเกินขีดจำกัด");
  if (!Number.isInteger(entry.alignedSize) || entry.alignedSize < entry.packedSize || entry.alignedSize > 256 * 1024 * 1024) {
    throw new Error("ขนาดไฟล์แบบ aligned ไม่ถูกต้องหรือเกินขีดจำกัด");
  }
  if (!Number.isInteger(entry.realSize) || entry.realSize > 512 * 1024 * 1024) throw new Error("ขนาดไฟล์หลังคลายบีบอัดเกินขีดจำกัด");
  if (typeof DecompressionStream === "undefined") throw new Error("เบราว์เซอร์นี้ไม่มี DecompressionStream กรุณาใช้ Chrome รุ่นใหม่");
  let dataOffset;
  try {
    dataOffset = typeof entry.dataOffset === "bigint" ? entry.dataOffset : BigInt(entry.dataOffset);
  } catch {
    throw new Error("ตำแหน่งข้อมูล GRF ไม่ถูกต้อง");
  }
  if (dataOffset < 0n || dataOffset > BigInt(Number.MAX_SAFE_INTEGER - 46)) throw new Error("ตำแหน่งข้อมูลเกินขอบเขตที่เบราว์เซอร์อ่านได้");
  const absoluteOffset = Number(dataOffset + 46n);
  if (absoluteOffset < 46 || absoluteOffset + entry.alignedSize > file.size) throw new Error("ตำแหน่งข้อมูลไฟล์อยู่นอก GRF");

  // GRF stores aligned bytes on disk. Decode the entire aligned buffer,
  // then pass only packedSize bytes to zlib/LZMA.
  const aligned = await file.slice(absoluteOffset, absoluteOffset + entry.alignedSize).arrayBuffer();
  const decoded = decodeGrfEntryPayload(aligned, entry.flags, entry.packedSize);
  const packed = decoded.subarray(0, entry.packedSize);

  let output = null;
  // Standard zlib stream (starts with CMF=0x78 usually)
  try {
    output = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  } catch {
    // Try LZMA if zlib fails and stream looks like LZMA
    if (isLzmaStream(packed)) {
      try {
        output = decodeLzma(packed, entry.realSize);
      } catch {
        output = null;
      }
    } else if (entry.packedSize === entry.realSize && !(entry.flags & 0x06)) {
      // Uncompressed raw payload fallback
      output = packed.slice().buffer;
    }
  }

  if (!output) {
    throw new Error("คลายบีบอัดไม่สำเร็จ: อาจเป็นข้อมูล LZMA, การเข้ารหัสเฉพาะไคลเอนต์ หรือไฟล์เสีย");
  }
  if (output.byteLength !== entry.realSize) {
    throw new Error(`ขนาดหลังคลายบีบอัดไม่ตรงกัน: คาด ${entry.realSize.toLocaleString()} ได้ ${output.byteLength.toLocaleString()} ไบต์`);
  }
  return output;
}
