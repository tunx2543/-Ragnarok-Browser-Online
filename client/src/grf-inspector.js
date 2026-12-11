import { decodeGat, decodeGnd, decodeImageAsset, decodeRsw, renderGatPreview, renderGndPreview } from "./ro-map-assets.js";
import { decodeRsm, renderRsmWireframe } from "./ro-model-assets.js";
import { decodeAct, decodeSpr, sprSpriteCanvas } from "./ro-sprite-assets.js";
import { normalizeGrfPath } from "./grf-reader.js";
import { RoResourceMapper } from "./ro-resource-mapper.js";
import {
  GM_EMAIL,
  fetchRoAssetManifest,
  fetchRoBucketInventory,
  importGrfEntriesToLibrary
} from "./ro-asset-library.js";
import { supabase } from "./supabase.js";

export const MAX_ZIP_BATCH_FILES = 30;

const ESSENTIAL_EXTS = new Set([
  "spr", "act", "rsw", "gnd", "gat", "rsm", "rsm2",
  "bmp", "tga", "png", "jpg", "jpeg",
  "lub", "txt", "xml", "ini"
]);
const TEXTURE_EXTS = new Set(["bmp", "tga", "png", "jpg", "jpeg"]);
const DATA_EXTS = new Set(["lub", "txt", "xml", "ini", "json"]);

// Persist batch download tracking across tab switches so SPR-1.zip -> SPR-2.zip never duplicates.
const sessionDownloadState = {
  downloadedPaths: new Set(),
  batchNumbers: new Map()
};

export function resetInspectorDownloadSession() {
  sessionDownloadState.downloadedPaths.clear();
  sessionDownloadState.batchNumbers.clear();
}

export function safeDownloadName(path) {
  return String(path || "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, "_") || "grf-entry.bin";
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function safeArchivePath(path) {
  const parts = String(path || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(part => part && part !== "." && part !== ".." && !/^[a-zA-Z]:$/.test(part));
  return parts.join("/") || "grf-entry.bin";
}

export function entryExtension(name) {
  const match = normalizeGrfPath(name).match(/\.([^./]+)$/);
  return (match?.[1] || "FILE").toUpperCase();
}

export function isEssentialGameAsset(path) {
  const ext = entryExtension(path).toLowerCase();
  return ESSENTIAL_EXTS.has(ext);
}

/**
 * Builds an uncompressed UTF-8 ZIP Blob while strictly deduplicating normalized paths
 * and preserving original Thai, Korean, and Unicode filenames.
 */
export function makeStoredZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const seenNormalized = new Set();
  let writtenCount = 0;

  for (const file of files) {
    const safeName = safeArchivePath(file.name);
    const normKey = normalizeGrfPath(safeName);
    if (seenNormalized.has(normKey)) continue;
    seenNormalized.add(normKey);

    const name = encoder.encode(safeName);
    const data = file.data instanceof Uint8Array ? file.data : new Uint8Array(file.data);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename encoding
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    localParts.push(local, data);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);
    centralParts.push(central);
    offset += local.length + data.length;
    writtenCount++;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, writtenCount, true);
  ev.setUint16(10, writtenCount, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...localParts, ...centralParts, end], { type: "application/zip" });
}

/**
 * Compares mounted local GRF entries against Supabase ro_asset_manifest and (when complete) ro-assets bucket objects.
 */
export function classifyGrfInventory(localEntries, manifestRecords = [], bucketInventory = null) {
  const manifestMap = new Map();
  for (const row of manifestRecords || []) {
    const key = normalizeGrfPath(row.path);
    if (key) manifestMap.set(key, row);
  }
  const bucketSet = bucketInventory?.complete ? bucketInventory.objectPaths : null;

  let existingCount = 0;
  let missingCount = 0;
  let changedCount = 0;
  const missingByExt = new Map();
  const changedByExt = new Map();
  const items = [];
  const seen = new Set();

  for (const ref of localEntries || []) {
    const { archive, entry } = ref;
    const normPath = normalizeGrfPath(entry.name);
    if (!normPath || seen.has(normPath)) continue;
    seen.add(normPath);

    const ext = entryExtension(entry.name);
    const manifestRow = manifestMap.get(normPath);
    let status = "missing";
    let remoteSize = null;

    if (manifestRow) {
      remoteSize = Number(manifestRow.size_bytes);
      const missingInBucket = Boolean(bucketSet && manifestRow.storage_path && !bucketSet.has(manifestRow.storage_path));
      if (missingInBucket) {
        status = "missing";
      } else if (remoteSize !== Number(entry.realSize)) {
        status = "changed";
      } else {
        status = "existing";
      }
    }

    if (status === "existing") {
      existingCount++;
    } else if (status === "changed") {
      changedCount++;
      changedByExt.set(ext, (changedByExt.get(ext) || 0) + 1);
    } else {
      missingCount++;
      missingByExt.set(ext, (missingByExt.get(ext) || 0) + 1);
    }

    items.push({
      archive,
      entry,
      normPath,
      ext,
      status,
      remoteSize,
      essential: isEssentialGameAsset(entry.name)
    });
  }

  return {
    totalUnique: items.length,
    existingCount,
    missingCount,
    changedCount,
    missingByExt,
    changedByExt,
    items
  };
}

