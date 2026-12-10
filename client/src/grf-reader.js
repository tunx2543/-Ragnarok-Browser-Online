import { decodeGrfEntryPayload } from "./grf-crypto.js";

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
  try { dataOffset = typeof entry.dataOffset === "bigint" ? entry.dataOffset : BigInt(entry.dataOffset); }
  catch { throw new Error("ตำแหน่งข้อมูล GRF ไม่ถูกต้อง"); }
  if (dataOffset < 0n || dataOffset > BigInt(Number.MAX_SAFE_INTEGER - 46)) throw new Error("ตำแหน่งข้อมูลเกินขอบเขตที่เบราว์เซอร์อ่านได้");
  const absoluteOffset = Number(dataOffset + 46n);
  if (absoluteOffset < 46 || absoluteOffset + entry.alignedSize > file.size) throw new Error("ตำแหน่งข้อมูลไฟล์อยู่นอก GRF");
  // GRF stores aligned bytes on disk. Decode the entire aligned buffer,
  // then pass only packedSize bytes to zlib.
  const aligned = await file.slice(absoluteOffset, absoluteOffset + entry.alignedSize).arrayBuffer();
  const decoded = decodeGrfEntryPayload(aligned, entry.flags, entry.packedSize);
  const packed = decoded.subarray(0, entry.packedSize);
  let output;
  try {
    output = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer();
  } catch {
    throw new Error("คลายบีบอัดไม่สำเร็จ: อาจเป็นข้อมูล LZMA, การเข้ารหัสเฉพาะไคลเอนต์ หรือไฟล์เสีย");
  }
  if (output.byteLength !== entry.realSize) {
    throw new Error(`ขนาดหลังคลายบีบอัดไม่ตรงกัน: คาด ${entry.realSize.toLocaleString()} ได้ ${output.byteLength.toLocaleString()} ไบต์`);
  }
  return output;
}
