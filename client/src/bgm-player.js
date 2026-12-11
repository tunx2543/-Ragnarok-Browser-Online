const MAP_ALIASES = {
  prontera: ["prontera", "prt"],
  geffen: ["geffen", "gef"],
  payon: ["payon", "pay"],
  morocc: ["morocc", "moc"],
  izlude: ["izlude", "izl"],
  aldebaran: ["aldebaran", "alde"],
  alberta: ["alberta", "alb"],
  comodo: ["comodo", "cmd"],
  yuno: ["yuno", "juperos"],
  einbroch: ["einbroch", "ein"],
  lighthalzen: ["lighthalzen", "lhz"],
  hugel: ["hugel", "hu"]
};

function normalize(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export class BgmPlayer {
  constructor() {
    this.audio = new Audio();
    this.audio.preload = "none";
    this.audio.loop = true;
    this.tracks = [];
    this.currentMap = "";
    this.currentTrack = "";
    this.ready = false;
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
      this.tryMapMatch(this.currentMap);
    } catch (error) {
      this.status.textContent = error.message || "เชื่อมต่อคลังเพลงไม่ได้";
      this.select.replaceChildren(new Option("ไม่พบรายการเพลง", ""));
    }
  }

  tryMapMatch(mapName) {
    if (!this.ready || !mapName) return false;
    const map = normalize(mapName).replace(/\d+$/, "");
    const aliases = MAP_ALIASES[map] || [map];
    const match = this.tracks.find(track => {
      const file = normalize(track.name.split("/").pop().replace(/\.[^.]+$/, ""));
      return aliases.some(alias => alias && (file === normalize(alias) || file.includes(normalize(alias))));
    });
    if (!match) {
      this.audio.pause();
      this.status.textContent = `${mapName}: ยังไม่ได้จับคู่ไฟล์เพลง`;
      this.toggle.textContent = "เล่น";
      return false;
    }
    this.currentTrack = match.name;
    this.select.value = match.name;
    this.playSelected();
    return true;
  }

  startForMap(mapName) {
    this.currentMap = String(mapName || "");
    if (this.ready) this.tryMapMatch(this.currentMap);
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
