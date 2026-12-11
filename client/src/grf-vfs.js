import { extractGrfEntry, normalizeGrfPath, readGrfTable } from "./grf-reader.js";
import { downloadRoAsset, readTigrisRange } from "./ro-asset-library.js";
import {
  getCachedArchiveIndex,
  getCachedAsset,
  makeArchiveCacheKey,
  putCachedArchiveIndex,
  putCachedAsset
} from "./grf-cache.js";

/**
 * Multi-GRF Virtual Filesystem (VFS).
 * Merges official_data.grf + data.grf (data.grf overrides official_data.grf on duplicate paths),
 * indexes entries in memory + IndexedDB, and extracts assets lazily on demand via File.slice().
 */
export class GrfVirtualFileSystem {
  constructor() {
    this.archives = []; // [{ key, file, priority, entries, version }]
    this.pathMap = new Map(); // normalized path -> { archive, entry }
    this.shortPathMap = new Map(); // normalized path without leading "data/" -> { archive, entry }
    this.inFlight = new Map(); // cacheKey -> Promise<ArrayBuffer>
  }

  get mounted() {
    return this.localArchives.length > 0 || this.archives.some(a => a.kind === "remote-grf");
  }

  get localArchives() {
    return this.archives.filter(a => a.kind !== "remote" && a.kind !== "remote-grf");
  }

  get hasLocalGrf() {
    return this.localArchives.length > 0;
  }

  get totalEntries() {
    return this.pathMap.size;
  }

  clearMounted() {
    this.archives = [];
    this.pathMap.clear();
    this.shortPathMap.clear();
    this.inFlight.clear();
  }

