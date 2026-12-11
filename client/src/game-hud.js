import { RO_ITEMS, RO_JOBS, RO_MAPS, RO_MODES, RO_MONSTERS, RO_SKILLS, statPointCost } from "../../shared/ro-config.js";

const EQUIP_SLOTS = [
  { key: "head_top", label: "Head" },
  { key: "weapon", label: "Weapon" },
  { key: "shield", label: "Shield" },
  { key: "armor", label: "Armor" },
  { key: "garment", label: "Garment" },
  { key: "shoes", label: "Shoes" }
];

export class RoGameHud {
  constructor({ root, engine, assets, vfs, ws, onReturnToLobby }) {
    this.root = root;
    this.engine = engine;
    this.assets = assets;
    this.vfs = vfs;
    this.ws = ws;
    this.onReturnToLobby = onReturnToLobby;

    this.char = null;
    this.mode = RO_MODES.PRE_RENEWAL;
    this.mapName = "prontera";
    this.mapTitle = "Prontera";
    this.warps = [];
    this.entities = new Map(); // id -> entity
    this.party = null;
    this.selectedTargetId = null;
    this.popups = []; // { id, x, y, text, color, bornAt, duration }
    this.hotkeys = []; // [{ kind: 'skill'|'item', id, label, sub, iconUrl? }]
    this.minimapBaseCanvas = null;
    this.minimapBaseMap = null;
    this.openWindows = new Set();
    this.keysDown = new Set();
    this.lastMoveSentAt = 0;
    this.joyVec = { x: 0, y: 0, active: false };
    this.isTouchDevice = "ontouchstart" in window || navigator.maxTouchPoints > 0;
    this.showTouchControls = this.isTouchDevice || window.innerWidth <= 980;
    this.activeChatChannel = "map";
    this.chatLog = [];
    this.friendsData = [];
    this.friendsLoaded = false;
    this.friendsLoading = false;
    this.friendsError = null;
    this.supabaseSession = null;

    this._buildDom();
    this._bindInputs();
  }

  _buildDom() {
    this.root.innerHTML = `
      <div class="ro-hud-layer">
        <div class="ro-world-overlays" id="ro-world-overlays"></div>
        <div class="ro-announce-banner" id="ro-announce-banner" hidden></div>
        <div class="ro-toast-stack" id="ro-toast-stack"></div>

        <!-- Top-Left: Character Basic Info & Menu -->
        <section class="ro-panel ro-basic-info">
          <div class="ro-basic-head">
            <div>
              <strong id="hud-char-name">Adventurer</strong>
              <small id="hud-char-job">Novice · Base 1 / Job 1</small>
            </div>
            <span class="ro-mode-badge" id="hud-mode-badge">PRE-RENEWAL</span>
          </div>
          <div class="ro-bar-row">
            <span>HP</span>
            <div class="ro-bar"><div class="ro-bar-fill hp" id="hud-hp-fill"></div><em id="hud-hp-text">0 / 0</em></div>
          </div>
          <div class="ro-bar-row">
            <span>SP</span>
            <div class="ro-bar"><div class="ro-bar-fill sp" id="hud-sp-fill"></div><em id="hud-sp-text">0 / 0</em></div>
          </div>
          <div class="ro-exp-row">
            <div class="ro-exp-track"><div class="ro-exp-fill base" id="hud-bexp-fill"></div></div>
            <div class="ro-exp-track"><div class="ro-exp-fill job" id="hud-jexp-fill"></div></div>
          </div>
          <div class="ro-basic-meta">
            <span id="hud-zeny">0 z</span>
            <span id="hud-points">Stat: 0 · Skill: 0</span>
          </div>
          <div class="ro-menu-strip">
            <button type="button" data-win="status" title="Status (S)">Status</button>
            <button type="button" data-win="inventory" title="Inventory & Equip (I)">Items</button>
            <button type="button" data-win="skills" title="Skills (K)">Skills</button>
            <button type="button" data-win="party" title="Party & Friends (P)">Party</button>
            <button type="button" data-win="gm" id="btn-win-gm" hidden title="GM Control Panel (G)">GM</button>
            <button type="button" id="btn-hud-save" title="Save Character">Save</button>
            <button type="button" id="btn-hud-touch" title="Toggle Virtual Joystick">Pad</button>
            <button type="button" id="btn-hud-lobby" title="Character / GRF Menu">Menu</button>
          </div>
        </section>

        <!-- Top-Right: Real GAT Mini-Map & Camera Tools -->
        <section class="ro-panel ro-minimap-box">
          <div class="ro-minimap-head">
            <strong id="hud-map-title">Prontera</strong>
            <small id="hud-map-coords">156, 184</small>
          </div>
          <canvas id="hud-minimap" width="136" height="136"></canvas>
          <div class="ro-cam-controls">
            <button type="button" id="cam-rot-l" title="หมุนกล้องซ้าย">↺</button>
            <button type="button" id="cam-zoom-in" title="ซูมเข้า">＋</button>
            <button type="button" id="cam-zoom-out" title="ซูมออก">－</button>
            <button type="button" id="cam-rot-r" title="หมุนกล้องขวา">↻</button>
          </div>
        </section>

        <!-- Target Info Pill (top-center when monster selected) -->
        <div class="ro-target-box" id="hud-target-box" hidden>
          <strong id="hud-target-name">Poring Lv.1</strong>
          <div class="ro-bar"><div class="ro-bar-fill mob" id="hud-target-hp"></div><em id="hud-target-hp-text">55 / 55</em></div>
        </div>

        <!-- Bottom-Left: Chat Window -->
        <section class="ro-panel ro-chat-box" id="hud-chat-box">
          <div class="ro-chat-tabs">
            <button type="button" data-ch="map" class="active">Map</button>
            <button type="button" data-ch="global">Global</button>
            <button type="button" data-ch="party">Party</button>
            <button type="button" id="btn-chat-collapse">▾</button>
          </div>
          <div class="ro-chat-log" id="hud-chat-log"></div>
          <form class="ro-chat-form" id="hud-chat-form">
            <input id="hud-chat-input" type="text" maxlength="200" placeholder="พิมพ์ข้อความ หรือ @คำสั่ง GM..." />
            <button type="submit">ส่ง</button>
          </form>
        </section>

        <!-- Bottom-Center: Hotkey Bar -->
        <section class="ro-panel ro-hotbar" id="hud-hotbar"></section>

        <!-- Mobile / Tablet Virtual Joystick & Action Buttons -->
        <div class="ro-touch-controls" id="hud-touch-controls" ${this.showTouchControls ? "" : "hidden"}>
          <div class="ro-joystick" id="hud-joystick">
            <div class="ro-joystick-knob" id="hud-joystick-knob"></div>
          </div>
          <div class="ro-touch-actions">
            <button type="button" class="ro-act-btn primary" id="touch-attack">ATK</button>
            <button type="button" class="ro-act-btn" id="touch-interact">Loot / Talk</button>
            <button type="button" class="ro-act-btn" id="touch-skill-1">Skill 1</button>
            <button type="button" class="ro-act-btn" id="touch-heal">Potion</button>
            <button type="button" class="ro-act-btn small-turn" id="touch-turn-l" title="หมุนตัวละครซ้าย">↶ หันซ้าย</button>
            <button type="button" class="ro-act-btn small-turn" id="touch-turn-r" title="หมุนตัวละครขวา">↷ หันขวา</button>
          </div>
        </div>

        <!-- Floating Windows -->
        <div class="ro-windows-layer" id="hud-windows-layer">
          <section class="ro-window" data-win="status" hidden>
            <header><strong>Status & Attributes</strong><button type="button" class="win-close">✕</button></header>
            <div class="ro-win-body" id="win-body-status"></div>
          </section>

          <section class="ro-window" data-win="inventory" hidden>
            <header><strong>Inventory & Equipment</strong><button type="button" class="win-close">✕</button></header>
            <div class="ro-win-body" id="win-body-inventory"></div>
          </section>

          <section class="ro-window" data-win="skills" hidden>
            <header><strong>Skill Tree</strong><button type="button" class="win-close">✕</button></header>
            <div class="ro-win-body" id="win-body-skills"></div>
          </section>

          <section class="ro-window" data-win="party" hidden>
            <header><strong>Party & Friends</strong><button type="button" class="win-close">✕</button></header>
            <div class="ro-win-body" id="win-body-party"></div>
          </section>

          <section class="ro-window" data-win="gm" hidden>
            <header><strong>GM Control Panel</strong><button type="button" class="win-close">✕</button></header>
            <div class="ro-win-body" id="win-body-gm"></div>
          </section>

          <section class="ro-window ro-npc-window" data-win="npc" hidden>
            <header><strong id="npc-win-title">NPC</strong><button type="button" class="win-close">✕</button></header>
            <div class="ro-win-body" id="win-body-npc"></div>
          </section>
        </div>

        <div class="ro-rotate-hint">หมุนหน้าจอเป็นแนวนอนเพื่อประสบการณ์เล่น Ragnarok ที่ดีที่สุด</div>
      </div>
    `;

    this.overlaysEl = this.root.querySelector("#ro-world-overlays");
    this.announceEl = this.root.querySelector("#ro-announce-banner");
    this.toastEl = this.root.querySelector("#ro-toast-stack");
    this.chatLogEl = this.root.querySelector("#hud-chat-log");
    this.chatInputEl = this.root.querySelector("#hud-chat-input");
    this.minimapCanvas = this.root.querySelector("#hud-minimap");
    this.minimapCtx = this.minimapCanvas.getContext("2d");
  }

