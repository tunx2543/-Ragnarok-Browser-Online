const AUDIO_EXTENSIONS = [".wav", ".mp3", ".ogg", ".oga", ".mid", ".midi"];
const SPRITE_FOLDERS = {
  monster: ["data/sprite/monster/", "data/sprite/몬스터/", "data/sprite/"],
  npc: ["data/sprite/npc/", "data/sprite/몬스터/", "data/sprite/"],
  item: ["data/sprite/item/", "data/sprite/아이템/"]
};

export function normalizeResourcePath(value) {
  return String(value || "").replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/").toLowerCase();
}

function exactVfsHit(vfs, path) {
  const normalized = normalizeResourcePath(path);
  if (!normalized || !vfs?.pathMap?.get) return null;
  const hit = vfs.pathMap.get(normalized);
  if (!hit?.entry?.name) return null;
  return normalizeResourcePath(hit.entry.name) === normalized ? hit : null;
}

function safeStem(value) {
  const stem = String(value || "").trim().replace(/\\/g, "/").split("/").pop() || "";
  if (!stem || stem === "." || stem === ".." || /[\u0000-\u001f]/.test(stem)) return "";
  return stem.replace(/\.(spr|act|wav|mp3|ogg|oga|mid|midi)$/i, "");
}

/**
 * Resolves resource references only when the exact virtual path exists in the
 * mounted GRF index. It intentionally does not guess by basename.
 */
export class RoResourceMapper {
  constructor(vfs) {
    this.vfs = vfs;
  }

  resolveSprite({ resourceName, type = "monster", explicitPath = "" } = {}) {
    const stem = safeStem(resourceName);
    const folders = SPRITE_FOLDERS[type] || [];
    const candidates = [];
    if (explicitPath) {
      const clean = String(explicitPath).replace(/\\/g, "/").replace(/^\/+/, "").replace(/\.(spr|act)$/i, "");
      candidates.push(clean + ".spr");
    }
    if (stem && stem.includes("/")) candidates.push(stem + ".spr");
    else if (stem) {
      for (const folder of folders) candidates.push(folder + stem + ".spr");
    }

    for (const path of candidates) {
      const spr = exactVfsHit(this.vfs, path);
      if (!spr) continue;
      const actPath = path.replace(/\.spr$/i, ".act");
      const act = exactVfsHit(this.vfs, actPath);
      return {
        status: "matched",
        type,
        resourceName: String(resourceName || ""),
        sprPath: spr.entry.name,
        actPath: act?.entry?.name || null,
        animationAvailable: Boolean(act),
        candidates
      };
    }
    return {
      status: "missing",
      type,
      resourceName: String(resourceName || ""),
      sprPath: null,
      actPath: null,
      animationAvailable: false,
      candidates
    };
  }

  resolveMap(mapName) {
    const base = safeStem(mapName).toLowerCase();
    if (!base || base.includes("/")) return { status: "invalid", mapName, files: {} };
    const files = {};
    for (const ext of [".rsw", ".gnd", ".gat"]) {
      const path = "data/" + base + ext;
      const hit = exactVfsHit(this.vfs, path);
      files[ext.slice(1)] = hit?.entry?.name || null;
    }
    const complete = Boolean(files.rsw && files.gnd && files.gat);
    return { status: complete ? "matched" : "incomplete", mapName: base, files };
  }

  resolveSound(resourceName, { folders = ["data/wav/", "data/sound/", "data/effect/", "data/bgm/"] } = {}) {
    const stem = safeStem(resourceName);
    const candidates = [];
    if (stem && stem.includes("/")) {
      for (const ext of AUDIO_EXTENSIONS) candidates.push(stem + ext);
    } else if (stem) {
      for (const folder of folders) for (const ext of AUDIO_EXTENSIONS) candidates.push(folder + stem + ext);
    }
    for (const path of candidates) {
      const hit = exactVfsHit(this.vfs, path);
      if (hit) return { status: "matched", resourceName, path: hit.entry.name, candidates };
    }
    return { status: "missing", resourceName, path: null, candidates };
  }

  inspect() {
    const entries = this.vfs?.pathMap ? [...this.vfs.pathMap.values()] : [];
    const counts = { total: entries.length, spr: 0, act: 0, rsw: 0, gnd: 0, gat: 0, audio: 0 };
    const names = new Set();
    for (const ref of entries) {
      const path = normalizeResourcePath(ref?.entry?.name);
      const ext = path.slice(path.lastIndexOf("."));
      if (ext === ".spr") counts.spr++;
      else if (ext === ".act") counts.act++;
      else if (ext === ".rsw") counts.rsw++;
      else if (ext === ".gnd") counts.gnd++;
      else if (ext === ".gat") counts.gat++;
      else if (AUDIO_EXTENSIONS.includes(ext)) counts.audio++;
      const map = path.match(/^data\/([^/]+)\.gat$/);
      if (map) names.add(map[1]);
    }
    let completeMaps = 0;
    for (const map of names) if (this.resolveMap(map).status === "matched") completeMaps++;
    return {
      status: "indexed",
      counts,
      maps: { discovered: names.size, complete: completeMaps, incomplete: names.size - completeMaps },
      policy: "exact-path-only; no basename guessing or placeholder fallback"
    };
  }
}

export function mapMonsterRecordToSprite(record, mapper) {
  const spriteName = record?.SpriteName ?? record?.spriteName ?? record?.sprite_name ?? record?.sprite;
  if (!spriteName) {
    return { status: "missing-metadata", monsterId: record?.Id ?? record?.id ?? null, sprite: null };
  }
  return {
    monsterId: record?.Id ?? record?.id ?? null,
    monsterName: record?.Name ?? record?.name ?? null,
    sprite: mapper.resolveSprite({ resourceName: spriteName, type: "monster" })
  };
}

function normalizeBgmPath(value) {
  return String(value || "").replace(/\\\\/g, "/").replace(/^\\/+/, "").replace(/\\/+/g, "/").toLowerCase().replace(/^bgm\\//, "");
}

export function parseMp3NameTable(source) {
  const mappings = new Map();
  for (const rawLine of String(source || "").split(/\\r?\\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith(";")) continue;
    const fields = line.split("#");
    if (fields.length < 2) continue;
    const mapFile = fields[0].trim().replace(/\\\\/g, "/");
    const trackPath = fields[1].trim().replace(/\\\\/g, "/");
    if (!/^[^/]+\\.rsw$/i.test(mapFile) || !trackPath || /[\\u0000-\\u001f]/.test(trackPath)) continue;
    const mapName = mapFile.replace(/\\.rsw$/i, "").toLowerCase();
    const normalizedTrack = normalizeBgmPath(trackPath);
    if (mapName && normalizedTrack) mappings.set(mapName, normalizedTrack);
  }
  return mappings;
}

export function matchMapBgm(mapName, mapTable, tracks) {
  const key = String(mapName || "").replace(/\\.(rsw|gnd|gat)$/i, "").toLowerCase();
  const requested = mapTable instanceof Map ? mapTable.get(key) : null;
  if (!requested) return { status: "missing-map-entry", mapName: key, track: null };
  const matches = (tracks || []).filter(track => normalizeBgmPath(track?.name) === requested);
  if (matches.length === 1) return { status: "matched", mapName: key, requested, track: matches[0] };
  return { status: matches.length > 1 ? "ambiguous" : "missing-track", mapName: key, requested, track: null };
}
