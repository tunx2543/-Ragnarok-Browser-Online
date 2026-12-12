import "./style.css";
import { BgmPlayer } from "./bgm-player.js";
import { supabase, supabaseReady } from "./supabase.js";
import { GrfVirtualFileSystem } from "./grf-vfs.js";
import { RoAssetLoader } from "./ro-asset-loader.js";
import { RoGameEngine } from "./ro-engine.js";
import { RoWebSocketClient } from "./ws-client.js";
import { RoGameHud } from "./game-hud.js";
import { renderGrfInspector } from "./grf-inspector.js";
import { sprSpriteCanvas } from "./ro-sprite-assets.js";
import { GM_EMAIL, importRoAssetZips, fetchRoAssetManifest, fetchTigrisObjects } from "./ro-asset-library.js";
import {
  clearAssetCache,
  getAssetCacheStats,
  getStorageEstimate,
  requestPersistentStorage
} from "./grf-cache.js";

const app = document.querySelector("#app");
const bgmPlayer = new BgmPlayer();
app.innerHTML = `
  <div id="lobby-view" class="shell">
    <header class="topbar">
      <div class="brand">
        <span class="brand-mark">RO</span>
        <div>
          <strong>Ragnarok Browser Online</strong>
          <small>Classic MMORPG · Pre-Renewal Default · Local GRF Engine</small>
        </div>
      </div>
      <nav class="top-tabs" aria-label="Workspace tabs">
        <button type="button" class="tab-btn active" data-tab="play">เข้าเล่นเกม</button>
        <button type="button" class="tab-btn" data-tab="inspector">ตรวจไฟล์ GRF</button>
        <button type="button" class="tab-btn" data-tab="backend">สถานะระบบ &amp; Social</button>
      </nav>
    </header>

    <section class="tab-pane" data-pane="play">
      <div class="launcher-grid">
        <!-- Step 1: GRF Files & Cache -->
        <article class="card archive-card">
          <div class="card-head">
            <p class="eyebrow">01 · CLIENT ARCHIVES (LOCAL OR TIGRIS)</p>
            <h2>ไฟล์ต้นฉบับ GRF จากเครื่อง หรือ Tigris Storage</h2>
            <p class="muted">อ่านไฟล์จากเครื่องด้วย File.slice() หรืออ่าน GRF บน Tigris ด้วย HTTP byte-range โดยไม่โหลดทั้งไฟล์ 4 GB เข้า RAM</p>
          </div>
          <label class="archive-picker" for="grf-files">
            <strong>＋ เลือกไฟล์ GRF จากเครื่อง (.grf / .gpf)</strong>
            <small>เลือก data.grf และ official_data.grf พร้อมกันได้ · เปิดซ้ำจะใช้ Cache เดิมอัตโนมัติ</small>
            <input id="grf-files" type="file" accept=".grf,.gpf" multiple />
          </label>
          <div class="progress-wrap" id="grf-progress-wrap" hidden>
            <div class="progress-bar"><div class="progress-fill" id="grf-progress-fill"></div></div>
            <small id="grf-progress-text"></small>
          </div>
          <div id="grf-mount-list" class="grf-results">
            <div class="ro-empty-note">
              <strong>วิธีใช้ไฟล์ GRF:</strong><br />
              1. เลือก GRF จากเครื่อง หรืออัปโหลดไฟล์ไปยัง Bucket <code>ro-game-assets</code> ในโฟลเดอร์ <code>archives/</code> (เช่น <code>archives/data.grf</code>)<br />
              2. หลังเข้าสู่ระบบ เกมจะอ่าน Index และข้อมูลที่ต้องใช้จาก Tigris แบบ Byte Range ไม่ดาวน์โหลด GRF ทั้งไฟล์<br />
              3. รองรับ GRF เวอร์ชัน <code>0x200</code> และ <code>0x300</code> สำหรับแผนที่ (RSW/GND/GAT), โมเดล (RSM) และตัวละคร/มอนสเตอร์ (SPR/ACT)
            </div>
          </div>
          <p id="tigris-archive-status" class="muted">คลัง GRF บน Tigris: กำลังตรวจสอบหลังเข้าสู่ระบบ (ตำแหน่งไฟล์ archives/data.grf)</p>
          <div class="grf-cache-tools">
            <span id="grf-cache-status" role="status">กำลังตรวจสอบพื้นที่ Cache...</span>
            <button type="button" id="grf-cache-clear" class="btn-secondary">ล้าง Cache</button>
          </div>
          <div class="grf-cache-tools" style="display:grid;justify-content:stretch">
            <strong style="color:#e6c687">คลัง Asset ถาวร (Supabase)</strong>
            <span id="ro-library-status" role="status">เข้าสู่ระบบเพื่อโหลดคลัง Asset ถาวร</span>
            <label class="archive-picker" id="ro-library-picker" for="ro-library-zips" hidden>
              <strong>＋ เลือก ZIP Asset (เช่น SPR-1.zip, ACT-1.zip)</strong>
              <small>นำเข้า SPR / ACT / MAP / RSM / Texture และไฟล์ข้อมูล · อัปโหลดแยกไฟล์ ไม่ส่ง GRF ต้นฉบับ (Resumable)</small>
              <input id="ro-library-zips" type="file" accept=".zip,application/zip" multiple />
            </label>
            <div class="progress-wrap" id="ro-library-progress-wrap" hidden>
              <div class="progress-bar"><div class="progress-fill" id="ro-library-progress-fill"></div></div>
              <small id="ro-library-progress-text"></small>
            </div>
            <button type="button" id="ro-library-import" class="btn-primary" hidden>นำเข้า ZIP เข้า Asset Library ถาวร</button>
          </div>
        </article>

        <!-- Step 2: Account & Character Select -->
        <article class="card auth-card">
          <div class="launcher-brand" aria-label="Ragnarok Launcher">
            <div class="launcher-logo">Ragnarok</div>
            <div class="launcher-subtitle">LAUNCHER</div>
          </div>
          <div class="launcher-window">
            <div class="launcher-window-title"><span class="window-dot"></span> LogOn <span class="window-close">−</span></div>
            <div class="card-head launcher-heading">
              <p class="eyebrow">WELCOME TO MIDGARD</p>
              <h2>เข้าสู่ระบบเกม</h2>
              <p id="auth-env-note" class="muted"></p>
            </div>

            <!-- Supabase Auth Form -->
            <form id="supabase-auth-form" class="form-stack launcher-form" hidden>
              <div class="launcher-profile-row">
                <label for="login-profile">Profile</label>
                <select id="login-profile" aria-label="Profile"><option>Default</option></select>
                <button type="button" id="profile-edit" class="btn-secondary">edit</button>
              </div>
              <label class="launcher-field"><span>ID</span><input id="sb-email" type="email" autocomplete="username" required placeholder="อีเมลบัญชีผู้เล่น" /></label>
              <label class="launcher-field"><span>Password</span><input id="sb-password" type="password" autocomplete="current-password" minlength="8" required placeholder="รหัสผ่าน" /></label>
              <div class="launcher-actions">
                <label class="launcher-create-profile"><input id="create-profile" type="checkbox" /> Crear un perfil nuevo</label>
                <button type="submit" id="sb-login" class="btn-primary">login</button>
                <button type="button" id="sb-signup" class="btn-secondary" hidden>create</button>
                <button type="button" id="launcher-exit" class="btn-secondary">exit</button>
              </div>
            </form>

            <!-- Local Standalone Login Form (when Supabase is not configured) -->
            <form id="local-auth-form" class="form-stack launcher-form" hidden>
              <div class="launcher-profile-row"><label>Profile</label><select aria-label="Profile"><option>Local</option></select><button type="button" class="btn-secondary" disabled>edit</button></div>
              <label class="launcher-field"><span>ID</span><input id="local-username" type="text" maxlength="20" required value="Adventurer" placeholder="Player ID" /></label>
              <label class="launcher-field"><span>Password</span><input type="password" disabled placeholder="Local mode does not use a password" /></label>
              <div class="launcher-actions">
                <label class="launcher-create-profile"><input type="checkbox" disabled /> Crear un perfil nuevo</label>
                <button type="submit" class="btn-primary">login</button>
                <button type="button" id="launcher-exit-local" class="btn-secondary">exit</button>
              </div>
            </form>
          </div>

          <p id="auth-message" class="status-msg" role="status"></p>

          <!-- Character Manager (shown after WS auth:ok) -->
          <div id="char-lobby" hidden>
            <div class="lobby-bar">
              <strong id="lobby-account-label"></strong>
              <button type="button" id="btn-logout" class="btn-secondary small">ออกจากระบบ</button>
            </div>

            <div id="char-list" class="char-list"></div>

            <form id="char-create-form" class="char-create">
              <h3>สร้างตัวละครใหม่</h3>
              <div class="char-create-grid">
                <div class="char-preview-box">
                  <canvas id="char-preview-canvas" width="96" height="120"></canvas>
                  <small id="char-preview-note">เลือก GRF เพื่อดู Sprite จริง</small>
                </div>
                <div class="form-stack">
                  <label>ชื่อตัวละคร<input id="new-char-name" type="text" minlength="2" maxlength="24" required placeholder="เช่น KafraKnight" /></label>
                  <label>อาชีพเริ่มต้น
                    <select id="new-char-job">
                      <option value="novice">Novice (โนวิซ)</option>
                      <option value="swordsman">Swordsman (นักดาบ)</option>
                      <option value="mage">Mage (นักเวทย์)</option>
                      <option value="archer">Archer (นักธนู)</option>
                      <option value="acolyte">Acolyte (นักบวช)</option>
                      <option value="merchant">Merchant (พ่อค้า)</option>
                      <option value="thief">Thief (โจร)</option>
                    </select>
                  </label>
                  <div class="two-col">
                    <label>เพศ
                      <select id="new-char-sex">
                        <option value="M">ชาย (Male)</option>
                        <option value="F">หญิง (Female)</option>
                      </select>
                    </label>
                    <label>ทรงผม (1–25)
                      <input id="new-char-hair" type="number" min="1" max="25" value="1" />
                    </label>
                  </div>
                  <button type="submit" class="btn-primary">สร้างตัวละคร</button>
                </div>
              </div>
            </form>
          </div>
        </article>
      </div>
    </section>

    <section class="tab-pane" data-pane="inspector" hidden>
      <article class="card">
        <div class="card-head">
          <p class="eyebrow">GRF INSPECTOR &amp; EXTRACTOR</p>
          <h2>สำรวจและดึงไฟล์ต้นฉบับจาก GRF</h2>
        </div>
        <div id="grf-inspector-host"></div>
      </article>
    </section>

    <section class="tab-pane" data-pane="backend" hidden>
      <div class="backend-grid">
        <article class="card">
          <p class="eyebrow">BACKEND INTEGRATION STATUS</p>
          <h2>สถานะ Supabase &amp; rAthena MySQL</h2>
          <pre id="backend-status-pre" class="code-box">กำลังตรวจสอบ...</pre>
          <button type="button" id="btn-refresh-backend" class="btn-secondary">ตรวจสอบซ้ำ</button>
        </article>
        <article class="card">
          <p class="eyebrow">GM ANNOUNCEMENTS &amp; FRIENDS</p>
          <h2>ประกาศจากระบบ</h2>
          <div id="backend-announcements" class="announce-list">กำลังโหลด...</div>
        </article>
      </div>
    </section>

    <footer class="lobby-footer">
      Ragnarok Browser Online · Client-side File.slice() GRF Reader · Three.js 3D Engine · Server-Authoritative WebSocket
    </footer>
  </div>

  <div id="game-view" class="game-view" hidden>
    <div id="game-canvas-host" class="game-canvas-host"></div>
    <div id="game-hud-host" class="game-hud-host"></div>
    <div id="game-loading-mask" class="game-loading-mask" hidden>
      <div class="loading-box">
        <strong>กำลังโหลดแผนที่และ Asset จาก GRF...</strong>
        <p id="game-loading-text">เตรียมฉาก 3 มิติ</p>
      </div>
    </div>
  </div>
`;

