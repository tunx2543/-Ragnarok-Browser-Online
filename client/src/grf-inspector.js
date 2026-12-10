import { decodeGat, decodeGnd, decodeImageAsset, decodeRsw, renderGatPreview, renderGndPreview } from "./ro-map-assets.js";
import { decodeRsm, renderRsmWireframe } from "./ro-model-assets.js";
import { decodeAct, decodeSpr, sprSpriteCanvas } from "./ro-sprite-assets.js";
import { normalizeGrfPath } from "./grf-reader.js";
import { fetchRoAssetManifest } from "./ro-asset-library.js";

function safeDownloadName(path) {
  return path.replace(/\\/g, "/").split("/").pop().replace(/[^a-zA-Z0-9._-ก-๙]/g, "_") || "grf-entry.bin";
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function safeArchivePath(path) {
  const parts = String(path)
    .replace(/\\/g, "/")
    .split("/")
    .filter(part => part && part !== "." && part !== ".." && !/^[a-zA-Z]:$/.test(part));
  return parts.join("/") || "grf-entry.bin";
}

function makeStoredZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const usedNames = new Map();
  for (const file of files) {
    let safeName = safeArchivePath(file.name);
    const count = usedNames.get(safeName) || 0;
    usedNames.set(safeName, count + 1);
    if (count) {
      const dot = safeName.lastIndexOf(".");
      safeName =
        dot > safeName.lastIndexOf("/")
          ? safeName.slice(0, dot) + "_" + (count + 1) + safeName.slice(dot)
          : safeName + "_" + (count + 1);
    }
    const name = encoder.encode(safeName);
    const data = new Uint8Array(file.data);
    const crc = crc32(data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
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
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  return new Blob([...localParts, ...centralParts, end], { type: "application/zip" });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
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
 * Renders the searchable GRF Inspector & ZIP exporter using the mounted GrfVirtualFileSystem.
 */
export function renderGrfInspector(container, vfs) {
  if (!vfs.mounted) {
    container.innerHTML = `<div class="ro-empty-note">กรุณาเลือกไฟล์ data.grf หรือ official_data.grf จากเครื่องก่อนเพื่อค้นหาและแตกไฟล์ต้นฉบับ</div>`;
    return;
  }

  container.replaceChildren();
  const summary = document.createElement("p");
  summary.className = "grf-summary";
  summary.textContent = `Mounted ${vfs.archives.length} GRF (${vfs.totalEntries.toLocaleString()} entries) · คลิกดึงไฟล์หรือดู Preview โดยไม่อัปโหลด`;

  const search = document.createElement("input");
  search.type = "search";
  search.className = "grf-search";
  search.placeholder = "ค้นหาไฟล์ใน GRF เช่น poring.spr, prontera.gat, .rsm, .bmp";

  const quick = document.createElement("div");
  quick.className = "grf-quick-filters";
  for (const [label, q] of [
    ["SPR", ".spr"],
    ["ACT", ".act"],
    ["Maps (GAT)", ".gat"],
    ["Ground (GND)", ".gnd"],
    ["World (RSW)", ".rsw"],
    ["3D Models (RSM)", ".rsm"],
    ["Item Icons", "유저인터페이스/item/"]
  ]) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", () => {
      search.value = q;
      renderList();
    });
    quick.append(b);
  }

  const batchButton = document.createElement("button");
  batchButton.type = "button";
  batchButton.className = "grf-batch-button";
  batchButton.textContent = "กำลังตรวจสอบคลังไฟล์...";
  batchButton.disabled = true;

  const inventoryStatus = document.createElement("p");
  inventoryStatus.className = "grf-summary";
  inventoryStatus.textContent = "กำลังเทียบรายการใน GRF กับคลังถาวร...";
  const list = document.createElement("div");
  list.className = "grf-entry-list";

  let knownAssets = new Map();
  let inventoryReady = false;
  let currentMissing = [];
  const downloadedPaths = new Set();
  const batchNumbers = new Map();

  const entryExtension = (entry) => {
    const match = normalizeGrfPath(entry.name).match(/\.([^.\/]+)$/);
    return (match?.[1] || "FILE").toUpperCase();
  };

  const nextBatch = () => {
    if (!currentMissing.length) return [];
    const firstType = entryExtension(currentMissing[0].entry);
    return currentMissing.filter(({ entry }) => entryExtension(entry) === firstType).slice(0, 30);
  };

  const updateDownloadButton = () => {
    const subset = nextBatch();
    const type = subset.length ? entryExtension(subset[0].entry) : "";
    const nextNumber = type ? (batchNumbers.get(type) || 0) + 1 : 0;
    batchButton.disabled = !inventoryReady || subset.length === 0;
    batchButton.textContent = subset.length
      ? `ดาวน์โหลด ${type}-${nextNumber}.zip (${subset.length} ไฟล์)`
      : "ไม่มีไฟล์ที่ยังขาดในผลการค้นหานี้";
    const allMatches = vfs.findEntries(search.value.trim(), Number.MAX_SAFE_INTEGER);
    inventoryStatus.textContent = inventoryReady
      ? `ผลค้นหา ${allMatches.length.toLocaleString()} รายการ · ยังขาด ${currentMissing.length.toLocaleString()} · ดาวน์โหลดแล้วในรอบนี้ ${downloadedPaths.size.toLocaleString()} · ข้ามไฟล์ซ้ำตาม Path`
      : "กำลังตรวจสอบคลังถาวร...";
  };

  const renderList = () => {
    const q = search.value.trim();
    const matches = vfs.findEntries(q, Number.MAX_SAFE_INTEGER);
    const uniquePaths = new Set();
    currentMissing = matches.filter(({ entry }) => {
      const path = normalizeGrfPath(entry.name).toLowerCase();
      if (uniquePaths.has(path) || downloadedPaths.has(path)) return false;
      uniquePaths.add(path);
      const storedSize = knownAssets.get(path);
      return storedSize === undefined || storedSize !== Number(entry.realSize);
    });
    list.replaceChildren();
    updateDownloadButton();
    if (!inventoryReady) {
      list.textContent = "กำลังอ่านรายการคลังถาวร...";
      return;
    }
    if (!currentMissing.length) {
      list.textContent = "ไม่พบไฟล์ที่ยังขาดในคลังสำหรับคำค้นนี้";
      return;
    }

    for (const ref of currentMissing.slice(0, 80)) {
      const { archive, entry } = ref;
      const item = document.createElement("div");
      item.className = "grf-entry";

      const title = document.createElement("span");
      title.textContent = `${entry.name} (${archive.file.name})`;
      const meta = document.createElement("small");
      meta.textContent = `${entry.realSize.toLocaleString()} bytes · offset ${entry.dataOffset}`;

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
          const data = await vfs.readEntry(archive, entry);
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

      item.append(title, meta, rowActions, previewHost);
      list.append(item);
    }
  };

  batchButton.addEventListener("click", async () => {
    const subset = nextBatch();
    if (!subset.length) return;
    const batchType = entryExtension(subset[0].entry);
    batchButton.disabled = true;
    try {
      const files = [];
      const pathsInZip = new Set();
      for (let i = 0; i < subset.length; i++) {
        batchButton.textContent = `กำลังดึง ${batchType} ${i + 1}/${subset.length}...`;
        const { archive, entry } = subset[i];
        const path = normalizeGrfPath(entry.name).toLowerCase();
        if (pathsInZip.has(path)) continue;
        pathsInZip.add(path);
        files.push({ name: entry.name, data: await vfs.readEntry(archive, entry) });
      }
      if (!files.length) throw new Error("ชุดนี้ไม่มีไฟล์ใหม่ที่ไม่ซ้ำ");
      const nextNumber = (batchNumbers.get(batchType) || 0) + 1;
      downloadBlob(makeStoredZip(files), `${batchType}-${nextNumber}.zip`);
      for (const file of files) downloadedPaths.add(normalizeGrfPath(file.name).toLowerCase());
      batchNumbers.set(batchType, nextNumber);
      renderList();
    } catch (err) {
      batchButton.textContent = "ผิดพลาด: " + err.message;
    } finally {
      updateDownloadButton();
    }
  });

  search.addEventListener("input", renderList);
  container.append(summary, search, quick, inventoryStatus, batchButton, list);
  (async () => {
    try {
      const records = await fetchRoAssetManifest();
      knownAssets = new Map(records.map(row => [normalizeGrfPath(row.path).toLowerCase(), Number(row.size_bytes)]));
      inventoryReady = true;
      renderList();
    } catch (error) {
      inventoryStatus.textContent = "อ่านคลังถาวรไม่ได้: " + error.message + " · กรุณาเข้าสู่ระบบก่อนตรวจไฟล์ซ้ำ";
      batchButton.textContent = "ตรวจคลังถาวรไม่สำเร็จ";
    }
  })();
}
