import "./style.css";
import { supabase, supabaseReady } from "./supabase.js";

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
      <div id="grf-results" class="grf-results" aria-live="polite">ยังไม่ได้เลือกไฟล์</div>
      <p class="asset-note">ไฟล์ต้นฉบับยังอยู่ในเครื่อง ระบบคลายบีบอัดเฉพาะไฟล์ที่กดดาวน์โหลด ส่วนไฟล์เข้ารหัสจะแจ้งแยก</p>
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

async function extractGrfEntry(file, entry) {
  if (!(entry.flags & 0x01)) throw new Error('รายการนี้ไม่ใช่ไฟล์ข้อมูล');
  if (entry.flags & 0x06) throw new Error('ไฟล์นี้มีการเข้ารหัส MIXCRYPT/DES ซึ่งตัวอ่านเว็บรุ่นนี้ยังไม่ถอดรหัส');
  if (!entry.packedSize || entry.packedSize > 256 * 1024 * 1024) throw new Error('ขนาดไฟล์บีบอัดเกินขีดจำกัด');
  if (!entry.realSize || entry.realSize > 512 * 1024 * 1024) throw new Error('ขนาดไฟล์หลังคลายบีบอัดเกินขีดจำกัด');
  const absoluteOffset = Number(entry.dataOffset) + 46;
  if (!Number.isSafeInteger(absoluteOffset) || absoluteOffset < 46 || absoluteOffset + entry.packedSize > file.size) throw new Error('ตำแหน่งข้อมูลไฟล์อยู่นอก GRF');
  const packed = await file.slice(absoluteOffset, absoluteOffset + entry.packedSize).arrayBuffer();
  let output;
  try { output = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer(); }
  catch { throw new Error('คลายบีบอัดไม่สำเร็จ อาจเป็นไฟล์เข้ารหัสหรือรูปแบบที่ยังไม่รองรับ'); }
  if (output.byteLength !== entry.realSize) throw new Error('ขนาดหลังคลายบีบอัดไม่ตรงกัน');
  return output;
}

