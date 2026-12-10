import "./style.css";
import { supabase, supabaseReady } from "./supabase.js";
import { decodeGat, decodeGnd, decodeRsw, decodeTga, renderGatPreview, renderGndPreview } from "./ro-map-assets.js";
import { decodeRsm, renderRsmWireframe } from "./ro-model-assets.js";
import { extractGrfEntry } from "./grf-reader.js";
import {
  makeArchiveCacheKey, getCachedArchiveIndex, putCachedArchiveIndex,
  getCachedAsset, putCachedAsset, getAssetCacheStats, clearAssetCache,
  requestPersistentStorage, getStorageEstimate
} from "./grf-cache.js";

const app = document.querySelector("#app");
app.innerHTML = `
  <main class="shell">
    <header class="topbar">
      <div class="brand"><span class="brand-mark">RO</span><div><strong>Ragnarok Online</strong><small>Browser Edition · Pre-Renewal</small></div></div>
      <span class="status"><i></i> SUPABASE AUTH</span>
    </header>
    <section class="hero">
      <p class="eyebrow">CLASSIC MMORPG · PRE-RENEWAL TARGET</p>
      <h1>Adventure begins<br /><em>in your browser.</em></h1>
      <p class="intro">Ragnarok Online สำหรับเล่นผ่านเว็บบนมือถือและคอมพิวเตอร์</p>
    </section>
    <section class="auth-panel">
      <div class="auth-copy"><p class="eyebrow">PLAYER ACCOUNT</p><h2>บัญชีผู้เล่น</h2><p>สมัครสมาชิกหรือเข้าสู่ระบบด้วยอีเมลผ่าน Supabase Auth</p></div>
      <form id="auth-form">
        <label>อีเมล<input id="email" type="email" autocomplete="email" required placeholder="player@example.com" /></label>
        <label>รหัสผ่าน<input id="password" type="password" autocomplete="current-password" minlength="8" required placeholder="อย่างน้อย 8 ตัวอักษร" /></label>
        <div class="actions"><button type="submit" id="login">เข้าสู่ระบบ</button><button type="button" class="secondary" id="signup">สมัครสมาชิก</button></div>
        <p id="auth-message" role="status">กำลังตรวจสอบการตั้งค่าระบบ...</p>
      </form>
    </section>
    <section class="asset-panel" id="asset-import">
      <div class="auth-copy"><p class="eyebrow">CLIENT DATA</p><h2>ตรวจสอบไฟล์ GRF</h2><p>เลือก data.grf และ official_data.grf จากเครื่องเพื่อค้นหาและดึงไฟล์ต้นฉบับเป็นรายไฟล์ในเบราว์เซอร์ ข้อมูล GRF จะไม่ถูกอัปโหลด</p></div>
      <label class="archive-picker" for="grf-files"><strong>＋ เลือกไฟล์ GRF</strong><small>รองรับเลือกหลายไฟล์พร้อมกัน · อ่านรายการและดึงไฟล์ที่เลือก</small><input id="grf-files" type="file" accept=".grf,.gpf" multiple /></label>
      <div class="grf-cache-tools">
        <span id="grf-cache-status" role="status">กำลังตรวจสอบพื้นที่ Cache...</span>
        <button type="button" id="grf-cache-clear" class="grf-download">ล้าง Cache ที่บันทึกไว้</button>
      </div>
      <div id="grf-results" class="grf-results" aria-live="polite">ยังไม่ได้เลือกไฟล์</div>
      <p class="asset-note">ไฟล์ต้นฉบับยังอยู่ในเครื่อง ระบบคลายบีบอัดเฉพาะไฟล์ที่กดดาวน์โหลด รองรับการถอดรหัส GRF แบบ legacy; รูปแบบเข้ารหัสเฉพาะไคลเอนต์และ LZMA ยังอาจไม่รองรับ</p>
    </section>
    <section class="account-panel" id="account-panel" hidden>
      <div><p class="eyebrow">SIGNED IN</p><h2 id="player-email"></h2><p id="link-status"></p></div>
      <button type="button" class="secondary" id="logout">ออกจากระบบ</button>
      <div class="account-data"><h3>ประกาศจาก GM</h3><div id="announcements">กำลังโหลด...</div><h3>บัญชีเกม</h3><pre id="profile-data">กำลังโหลด...</pre></div>
    </section>
    <section class="status-grid" aria-label="Project components">
      <article><span>01</span><strong>Supabase Auth</strong><small>บัญชีและ session ผู้เล่น</small></article>
      <article><span>02</span><strong>rAthena</strong><small>Gameplay authoritative · ยังไม่เชื่อม DB</small></article>
      <article><span>03</span><strong>WebSocket Proxy</strong><small>ต้องตั้งค่าตาม packet/client version</small></article>
      <article><span>04</span><strong>Game Assets</strong><small>นำเข้า GRF/SPR/ACT/MAP ที่ได้รับอนุญาต</small></article>
    </section>
    <footer>Ragnarok Browser Online · Development build</footer>
  </main>
`;

const message = (value, error = false) => {
  const node = document.querySelector("#auth-message");
  node.textContent = value;
  node.dataset.error = error ? "true" : "false";
};
const authForm = document.querySelector("#auth-form");
const email = document.querySelector("#email");
const password = document.querySelector("#password");

async function loadAccount(session) {
  document.querySelector("#auth-form").hidden = true;
  document.querySelector("#account-panel").hidden = false;
  document.querySelector("#player-email").textContent = session.user.email || "Player";
  const headers = { Authorization: `Bearer ${session.access_token}` };
  const [me, announcements] = await Promise.all([
    fetch("/api/me", { headers }).then(r => r.json()),
    fetch("/api/announcements").then(r => r.json())
  ]);
  document.querySelector("#link-status").textContent = me.rathenaLinked
    ? `เชื่อม rAthena Account ID: ${me.profile.rathena_account_id}`
    : "บัญชี Supabase พร้อมแล้ว แต่ยังไม่ได้เชื่อมบัญชี rAthena";
  document.querySelector("#profile-data").textContent = JSON.stringify(me.profile || { status: "รอการเชื่อมบัญชี rAthena" }, null, 2);
  const list = document.querySelector("#announcements");
  list.replaceChildren();
  for (const item of (announcements.announcements || [])) {
    const card = document.createElement("article");
    const title = document.createElement("strong");
    const body = document.createElement("p");
    title.textContent = item.title;
    body.textContent = item.body;
    card.append(title, body);
    list.append(card);
  }
  if (!list.childElementCount) list.textContent = "ยังไม่มีประกาศ";
}
async function refresh() {
  if (!supabaseReady) {
    message("ยังไม่ได้ตั้งค่า VITE_SUPABASE_URL และ VITE_SUPABASE_PUBLISHABLE_KEY ใน Environment Variables", true);
    document.querySelector("#login").disabled = true;
    document.querySelector("#signup").disabled = true;
    return;
  }
  const { data: { session } } = await supabase.auth.getSession();
  if (session) {
    try { await loadAccount(session); }
    catch { message("เข้าสู่ระบบแล้ว แต่โหลดข้อมูล backend ไม่สำเร็จ", true); }
  }
}
authForm.addEventListener("submit", async event => {
  event.preventDefault();
  if (!supabase) return;
  message("กำลังเข้าสู่ระบบ...");
  const { error } = await supabase.auth.signInWithPassword({ email: email.value, password: password.value });
  if (error) return message(error.message, true);
  const { data: { session } } = await supabase.auth.getSession();
  if (session) await loadAccount(session);
});
document.querySelector("#signup").addEventListener("click", async () => {
  if (!supabase) return;
  message("กำลังสมัครสมาชิก...");
  const { data, error } = await supabase.auth.signUp({ email: email.value, password: password.value });
  if (error) return message(error.message, true);
  message(data.session ? "สมัครสมาชิกสำเร็จ" : "สมัครสำเร็จ กรุณาตรวจอีเมลเพื่อยืนยันบัญชี");
  if (data.session) await loadAccount(data.session);
});
document.querySelector("#logout").addEventListener("click", async () => {
  await supabase?.auth.signOut();
  document.querySelector("#account-panel").hidden = true;
  document.querySelector("#auth-form").hidden = false;
  message("ออกจากระบบแล้ว");
});
supabase?.auth.onAuthStateChange((_event, session) => {
  if (session) loadAccount(session).catch(() => {});
});
const grfInput = document.querySelector("#grf-files");
const grfResults = document.querySelector("#grf-results");
const selectedGrfFiles = new Map();
const archiveKeys = new WeakMap();
const cacheStatus = document.querySelector("#grf-cache-status");

