/**
 * Authoritative MMORPG WebSocket Client for Ragnarok Browser Online (/ws).
 */
export class RoWebSocketClient {
  constructor() {
    this.ws = null;
    this.listeners = new Map();
    this.connected = false;
    this.reconnectTimer = null;
    this.lastAuthPayload = null;
  }

  on(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
    return () => this.listeners.get(type)?.delete(fn);
  }

  _emit(type, payload) {
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of set) fn(payload);
    }
    const any = this.listeners.get("*");
    if (any) {
      for (const fn of any) fn(type, payload);
    }
  }

  connect() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${proto}//${location.host}/ws`;
    this.ws = new WebSocket(wsUrl);

    this.ws.addEventListener("open", () => {
      this.connected = true;
      this._emit("ws:open", {});
      if (this.lastAuthPayload) {
        this.send("auth", this.lastAuthPayload);
      }
    });

    this.ws.addEventListener("message", event => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg && msg.type) this._emit(msg.type, msg);
      } catch {
        // Ignore malformed packets
      }
    });

    this.ws.addEventListener("close", () => {
      this.connected = false;
      this._emit("ws:close", {});
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        if (this.lastAuthPayload) this.connect();
      }, 2500);
    });

    this.ws.addEventListener("error", () => {
      this._emit("ws:error", {});
    });
  }

  send(type, data = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type, ...data }));
    return true;
  }

  authenticate(payload) {
    this.lastAuthPayload = payload;
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.send("auth", payload);
    } else {
      this.connect();
    }
  }

  createChar({ name, sex, hairId }) {
    return this.send("char:create", { name, sex, hairId });
  }

  deleteChar(charId) {
    return this.send("char:delete", { charId });
  }

  selectChar(charId) {
    return this.send("char:select", { charId });
  }

  saveChar() {
    return this.send("char:save", {});
  }

  move(x, y) {
    return this.send("move", { x, y });
  }

  turn(dirOrDelta) {
    if (typeof dirOrDelta === "object" && dirOrDelta !== null) {
      return this.send("turn", dirOrDelta);
    }
    return this.send("turn", { delta: dirOrDelta >= 0 ? 1 : -1 });
  }

  attack(targetId) {
    return this.send("attack", { targetId });
  }

  useSkill(skillId, targetId = null) {
    return this.send("skill:use", { skillId, targetId });
  }

  statUp(stat) {
    return this.send("stat:up", { stat });
  }

  useItem(itemId) {
    return this.send("item:use", { itemId });
  }

  equipItem(itemId) {
    return this.send("item:equip", { itemId });
  }

  unequipItem(slot) {
    return this.send("item:unequip", { slot });
  }

  pickupDrop(dropId) {
    return this.send("drop:pickup", { dropId });
  }

  talkNpc(npcId) {
    return this.send("npc:talk", { npcId });
  }

  npcAction(action, extra = {}) {
    return this.send("npc:action", { action, ...extra });
  }

  enterWarp(warpIndex) {
    return this.send("warp:enter", { warpIndex });
  }

  sendChat(text, channel = "map") {
    return this.send("chat:send", { text, channel });
  }

  createParty(name) {
    return this.send("party:create", { name });
  }

  inviteParty(targetName) {
    return this.send("party:invite", { targetName });
  }

  acceptPartyInvite() {
    return this.send("party:accept", {});
  }

  declinePartyInvite() {
    return this.send("party:decline", {});
  }

  leaveParty() {
    return this.send("party:leave", {});
  }

  setMode(mode) {
    return this.send("mode:set", { mode });
  }

  disconnect() {
    clearTimeout(this.reconnectTimer);
    this.lastAuthPayload = null;
    this.ws?.close();
    this.ws = null;
  }
}