// Core singletons
const vfs = new GrfVirtualFileSystem();
const assets = new RoAssetLoader(vfs);
bgmPlayer.setMapTableProvider(async () => vfs.readFile("data/mp3nametable.txt"));
const ws = new RoWebSocketClient();

let engine = null;
let hud = null;
let currentCharacters = [];
let activeSession = null;
let clearCacheArmedUntil = 0;

// DOM references
const lobbyView = document.querySelector("#lobby-view");
const gameView = document.querySelector("#game-view");
const loadingMask = document.querySelector("#game-loading-mask");
const loadingText = document.querySelector("#game-loading-text");
const authMsgEl = document.querySelector("#auth-message");
const cacheStatusEl = document.querySelector("#grf-cache-status");

function setAuthMessage(text, isError = false) {
  authMsgEl.textContent = text;
  authMsgEl.dataset.error = isError ? "true" : "false";
}

function openInspectorView() {
  renderGrfInspector(document.querySelector("#grf-inspector-host"), vfs, {
    onPickGrf: () => document.querySelector("#grf-files").click()
  });
}

function activateTab(target) {
  document.querySelectorAll(".top-tabs .tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === target));
  document.querySelectorAll(".tab-pane").forEach(p => {
    p.hidden = p.dataset.pane !== target;
  });
  if (target === "inspector") {
    openInspectorView();
  } else if (target === "backend") {
    refreshBackendStatus();
  }
}

// Workspace Tabs
document.querySelectorAll(".top-tabs .tab-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    activateTab(btn.dataset.tab);
  });
});

