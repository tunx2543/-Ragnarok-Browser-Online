import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeGrfName,
  extractGrfEntry,
  inspectGrfHeader,
  normalizeGrfPath,
  readGrfTable
} from "../client/src/grf-reader.js";
import { GrfVirtualFileSystem } from "../client/src/grf-vfs.js";
import {
  MAX_ZIP_BATCH_FILES,
  classifyGrfInventory,
  makeStoredZip,
  selectBatchEntries
} from "../client/src/grf-inspector.js";
import {
  GM_EMAIL,
  fetchRoAssetManifest,
  importRoAssetZips,
  storageKeyForPath,
  unzipEntries
} from "../client/src/ro-asset-library.js";

async function deflateZlib(bytes) {
  const buf = await new Response(
    new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"))
  ).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Builds a valid synthetic GRF 0x200 or 0x300 Blob with UTF-8 / raw encoded entry names.
 */
async function buildSyntheticGrf({ version = 0x200, entries = [] } = {}) {
  const dataChunks = [];
  let dataCursor = 0;
  const tableChunks = [];

  for (const item of entries) {
    const payload = item.data ?? new Uint8Array(0);
    const compressed = await deflateZlib(payload);
    const alignedSize = Math.ceil(compressed.length / 8) * 8;
    const aligned = new Uint8Array(alignedSize);
    aligned.set(compressed);
    dataChunks.push(aligned);

    const nameBytes = item.nameBytes ?? new TextEncoder().encode(item.name);
    const entryMetaSize = version === 0x300 ? 21 : 17;
    const rec = new Uint8Array(nameBytes.length + 1 + entryMetaSize);
    rec.set(nameBytes, 0);
    rec[nameBytes.length] = 0;
    const view = new DataView(rec.buffer, nameBytes.length + 1);
    view.setUint32(0, compressed.length, true);
    view.setUint32(4, alignedSize, true);
    view.setUint32(8, payload.length, true);
    rec[nameBytes.length + 1 + 12] = item.flags ?? 0x01;
    if (version === 0x300) {
      view.setBigUint64(13, BigInt(dataCursor), true);
    } else {
      view.setUint32(13, dataCursor, true);
    }
    tableChunks.push(rec);
    dataCursor += alignedSize;
  }

  const rawTableLen = tableChunks.reduce((s, c) => s + c.length, 0);
  const rawTable = new Uint8Array(rawTableLen);
  let tPos = 0;
  for (const chunk of tableChunks) {
    rawTable.set(chunk, tPos);
    tPos += chunk.length;
  }
  const compressedTable = await deflateZlib(rawTable);

  const header = new Uint8Array(46);
  const hv = new DataView(header.buffer);
  const tableOffset = BigInt(dataCursor);
  if (version === 0x300) {
    header.set(new TextEncoder().encode("Event Horizon"), 0);
    hv.setBigUint64(30, tableOffset, true);
    hv.setUint32(38, entries.length, true);
    hv.setUint32(42, 0x300, true);
  } else {
    header.set(new TextEncoder().encode("Master of Magic"), 0);
    const seed = 11;
    hv.setUint32(30, Number(tableOffset), true);
    hv.setUint32(34, seed, true);
    hv.setUint32(38, entries.length + seed + 7, true);
    hv.setUint32(42, 0x200, true);
  }

  const tableHeader = new Uint8Array(version === 0x300 ? 12 : 8);
  const thv = new DataView(tableHeader.buffer);
  if (version === 0x300) {
    thv.setUint32(0, 0, true);
    thv.setUint32(4, compressedTable.length, true);
    thv.setUint32(8, rawTable.length, true);
  } else {
    thv.setUint32(0, compressedTable.length, true);
    thv.setUint32(4, rawTable.length, true);
  }

  const blob = new Blob([header, ...dataChunks, tableHeader, compressedTable]);
  Object.defineProperties(blob, {
    name: { value: version === 0x300 ? "data.grf" : "official_data.grf" },
    lastModified: { value: 1700000000000 }
  });
  return blob;
}

test("GRF reader parses 0x200 and 0x300 via Blob.slice() and preserves Thai, Korean, and Unicode filenames", async () => {
  // CP949 bytes for "data\\sprite\\몬스터\\poring.spr"
  const cp949Bytes = new Uint8Array([
    ...new TextEncoder().encode("data\\sprite\\"),
    0xb8, 0xf3, 0xbd, 0xba, 0xc5, 0xcd, // 몬스터 in CP949
    ...new TextEncoder().encode("\\poring.spr")
  ]);
  assert.equal(decodeGrfName(cp949Bytes), "data\\sprite\\몬스터\\poring.spr");

  // UTF-8 Thai + Korean + Unicode
  const thaiUtf8 = "data\\texture\\ภาษาไทย\\ไอคอน_★.bmp";
  const koreanUtf8 = "data\\sprite\\인간족\\몸통\\남\\초보자_남.spr";

  const grf200 = await buildSyntheticGrf({
    version: 0x200,
    entries: [
      { nameBytes: cp949Bytes, data: new TextEncoder().encode("SPR-CP949") },
      { name: thaiUtf8, data: new TextEncoder().encode("BMP-THAI") }
    ]
  });
  const hdr200 = await inspectGrfHeader(grf200);
  assert.equal(hdr200.version, 0x200);
  assert.equal(hdr200.fileCount, 2);
  const table200 = await readGrfTable(grf200);
  assert.equal(table200.entries[0].name, "data\\sprite\\몬스터\\poring.spr");
  assert.equal(table200.entries[1].name, thaiUtf8);

  const grf300 = await buildSyntheticGrf({
    version: 0x300,
    entries: [
      { name: koreanUtf8, data: new TextEncoder().encode("SPR-300") },
      { name: "data\\prontera.rsw", data: new TextEncoder().encode("RSW-300") }
    ]
  });
  const hdr300 = await inspectGrfHeader(grf300);
  assert.equal(hdr300.version, 0x300);
  assert.equal(hdr300.fileCount, 2);
  const table300 = await readGrfTable(grf300);
  assert.equal(table300.entries[0].name, koreanUtf8);
  const extracted = await extractGrfEntry(grf300, table300.entries[0]);
  assert.equal(new TextDecoder().decode(extracted), "SPR-300");
});

test("VFS keeps local GRF precedence over remote Supabase library and reports exact local entry counts", async () => {
  const officialGrf = await buildSyntheticGrf({
    version: 0x200,
    entries: [
      { name: "data\\prontera.gat", data: new TextEncoder().encode("GAT-OFFICIAL") },
      { name: "data\\prontera.gnd", data: new TextEncoder().encode("GND-OFFICIAL") }
    ]
  });
  const dataGrf = await buildSyntheticGrf({
    version: 0x300,
    entries: [
      { name: "data\\prontera.gat", data: new TextEncoder().encode("GAT-PATCHED-LOCAL") },
      { name: "data\\dir_only\\", flags: 0x00, data: new Uint8Array(0) }
    ]
  });

  const vfs = new GrfVirtualFileSystem();
  await vfs.mountFiles([dataGrf, officialGrf]);

  // Mount remote Supabase library AFTER local GRFs — local GRFs must still win!
  vfs.mountAssetLibrary([
    { path: "data/prontera.gat", storage_path: "assets/data/prontera.gat", size_bytes: 3 },
    { path: "data/remote_only.spr", storage_path: "assets/data/remote_only.spr", size_bytes: 10 }
  ]);

  const gatHit = vfs.resolve("data/prontera.gat");
  assert.equal(gatHit.archive.kind, undefined);
  assert.equal(gatHit.archive.file.name, "data.grf");
  const gatData = await vfs.readFile("data/prontera.gat");
  assert.equal(new TextDecoder().decode(gatData), "GAT-PATCHED-LOCAL");

  const localStats = vfs.getLocalEntries();
  assert.equal(localStats.rawFileCount, 3);
  assert.equal(localStats.directoryCount, 1);
  assert.equal(localStats.uniqueCount, 2);
});

test("classifyGrfInventory, 30-file batch selection, and makeStoredZip prevent duplicates and preserve Unicode", async () => {
  const localEntries = [];
  // 45 missing SPR files + duplicate path + 1 changed ACT + 1 existing RSW + 1 bucket-missing GND
  for (let i = 1; i <= 45; i++) {
    const name = i === 1 ? "data\\sprite\\มอนสเตอร์\\포링_" + i + ".spr" : `data\\sprite\\mob_${i}.spr`;
    localEntries.push({
      archive: { file: { name: "data.grf" } },
      entry: { name, flags: 0x01, realSize: 100 + i, dataOffset: BigInt(i * 10) }
    });
  }
  // Duplicate path inside localEntries should be deduplicated
  localEntries.push({
    archive: { file: { name: "official_data.grf" } },
    entry: { name: "data\\sprite\\mob_2.spr", flags: 0x01, realSize: 102, dataOffset: 999n }
  });
  localEntries.push({
    archive: { file: { name: "data.grf" } },
    entry: { name: "data\\sprite\\mob_1.act", flags: 0x01, realSize: 555, dataOffset: 1000n }
  });
  localEntries.push({
    archive: { file: { name: "data.grf" } },
    entry: { name: "data\\prontera.rsw", flags: 0x01, realSize: 800, dataOffset: 2000n }
  });
  localEntries.push({
    archive: { file: { name: "data.grf" } },
    entry: { name: "data\\prontera.gnd", flags: 0x01, realSize: 900, dataOffset: 3000n }
  });

  const manifest = [
    { path: "data/sprite/mob_1.act", storage_path: "assets/data/sprite/mob_1.act", size_bytes: 444 }, // changed size
    { path: "data/prontera.rsw", storage_path: "assets/data/prontera.rsw", size_bytes: 800 }, // existing
    { path: "data/prontera.gnd", storage_path: "assets/data/prontera.gnd", size_bytes: 900 } // missing in bucket!
  ];
  const bucket = {
    reachable: true,
    complete: true,
    objectPaths: new Set(["assets/data/sprite/mob_1.act", "assets/data/prontera.rsw"]),
    scannedCount: 2
  };

  const classified = classifyGrfInventory(localEntries, manifest, bucket);
  assert.equal(classified.totalUnique, 48);
  assert.equal(classified.existingCount, 1);
  assert.equal(classified.changedCount, 1);
  assert.equal(classified.missingCount, 46); // 45 SPR + 1 GND missing from ro-assets bucket

  // Batch 1: SPR-1.zip -> strictly 30 files
  const downloaded = new Set();
  const batch1 = selectBatchEntries(classified.items, { extension: "SPR", downloadedPaths: downloaded });
  assert.equal(batch1.extension, "SPR");
  assert.equal(batch1.items.length, MAX_ZIP_BATCH_FILES);

  // Build ZIP (also feed a deliberate duplicate to verify makeStoredZip deduplicates inside ZIP)
  const payload = new TextEncoder().encode("real-ro-spr-bytes");
  const zipInputs = batch1.items.map(item => ({ name: item.entry.name, data: payload }));
  zipInputs.push({ name: batch1.items[0].entry.name.toUpperCase(), data: payload });
  const zipBlob = makeStoredZip(zipInputs);
  Object.defineProperty(zipBlob, "name", { value: "SPR-1.zip" });
  const unzipped = await unzipEntries(zipBlob);
  assert.equal(unzipped.length, 30);
  assert.equal(unzipped[0].path, "data/sprite/มอนสเตอร์/포링_1.spr");

  for (const item of batch1.items) downloaded.add(item.normPath);

  // Batch 2: SPR-2.zip -> remaining 15 files, zero overlap with Batch 1
  const batch2 = selectBatchEntries(classified.items, { extension: "SPR", downloadedPaths: downloaded });
  assert.equal(batch2.items.length, 15);
  const b1Set = new Set(batch1.items.map(i => i.normPath));
  for (const item of batch2.items) assert.equal(b1Set.has(item.normPath), false);
});

test("fetchRoAssetManifest paginates past 1,000 rows and importRoAssetZips is resumable without deleting existing assets", async () => {
  // Simulate 1,180 pre-existing assets in Supabase (including the 180 existing assets)
  const manifestRows = new Map();
  for (let i = 0; i < 1180; i++) {
    const p = `data/existing/asset_${String(i).padStart(4, "0")}.spr`;
    manifestRows.set(p, {
      path: p,
      storage_path: storageKeyForPath(p),
      file_name: `asset_${String(i).padStart(4, "0")}.spr`,
      extension: "spr",
      category: "SPR_ACT",
      size_bytes: 50 + (i % 10)
    });
  }
  const bucketObjects = new Map();
  let deleteAttempted = false;
  let uploadFailOnce = true;

  const mockSupabase = {
    auth: {
      getUser: async () => ({ data: { user: { id: "gm-1", email: GM_EMAIL } }, error: null }),
      getSession: async () => ({ data: { session: { access_token: "mock-gm-access-token" } }, error: null })
    },
    storage: {
      from: () => ({
        upload: async (key, blob) => {
          if (uploadFailOnce && key.includes("fail_once")) {
            uploadFailOnce = false;
            return { error: { message: "transient network error" } };
          }
          bucketObjects.set(key, blob.size);
          return { data: { path: key }, error: null };
        },
        remove: async () => {
          deleteAttempted = true;
          return { error: new Error("must never delete") };
        }
      })
    },
    from: table => {
      assert.equal(table, "ro_asset_manifest");
      return {
        select: () => {
          let fromIdx = 0;
          let toIdx = 999;
          const chain = {
            order: () => chain,
            range: (f, t) => {
              fromIdx = f;
              toIdx = t;
              const sorted = [...manifestRows.values()].sort((a, b) => a.path.localeCompare(b.path));
              return Promise.resolve({ data: sorted.slice(fromIdx, toIdx + 1), error: null });
            }
          };
          return chain;
        },
        upsert: async rows => {
          for (const row of rows) manifestRows.set(normalizeGrfPath(row.path), row);
          return { error: null };
        },
        delete: () => {
          deleteAttempted = true;
          throw new Error("must never delete");
        }
      };
    }
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = String(input);
    const payload = url.includes("/api/storage/objects")
      ? { objects: [], isTruncated: false }
      : { ok: true };
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  };

  try {
  const allManifest = await fetchRoAssetManifest(mockSupabase);
  assert.equal(allManifest.length, 1180);

  // Create a ZIP containing 1 existing asset (matching size -> skipped), 1 Thai/Korean asset, and 1 asset that succeeds on retry
  const zipBlob = makeStoredZip([
    { name: "data/existing/asset_1179.spr", data: new Uint8Array(50 + (1179 % 10)) },
    { name: "data/sprite/ไอคอน_ทดสอบ_포링.spr", data: new TextEncoder().encode("SPR-NEW-1") },
    { name: "data/sprite/fail_once.act", data: new TextEncoder().encode("ACT-RETRY-OK") }
  ]);
  Object.defineProperty(zipBlob, "name", { value: "SPR-1.zip" });

  const res1 = await importRoAssetZips([zipBlob], () => {}, mockSupabase);
  assert.equal(res1.skipped, 1);
  assert.equal(res1.count, 2);
  assert.equal(deleteAttempted, false);
  assert.equal(manifestRows.size, 1182);
  assert.ok(manifestRows.has("data/sprite/ไอคอน_ทดสอบ_포링.spr"));

  // Simulate hard mid-ZIP failure after 1st new file: 1st file must already be persisted in manifest, and retry resumes
  let hardFail = true;
  const origFrom = mockSupabase.storage.from;
  mockSupabase.storage.from = () => ({
    ...origFrom(),
    upload: async (key, blob) => {
      if (hardFail && key.includes("mid_fail")) {
        return { error: { message: "offline" } };
      }
      bucketObjects.set(key, blob.size);
      return { data: { path: key }, error: null };
    }
  });
  const zip2 = makeStoredZip([
    { name: "data/sprite/saved_before_drop.spr", data: new TextEncoder().encode("OK-1") },
    { name: "data/sprite/mid_fail.spr", data: new TextEncoder().encode("FAIL-2") }
  ]);
  Object.defineProperty(zip2, "name", { value: "SPR-2.zip" });
  await assert.rejects(importRoAssetZips([zip2], () => {}, mockSupabase), /offline/);
  assert.ok(manifestRows.has("data/sprite/saved_before_drop.spr"));

  hardFail = false;
  const resResume = await importRoAssetZips([zip2], () => {}, mockSupabase);
  assert.equal(resResume.skipped, 1);
  assert.equal(resResume.count, 1);
  assert.equal(manifestRows.size, 1184);
  assert.equal(deleteAttempted, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