async function archiveCacheKey(file) {
  if (!archiveKeys.has(file)) archiveKeys.set(file, await makeArchiveCacheKey(file));
  return archiveKeys.get(file);
}

async function extractCachedGrfEntry(file, entry) {
  const key = await archiveCacheKey(file);
  try {
    const cached = await getCachedAsset(key, entry.name);
    if (cached) return cached;
  } catch (error) {
    console.warn("GRF asset cache read failed:", error);
  }
  const data = await extractGrfEntry(file, entry);
  try {
    const result = await putCachedAsset(key, entry.name, data);
    if (!result.cached && cacheStatus) cacheStatus.textContent = result.reason;
  } catch (error) {
    if (cacheStatus) cacheStatus.textContent = "อ่านไฟล์ได้ แต่บันทึก Cache ไม่สำเร็จ: " + error.message;
  }
  return data;
}

async function refreshAssetCacheStatus() {
  if (!cacheStatus) return;
  try {
    const [stats, estimate] = await Promise.all([getAssetCacheStats(), getStorageEstimate()]);
    const mib = value => (value / 1024 / 1024).toFixed(1) + " MB";
    cacheStatus.textContent = `Cache ในเครื่อง: ${stats.archiveCount} GRF index · ${stats.entryCount.toLocaleString()} รายการ · ${stats.cachedAssetCount} ไฟล์ / ${mib(stats.cachedBytes)}`
      + (estimate?.quota ? ` · พื้นที่เบราว์เซอร์ ${mib(estimate.usage)} / ${mib(estimate.quota)}` : "");
  } catch (error) {
    cacheStatus.textContent = "IndexedDB ใช้งานไม่ได้: " + error.message;
  }
}

document.querySelector("#grf-cache-clear").addEventListener("click", async event => {
  const button = event.currentTarget;
  if (!confirm("ล้างดัชนี GRF และไฟล์ Asset ที่เก็บไว้ในเบราว์เซอร์หรือไม่? ไฟล์ GRF ต้นฉบับจะไม่ถูกลบ")) return;
  button.disabled = true;
  try {
    await clearAssetCache();
    await refreshAssetCacheStatus();
    button.textContent = "ล้าง Cache แล้ว";
  } catch (error) {
    button.textContent = "ล้างไม่สำเร็จ";
    if (cacheStatus) cacheStatus.textContent = error.message;
  } finally { button.disabled = false; }
});

requestPersistentStorage().then(result => {
  if (cacheStatus && result.supported && !result.persisted) {
    cacheStatus.textContent = "เบราว์เซอร์ยังไม่อนุญาต Persistent Storage · ข้อมูล Cache อาจถูกลบเมื่อพื้นที่เครื่องเต็ม";
  }
}).finally(refreshAssetCacheStatus);

function decodeGrfName(bytes) {
  try { return new TextDecoder("euc-kr").decode(bytes); }
  catch { return new TextDecoder().decode(bytes); }
}

