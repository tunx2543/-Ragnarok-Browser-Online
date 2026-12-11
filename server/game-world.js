import { randomUUID } from "node:crypto";
import { WebSocketServer } from "ws";
import {
  RO_ITEMS,
  RO_JOBS,
  RO_MAPS,
  RO_MODES,
  RO_MONSTERS,
  RO_SKILLS,
  computeDerivedStats,
  computeDamage,
  expForNextBaseLevel,
  expForNextJobLevel,
  statPointCost
} from "../shared/ro-config.js";

function computeDir(dx, dy) {
  // Maps delta (dx, dy) in GAT coordinates (+X East, +Y North) to RO 8-direction index (0=S..7=SE)
  if (dx === 0 && dy === 0) return 0;
  const angle = Math.atan2(dy, dx); // 0=E, PI/2=N, PI=W, -PI/2=S
  // South (-PI/2) -> 0, SW (-3PI/4) -> 1, W (PI) -> 2, NW (3PI/4) -> 3, N (PI/2) -> 4, NE (PI/4) -> 5, E (0) -> 6, SE (-PI/4) -> 7
  const deg = (angle * 180) / Math.PI;
  const shifted = ((-deg - 90 + 360) % 360);
  return Math.round(shifted / 45) % 8;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

export class GameWorldServer {
  constructor({ authenticateToken, supabaseRequest, findRathenaAccount, getProfile, rathenaDb = null, allowLocalGm = false, isProduction = undefined }) {
    this.authenticateToken = authenticateToken;
    this.supabaseRequest = supabaseRequest;
    this.findRathenaAccount = findRathenaAccount;
    this.getProfile = getProfile;
    this.rathenaDb = rathenaDb;
    this.allowLocalGm = Boolean(allowLocalGm);
    this.isProduction = isProduction;

    this.mode = RO_MODES.PRE_RENEWAL;
    this.accounts = new Map(); // accountId -> { id, email, gmLevel, rathenaAccountId, characters: [] }
    this.clients = new Map(); // ws -> session
    this.maps = new Map(); // mapName -> { name, npcs, warps, monsters, drops }
    this.parties = new Map(); // partyId -> { id, name, leaderId, memberIds: Set<charId> }
    this.nextId = 1;

    this._initDefaultMaps();
    this.tickHandle = setInterval(() => this._tick(0.1), 100);
  }

  _uid(prefix) {
    return `${prefix}_${this.nextId++}`;
  }

  _initDefaultMaps() {
    for (const mapName of Object.keys(RO_MAPS)) {
      this._ensureMap(mapName);
    }
  }

  _ensureMap(mapName) {
    const key = String(mapName || "prontera").toLowerCase();
    if (this.maps.has(key)) return this.maps.get(key);

    const cfg = RO_MAPS[key] || {
      name: key,
      nameTh: key,
      town: false,
      defaultSpawn: { x: 150, y: 150 },
      warps: [{ x: 150, y: 140, radius: 5, toMap: "prontera", toX: 156, toY: 184, label: "กลับ → Prontera" }],
      npcs: [{ id: `npc_kafra_${key}`, name: "Kafra Employee", sprite: "4_f_kafra1", x: 154, y: 154, dir: 0, kind: "kafra" }],
      // Unknown maps must never receive generic monsters automatically.
      spawns: []
    };

    const instance = {
      name: key,
      config: cfg,
      npcs: cfg.npcs.map(n => ({ ...n, kind: "npc", npcType: n.kind })),
      warps: cfg.warps.map(w => ({ ...w })),
      monsters: new Map(),
      drops: new Map(),
      navigation: null,
      spawnsInitialized: false
    };

    // Spawn only after the client has loaded this map's real GAT walkability grid.
    // This prevents mobs from appearing at random coordinates before terrain is known.

    this.maps.set(key, instance);
    return instance;
  }

  _isWalkableMapCell(mapInstance, x, y) {
    const nav = mapInstance?.navigation;
    if (!nav || !Number.isFinite(x) || !Number.isFinite(y)) return false;
    const cx = Math.floor(x), cy = Math.floor(y);
    if (cx < 0 || cy < 0 || cx >= nav.width || cy >= nav.height) return false;
    const index = cy * nav.width + cx;
    return Boolean(nav.walkable[index >> 3] & (1 << (index & 7)));
  }

  _pickWalkableSpawn(mapInstance, area = null, near = null, ignoreMobId = null) {
    const nav = mapInstance?.navigation;
    if (!nav) return null;
    const [rawX0, rawX1, rawY0, rawY1] = area || [0, nav.width - 1, 0, nav.height - 1];
    let x0 = clamp(Math.floor(Math.min(rawX0, rawX1)), 0, nav.width - 1);
    let x1 = clamp(Math.ceil(Math.max(rawX0, rawX1)), 0, nav.width - 1);
    let y0 = clamp(Math.floor(Math.min(rawY0, rawY1)), 0, nav.height - 1);
    let y1 = clamp(Math.ceil(Math.max(rawY0, rawY1)), 0, nav.height - 1);
    if (x1 < x0 || y1 < y0) return null;

    const isAvailable = (x, y) => this._isWalkableMapCell(mapInstance, x, y) &&
      ![...mapInstance.monsters.values()].some(m => m.id !== ignoreMobId && m.deadUntil <= Date.now() && dist(m.x, m.y, x, y) < 2);
    for (let attempt = 0; attempt < 500; attempt++) {
      const x = near
        ? clamp(Math.floor(near.x + (Math.random() * 2 - 1) * 10), x0, x1)
        : Math.floor(x0 + Math.random() * (x1 - x0 + 1));
      const y = near
        ? clamp(Math.floor(near.y + (Math.random() * 2 - 1) * 10), y0, y1)
        : Math.floor(y0 + Math.random() * (y1 - y0 + 1));
      if (isAvailable(x, y)) return { x, y };
    }
    // Sparse walkable regions should still work deterministically after random sampling.
    const scanX0 = near ? Math.max(x0, Math.floor(near.x) - 10) : x0;
    const scanX1 = near ? Math.min(x1, Math.floor(near.x) + 10) : x1;
    const scanY0 = near ? Math.max(y0, Math.floor(near.y) - 10) : y0;
    const scanY1 = near ? Math.min(y1, Math.floor(near.y) + 10) : y1;
    const startX = near ? clamp(Math.floor(near.x), scanX0, scanX1) : x0;
    const startY = near ? clamp(Math.floor(near.y), scanY0, scanY1) : y0;
    for (let offsetY = 0; offsetY <= scanY1 - scanY0; offsetY++) {
      const y = scanY0 + ((startY - scanY0 + offsetY) % (scanY1 - scanY0 + 1));
      for (let offsetX = 0; offsetX <= scanX1 - scanX0; offsetX++) {
        const x = scanX0 + ((startX - scanX0 + offsetX) % (scanX1 - scanX0 + 1));
        if (isAvailable(x, y)) return { x, y };
      }
    }
    return null;
  }

  _initializeMapSpawns(mapInstance) {
    if (!mapInstance || mapInstance.config?.town === true || !mapInstance.navigation || mapInstance.spawnsInitialized) return 0;
    mapInstance.spawnsInitialized = true;
    let spawned = 0;
    for (const rule of Array.isArray(mapInstance.config?.spawns) ? mapInstance.config.spawns : []) {
      const count = clamp(Math.floor(Number(rule.count) || 0), 0, 500);
      for (let i = 0; i < count; i++) {
        if (this._spawnMonster(mapInstance, rule.mob, rule.area, null, rule.respawnMs)) spawned++;
      }
    }
    return spawned;
  }

  _handleMapNavigation(session, msg) {
    const char = session.char;
    const mapName = String(msg.map || "").toLowerCase();
    if (!char || mapName !== char.map) {
      return this._send(session.ws, { type: "map:navigation:error", message: "ข้อมูลเส้นทางไม่ตรงกับแผนที่ปัจจุบัน" });
    }
    const width = Number(msg.width), height = Number(msg.height);
    const cells = width * height;
    const encoded = typeof msg.walkable === "string" ? msg.walkable : "";
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 2048 || height > 2048 || !Number.isSafeInteger(cells) || cells > 4_194_304 ||
        encoded.length > 750_000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
      return this._send(session.ws, { type: "map:navigation:error", message: "ข้อมูล GAT มีขนาดหรือรูปแบบไม่ถูกต้อง" });
    }
    const walkable = Buffer.from(encoded, "base64");
    if (walkable.length !== Math.ceil(cells / 8)) {
      return this._send(session.ws, { type: "map:navigation:error", message: "ขนาดข้อมูล GAT ไม่ตรงกับมิติแผนที่" });
    }

    const mapInst = this._ensureMap(mapName);
    if (!mapInst.navigation) {
      mapInst.navigation = { width, height, walkable };
      const spawned = this._initializeMapSpawns(mapInst);
      for (const [, other] of this.clients) {
        if (other.char?.map !== mapName) continue;
        const player = other.char;
        if (!this._isWalkableMapCell(mapInst, player.x, player.y)) {
          let safe = this._pickWalkableSpawn(mapInst, null, { x: player.x, y: player.y });
          const fallback = mapInst.config.defaultSpawn;
          if (!safe && this._isWalkableMapCell(mapInst, fallback.x, fallback.y)) safe = fallback;
          if (!safe) safe = this._pickWalkableSpawn(mapInst);
          if (safe) {
            player.x = safe.x;
            player.y = safe.y;
            player.targetX = safe.x;
            player.targetY = safe.y;
            player.action = "idle";
            this._send(other.ws, { type: "char:update", char: this._serializeChar(player) });
            this._broadcastToMap(mapName, { type: "entity:upsert", entity: this._publicPlayer(player) }, player.id);
          }
        }
        this._sendMapSnapshot(other);
      }
      return this._send(session.ws, { type: "map:navigation:ready", map: mapName, width, height, spawned });
    }

    if (mapInst.navigation.width !== width || mapInst.navigation.height !== height) {
      return this._send(session.ws, { type: "map:navigation:error", message: "แผนที่นี้ลงทะเบียนข้อมูล GAT ไปแล้วด้วยขนาดอื่น" });
    }
    return this._send(session.ws, {
      type: "map:navigation:ready",
      map: mapName,
      width,
      height,
      spawned: mapInst.monsters.size
    });
  }

  _spawnMonster(mapInstance, mobKey, area = null, exactPos = null, respawnMs = 7000) {
    // Towns are safe zones; mobs also require a real GAT walkability grid.
    if (!mapInstance || mapInstance.config?.town === true || !mapInstance.navigation) return null;
    const tpl = RO_MONSTERS[mobKey];
    if (!tpl) return null;
    const spawnArea = area || [0, mapInstance.navigation.width - 1, 0, mapInstance.navigation.height - 1];
    const position = exactPos
      ? (this._isWalkableMapCell(mapInstance, exactPos.x, exactPos.y) ? exactPos : null)
      : this._pickWalkableSpawn(mapInstance, spawnArea);
    if (!position) return null;
    const spawnX = Math.floor(position.x);
    const spawnY = Math.floor(position.y);
    const mob = {
      id: this._uid("mob"),
      kind: "monster",
      mobKey,
      name: tpl.name,
      sprite: tpl.sprite,
      lv: tpl.lv,
      hp: tpl.maxHp,
      maxHp: tpl.maxHp,
      atk: tpl.atk,
      def: tpl.def,
      mdef: tpl.mdef,
      baseExp: tpl.baseExp,
      jobExp: tpl.jobExp,
      speed: tpl.speed,
      range: tpl.range,
      aggressive: tpl.aggressive,
      drops: tpl.drops,
      x: spawnX,
      y: spawnY,
      spawnX,
      spawnY,
      area: spawnArea,
      respawnMs: clamp(Number(respawnMs) || 7000, 1000, 3_600_000),
      targetX: spawnX,
      targetY: spawnY,
      dir: Math.floor(Math.random() * 8),
      action: "idle",
      targetCharId: null,
      nextAttackAt: 0,
      nextMoveAt: Date.now() + 1000 + Math.random() * 3000,
      deadUntil: 0
    };
    mapInstance.monsters.set(mob.id, mob);
    return mob;
  }

  _isGmEmail(email) {
    const list = (process.env.GM_EMAILS || "")
      .split(",")
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    return email ? list.includes(email.toLowerCase()) : false;
  }

  _getOrCreateAccount(id, email, gmLevel = 0, rathenaAccountId = null) {
    if (!this.accounts.has(id)) {
      this.accounts.set(id, {
        id,
        email,
        gmLevel,
        rathenaAccountId,
        characters: []
      });
    } else {
      const acc = this.accounts.get(id);
      acc.gmLevel = gmLevel;
      if (rathenaAccountId) acc.rathenaAccountId = rathenaAccountId;
    }
    return this.accounts.get(id);
  }

  _serializeChar(c) {
    const derived = computeDerivedStats(c, this.mode);
    c.maxHp = derived.maxHp;
    c.maxSp = derived.maxSp;
    c.hp = clamp(c.hp, 0, c.maxHp);
    c.sp = clamp(c.sp, 0, c.maxSp);
    return {
      ...c,
      derived,
      nextBaseExp: expForNextBaseLevel(c.baseLv, this.mode),
      nextJobExp: expForNextJobLevel(c.jobLv, c.job, this.mode)
    };
  }

  attach(httpServer) {
    this.wss = new WebSocketServer({ server: httpServer, path: "/ws" });
    this.wss.on("connection", ws => {
      const session = {
        ws,
        account: null,
        char: null,
        attackTargetId: null,
        nextAttackAt: 0,
        skillCooldowns: new Map(),
        lastChatAt: 0,
        lastPersistAt: 0,
        persistInFlight: false,
        activeNpcId: null,
        pendingPartyInvite: null
      };
      this.clients.set(ws, session);
      this._send(ws, {
        type: "welcome",
        mode: this.mode,
        serverTime: Date.now(),
        rathenaConfigured: Boolean(process.env.RATHENA_DB_HOST)
      });

      ws.on("message", raw => {
        this._handleMessage(session, raw).catch(err => {
          this._send(ws, { type: "error", message: err?.message || "Server error" });
        });
      });

      ws.on("close", () => {
        if (session.char) {
          this._removeFromParty(session.char);
          this._persistCharIfLinked(session.account, session.char).catch(err => {
            console.warn("[save] disconnect save failed:", err?.message || err);
          });
          const mapName = session.char.map;
          this._broadcastToMap(mapName, { type: "entity:remove", id: session.char.id }, session.char.id);
        }
        this.clients.delete(ws);
      });
    });
  }

  close() {
    clearInterval(this.tickHandle);
    if (this.wss) {
      for (const client of this.wss.clients) {
        try { client.close(); } catch {}
      }
      this.wss.close();
    }
  }

  _send(ws, payload) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  _broadcastAll(payload) {
    for (const [ws] of this.clients) this._send(ws, payload);
  }

  _broadcastToMap(mapName, payload, excludeCharId = null) {
    for (const [ws, sess] of this.clients) {
      if (sess.char && sess.char.map === mapName && sess.char.id !== excludeCharId) {
        this._send(ws, payload);
      }
    }
  }

  async _handleMessage(session, raw) {
    let msg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== "string") return;

    if (msg.type === "auth") {
      return this._handleAuth(session, msg);
    }

    if (!session.account) {
      return this._send(session.ws, { type: "error", message: "กรุณาเข้าสู่ระบบก่อน" });
    }

    switch (msg.type) {
      case "char:create":
        return this._handleCharCreate(session, msg);
      case "char:delete":
        return this._handleCharDelete(session, msg);
      case "char:select":
        return this._handleCharSelect(session, msg);
      case "char:save":
        return this._handleCharSave(session);
      case "map:navigation":
        return this._handleMapNavigation(session, msg);
      case "move":
        return this._handleMove(session, msg);
      case "turn":
        return this._handleTurn(session, msg);
      case "attack":
        return this._handleAttackRequest(session, msg);
      case "skill:use":
        return this._handleSkillUse(session, msg);
      case "stat:up":
        return this._handleStatUp(session, msg);
      case "item:use":
        return this._handleItemUse(session, msg);
      case "item:equip":
        return this._handleItemEquip(session, msg);
      case "item:unequip":
        return this._handleItemUnequip(session, msg);
      case "drop:pickup":
        return this._handlePickup(session, msg);
      case "npc:talk":
        return this._handleNpcTalk(session, msg);
      case "npc:action":
        return this._handleNpcAction(session, msg);
      case "warp:enter":
        return this._handleWarpEnter(session, msg);
      case "chat:send":
        return this._handleChat(session, msg);
      case "party:create":
        return this._handlePartyCreate(session, msg);
      case "party:invite":
        return this._handlePartyInvite(session, msg);
      case "party:accept":
        return this._handlePartyAccept(session);
      case "party:decline":
        return this._handlePartyDecline(session);
      case "party:leave":
        return this._handlePartyLeave(session);
      case "mode:set":
        if (session.account.gmLevel < 99) {
          return this._send(session.ws, { type: "error", message: "ต้องมีสิทธิ์ GM เพื่อเปลี่ยน Pre-Renewal / Renewal" });
        }
        return this._setMode(msg.mode, session);
    }
  }

  async _persistCharIfLinked(account, char) {
    if (!account?.supabaseToken || !this.supabaseRequest) {
      return { saved: false, reason: "supabase_user_session_missing" };
    }
    const userId = encodeURIComponent(account.id);
    const charId = encodeURIComponent(char.id);
    await this.supabaseRequest(
      `/rest/v1/ro_player_characters?on_conflict=user_id,char_id`,
      {
        token: account.supabaseToken,
        method: "POST",
        body: {
          user_id: account.id,
          char_id: char.id,
          character_data: char,
          updated_at: new Date().toISOString()
        }
      }
    );

    let savedToRathena = false;
    let rathenaReason = "rathena_not_linked";
    if (account.rathenaAccountId && this.rathenaDb?.saveRathenaCharacter && this.rathenaDb?.isRathenaConfigured?.()) {
      const mirror = await this.rathenaDb.saveRathenaCharacter(account.rathenaAccountId, char);
      savedToRathena = Boolean(mirror?.saved);
      rathenaReason = mirror?.reason || null;
    }
    return { saved: true, savedToSupabase: true, savedToRathena, rathenaReason };
  }

  async _deletePersistentChar(account, char) {
    if (!account?.supabaseToken || !this.supabaseRequest) return { deleted: false, reason: "supabase_user_session_missing" };
    await this.supabaseRequest(
      `/rest/v1/ro_player_characters?user_id=eq.${encodeURIComponent(account.id)}&char_id=eq.${encodeURIComponent(char.id)}`,
      { token: account.supabaseToken, method: "DELETE" }
    );
    if (account.rathenaAccountId && char.rathenaCharId && this.rathenaDb?.deleteRathenaCharacter) {
      await this.rathenaDb.deleteRathenaCharacter(account.rathenaAccountId, char.rathenaCharId).catch(err => {
        console.warn("[save] rAthena mirror delete failed:", err?.message || err);
      });
    }
    return { deleted: true };
  }

  async _handleCharSave(session) {
    if (!session.char) return;
    try {
      const res = await this._persistCharIfLinked(session.account, session.char);
      if (!res.saved) {
        return this._send(session.ws, { type: "char:saved", saved: false, savedToSupabase: false, savedToRathena: false, message: "ยังบันทึกไม่ได้ กรุณาเข้าสู่ระบบใหม่" });
      }
      return this._send(session.ws, {
        type: "char:saved",
        saved: true,
        savedToSupabase: true,
        savedToRathena: res.savedToRathena,
        message: res.savedToRathena
          ? "บันทึกตัวละครลง Supabase และ rAthena MySQL แล้ว"
          : "บันทึกตัวละครลงฐานข้อมูลถาวร Supabase แล้ว"
      });
    } catch (error) {
      console.error("[save] character save failed:", error?.message || error);
      return this._send(session.ws, { type: "char:saved", saved: false, savedToSupabase: false, savedToRathena: false, message: "บันทึกไม่สำเร็จ กรุณาลองอีกครั้ง" });
    }
  }

  async _handleAuth(session, msg) {
    const prod = this.isProduction !== undefined ? this.isProduction : process.env.NODE_ENV === "production";
    let accountId = null;
    let email = "adventurer@local";
    let gmLevel = 0;
    let rathenaAccountId = null;
    let supabaseToken = null;

    if (msg.token && this.authenticateToken) {
      const auth = await this.authenticateToken(msg.token);
      if (!auth) {
        return this._send(session.ws, { type: "auth:error", message: "Supabase session ไม่ถูกต้องหรือหมดอายุ" });
      }
      accountId = auth.user.id;
      supabaseToken = auth.token;
      email = auth.user.email || accountId;
      if (this._isGmEmail(email)) gmLevel = 99;
      if (this.getProfile && this.findRathenaAccount) {
        const profile = await this.getProfile(accountId, email).catch(() => null);
        if (profile?.rathena_account_id) {
          rathenaAccountId = Number(profile.rathena_account_id);
          // GM authorization is controlled only by the server-side GM_EMAILS allowlist.
          // rAthena group_id must not grant GM access to any other Supabase account.
        }
      }
    } else if (!prod && (!process.env.SUPABASE_URL || !process.env.SUPABASE_PUBLISHABLE_KEY)) {
      // Local standalone dev mode ONLY when not in production and Supabase Auth is unconfigured.
      // Regular players never get GM privileges; only explicit dev/test opt-in can act as GM.
      const name = String(msg.username || "Player").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20) || "Player";
      accountId = `local_${name.toLowerCase()}`;
      email = `${name}@local`;
      const localGmOptIn = this.allowLocalGm || process.env.ALLOW_LOCAL_GM === "true";
      const localGmUser = process.env.LOCAL_GM_USER ? process.env.LOCAL_GM_USER.toLowerCase() : null;
      if (localGmOptIn && (!localGmUser || localGmUser === name.toLowerCase())) {
        gmLevel = 99;
      }
    } else {
      return this._send(session.ws, {
        type: "auth:error",
        message: prod ? "Production mode ต้องเข้าสู่ระบบผ่าน Supabase Auth ก่อนเข้าเล่นเกม" : "กรุณาเข้าสู่ระบบผ่าน Supabase Auth"
      });
    }

    const account = this._getOrCreateAccount(accountId, email, gmLevel, rathenaAccountId);
    account.supabaseToken = supabaseToken;
    let persistenceMode = supabaseToken ? "supabase-postgres" : "session-memory";

    if (supabaseToken && this.supabaseRequest) {
      try {
        const rows = await this.supabaseRequest(
          `/rest/v1/ro_player_characters?select=char_id,character_data&user_id=eq.${encodeURIComponent(accountId)}&order=created_at.asc`,
          { token: supabaseToken }
        );
        if (!Array.isArray(rows)) throw new Error("Character storage returned an invalid response");
        account.characters = rows
          .filter(row => row?.character_data && typeof row.character_data === "object")
          .map(row => ({
            ...row.character_data,
            id: String(row.char_id),
            accountId,
            gmLevel
          }));
        persistenceMode = "supabase-postgres";

        // One-time import for accounts already linked to a configured rAthena database.
        if (rows.length === 0 && rathenaAccountId && this.rathenaDb?.loadRathenaCharacters && this.rathenaDb?.isRathenaConfigured?.()) {
          const legacyChars = await this.rathenaDb.loadRathenaCharacters(rathenaAccountId);
          if (Array.isArray(legacyChars) && legacyChars.length) {
            for (const char of legacyChars.slice(0, 6)) {
              char.accountId = accountId;
              const saved = await this._persistCharIfLinked(account, char);
              if (!saved.saved) throw new Error("Could not import existing rAthena characters");
            }
            account.characters = legacyChars.slice(0, 6);
          }
        }
      } catch (error) {
        console.error("[auth] persistent character load failed:", error?.message || error);
        return this._send(session.ws, {
          type: "auth:error",
          message: "โหลดข้อมูลตัวละครจากฐานข้อมูลไม่สำเร็จ ระบบจะไม่สร้างตัวละครใหม่ทับข้อมูลเดิม กรุณาลองเข้าสู่ระบบอีกครั้ง"
        });
      }
    }

    session.account = account;
    this._send(session.ws, {
      type: "auth:ok",
      account: { id: account.id, email: account.email, gmLevel: account.gmLevel },
      mode: this.mode,
      persistenceMode,
      rathenaConnected: Boolean(rathenaAccountId && this.rathenaDb?.isRathenaConfigured?.()),
      characters: account.characters.map(c => this._serializeChar(c))
    });
  }

  async _handleCharCreate(session, msg) {
    const acc = session.account;
    if (acc.characters.length >= 6) {
      return this._send(session.ws, { type: "error", message: "สร้างตัวละครได้สูงสุด 6 ตัว" });
    }
    const name = String(msg.name || "").trim().slice(0, 24);
    if (name.length < 2) {
      return this._send(session.ws, { type: "error", message: "ชื่อตัวละครต้องมีอย่างน้อย 2 ตัวอักษร" });
    }
    if (acc.characters.some(c => c.name.toLowerCase() === name.toLowerCase())) {
      return this._send(session.ws, { type: "error", message: "มีตัวละครชื่อนี้ในบัญชีแล้ว" });
    }
    const allowedStarterJobs = ["novice", "swordsman", "mage", "archer", "acolyte", "merchant", "thief"];
    const requestedJob = String(msg.job || "novice").toLowerCase();
    if (!allowedStarterJobs.includes(requestedJob)) {
      return this._send(session.ws, { type: "error", message: "อาชีพเริ่มต้นไม่ถูกต้อง" });
    }
    const starterWeaponByJob = {
      novice: 1201,
      swordsman: 1101,
      mage: 1601,
      archer: 1701,
      acolyte: 1601,
      merchant: 1201,
      thief: 1201
    };

    const sex = msg.sex === "F" ? "F" : "M";
    const hairId = clamp(Number(msg.hairId) || 1, 1, 25);

    const char = {
      id: `char_${randomUUID()}`,
      accountId: acc.id,
      kind: "player",
      name,
      job: requestedJob,
      sex,
      hairId,
      baseLv: 1,
      jobLv: 1,
      baseExp: 0,
      jobExp: 0,
      zeny: 500,
      statPoints: 48,
      skillPoints: 1,
      stats: { str: 5, agi: 5, vit: 5, int: 5, dex: 5, luk: 5 },
      equipment: { weapon: starterWeaponByJob[requestedJob] || 1201, armor: 2301 },
      inventory: [
        { itemId: 512, qty: 10 },
        { itemId: 501, qty: 10 },
        { itemId: 601, qty: 3 },
        { itemId: 602, qty: 2 }
      ],
      map: "prontera",
      saveMap: "prontera",
      saveX: 156,
      saveY: 184,
      x: 156,
      y: 184,
      targetX: 156,
      targetY: 184,
      dir: 0,
      action: "idle",
      hp: 100,
      maxHp: 100,
      sp: 30,
      maxSp: 30,
      partyId: null,
      gmLevel: acc.gmLevel
    };
    const d = computeDerivedStats(char, this.mode);
    char.maxHp = d.maxHp;
    char.hp = d.maxHp;
    char.maxSp = d.maxSp;
    char.sp = d.maxSp;

    acc.characters.push(char);
    if (acc.supabaseToken) {
      try {
        const saved = await this._persistCharIfLinked(acc, char);
        if (!saved.saved) throw new Error("Persistent save unavailable");
      } catch (error) {
        acc.characters.pop();
        console.error("[save] new character save failed:", error?.message || error);
        return this._send(session.ws, { type: "error", message: "สร้างตัวละครไม่สำเร็จ เพราะบันทึกฐานข้อมูลไม่ได้ กรุณาลองใหม่" });
      }
    }
    this._send(session.ws, {
      type: "char:list",
      characters: acc.characters.map(c => this._serializeChar(c))
    });
  }

  async _handleCharDelete(session, msg) {
    const acc = session.account;
    const idx = acc.characters.findIndex(c => c.id === msg.charId);
    if (idx < 0) return;
    const removed = acc.characters[idx];
    if (acc.supabaseToken) {
      try {
        const result = await this._deletePersistentChar(acc, removed);
        if (!result.deleted) throw new Error("Persistent delete unavailable");
      } catch (error) {
        console.error("[save] character delete failed:", error?.message || error);
        return this._send(session.ws, { type: "error", message: "ลบตัวละครไม่สำเร็จ ฐานข้อมูลยังไม่ได้ยืนยันการลบ" });
      }
    }
    acc.characters.splice(idx, 1);
    if (session.char?.id === msg.charId) session.char = null;
    this._send(session.ws, {
      type: "char:list",
      characters: acc.characters.map(c => this._serializeChar(c))
    });
  }

  _handleCharSelect(session, msg) {
    const acc = session.account;
    const char = acc.characters.find(c => c.id === msg.charId);
    if (!char) {
      return this._send(session.ws, { type: "error", message: "ไม่พบตัวละครที่เลือก" });
    }
    if (session.char) {
      this._removeFromParty(session.char);
      this._broadcastToMap(session.char.map, { type: "entity:remove", id: session.char.id }, session.char.id);
    }
    char.gmLevel = acc.gmLevel;
    session.char = char;
    session.attackTargetId = null;
    this._enterMap(session, char.map, char.x, char.y);
  }

  _enterMap(session, mapName, x, y) {
    const char = session.char;
    if (!char) return;
    const prevMap = char.map;
    if (prevMap && prevMap !== mapName) {
      this._broadcastToMap(prevMap, { type: "entity:remove", id: char.id }, char.id);
    }
    const mapInst = this._ensureMap(mapName);
    char.map = mapInst.name;
    char.x = Number.isFinite(x) ? x : mapInst.config.defaultSpawn.x;
    char.y = Number.isFinite(y) ? y : mapInst.config.defaultSpawn.y;
    char.targetX = char.x;
    char.targetY = char.y;
    char.action = "idle";
    session.attackTargetId = null;
    session.movePath = null;

    this._send(session.ws, {
      type: "map:enter",
      mode: this.mode,
      map: mapInst.name,
      mapTitle: mapInst.config.nameTh || mapInst.config.name,
      warps: mapInst.warps,
      npcs: mapInst.npcs,
      char: this._serializeChar(char)
    });

    this._sendMapSnapshot(session);
    this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) }, char.id);
  }

  _publicPlayer(c) {
    return {
      id: c.id,
      kind: "player",
      name: c.name,
      job: c.job,
      sex: c.sex,
      hairId: c.hairId,
      baseLv: c.baseLv,
      hp: c.hp,
      maxHp: c.maxHp,
      x: c.x,
      y: c.y,
      dir: c.dir,
      action: c.action
    };
  }

  _sendMapSnapshot(session) {
    const char = session.char;
    if (!char) return;
    const mapInst = this.maps.get(char.map);
    if (!mapInst) return;

    const entities = [];
    for (const [, s] of this.clients) {
      if (s.char && s.char.map === char.map) {
        entities.push({ ...this._publicPlayer(s.char), isLocal: s.char.id === char.id });
      }
    }
    for (const mob of mapInst.monsters.values()) {
      if (mob.deadUntil > Date.now()) continue;
      entities.push({
        id: mob.id,
        kind: "monster",
        name: mob.name,
        sprite: mob.sprite,
        lv: mob.lv,
        hp: mob.hp,
        maxHp: mob.maxHp,
        x: mob.x,
        y: mob.y,
        dir: mob.dir,
        action: mob.action
      });
    }
    for (const npc of mapInst.npcs) {
      entities.push({ ...npc });
    }
    for (const drop of mapInst.drops.values()) {
      entities.push({
        id: drop.id,
        kind: "drop",
        name: drop.name,
        sprite: drop.resource,
        itemId: drop.itemId,
        qty: drop.qty,
        x: drop.x,
        y: drop.y
      });
    }

    this._send(session.ws, {
      type: "map:state",
      map: mapInst.name,
      entities
    });
  }


  _findWalkablePath(mapInstance, startX, startY, targetX, targetY, maxExpanded = 80_000) {
    const nav = mapInstance?.navigation;
    if (!nav || !this._isWalkableMapCell(mapInstance, startX, startY) ||
        !this._isWalkableMapCell(mapInstance, targetX, targetY)) return null;
    const width = nav.width, height = nav.height;
    const start = Math.floor(startY) * width + Math.floor(startX);
    const goal = Math.floor(targetY) * width + Math.floor(targetX);
    if (start === goal) return [{ x: targetX, y: targetY }];

    const total = width * height;
    const gScore = new Float32Array(total);
    gScore.fill(Infinity);
    const cameFrom = new Int32Array(total);
    cameFrom.fill(-1);
    const closed = new Uint8Array(total);
    const open = [];
    const heuristic = (x, y) => {
      const dx = Math.abs(x - Math.floor(targetX));
      const dy = Math.abs(y - Math.floor(targetY));
      return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
    };
    const push = node => {
      let i = open.length;
      open.push(node);
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (open[parent].f <= node.f) break;
        open[i] = open[parent];
        i = parent;
      }
      open[i] = node;
    };
    const pop = () => {
      const first = open[0];
      const last = open.pop();
      if (open.length) {
        let i = 0;
        while (true) {
          let child = i * 2 + 1;
          if (child >= open.length) break;
          if (child + 1 < open.length && open[child + 1].f < open[child].f) child++;
          if (open[child].f >= last.f) break;
          open[i] = open[child];
          i = child;
        }
        open[i] = last;
      }
      return first;
    };

    const sx = start % width, sy = Math.floor(start / width);
    gScore[start] = 0;
    push({ index: start, f: heuristic(sx, sy) });
    const directions = [
      [-1, 0, 1], [1, 0, 1], [0, -1, 1], [0, 1, 1],
      [-1, -1, Math.SQRT2], [1, -1, Math.SQRT2],
      [-1, 1, Math.SQRT2], [1, 1, Math.SQRT2]
    ];
    let expanded = 0;
    let found = false;
    while (open.length && expanded < maxExpanded) {
      const current = pop();
      const index = current.index;
      if (closed[index]) continue;
      if (index === goal) { found = true; break; }
      closed[index] = 1;
      expanded++;
      const x = index % width, y = Math.floor(index / width);
      for (const [dx, dy, cost] of directions) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (closed[next] || !this._isWalkableMapCell(mapInstance, nx, ny)) continue;
        if (dx && dy &&
            (!this._isWalkableMapCell(mapInstance, x + dx, y) ||
             !this._isWalkableMapCell(mapInstance, x, y + dy))) continue;
        const tentative = gScore[index] + cost;
        if (tentative >= gScore[next]) continue;
        cameFrom[next] = index;
        gScore[next] = tentative;
        push({ index: next, f: tentative + heuristic(nx, ny) });
      }
    }
    if (!found) return null;
    const indices = [];
    let at = goal;
    while (at !== start) {
      if (at < 0 || cameFrom[at] < 0) return null;
      indices.push(at);
      at = cameFrom[at];
    }
    if (indices.length === 0) return null;
    indices.reverse();
    const path = indices.map(index => ({ x: (index % width) + 0.5, y: Math.floor(index / width) + 0.5 }));
    path[path.length - 1] = { x: targetX, y: targetY };
    return path;
  }

  _handleMove(session, msg) {
    const char = session.char;
    if (!char || char.hp <= 0) return;
    const mapInst = this.maps.get(char.map);
    const nav = mapInst?.navigation;
    const tx = Number(msg.x);
    const ty = Number(msg.y);
    if (!Number.isFinite(tx) || !Number.isFinite(ty) || !nav) {
      if (!nav) this._send(session.ws, { type: "toast", message: "กำลังโหลดข้อมูลเส้นทางของแผนที่ กรุณารอสักครู่" });
      return;
    }
    if (tx < 0 || ty < 0 || tx >= nav.width || ty >= nav.height ||
        !this._isWalkableMapCell(mapInst, tx, ty)) {
      return this._send(session.ws, { type: "toast", message: "ตำแหน่งนี้เดินไปไม่ได้" });
    }
    const now = Date.now();
    if (now - (session.lastMoveAt || 0) < 100) return;
    session.lastMoveAt = now;
    const path = this._findWalkablePath(mapInst, char.x, char.y, tx, ty);
    if (!path) return this._send(session.ws, { type: "toast", message: "ไม่พบเส้นทางเดินไปยังตำแหน่งนี้" });
    session.movePath = path;
    char.targetX = path[0].x;
    char.targetY = path[0].y;
    session.attackTargetId = null;
  }

  _handleTurn(session, msg) {
    const char = session.char;
    if (!char || char.hp <= 0) return;
    if (Number.isInteger(msg.dir)) {
      char.dir = ((msg.dir % 8) + 8) % 8;
    } else if (msg.delta === 1 || msg.delta === -1) {
      char.dir = (((char.dir || 0) + msg.delta) % 8 + 8) % 8;
    } else {
      return;
    }
    this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) });
  }

  _handleAttackRequest(session, msg) {
    const char = session.char;
    if (!char || char.hp <= 0) return;
    const mapInst = this.maps.get(char.map);
    const mob = mapInst?.monsters.get(msg.targetId);
    if (!mob || mob.deadUntil > Date.now()) return;
    session.movePath = null;
    session.attackTargetId = mob.id;
  }

  _handleSkillUse(session, msg) {
    const char = session.char;
    if (!char || char.hp <= 0) return;
    const skill = RO_SKILLS[msg.skillId];
    if (!skill) return;
    const job = RO_JOBS[char.job] || RO_JOBS.novice;
    if (!job.skills.includes(skill.id) && char.gmLevel < 99) {
      return this._send(session.ws, { type: "toast", message: "อาชีพนี้ยังไม่สามารถใช้สกิลนี้ได้" });
    }
    const now = Date.now();
    const readyAt = session.skillCooldowns.get(skill.id) || 0;
    if (now < readyAt) return;
    if (char.sp < skill.sp) {
      return this._send(session.ws, { type: "toast", message: "SP ไม่เพียงพอ" });
    }
    if (skill.zenyCost && char.zeny < skill.zenyCost) {
      return this._send(session.ws, { type: "toast", message: "Zeny ไม่เพียงพอ" });
    }

    const derived = computeDerivedStats(char, this.mode);
    const mapInst = this.maps.get(char.map);
    const targetMob = mapInst?.monsters.get(msg.targetId || session.attackTargetId);
    if (skill.type === "physical" || skill.type === "magic") {
      if (targetMob && targetMob.deadUntil > now) {
        return this._send(session.ws, { type: "toast", message: "เป้าหมายตายไปแล้ว" });
      }
      if (!targetMob && !skill.aoe) {
        return this._send(session.ws, { type: "toast", message: "เลือกมอนสเตอร์เป็นเป้าหมายก่อนใช้สกิล" });
      }
      if (targetMob && dist(char.x, char.y, targetMob.x, targetMob.y) > skill.range + 2) {
        return this._send(session.ws, { type: "toast", message: "เป้าหมายอยู่ไกลเกินระยะสกิล" });
      }
    }

    char.sp -= skill.sp;
    if (skill.zenyCost) char.zeny -= skill.zenyCost;
    session.skillCooldowns.set(skill.id, now + skill.cooldownMs);
    char.action = skill.type === "magic" ? "cast" : "attack";

    if (skill.type === "heal") {
      const amount = Math.floor((skill.power || 40) + char.stats.int * 3 + char.baseLv * 4);
      char.hp = Math.min(derived.maxHp, char.hp + amount);
      this._broadcastToMap(char.map, {
        type: "combat:event",
        kind: "heal",
        sourceId: char.id,
        targetId: char.id,
        amount,
        skillName: skill.name
      });
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      return;
    }

    if (skill.type === "buff") {
      this._broadcastToMap(char.map, {
        type: "combat:event",
        kind: "buff",
        sourceId: char.id,
        targetId: char.id,
        skillName: skill.name
      });
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      return;
    }

    // Offensive skill: target range was validated before consuming SP/Zeny.
    const center = targetMob || char;
    const hitMobs = [];
    if (skill.aoe) {
      for (const mob of mapInst.monsters.values()) {
        if (mob.deadUntil > now) continue;
        if (dist(center.x, center.y, mob.x, mob.y) <= skill.aoe) hitMobs.push(mob);
      }
    } else if (targetMob && targetMob.deadUntil <= now) {
      if (dist(char.x, char.y, targetMob.x, targetMob.y) <= skill.range + 2) {
        hitMobs.push(targetMob);
      } else {
        char.targetX = targetMob.x;
        char.targetY = targetMob.y;
        return this._send(session.ws, { type: "toast", message: "เป้าหมายอยู่ไกลเกินระยะสกิล" });
      }
    }

    for (const mob of hitMobs) {
      const { damage, isCrit } = computeDamage({
        attackerDerived: derived,
        defenderDef: mob.def,
        defenderSoftDef: mob.lv,
        skill,
        mode: this.mode
      });
      this._applyDamageToMob(session, mapInst, mob, damage, isCrit, skill.name);
    }

    this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
  }

  _applyDamageToMob(session, mapInst, mob, damage, isCrit, skillName = null) {
    const char = session.char;
    mob.hp = Math.max(0, mob.hp - damage);
    mob.targetCharId = char.id;
    mob.action = "hurt";
    char.dir = computeDir(mob.x - char.x, mob.y - char.y);

    this._broadcastToMap(char.map, {
      type: "combat:event",
      kind: "damage",
      sourceId: char.id,
      targetId: mob.id,
      damage,
      isCrit,
      skillName,
      targetHp: mob.hp,
      targetMaxHp: mob.maxHp
    });

    if (mob.hp <= 0) {
      mob.deadUntil = Date.now() + (mob.respawnMs || 7000);
      mob.targetCharId = null;
      mob.action = "dead";
      if (session.attackTargetId === mob.id) session.attackTargetId = null;

      this._broadcastToMap(char.map, { type: "entity:remove", id: mob.id });

      // Award EXP (party share on same map if in a party)
      this._awardExp(char, mob.baseExp, mob.jobExp);

      // Roll drops
      for (const dropRule of mob.drops || []) {
        if (Math.random() <= dropRule.rate) {
          const item = RO_ITEMS[dropRule.itemId];
          if (!item) continue;
          const drop = {
            id: this._uid("drop"),
            kind: "drop",
            itemId: item.id,
            name: item.name,
            resource: item.resource,
            qty: 1,
            x: mob.x + (Math.random() * 2 - 1),
            y: mob.y + (Math.random() * 2 - 1),
            expiresAt: Date.now() + 60_000
          };
          mapInst.drops.set(drop.id, drop);
          this._broadcastToMap(char.map, {
            type: "entity:upsert",
            entity: { ...drop, sprite: drop.resource }
          });
        }
      }
    }
  }

  _awardExp(killer, baseExp, jobExp) {
    const party = killer.partyId ? this.parties.get(killer.partyId) : null;
    const recipients = [];
    if (party) {
      for (const [, sess] of this.clients) {
        if (sess.char && party.memberIds.has(sess.char.id) && sess.char.map === killer.map && sess.char.hp > 0) {
          recipients.push(sess);
        }
      }
    }
    if (!recipients.length) {
      const killerSess = [...this.clients.values()].find(s => s.char?.id === killer.id);
      if (killerSess) recipients.push(killerSess);
    }

    const shareBase = Math.max(1, Math.floor(baseExp / recipients.length));
    const shareJob = Math.max(1, Math.floor(jobExp / recipients.length));

    for (const sess of recipients) {
      const c = sess.char;
      c.baseExp += shareBase;
      c.jobExp += shareJob;

      let leveled = false;
      while (c.baseExp >= expForNextBaseLevel(c.baseLv, this.mode)) {
        c.baseExp -= expForNextBaseLevel(c.baseLv, this.mode);
        c.baseLv++;
        c.statPoints += Math.floor(c.baseLv / 5) + 3;
        leveled = true;
      }
      while (c.jobExp >= expForNextJobLevel(c.jobLv, c.job, this.mode)) {
        c.jobExp -= expForNextJobLevel(c.jobLv, c.job, this.mode);
        c.jobLv++;
        c.skillPoints++;
      }

      if (leveled) {
        const d = computeDerivedStats(c, this.mode);
        c.maxHp = d.maxHp;
        c.maxSp = d.maxSp;
        c.hp = c.maxHp;
        c.sp = c.maxSp;
        this._broadcastToMap(c.map, { type: "combat:event", kind: "levelup", targetId: c.id, baseLv: c.baseLv });
      }
      this._send(sess.ws, { type: "char:update", char: this._serializeChar(c) });
    }
  }

  _handleStatUp(session, msg) {
    const char = session.char;
    if (!char) return;
    const stat = String(msg.stat || "").toLowerCase();
    if (!["str", "agi", "vit", "int", "dex", "luk"].includes(stat)) return;
    const cap = this.mode === RO_MODES.RENEWAL ? 130 : 99;
    const cur = char.stats[stat];
    if (cur >= cap) return;
    const cost = statPointCost(cur);
    if (char.statPoints < cost) {
      return this._send(session.ws, { type: "toast", message: "Status Points ไม่พอ" });
    }
    char.statPoints -= cost;
    char.stats[stat] = cur + 1;
    this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
  }

  _giveItem(char, itemId, qty = 1) {
    const item = RO_ITEMS[itemId];
    qty = Math.floor(Number(qty));
    if (!item || !Number.isSafeInteger(qty) || qty < 1) return false;
    if (item.type === "equip") {
      for (let i = 0; i < qty; i++) char.inventory.push({ itemId, qty: 1 });
    } else {
      const slot = char.inventory.find(x => x.itemId === itemId);
      if (slot) slot.qty += qty;
      else char.inventory.push({ itemId, qty });
    }
    return true;
  }

  _handleItemUse(session, msg) {
    const char = session.char;
    if (!char) return;
    const idx = char.inventory.findIndex(x => x.itemId === msg.itemId && x.qty > 0);
    if (idx < 0) return;
    const item = RO_ITEMS[msg.itemId];
    if (!item || item.type !== "consumable") return;

    char.inventory[idx].qty--;
    if (char.inventory[idx].qty <= 0) char.inventory.splice(idx, 1);

    const d = computeDerivedStats(char, this.mode);
    if (item.healHp) char.hp = Math.min(d.maxHp, char.hp + item.healHp);
    if (item.healSp) char.sp = Math.min(d.maxSp, char.sp + item.healSp);
    if (item.teleport === "save") {
      this._enterMap(session, char.saveMap || "prontera", char.saveX || 156, char.saveY || 184);
      return;
    }
    if (item.teleport === "random") {
      const mapInst = this.maps.get(char.map);
      const base = mapInst?.config.defaultSpawn || { x: 150, y: 150 };
      this._enterMap(session, char.map, base.x + Math.floor(Math.random() * 40 - 20), base.y + Math.floor(Math.random() * 40 - 20));
      return;
    }
    this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
  }

  _handleItemEquip(session, msg) {
    const char = session.char;
    if (!char) return;
    const idx = char.inventory.findIndex(x => x.itemId === Number(msg.itemId) && x.qty > 0);
    if (idx < 0) return;
    const item = RO_ITEMS[Number(msg.itemId)];
    if (!item || item.type !== "equip" || !item.slot) return;

    const prev = char.equipment[item.slot];
    if (char.inventory[idx].qty > 1) char.inventory[idx].qty--;
    else char.inventory.splice(idx, 1);
    if (prev) char.inventory.push({ itemId: prev, qty: 1 });
    char.equipment[item.slot] = item.id;
    this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
  }

  _handleItemUnequip(session, msg) {
    const char = session.char;
    if (!char || !msg.slot) return;
    const prev = char.equipment[msg.slot];
    if (!prev) return;
    delete char.equipment[msg.slot];
    char.inventory.push({ itemId: prev, qty: 1 });
    this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
  }

  _handlePickup(session, msg) {
    const char = session.char;
    if (!char || char.hp <= 0) return;
    const mapInst = this.maps.get(char.map);
    const drop = mapInst?.drops.get(msg.dropId);
    if (!drop) return;
    if (dist(char.x, char.y, drop.x, drop.y) > 6) {
      session.movePath = null;
      char.targetX = drop.x;
      char.targetY = drop.y;
      return;
    }
    mapInst.drops.delete(drop.id);
    this._giveItem(char, drop.itemId, drop.qty);
    char.action = "pickup";
    this._broadcastToMap(char.map, { type: "entity:remove", id: drop.id });
    this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
    this._send(session.ws, { type: "toast", message: `เก็บ ${drop.name} ×${drop.qty}` });
  }

  _handleNpcTalk(session, msg) {
    const char = session.char;
    if (!char) return;
    const mapInst = this.maps.get(char.map);
    const npc = mapInst?.npcs.find(n => n.id === msg.npcId);
    if (!npc) return;
    if (dist(char.x, char.y, npc.x, npc.y) > 8) {
      session.activeNpcId = null;
      return this._send(session.ws, { type: "toast", message: "เดินเข้าไปใกล้ NPC ก่อนพูดคุย" });
    }
    session.activeNpcId = npc.id;

    if (npc.npcType === "kafra") {
      return this._send(session.ws, {
        type: "npc:dialog",
        npc,
        title: "Kafra Service",
        body: "ยินดีต้อนรับสู่บริการ Kafra! ต้องการฟื้นฟู HP/SP หรือบันทึกจุดเกิดหรือไม่?",
        options: [
          { action: "heal", label: "ฟื้นฟู HP / SP เต็ม (ฟรี)" },
          { action: "save", label: "บันทึกจุดเกิดที่นี่ (Save Point)" },
          { action: "close", label: "ปิดหน้าต่าง" }
        ]
      });
    }
    if (npc.npcType === "job_master") {
      const options = [];
      if (char.job === "novice" && char.jobLv >= 10) {
        for (const jobId of ["swordsman", "mage", "archer", "acolyte", "merchant", "thief"]) {
          options.push({ action: "job_change", value: jobId, label: `เปลี่ยนอาชีพ → ${RO_JOBS[jobId].name}` });
        }
      } else if (["swordsman", "mage", "acolyte"].includes(char.job) && char.jobLv >= 40) {
        const map2 = { swordsman: "knight", mage: "wizard", acolyte: "priest" };
        const next = map2[char.job];
        options.push({ action: "job_change", value: next, label: `เลื่อนขั้นอาชีพ → ${RO_JOBS[next].name}` });
      }
      options.push({ action: "close", label: "ปิดหน้าต่าง" });
      return this._send(session.ws, {
        type: "npc:dialog",
        npc,
        title: "Job Master",
        body:
          options.length > 1
            ? "เจ้าพร้อมสำหรับการเปลี่ยนอาชีพแล้ว จงเลือกเส้นทางของเจ้า:"
            : `ตอนนี้คุณเป็น ${RO_JOBS[char.job].name} (Job Lv.${char.jobLv}) · ต้องใช้ Job Lv.10 (สำหรับ Novice) หรือ Job Lv.40 (สำหรับคลาส 1)`,
        options
      });
    }
    if (npc.npcType === "shop") {
      return this._send(session.ws, {
        type: "npc:dialog",
        npc,
        title: npc.name,
        body: "เลือกซื้อไอเทมหรือขายไอเทมในกระเป๋า:",
        shopItems: (npc.items || []).map(id => RO_ITEMS[id]).filter(Boolean),
        options: [{ action: "close", label: "ปิดร้านค้า" }]
      });
    }
    if (npc.npcType === "warp") {
      return this._send(session.ws, {
        type: "npc:dialog",
        npc,
        title: "Warp Guide",
        body: "เลือกเมืองหรือทุ่งเก็บเลเวลที่ต้องการเดินทาง (ฟรี):",
        options: [
          { action: "warp", value: "prontera", label: "Prontera (เมืองหลวง)" },
          { action: "warp", value: "prt_fild08", label: "Prontera Field 08 (Poring / Lunatic)" },
          { action: "warp", value: "izlude", label: "Izlude (เมืองท่า)" },
          { action: "warp", value: "geffen", label: "Geffen (เมืองเวทมนตร์)" },
          { action: "warp", value: "payon", label: "Payon (หมู่บ้านพายอน)" },
          { action: "warp", value: "morocc", label: "Morocc (เมืองทะเลทราย)" },
          { action: "close", label: "ยกเลิก" }
        ]
      });
    }
  }

  _handleNpcAction(session, msg) {
    const char = session.char;
    if (!char) return;
    if (msg.action === "close") {
      session.activeNpcId = null;
      return;
    }
    const mapInst = this.maps.get(char.map);
    const npc = mapInst?.npcs.find(n => n.id === session.activeNpcId);
    if (!npc || dist(char.x, char.y, npc.x, npc.y) > 8) {
      session.activeNpcId = null;
      return this._send(session.ws, { type: "toast", message: "ต้องอยู่ใกล้ NPC เพื่อใช้บริการ" });
    }
    const action = String(msg.action || "");
    const allowed =
      (["heal", "save"].includes(action) && npc.npcType === "kafra") ||
      (action === "job_change" && npc.npcType === "job_master") ||
      (["buy", "sell"].includes(action) && npc.npcType === "shop") ||
      (action === "warp" && npc.npcType === "warp");
    if (!allowed) return this._send(session.ws, { type: "toast", message: "NPC นี้ไม่มีบริการดังกล่าว" });
    if (action === "buy" && !(npc.items || []).includes(Number(msg.itemId))) {
      return this._send(session.ws, { type: "toast", message: "ร้านค้านี้ไม่มีไอเทมดังกล่าว" });
    }
    if (msg.action === "heal") {
      const d = computeDerivedStats(char, this.mode);
      char.hp = d.maxHp;
      char.sp = d.maxSp;
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      this._send(session.ws, { type: "toast", message: "ฟื้นฟู HP และ SP เต็มแล้ว" });
    } else if (msg.action === "save") {
      char.saveMap = char.map;
      char.saveX = Math.round(char.x);
      char.saveY = Math.round(char.y);
      this._send(session.ws, { type: "toast", message: `บันทึกจุดเกิดที่ ${char.saveMap} (${char.saveX}, ${char.saveY})` });
    } else if (msg.action === "job_change") {
      const targetJob = RO_JOBS[msg.value];
      if (!targetJob) return;
      const tier2Map = { swordsman: "knight", mage: "wizard", acolyte: "priest" };
      if (char.job === "novice" && char.jobLv >= 10 && targetJob.tier === 1) {
        char.job = targetJob.id;
        char.jobLv = 1;
        char.jobExp = 0;
      } else if (tier2Map[char.job] === targetJob.id && char.jobLv >= 40) {
        char.job = targetJob.id;
        char.jobLv = 1;
        char.jobExp = 0;
      } else {
        return this._send(session.ws, { type: "toast", message: "Job Level หรือสายอาชีพยังไม่ตรงเงื่อนไข" });
      }
      this._persistCharIfLinked(session.account, char).catch(() => {});
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) });
      this._send(session.ws, { type: "toast", message: `เปลี่ยนอาชีพเป็น ${targetJob.name} สำเร็จ!` });
    } else if (msg.action === "buy") {
      const item = RO_ITEMS[Number(msg.itemId)];
      const qty = clamp(Math.floor(Number(msg.qty) || 1), 1, 100);
      if (!item || !Number.isFinite(item.price) || item.price <= 0) return;
      const total = item.price * qty;
      if (char.zeny < total) return this._send(session.ws, { type: "toast", message: "Zeny ไม่พอ" });
      char.zeny -= total;
      this._giveItem(char, item.id, qty);
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      this._send(session.ws, { type: "toast", message: `ซื้อ ${item.name} ×${qty} สำเร็จ` });
    } else if (msg.action === "sell") {
      const idx = char.inventory.findIndex(x => x.itemId === Number(msg.itemId));
      if (idx < 0) return;
      const item = RO_ITEMS[char.inventory[idx].itemId];
      const qty = clamp(Math.floor(Number(msg.qty) || 1), 1, char.inventory[idx].qty);
      const gain = Math.max(1, Math.floor((item?.price || 2) * 0.5)) * qty;
      char.inventory[idx].qty -= qty;
      if (char.inventory[idx].qty <= 0) char.inventory.splice(idx, 1);
      char.zeny += gain;
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      this._send(session.ws, { type: "toast", message: `ขาย ${item?.name || "Item"} ได้รับ ${gain}z` });
    } else if (msg.action === "warp") {
      const target = RO_MAPS[msg.value];
      if (!target) return;
      this._enterMap(session, msg.value, target.defaultSpawn.x, target.defaultSpawn.y);
    }
  }

  _handleWarpEnter(session, msg) {
    const char = session.char;
    if (!char) return;
    const mapInst = this.maps.get(char.map);
    const warpIndex = Number(msg.warpIndex);
    const warp = Number.isInteger(warpIndex) ? mapInst?.warps[warpIndex] : null;
    if (!warp) return;
    if (dist(char.x, char.y, warp.x, warp.y) > warp.radius + 2) {
      return this._send(session.ws, { type: "toast", message: "เดินเข้าไปใกล้ทางวาร์ปก่อน" });
    }
    this._enterMap(session, warp.toMap, warp.toX, warp.toY);
  }

  _handleChat(session, msg) {
    const char = session.char;
    if (!char) return;
    const now = Date.now();
    if (now - session.lastChatAt < 250) return;
    session.lastChatAt = now;

    const text = String(msg.text || "").trim().slice(0, 200);
    if (!text) return;

    if (text.startsWith("@")) {
      return this._handleGmCommand(session, text);
    }

    const channel = msg.channel === "party" ? "party" : msg.channel === "global" ? "global" : "map";
    const packet = {
      type: "chat:message",
      channel,
      sender: char.name,
      senderId: char.id,
      text,
      ts: now
    };

    if (channel === "global") {
      this._broadcastAll(packet);
    } else if (channel === "party") {
      const party = char.partyId ? this.parties.get(char.partyId) : null;
      if (!party) return this._send(session.ws, { type: "toast", message: "คุณยังไม่ได้อยู่ในปาร์ตี้" });
      for (const [ws, s] of this.clients) {
        if (s.char && party.memberIds.has(s.char.id)) this._send(ws, packet);
      }
    } else {
      this._broadcastToMap(char.map, packet);
    }
  }

  _setMode(newMode, session) {
    if (![RO_MODES.PRE_RENEWAL, RO_MODES.RENEWAL].includes(newMode)) return;
    this.mode = newMode;
    this._broadcastAll({
      type: "mode:changed",
      mode: this.mode,
      by: session?.char?.name || "GM"
    });
    for (const [ws, s] of this.clients) {
      if (s.char) this._send(ws, { type: "char:update", char: this._serializeChar(s.char) });
    }
  }

  _handleGmCommand(session, raw) {
    const char = session.char;
    if (session.account.gmLevel < 99) {
      return this._send(session.ws, { type: "chat:message", channel: "system", sender: "System", text: "ไม่มีสิทธิ์ GM (gmLevel < 99)", ts: Date.now() });
    }
    const [cmd, ...args] = raw.slice(1).split(/\s+/);
    const op = cmd.toLowerCase();

    if (op === "heal") {
      const d = computeDerivedStats(char, this.mode);
      char.hp = d.maxHp;
      char.sp = d.maxSp;
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      return this._send(session.ws, { type: "toast", message: "GM Heal: ฟื้นฟู HP/SP เต็ม" });
    }
    if (op === "zeny") {
      const amt = clamp(Number(args[0]) || 10000, -1_000_000_000, 1_000_000_000);
      char.zeny = Math.max(0, char.zeny + amt);
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      return this._send(session.ws, { type: "toast", message: `GM Zeny: ${char.zeny.toLocaleString()}z` });
    }
    if (op === "lvup" || op === "blvl") {
      const add = clamp(Number(args[0]) || 1, 1, 99);
      const maxBase = this.mode === RO_MODES.RENEWAL ? 175 : 99;
      char.baseLv = clamp(char.baseLv + add, 1, maxBase);
      char.statPoints += add * 6;
      const d = computeDerivedStats(char, this.mode);
      char.maxHp = d.maxHp; char.maxSp = d.maxSp; char.hp = d.maxHp; char.sp = d.maxSp;
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      return this._send(session.ws, { type: "toast", message: `Base Lv.${char.baseLv}` });
    }
    if (op === "jlvl") {
      const add = clamp(Number(args[0]) || 1, 1, 60);
      const cap = RO_JOBS[char.job]?.maxJobLv[this.mode] || 50;
      char.jobLv = clamp(char.jobLv + add, 1, cap);
      char.skillPoints += add;
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      return this._send(session.ws, { type: "toast", message: `Job Lv.${char.jobLv}` });
    }
    if (op === "job" || op === "jobchange") {
      const job = RO_JOBS[String(args[0] || "").toLowerCase()];
      if (!job) return this._send(session.ws, { type: "toast", message: "อาชีพที่ใช้ได้: " + Object.keys(RO_JOBS).join(", ") });
      char.job = job.id;
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) });
      return this._send(session.ws, { type: "toast", message: `เปลี่ยนอาชีพเป็น ${job.name}` });
    }
    if (op === "item") {
      const id = Number(args[0]);
      const qty = clamp(Math.floor(Number(args[1]) || 1), 1, 100);
      if (!this._giveItem(char, id, qty)) {
        return this._send(session.ws, { type: "toast", message: "ไม่พบ Item ID (เช่น 501, 504, 1116, 1601, 1701)" });
      }
      this._send(session.ws, { type: "char:update", char: this._serializeChar(char) });
      return this._send(session.ws, { type: "toast", message: `เสกไอเทม #${id} ×${qty}` });
    }
    if (op === "warp" || op === "map") {
      const mapName = String(args[0] || "prontera").toLowerCase();
      const wx = args[1] !== undefined ? Number(args[1]) : undefined;
      const wy = args[2] !== undefined ? Number(args[2]) : undefined;
      return this._enterMap(session, mapName, wx, wy);
    }
    if (op === "spawn" || op === "monster") {
      const key = String(args[0] || "poring").toLowerCase();
      const count = clamp(Number(args[1]) || 1, 1, 20);
      const mapInst = this.maps.get(char.map);
      if (!RO_MONSTERS[key]) return this._send(session.ws, { type: "toast", message: "มอนสเตอร์: " + Object.keys(RO_MONSTERS).join(", ") });
      if (mapInst?.config?.town === true) return this._send(session.ws, { type: "toast", message: "ไม่สามารถเรียกมอนสเตอร์ในเขตเมืองหรือ Safe Zone ได้" });
      if (!mapInst?.navigation) return this._send(session.ws, { type: "toast", message: "ยังไม่ได้โหลดข้อมูล GAT ของแผนที่ จึงยังเรียกมอนสเตอร์ไม่ได้" });
      let spawned = 0;
      for (let i = 0; i < count; i++) {
        const mob = this._spawnMonster(mapInst, key, [char.x - 10, char.x + 10, char.y - 10, char.y + 10], null);
        if (!mob) continue;
        spawned++;
        this._broadcastToMap(char.map, {
          type: "entity:upsert",
          entity: { id: mob.id, kind: "monster", name: mob.name, sprite: mob.sprite, lv: mob.lv, hp: mob.hp, maxHp: mob.maxHp, x: mob.x, y: mob.y, dir: mob.dir, action: mob.action }
        });
      }
      return this._send(session.ws, { type: "toast", message: spawned ? `Spawn ${key} ×${spawned}` : "ไม่พบช่องเดินได้ใกล้ตำแหน่งนี้" });
    }
    if (op === "killall") {
      const mapInst = this.maps.get(char.map);
      for (const mob of mapInst.monsters.values()) {
        if (mob.deadUntil <= Date.now()) {
          mob.deadUntil = Date.now() + (mob.respawnMs || 7000);
          this._broadcastToMap(char.map, { type: "entity:remove", id: mob.id });
        }
      }
      return this._send(session.ws, { type: "toast", message: "กำจัดมอนสเตอร์ทั้งหมดบนแผนที่แล้ว" });
    }
    if (op === "mode") {
      return this._setMode(args[0] === "renewal" ? RO_MODES.RENEWAL : RO_MODES.PRE_RENEWAL, session);
    }
    if (op === "announce") {
      const text = args.join(" ").trim();
      if (text) this._broadcastAll({ type: "gm:announce", sender: char.name, text });
      return;
    }
    if (op === "who") {
      const names = [...this.clients.values()].filter(s => s.char).map(s => `${s.char.name} (${s.char.map})`);
      return this._send(session.ws, { type: "chat:message", channel: "system", sender: "GM", text: `ออนไลน์ ${names.length} คน: ${names.join(", ")}`, ts: Date.now() });
    }
  }

  _handlePartyCreate(session, msg) {
    const char = session.char;
    if (!char) return;
    if (char.partyId) return this._send(session.ws, { type: "toast", message: "คุณอยู่ในปาร์ตี้แล้ว" });
    const party = {
      id: this._uid("party"),
      name: String(msg.name || `${char.name}'s Party`).slice(0, 24),
      leaderId: char.id,
      memberIds: new Set([char.id])
    };
    this.parties.set(party.id, party);
    char.partyId = party.id;
    this._syncParty(party);
  }

  _handlePartyInvite(session, msg) {
    const char = session.char;
    if (!char || !char.partyId) return;
    const party = this.parties.get(char.partyId);
    if (!party) return;
    if (party.leaderId !== char.id) {
      return this._send(session.ws, { type: "toast", message: "เฉพาะหัวหน้าปาร์ตี้เท่านั้นที่เชิญสมาชิกได้" });
    }
    if (party.memberIds.size >= 12) return this._send(session.ws, { type: "toast", message: "ปาร์ตี้เต็มแล้ว (สูงสุด 12 คน)" });
    const targetName = String(msg.targetName || "").trim().toLowerCase();
    const targetSess = [...this.clients.values()].find(s => s.char?.name.toLowerCase() === targetName);
    if (!targetSess) return this._send(session.ws, { type: "toast", message: "ไม่พบผู้เล่นออนไลน์ชื่อนี้" });
    if (targetSess.char.partyId) return this._send(session.ws, { type: "toast", message: "ผู้เล่นนี้อยู่ในปาร์ตี้แล้ว" });
    targetSess.pendingPartyInvite = { partyId: party.id, inviterId: char.id, expiresAt: Date.now() + 30_000 };
    this._send(targetSess.ws, {
      type: "party:invite",
      party: { id: party.id, name: party.name },
      inviter: { id: char.id, name: char.name },
      expiresAt: targetSess.pendingPartyInvite.expiresAt
    });
    this._send(session.ws, { type: "toast", message: "ส่งคำเชิญเข้าปาร์ตี้แล้ว" });
  }

  _handlePartyAccept(session) {
    const char = session.char;
    const invite = session.pendingPartyInvite;
    if (!char || !invite || invite.expiresAt < Date.now()) {
      session.pendingPartyInvite = null;
      return this._send(session.ws, { type: "toast", message: "คำเชิญหมดอายุหรือไม่มีคำเชิญค้างอยู่" });
    }
    if (char.partyId) {
      session.pendingPartyInvite = null;
      return this._send(session.ws, { type: "toast", message: "คุณอยู่ในปาร์ตี้แล้ว" });
    }
    const party = this.parties.get(invite.partyId);
    if (!party || party.memberIds.size >= 12) {
      session.pendingPartyInvite = null;
      return this._send(session.ws, { type: "toast", message: "ปาร์ตี้ไม่มีอยู่แล้วหรือเต็มแล้ว" });
    }
    session.pendingPartyInvite = null;
    char.partyId = party.id;
    party.memberIds.add(char.id);
    this._syncParty(party);
    this._send(session.ws, { type: "toast", message: "เข้าร่วมปาร์ตี้แล้ว" });
  }

  _handlePartyDecline(session) {
    const invite = session.pendingPartyInvite;
    session.pendingPartyInvite = null;
    if (!invite) return;
    const inviter = [...this.clients.values()].find(s => s.char?.id === invite.inviterId);
    if (inviter) this._send(inviter.ws, { type: "toast", message: (session.char?.name || "ผู้เล่น") + " ปฏิเสธคำเชิญปาร์ตี้" });
  }

  _removeFromParty(char) {
    if (!char?.partyId) return;
    const party = this.parties.get(char.partyId);
    char.partyId = null;
    if (!party) return;
    party.memberIds.delete(char.id);
    if (party.memberIds.size === 0) {
      this.parties.delete(party.id);
      return;
    }
    if (party.leaderId === char.id) party.leaderId = party.memberIds.values().next().value;
    this._syncParty(party);
  }

  _handlePartyLeave(session) {
    const char = session.char;
    if (!char || !char.partyId) return;
    this._removeFromParty(char);
    this._send(session.ws, { type: "party:update", party: null });
  }

  _syncParty(party) {
    const members = [];
    for (const [, s] of this.clients) {
      if (s.char && party.memberIds.has(s.char.id)) {
        members.push({ id: s.char.id, name: s.char.name, job: s.char.job, baseLv: s.char.baseLv, hp: s.char.hp, maxHp: s.char.maxHp, map: s.char.map });
      }
    }
    const payload = { type: "party:update", party: { id: party.id, name: party.name, members } };
    for (const [ws, s] of this.clients) {
      if (s.char && party.memberIds.has(s.char.id)) this._send(ws, payload);
    }
  }

  _tick(dt) {
    const now = Date.now();
    // 1. Update players (movement + auto-attack + warp portals)
    for (const [ws, session] of this.clients) {
      const char = session.char;
      if (!char) continue;
      if (session.account?.supabaseToken && now - session.lastPersistAt >= 30000 && !session.persistInFlight) {
        session.lastPersistAt = now;
        session.persistInFlight = true;
        this._persistCharIfLinked(session.account, char)
          .catch(err => console.warn("[save] autosave failed:", err?.message || err))
          .finally(() => { session.persistInFlight = false; });
      }
      const mapInst = this.maps.get(char.map);
      if (!mapInst) continue;

      if (char.hp <= 0) {
        char.action = "dead";
        continue;
      }

      // Passive HP/SP regen
      const derived = computeDerivedStats(char, this.mode);
      if (Math.random() < 0.08 && char.hp < derived.maxHp) {
        char.hp = Math.min(derived.maxHp, char.hp + Math.max(1, Math.floor(derived.maxHp * 0.02)));
        this._send(ws, { type: "char:update", char: this._serializeChar(char) });
      }
      if (Math.random() < 0.12 && char.sp < derived.maxSp) {
        char.sp = Math.min(derived.maxSp, char.sp + Math.max(1, Math.floor(derived.maxSp * 0.03)));
        this._send(ws, { type: "char:update", char: this._serializeChar(char) });
      }

      // Target chasing / attacking
      if (session.attackTargetId) {
        const mob = mapInst.monsters.get(session.attackTargetId);
        if (!mob || mob.deadUntil > now) {
          session.attackTargetId = null;
        } else {
          const d = dist(char.x, char.y, mob.x, mob.y);
          if (d <= derived.attackRange + 0.5) {
            char.targetX = char.x;
            char.targetY = char.y;
            if (now >= session.nextAttackAt) {
              session.nextAttackAt = now + derived.attackDelayMs;
              char.action = "attack";
              const { damage, isCrit } = computeDamage({
                attackerDerived: derived,
                defenderDef: mob.def,
                defenderSoftDef: mob.lv,
                mode: this.mode
              });
              this._applyDamageToMob(session, mapInst, mob, damage, isCrit);
              this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) });
            }
          } else {
            char.targetX = mob.x;
            char.targetY = mob.y;
          }
        }
      }

      // Advance through server-computed GAT waypoints before moving toward the target.
      if (session.movePath?.length) {
        while (session.movePath.length && dist(char.x, char.y, session.movePath[0].x, session.movePath[0].y) <= 0.25) {
          session.movePath.shift();
        }
        if (session.movePath.length) {
          char.targetX = session.movePath[0].x;
          char.targetY = session.movePath[0].y;
        } else {
          session.movePath = null;
          char.targetX = char.x;
          char.targetY = char.y;
        }
      }

      // Move player toward targetX, targetY
      const dx = char.targetX - char.x;
      const dy = char.targetY - char.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.25) {
        const moveSpeed = 6.5; // GAT cells / sec
        const step = Math.min(d, moveSpeed * dt);
        const nextX = char.x + (dx / d) * step;
        const nextY = char.y + (dy / d) * step;
        // Server-side collision against the map's registered GAT walkability grid.
        // Try axis sliding when a diagonal cell is blocked; never move through a wall.
        if (this._isWalkableMapCell(mapInst, nextX, nextY)) {
          char.x = nextX;
          char.y = nextY;
        } else {
          const canX = this._isWalkableMapCell(mapInst, nextX, char.y);
          const canY = this._isWalkableMapCell(mapInst, char.x, nextY);
          if (canX && (!canY || Math.abs(dx) >= Math.abs(dy))) char.x = nextX;
          else if (canY) char.y = nextY;
          else {
            char.targetX = char.x;
            char.targetY = char.y;
            char.action = "idle";
            this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) });
            continue;
          }
        }
        char.dir = computeDir(dx, dy);
        char.action = "walk";
        this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) });

        // Check warp portals
        for (const warp of mapInst.warps) {
          if (dist(char.x, char.y, warp.x, warp.y) <= warp.radius) {
            this._enterMap(session, warp.toMap, warp.toX, warp.toY);
            break;
          }
        }
      } else if (char.action === "walk") {
        char.action = "idle";
        this._broadcastToMap(char.map, { type: "entity:upsert", entity: this._publicPlayer(char) });
      }
    }

    // 2. Update monsters & drops per active map
    for (const mapInst of this.maps.values()) {
      const playersOnMap = [...this.clients.values()].filter(s => s.char && s.char.map === mapInst.name && s.char.hp > 0);
      if (!playersOnMap.length) continue;

      // Expire old drops
      for (const [dropId, drop] of mapInst.drops) {
        if (now >= drop.expiresAt) {
          mapInst.drops.delete(dropId);
          this._broadcastToMap(mapInst.name, { type: "entity:remove", id: dropId });
        }
      }

      for (const mob of mapInst.monsters.values()) {
        if (mob.deadUntil > 0) {
          if (now >= mob.deadUntil) {
            mob.deadUntil = 0;
            mob.hp = mob.maxHp;
            mob.x = mob.spawnX;
            mob.y = mob.spawnY;
            mob.targetX = mob.spawnX;
            mob.targetY = mob.spawnY;
            mob.action = "idle";
            this._broadcastToMap(mapInst.name, {
              type: "entity:upsert",
              entity: { id: mob.id, kind: "monster", name: mob.name, sprite: mob.sprite, lv: mob.lv, hp: mob.hp, maxHp: mob.maxHp, x: mob.x, y: mob.y, dir: mob.dir, action: mob.action }
            });
          }
          continue;
        }

        // Aggressive mob target scan
        if (!mob.targetCharId && mob.aggressive) {
          for (const s of playersOnMap) {
            if (dist(mob.x, mob.y, s.char.x, s.char.y) <= 12) {
              mob.targetCharId = s.char.id;
              break;
            }
          }
        }

        const targetSess = mob.targetCharId ? playersOnMap.find(s => s.char.id === mob.targetCharId) : null;
        if (targetSess) {
          const tc = targetSess.char;
          const d = dist(mob.x, mob.y, tc.x, tc.y);
          if (d > 28) {
            mob.targetCharId = null;
          } else if (d <= mob.range + 0.5) {
            mob.targetX = mob.x;
            mob.targetY = mob.y;
            if (now >= mob.nextAttackAt) {
              mob.nextAttackAt = now + 1350;
              mob.action = "attack";
              mob.dir = computeDir(tc.x - mob.x, tc.y - mob.y);
              const td = computeDerivedStats(tc, this.mode);
              const rawAtk = mob.atk[0] + Math.random() * (mob.atk[1] - mob.atk[0]);
              const dmg = Math.max(1, Math.round(rawAtk * Math.max(0.2, 1 - td.hardDef / 100) - td.softDef * 0.4));
              tc.hp = Math.max(0, tc.hp - dmg);
              this._broadcastToMap(mapInst.name, {
                type: "combat:event",
                kind: "damage",
                sourceId: mob.id,
                targetId: tc.id,
                damage: dmg,
                targetHp: tc.hp,
                targetMaxHp: tc.maxHp
              });
              this._send(targetSess.ws, { type: "char:update", char: this._serializeChar(tc) });
              if (tc.hp <= 0) {
                mob.targetCharId = null;
                this._send(targetSess.ws, { type: "toast", message: "ตัวละครหมดสติ! กำลังกลับไปยังจุด Save Point..." });
                setTimeout(() => {
                  if (tc.hp <= 0) {
                    tc.hp = Math.max(10, Math.floor(tc.maxHp * 0.5));
                    this._enterMap(targetSess, tc.saveMap || "prontera", tc.saveX || 156, tc.saveY || 184);
                  }
                }, 2000);
              }
            }
          } else {
            mob.targetX = tc.x;
            mob.targetY = tc.y;
          }
        } else if (now >= mob.nextMoveAt) {
          mob.nextMoveAt = now + 2200 + Math.random() * 4000;
          const next = this._pickWalkableSpawn(mapInst, mob.area, { x: mob.x, y: mob.y }, mob.id);
          if (next) {
            mob.targetX = next.x;
            mob.targetY = next.y;
          } else {
            mob.targetX = mob.x;
            mob.targetY = mob.y;
          }
        }

        const dx = mob.targetX - mob.x;
        const dy = mob.targetY - mob.y;
        const md = Math.hypot(dx, dy);
        if (md > 0.25) {
          const step = Math.min(md, mob.speed * dt);
          const nextX = mob.x + (dx / md) * step;
          const nextY = mob.y + (dy / md) * step;
          if (this._isWalkableMapCell(mapInst, nextX, nextY)) {
            mob.x = nextX;
            mob.y = nextY;
          } else {
            mob.targetX = mob.x;
            mob.targetY = mob.y;
            mob.nextMoveAt = now + 600;
          }
          mob.dir = computeDir(dx, dy);
          mob.action = "walk";
          this._broadcastToMap(mapInst.name, {
            type: "entity:upsert",
            entity: { id: mob.id, kind: "monster", name: mob.name, sprite: mob.sprite, lv: mob.lv, hp: mob.hp, maxHp: mob.maxHp, x: mob.x, y: mob.y, dir: mob.dir, action: mob.action }
          });
        } else if (mob.action === "walk") {
          mob.action = "idle";
          this._broadcastToMap(mapInst.name, {
            type: "entity:upsert",
            entity: { id: mob.id, kind: "monster", name: mob.name, sprite: mob.sprite, lv: mob.lv, hp: mob.hp, maxHp: mob.maxHp, x: mob.x, y: mob.y, dir: mob.dir, action: mob.action }
          });
        }
      }
    }
  }
}