/**
 * Selects up to maxFiles (default 30) unique items of a single file extension,
 * excluding any paths already downloaded in previous batches.
 */
export function selectBatchEntries(
  items,
  { extension = null, downloadedPaths = new Set(), includeChanged = false, maxFiles = MAX_ZIP_BATCH_FILES } = {}
) {
  const allowedStatuses = includeChanged ? new Set(["missing", "changed"]) : new Set(["missing"]);
  const candidates = [];
  const seen = new Set();

  for (const item of items) {
    if (!allowedStatuses.has(item.status)) continue;
    if (downloadedPaths.has(item.normPath) || seen.has(item.normPath)) continue;
    seen.add(item.normPath);
    candidates.push(item);
  }

  if (!candidates.length) return { extension: null, items: [] };
  const targetExt = extension || candidates[0].ext;
  const batch = candidates.filter(item => item.ext === targetExt).slice(0, Math.max(1, Math.min(MAX_ZIP_BATCH_FILES, maxFiles)));
  return { extension: targetExt, items: batch };
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function renderSprPreview(host, decoded) {
  const tile = 112;
  const cols = 4;
  const count = Math.min(decoded.sprites.length, 24);
  const canvas = document.createElement("canvas");
  canvas.width = cols * tile;
  canvas.height = Math.max(1, Math.ceil(count / cols)) * tile;
  canvas.style.cssText =
    "max-width:100%;height:auto;background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50%/16px 16px;border:1px solid #777;border-radius:8px";
  const ctx = canvas.getContext("2d");
  decoded.sprites.slice(0, count).forEach((sprite, index) => {
    const temp = sprSpriteCanvas(decoded, index);
    const scale = Math.min((tile - 12) / sprite.width, (tile - 24) / sprite.height, 1);
    const w = sprite.width * scale;
    const h = sprite.height * scale;
    ctx.drawImage(temp, (index % cols) * tile + (tile - w) / 2, Math.floor(index / cols) * tile + 4 + (tile - 20 - h) / 2, w, h);
    ctx.fillStyle = "#222";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("#" + index + " " + sprite.width + "×" + sprite.height, (index % cols) * tile + tile / 2, Math.floor(index / cols) * tile + tile - 5);
  });
  host.replaceChildren(canvas);
  const note = document.createElement("small");
  note.textContent =
    "SPR " +
    decoded.major +
    "." +
    decoded.minor +
    " · " +
    decoded.sprites.length +
    " ภาพ" +
    (decoded.sprites.length > count ? " · แสดง " + count + " ภาพแรก" : "");
  host.prepend(note);
}

function renderActFrame(host, act, spr, actionIndex, frameIndex, scale = 2) {
  const action = act.actions[actionIndex];
  const frame = action?.frames[frameIndex];
  if (!frame) throw new Error("ACT frame ที่เลือกไม่มีอยู่");
  const usable = frame.layers.map(layer => ({ layer, sprite: spr.sprites[layer.spriteIndex] })).filter(x => x.sprite);
  let minX = -64,
    minY = -64,
    maxX = 64,
    maxY = 64;
  for (const { layer, sprite } of usable) {
    const w = (layer.width || sprite.width) * Math.abs(layer.scaleX || 1);
    const h = (layer.height || sprite.height) * Math.abs(layer.scaleY || 1);
    minX = Math.min(minX, layer.x - w / 2 - 16);
    minY = Math.min(minY, layer.y - h / 2 - 16);
    maxX = Math.max(maxX, layer.x + w / 2 + 16);
    maxY = Math.max(maxY, layer.y + h / 2 + 16);
  }
  const width = Math.min(1024, Math.max(128, Math.ceil((maxX - minX) * scale)));
  const height = Math.min(1024, Math.max(128, Math.ceil((maxY - minY) * scale)));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.style.cssText =
    "max-width:100%;height:auto;background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50%/16px 16px;border:1px solid #777;border-radius:8px";
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.translate(-minX * scale, -minY * scale);
  ctx.scale(scale, scale);
  for (const { layer } of usable) {
    const image = sprSpriteCanvas(spr, layer.spriteIndex);
    ctx.save();
    ctx.translate(layer.x, layer.y);
    ctx.rotate(((layer.rotation || 0) * Math.PI) / 180);
    ctx.scale((layer.scaleX || 1) * (layer.flags & 1 ? -1 : 1), layer.scaleY || 1);
    ctx.globalAlpha = (layer.color?.[3] ?? 255) / 255;
    ctx.drawImage(image, -image.width / 2, -image.height / 2);
    ctx.restore();
  }
  ctx.restore();
  host.replaceChildren(canvas);
  const info = document.createElement("small");
  info.textContent = "Action " + (actionIndex + 1) + " · Frame " + (frameIndex + 1) + "/" + action.frames.length + " · " + frame.layers.length + " layers";
  host.prepend(info);
}

function renderActPreview(host, act, spr) {
  let actionIndex = 0;
  let frameIndex = 0;
  let timer = null;
  const controls = document.createElement("div");
  controls.className = "grf-quick-filters";
  const actionSelect = document.createElement("select");
  act.actions.forEach((action, i) => {
    const option = document.createElement("option");
    option.value = i;
    option.textContent = "Action " + (i + 1) + " (" + action.frames.length + " frames)";
    actionSelect.append(option);
  });
  const frameSelect = document.createElement("select");
  const play = document.createElement("button");
  play.type = "button";
  play.textContent = "เล่นแอนิเมชัน";
  const view = document.createElement("div");
  view.className = "grf-spr-preview";
  const draw = () => {
    const action = act.actions[actionIndex];
    frameSelect.replaceChildren();
    action.frames.forEach((_, i) => {
      const option = document.createElement("option");
      option.value = i;
      option.textContent = "Frame " + (i + 1);
      frameSelect.append(option);
    });
    frameIndex = Math.min(frameIndex, action.frames.length - 1);
    frameSelect.value = frameIndex;
    renderActFrame(view, act, spr, actionIndex, frameIndex);
  };
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    play.textContent = "เล่นแอนิเมชัน";
  };
  play.addEventListener("click", () => {
    if (timer !== null) {
      stop();
      return;
    }
    const advance = () => {
      frameIndex = (frameIndex + 1) % act.actions[actionIndex].frames.length;
      frameSelect.value = frameIndex;
      renderActFrame(view, act, spr, actionIndex, frameIndex);
    };
    const delay = Math.max(25, Math.min(1000, act.actions[actionIndex].interval * 25));
    timer = setInterval(advance, delay);
    play.textContent = "หยุด";
  });
  actionSelect.addEventListener("change", () => {
    stop();
    actionIndex = Number(actionSelect.value);
    frameIndex = 0;
    draw();
  });
  frameSelect.addEventListener("change", () => {
    frameIndex = Number(frameSelect.value);
    renderActFrame(view, act, spr, actionIndex, frameIndex);
  });
  controls.append(actionSelect, frameSelect, play);
  host.replaceChildren(controls, view);
  draw();
  const note = document.createElement("small");
  note.textContent =
    "ACT " + ((act.version >> 8) + (act.version & 255) / 10).toFixed(1) + " · " + act.actions.length + " actions · " + act.events.length + " events";
  host.prepend(note);
}