async function readGrf300Table(file) {
  if (!("DecompressionStream" in window)) {
    throw new Error("เบราว์เซอร์นี้ไม่มี DecompressionStream กรุณาใช้ Chrome รุ่นใหม่");
  }
  const headerBuffer = await file.slice(0, 46).arrayBuffer();
  const header = new DataView(headerBuffer);
  const tableOffset = header.getBigUint64(30, true);
  const fileCount = header.getUint32(38, true);
  const tableStartBig = tableOffset + 46n;
  if (tableStartBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("ตำแหน่ง File Table เกินขอบเขตที่เบราว์เซอร์อ่านได้");
  const tableStart = Number(tableStartBig);
  if (tableStart < 46 || tableStart + 12 > file.size) throw new Error("ตำแหน่ง File Table อยู่นอกไฟล์");
  if (fileCount === 0 || fileCount > 2000000) throw new Error(`จำนวนรายการใน Header ผิดปกติ: ${fileCount.toLocaleString()}`);

  // GRF 0x300 stores a 4-byte prefix, then zlib table sizes and payload.
  const tableHeaderBuffer = await file.slice(tableStart, tableStart + 12).arrayBuffer();
  const tableHeader = new DataView(tableHeaderBuffer);
  const prefix = tableHeader.getUint32(0, true);
  const compressedSize = tableHeader.getUint32(4, true);
  const decompressedSize = tableHeader.getUint32(8, true);
  if (prefix !== 0) throw new Error(`ค่า prefix ของ File Table ไม่ถูกต้อง: ${prefix}`);
  if (!compressedSize || compressedSize > 256 * 1024 * 1024) throw new Error("ขนาดข้อมูลบีบอัดของ File Table ผิดปกติ");
  if (!decompressedSize || decompressedSize > 512 * 1024 * 1024) throw new Error("ขนาด File Table หลังคลายบีบอัดเกินขีดจำกัดความปลอดภัย");
  if (tableStart + 12 + compressedSize > file.size) throw new Error("ข้อมูล File Table ถูกตัดหรืออยู่นอกไฟล์");

  const compressed = await file.slice(tableStart + 12, tableStart + 12 + compressedSize).arrayBuffer();
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"));
  const tableBuffer = await new Response(stream).arrayBuffer();
  if (tableBuffer.byteLength !== decompressedSize) {
    throw new Error(`ขนาดหลังคลายบีบอัดไม่ตรงกัน: คาด ${decompressedSize.toLocaleString()} ได้ ${tableBuffer.byteLength.toLocaleString()} ไบต์`);
  }

  const bytes = new Uint8Array(tableBuffer);
  const view = new DataView(tableBuffer);
  const entries = [];
  let pos = 0;
  for (let index = 0; index < fileCount; index++) {
    const nameStart = pos;
    while (pos < bytes.length && bytes[pos] !== 0) pos++;
    if (pos >= bytes.length) throw new Error(`File Table จบก่อนครบรายการที่ ${index + 1}`);
    const name = decodeGrfName(bytes.subarray(nameStart, pos));
    pos++;
    if (pos + 21 > bytes.length) throw new Error(`ข้อมูล Entry ที่ ${index + 1} ไม่ครบ 21 ไบต์`);
    const packedSize = view.getUint32(pos, true);
    const alignedSize = view.getUint32(pos + 4, true);
    const realSize = view.getUint32(pos + 8, true);
    const flags = bytes[pos + 12];
    const dataOffset = view.getBigUint64(pos + 13, true);
    entries.push({ name, packedSize, alignedSize, realSize, flags, dataOffset });
    pos += 21;
  }
  return { entries, fileCount, compressedSize, decompressedSize, tableStart };
}


async function readGrf200Table(file) {
  if (!("DecompressionStream" in window)) throw new Error("เบราว์เซอร์นี้ไม่มี DecompressionStream กรุณาใช้ Chrome รุ่นใหม่");
  const headerBuffer = await file.slice(0, 46).arrayBuffer();
  const header = new DataView(headerBuffer);
  const tableOffset = header.getUint32(30, true);
  const seed = header.getUint32(34, true);
  const scrambledCount = header.getUint32(38, true);
  const fileCount = scrambledCount - seed - 7;
  const tableStart = tableOffset + 46;
  if (!Number.isSafeInteger(tableStart) || tableStart < 46 || tableStart + 8 > file.size) throw new Error("ตำแหน่ง File Table อยู่นอกไฟล์");
  if (!fileCount || fileCount > 2000000) throw new Error(`จำนวนรายการใน Header ผิดปกติ: ${fileCount.toLocaleString()}`);
  const tableHeaderBuffer = await file.slice(tableStart, tableStart + 8).arrayBuffer();
  const tableHeader = new DataView(tableHeaderBuffer);
  const compressedSize = tableHeader.getUint32(0, true);
  const decompressedSize = tableHeader.getUint32(4, true);
  if (!compressedSize || compressedSize > 256 * 1024 * 1024) throw new Error("ขนาดข้อมูลบีบอัดของ File Table ผิดปกติ");
  if (!decompressedSize || decompressedSize > 512 * 1024 * 1024) throw new Error("ขนาด File Table หลังคลายบีบอัดเกินขีดจำกัดความปลอดภัย");
  if (tableStart + 8 + compressedSize > file.size) throw new Error("ข้อมูล File Table ถูกตัดหรืออยู่นอกไฟล์");
  const compressed = await file.slice(tableStart + 8, tableStart + 8 + compressedSize).arrayBuffer();
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate"));
  const tableBuffer = await new Response(stream).arrayBuffer();
  if (tableBuffer.byteLength !== decompressedSize) throw new Error(`ขนาดหลังคลายบีบอัดไม่ตรงกัน: คาด ${decompressedSize.toLocaleString()} ได้ ${tableBuffer.byteLength.toLocaleString()} ไบต์`);
  const bytes = new Uint8Array(tableBuffer);
  const view = new DataView(tableBuffer);
  const entries = [];
  let pos = 0;
  for (let index = 0; index < fileCount; index++) {
    const nameStart = pos;
    while (pos < bytes.length && bytes[pos] !== 0) pos++;
    if (pos >= bytes.length) throw new Error(`File Table จบก่อนครบรายการที่ ${index + 1}`);
    const name = decodeGrfName(bytes.subarray(nameStart, pos));
    pos++;
    if (pos + 17 > bytes.length) throw new Error(`ข้อมูล Entry ที่ ${index + 1} ไม่ครบ 17 ไบต์`);
    const packedSize = view.getUint32(pos, true);
    const alignedSize = view.getUint32(pos + 4, true);
    const realSize = view.getUint32(pos + 8, true);
    const flags = bytes[pos + 12];
    const dataOffset = BigInt(view.getUint32(pos + 13, true));
    entries.push({ name, packedSize, alignedSize, realSize, flags, dataOffset });
    pos += 17;
  }
  return { entries, fileCount, compressedSize, decompressedSize, tableStart };
}


function decodeSpr(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer); let pos = 0;
  const need = (count, label) => { if (count < 0 || pos + count > bytes.length) throw new Error("SPR ข้อมูลไม่ครบที่ " + label); };
  need(6, "header");
  if (bytes[0] !== 0x53 || bytes[1] !== 0x50) throw new Error("ไม่ใช่ไฟล์ SPR (ไม่มีลายเซ็น SP)");
  const minor = bytes[2], major = bytes[3], version = major + minor / 10;
  pos = 4;
  const indexedCount = view.getUint16(pos, true); pos += 2;
  const trueColorCount = major >= 2 ? (need(2, "จำนวนภาพ RGBA"), view.getUint16(pos, true)) : 0;
  if (major >= 2) pos += 2;
  if (indexedCount + trueColorCount > 8192) throw new Error("จำนวนภาพใน SPR มากเกินขีดจำกัด");
  const sprites = []; let totalPixels = 0;
  for (let i = 0; i < indexedCount; i++) {
    need(4, "indexed sprite " + i);
    const width = view.getUint16(pos, true), height = view.getUint16(pos + 2, true); pos += 4;
    if (width === 0xffff && height === 0xffff) { sprites.push({ width: 1, height: 1, indices: new Uint8Array(1), invalid: true }); continue; }
    if (!width || !height || width > 8192 || height > 8192) throw new Error("ขนาดภาพ indexed SPR ไม่ถูกต้อง");
    const pixelCount = width * height; totalPixels += pixelCount;
    if (totalPixels > 48 * 1024 * 1024) throw new Error("ข้อมูลภาพรวมเกิน 48 ล้านพิกเซล");
    let indices;
    if (major >= 2 && minor >= 1) {
      need(2, "RLE buffer size"); const encodedSize = view.getUint16(pos, true); pos += 2;
      need(encodedSize, "RLE buffer"); const end = pos + encodedSize;
      indices = new Uint8Array(pixelCount); let out = 0;
      while (pos < end) {
        const value = bytes[pos++];
        if (value === 0) {
          if (pos >= end) throw new Error("RLE SPR จบกลางชุด");
          const run = bytes[pos++];
          const zeroRun = run === 0 ? 2 : run;
          if (out + zeroRun > pixelCount) throw new Error("RLE SPR มีจำนวนพิกเซลผิดปกติ");
          out += zeroRun;
        } else {
          if (out >= pixelCount) throw new Error("RLE SPR มีข้อมูลเกินขนาดภาพ");
          indices[out++] = value;
        }
      }
      if (out !== pixelCount) throw new Error("ขนาด RLE SPR ไม่ตรงกับขนาดภาพ");
    } else {
      need(pixelCount, "indexed pixels"); indices = bytes.slice(pos, pos + pixelCount); pos += pixelCount;
    }
    sprites.push({ width, height, indices });
  }
  for (let i = 0; i < trueColorCount; i++) {
    need(4, "RGBA sprite " + i);
    const width = view.getUint16(pos, true), height = view.getUint16(pos + 2, true); pos += 4;
    if (!width || !height || width > 8192 || height > 8192) throw new Error("ขนาดภาพ RGBA SPR ไม่ถูกต้อง");
    const pixelCount = width * height; totalPixels += pixelCount;
    if (totalPixels > 48 * 1024 * 1024) throw new Error("ข้อมูลภาพรวมเกิน 48 ล้านพิกเซล");
    need(pixelCount * 4, "RGBA pixels");
    const abgr = bytes.slice(pos, pos + pixelCount * 4); pos += pixelCount * 4;
    sprites.push({ width, height, abgr });
  }
  need(1024, "palette");
  const palette = bytes.slice(bytes.length - 1024);
  return { major, minor, version, sprites, palette };
}
function sprSpriteCanvas(decoded, spriteIndex) {
  const sprite = decoded.sprites[spriteIndex];
  if (!sprite) throw new Error("ACT อ้างถึง SPR index ที่ไม่มีอยู่: " + spriteIndex);
  const canvas = document.createElement("canvas"); canvas.width = sprite.width; canvas.height = sprite.height;
  const ctx = canvas.getContext("2d"); const image = ctx.createImageData(sprite.width, sprite.height);
  if (sprite.indices) {
    for (let p = 0; p < sprite.indices.length; p++) {
      const index = sprite.indices[p], color = index * 4, out = p * 4;
      image.data[out] = decoded.palette[color]; image.data[out + 1] = decoded.palette[color + 1]; image.data[out + 2] = decoded.palette[color + 2];
      image.data[out + 3] = index === 0 ? 0 : 255;
    }
  } else {
    for (let p = 0; p < sprite.width * sprite.height; p++) {
      const src = p * 4, out = p * 4;
      const sourcePixel = ((sprite.height - 1 - Math.floor(p / sprite.width)) * sprite.width + (p % sprite.width)) * 4;
      image.data[out] = sprite.abgr[sourcePixel + 3]; image.data[out + 1] = sprite.abgr[sourcePixel + 2]; image.data[out + 2] = sprite.abgr[sourcePixel + 1]; image.data[out + 3] = sprite.abgr[sourcePixel];
    }
  }
  ctx.putImageData(image, 0, 0); return canvas;
}
function renderSprPreview(host, decoded) {
  const tile = 112, cols = 4, count = Math.min(decoded.sprites.length, 24);
  const canvas = document.createElement("canvas"); canvas.width = cols * tile; canvas.height = Math.max(1, Math.ceil(count / cols)) * tile;
  canvas.style.cssText = "max-width:100%;height:auto;background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50%/16px 16px;border:1px solid #777;border-radius:8px";
  const ctx = canvas.getContext("2d");
  decoded.sprites.slice(0, count).forEach((sprite, index) => {
    const temp = sprSpriteCanvas(decoded, index), scale = Math.min((tile - 12) / sprite.width, (tile - 24) / sprite.height, 1);
    const w = sprite.width * scale, h = sprite.height * scale;
    ctx.drawImage(temp, (index % cols) * tile + (tile - w) / 2, Math.floor(index / cols) * tile + 4 + (tile - 20 - h) / 2, w, h);
    ctx.fillStyle = "#222"; ctx.font = "11px sans-serif"; ctx.textAlign = "center"; ctx.fillText("#" + index + " " + sprite.width + "×" + sprite.height, (index % cols) * tile + tile / 2, Math.floor(index / cols) * tile + tile - 5);
  });
  host.replaceChildren(canvas);
  const note = document.createElement("small"); note.textContent = "SPR " + decoded.major + "." + decoded.minor + " · " + decoded.sprites.length + " ภาพ" + (decoded.sprites.length > count ? " · แสดง " + count + " ภาพแรก" : "");
  host.prepend(note);
}
function decodeAct(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer); let pos = 0;
  const need = (count, label) => { if (count < 0 || pos + count > bytes.length) throw new Error("ACT ข้อมูลไม่ครบที่ " + label); };
  need(16, "header");
  if (bytes[0] !== 0x41 || bytes[1] !== 0x43) throw new Error("ไม่ใช่ไฟล์ ACT (ไม่มีลายเซ็น AC)");
  const versionMinor = bytes[2], versionMajor = bytes[3], version = versionMajor * 256 + versionMinor;
  if (![0x0200,0x0201,0x0202,0x0203,0x0204,0x0205].includes(version)) throw new Error("ACT เวอร์ชัน 0x" + version.toString(16) + " ยังไม่รองรับ");
  pos = 4; const actionCount = view.getUint16(pos, true); pos += 2 + 10;
  if (!actionCount || actionCount > 1024) throw new Error("จำนวน ACT actions ไม่ถูกต้อง");
  const actions = []; let totalFrames = 0;
  const layerBytes = version >= 0x0205 ? 44 : version >= 0x0204 ? 36 : 32;
  for (let a = 0; a < actionCount; a++) {
    need(4, "action frame count"); const frameCount = view.getUint32(pos, true); pos += 4;
    if (!frameCount || frameCount > 10000 || totalFrames + frameCount > 50000) throw new Error("จำนวน ACT frames เกินขีดจำกัด");
    const frames = [];
    for (let f = 0; f < frameCount; f++) {
      need(36, "frame header"); pos += 32;
      const layerCount = view.getUint32(pos, true); pos += 4;
      if (layerCount > 256) throw new Error("จำนวน sprite layers ใน ACT frame มากเกินไป");
      const layers = [];
      for (let l = 0; l < layerCount; l++) {
        need(layerBytes, "sprite layer");
        const x = view.getInt32(pos, true), y = view.getInt32(pos + 4, true), spriteIndex = view.getInt32(pos + 8, true), flags = view.getInt32(pos + 12, true);
        const color = [bytes[pos + 16], bytes[pos + 17], bytes[pos + 18], bytes[pos + 19]];
        let scaleX, scaleY, rotation, imageType, width = 0, height = 0;
        if (version >= 0x0205) {
          scaleX = view.getFloat32(pos + 20, true); scaleY = view.getFloat32(pos + 24, true);
          rotation = view.getInt32(pos + 28, true); imageType = view.getInt32(pos + 32, true);
          width = view.getInt32(pos + 36, true); height = view.getInt32(pos + 40, true);
        } else if (version >= 0x0204) {
          scaleX = view.getFloat32(pos + 20, true); scaleY = view.getFloat32(pos + 24, true);
          rotation = view.getInt32(pos + 28, true); imageType = view.getInt32(pos + 32, true);
        } else {
          scaleX = scaleY = view.getFloat32(pos + 20, true);
          rotation = view.getInt32(pos + 24, true); imageType = view.getInt32(pos + 28, true);
        }
        layers.push({ x, y, spriteIndex, flags, color, scaleX, scaleY, rotation, imageType, width, height });
        pos += layerBytes;
      }
      need(4, "frame event"); const eventId = view.getInt32(pos, true); pos += 4;
      const anchors = [];
      if (version >= 0x0203) {
        need(4, "anchor count"); const anchorCount = view.getInt32(pos, true); pos += 4;
        if (anchorCount < 0 || anchorCount > 64) throw new Error("จำนวน ACT anchors ไม่ถูกต้อง");
        need(anchorCount * 16, "anchors");
        for (let k = 0; k < anchorCount; k++) {
          const x = view.getInt32(pos + 4, true), y = view.getInt32(pos + 8, true), attr = view.getInt32(pos + 12, true);
          anchors.push({ x, y, attr }); pos += 16;
        }
      }
      frames.push({ layers, eventId, anchors });
    }
    totalFrames += frameCount; actions.push({ frames, interval: 6 });
  }
  const events = [];
  if (version >= 0x0201) {
    need(4, "event count"); const eventCount = view.getInt32(pos, true); pos += 4;
    if (eventCount < 0 || eventCount > 10000) throw new Error("จำนวน ACT events ไม่ถูกต้อง");
    need(eventCount * 40, "event names");
    for (let i = 0; i < eventCount; i++) {
      const raw = bytes.subarray(pos, pos + 40); const zero = raw.indexOf(0);
      events.push(new TextDecoder().decode(raw.subarray(0, zero < 0 ? 40 : zero))); pos += 40;
    }
  }
  if (version >= 0x0202) {
    need(actionCount * 4, "frame intervals");
    for (let i = 0; i < actionCount; i++) {
      const interval = view.getFloat32(pos, true); pos += 4;
      actions[i].interval = Number.isFinite(interval) && interval > 0 ? interval : 6;
    }
  }
  return { version, actions, events, bytesRead: pos };
}
function renderActFrame(host, act, spr, actionIndex, frameIndex, scale = 2) {
  const action = act.actions[actionIndex], frame = action?.frames[frameIndex];
  if (!frame) throw new Error("ACT frame ที่เลือกไม่มีอยู่");
  const usable = frame.layers.map(layer => ({ layer, sprite: spr.sprites[layer.spriteIndex] })).filter(x => x.sprite);
  let minX = -64, minY = -64, maxX = 64, maxY = 64;
  for (const { layer, sprite } of usable) {
    const w = (layer.width || sprite.width) * Math.abs(layer.scaleX || 1), h = (layer.height || sprite.height) * Math.abs(layer.scaleY || 1);
    minX = Math.min(minX, layer.x - w / 2 - 16); minY = Math.min(minY, layer.y - h / 2 - 16);
    maxX = Math.max(maxX, layer.x + w / 2 + 16); maxY = Math.max(maxY, layer.y + h / 2 + 16);
  }
  const width = Math.min(1024, Math.max(128, Math.ceil((maxX - minX) * scale))), height = Math.min(1024, Math.max(128, Math.ceil((maxY - minY) * scale)));
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  canvas.style.cssText = "max-width:100%;height:auto;background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50%/16px 16px;border:1px solid #777;border-radius:8px";
  const ctx = canvas.getContext("2d"); ctx.save(); ctx.translate(-minX * scale, -minY * scale); ctx.scale(scale, scale);
  for (const { layer, sprite } of usable) {
    const image = sprSpriteCanvas(spr, layer.spriteIndex);
    ctx.save(); ctx.translate(layer.x, layer.y); ctx.rotate((layer.rotation || 0) * Math.PI / 180);
    ctx.scale((layer.scaleX || 1) * ((layer.flags & 1) ? -1 : 1), layer.scaleY || 1);
    const tint = layer.color;
    if (tint[0] !== 255 || tint[1] !== 255 || tint[2] !== 255 || tint[3] !== 255) {
      const tinted = document.createElement("canvas"); tinted.width = image.width; tinted.height = image.height;
      const tctx = tinted.getContext("2d"); tctx.drawImage(image, 0, 0); tctx.globalCompositeOperation = "source-atop";
      tctx.fillStyle = "rgb(" + tint[0] + "," + tint[1] + "," + tint[2] + ")"; tctx.fillRect(0, 0, tinted.width, tinted.height);
      ctx.globalAlpha = tint[3] / 255; ctx.drawImage(tinted, -image.width / 2, -image.height / 2); ctx.globalAlpha = 1;
    } else ctx.drawImage(image, -image.width / 2, -image.height / 2);
    ctx.restore();
  }
  ctx.restore(); host.replaceChildren(canvas);
  const info = document.createElement("small"); info.textContent = "Action " + (actionIndex + 1) + " · Frame " + (frameIndex + 1) + "/" + action.frames.length + " · " + frame.layers.length + " layers";
  host.prepend(info);
}
function renderActPreview(host, act, spr) {
  let actionIndex = 0, frameIndex = 0, timer = null;
  const controls = document.createElement("div"); controls.className = "grf-quick-filters";
  const actionSelect = document.createElement("select");
  act.actions.forEach((action, i) => { const option = document.createElement("option"); option.value = i; option.textContent = "Action " + (i + 1) + " (" + action.frames.length + " frames)"; actionSelect.append(option); });
  const frameSelect = document.createElement("select");
  const play = document.createElement("button"); play.type = "button"; play.textContent = "▶ เล่นแอนิเมชัน";
  const view = document.createElement("div"); view.className = "grf-spr-preview";
  const draw = () => {
    const action = act.actions[actionIndex]; frameSelect.replaceChildren();
    action.frames.forEach((_, i) => { const option = document.createElement("option"); option.value = i; option.textContent = "Frame " + (i + 1); frameSelect.append(option); });
    frameIndex = Math.min(frameIndex, action.frames.length - 1); frameSelect.value = frameIndex;
    renderActFrame(view, act, spr, actionIndex, frameIndex);
  };
  const stop = () => { if (timer !== null) clearInterval(timer); timer = null; play.textContent = "▶ เล่นแอนิเมชัน"; };
  play.addEventListener("click", () => {
    if (timer !== null) { stop(); return; }
    const advance = () => { frameIndex = (frameIndex + 1) % act.actions[actionIndex].frames.length; frameSelect.value = frameIndex; renderActFrame(view, act, spr, actionIndex, frameIndex); };
    const delay = Math.max(25, Math.min(1000, act.actions[actionIndex].interval * 25));
    timer = setInterval(advance, delay); play.textContent = "⏸ หยุด";
  });
  actionSelect.addEventListener("change", () => { stop(); actionIndex = Number(actionSelect.value); frameIndex = 0; draw(); });
  frameSelect.addEventListener("change", () => { frameIndex = Number(frameSelect.value); renderActFrame(view, act, spr, actionIndex, frameIndex); });
  controls.append(actionSelect, frameSelect, play);
  host.replaceChildren(controls, view); draw();
  const note = document.createElement("small"); note.textContent = "ACT " + ((act.version >> 8) + ((act.version & 255) / 10)).toFixed(1) + " · " + act.actions.length + " actions · " + act.events.length + " events";
  host.prepend(note);
}
function safeDownloadName(path) {
  return path.replace(/\\/g, '/').split('/').pop().replace(/[^a-zA-Z0-9._-ก-๙]/g, '_') || 'grf-entry.bin';
}
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ 0xffffffff) >>> 0;
}
function safeArchivePath(path) {
  const parts = String(path).replace(/\\/g, "/").split("/")
    .filter(part => part && part !== "." && part !== ".." && !/^[a-zA-Z]:$/.test(part));
  return parts.join("/") || "grf-entry.bin";
}
function makeStoredZip(files) {
  const encoder = new TextEncoder(); const localParts = []; const centralParts = []; let offset = 0;
  const usedNames = new Map();
  for (const file of files) {
    let safeName = safeArchivePath(file.name);
    const count = usedNames.get(safeName) || 0; usedNames.set(safeName, count + 1);
    if (count) { const dot = safeName.lastIndexOf("."); safeName = dot > safeName.lastIndexOf("/") ? safeName.slice(0, dot) + "_" + (count + 1) + safeName.slice(dot) : safeName + "_" + (count + 1); }
    const name = encoder.encode(safeName); const data = new Uint8Array(file.data); const crc = crc32(data);
    const local = new Uint8Array(30 + name.length); const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true); lv.setUint16(8, 0, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, name.length, true); local.set(name, 30);
    localParts.push(local, data);
    const central = new Uint8Array(46 + name.length); const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
    central.set(name, 46); centralParts.push(central); offset += local.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0); const end = new Uint8Array(22); const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
  return new Blob([...localParts, ...centralParts, end], { type: "application/zip" });
}
function downloadBlob(blob, filename) { const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000); }
function normalizeGrfAssetPath(value) {
  return String(value || "").split(String.fromCharCode(92)).join("/").replace(/^[/]+/, "").toLowerCase();
}
async function loadGndTexturePixels(file, entries, gnd) {
  const used = new Set();
  for (const surface of gnd.topSurfaceIds) {
    if (surface >= 0 && surface < gnd.surfaceTextureIds.length) {
      const textureId = gnd.surfaceTextureIds[surface];
      if (textureId >= 0 && textureId < gnd.textures.length) used.add(textureId);
    }
  }
  const byPath = new Map();
  for (const entry of entries) {
    const path = normalizeGrfAssetPath(entry.name);
    byPath.set(path, entry);
    const slash = path.indexOf("/");
    if (slash >= 0 && !byPath.has(path.slice(slash + 1))) byPath.set(path.slice(slash + 1), entry);
  }
  const pixels = new Map(), missing = [];
  for (const textureId of [...used].slice(0, 192)) {
    const path = normalizeGrfAssetPath(gnd.textures[textureId]);
    const entry = byPath.get(path) || byPath.get("data/" + path) || (path.startsWith("data/") ? byPath.get(path.slice(5)) : null);
    if (!entry || !(entry.flags & 0x01) || entry.realSize > 32 * 1024 * 1024) { missing.push(gnd.textures[textureId]); continue; }
    try {
      const raw = await extractCachedGrfEntry(file, entry);
      let decoded;
      if (entry.name.toLowerCase().endsWith(".tga")) {
        decoded = decodeTga(raw);
      } else {
        const bitmap = await createImageBitmap(new Blob([raw]));
        if (bitmap.width > 4096 || bitmap.height > 4096 || bitmap.width * bitmap.height > 16_777_216) {
          bitmap.close(); throw new Error("texture ใหญ่เกินขอบเขต");
        }
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        context.drawImage(bitmap, 0, 0); bitmap.close();
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        decoded = { width: canvas.width, height: canvas.height, data: image.data };
      }
      pixels.set(textureId, decoded);
    } catch (error) {
      missing.push(gnd.textures[textureId] + " (" + error.message + ")");
    }
  }
  return { pixels, loaded: pixels.size, missing, total: used.size };
}
function addMapAssetPreview(item, entry, file, meta, entries) {
  const ext = entry.name.split(".").pop().toLowerCase();
  if (!["gat", "gnd", "rsw"].includes(ext)) return;
  const button = document.createElement("button");
  button.type = "button"; button.className = "grf-download";
  button.textContent = ext === "gat" ? "ดูแผนที่เดินได้ GAT" : ext === "gnd" ? "ดูโครงสร้างพื้นดิน GND" : "ตรวจวัตถุฉาก RSW";
  button.disabled = !(entry.flags & 0x01);
  button.title = button.disabled ? "รายการนี้เป็น directory ไม่ใช่ไฟล์" : "อ่านไฟล์จาก GRF ในเครื่องโดยไม่อัปโหลด";
  const host = document.createElement("div"); host.className = "grf-map-preview";
  button.addEventListener("click", async () => {
    button.disabled = true; button.textContent = "กำลังอ่าน " + ext.toUpperCase() + "...";
    try {
      const raw = await extractCachedGrfEntry(file, entry);
      if (ext === "gat") {
        const map = decodeGat(raw); renderGatPreview(host, map);
        const stats = document.createElement("p");
        stats.textContent = `GAT ${map.version} · ${map.width} × ${map.height} tiles · เดินได้ ${map.counts.walkable.toLocaleString()} · ตัน ${map.counts.blocked.toLocaleString()} · หน้าผา ${map.counts.cliff.toLocaleString()} · น้ำ ${map.counts.water.toLocaleString()} · ความสูง ${map.minHeight.toFixed(2)} ถึง ${map.maxHeight.toFixed(2)}`;
        host.prepend(stats);
        const legend = document.createElement("small"); legend.textContent = "สีเขียว = เดินได้ · แดง = สิ่งกีดขวาง · เหลือง = หน้าผา · น้ำเงิน = น้ำ · เทา = ประเภทอื่น"; host.append(legend);
      } else if (ext === "gnd") {
        const map = decodeGnd(raw);
        const textureResult = await loadGndTexturePixels(file, entries, map);
        renderGndPreview(host, map, textureResult.pixels);
        const stats = document.createElement("p");
        stats.textContent = `GND ${map.version} · ${map.width} × ${map.height} ground cubes · diffuse textures ${textureResult.loaded}/${textureResult.total} · lightmaps ${map.lightmapCount} · surfaces ${map.surfaceCount}`;
        const list = document.createElement("small"); list.textContent = "Texture paths: " + (map.textures.slice(0, 12).join(" · ") || "ไม่มี") + (map.textures.length > 12 ? " · ..." : "");
        const note = document.createElement("small"); note.textContent = textureResult.missing.length ? "ยังไม่พบ/อ่านไม่ได้: " + textureResult.missing.slice(0, 8).join(" · ") : "ใช้ diffuse texture ต้นฉบับและ UV จาก GRF แล้ว (ยังไม่ผสม lightmap/แสดงผนัง 3D)";
        host.prepend(stats); host.append(list, note);
      } else {
        const map = decodeRsw(raw);
        host.replaceChildren();
        const stats = document.createElement("p");
        stats.textContent = `RSW ${map.version} · models ${map.objectCounts.model || 0} · lights ${map.objectCounts.light || 0} · audio ${map.objectCounts.audio || 0} · effects ${map.objectCounts.effect || 0}`;
        host.append(stats);
        const light = document.createElement("small");
        light.textContent = `Global light ${map.light.longitude}/${map.light.latitude} · diffuse ${map.light.diffuse.map(v => v.toFixed(2)).join(", ")} · ambient ${map.light.ambient.map(v => v.toFixed(2)).join(", ")} · shadow alpha ${map.light.shadowAlpha.toFixed(2)}`;
        host.append(light);
        for (const object of map.objects.slice(0, 40)) {
          const line = document.createElement("small");
          const position = object.position.map(v => v.toFixed(1)).join(", ");
          line.textContent = object.kind === "model"
            ? `3D model · ${object.model || object.name || "(unnamed)"} · ${position} · scale ${object.scale.map(v => v.toFixed(2)).join("/")}`
            : `${object.kind} · ${object.name || "(unnamed)"} · ${position}`;
          host.append(line);
          if (object.kind === "model" && object.model) {
            const wanted = normalizeGrfAssetPath(object.model).replace(/\.(rsm2?)$/i, "");
            const modelEntry = entries.find(candidate => {
              const candidatePath = normalizeGrfAssetPath(candidate.name).replace(/\.(rsm2?)$/i, "");
              return candidatePath === wanted || candidatePath.endsWith("/" + wanted) || wanted.endsWith("/" + candidatePath);
            });
            if (modelEntry) {
              const modelButton = document.createElement("button"); modelButton.type = "button"; modelButton.className = "grf-download";
              modelButton.textContent = "เปิดโมเดลต้นฉบับ: " + modelEntry.name;
              const modelHost = document.createElement("div"); modelHost.className = "grf-map-preview";
              modelButton.addEventListener("click", async () => {
                modelButton.disabled = true; modelButton.textContent = "กำลังแยก RSM...";
                try {
                  const model = decodeRsm(await extractCachedGrfEntry(file, modelEntry));
                  renderRsmWireframe(modelHost, model);
                  const detail = document.createElement("small");
                  detail.textContent = `RSM ${model.version} · ${model.totals.vertices.toLocaleString()} vertices · ${model.totals.faces.toLocaleString()} faces · RSW placement ${position} · scale ${object.scale.map(v=>v.toFixed(2)).join("/")}`;
                  modelHost.append(detail); modelButton.textContent = "โหลดโมเดลแล้ว";
                } catch (error) { modelButton.textContent = "เปิดโมเดลไม่สำเร็จ"; modelButton.title = error.message; }
                finally { modelButton.disabled = false; }
              });
              host.append(modelButton, modelHost);
            } else {
              const missing = document.createElement("small");
              missing.textContent = "ยังไม่พบ RSM ใน GRF ที่เลือก: " + object.model;
              host.append(missing);
            }
          }
        }
        if (map.objects.length > 40) { const more = document.createElement("small"); more.textContent = `แสดง 40 จาก ${map.objects.length} วัตถุ`; host.append(more); }
      }
      button.textContent = "อ่าน " + ext.toUpperCase() + " แล้ว";
    } catch (error) {
      button.textContent = "อ่าน " + ext.toUpperCase() + " ไม่สำเร็จ";
      button.title = error.message; meta.textContent += " · " + error.message;
    } finally { button.disabled = false; }
  });
  item.append(button, host);

  // One combined map action is attached to the GAT entry to avoid duplicate controls.
  if (ext === "gat") {
    const base = entry.name.replace(/\.gat$/i, "").toLowerCase();
    const siblings = Object.fromEntries(["gnd", "rsw"].map(suffix => [suffix, entries.find(candidate => candidate.name.replace(/\.(gat|gnd|rsw)$/i, "").toLowerCase() === base && candidate.name.toLowerCase().endsWith("." + suffix))]));
    const combined = document.createElement("button"); combined.type = "button"; combined.className = "grf-download";
    combined.textContent = "เปิดชุดแผนที่ GAT + GND + RSW";
    const combinedHost = document.createElement("div"); combinedHost.className = "grf-map-preview";
    combined.addEventListener("click", async () => {
      combined.disabled = true; combined.textContent = "กำลังจับคู่ไฟล์แผนที่...";
      try {
        const selected = [entry, siblings.gnd, siblings.rsw].filter(Boolean);
        const decoded = {};
        for (const candidate of selected) {
          if (!(candidate.flags & 0x01)) throw new Error(candidate.name + " ไม่ใช่ไฟล์ข้อมูล");
        }
        const rawFiles = await Promise.all(selected.map(candidate => extractCachedGrfEntry(file, candidate)));
        selected.forEach((candidate, index) => { decoded[candidate.name.split(".").pop().toLowerCase()] = rawFiles[index]; });
        const gat = decodeGat(decoded.gat);
        const header = document.createElement("p");
        header.textContent = `ชุดแผนที่ ${base} · GAT ${gat.width}×${gat.height} tiles` + (decoded.gnd ? " · GND พบแล้ว" : " · ไม่พบ GND") + (decoded.rsw ? " · RSW พบแล้ว" : " · ไม่พบ RSW");
        combinedHost.replaceChildren(header);
        const gatHost = document.createElement("div"); gatHost.className = "grf-map-layer";
        renderGatPreview(gatHost, gat);
        const gatInfo = document.createElement("small"); gatInfo.textContent = "GAT collision / walkability layer"; gatHost.append(gatInfo); combinedHost.append(gatHost);
        if (decoded.gnd) {
          const gnd = decodeGnd(decoded.gnd);
          const textureResult = await loadGndTexturePixels(file, entries, gnd);
          const gndHost = document.createElement("div"); gndHost.className = "grf-map-layer";
          renderGndPreview(gndHost, gnd, textureResult.pixels);
          const ratio = document.createElement("small");
          ratio.textContent = `GND ${gnd.width}×${gnd.height} cubes · GAT/GND ratio ${(gat.width / gnd.width).toFixed(2)} : ${(gat.height / gnd.height).toFixed(2)} · original diffuse textures ${textureResult.loaded}/${textureResult.total}`;
          gndHost.append(ratio); combinedHost.append(gndHost);
          if (gat.width !== gnd.width * 2 || gat.height !== gnd.height * 2) {
            const mismatch = document.createElement("small"); mismatch.textContent = "คำเตือน: สัดส่วน GAT/GND ไม่ใช่ 2:1 ตามโครงสร้างแผนที่ทั่วไป"; combinedHost.append(mismatch);
          }
        }
        if (decoded.rsw) {
          const rsw = decodeRsw(decoded.rsw);
          const scene = document.createElement("p");
          scene.textContent = `RSW scene · ${rsw.objectCounts.model || 0} models · ${rsw.objectCounts.light || 0} lights · ${rsw.objectCounts.audio || 0} audio · ${rsw.objectCounts.effect || 0} effects`;
          combinedHost.append(scene);
          for (const object of rsw.objects.filter(value => value.kind === "model").slice(0, 20)) {
            const line = document.createElement("small");
            line.textContent = `${object.model || object.name} @ ${object.position.map(v => v.toFixed(1)).join(", ")}`;
            combinedHost.append(line);
          }
        }
        combined.textContent = "จับคู่ชุดแผนที่แล้ว"; combined.append(combinedHost);
      } catch (error) {
        combined.textContent = "จับคู่ไม่สำเร็จ"; combined.title = error.message;
        const failure = document.createElement("small"); failure.textContent = error.message; combinedHost.replaceChildren(failure); combined.append(combinedHost);
      } finally { combined.disabled = false; }
    });
    item.append(combined);
  }
}

