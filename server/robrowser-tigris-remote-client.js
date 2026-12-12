import { readGrfTable, extractGrfEntry, normalizeGrfPath } from "../client/src/grf-reader.js";

const RANGE_CHUNK_BYTES = 64 * 1024 * 1024;
const MAX_ARCHIVES = 20;
const MAX_CACHE_BYTES = 128 * 1024 * 1024;
const MIME_TYPES = {
  ".act": "application/octet-stream", ".spr": "application/octet-stream",
  ".rsw": "application/octet-stream", ".gnd": "application/octet-stream",
  ".gat": "application/octet-stream", ".rsm": "application/octet-stream",
  ".rsm2": "application/octet-stream", ".lub": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8",
  ".bmp": "image/bmp", ".tga": "application/octet-stream",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".wav": "audio/wav"
};

async function bodyToBuffer(body) {
  if (body && typeof body.transformToByteArray === "function") {
    return Buffer.from(await body.transformToByteArray());
  }
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }
  throw new Error("Tigris returned an unsupported byte-range body");
}

export function normalizeRemoteAssetPath(value) {
  const normalized = normalizeGrfPath(String(value || "").replace(/^\/+/, ""));
  if (!normalized || normalized.length > 512 || normalized.split("/").some(part =>
    !part || part === "." || part === ".." || /[\u0000-\u001f]/.test(part)
  )) return null;
  return normalized;
}

/**
 * Serves individual GRF entries from private Tigris objects. Only requested assets are
 * extracted; the multi-gigabyte archives are never downloaded to the Render filesystem.
 */
export class TigrisGrfRemoteClient {
  constructor(tigris) {
    this.tigris = tigris;
    this.indexPromise = null;
    this.index = new Map();
    this.cache = new Map();
    this.cacheBytes = 0;
  }

  async _readRange(key, start, endExclusive) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(endExclusive) ||
        start < 0 || endExclusive <= start) throw new Error("Invalid GRF byte range");
    const chunks = [];
    for (let offset = start; offset < endExclusive;) {
      const end = Math.min(endExclusive, offset + RANGE_CHUNK_BYTES);
      const result = await this.tigris.getObjectRange({ key, start: offset, end: end - 1 });
      const chunk = await bodyToBuffer(result.body);
      if (chunk.length !== end - offset) throw new Error("Tigris returned an incomplete GRF byte range");
      chunks.push(chunk);
      offset = end;
    }
    return Buffer.concat(chunks, endExclusive - start);
  }

  async _ensureIndex() {
    if (this.indexPromise) return this.indexPromise;
    this.indexPromise = (async () => {
      const objects = [];
      let continuationToken = null;
      do {
        const page = await this.tigris.listObjects({ continuationToken });
        objects.push(...(page.objects || []));
        continuationToken = page.nextToken || null;
      } while (continuationToken && objects.length < 1000);

      const archives = objects
        .filter(item => /^(?:data|official_data)\.grf$/i.test(item.key) ||
          /^archives\/(?:data|official_data)\.grf$/i.test(item.key))
        .sort((a, b) => {
          const rank = key => /official_data\.grf$/i.test(key) ? 0 : 1;
          return rank(a.key) - rank(b.key);
        })
        .slice(0, MAX_ARCHIVES);

      if (!archives.length) throw new Error("ไม่พบ data.grf หรือ official_data.grf ใน Tigris bucket");

      for (const object of archives) {
        const size = Number(object.size);
        if (!Number.isSafeInteger(size) || size < 46) continue;
        const file = {
          name: object.key.split("/").pop(),
          size,
          lastModified: 0,
          slice: (start = 0, end = size) => ({
            arrayBuffer: async () => this._readRange(object.key, Math.max(0, Number(start) || 0), Math.min(size, Number(end) || size))
          })
        };
        const table = await readGrfTable(file);
        // data.grf is loaded after official_data.grf and therefore overrides duplicate paths.
        for (const entry of table.entries) {
          if (!(entry.flags & 0x01)) continue;
          const path = normalizeRemoteAssetPath(entry.name);
          if (path) this.index.set(path, { file, entry, archiveKey: object.key });
        }
        console.log(`roBrowser Remote Client indexed ${object.key}: ${table.fileCount.toLocaleString()} entries`);
      }
      if (!this.index.size) throw new Error("GRF index is empty or incompatible");
    })().catch(error => {
      this.indexPromise = null;
      throw error;
    });
    return this.indexPromise;
  }

  async getAsset(requestPath) {
    await this._ensureIndex();
    const normalized = normalizeRemoteAssetPath(requestPath);
    if (!normalized) return null;
    const candidates = [normalized, normalized.startsWith("data/") ? normalized.slice(5) : "data/" + normalized];
    let hit = null;
    for (const candidate of candidates) {
      hit = this.index.get(candidate);
      if (hit) break;
    }
    if (!hit) return null;

    const cacheKey = hit.archiveKey + "::" + hit.entry.name.toLowerCase();
    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey);
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached;
    }

    const data = Buffer.from(await extractGrfEntry(hit.file, hit.entry));
    if (data.length <= 16 * 1024 * 1024) {
      while (this.cacheBytes + data.length > MAX_CACHE_BYTES && this.cache.size) {
        const oldestKey = this.cache.keys().next().value;
        const oldest = this.cache.get(oldestKey);
        this.cache.delete(oldestKey);
        this.cacheBytes -= oldest.length;
      }
      this.cache.set(cacheKey, data);
      this.cacheBytes += data.length;
    }
    return data;
  }
}

export async function handleTigrisGrfAssetRequest(req, res, url, remoteClient) {
  if (req.method !== "GET" || !url.pathname.startsWith("/data/")) return false;
  let requestPath;
  try {
    requestPath = decodeURIComponent(url.pathname.slice(1));
  } catch {
    res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
    res.end("Invalid asset path");
    return true;
  }
  try {
    const asset = await remoteClient.getAsset(requestPath);
    if (!asset) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
      res.end("GRF asset not found");
      return true;
    }
    const extension = "." + (requestPath.split(".").pop() || "").toLowerCase();
    res.writeHead(200, {
      "content-type": MIME_TYPES[extension] || "application/octet-stream",
      "content-length": String(asset.length),
      "cache-control": "public, max-age=86400",
      "access-control-allow-origin": "*"
    });
    res.end(asset);
  } catch (error) {
    console.error("roBrowser GRF asset request failed:", error?.message || error);
    res.writeHead(503, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
    res.end("GRF asset service unavailable");
  }
  return true;
}