  /**
   * Mounts one or more GRF File objects.
   * Priority: data.grf / patch GRFs override official_data.grf.
   */
  async mountFiles(files, onProgress) {
    const list = [...files].filter(Boolean);
    // Sort so official_data.grf mounts first and data.grf mounts last (higher override priority)
    list.sort((a, b) => {
      const aOfficial = /official_data/i.test(a.name) ? 0 : 1;
      const bOfficial = /official_data/i.test(b.name) ? 0 : 1;
      return aOfficial - bOfficial;
    });

    const mountedInfo = [];
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      const key = await makeArchiveCacheKey(file);
      const existing = this.archives.find(a => a.key === key);
      if (existing) {
        mountedInfo.push({ name: file.name, entries: existing.entries.length, fromCache: true });
        continue;
      }

      onProgress?.({ file: file.name, index: i + 1, total: list.length, stage: "cache", progress: 0.05, message: `กำลังตรวจ Cache ของ ${file.name}...` });
      let table = await getCachedArchiveIndex(key).catch(() => null);
      let fromCache = Boolean(table);

      if (!table) {
        table = await readGrfTable(file, info => {
          onProgress?.({ file: file.name, index: i + 1, total: list.length, ...info });
        });
        if (table.entries.length <= 500_000) {
          await putCachedArchiveIndex(key, {
            fileName: file.name,
            fileSize: file.size,
            version: table.version,
            compressedSize: table.compressedSize,
            decompressedSize: table.decompressedSize,
            tableStart: table.tableStart,
            entries: table.entries
          }).catch(() => {});
        }
      }

      const archive = { key, file, entries: table.entries, version: table.version };
      this.archives.push(archive);
      this._indexArchive(archive);
      mountedInfo.push({ name: file.name, entries: table.entries.length, fromCache, version: table.version });
    }
    return mountedInfo;
  }

  mountAssetLibrary(records = []) {
    const archive = { key: "supabase-ro-asset-library", kind: "remote", file: { name: "Supabase Asset Library" }, entries: [], version: 0 };
    for (const record of records) {
      const name = normalizeGrfPath(record.path);
      if (!name || !record.storage_path) continue;
      const entry = { name, flags: 0x01, realSize: Number(record.size_bytes) || 0, storagePath: record.storage_path };
      archive.entries.push(entry);
    }
    this.archives = this.archives.filter(item => item.key !== archive.key);
    this.archives.unshift(archive);
    this._rebuildIndex();
    return archive.entries.length;
  }


  /**
   * Mount a private Tigris GRF by byte ranges. It never downloads the full archive.
   */
  async mountRemoteGrf(key, size, onProgress) {
    const cleanKey = String(key || "");
    const fileSize = Number(size);
    const allowedRootArchive = cleanKey === "data.grf" || cleanKey === "official_data.grf";
    if ((!allowedRootArchive && !(cleanKey.startsWith("archives/") && /\.(grf|gpf)$/i.test(cleanKey))) ||
        !Number.isSafeInteger(fileSize) || fileSize < 46) {
      throw new Error("Tigris GRF object key หรือขนาดไฟล์ไม่ถูกต้อง");
    }
    const cacheKey = `tigris-grf:${cleanKey}`;
    this.archives = this.archives.filter(item => item.key !== cacheKey);
    const file = {
      name: cleanKey.split("/").pop(), size: fileSize, lastModified: 0,
      slice(start = 0, end = fileSize) {
        const from = Math.max(0, Number(start) || 0);
        const to = Math.min(fileSize, Number(end) || fileSize);
        return { arrayBuffer: () => readTigrisRange(cleanKey, from, to) };
      }
    };
    const table = await readGrfTable(file, onProgress);
    const archive = { key: cacheKey, kind: "remote-grf", file, entries: table.entries, version: table.version };
    const firstLocal = this.archives.findIndex(item => item.kind !== "remote" && item.kind !== "remote-grf");
    this.archives.splice(firstLocal < 0 ? this.archives.length : firstLocal, 0, archive);
    this._rebuildIndex();
    return { name: file.name, entries: table.entries.length, version: table.version, remote: true };
  }

  _rebuildIndex() {
    this.pathMap.clear();
    this.shortPathMap.clear();
    // Index remote archive first, then official_data.grf, then data.grf so local GRFs always win.
    for (const archive of this.archives) {
      this._indexArchive(archive);
    }
  }

  /**
   * Returns deduplicated entries strictly from mounted local GRF/GPF files (not the remote Supabase library),
   * along with raw entry statistics.
   */
  getLocalEntries() {
    const unique = new Map();
    let rawFileCount = 0;
    let directoryCount = 0;
    for (const archive of this.localArchives) {
      for (const entry of archive.entries) {
        if (!(entry.flags & 0x01)) {
          directoryCount++;
          continue;
        }
        rawFileCount++;
        const norm = normalizeGrfPath(entry.name);
        if (!norm) continue;
        unique.set(norm, { archive, entry });
      }
    }
    return {
      entries: [...unique.values()],
      uniqueMap: unique,
      rawFileCount,
      directoryCount,
      uniqueCount: unique.size
    };
  }

  _indexArchive(archive) {
    for (const entry of archive.entries) {
      if (!(entry.flags & 0x01)) continue;
      const norm = normalizeGrfPath(entry.name);
      this.pathMap.set(norm, { archive, entry });
      if (norm.startsWith("data/")) {
        this.shortPathMap.set(norm.slice(5), { archive, entry });
      }
      // Also allow looking up by basename for models/textures when unique
      const slash = norm.lastIndexOf("/");
      if (slash >= 0) {
        const sub = norm.slice(slash + 1);
        if (!this.shortPathMap.has("basename:" + sub)) {
          this.shortPathMap.set("basename:" + sub, { archive, entry });
        }
      }
    }
  }

  resolve(path) {
    const norm = normalizeGrfPath(path);
    if (!norm) return null;
    if (this.pathMap.has(norm)) return this.pathMap.get(norm);
    if (norm.startsWith("data/")) {
      const short = norm.slice(5);
      if (this.shortPathMap.has(short)) return this.shortPathMap.get(short);
    } else {
      if (this.pathMap.has("data/" + norm)) return this.pathMap.get("data/" + norm);
      if (this.shortPathMap.has(norm)) return this.shortPathMap.get(norm);
    }
    return null;
  }

  resolveByPrefixAndExtensions(candidates) {
    for (const candidate of candidates) {
      const hit = this.resolve(candidate);
      if (hit) return hit;
    }
    return null;
  }

  findEntries(predicateOrQuery, limit = 100) {
    const results = [];
    const query = typeof predicateOrQuery === "string" ? predicateOrQuery.trim().toLowerCase() : null;
    for (const [, ref] of this.pathMap) {
      if (query !== null) {
        if (!ref.entry.name.toLowerCase().includes(query)) continue;
      } else if (typeof predicateOrQuery === "function") {
        if (!predicateOrQuery(ref.entry)) continue;
      }
      results.push(ref);
      if (results.length >= limit) break;
    }
    return results;
  }

  listMapBasenames(limit = 500) {
    const maps = new Set();
    for (const [norm] of this.pathMap) {
      const m = norm.match(/^(?:data\/)?([^/]+)\.gat$/i);
      if (m) {
        maps.add(m[1]);
        if (maps.size >= limit) break;
      }
    }
    return [...maps].sort();
  }

  async readFile(path) {
    const hit = this.resolve(path);
    if (!hit) return null;
    return this.readEntry(hit.archive, hit.entry);
  }

  async readEntry(archive, entry, { skipCache = false } = {}) {
    const cacheId = `${archive.key}::${entry.name.toLowerCase()}`;
    if (this.inFlight.has(cacheId)) return this.inFlight.get(cacheId);

    const task = (async () => {
      try {
        if (!skipCache) {
          const cached = await getCachedAsset(archive.key, entry.name).catch(() => null);
          if (cached) return cached;
        }
        const data = archive.kind === "remote"
          ? await downloadRoAsset(entry.storagePath)
          : await extractGrfEntry(archive.file, entry);
        if (!skipCache) {
          putCachedAsset(archive.key, entry.name, data).catch(() => {});
        }
        return data;
      } finally {
        this.inFlight.delete(cacheId);
      }
    })();

    this.inFlight.set(cacheId, task);
    return task;
  }
}