/**
 * Renders the searchable GRF Inspector, Supabase Diff & ZIP Batch Exporter using the mounted GrfVirtualFileSystem.
 */
export function renderGrfInspector(container, vfs, { onPickGrf } = {}) {
  if (!container) return;
  if (!vfs.mounted) {
    container.replaceChildren();
    const note = document.createElement("div");
    note.className = "ro-empty-note";
    note.innerHTML =
      "<strong>ยังไม่ได้เชื่อมต่อ GRF</strong><br />เลือกไฟล์ GRF จากเครื่อง หรือเชื่อมต่อ GRF ที่เก็บไว้ใน Tigris ก่อนตรวจสอบ Resource Mapping";
    if (typeof onPickGrf === "function") {
      const pickBtn = document.createElement("button");
      pickBtn.type = "button";
      pickBtn.className = "btn-primary";
      pickBtn.style.marginTop = "10px";
      pickBtn.textContent = "＋ เลือกไฟล์ GRF จากเครื่อง";
      pickBtn.addEventListener("click", onPickGrf);
      note.append(document.createElement("br"), pickBtn);
    }
    container.append(note);
    return;
  }

  container.replaceChildren();
  const localData = { ...vfs.getLocalEntries(), entries: [...vfs.pathMap.values()], uniqueCount: vfs.totalEntries, rawFileCount: vfs.totalEntries };
  const mapper = new RoResourceMapper(vfs);
  const mappingReport = mapper.inspect();
  const localNames = vfs.archives.map(a => a.file?.name || a.key || "remote-grf").join(", ");

  const summary = document.createElement("p");
  summary.className = "grf-summary";
  summary.textContent = `Mounted ${vfs.archives.length} GRF (${localNames}) · ${localData.uniqueCount.toLocaleString()} ไฟล์ใน VFS Index · Local/Remote byte-range`;

  // 4-metric comparison grid (Total / Existing / Missing / Changed)
  const statsGrid = document.createElement("div");
  statsGrid.className = "grf-stats-grid";
  const makeStatCard = (label, key) => {
    const card = document.createElement("div");
    card.className = "grf-stat-card";
    card.dataset.kind = key;
    const val = document.createElement("strong");
    val.textContent = "-";
    const lbl = document.createElement("small");
    lbl.textContent = label;
    card.append(val, lbl);
    return { card, val };
  };
  const cardTotal = makeStatCard("ทั้งหมดใน GRF", "total");
  const cardExisting = makeStatCard("มีแล้วใน Supabase", "existing");
  const cardMissing = makeStatCard("ไฟล์ที่ขาด", "missing");
  const cardChanged = makeStatCard("ไฟล์เปลี่ยนแปลง", "changed");
  cardTotal.val.textContent = localData.uniqueCount.toLocaleString();
  statsGrid.append(cardTotal.card, cardExisting.card, cardMissing.card, cardChanged.card);

  const search = document.createElement("input");
  search.type = "search";
  search.className = "grf-search";
  search.placeholder = "ค้นหาไฟล์ใน GRF เช่น poring.spr, prontera.gat, .rsm, .bmp, ภาษาไทย/เกาหลี";

  let activePreset = "all";
  let activeStatus = "missing";

  const quick = document.createElement("div");
  quick.className = "grf-quick-filters";
  const presetButtons = [];
  const presets = [
    ["ทั้งหมด", "all"],
    ["จำเป็นต่อเกม", "essential"],
    ["SPR", ".spr"],
    ["ACT", ".act"],
    ["RSW", ".rsw"],
    ["GND", ".gnd"],
    ["GAT", ".gat"],
    ["RSM/RSM2", "rsm"],
    ["Textures", "textures"],
    ["Item Icons", "유저인터페이스/item/"],
    ["Data/Config", "data_cfg"]
  ];
  for (const [label, preset] of presets) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (preset === activePreset) b.classList.add("active");
    b.addEventListener("click", () => {
      activePreset = preset;
      presetButtons.forEach(btn => btn.classList.toggle("active", btn === b));
      if (preset.startsWith(".") || preset.includes("/")) {
        search.value = preset;
      } else if (search.value && presets.some(([, p]) => p === search.value)) {
        search.value = "";
      }
      renderList();
    });
    presetButtons.push(b);
    quick.append(b);
  }

  const statusFilters = document.createElement("div");
  statusFilters.className = "grf-quick-filters grf-status-filters";
  const statusButtons = new Map();
  for (const [key, label] of [
    ["missing", "เฉพาะที่ขาด"],
    ["changed", "เปลี่ยนแปลง"],
    ["existing", "มีแล้ว"],
    ["all", "ทั้งหมด"]
  ]) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (key === activeStatus) b.classList.add("active");
    b.addEventListener("click", () => {
      activeStatus = key;
      for (const [k, btn] of statusButtons) btn.classList.toggle("active", k === activeStatus);
      renderList();
    });
    statusButtons.set(key, b);
    statusFilters.append(b);
  }

  const batchControls = document.createElement("div");
  batchControls.className = "grf-batch-controls";

  const extSelect = document.createElement("select");
  extSelect.className = "grf-ext-select";
  extSelect.setAttribute("aria-label", "เลือกชนิดไฟล์สำหรับดาวน์โหลด ZIP");

  const includeChangedLabel = document.createElement("label");
  includeChangedLabel.className = "grf-checkbox-label";
  const includeChangedCheck = document.createElement("input");
  includeChangedCheck.type = "checkbox";
  includeChangedCheck.checked = false;
  includeChangedLabel.append(includeChangedCheck, document.createTextNode("รวมไฟล์ที่เปลี่ยนแปลงใน ZIP"));

  const batchButton = document.createElement("button");
  batchButton.type = "button";
  batchButton.className = "grf-batch-button";
  batchButton.textContent = "กำลังตรวจสอบคลังไฟล์...";
  batchButton.disabled = true;

  const directSyncButton = document.createElement("button");
  directSyncButton.type = "button";
  directSyncButton.className = "btn-secondary";
  directSyncButton.hidden = true;
  directSyncButton.textContent = "นำเข้าชุดนี้ขึ้น Supabase ทันที (Resumable)";

  const resetSessionButton = document.createElement("button");
  resetSessionButton.type = "button";
  resetSessionButton.className = "btn-secondary small";
  resetSessionButton.hidden = sessionDownloadState.downloadedPaths.size === 0;
  resetSessionButton.textContent = "ล้างประวัติชุดที่โหลดในรอบนี้";

  const progressWrap = document.createElement("div");
  progressWrap.className = "progress-wrap";
  progressWrap.hidden = true;
  const progressBar = document.createElement("div");
  progressBar.className = "progress-bar";
  const progressFill = document.createElement("div");
  progressFill.className = "progress-fill";
  progressBar.append(progressFill);
  const progressText = document.createElement("small");
  progressWrap.append(progressBar, progressText);

  batchControls.append(extSelect, includeChangedLabel, batchButton, directSyncButton, resetSessionButton);

  const inventoryStatus = document.createElement("p");
  inventoryStatus.className = "grf-summary";
  inventoryStatus.textContent = "กำลังเทียบรายการใน GRF กับ Supabase ro-assets และ ro_asset_manifest...";
  const list = document.createElement("div");
  list.className = "grf-entry-list";

  let inventoryReady = false;
  let classification = classifyGrfInventory(localData.entries, [], null);
  let filteredItems = [];
  let isGmUser = false;

  const matchesPresetAndQuery = item => {
    const lower = item.normPath;
    if (activePreset === "essential" && !item.essential) return false;
    if (activePreset === "rsm" && !lower.endsWith(".rsm") && !lower.endsWith(".rsm2")) return false;
    if (activePreset === "textures" && !TEXTURE_EXTS.has(item.ext.toLowerCase())) return false;
    if (activePreset === "data_cfg" && !DATA_EXTS.has(item.ext.toLowerCase())) return false;

    const q = search.value.trim().toLowerCase();
    if (q && !lower.includes(q)) return false;
    return true;
  };

  const refreshExtOptions = scopedItems => {
    const counts = new Map();
    const includeChanged = includeChangedCheck.checked;
    for (const item of scopedItems) {
      if (item.status !== "missing" && !(includeChanged && item.status === "changed")) continue;
      if (sessionDownloadState.downloadedPaths.has(item.normPath)) continue;
      counts.set(item.ext, (counts.get(item.ext) || 0) + 1);
    }
    const prev = extSelect.value;
    extSelect.replaceChildren();
    const autoOpt = document.createElement("option");
    autoOpt.value = "";
    autoOpt.textContent = "อัตโนมัติ (ตามชนิดแรกที่ขาด)";
    extSelect.append(autoOpt);

    const priorityOrder = ["SPR", "ACT", "RSW", "GND", "GAT", "RSM", "RSM2", "BMP", "TGA", "PNG", "LUB", "TXT"];
    const sorted = [...counts.entries()].sort((a, b) => {
      const ia = priorityOrder.indexOf(a[0]);
      const ib = priorityOrder.indexOf(b[0]);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return b[1] - a[1];
    });

    for (const [ext, count] of sorted) {
      const opt = document.createElement("option");
      opt.value = ext;
      const batches = Math.ceil(count / MAX_ZIP_BATCH_FILES);
      opt.textContent = `${ext} · ${count.toLocaleString()} ไฟล์ (${batches} ชุด)`;
      extSelect.append(opt);
    }
    if (prev && counts.has(prev)) extSelect.value = prev;
  };

  const getNextBatch = () => {
    const scoped = classification.items.filter(matchesPresetAndQuery);
    return selectBatchEntries(scoped, {
      extension: extSelect.value || null,
      downloadedPaths: sessionDownloadState.downloadedPaths,
      includeChanged: includeChangedCheck.checked,
      maxFiles: MAX_ZIP_BATCH_FILES
    });
  };

  const updateDownloadButton = () => {
    const scoped = classification.items.filter(matchesPresetAndQuery);
    refreshExtOptions(scoped);
    const { extension, items: subset } = getNextBatch();
    const nextNumber = extension ? (sessionDownloadState.batchNumbers.get(extension) || 0) + 1 : 0;

    batchButton.disabled = !inventoryReady || subset.length === 0;
    batchButton.textContent = subset.length
      ? `ดาวน์โหลด ${extension}-${nextNumber}.zip (${subset.length} ไฟล์)`
      : "ไม่มีไฟล์ที่ยังขาดในตัวกรองนี้";

    directSyncButton.hidden = !isGmUser;
    directSyncButton.disabled = !inventoryReady || subset.length === 0;
    resetSessionButton.hidden = sessionDownloadState.downloadedPaths.size === 0;

    let fMissing = 0,
      fChanged = 0,
      fExisting = 0;
    for (const item of scoped) {
      if (item.status === "missing") fMissing++;
      else if (item.status === "changed") fChanged++;
      else fExisting++;
    }
    statusButtons.get("missing").textContent = `ขาด (${fMissing.toLocaleString()})`;
    statusButtons.get("changed").textContent = `เปลี่ยนแปลง (${fChanged.toLocaleString()})`;
    statusButtons.get("existing").textContent = `มีแล้ว (${fExisting.toLocaleString()})`;
    statusButtons.get("all").textContent = `ทั้งหมด (${scoped.length.toLocaleString()})`;
  };

  const renderList = () => {
    const scoped = classification.items.filter(matchesPresetAndQuery);
    filteredItems = scoped.filter(item => {
      if (activeStatus !== "all" && item.status !== activeStatus) return false;
      if (activeStatus === "missing" && sessionDownloadState.downloadedPaths.has(item.normPath)) return false;
      return true;
    });

    cardTotal.val.textContent = classification.totalUnique.toLocaleString();
    cardExisting.val.textContent = classification.existingCount.toLocaleString();
    cardMissing.val.textContent = classification.missingCount.toLocaleString();
    cardChanged.val.textContent = classification.changedCount.toLocaleString();

    list.replaceChildren();
    updateDownloadButton();

    if (!inventoryReady) {
      list.textContent = "กำลังอ่านรายการจาก Supabase ro_asset_manifest และ ro-assets...";
      return;
    }
    if (!filteredItems.length) {
      list.textContent = "ไม่พบไฟล์ที่ตรงตามเงื่อนไขในตัวกรองนี้";
      return;
    }

    for (const ref of filteredItems.slice(0, 80)) {
      const { archive, entry, status, remoteSize } = ref;
      const item = document.createElement("div");
      item.className = "grf-entry";

      const head = document.createElement("div");
      head.className = "grf-entry-head";
      const title = document.createElement("span");
      title.textContent = `${entry.name} (${archive.file.name})`;

      const badge = document.createElement("em");
      badge.className = `grf-badge badge-${status}`;
      badge.textContent = status === "existing" ? "มีแล้ว" : status === "changed" ? "เปลี่ยนแปลง" : "ขาด";
      head.append(title, badge);

      const meta = document.createElement("small");
      const changeNote = status === "changed" && remoteSize !== null ? ` · ในคลัง ${remoteSize.toLocaleString()} bytes` : "";
      meta.textContent = `${entry.realSize.toLocaleString()} bytes${changeNote} · offset ${entry.dataOffset}`;

      const rowActions = document.createElement("div");
      rowActions.className = "grf-quick-filters";

      const dl = document.createElement("button");
      dl.type = "button";
      dl.className = "grf-download";
      dl.textContent = "ดึงไฟล์";
      dl.addEventListener("click", async () => {
        dl.disabled = true;
        dl.textContent = "กำลังคลายบีบอัด...";
        try {
          const data = await vfs.readEntry(archive, entry, { skipCache: true });
          downloadBlob(new Blob([data]), safeDownloadName(entry.name));
          dl.textContent = "บันทึกแล้ว";
        } catch (err) {
          dl.textContent = "ผิดพลาด: " + err.message;
        } finally {
          dl.disabled = false;
        }
      });
      rowActions.append(dl);

      const lower = entry.name.toLowerCase();
      const previewHost = document.createElement("div");

      if (lower.endsWith(".spr") || lower.endsWith(".act")) {
        const pv = document.createElement("button");
        pv.type = "button";
        pv.className = "grf-download";
        pv.textContent = lower.endsWith(".spr") ? "ดูภาพ SPR" : "เล่นแอนิเมชัน ACT";
        pv.addEventListener("click", async () => {
          pv.disabled = true;
          try {
            if (lower.endsWith(".spr")) {
              const spr = decodeSpr(await vfs.readEntry(archive, entry));
              previewHost.className = "grf-spr-preview";
              renderSprPreview(previewHost, spr);
            } else {
              const sprPath = normalizeGrfPath(entry.name).replace(/\.act$/i, ".spr");
              const sprRef = vfs.resolve(sprPath);
              if (!sprRef) throw new Error("ไม่พบไฟล์ SPR คู่กัน");
              const [actBuf, sprBuf] = await Promise.all([
                vfs.readEntry(archive, entry),
                vfs.readEntry(sprRef.archive, sprRef.entry)
              ]);
              previewHost.className = "grf-spr-preview";
              renderActPreview(previewHost, decodeAct(actBuf), decodeSpr(sprBuf));
            }
          } catch (err) {
            previewHost.textContent = err.message;
          } finally {
            pv.disabled = false;
          }
        });
        rowActions.append(pv);
      } else if (lower.endsWith(".gat") || lower.endsWith(".gnd") || lower.endsWith(".rsw") || lower.endsWith(".rsm") || lower.endsWith(".rsm2")) {
        const pv = document.createElement("button");
        pv.type = "button";
        pv.className = "grf-download";
        pv.textContent = "Preview";
        pv.addEventListener("click", async () => {
          pv.disabled = true;
          try {
            const raw = await vfs.readEntry(archive, entry);
            previewHost.className = "grf-map-preview";
            if (lower.endsWith(".gat")) {
              const gat = decodeGat(raw);
              renderGatPreview(previewHost, gat);
            } else if (lower.endsWith(".gnd")) {
              const gnd = decodeGnd(raw);
              const pixels = new Map();
              for (let i = 0; i < Math.min(gnd.textures.length, 48); i++) {
                const hit = vfs.resolveByPrefixAndExtensions([gnd.textures[i], "data/texture/" + gnd.textures[i]]);
                if (hit) {
                  try {
                    const texRaw = await vfs.readEntry(hit.archive, hit.entry);
                    pixels.set(i, await decodeImageAsset(texRaw, hit.entry.name));
                  } catch {}
                }
              }
              renderGndPreview(previewHost, gnd, pixels);
            } else if (lower.endsWith(".rsw")) {
              const rsw = decodeRsw(raw);
              previewHost.textContent = `RSW ${rsw.version} · models ${rsw.objectCounts.model} · lights ${rsw.objectCounts.light}`;
            } else {
              const rsm = decodeRsm(raw);
              renderRsmWireframe(previewHost, rsm);
            }
          } catch (err) {
            previewHost.textContent = err.message;
          } finally {
            pv.disabled = false;
          }
        });
        rowActions.append(pv);
      }

      item.append(head, meta, rowActions, previewHost);
      list.append(item);
    }

    if (filteredItems.length > 80) {
      const more = document.createElement("small");
      more.className = "grf-summary";
      more.textContent = `แสดง 80 รายการแรก จากทั้งหมด ${filteredItems.length.toLocaleString()} รายการ — ใช้ช่องค้นหาหรือดาวน์โหลดเป็นชุด ZIP ได้เลย`;
      list.append(more);
    }
  };

  const refreshSupabaseComparison = async () => {
    inventoryReady = false;
    updateDownloadButton();
    try {
      const [records, bucketInfo, userRes] = await Promise.all([
        fetchRoAssetManifest(),
        fetchRoBucketInventory(),
        supabase ? supabase.auth.getUser().catch(() => ({ data: { user: null } })) : Promise.resolve({ data: { user: null } })
      ]);
      const userEmail = (userRes?.data?.user?.email || "").toLowerCase();
      isGmUser = Boolean(userEmail && userEmail === GM_EMAIL);

      classification = classifyGrfInventory(localData.entries, records, bucketInfo);
      inventoryReady = true;

      const bucketText = !supabase
        ? "ยังไม่ได้ตั้งค่า Supabase Client (เทียบแบบออฟไลน์: แสดงไฟล์ทั้งหมดเป็นไฟล์ที่ขาด)"
        : bucketInfo.complete
          ? `ro_asset_manifest: ${records.length.toLocaleString()} รายการ · ro-assets bucket: ${bucketInfo.scannedCount.toLocaleString()} ไฟล์ (ตรวจครบ)`
          : bucketInfo.reachable
            ? `ro_asset_manifest: ${records.length.toLocaleString()} รายการ · ro-assets bucket: เชื่อมต่อแล้ว`
            : `ro_asset_manifest: ${records.length.toLocaleString()} รายการ · ro-assets: ${bucketInfo.error || "ตรวจสอบจาก Manifest"}`;

      inventoryStatus.textContent =
        `${bucketText} · ดาวน์โหลดแล้วในรอบนี้ ${sessionDownloadState.downloadedPaths.size.toLocaleString()} ไฟล์ (ไม่ซ้ำภายใน ZIP และระหว่างชุด)`;
      renderList();
    } catch (error) {
      inventoryStatus.textContent = "อ่านคลังถาวรไม่ได้: " + error.message + " · กรุณาเข้าสู่ระบบก่อนตรวจไฟล์ซ้ำ";
      batchButton.textContent = "ตรวจคลังถาวรไม่สำเร็จ";
    }
  };

  batchButton.addEventListener("click", async () => {
    const { extension: batchType, items: subset } = getNextBatch();
    if (!subset.length || !batchType) return;
    batchButton.disabled = true;
    progressWrap.hidden = false;
    progressFill.style.width = "0%";
    try {
      const files = [];
      const pathsInZip = new Set();
      for (let i = 0; i < subset.length; i++) {
        const pct = Math.round(((i + 1) / subset.length) * 100);
        progressFill.style.width = `${pct}%`;
        progressText.textContent = `กำลังอ่านแบบ Blob.slice() สำหรับ ${batchType} (${i + 1}/${subset.length}): ${subset[i].entry.name}`;
        batchButton.textContent = `กำลังดึง ${batchType} ${i + 1}/${subset.length}...`;

        const { archive, entry, normPath } = subset[i];
        if (pathsInZip.has(normPath) || sessionDownloadState.downloadedPaths.has(normPath)) continue;
        pathsInZip.add(normPath);
        files.push({ name: entry.name, data: await vfs.readEntry(archive, entry, { skipCache: true }) });
      }
      if (!files.length) throw new Error("ชุดนี้ไม่มีไฟล์ใหม่ที่ไม่ซ้ำ");
      const nextNumber = (sessionDownloadState.batchNumbers.get(batchType) || 0) + 1;
      const zipName = `${batchType}-${nextNumber}.zip`;
      const zipBlob = makeStoredZip(files);
      files.length = 0; // Release extracted buffers promptly for low-RAM devices
      downloadBlob(zipBlob, zipName);
      for (const normPath of pathsInZip) sessionDownloadState.downloadedPaths.add(normPath);
      sessionDownloadState.batchNumbers.set(batchType, nextNumber);
      progressText.textContent = `สร้าง ${zipName} สำเร็จ (${pathsInZip.size} ไฟล์ไม่ซ้ำ)`;
      renderList();
    } catch (err) {
      progressText.textContent = "ผิดพลาด: " + err.message;
      batchButton.textContent = "ผิดพลาด: " + err.message;
    } finally {
      updateDownloadButton();
    }
  });

  directSyncButton.addEventListener("click", async () => {
    const { extension: batchType, items: subset } = getNextBatch();
    if (!subset.length) return;
    directSyncButton.disabled = true;
    batchButton.disabled = true;
    progressWrap.hidden = false;
    progressFill.style.width = "0%";
    try {
      const res = await importGrfEntriesToLibrary(subset, vfs, info => {
        const pct = info.total ? Math.round((info.done / info.total) * 100) : 0;
        progressFill.style.width = `${pct}%`;
        const stage = info.stage === "uploading" ? "อัปโหลดเข้า ro-assets" : info.stage === "manifest" ? "บันทึก ro_asset_manifest" : "อ่าน GRF";
        progressText.textContent = `${stage} · ${info.done}/${info.total} · ${info.path}`;
      });
      progressText.textContent = `นำเข้า ${batchType} สำเร็จ ${res.count} ไฟล์ (ข้ามซ้ำ ${res.skipped} ไฟล์) · บันทึก Manifest ทันที`;
      await refreshSupabaseComparison();
    } catch (err) {
      progressText.textContent = "นำเข้าไม่ครบ (สามารถกดทำต่อได้แบบ Resumable): " + err.message;
    } finally {
      directSyncButton.disabled = false;
      updateDownloadButton();
    }
  });

  resetSessionButton.addEventListener("click", () => {
    resetInspectorDownloadSession();
    renderList();
  });

  search.addEventListener("input", renderList);
  extSelect.addEventListener("change", updateDownloadButton);
  includeChangedCheck.addEventListener("change", renderList);

  const mappingSummary = document.createElement("section");
  mappingSummary.className = "ro-empty-note";
  const mappingTitle = document.createElement("strong");
  mappingTitle.textContent = "Resource Mapping · ตรวจจาก Index ของ GRF จริง";
  const mappingStats = document.createElement("p");
  mappingStats.textContent =
    `แผนที่พบ ${mappingReport.maps.discovered} (ครบ RSW/GND/GAT ${mappingReport.maps.complete}, ไม่ครบ ${mappingReport.maps.incomplete}) · SPR ${mappingReport.counts.spr} · ACT ${mappingReport.counts.act} · เสียง ${mappingReport.counts.audio}`;
  const mappingPolicy = document.createElement("small");
  mappingPolicy.textContent = "จับคู่ด้วย Virtual Path แบบตรงกันเท่านั้น · ไม่สุ่มใช้ภาพแทน · ไม่จับคู่จากชื่อไฟล์ซ้ำต่างโฟลเดอร์";
  mappingSummary.append(mappingTitle, mappingStats, mappingPolicy);

  container.append(summary, mappingSummary, statsGrid, search, quick, statusFilters, batchControls, progressWrap, inventoryStatus, list);
  refreshSupabaseComparison();
}