// Cache Stats & Persistent Storage
async function refreshCacheStatus() {
  try {
    const [stats, est] = await Promise.all([getAssetCacheStats(), getStorageEstimate()]);
    const mb = v => (v / 1024 / 1024).toFixed(1) + " MB";
    cacheStatusEl.textContent =
      `Cache: ${stats.archiveCount} GRF index · ${stats.entryCount.toLocaleString()} รายการ · ${stats.cachedAssetCount} ไฟล์ (${mb(stats.cachedBytes)})` +
      (est?.quota ? ` · พื้นที่ ${mb(est.usage)} / ${mb(est.quota)}` : "");
  } catch (err) {
    cacheStatusEl.textContent = "IndexedDB ไม่พร้อมใช้งาน: " + err.message;
  }
}

document.querySelector("#grf-cache-clear").addEventListener("click", async e => {
  const btn = e.currentTarget;
  const now = Date.now();
  if (now > clearCacheArmedUntil) {
    clearCacheArmedUntil = now + 4000;
    btn.textContent = "กดอีกครั้งเพื่อยืนยันล้าง Cache";
    setTimeout(() => {
      if (Date.now() >= clearCacheArmedUntil) btn.textContent = "ล้าง Cache";
    }, 4100);
    return;
  }
  clearCacheArmedUntil = 0;
  btn.disabled = true;
  btn.textContent = "กำลังล้าง...";
  try {
    await clearAssetCache();
    await refreshCacheStatus();
    btn.textContent = "ล้าง Cache แล้ว";
  } catch (err) {
    btn.textContent = "ล้างไม่สำเร็จ";
    cacheStatusEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

requestPersistentStorage().finally(refreshCacheStatus);

// Persistent shared Ragnarok asset library (Supabase Storage).
async function loadPersistentAssetLibrary() {
  const status = document.querySelector("#ro-library-status");
  const archiveHost = document.querySelector("#tigris-archive-status");
  if (!supabase) {
    status.textContent = "ยังไม่ได้ตั้งค่า Supabase Client — ต้องเข้าสู่ระบบก่อนอ่าน GRF จาก Tigris";
    document.querySelector("#ro-library-picker").hidden = true;
    document.querySelector("#ro-library-import").hidden = true;
    if (archiveHost) archiveHost.textContent = "Tigris: ต้องเข้าสู่ระบบผู้เล่นก่อนโหลดคลัง GRF";
    return;
  }

  let assetCount = 0;
  let libraryNote = "";
  try {
    const records = await fetchRoAssetManifest();
    assetCount = vfs.mountAssetLibrary(records);
  } catch (error) {
    libraryNote = "Supabase Asset Library โหลดไม่สำเร็จ: " + error.message;
  }

  try {
    const archives = await fetchTigrisObjects("");
    const grfObjects = archives
      .filter(item => /(?:^|\/)data\.grf$/i.test(item.key) ||
        /(?:^|\/)official_data\.grf$/i.test(item.key) ||
        /\.(grf|gpf)$/i.test(item.key))
      .sort((a, b) => {
        const priority = key => /official_data\.grf$/i.test(key) ? 0 : /data\.grf$/i.test(key) ? 2 : 1;
        return priority(a.key) - priority(b.key) || a.key.localeCompare(b.key);
      });

    const mountedNames = [];
    for (let i = 0; i < grfObjects.length; i++) {
      const object = grfObjects[i];
      const mounted = await vfs.mountRemoteGrf(object.key, object.size, info => {
        status.textContent = `กำลังอ่าน ${object.key}: ${info.message || info.stage}`;
      });
      mountedNames.push(`${mounted.name} (${mounted.entries.toLocaleString()} entries)`);
    }

    if (archiveHost) {
      archiveHost.textContent = mountedNames.length
        ? `Tigris: โหลด GRF สำเร็จ ${mountedNames.join(" · ")}`
        : "Tigris: ไม่พบ data.grf หรือ official_data.grf ใน Bucket root หรือ archives/";
    }
  } catch (storageError) {
    if (archiveHost) archiveHost.textContent = "Tigris ยังอ่านไม่ได้: " + storageError.message;
  }

  try {
    const { data: { user } } = await supabase.auth.getUser();
    const isGm = (user?.email || "").toLowerCase() === GM_EMAIL;
    document.querySelector("#ro-library-picker").hidden = !isGm;
    document.querySelector("#ro-library-import").hidden = !isGm;
  } catch {
    document.querySelector("#ro-library-picker").hidden = true;
    document.querySelector("#ro-library-import").hidden = true;
  }

  status.textContent = [
    assetCount ? `คลัง Asset พร้อมใช้ ${assetCount.toLocaleString()} รายการ` : "ไม่มี Asset รายชิ้นใน Manifest",
    vfs.mounted ? "GRF จาก Tigris/เครื่องพร้อมอ่าน" : "ยังไม่มี GRF ที่ Mount",
    libraryNote
  ].filter(Boolean).join(" · ");
  updateCharPreview();
  renderCharacterList();
  if (vfs.mounted && !document.querySelector('[data-pane="inspector"]').hidden) {
    openInspectorView();
  }
}

document.querySelector("#ro-library-import").addEventListener("click", async () => {
  const input = document.querySelector("#ro-library-zips");
  const files = [...(input.files || [])];
  const status = document.querySelector("#ro-library-status");
  const wrap = document.querySelector("#ro-library-progress-wrap");
  const fill = document.querySelector("#ro-library-progress-fill");
  const progress = document.querySelector("#ro-library-progress-text");
  if (!files.length) { status.textContent = "กรุณาเลือกไฟล์ ZIP อย่างน้อย 1 ไฟล์ก่อน"; return; }
  const button = document.querySelector("#ro-library-import");
  button.disabled = true;
  wrap.hidden = false;
  fill.style.width = "0%";
  status.textContent = "กำลังแตก ZIP และนำเข้าไฟล์ต้นฉบับ...";
  try {
    const result = await importRoAssetZips(files, info => {
      const pct = info.total ? Math.round(info.done / info.total * 100) : 0;
      fill.style.width = pct + "%";
      const stageLabel = info.stage === "uploading" ? "กำลังส่งไฟล์ขึ้น Storage" : info.stage === "manifest" ? "กำลังบันทึกทะเบียน" : "ตรวจสอบไฟล์";
      progress.textContent = `${stageLabel} · ${info.done.toLocaleString()} / ${info.total.toLocaleString()} · ${info.path}`;
    });
    const records = await fetchRoAssetManifest();
    const count = vfs.mountAssetLibrary(records);
    status.textContent = `นำเข้าสำเร็จ ${result.count.toLocaleString()} ไฟล์ (ข้ามซ้ำ ${result.skipped.toLocaleString()} · ${(result.bytes / 1048576).toFixed(1)} MB) · คลังถาวรพร้อมใช้ ${count.toLocaleString()} ไฟล์`;
    updateCharPreview();
    if (vfs.hasLocalGrf) openInspectorView();
    input.value = "";
  } catch (error) {
    status.textContent = "นำเข้าไม่ครบ: " + error.message + " · สามารถเลือก ZIP เดิมแล้วนำเข้าซ้ำได้ (Resumable)";
  } finally {
    button.disabled = false;
  }
});

// GRF Mounting
document.querySelector("#grf-files").addEventListener("change", async event => {
  const files = [...(event.target.files || [])];
  if (!files.length) return;
  const wrap = document.querySelector("#grf-progress-wrap");
  const fill = document.querySelector("#grf-progress-fill");
  const text = document.querySelector("#grf-progress-text");
  const list = document.querySelector("#grf-mount-list");

  wrap.hidden = false;
  fill.style.width = "8%";
  text.textContent = "กำลังตรวจสอบ Header และ Index...";

  try {
    const mounted = await vfs.mountFiles(files, info => {
      const pct = Math.max(5, Math.min(100, Math.round((info.progress || 0.2) * 100)));
      fill.style.width = `${pct}%`;
      text.textContent = `${info.file} (${info.index}/${info.total}) · ${info.message || info.stage}`;
    });
    fill.style.width = "100%";
    const localStats = vfs.getLocalEntries();
    text.textContent = `โหลดสำเร็จ ${localStats.uniqueCount.toLocaleString()} ไฟล์จาก GRF (รวม ${vfs.totalEntries.toLocaleString()} รายการใน VFS)`;
    list.replaceChildren();
    for (const m of mounted) {
      const card = document.createElement("div");
      card.className = "grf-result";
      card.dataset.state = "ok";
      const title = document.createElement("strong");
      title.textContent = m.name;
      const meta = document.createElement("small");
      meta.textContent = `${m.entries.toLocaleString()} ไฟล์ · ${m.fromCache ? "ใช้ IndexedDB Cache เดิม" : `อ่าน GRF v0x${(m.version || 0x200).toString(16)}`}`;
      card.append(title, meta);
      list.append(card);
    }
    await refreshCacheStatus();
    updateCharPreview();
    renderCharacterList();
    // Refresh the inspector after GRF mounting so category filters never stay on the pre-mount empty state.
    openInspectorView();
  } catch (err) {
    const card = document.createElement("div");
    card.className = "grf-result";
    card.dataset.state = "error";
    const title = document.createElement("strong");
    title.textContent = "อ่าน GRF ไม่สำเร็จ";
    const detail = document.createElement("small");
    detail.textContent = err.message;
    card.append(title, detail);
    list.replaceChildren(card);
  }
});

// Live SPR+ACT Preview in Character Creator
async function updateCharPreview() {
  const canvas = document.querySelector("#char-preview-canvas");
  const note = document.querySelector("#char-preview-note");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!vfs.mounted) {
    note.textContent = "เลือก GRF เพื่อดู Sprite จริง";
    return;
  }
  const job = document.querySelector("#new-char-job").value || "novice";
  const sex = document.querySelector("#new-char-sex").value;
  const hairId = Number(document.querySelector("#new-char-hair").value) || 1;
  try {
    const { body, head } = await assets.loadPlayerSprites({ job, sex, hairId });
    if (!body?.spr) {
      note.textContent = `ไม่พบ ${job.toUpperCase()} SPR ใน GRF นี้`;
      return;
    }
    const drawBundle = (bundle, offsetX = 0, offsetY = 0) => {
      const frame = bundle.act?.actions?.[0]?.frames?.[0];
      if (!frame) {
        const c = sprSpriteCanvas(bundle.spr, 0);
        ctx.drawImage(c, canvas.width / 2 - c.width / 2, canvas.height - c.height - 12);
        return null;
      }
      for (const layer of frame.layers) {
        if (layer.spriteIndex < 0 || !bundle.spr.sprites[layer.spriteIndex]) continue;
        const c = sprSpriteCanvas(bundle.spr, layer.spriteIndex);
        ctx.save();
        ctx.translate(canvas.width / 2 + layer.x + offsetX, canvas.height - 26 + layer.y + offsetY);
        ctx.scale((layer.scaleX || 1) * (layer.flags & 1 ? -1 : 1), layer.scaleY || 1);
        ctx.drawImage(c, -c.width / 2, -c.height / 2);
        ctx.restore();
      }
      return frame.anchors?.[0] || null;
    };
    const bAnchor = drawBundle(body, 0, 0);
    if (head?.spr) {
      const hAnchor = head.act?.actions?.[0]?.frames?.[0]?.anchors?.[0];
      const ax = (bAnchor?.x || 0) - (hAnchor?.x || 0);
      const ay = (bAnchor?.y || 0) - (hAnchor?.y || 0);
      drawBundle(head, ax, ay);
    }
    note.textContent = `Sprite จริงจาก GRF (${job}, ${sex}, ผม #${hairId})`;
  } catch {
    note.textContent = "อ่าน Sprite ตัวอย่างไม่สำเร็จ";
  }
}
document.querySelector("#new-char-job").addEventListener("change", updateCharPreview);
document.querySelector("#new-char-sex").addEventListener("change", updateCharPreview);
document.querySelector("#new-char-hair").addEventListener("input", updateCharPreview);

// Auth Setup (Supabase or non-production Local Dev Mode)
async function initAuthUi() {
  const sbForm = document.querySelector("#supabase-auth-form");
  const localForm = document.querySelector("#local-auth-form");
  const note = document.querySelector("#auth-env-note");

  const health = await fetch("/api/health").then(r => r.json()).catch(() => null);

  if (supabaseReady) {
    sbForm.hidden = false;
    note.textContent = health?.rathenaCredentialsPresent
      ? "เชื่อมต่อ Supabase Auth + WebSocket Gateway (/ws) + rAthena MySQL"
      : "เชื่อมต่อ Supabase Auth + WebSocket Gateway (/ws) (ยังไม่ได้ตั้งค่า rAthena MySQL — ข้อมูลตัวละครยังไม่บันทึกลงฐานข้อมูลถาวร)";
    const { data: { session } } = await supabase.auth.getSession();
    if (session) {
      activeSession = session;
      setAuthMessage("กำลังยืนยันตัวตนกับ Game Server...");
      ws.authenticate({ token: session.access_token });
    } else {
      setAuthMessage("กรุณาเข้าสู่ระบบหรือสมัครสมาชิก");
    }
  } else if (health?.productionMode) {
    sbForm.hidden = true;
    localForm.hidden = true;
    note.textContent = "Production Mode ปิดการเข้าสู่ระบบแบบ Local Bypass แล้ว";
    setAuthMessage("กรุณาตั้งค่า VITE_SUPABASE_URL และ VITE_SUPABASE_PUBLISHABLE_KEY ในสภาพแวดล้อม Production", true);
  } else {
    localForm.hidden = false;
    note.textContent = "โหมดพัฒนา Local Server ชั่วคราว (ยังไม่ได้ตั้งค่า Supabase / rAthena MySQL · ปิดสิทธิ์ GM อัตโนมัติ)";
    setAuthMessage("กรอกชื่อบัญชีผู้เล่นเพื่อเชื่อมต่อ WebSocket Server");
  }
}

document.querySelector("#supabase-auth-form").addEventListener("submit", async e => {
  e.preventDefault();
  if (!supabase) return;
  const email = document.querySelector("#sb-email").value.trim();
  const password = document.querySelector("#sb-password").value;
  setAuthMessage("กำลังเข้าสู่ระบบ...");
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return setAuthMessage(error.message, true);
  activeSession = data.session;
  ws.authenticate({ token: data.session.access_token });
});

document.querySelector("#create-profile").addEventListener("change", event => {
  document.querySelector("#sb-signup").hidden = !event.target.checked;
});
document.querySelector("#profile-edit").addEventListener("click", () => {
  setAuthMessage("โปรไฟล์นี้ใช้บัญชีผู้เล่นที่กรอกในช่อง ID");
});
document.querySelector("#launcher-exit").addEventListener("click", () => {
  document.querySelector("#sb-email").value = "";
  document.querySelector("#sb-password").value = "";
  document.querySelector("#create-profile").checked = false;
  document.querySelector("#sb-signup").hidden = true;
  setAuthMessage("ออกจากหน้าล็อกอินแล้ว สามารถปิดแท็บนี้ได้");
});
document.querySelector("#launcher-exit-local").addEventListener("click", () => {
  document.querySelector("#local-username").value = "";
  setAuthMessage("สามารถปิดแท็บนี้เพื่อออกจากเกมได้");
});

document.querySelector("#sb-signup").addEventListener("click", async () => {
  if (!supabase) return;
  const email = document.querySelector("#sb-email").value.trim();
  const password = document.querySelector("#sb-password").value;
  setAuthMessage("กำลังสมัครสมาชิก...");
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) return setAuthMessage(error.message, true);
  if (data.session) {
    activeSession = data.session;
    ws.authenticate({ token: data.session.access_token });
  } else {
    setAuthMessage("สมัครสำเร็จ กรุณายืนยันอีเมลแล้วเข้าสู่ระบบ");
  }
});

document.querySelector("#local-auth-form").addEventListener("submit", e => {
  e.preventDefault();
  const username = document.querySelector("#local-username").value.trim() || "Adventurer";
  setAuthMessage("กำลังเชื่อมต่อ /ws...");
  ws.authenticate({ username });
});

document.querySelector("#btn-logout").addEventListener("click", async () => {
  ws.disconnect();
  await supabase?.auth.signOut();
  activeSession = null;
  currentCharacters = [];
  document.querySelector("#char-lobby").hidden = true;
  if (supabaseReady) document.querySelector("#supabase-auth-form").hidden = false;
  else document.querySelector("#local-auth-form").hidden = false;
  setAuthMessage("ออกจากระบบแล้ว");
});

document.querySelector("#char-create-form").addEventListener("submit", e => {
  e.preventDefault();
  const name = document.querySelector("#new-char-name").value.trim();
  const job = document.querySelector("#new-char-job").value || "novice";
  const sex = document.querySelector("#new-char-sex").value;
  const hairId = Number(document.querySelector("#new-char-hair").value) || 1;
  ws.createChar({ name, job, sex, hairId });
  document.querySelector("#new-char-name").value = "";
});

function renderCharacterList() {
  const host = document.querySelector("#char-list");
  host.replaceChildren();
  if (!currentCharacters.length) {
    host.innerHTML = `<div class="ro-empty-note">ยังไม่มีตัวละคร สร้างตัวละครใหม่ด้านล่างเพื่อเริ่มผจญภัย</div>`;
    return;
  }
  for (const ch of currentCharacters) {
    const card = document.createElement("div");
    card.className = "char-card";
    const info = document.createElement("div");
    const nameEl = document.createElement("strong");
    nameEl.textContent = ch.name;
    const metaEl = document.createElement("small");
    metaEl.textContent = `${ch.job.toUpperCase()} · Base ${ch.baseLv} / Job ${ch.jobLv} · ${ch.map} · ${(ch.zeny || 0).toLocaleString()}z`;
    info.append(nameEl, metaEl);

    const actions = document.createElement("div");
    actions.className = "char-actions";
    const enterBtn = document.createElement("button");
    enterBtn.type = "button";
    enterBtn.className = "btn-primary small enter-btn";
    enterBtn.textContent = "เข้าสู่เกม";
    enterBtn.disabled = false;
    enterBtn.addEventListener("click", () => enterWorld(ch.id));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn-secondary small del-btn";
    delBtn.textContent = "ลบ";
    delBtn.addEventListener("click", () => ws.deleteChar(ch.id));

    actions.append(enterBtn, delBtn);
    card.append(info, actions);
    host.append(card);
  }
}

function ensureEngineAndHud() {
  if (!engine) {
    const canvasHost = document.querySelector("#game-canvas-host");
    engine = new RoGameEngine(canvasHost, assets, {
      onGroundClick: (cx, cy) => {
        if (engine.isWalkable(cx, cy)) ws.move(cx, cy);
      },
      onEntitySelect: (entityId, entityKind) => {
        hud?.handleEntitySelect(entityId, entityKind);
      },
      onAssetMissing: msg => {
        hud?.showToast(msg);
      },
      onFrame: dt => {
        hud?.onEngineFrame(dt);
      }
    });
  }
  if (!hud) {
    hud = new RoGameHud({
      root: document.querySelector("#game-hud-host"),
      engine,
      assets,
      vfs,
      ws,
      onReturnToLobby: () => {
        gameView.hidden = true;
        lobbyView.hidden = false;
      }
    });
    if (activeSession) hud.setSupabaseSession(activeSession);
  }
}

async function enterWorld(charId) {
  // Player flow: silently retry the shared GRF library; never ask players to pick files.
  if (!vfs.mounted) {
    const status = document.querySelector("#ro-library-status");
    setAuthMessage("กำลังเชื่อมต่อคลังไฟล์เกมอัตโนมัติ...");
    if (status) status.textContent = "กำลังค้นหา GRF บน Tigris Storage...";
    await loadPersistentAssetLibrary();
  }
  if (!vfs.mounted) {
    const detail = document.querySelector("#tigris-archive-status")?.textContent ||
      "ไม่พบ data.grf หรือ official_data.grf ในคลังเกม";
    setAuthMessage("ยังเข้าเกมไม่ได้: " + detail + " กรุณาแจ้ง GM ให้ตรวจคลังไฟล์เกม", true);
    return;
  }
  ensureEngineAndHud();
  lobbyView.hidden = true;
  gameView.hidden = false;
  loadingMask.hidden = false;
  loadingText.textContent = "กำลังเชื่อมต่อโลก Ragnarok...";
  ws.selectChar(charId);
}

// WebSocket Event Wiring
ws.on("auth:ok", async msg => {
  document.querySelector("#supabase-auth-form").hidden = true;
  document.querySelector("#local-auth-form").hidden = true;
  document.querySelector("#char-lobby").hidden = false;
  const dbLabel = msg.rathenaConnected ? "rAthena MySQL" : "Session Memory Only (ยังไม่เชื่อม rAthena)";
  document.querySelector("#lobby-account-label").textContent = `${msg.account.email}${msg.account.gmLevel >= 99 ? " (GM 99)" : ""} · ${msg.mode.toUpperCase()} · ${dbLabel}`;
  currentCharacters = msg.characters || [];
  setAuthMessage(msg.rathenaConnected ? "เชื่อมต่อ Game Server + rAthena MySQL สำเร็จ" : "เชื่อมต่อ Game Server แล้ว (โหมด Session ชั่วคราว — ยังไม่ได้เชื่อม rAthena MySQL)");
  renderCharacterList();
  await loadPersistentAssetLibrary();
  updateCharPreview();
});

ws.on("auth:error", msg => setAuthMessage(msg.message || "ยืนยันตัวตนไม่สำเร็จ", true));
ws.on("char:list", msg => {
  currentCharacters = msg.characters || [];
  renderCharacterList();
});

ws.on("map:enter", async msg => {
  ensureEngineAndHud();
  lobbyView.hidden = true;
  gameView.hidden = false;
  loadingMask.hidden = false;
  try {
    const mapNavigation = await engine.loadMap(msg.map, progressText => {
      loadingText.textContent = progressText;
    });
    if (mapNavigation?.walkable) {
      ws.send("map:navigation", {
        map: mapNavigation.mapName,
        width: mapNavigation.width,
        height: mapNavigation.height,
        walkable: mapNavigation.walkable
      });
    }
    hud.onMapEnter(msg);
    bgmPlayer.startForMap(msg.map);
    if (pendingMapState && pendingMapState.map === msg.map) {
      hud.onMapState(pendingMapState);
      pendingMapState = null;
    }
    if (activeSession) {
      fetch("/api/presence", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${activeSession.access_token}` },
        body: JSON.stringify({ character_name: msg.char?.name, map_name: msg.map, presence_state: "online" })
      }).catch(() => {});
    }
  } catch (err) {
    hud?.showToast(err.message);
    loadingText.textContent = err.message;
    setTimeout(() => {
      loadingMask.hidden = true;
      gameView.hidden = true;
      lobbyView.hidden = false;
      setAuthMessage(err.message, true);
    }, 1800);
    return;
  }
  loadingMask.hidden = true;
});

let pendingMapState = null;
ws.on("map:state", msg => {
  if (!engine?.mapBundle || engine.mapBundle.mapName !== msg.map) {
    pendingMapState = msg;
    return;
  }
  hud?.onMapState(msg);
});

ws.on("entity:upsert", msg => hud?.onEntityUpsert(msg.entity));
ws.on("entity:remove", msg => hud?.onEntityRemove(msg.id));
ws.on("char:update", msg => hud?.updateChar(msg.char));
ws.on("combat:event", msg => hud?.onCombatEvent(msg));
ws.on("npc:dialog", msg => hud?.onNpcDialog(msg));
ws.on("party:update", msg => hud?.onPartyUpdate(msg.party));
ws.on("chat:message", msg => hud?.onChatMessage(msg));
ws.on("gm:announce", msg => hud?.showAnnouncement(msg.text, msg.sender));
ws.on("mode:changed", msg => hud?.onModeChanged(msg.mode, msg.by));
ws.on("char:saved", msg => hud?.showToast(msg.message));
ws.on("toast", msg => hud?.showToast(msg.message));
ws.on("error", msg => {
  if (!gameView.hidden) hud?.showToast(msg.message);
  else setAuthMessage(msg.message, true);
});

// Backend & Social Status Tab
async function refreshBackendStatus() {
  const pre = document.querySelector("#backend-status-pre");
  const annHost = document.querySelector("#backend-announcements");
  try {
    const [health, ann] = await Promise.all([
      fetch("/api/health").then(r => r.json()),
      fetch("/api/announcements").then(r => r.json()).catch(() => ({ announcements: [] }))
    ]);
    let rathena = { connected: false, note: "ต้องเข้าสู่ระบบ Supabase ก่อนจึงตรวจ /api/rathena/status ได้" };
    if (activeSession) {
      rathena = await fetch("/api/rathena/status", {
        headers: { Authorization: `Bearer ${activeSession.access_token}` }
      })
        .then(r => r.json())
        .catch(() => ({ connected: false }));
    }
    pre.textContent = JSON.stringify({ health, rathena, clientSupabaseReady: supabaseReady }, null, 2);

    annHost.replaceChildren();
    for (const item of ann.announcements || []) {
      const card = document.createElement("div");
      card.className = "announce-item";
      const titleEl = document.createElement("strong");
      titleEl.textContent = item.title || "";
      const bodyEl = document.createElement("p");
      bodyEl.textContent = item.body || "";
      card.append(titleEl, bodyEl);
      annHost.append(card);
    }
    if (!annHost.childElementCount) {
      annHost.textContent = health.supabaseConfigured ? "ยังไม่มีประกาศ" : "ยังไม่ได้ตั้งค่า Supabase Env";
    }
  } catch (err) {
    pre.textContent = "โหลดสถานะ Backend ไม่สำเร็จ: " + err.message;
  }
}

document.querySelector("#btn-refresh-backend").addEventListener("click", refreshBackendStatus);

initAuthUi();