  _bindInputs() {
    // Window menu toggles
    this.root.querySelectorAll(".ro-menu-strip [data-win]").forEach(btn => {
      btn.addEventListener("click", () => this.toggleWindow(btn.dataset.win));
    });
    this.root.querySelectorAll(".ro-window .win-close").forEach(btn => {
      btn.addEventListener("click", () => {
        const win = btn.closest(".ro-window");
        if (win) this.closeWindow(win.dataset.win);
      });
    });

    this.root.querySelector("#btn-hud-save").addEventListener("click", () => this.ws.saveChar());
    this.root.querySelector("#btn-hud-lobby").addEventListener("click", () => this.onReturnToLobby?.());
    this.root.querySelector("#btn-hud-touch").addEventListener("click", () => {
      this.showTouchControls = !this.showTouchControls;
      this.root.querySelector("#hud-touch-controls").hidden = !this.showTouchControls;
    });

    // Camera buttons
    this.root.querySelector("#cam-rot-l").addEventListener("click", () => this.engine.rotateCamera(Math.PI / 6));
    this.root.querySelector("#cam-rot-r").addEventListener("click", () => this.engine.rotateCamera(-Math.PI / 6));
    this.root.querySelector("#cam-zoom-in").addEventListener("click", () => this.engine.zoomCamera(-18));
    this.root.querySelector("#cam-zoom-out").addEventListener("click", () => this.engine.zoomCamera(18));

    // Chat
    this.root.querySelectorAll(".ro-chat-tabs [data-ch]").forEach(btn => {
      btn.addEventListener("click", () => {
        this.activeChatChannel = btn.dataset.ch;
        this.root.querySelectorAll(".ro-chat-tabs [data-ch]").forEach(b => b.classList.toggle("active", b === btn));
      });
    });
    this.root.querySelector("#btn-chat-collapse").addEventListener("click", () => {
      this.root.querySelector("#hud-chat-box").classList.toggle("collapsed");
    });
    this.root.querySelector("#hud-chat-form").addEventListener("submit", e => {
      e.preventDefault();
      const text = this.chatInputEl.value.trim();
      if (text) {
        this.ws.sendChat(text, this.activeChatChannel);
        this.chatInputEl.value = "";
      }
      this.chatInputEl.blur();
    });

    // Touch action buttons
    this.root.querySelector("#touch-attack").addEventListener("click", () => this.attackNearest());
    this.root.querySelector("#touch-interact").addEventListener("click", () => this.interactNearest());
    this.root.querySelector("#touch-skill-1").addEventListener("click", () => this.triggerHotkey(0));
    this.root.querySelector("#touch-heal").addEventListener("click", () => this.useQuickPotion());
    this.root.querySelector("#touch-turn-l").addEventListener("click", () => this.ws.turn(-1));
    this.root.querySelector("#touch-turn-r").addEventListener("click", () => this.ws.turn(1));

    // Virtual Joystick
    const joy = this.root.querySelector("#hud-joystick");
    const knob = this.root.querySelector("#hud-joystick-knob");
    let joyPointerId = null;
    const maxR = 38;
    const updateJoy = (clientX, clientY) => {
      const rect = joy.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const d = Math.hypot(dx, dy);
      if (d > maxR) {
        dx = (dx / d) * maxR;
        dy = (dy / d) * maxR;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.joyVec.x = d > 6 ? dx / maxR : 0;
      this.joyVec.y = d > 6 ? dy / maxR : 0;
      this.joyVec.active = d > 6;
    };
    joy.addEventListener("pointerdown", e => {
      e.preventDefault();
      joyPointerId = e.pointerId;
      joy.setPointerCapture?.(e.pointerId);
      updateJoy(e.clientX, e.clientY);
    });
    joy.addEventListener("pointermove", e => {
      if (e.pointerId !== joyPointerId) return;
      updateJoy(e.clientX, e.clientY);
    });
    const resetJoy = e => {
      if (e.pointerId !== joyPointerId) return;
      joyPointerId = null;
      this.joyVec.x = 0;
      this.joyVec.y = 0;
      this.joyVec.active = false;
      knob.style.transform = "translate(0px, 0px)";
    };
    joy.addEventListener("pointerup", resetJoy);
    joy.addEventListener("pointercancel", resetJoy);

    // Keyboard controls
    this._onKeyDown = e => {
      if (document.activeElement && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) {
        if (e.key === "Escape") document.activeElement.blur();
        return;
      }
      const k = e.key.toLowerCase();
      if (k === "enter") {
        e.preventDefault();
        this.chatInputEl.focus();
        return;
      }
      if (k === "escape") {
        for (const w of [...this.openWindows]) this.closeWindow(w);
        return;
      }
      if (k === " ") {
        e.preventDefault();
        this.attackNearest();
        return;
      }
      if (k === "f") {
        e.preventDefault();
        this.interactNearest();
        return;
      }
      if (k >= "1" && k <= "8") {
        this.triggerHotkey(Number(k) - 1);
        return;
      }
      if (k === "s" && !e.ctrlKey && !e.metaKey) return this.toggleWindow("status");
      if (k === "i") return this.toggleWindow("inventory");
      if (k === "k") return this.toggleWindow("skills");
      if (k === "p") return this.toggleWindow("party");
      if (k === "g" && (this.char?.gmLevel || 0) >= 99) return this.toggleWindow("gm");
      if (k === "q") return this.engine.rotateCamera(Math.PI / 8);
      if (k === "e") return this.engine.rotateCamera(-Math.PI / 8);
      if (k === "z") return this.ws.turn(-1);
      if (k === "c") return this.ws.turn(1);

      if (["arrowup", "arrowdown", "arrowleft", "arrowright", "w", "a", "s", "d"].includes(k)) {
        this.keysDown.add(k);
      }
    };
    this._onKeyUp = e => {
      this.keysDown.delete(e.key.toLowerCase());
    };
    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
  }

  toggleWindow(name) {
    if (this.openWindows.has(name)) this.closeWindow(name);
    else this.openWindow(name);
  }

  openWindow(name) {
    const win = this.root.querySelector(`.ro-window[data-win="${name}"]`);
    if (!win) return;
    this.openWindows.add(name);
    win.hidden = false;
    this._renderWindow(name);
  }

  closeWindow(name) {
    const win = this.root.querySelector(`.ro-window[data-win="${name}"]`);
    if (!win) return;
    this.openWindows.delete(name);
    win.hidden = true;
  }

  _renderWindow(name) {
    if (name === "status") this._renderStatusWindow();
    else if (name === "inventory") this._renderInventoryWindow();
    else if (name === "skills") this._renderSkillsWindow();
    else if (name === "party") this._renderPartyWindow();
    else if (name === "gm") this._renderGmWindow();
  }

  setSupabaseSession(session) {
    this.supabaseSession = session;
    if (session && this.openWindows.has("party")) this._refreshFriendsList();
  }

  onMapEnter(msg) {
    this.mode = msg.mode || this.mode;
    this.mapName = msg.map;
    this.mapTitle = msg.mapTitle || msg.map;
    this.warps = msg.warps || [];
    this.entities.clear();
    this.selectedTargetId = null;
    this.minimapBaseMap = null;
    this.minimapBaseCanvas = null;
    this.updateChar(msg.char);
    this.root.querySelector("#hud-map-title").textContent = `${this.mapTitle} (${this.mapName})`;
  }

  onMapState(msg) {
    const activeIds = new Set();
    for (const ent of msg.entities || []) {
      activeIds.add(ent.id);
      this.entities.set(ent.id, ent);
      this.engine.syncEntity(ent);
    }
    this.engine.pruneEntities(activeIds);
    this._updateTargetBox();
  }

  onEntityUpsert(entity) {
    if (!entity) return;
    this.entities.set(entity.id, entity);
    if (this.char && entity.id === this.char.id) {
      entity.isLocal = true;
      this.char.x = entity.x;
      this.char.y = entity.y;
      this.root.querySelector("#hud-map-coords").textContent = `${Math.round(entity.x)}, ${Math.round(entity.y)}`;
    }
    this.engine.syncEntity(entity);
    if (entity.id === this.selectedTargetId) this._updateTargetBox();
  }

  onEntityRemove(id) {
    this.entities.delete(id);
    this.engine.removeEntity(id);
    if (this.selectedTargetId === id) {
      this.selectedTargetId = null;
      this._updateTargetBox();
    }
  }

  onCombatEvent(ev) {
    const target = this.entities.get(ev.targetId);
    if (target && ev.targetHp !== undefined) {
      target.hp = ev.targetHp;
      target.maxHp = ev.targetMaxHp ?? target.maxHp;
      if (ev.targetId === this.selectedTargetId) this._updateTargetBox();
    }
    let text = "";
    let color = "#fff";
    if (ev.kind === "damage") {
      text = (ev.isCrit ? "CRIT! " : "") + ev.damage + (ev.skillName ? ` (${ev.skillName})` : "");
      color = ev.targetId === this.char?.id ? "#ff6b6b" : ev.isCrit ? "#ffd15c" : "#ffffff";
    } else if (ev.kind === "heal") {
      text = `+${ev.amount} HP`;
      color = "#7bff8f";
    } else if (ev.kind === "buff") {
      text = ev.skillName || "Buff!";
      color = "#7cd4ff";
    } else if (ev.kind === "levelup") {
      text = `LEVEL UP! Lv.${ev.baseLv}`;
      color = "#ffe46b";
      this.showToast(`เลื่อนระดับเป็น Base Level ${ev.baseLv}!`);
    }
    if (text && target) {
      this.popups.push({
        entityId: target.id,
        x: target.x,
        y: target.y,
        text,
        color,
        bornAt: performance.now(),
        duration: 1100
      });
    }
  }

  onModeChanged(mode, by) {
    this.mode = mode;
    this.showToast(`เปลี่ยนกฎระบบเป็น ${mode === RO_MODES.RENEWAL ? "Renewal" : "Pre-Renewal Classic"} โดย ${by}`);
    if (this.char) this.updateChar(this.char);
  }

  onPartyUpdate(party) {
    this.party = party;
    if (this.openWindows.has("party")) this._renderPartyWindow();
  }

  onPartyInvite(msg) {
    this.root.querySelector(".ro-party-invite-banner")?.remove();
    const banner = document.createElement("div");
    banner.className = "ro-party-invite-banner";
    banner.style.cssText = "position:fixed;z-index:10000;top:env(safe-area-inset-top,12px);left:50%;transform:translateX(-50%);width:min(92vw,420px);padding:14px;border:1px solid #d6b36a;border-radius:12px;background:#191b22;color:#fff;box-shadow:0 8px 30px #0009;display:grid;gap:10px";
    const message = document.createElement("strong");
    message.textContent = (msg.inviter?.name || "ผู้เล่น") + " เชิญคุณเข้าปาร์ตี้ " + (msg.party?.name || "");
    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:8px;justify-content:flex-end";
    const accept = document.createElement("button");
    accept.type = "button";
    accept.textContent = "เข้าร่วม";
    const decline = document.createElement("button");
    decline.type = "button";
    decline.textContent = "ปฏิเสธ";
    const dismiss = () => banner.remove();
    accept.addEventListener("click", () => { this.ws.acceptPartyInvite(); dismiss(); });
    decline.addEventListener("click", () => { this.ws.declinePartyInvite(); dismiss(); });
    actions.append(accept, decline);
    banner.append(message, actions);
    this.root.append(banner);
    window.setTimeout(dismiss, Math.max(0, Number(msg.expiresAt || Date.now() + 30_000) - Date.now()));
  }

  onNpcDialog(msg) {
    const win = this.root.querySelector('.ro-window[data-win="npc"]');
    const title = this.root.querySelector("#npc-win-title");
    const body = this.root.querySelector("#win-body-npc");
    title.textContent = msg.title || msg.npc?.name || "NPC";
    body.replaceChildren();

    const copy = document.createElement("p");
    copy.className = "npc-dialog-copy";
    copy.textContent = msg.body || "";
    body.append(copy);

    if (Array.isArray(msg.shopItems) && msg.shopItems.length) {
      const shopGrid = document.createElement("div");
      shopGrid.className = "ro-shop-list";
      for (const item of msg.shopItems) {
        const row = document.createElement("div");
        row.className = "ro-shop-item";
        const iconSlot = document.createElement("span");
        iconSlot.className = "ro-item-icon";
        this._attachItemIcon(iconSlot, item.resource, item.name);
        const info = document.createElement("div");
        info.innerHTML = `<strong>${item.name}</strong><small>${item.price.toLocaleString()}z</small>`;
        const buy1 = document.createElement("button");
        buy1.type = "button";
        buy1.textContent = "ซื้อ ×1";
        buy1.addEventListener("click", () => this.ws.npcAction("buy", { itemId: item.id, qty: 1 }));
        const buy10 = document.createElement("button");
        buy10.type = "button";
        buy10.textContent = "×10";
        buy10.addEventListener("click", () => this.ws.npcAction("buy", { itemId: item.id, qty: 10 }));
        row.append(iconSlot, info, buy1, buy10);
        shopGrid.append(row);
      }
      body.append(shopGrid);

      if (this.char?.inventory?.length) {
        const sellHdr = document.createElement("h4");
        sellHdr.textContent = "ขายไอเทมในกระเป๋า (50%)";
        body.append(sellHdr);
        const sellGrid = document.createElement("div");
        sellGrid.className = "ro-shop-list";
        for (const slot of this.char.inventory) {
          const item = RO_ITEMS[slot.itemId];
          if (!item) continue;
          const row = document.createElement("div");
          row.className = "ro-shop-item";
          const info = document.createElement("div");
          info.innerHTML = `<strong>${item.name} ×${slot.qty}</strong><small>ขายได้ ${Math.max(1, Math.floor(item.price * 0.5))}z/ชิ้น</small>`;
          const sellBtn = document.createElement("button");
          sellBtn.type = "button";
          sellBtn.textContent = "ขายทั้งหมด";
          sellBtn.addEventListener("click", () => {
            this.ws.npcAction("sell", { itemId: item.id, qty: slot.qty });
            setTimeout(() => {
              if (this.openWindows.has("npc")) this.ws.talkNpc(msg.npc.id);
            }, 120);
          });
          row.append(info, sellBtn);
          sellGrid.append(row);
        }
        body.append(sellGrid);
      }
    }

    const opts = document.createElement("div");
    opts.className = "npc-options";
    for (const opt of msg.options || []) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        if (opt.action === "close") {
          this.closeWindow("npc");
        } else {
          this.ws.npcAction(opt.action, { value: opt.value });
          if (opt.action === "warp" || opt.action === "job_change") this.closeWindow("npc");
        }
      });
      opts.append(btn);
    }
    body.append(opts);

    this.openWindows.add("npc");
    win.hidden = false;
  }

  onChatMessage(msg) {
    this.chatLog.push(msg);
    if (this.chatLog.length > 80) this.chatLog.shift();
    const row = document.createElement("div");
    row.className = `ro-chat-line ch-${msg.channel || "map"}`;
    const tag = msg.channel === "global" ? "[Global]" : msg.channel === "party" ? "[Party]" : msg.channel === "system" ? "[System]" : "[Map]";
    row.textContent = `${tag} ${msg.sender}: ${msg.text}`;
    this.chatLogEl.append(row);
    while (this.chatLogEl.childElementCount > 60) this.chatLogEl.firstChild.remove();
    this.chatLogEl.scrollTop = this.chatLogEl.scrollHeight;
  }

  showAnnouncement(text, sender = "GM") {
    this.announceEl.textContent = `[ประกาศจาก ${sender}] ${text}`;
    this.announceEl.hidden = false;
    clearTimeout(this._announceTimer);
    this._announceTimer = setTimeout(() => {
      this.announceEl.hidden = true;
    }, 8500);
  }

  showToast(text) {
    const el = document.createElement("div");
    el.className = "ro-toast";
    el.textContent = text;
    this.toastEl.append(el);
    setTimeout(() => el.remove(), 3400);
  }

  updateChar(c) {
    if (!c) return;
    this.char = c;
    const job = RO_JOBS[c.job] || RO_JOBS.novice;
    this.root.querySelector("#hud-char-name").textContent = c.name;
    this.root.querySelector("#hud-char-job").textContent = `${job.name} · Base ${c.baseLv} / Job ${c.jobLv}`;
    const badge = this.root.querySelector("#hud-mode-badge");
    badge.textContent = this.mode === RO_MODES.RENEWAL ? "RENEWAL" : "PRE-RENEWAL";
    badge.dataset.mode = this.mode;

    const hpPct = Math.max(0, Math.min(100, (c.hp / Math.max(1, c.maxHp)) * 100));
    const spPct = Math.max(0, Math.min(100, (c.sp / Math.max(1, c.maxSp)) * 100));
    this.root.querySelector("#hud-hp-fill").style.width = `${hpPct}%`;
    this.root.querySelector("#hud-hp-text").textContent = `${c.hp} / ${c.maxHp}`;
    this.root.querySelector("#hud-sp-fill").style.width = `${spPct}%`;
    this.root.querySelector("#hud-sp-text").textContent = `${c.sp} / ${c.maxSp}`;

    const bPct = c.nextBaseExp && Number.isFinite(c.nextBaseExp) ? Math.min(100, (c.baseExp / c.nextBaseExp) * 100) : 100;
    const jPct = c.nextJobExp && Number.isFinite(c.nextJobExp) ? Math.min(100, (c.jobExp / c.nextJobExp) * 100) : 100;
    this.root.querySelector("#hud-bexp-fill").style.width = `${bPct}%`;
    this.root.querySelector("#hud-jexp-fill").style.width = `${jPct}%`;

    this.root.querySelector("#hud-zeny").textContent = `${(c.zeny || 0).toLocaleString()} z`;
    this.root.querySelector("#hud-points").textContent = `Stat: ${c.statPoints || 0} · Skill: ${c.skillPoints || 0}`;
    this.root.querySelector("#hud-map-coords").textContent = `${Math.round(c.x)}, ${Math.round(c.y)}`;
    this.root.querySelector("#btn-win-gm").hidden = (c.gmLevel || 0) < 99;

    this._rebuildHotkeys();
    for (const winName of this.openWindows) {
      if (winName !== "npc") this._renderWindow(winName);
    }
  }

  _rebuildHotkeys() {
    if (!this.char) return;
    const job = RO_JOBS[this.char.job] || RO_JOBS.novice;
    const entries = [];
    for (const skillId of job.skills || []) {
      const sk = RO_SKILLS[skillId];
      if (!sk || sk.type === "passive") continue;
      entries.push({ kind: "skill", id: sk.id, label: sk.name, sub: `${sk.sp} SP` });
    }
    for (const slot of this.char.inventory || []) {
      const item = RO_ITEMS[slot.itemId];
      if (!item || item.type !== "consumable") continue;
      entries.push({ kind: "item", id: item.id, label: item.name, sub: `×${slot.qty}`, resource: item.resource });
    }
    this.hotkeys = entries.slice(0, 8);

    const bar = this.root.querySelector("#hud-hotbar");
    bar.replaceChildren();
    for (let i = 0; i < 8; i++) {
      const h = this.hotkeys[i];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ro-hot-slot";
      btn.innerHTML = `<span class="hot-key">${i + 1}</span>`;
      if (h) {
        const nameEl = document.createElement("strong");
        nameEl.textContent = h.label;
        const subEl = document.createElement("small");
        subEl.textContent = h.sub;
        if (h.resource) {
          const icon = document.createElement("span");
          icon.className = "ro-item-icon small";
          this._attachItemIcon(icon, h.resource, h.label);
          btn.append(icon);
        }
        btn.append(nameEl, subEl);
        btn.addEventListener("click", () => this.triggerHotkey(i));
      } else {
        btn.disabled = true;
      }
      bar.append(btn);
    }
  }

  triggerHotkey(idx) {
    const h = this.hotkeys[idx];
    if (!h) return;
    if (h.kind === "skill") {
      const targetId = this.selectedTargetId || this._findNearestMonster()?.id || null;
      this.ws.useSkill(h.id, targetId);
    } else if (h.kind === "item") {
      this.ws.useItem(h.id);
    }
  }

  useQuickPotion() {
    if (!this.char) return;
    for (const potId of [504, 503, 502, 501, 512]) {
      if (this.char.inventory.some(x => x.itemId === potId && x.qty > 0)) {
        this.ws.useItem(potId);
        return;
      }
    }
    this.showToast("ไม่มีไอเทมฟื้นฟู HP ในกระเป๋า");
  }

  _findNearestMonster() {
    if (!this.char) return null;
    let best = null;
    let bestD = 30;
    for (const ent of this.entities.values()) {
      if (ent.kind !== "monster" || ent.hp <= 0) continue;
      const d = Math.hypot(ent.x - this.char.x, ent.y - this.char.y);
      if (d < bestD) {
        bestD = d;
        best = ent;
      }
    }
    return best;
  }

  attackNearest() {
    const selected = this.selectedTargetId ? this.entities.get(this.selectedTargetId) : null;
    const mob = selected?.kind === "monster" ? selected : this._findNearestMonster();
    if (!mob) return this.showToast("ไม่พบมอนสเตอร์ในระยะใกล้");
    this.selectedTargetId = mob.id;
    this._updateTargetBox();
    this.ws.attack(mob.id);
  }

  interactNearest() {
    if (!this.char) return;
    let nearestDrop = null;
    let dropD = 9;
    for (const ent of this.entities.values()) {
      if (ent.kind === "drop") {
        const d = Math.hypot(ent.x - this.char.x, ent.y - this.char.y);
        if (d < dropD) {
          dropD = d;
          nearestDrop = ent;
        }
      }
    }
    if (nearestDrop) return this.ws.pickupDrop(nearestDrop.id);

    let nearestNpc = null;
    let npcD = 12;
    for (const ent of this.entities.values()) {
      if (ent.kind === "npc") {
        const d = Math.hypot(ent.x - this.char.x, ent.y - this.char.y);
        if (d < npcD) {
          npcD = d;
          nearestNpc = ent;
        }
      }
    }
    if (nearestNpc) return this.ws.talkNpc(nearestNpc.id);
    this.showToast("ไม่มีไอเทมตกหรือ NPC ในระยะใกล้");
  }

  handleEntitySelect(entityId, entityKind) {
    const ent = this.entities.get(entityId);
    if (!ent) return;
    if (entityKind === "monster") {
      this.selectedTargetId = entityId;
      this._updateTargetBox();
      this.ws.attack(entityId);
    } else if (entityKind === "npc") {
      this.ws.talkNpc(entityId);
    } else if (entityKind === "drop") {
      this.ws.pickupDrop(entityId);
    }
  }

  _updateTargetBox() {
    const box = this.root.querySelector("#hud-target-box");
    const ent = this.selectedTargetId ? this.entities.get(this.selectedTargetId) : null;
    if (!ent || ent.kind !== "monster" || ent.hp <= 0) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    this.root.querySelector("#hud-target-name").textContent = `${ent.name} (Lv.${ent.lv || 1})`;
    const pct = Math.max(0, Math.min(100, (ent.hp / Math.max(1, ent.maxHp)) * 100));
    this.root.querySelector("#hud-target-hp").style.width = `${pct}%`;
    this.root.querySelector("#hud-target-hp-text").textContent = `${ent.hp} / ${ent.maxHp}`;
  }

  _attachItemIcon(container, resource, altText) {
    container.textContent = altText.slice(0, 2).toUpperCase();
    this.assets.loadItemIconUrl(resource).then(url => {
      if (!url) return;
      const img = document.createElement("img");
      img.src = url;
      img.alt = altText;
      container.replaceChildren(img);
    });
  }

  _renderStatusWindow() {
    const body = this.root.querySelector("#win-body-status");
    if (!this.char) return;
    const d = this.char.derived || {};
    const rows = ["str", "agi", "vit", "int", "dex", "luk"]
      .map(st => {
        const val = this.char.stats[st];
        const cost = statPointCost(val);
        const canUp = (this.char.statPoints || 0) >= cost;
        return `<div class="ro-stat-row">
          <span>${st.toUpperCase()}</span>
          <strong>${val}</strong>
          <button type="button" data-stat="${st}" ${canUp ? "" : "disabled"}>+ (${cost})</button>
        </div>`;
      })
      .join("");
    body.innerHTML = `
      <div class="ro-status-cols">
        <div>${rows}</div>
        <div class="ro-derived-col">
          <div><span>ATK</span><strong>${d.atkMin || 0} ~ ${d.atkMax || 0}</strong></div>
          <div><span>MATK</span><strong>${d.matkMin || 0} ~ ${d.matkMax || 0}</strong></div>
          <div><span>DEF</span><strong>${d.hardDef || 0} + ${d.softDef || 0}</strong></div>
          <div><span>HIT / FLEE</span><strong>${d.hit || 0} / ${d.flee || 0}</strong></div>
          <div><span>CRIT / ASPD</span><strong>${d.crit || 0} / ${d.aspd || 150}</strong></div>
          <div><span>Status Pts</span><strong>${this.char.statPoints || 0}</strong></div>
        </div>
      </div>
    `;
    body.querySelectorAll("[data-stat]").forEach(btn => {
      btn.addEventListener("click", () => this.ws.statUp(btn.dataset.stat));
    });
  }

  _renderInventoryWindow() {
    const body = this.root.querySelector("#win-body-inventory");
    if (!this.char) return;
    body.replaceChildren();

    const eqTitle = document.createElement("h4");
    eqTitle.textContent = "อุปกรณ์ที่สวมใส่อยู่ (คลิกเพื่อถอด)";
    const eqGrid = document.createElement("div");
    eqGrid.className = "ro-equip-grid";
    for (const sl of EQUIP_SLOTS) {
      const itemId = this.char.equipment?.[sl.key];
      const item = itemId ? RO_ITEMS[itemId] : null;
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "ro-equip-slot";
      cell.disabled = !item;
      cell.innerHTML = `<small>${sl.label}</small><strong>${item ? item.name : "ว่าง"}</strong>`;
      if (item) {
        const icon = document.createElement("span");
        icon.className = "ro-item-icon small";
        this._attachItemIcon(icon, item.resource, item.name);
        cell.prepend(icon);
        cell.addEventListener("click", () => this.ws.unequipItem(sl.key));
      }
      eqGrid.append(cell);
    }

    const invTitle = document.createElement("h4");
    invTitle.textContent = `กระเป๋าไอเทม (${this.char.inventory?.length || 0} ชนิด)`;
    const invGrid = document.createElement("div");
    invGrid.className = "ro-inv-grid";
    for (const slot of this.char.inventory || []) {
      const item = RO_ITEMS[slot.itemId];
      if (!item) continue;
      const card = document.createElement("div");
      card.className = "ro-inv-item";
      const icon = document.createElement("span");
      icon.className = "ro-item-icon";
      this._attachItemIcon(icon, item.resource, item.name);
      const text = document.createElement("div");
      text.innerHTML = `<strong>${item.name}</strong><small>×${slot.qty} · ${item.type}</small>`;
      card.append(icon, text);
      if (item.type === "consumable" || item.type === "equip") {
        const act = document.createElement("button");
        act.type = "button";
        act.textContent = item.type === "equip" ? "สวมใส่" : "ใช้";
        act.addEventListener("click", () => {
          if (item.type === "equip") this.ws.equipItem(item.id);
          else this.ws.useItem(item.id);
        });
        card.append(act);
      }
      invGrid.append(card);
    }

    body.append(eqTitle, eqGrid, invTitle, invGrid);
  }

  _renderSkillsWindow() {
    const body = this.root.querySelector("#win-body-skills");
    if (!this.char) return;
    const job = RO_JOBS[this.char.job] || RO_JOBS.novice;
    body.replaceChildren();
    for (const skillId of job.skills || []) {
      const sk = RO_SKILLS[skillId];
      if (!sk) continue;
      const row = document.createElement("div");
      row.className = "ro-skill-row";
      row.innerHTML = `<div><strong>${sk.name}</strong><small>SP ${sk.sp} · ${sk.desc}</small></div>`;
      if (sk.type !== "passive") {
        const use = document.createElement("button");
        use.type = "button";
        use.textContent = "ใช้สกิล";
        use.addEventListener("click", () => this.ws.useSkill(sk.id, this.selectedTargetId || this._findNearestMonster()?.id || null));
        row.append(use);
      }
      body.append(row);
    }
  }

  _renderPartyWindow() {
    const body = this.root.querySelector("#win-body-party");
    body.replaceChildren();

    const secParty = document.createElement("div");
    secParty.className = "ro-sub-section";
    if (!this.party) {
      secParty.innerHTML = `
        <h4>ปาร์ตี้</h4>
        <form class="ro-inline-form" id="party-create-form">
          <input type="text" id="party-name-input" placeholder="ชื่อปาร์ตี้ใหม่" maxlength="24" />
          <button type="submit">สร้างปาร์ตี้</button>
        </form>
      `;
      secParty.querySelector("#party-create-form").addEventListener("submit", e => {
        e.preventDefault();
        const name = secParty.querySelector("#party-name-input").value.trim();
        this.ws.createParty(name);
      });
    } else {
      const hdr = document.createElement("h4");
      hdr.textContent = `ปาร์ตี้: ${this.party.name}`;
      const membersWrap = document.createElement("div");
      membersWrap.className = "ro-party-members";
      for (const m of this.party.members || []) {
        const row = document.createElement("div");
        const mName = document.createElement("strong");
        mName.textContent = m.name;
        const mInfo = document.createElement("small");
        mInfo.textContent = `Lv.${m.baseLv} (${m.map}) · HP ${m.hp}/${m.maxHp}`;
        row.append(mName, mInfo);
        membersWrap.append(row);
      }
      const inviteForm = document.createElement("form");
      inviteForm.className = "ro-inline-form";
      inviteForm.id = "party-invite-form";
      const inviteInput = document.createElement("input");
      inviteInput.type = "text";
      inviteInput.id = "party-invite-name";
      inviteInput.placeholder = "ชื่อตัวละครที่ต้องการชวน";
      const inviteBtn = document.createElement("button");
      inviteBtn.type = "submit";
      inviteBtn.textContent = "ชวนเข้าปาร์ตี้";
      const leaveBtn = document.createElement("button");
      leaveBtn.type = "button";
      leaveBtn.id = "party-leave-btn";
      leaveBtn.className = "danger";
      leaveBtn.textContent = "ออกจากปาร์ตี้";
      inviteForm.append(inviteInput, inviteBtn, leaveBtn);
      inviteForm.addEventListener("submit", e => {
        e.preventDefault();
        this.ws.inviteParty(inviteInput.value.trim());
      });
      leaveBtn.addEventListener("click", () => this.ws.leaveParty());
      secParty.append(hdr, membersWrap, inviteForm);
    }

    const secFriends = document.createElement("div");
    secFriends.className = "ro-sub-section";
    const friendsHead = document.createElement("div");
    friendsHead.className = "ro-inline-form";
    const friendsTitle = document.createElement("h4");
    friendsTitle.textContent = "เพื่อนและคำขอเป็นเพื่อน";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.textContent = "รีเฟรช";
    refreshBtn.addEventListener("click", () => this._refreshFriendsList(true));
    friendsHead.append(friendsTitle, refreshBtn);
    secFriends.append(friendsHead);

    if (!this.supabaseSession) {
      const hint = document.createElement("p");
      hint.textContent = "เข้าสู่ระบบผ่าน Supabase เพื่อเพิ่มเพื่อนและดูสถานะออนไลน์";
      secFriends.append(hint);
    } else {
      const addForm = document.createElement("form");
      addForm.className = "ro-inline-form";
      const addInput = document.createElement("input");
      addInput.type = "text";
      addInput.maxLength = 24;
      addInput.placeholder = "ชื่อผู้เล่นที่ต้องการเพิ่ม";
      addInput.autocomplete = "off";
      const addBtn = document.createElement("button");
      addBtn.type = "submit";
      addBtn.textContent = "เพิ่มเพื่อน";
      addForm.append(addInput, addBtn);
      addForm.addEventListener("submit", async event => {
        event.preventDefault();
        const displayName = addInput.value.trim();
        if (!displayName) return;
        addBtn.disabled = true;
        await this._postFriendAction({ action: "request", display_name: displayName });
        addBtn.disabled = false;
        addInput.value = "";
      });
      secFriends.append(addForm);

      const flist = document.createElement("div");
      flist.className = "ro-friend-list";
      if (this.friendsLoading) {
        flist.textContent = "กำลังโหลดรายชื่อเพื่อน...";
      } else if (this.friendsError) {
        flist.textContent = this.friendsError;
      } else if (!this.friendsLoaded) {
        flist.textContent = "กดรีเฟรชเพื่อโหลดรายชื่อเพื่อน";
      } else if (!this.friendsData.length) {
        flist.textContent = "ยังไม่มีเพื่อน เพิ่มเพื่อนด้วยชื่อผู้เล่นด้านบน";
      } else {
        for (const friend of this.friendsData) {
          const item = document.createElement("div");
          item.className = "ro-friend-row";
          const info = document.createElement("div");
          const name = document.createElement("strong");
          name.textContent = friend.other?.display_name || "ผู้เล่น";
          const detail = document.createElement("small");
          if (friend.status === "accepted") {
            const online = friend.other?.presence_state === "online";
            detail.textContent = online
              ? `ออนไลน์ · ${friend.other.character_name || "อยู่ในเกม"} · ${friend.other.map_name || "ไม่ทราบแผนที่"}`
              : "ออฟไลน์";
            detail.dataset.state = online ? "online" : "offline";
          } else if (friend.status === "pending" && friend.direction === "incoming") {
            detail.textContent = "ส่งคำขอเป็นเพื่อนถึงคุณ";
          } else {
            detail.textContent = "รอผู้เล่นตอบรับคำขอ";
          }
          info.append(name, detail);
          const actions = document.createElement("div");
          actions.className = "ro-friend-actions";
          const actionButton = (label, action, danger = false) => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = label;
            if (danger) button.classList.add("danger");
            button.addEventListener("click", () => this._postFriendAction({ action, id: friend.id }));
            return button;
          };
          if (friend.status === "pending" && friend.direction === "incoming") {
            actions.append(actionButton("ยอมรับ", "accept"), actionButton("ปฏิเสธ", "decline", true));
          } else if (friend.status === "accepted") {
            if (friend.other?.presence_state === "online" && friend.other.character_name) {
              const invite = document.createElement("button");
              invite.type = "button";
              invite.textContent = "ชวนเข้าปาร์ตี้";
              invite.addEventListener("click", () => this.ws.inviteParty(friend.other.character_name));
              actions.append(invite);
            }
            actions.append(actionButton("ลบเพื่อน", "remove", true));
          }
          item.append(info, actions);
          flist.append(item);
        }
      }
      secFriends.append(flist);
      if (!this.friendsLoaded && !this.friendsLoading) this._refreshFriendsList();
    }
    body.append(secParty, secFriends);
  }

  async _postFriendAction(payload) {
    if (!this.supabaseSession) return;
    try {
      const res = await fetch("/api/friends", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.supabaseSession.access_token}` },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "จัดการรายชื่อเพื่อนไม่สำเร็จ");
      this.showToast(payload.action === "request" ? "ส่งคำขอเป็นเพื่อนแล้ว" :
        payload.action === "accept" ? "เพิ่มเพื่อนสำเร็จ" :
        payload.action === "decline" ? "ปฏิเสธคำขอแล้ว" : "ลบเพื่อนแล้ว");
      await this._refreshFriendsList(true);
    } catch (error) {
      this.showToast(error.message || "จัดการรายชื่อเพื่อนไม่สำเร็จ");
    }
  }

  async _refreshFriendsList(force = false) {
    if (!this.supabaseSession || this.friendsLoading || (this.friendsLoaded && !force)) return;
    this.friendsLoading = true;
    this.friendsError = null;
    if (this.openWindows.has("party")) this._renderPartyWindow();
    try {
      const res = await fetch("/api/friends", {
        headers: { Authorization: `Bearer ${this.supabaseSession.access_token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "โหลดรายชื่อเพื่อนไม่สำเร็จ");
      if (Array.isArray(data.friends)) {
        this.friendsData = data.friends;
        this.friendsLoaded = true;
      }
    } catch (error) {
      this.friendsError = error.message || "โหลดรายชื่อเพื่อนไม่สำเร็จ";
      this.showToast(this.friendsError);
    } finally {
      this.friendsLoading = false;
      if (this.openWindows.has("party")) this._renderPartyWindow();
    }
  }

  _renderGmWindow() {
    const body = this.root.querySelector("#win-body-gm");
    const grfMaps = this.vfs.listMapBasenames(200);
    const knownMaps = [...new Set([...Object.keys(RO_MAPS), ...grfMaps])].slice(0, 120);

    body.innerHTML = `
      <div class="ro-gm-grid">
        <div class="ro-gm-row">
          <button type="button" data-cmd="@heal">@heal เต็ม</button>
          <button type="button" data-cmd="@lvup 5">@lvup +5</button>
          <button type="button" data-cmd="@jlvl 10">@jlvl +10</button>
          <button type="button" data-cmd="@zeny 50000">@zeny +50k</button>
          <button type="button" data-cmd="@killall">@killall</button>
        </div>
        <div class="ro-gm-row">
          <span>สูตรเกม (Mode):</span>
          <button type="button" id="gm-mode-pre" ${this.mode === RO_MODES.PRE_RENEWAL ? "class='active'" : ""}>Pre-Renewal Classic</button>
          <button type="button" id="gm-mode-ren" ${this.mode === RO_MODES.RENEWAL ? "class='active'" : ""}>Renewal</button>
        </div>
        <div class="ro-inline-form">
          <select id="gm-map-select">${knownMaps.map(m => `<option value="${m}" ${m === this.mapName ? "selected" : ""}>${m}</option>`).join("")}</select>
          <button type="button" id="gm-warp-go">Warp Map</button>
        </div>
        <div class="ro-inline-form">
          <select id="gm-job-select">${Object.values(RO_JOBS).map(j => `<option value="${j.id}">${j.name}</option>`).join("")}</select>
          <button type="button" id="gm-job-go">เปลี่ยนอาชีพ</button>
        </div>
        <div class="ro-inline-form">
          <select id="gm-mob-select">${Object.keys(RO_MONSTERS).map(m => `<option value="${m}">${RO_MONSTERS[m].name}</option>`).join("")}</select>
          <button type="button" id="gm-mob-go">Spawn ×3</button>
        </div>
        <div class="ro-inline-form">
          <select id="gm-item-select">${Object.values(RO_ITEMS).map(it => `<option value="${it.id}">#${it.id} ${it.name}</option>`).join("")}</select>
          <button type="button" id="gm-item-go">เสกไอเทม ×5</button>
        </div>
        <div class="ro-inline-form">
          <input type="text" id="gm-announce-input" placeholder="ข้อความประกาศทั้งเซิร์ฟเวอร์..." />
          <button type="button" id="gm-announce-go">ประกาศ</button>
        </div>
      </div>
    `;
    body.querySelectorAll("[data-cmd]").forEach(btn => {
      btn.addEventListener("click", () => this.ws.sendChat(btn.dataset.cmd, "map"));
    });
    body.querySelector("#gm-mode-pre").addEventListener("click", () => this.ws.setMode(RO_MODES.PRE_RENEWAL));
    body.querySelector("#gm-mode-ren").addEventListener("click", () => this.ws.setMode(RO_MODES.RENEWAL));
    body.querySelector("#gm-warp-go").addEventListener("click", () => {
      this.ws.sendChat(`@warp ${body.querySelector("#gm-map-select").value}`, "map");
    });
    body.querySelector("#gm-job-go").addEventListener("click", () => {
      this.ws.sendChat(`@job ${body.querySelector("#gm-job-select").value}`, "map");
    });
    body.querySelector("#gm-mob-go").addEventListener("click", () => {
      this.ws.sendChat(`@spawn ${body.querySelector("#gm-mob-select").value} 3`, "map");
    });
    body.querySelector("#gm-item-go").addEventListener("click", () => {
      this.ws.sendChat(`@item ${body.querySelector("#gm-item-select").value} 5`, "map");
    });
    body.querySelector("#gm-announce-go").addEventListener("click", () => {
      const txt = body.querySelector("#gm-announce-input").value.trim();
      if (txt) {
        this.ws.sendChat(`@announce ${txt}`, "map");
        body.querySelector("#gm-announce-input").value = "";
      }
    });
  }

  onEngineFrame(dt) {
    // 1. Poll directional movement from WASD/Arrows or Touch Joystick
    this._pollDirectionalMove();

    // 2. Update floating entity nameplates & combat damage popups
    this._updateWorldOverlays();

    // 3. Draw real GAT Mini-Map
    this._renderMiniMap();
  }

  _pollDirectionalMove() {
    if (!this.char || this.char.hp <= 0) return;
    let right = 0;
    let forward = 0;
    if (this.keysDown.has("w") || this.keysDown.has("arrowup")) forward += 1;
    if (this.keysDown.has("s") || this.keysDown.has("arrowdown")) forward -= 1;
    if (this.keysDown.has("d") || this.keysDown.has("arrowright")) right += 1;
    if (this.keysDown.has("a") || this.keysDown.has("arrowleft")) right -= 1;

    if (this.joyVec.active) {
      right += this.joyVec.x;
      forward += -this.joyVec.y;
    }

    const len = Math.hypot(right, forward);
    if (len < 0.15) return;

    const now = performance.now();
    if (now - this.lastMoveSentAt < 120) return;
    this.lastMoveSentAt = now;

    right /= len;
    forward /= len;
    const yaw = this.engine.camYaw;
    const worldDx = right * Math.cos(yaw) + forward * -Math.sin(yaw);
    const worldDz = right * -Math.sin(yaw) + forward * -Math.cos(yaw);
    const gatDx = worldDx;
    const gatDy = -worldDz;

    const stepDist = 4.5;
    const destX = Math.round((this.char.x + gatDx * stepDist) * 10) / 10;
    const destY = Math.round((this.char.y + gatDy * stepDist) * 10) / 10;
    if (this.engine.isWalkable(Math.floor(destX), Math.floor(destY))) {
      this.ws.move(destX, destY);
    } else {
      // Slide along walkable axis
      if (this.engine.isWalkable(Math.floor(destX), Math.floor(this.char.y))) {
        this.ws.move(destX, this.char.y);
      } else if (this.engine.isWalkable(Math.floor(this.char.x), Math.floor(destY))) {
        this.ws.move(this.char.x, destY);
      }
    }
  }

  _updateWorldOverlays() {
    const positions = this.engine.getOverlayPositions();
    const frag = document.createDocumentFragment();
    const posById = new Map();

    for (const item of positions) {
      posById.set(item.id, item);
      const ent = item.meta;
      if (!ent) continue;

      const label = document.createElement("div");
      label.className = `ro-tag tag-${item.kind}`;
      label.style.transform = `translate3d(${item.screenX.toFixed(1)}px, ${item.screenY.toFixed(1)}px, 0) translate(-50%, -100%)`;

      if (item.kind === "monster" || item.kind === "player") {
        const pct = Math.max(0, Math.min(100, ((ent.hp || 0) / Math.max(1, ent.maxHp || 1)) * 100));
        const nameSpan = document.createElement("span");
        nameSpan.textContent = `${ent.name}${ent.lv ? ` Lv.${ent.lv}` : ""}`;
        const hpBar = document.createElement("i");
        hpBar.className = "mini-hp";
        const hpFill = document.createElement("b");
        hpFill.style.width = `${pct}%`;
        hpBar.append(hpFill);
        label.append(nameSpan, hpBar);
      } else {
        label.textContent = ent.name || "";
      }
      frag.append(label);
    }

    const now = performance.now();
    this.popups = this.popups.filter(p => now - p.bornAt < p.duration);
    for (const p of this.popups) {
      const anchor = posById.get(p.entityId);
      if (!anchor) continue;
      const t = (now - p.bornAt) / p.duration;
      const pop = document.createElement("div");
      pop.className = "ro-dmg-pop";
      pop.textContent = p.text;
      pop.style.color = p.color;
      pop.style.opacity = String(1 - t * t);
      pop.style.transform = `translate3d(${anchor.screenX.toFixed(1)}px, ${(anchor.screenY - 18 - t * 34).toFixed(1)}px, 0) translate(-50%, -100%)`;
      frag.append(pop);
    }

    this.overlaysEl.replaceChildren(frag);
  }

  _ensureMinimapBase() {
    const gat = this.engine.mapBundle?.gat;
    if (!gat) return null;
    if (this.minimapBaseMap === this.mapName && this.minimapBaseCanvas) return this.minimapBaseCanvas;

    const c = document.createElement("canvas");
    c.width = 136;
    c.height = 136;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#0e1420";
    ctx.fillRect(0, 0, 136, 136);

    const sx = 136 / gat.width;
    const sy = 136 / gat.height;
    for (let gy = 0; gy < gat.height; gy += 2) {
      for (let gx = 0; gx < gat.width; gx += 2) {
        const raw = gat.tiles[gy * gat.width + gx];
        const t = gat.version === "1.3" ? raw & ~0x80 : raw;
        if (t === 0 || t === 3) {
          ctx.fillStyle = t === 3 ? "#2b5c94" : "#3a4f70";
          ctx.fillRect(gx * sx, 136 - (gy + 2) * sy, Math.max(1, sx * 2), Math.max(1, sy * 2));
        }
      }
    }
    this.minimapBaseCanvas = c;
    this.minimapBaseMap = this.mapName;
    return c;
  }

  _renderMiniMap() {
    const gat = this.engine.mapBundle?.gat;
    if (!gat) return;
    const base = this._ensureMinimapBase();
    const ctx = this.minimapCtx;
    ctx.clearRect(0, 0, 136, 136);
    if (base) ctx.drawImage(base, 0, 0);

    const toMini = (x, y) => ({
      mx: (x / gat.width) * 136,
      my: 136 - (y / gat.height) * 136
    });

    // Warps
    ctx.fillStyle = "#5ee7ff";
    for (const w of this.warps) {
      const { mx, my } = toMini(w.x, w.y);
      ctx.fillRect(mx - 2.5, my - 2.5, 5, 5);
    }

    // Entities
    for (const ent of this.entities.values()) {
      const { mx, my } = toMini(ent.x, ent.y);
      if (ent.kind === "npc") ctx.fillStyle = "#ffd66b";
      else if (ent.kind === "monster") ctx.fillStyle = "#ff6767";
      else if (ent.kind === "player" && ent.id !== this.char?.id) ctx.fillStyle = "#7cf29c";
      else continue;
      ctx.fillRect(mx - 1.5, my - 1.5, 3, 3);
    }

    // Local Player
    if (this.char) {
      const { mx, my } = toMini(this.char.x, this.char.y);
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(mx, my, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#d9b66b";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  dispose() {
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
  }
}