function renderGrfEntries(container, entries, file, query = "") {
  const normalized = query.trim().toLowerCase();
  const matches = normalized ? entries.filter(entry => entry.name.toLowerCase().includes(normalized)) : entries;
  const visible = matches.slice(0, 100);
  container.replaceChildren();
  const summary = document.createElement("small");
  summary.textContent = `พบ ${matches.length.toLocaleString()} รายการ${matches.length > 100 ? " · แสดง 100 รายการแรก" : ""}`;
  container.append(summary);
  const batch = document.createElement("button"); batch.type = "button"; batch.className = "grf-batch-button"; batch.textContent = "ดาวน์โหลดผลค้นหาทั้งหมดเป็น ZIP"; batch.disabled = matches.length === 0;
  batch.addEventListener("click", async () => {
    const eligible = matches.filter(entry => (entry.flags & 0x01));
    if (!eligible.length) { batch.textContent = "ไม่มีไฟล์ที่รองรับในผลค้นหา"; return; }
    if (eligible.length > 300) { batch.textContent = "จำกัด 300 ไฟล์ต่อ ZIP · เพิ่มคำค้นให้แคบลง"; return; }
    const estimatedBytes = eligible.reduce((sum, entry) => sum + entry.realSize, 0);
    if (estimatedBytes > 150 * 1024 * 1024) { batch.textContent = "ขนาดรวมเกิน 150 MB · เพิ่มคำค้นให้แคบลง"; return; }
    batch.disabled = true; const extracted = [];
    try {
      for (let i = 0; i < eligible.length; i++) {
        batch.textContent = "กำลังดึง " + (i + 1) + "/" + eligible.length + "...";
        const data = await extractCachedGrfEntry(file, eligible[i]);
        extracted.push({ name: eligible[i].name, data });
      }
      const base = file.name.toLowerCase().endsWith(".grf") ? file.name.slice(0, -4) : "ragnarok";
      downloadBlob(makeStoredZip(extracted), base + "-assets.zip");
      batch.textContent = "สร้าง ZIP สำเร็จ " + extracted.length + " ไฟล์";
    } catch (error) { batch.textContent = "สร้าง ZIP ไม่สำเร็จ: " + error.message; }
    finally { batch.disabled = false; }
  });
  container.append(batch);
  const categories = document.createElement("div"); categories.className = "grf-quick-filters";
  for (const pair of [["SPR",".spr"],["ACT",".act"],["Monster","monster"],["Item","item"],["NPC","npc"],["Maps",".gnd"],["Ground",".gat"],["World",".rsw"]]) {
    const chip = document.createElement("button"); chip.type = "button"; chip.textContent = pair[0];
    chip.addEventListener("click", () => { const input = container.parentElement.querySelector(".grf-search"); if (input) { input.value = pair[1]; input.dispatchEvent(new Event("input")); } });
    categories.append(chip);
  }
  container.append(categories);
  for (const entry of visible) {
    const item = document.createElement("div");
    item.className = "grf-entry";
    const path = document.createElement("span");
    path.textContent = entry.name;
    const meta = document.createElement("small");
    meta.textContent = `${entry.realSize.toLocaleString()} bytes · flag 0x${entry.flags.toString(16).padStart(2, "0")}`;
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'grf-download';
    download.textContent = 'ดึงไฟล์';
    download.disabled = !(entry.flags & 0x01);
    download.title = download.disabled ? 'เป็น directory ไม่ใช่ไฟล์ข้อมูล' : 'คลายบีบอัดและบันทึกไฟล์นี้ลงเครื่อง';
    download.addEventListener('click', async () => {
      download.disabled = true;
      download.textContent = 'กำลังดึง...';
      try {
        const data = await extractCachedGrfEntry(file, entry);
        const url = URL.createObjectURL(new Blob([data], { type: 'application/octet-stream' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = safeDownloadName(entry.name);
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        download.textContent = 'บันทึกแล้ว';
      } catch (error) {
        download.textContent = 'ดึงไม่สำเร็จ';
        download.title = error.message;
        meta.textContent += ' · ' + error.message;
      } finally { download.disabled = false; }
    });
    item.append(path, meta, download);
    if (/\.rsm2?$/i.test(entry.name)) {
      const preview = document.createElement("button"); preview.type = "button"; preview.className = "grf-download"; preview.textContent = "อ่านโมเดล RSM 3D";
      const previewHost = document.createElement("div"); previewHost.className = "grf-map-preview";
      preview.addEventListener("click", async () => {
        preview.disabled = true; preview.textContent = "กำลังอ่าน RSM...";
        try {
          const raw = await extractCachedGrfEntry(file, entry);
          const model = decodeRsm(raw);
          renderRsmWireframe(previewHost, model);
          const info = document.createElement("p");
          info.textContent = `RSM ${model.version} · nodes ${model.nodeCount} · vertices ${model.totals.vertices.toLocaleString()} · faces ${model.totals.faces.toLocaleString()} · textures ${model.isV2 && model.version === "2.3" ? "per-node" : model.textures.length}`;
          const textureNames = model.nodes.flatMap(node => model.version === "2.3" ? node.textureNames : node.textureIndices.map(index => model.textures[index] || "(missing texture)"));
          const textureInfo = document.createElement("small");
          textureInfo.textContent = "Texture references: " + [...new Set(textureNames)].slice(0, 12).join(" · ") + (textureNames.length > 12 ? " · ..." : "");
          const note = document.createElement("small");
          note.textContent = "แสดง wireframe จาก vertex/face ต้นฉบับเพื่อยืนยัน geometry เท่านั้น · ยังไม่ใช่ renderer 3D ที่คำนวณ transform, material และ animation ครบ";
          previewHost.prepend(info); previewHost.append(textureInfo, note);
          preview.textContent = "อ่านโมเดล RSM แล้ว";
        } catch (error) { preview.textContent = "อ่าน RSM ไม่สำเร็จ"; preview.title = error.message; meta.textContent += " · " + error.message; }
        finally { preview.disabled = false; }
      });
      item.append(preview, previewHost);
    }
    if (/\.spr$/i.test(entry.name)) {
      const preview = document.createElement("button"); preview.type = "button"; preview.className = "grf-download"; preview.textContent = "ดูภาพ SPR";
      const previewHost = document.createElement("div"); previewHost.className = "grf-spr-preview";
      preview.addEventListener("click", async () => {
        preview.disabled = true; preview.textContent = "กำลังอ่าน SPR...";
        try { const raw = await extractCachedGrfEntry(file, entry); const decoded = decodeSpr(raw); renderSprPreview(previewHost, decoded); preview.textContent = "ซ่อน/อ่านภาพ SPR"; }
        catch (error) { preview.textContent = "อ่าน SPR ไม่สำเร็จ"; preview.title = error.message; meta.textContent += " · " + error.message; }
        finally { preview.disabled = false; }
      });
      item.append(preview, previewHost);
    }
    if (/\.act$/i.test(entry.name)) {
      const preview = document.createElement("button"); preview.type = "button"; preview.className = "grf-download"; preview.textContent = "ดูแอนิเมชัน ACT + SPR";
      const previewHost = document.createElement("div"); previewHost.className = "grf-spr-preview";
      preview.addEventListener("click", async () => {
        preview.disabled = true; preview.textContent = "กำลังจับคู่ ACT/SPR...";
        try {
          const sprName = entry.name.replace(/\.act$/i, ".spr").toLowerCase();
          const sprEntry = entries.find(candidate => candidate.name.toLowerCase() === sprName);
          if (!sprEntry) throw new Error("ไม่พบไฟล์ SPR ชื่อเดียวกันใน GRF นี้");
          const [actRaw, sprRaw] = await Promise.all([extractCachedGrfEntry(file, entry), extractCachedGrfEntry(file, sprEntry)]);
          const act = decodeAct(actRaw), spr = decodeSpr(sprRaw);
          renderActPreview(previewHost, act, spr);
          preview.textContent = "โหลด ACT/SPR แล้ว";
        } catch (error) { preview.textContent = "อ่าน ACT ไม่สำเร็จ"; preview.title = error.message; meta.textContent += " · " + error.message; }
        finally { preview.disabled = false; }
      });
      item.append(preview, previewHost);
    }
    addMapAssetPreview(item, entry, file, meta, entries);
    container.append(item);
  }
}

function addGrfTableButton(row, file, version = 0x300) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "grf-read-button";
  button.textContent = "อ่านรายการไฟล์ภายใน GRF";
  const output = document.createElement("div");
  output.className = "grf-table-output";
  button.addEventListener("click", async () => {
    button.disabled = true;
    button.textContent = "กำลังอ่าน File Table...";
    output.textContent = "อ่านเฉพาะตารางรายการ ไม่โหลดไฟล์ GRF ทั้งก้อน";
    try {
      const key = await archiveCacheKey(file);
      let result = await getCachedArchiveIndex(key);
      const cacheHit = Boolean(result);
      if (!result) {
        result = version === 0x200 ? await readGrf200Table(file) : await readGrf300Table(file);
        if (result.entries.length <= 500000) {
          try {
            await putCachedArchiveIndex(key, {
              fileName: file.name, fileSize: file.size, version,
              compressedSize: result.compressedSize, decompressedSize: result.decompressedSize,
              tableStart: result.tableStart, entries: result.entries
            });
            await refreshAssetCacheStatus();
          } catch (cacheError) {
            if (cacheStatus) cacheStatus.textContent = "อ่านรายการได้ แต่บันทึกดัชนี Cache ไม่สำเร็จ: " + cacheError.message;
          }
        } else if (cacheStatus) {
          cacheStatus.textContent = "GRF มีรายการเกิน 500,000 ไฟล์ จึงข้ามการเก็บดัชนีเพื่อป้องกันใช้พื้นที่มือถือมากเกินไป";
        }
      }
      const summary = document.createElement("p");
      summary.textContent = `อ่านตารางสำเร็จ ${cacheHit ? "จาก Cache" : "จาก GRF"} · ${result.entries.length.toLocaleString()} รายการ · ตารางบีบอัด ${(result.compressedSize / 1024).toFixed(1)} KB`;
      const search = document.createElement("input");
      search.type = "search";
      search.placeholder = "ค้นหา sprite / monster / item / map หรือชื่อไฟล์...";
      search.className = "grf-search";
      const list = document.createElement("div");
      list.className = "grf-entry-list";
      search.addEventListener("input", () => renderGrfEntries(list, result.entries, file, search.value));
      output.replaceChildren(summary, search, list);
      renderGrfEntries(list, result.entries, file);
      button.textContent = "อ่าน File Table สำเร็จ";
      row.dataset.state = "ok";
    } catch (error) {
      output.textContent = `อ่าน File Table ไม่สำเร็จ: ${error.message}`;
      button.textContent = "ลองอ่าน File Table อีกครั้ง";
      button.disabled = false;
      row.dataset.state = "error";
    }
  });
  row.append(button, output);
}

function inspectGrfFile(file) {
  const row = document.createElement("article");
  row.className = "grf-result";
  const name = document.createElement("strong");
  name.textContent = file.name;
  const detail = document.createElement("small");
  detail.textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · กำลังตรวจสอบ...`;
  row.append(name, detail);
  grfResults.append(row);
  (async () => {
    try {
      if (file.size < 46) throw new Error("ไฟล์เล็กเกินไป ไม่ใช่ GRF header ที่สมบูรณ์");
      const header = await file.slice(0, 46).arrayBuffer();
      const bytes = new Uint8Array(header);
      const signature = Array.from(bytes.slice(0, 15), byte => String.fromCharCode(byte)).join("");
      const eventSignature = Array.from(bytes.slice(0, 13), byte => String.fromCharCode(byte)).join("");
      const hexPreview = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join(" ");
      const view = new DataView(header);
      const version = view.getUint32(42, true);
      const versionLabel = "0x" + version.toString(16).padStart(3, "0");
      if (eventSignature === "Event Horizon" && version === 0x300) {
        const tableOffset = view.getBigUint64(30, true);
        const tableStart = tableOffset + 46n;
        const fileCount = view.getUint32(38, true);
        if (tableStart >= BigInt(file.size) || fileCount === 0 || fileCount > 2000000) {
          throw new Error("ค่า File Table offset หรือจำนวนรายการใน Header ไม่สมเหตุสมผล");
        }
        detail.textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · GRF 0x300 Event Horizon · ${fileCount.toLocaleString()} รายการตาม Header · table offset ${tableOffset.toString()} · Header ผ่าน`;
        row.dataset.state = "ok";
        addGrfTableButton(row, file);
      } else if (signature === "Master of Magic") {
        const tableOffset = view.getUint32(30, true);
        const seed = view.getUint32(34, true);
        const scrambledCount = view.getUint32(38, true);
        const count = scrambledCount - seed - 7;
        if (![0x101, 0x102, 0x103, 0x200].includes(version)) {
          detail.textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · พบ Master of Magic แต่เวอร์ชัน ${versionLabel} ยังไม่รองรับการอ่านตาราง`;
          row.dataset.state = "warning";
        } else if (tableOffset + 46 >= file.size || count < 0) {
          throw new Error("ค่า offset หรือจำนวนไฟล์ใน Header ไม่สมเหตุสมผล");
        } else {
          detail.textContent = `${(file.size / 1024 / 1024).toFixed(2)} MB · GRF ${versionLabel} · ${count.toLocaleString()} รายการตาม Header · Header ผ่าน`;
          row.dataset.state = "ok";
          if (version === 0x200) addGrfTableButton(row, file, 0x200);
        }
      } else {
        throw new Error(`ไม่รู้จักลายเซ็น GRF · HEX: ${hexPreview}`);
      }
    } catch (error) {
      detail.textContent = error.message;
      row.dataset.state = "error";
    }
  })();
}

grfInput.addEventListener("change", () => {
  const files = [...(grfInput.files || [])];
  for (const file of files) {
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    if (!selectedGrfFiles.has(key)) {
      selectedGrfFiles.set(key, file);
      inspectGrfFile(file);
    }
  }
  grfInput.value = "";
  if (!selectedGrfFiles.size) grfResults.textContent = "ยังไม่ได้เลือกไฟล์";
});
refresh();
