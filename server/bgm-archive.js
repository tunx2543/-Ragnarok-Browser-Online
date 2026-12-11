import { inflateRawSync } from "node:zlib";

const ARCHIVE_KEY = "BGM-SYSTEM.zip";
const MAX_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_TRACK_BYTES = 64 * 1024 * 1024;
const AUDIO_TYPES = {
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".wav": "audio/wav",
  ".mid": "audio/midi",
  ".midi": "audio/midi"
};

async function collectBody(body, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) {
      body.destroy?.();
      throw new Error("ข้อมูลจากคลัง BGM ใหญ่เกินขนาดที่รองรับ");
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size);
}

async function readRange(storage, start, end) {
  const result = await storage.getObjectRange({ key: ARCHIVE_KEY, start, end });
  return collectBody(result.body, end - start + 1);
}

function findEndRecord(buffer) {
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error("ไม่พบ ZIP End of Central Directory ใน BGM-SYSTEM.zip");
}

function safeArchiveName(name) {
  const normalized = String(name || "").replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").some(part => part === ".." || part === ".")) return false;
  return true;
}

export class BgmArchive {
  constructor(storage) {
    this.storage = storage;
    this.manifestCache = { expiresAt: 0, value: null };
  }

  async getManifest({ force = false } = {}) {
    if (!force && this.manifestCache.value && this.manifestCache.expiresAt > Date.now()) return this.manifestCache.value;
    if (!this.storage?.config?.configured) {
      const error = new Error("ยังไม่ได้ตั้งค่า Tigris BGM credentials");
      error.status = 503;
      throw error;
    }

    const first = await this.storage.getObjectRange({ key: ARCHIVE_KEY, start: 0, end: 0 });
    const totalSize = Number(first.contentRange?.split("/").pop());
    first.body?.destroy?.();
    if (!Number.isSafeInteger(totalSize) || totalSize < 22) throw new Error("อ่านขนาด BGM-SYSTEM.zip ไม่ได้");

    const tailStart = Math.max(0, totalSize - 65557);
    const tail = await readRange(this.storage, tailStart, totalSize - 1);
    const eocd = findEndRecord(tail);
    const disk = tail.readUInt16LE(eocd + 4);
    const directoryDisk = tail.readUInt16LE(eocd + 6);
    const entriesOnDisk = tail.readUInt16LE(eocd + 8);
    const entryCount = tail.readUInt16LE(eocd + 10);
    const directorySize = tail.readUInt32LE(eocd + 12);
    const directoryOffset = tail.readUInt32LE(eocd + 16);
    if (disk !== 0 || directoryDisk !== 0 || entriesOnDisk !== entryCount) throw new Error("ไม่รองรับ ZIP แบบแบ่งหลายดิสก์");
    if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
      throw new Error("BGM-SYSTEM.zip ใช้ ZIP64 ซึ่งยังไม่รองรับ");
    }
    if (directorySize > MAX_DIRECTORY_BYTES || directoryOffset + directorySize > totalSize) {
      throw new Error("ตำแหน่งสารบัญ ZIP ไม่ถูกต้องหรือใหญ่เกินกำหนด");
    }

    const directory = await readRange(this.storage, directoryOffset, directoryOffset + directorySize - 1);
    const tracks = [];
    let offset = 0;
    while (offset + 46 <= directory.length) {
      if (directory.readUInt32LE(offset) !== 0x02014b50) break;
      const flags = directory.readUInt16LE(offset + 8);
      const method = directory.readUInt16LE(offset + 10);
      const compressedSize = directory.readUInt32LE(offset + 20);
      const uncompressedSize = directory.readUInt32LE(offset + 24);
      const nameLength = directory.readUInt16LE(offset + 28);
      const extraLength = directory.readUInt16LE(offset + 30);
      const commentLength = directory.readUInt16LE(offset + 32);
      const localOffset = directory.readUInt32LE(offset + 42);
      const end = offset + 46 + nameLength + extraLength + commentLength;
      if (end > directory.length) throw new Error("สารบัญ ZIP ถูกตัดหรือเสียหาย");
      const nameBytes = directory.subarray(offset + 46, offset + 46 + nameLength);
      const name = nameBytes.toString(flags & 0x0800 ? "utf8" : "latin1");
      const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")).toLowerCase() : "";
      if (!name.endsWith("/") && AUDIO_TYPES[ext] && safeArchiveName(name)) {
        tracks.push({
          name,
          contentType: AUDIO_TYPES[ext],
          method,
          flags,
          compressedSize,
          size: uncompressedSize,
          localOffset
        });
      }
      offset = end;
    }
    if (!tracks.length) throw new Error("ไม่พบไฟล์เสียง MP3, OGG, WAV หรือ MIDI ใน BGM-SYSTEM.zip");
    if (tracks.length > 2000) throw new Error("จำนวนไฟล์เพลงใน ZIP มากเกินกำหนด");
    const result = {
      bucket: this.storage.config.bucket,
      archive: ARCHIVE_KEY,
      archiveSizeBytes: totalSize,
      trackCount: tracks.length,
      tracks: tracks.map(({ name, contentType, size }) => ({ name, contentType, size }))
    };
    this.manifestCache = { value: { ...result, _entries: tracks }, expiresAt: Date.now() + 5 * 60 * 1000 };
    return result;
  }

  async getTrack(name) {
    if (typeof name !== "string" || !name || name.length > 512) {
      const error = new Error("ชื่อไฟล์เพลงไม่ถูกต้อง");
      error.status = 400;
      throw error;
    }
    await this.getManifest();
    const entry = this.manifestCache.value._entries.find(track => track.name === name);
    if (!entry) {
      const error = new Error("ไม่พบเพลงนี้ใน BGM-SYSTEM.zip");
      error.status = 404;
      throw error;
    }
    if (entry.flags & 0x0001) throw new Error("ไฟล์เพลงถูกเข้ารหัสใน ZIP และไม่สามารถเล่นได้");
    if (![0, 8].includes(entry.method)) throw new Error("รูปแบบบีบอัดของไฟล์เพลงนี้ยังไม่รองรับ");
    if (entry.size > MAX_TRACK_BYTES || entry.compressedSize > MAX_TRACK_BYTES) {
      throw new Error("ไฟล์เพลงใหญ่เกินขนาดที่รองรับ");
    }

    const local = await readRange(this.storage, entry.localOffset, entry.localOffset + 29);
    if (local.readUInt32LE(0) !== 0x04034b50) throw new Error("Local ZIP header ของไฟล์เพลงเสียหาย");
    const nameLength = local.readUInt16LE(26);
    const extraLength = local.readUInt16LE(28);
    const dataStart = entry.localOffset + 30 + nameLength + extraLength;
    const compressed = await readRange(this.storage, dataStart, dataStart + entry.compressedSize - 1);
    let body;
    if (entry.method === 0) body = compressed;
    else body = inflateRawSync(compressed, { maxOutputLength: MAX_TRACK_BYTES });
    if (body.length !== entry.size) throw new Error("ขนาดไฟล์เพลงหลังคลาย ZIP ไม่ตรงกับสารบัญ");
    return { body, contentType: entry.contentType, size: body.length, name: entry.name };
  }
}
