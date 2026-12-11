import { matchMapBgm, parseMp3NameTable } from "./ro-resource-mapper.js";

export class BgmPlayer {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = "none";
    this.audio.loop = true;
    this.tracks = [];
    this.currentMap = "";
    this.currentTrack = "";
    this.ready = false;
    this.mapBgmTable = new Map();
    this.mapTableProvider = null;
    this.mapTableLoaded = false;
    this.buildUi();
    this.loadManifest();
  }

  buildUi() {
    const panel = document.createElement("section");
    panel.className = "ro-bgm-panel";
    panel.innerHTML = `
      <div class="ro-bgm-head"><strong>♫ BGM</strong><span id="ro-bgm-status">กำลังโหลดรายการเพลง...</span></div>
      <div class="ro-bgm-controls">
        <select id="ro-bgm-track" aria-label="เลือกเพลง" disabled><option value="">ยังไม่มีรายการเพลง</option></select>
        <button type="button" id="ro-bgm-toggle" disabled>เล่น</button>
        <label>เสียง <input id="ro-bgm-volume" type="range" min="0" max="1" step="0.05" value="0.35"></label>
      </div>`;
    document.body.append(panel);
    this.panel = panel;
    this.status = panel.querySelector("#ro-bgm-status");
    this.select = panel.querySelector("#ro-bgm-track");
    this.toggle = panel.querySelector("#ro-bgm-toggle");
    this.volume = panel.querySelector("#ro-bgm-volume");
    this.audio.volume = Number(this.volume.value);
    this.select.addEventListener("change", () => {
      this.currentTrack = this.select.value;
      if (this.currentTrack) this.playSelected();
    });
    this.toggle.addEventListener("click", () => {
      if (this.audio.paused) this.playSelected();
      else {
        this.audio.pause();
        this.toggle.textContent = "เล่น";
        this.status.textContent = "หยุดเพลงชั่วคราว";
      }
    });
    this.volume.addEventListener("input", () => {
      this.audio.volume = Number(this.volume.value);
    });
    this.audio.addEventListener("error", () => {
      this.status.textContent = "โหลดเพลงไม่สำเร็จ";
      this.toggle.textContent = "เล่น";
    });
    this.audio.addEventListener("playing", () => {
      this.status.textContent = this.currentTrack.split("/").pop();
      this.toggle.textContent = "หยุด";
    });
    this.audio.addEventListener("pause", () => {
      if (this.audio.ended) return;
      this.toggle.textContent = "เล่น";
    });
  }

  async loadManifest() {
    try {
      const response = await fetch("/api/bgm/manifest", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "โหลดรายการเพลงไม่สำเร็จ");
      this.tracks = data.tracks || [];
      this.select.replaceChildren();
      for (const track of this.tracks) {
        const option = document.createElement("option");
        option.value = track.name;
        option.textContent = track.name;
        this.select.append(option);
      }
      this.select.disabled = !this.tracks.length;
      this.toggle.disabled = !this.tracks.length;
      this.ready = this.tracks.length > 0;
      this.status.textContent = this.ready ? `พบเพลง ${this.tracks.length} เพลง` : "ไม่พบไฟล์เพลง";
      if (this.currentMap) this.startForMap(this.currentMap);
    } catch (error) {
      this.status.textContent = error.message || "เชื่อมต่อคลังเพลงไม่ได้";
      this.select.replaceChildren(new Option("ไม่พบรายการเพลง", ""));
    }
  }

  setMapTableProvider(provider) {
    this.mapTableProvider = typeof provider === "function" ? provider : null;
    this.mapTableLoaded = false;
  }

  async tryMapMatch(mapName) {
    if (!this.ready || !mapName) return false;
    const result = matchMapBgm(mapName, this.mapBgmTable, this.tracks);
    if (result.status !== "matched") {
      this.audio.pause();
      this.status.textContent = result.status === "missing-track"
        ? `${mapName}: มีรายการใน mp3nametable.txt แต่ไม่พบไฟล์ใน BGM archive`
        : result.status === "ambiguous"
          ? `${mapName}: พบไฟล์เพลงชื่อซ้ำ ต้องตรวจสอบคลัง BGM`
          : `${mapName}: ไม่พบข้อมูลจับคู่ใน mp3nametable.txt`;
      this.toggle.textContent = "เล่น";
      return false;
    }
    this.currentTrack = result.track.name;
    this.select.value = result.track.name;
    await this.playSelected();
    return true;
  }

  async startForMap(mapName) {
    this.currentMap = String(mapName || "");
    if (!this.mapTableLoaded && this.mapTableProvider) {
      try {
        const bytes = await this.mapTableProvider();
        if (bytes) {
          const source = typeof bytes === "string" ? bytes : new TextDecoder("euc-kr").decode(bytes);
          const parsed = parseMp3NameTable(source);
          if (parsed.size) {
            this.mapBgmTable = parsed;
            this.mapTableLoaded = true;
          } else {
            this.status.textContent = "พบ mp3nametable.txt แต่ไม่มีรายการจับคู่เพลง";
          }
        } else {
          this.status.textContent = "ยังไม่พบ data/mp3nametable.txt ใน GRF ที่เชื่อมต่อ · เลือกเพลงเองได้";
        }
      } catch (error) {
        this.status.textContent = "อ่าน mp3nametable.txt ไม่สำเร็จ: " + (error?.message || "unknown error");
      }
    }
    if (this.ready) await this.tryMapMatch(this.currentMap);
  }

  async playSelected() {
    if (!this.currentTrack) return;
    this.audio.pause();
    this.audio.src = `/api/bgm/track?name=${encodeURIComponent(this.currentTrack)}`;
    this.audio.load();
    try {
      await this.audio.play();
    } catch {
      this.status.textContent = "แตะปุ่มเล่นเพื่ออนุญาตเสียง";
      this.toggle.textContent = "เล่น";
    }
  }

  destroy() {
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.panel?.remove();
  }
}