function decodeSpr(buffer) {
  const view = new DataView(buffer); const bytes = new Uint8Array(buffer); let pos = 0;
  const need = (count, label) => { if (count < 0 || pos + count > bytes.length) throw new Error("SPR ข้อมูลไม่ครบที่ " + label); };
  need(6, "header");
  if (bytes[0] !== 0x53 || bytes[1] !== 0x50) throw new Error("ไม่ใช่ไฟล์ SPR (ไม่มีลายเซ็น SP)");
  const version = view.getUint16(2, true); pos = 4;
  if (![0x0200, 0x0201].includes(version)) throw new Error("SPR เวอร์ชัน 0x" + version.toString(16) + " ยังไม่รองรับ (รองรับ 2.0/2.1)");
  const palCount = view.getUint16(pos, true); pos += 2;
  need(2, "จำนวนภาพ RGBA"); const rgbaCount = view.getUint16(pos, true); pos += 2;
  if (palCount + rgbaCount > 4096) throw new Error("จำนวนภาพใน SPR มากเกินขีดจำกัด");
  const sprites = []; let totalPixels = 0;
  for (let i = 0; i < palCount; i++) {
    need(4, "palette sprite " + i);
    const width = view.getUint16(pos, true), height = view.getUint16(pos + 2, true); pos += 4;
    if (!width || !height || width > 8192 || height > 8192) throw new Error("ขนาดภาพ SPR ไม่ถูกต้อง");
    const pixelCount = width * height; totalPixels += pixelCount;
    if (totalPixels > 32 * 1024 * 1024) throw new Error("ข้อมูลภาพรวมเกิน 32 ล้านพิกเซล");
    let indices;
    if (version >= 0x0201) {
      need(2, "RLE size"); const encodedSize = view.getUint16(pos, true); pos += 2; need(encodedSize, "RLE data");
      const end = pos + encodedSize; indices = new Uint8Array(pixelCount); let out = 0;
      while (pos < end && out < pixelCount) {
        const value = bytes[pos++];
        if (value === 0) {
          if (pos >= end) throw new Error("RLE ของ SPR จบกลางชุด");
          const run = bytes[pos++]; if (!run || out + run > pixelCount) throw new Error("RLE ของ SPR มีจำนวนพิกเซลผิดปกติ");
          out += run;
        } else indices[out++] = value;
      }
      if (out !== pixelCount || pos !== end) throw new Error("ขนาด RLE ของ SPR ไม่ตรงกับขนาดภาพ");
    } else {
      need(pixelCount, "palette pixels"); indices = bytes.slice(pos, pos + pixelCount); pos += pixelCount;
    }
    sprites.push({ width, height, indices });
  }
  for (let i = 0; i < rgbaCount; i++) {
    need(4, "RGBA sprite " + i);
    const width = view.getUint16(pos, true), height = view.getUint16(pos + 2, true); pos += 4;
    if (!width || !height || width > 8192 || height > 8192) throw new Error("ขนาดภาพ RGBA ไม่ถูกต้อง");
    const pixelCount = width * height; totalPixels += pixelCount;
    if (totalPixels > 32 * 1024 * 1024) throw new Error("ข้อมูลภาพรวมเกิน 32 ล้านพิกเซล");
    need(pixelCount * 4, "RGBA pixels");
    const abgr = bytes.slice(pos, pos + pixelCount * 4); pos += pixelCount * 4;
    sprites.push({ width, height, abgr });
  }
  need(1024, "palette");
  const palette = bytes.slice(pos, pos + 1024);
  return { version, sprites, palette };
}
function renderSprPreview(host, decoded) {
  const tile = 112, cols = 4, count = Math.min(decoded.sprites.length, 24);
  const rows = Math.ceil(count / cols); const canvas = document.createElement("canvas");
  canvas.width = cols * tile; canvas.height = rows * tile;
  canvas.style.cssText = "max-width:100%;height:auto;background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50%/16px 16px;border:1px solid #777;border-radius:8px";
  const ctx = canvas.getContext("2d");
  decoded.sprites.slice(0, count).forEach((sprite, index) => {
    const image = ctx.createImageData(sprite.width, sprite.height);
    if (sprite.indices) {
      for (let p = 0; p < sprite.indices.length; p++) {
        const color = sprite.indices[p] * 4, out = p * 4;
        image.data[out] = decoded.palette[color]; image.data[out + 1] = decoded.palette[color + 1]; image.data[out + 2] = decoded.palette[color + 2]; image.data[out + 3] = sprite.indices[p] === 0 ? 0 : 255;
      }
    } else {
      for (let p = 0; p < sprite.width * sprite.height; p++) {
        const src = p * 4, out = p * 4;
        image.data[out] = sprite.abgr[src + 3]; image.data[out + 1] = sprite.abgr[src + 2]; image.data[out + 2] = sprite.abgr[src + 1]; image.data[out + 3] = sprite.abgr[src];
      }
    }
    const temp = document.createElement("canvas"); temp.width = sprite.width; temp.height = sprite.height;
    temp.getContext("2d").putImageData(image, 0, 0);
    const scale = Math.min((tile - 12) / sprite.width, (tile - 24) / sprite.height, 1);
    const w = sprite.width * scale, h = sprite.height * scale;
    const x = (index % cols) * tile + (tile - w) / 2, y = Math.floor(index / cols) * tile + 4 + (tile - 20 - h) / 2;
    ctx.drawImage(temp, x, y, w, h);
    ctx.fillStyle = "#222"; ctx.font = "11px sans-serif"; ctx.textAlign = "center"; ctx.fillText("#" + index + " " + sprite.width + "×" + sprite.height, (index % cols) * tile + tile / 2, Math.floor(index / cols) * tile + tile - 5);
  });
  host.replaceChildren(canvas);
  const note = document.createElement("small"); note.textContent = "SPR " + (decoded.version >> 8) + "." + (decoded.version & 255) + " · " + decoded.sprites.length + " ภาพ" + (decoded.sprites.length > count ? " · แสดง " + count + " ภาพแรก" : "");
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
  const parts = String(path).replace(/\\\\/g, "/").split("/")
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
    const eligible = matches.filter(entry => (entry.flags & 0x01) && !(entry.flags & 0x06));
    if (!eligible.length) { batch.textContent = "ไม่มีไฟล์ที่รองรับในผลค้นหา"; return; }
    if (eligible.length > 300) { batch.textContent = "จำกัด 300 ไฟล์ต่อ ZIP · เพิ่มคำค้นให้แคบลง"; return; }
    const estimatedBytes = eligible.reduce((sum, entry) => sum + entry.realSize, 0);
    if (estimatedBytes > 150 * 1024 * 1024) { batch.textContent = "ขนาดรวมเกิน 150 MB · เพิ่มคำค้นให้แคบลง"; return; }
    batch.disabled = true; const extracted = [];
    try {
      for (let i = 0; i < eligible.length; i++) {
        batch.textContent = "กำลังดึง " + (i + 1) + "/" + eligible.length + "...";
        const data = await extractGrfEntry(file, eligible[i]);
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
  for (const pair of [["SPR",".spr"],["ACT",".act"],["Monster","monster"],["Item","item"],["NPC","npc"],["Maps",".gnd"]]) {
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
    download.disabled = !(entry.flags & 0x01) || Boolean(entry.flags & 0x06);
    download.title = download.disabled ? 'เป็น directory หรือไฟล์เข้ารหัส' : 'คลายบีบอัดและบันทึกไฟล์นี้ลงเครื่อง';
    download.addEventListener('click', async () => {
      download.disabled = true;
      download.textContent = 'กำลังดึง...';
      try {
        const data = await extractGrfEntry(file, entry);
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
    if (/\\.spr$/i.test(entry.name)) {
      const preview = document.createElement("button"); preview.type = "button"; preview.className = "grf-download"; preview.textContent = "ดูภาพ SPR";
      const previewHost = document.createElement("div"); previewHost.className = "grf-spr-preview";
      preview.addEventListener("click", async () => {
        preview.disabled = true; preview.textContent = "กำลังอ่าน SPR...";
        try { const raw = await extractGrfEntry(file, entry); const decoded = decodeSpr(raw); renderSprPreview(previewHost, decoded); preview.textContent = "ซ่อน/อ่านภาพ SPR"; }
        catch (error) { preview.textContent = "อ่าน SPR ไม่สำเร็จ"; preview.title = error.message; meta.textContent += " · " + error.message; }
        finally { preview.disabled = false; }
      });
      item.append(preview, previewHost);
    }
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
      const result = version === 0x200 ? await readGrf200Table(file) : await readGrf300Table(file);
      const summary = document.createElement("p");
      summary.textContent = `อ่านตารางสำเร็จ · ${result.entries.length.toLocaleString()} รายการ · ตารางบีบอัด ${(result.compressedSize / 1024).toFixed(1)} KB`;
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
