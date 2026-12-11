import * as THREE from "three";
import { decodeGat, decodeGnd, decodeImageAsset, decodeRsw } from "./ro-map-assets.js";
import { decodeRsm } from "./ro-model-assets.js";
import { buildSprTextureAtlas, decodeAct, decodeSpr } from "./ro-sprite-assets.js";
import { RoResourceMapper } from "./ro-resource-mapper.js";

// Classic Ragnarok Online GRF sprite/texture path mappings (Korean CP949-decoded names)
const JOB_SPRITE_KO = {
  novice: "초보자",
  swordsman: "검사",
  mage: "마법사",
  archer: "궁수",
  acolyte: "성직자",
  merchant: "상인",
  thief: "도둑",
  knight: "기사",
  wizard: "위저드",
  priest: "프리스트",
  hunter: "헌터",
  blacksmith: "제철공",
  assassin: "어세신"
};

export class RoAssetLoader {
  constructor(vfs, maxAnisotropy = 4) {
    this.vfs = vfs;
    this.resourceMapper = new RoResourceMapper(vfs);
    this.maxAnisotropy = maxAnisotropy;
    this.textureCache = new Map(); // path -> THREE.Texture
    this.spriteCache = new Map(); // basePath -> { spr, act, atlas, texture }
    this.modelCache = new Map(); // path -> decodedRsm
    this.iconCache = new Map(); // resource -> dataURL
    this.pending = new Map();
  }

  _dedupe(key, fn) {
    if (this.pending.has(key)) return this.pending.get(key);
    const p = fn().finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return p;
  }

  async loadTexture(relativePath, { repeat = true, colorKey = true } = {}) {
    const clean = String(relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean) return null;
    const cacheKey = `${clean}:${repeat ? 1 : 0}`;
    if (this.textureCache.has(cacheKey)) return this.textureCache.get(cacheKey);

    return this._dedupe("tex:" + cacheKey, async () => {
      const candidates = [
        clean,
        `data/texture/${clean}`,
        `data/${clean}`,
        clean.startsWith("texture/") ? `data/${clean}` : null
      ].filter(Boolean);

      const hit = this.vfs.resolveByPrefixAndExtensions(candidates);
      if (!hit) return null;

      try {
        const raw = await this.vfs.readEntry(hit.archive, hit.entry);
        const decoded = await decodeImageAsset(raw, hit.entry.name);
        const tex = new THREE.DataTexture(decoded.data, decoded.width, decoded.height, THREE.RGBAFormat);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.flipY = !hit.entry.name.toLowerCase().endsWith(".tga") && !hit.entry.name.toLowerCase().endsWith(".bmp");
        // decodeTga and decodeBmp already output top-down RGBA; DataTexture expects flipY=true for top-down arrays
        tex.flipY = true;
        tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.generateMipmaps = true;
        tex.anisotropy = this.maxAnisotropy;
        tex.needsUpdate = true;
        this.textureCache.set(cacheKey, tex);
        return tex;
      } catch {
        return null;
      }
    });
  }

  async loadSprAct(baseCandidates) {
    const list = Array.isArray(baseCandidates) ? baseCandidates : [baseCandidates];
    const cacheKey = list.join("|");
    if (this.spriteCache.has(cacheKey)) return this.spriteCache.get(cacheKey);

    return this._dedupe("spr:" + cacheKey, async () => {
      let sprHit = null;
      let actHit = null;
      for (const base of list) {
        const clean = base.replace(/\\/g, "/").replace(/\.(spr|act)$/i, "");
        const s = this.vfs.resolve(clean + ".spr") || this.vfs.resolve("data/sprite/" + clean + ".spr");
        const a = this.vfs.resolve(clean + ".act") || this.vfs.resolve("data/sprite/" + clean + ".act");
        if (s) {
          sprHit = s;
          actHit = a;
          break;
        }
      }
      if (!sprHit) return null;

      const [sprBuf, actBuf] = await Promise.all([
        this.vfs.readEntry(sprHit.archive, sprHit.entry),
        actHit ? this.vfs.readEntry(actHit.archive, actHit.entry).catch(() => null) : Promise.resolve(null)
      ]);
      const spr = decodeSpr(sprBuf);
      const act = actBuf ? decodeAct(actBuf) : null;
      const atlas = buildSprTextureAtlas(spr);
      const texture = new THREE.CanvasTexture(atlas.canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;

      const bundle = { spr, act, atlas, texture, path: sprHit.entry.name };
      this.spriteCache.set(cacheKey, bundle);
      return bundle;
    });
  }

  async loadPlayerSprites({ job = "novice", sex = "M", hairId = 1 }) {
    const jobKo = JOB_SPRITE_KO[job] || JOB_SPRITE_KO.novice;
    const sexKo = sex === "F" ? "여" : "남";
    const safeHair = Math.max(1, Math.min(25, Number(hairId) || 1));

    const bodyCandidates = [
      `data/sprite/인간족/몸통/${sexKo}/${jobKo}_${sexKo}`,
      `data/sprite/인간족/몸통/${sexKo}/초보자_${sexKo}`,
      `data/sprite/${job}_${sex}`
    ];
    const headCandidates = [
      `data/sprite/인간족/머리통/${sexKo}/${safeHair}_${sexKo}`,
      `data/sprite/인간족/머리통/${sexKo}/1_${sexKo}`
    ];

    const [body, head] = await Promise.all([
      this.loadSprAct(bodyCandidates).catch(() => null),
      this.loadSprAct(headCandidates).catch(() => null)
    ]);
    return { body, head };
  }

  async loadMonsterSprite(spriteNameOrRecord) {
    const spriteName = typeof spriteNameOrRecord === "object" && spriteNameOrRecord
      ? (spriteNameOrRecord.SpriteName || spriteNameOrRecord.spriteName || spriteNameOrRecord.sprite_name || spriteNameOrRecord.sprite || "")
      : spriteNameOrRecord;
    const match = this.resourceMapper.resolveSprite({ resourceName: spriteName, type: "monster" });
    if (match.status !== "matched") return null;
    return this.loadSprAct([match.sprPath.replace(/\\.spr$/i, "")]).catch(() => null);
  }

  async loadNpcSprite(spriteName) {
    const match = this.resourceMapper.resolveSprite({ resourceName: spriteName, type: "npc" });
    if (match.status !== "matched") return null;
    return this.loadSprAct([match.sprPath.replace(/\\.spr$/i, "")]).catch(() => null);
  }

  async loadItemDropSprite(resourceName) {
    const match = this.resourceMapper.resolveSprite({ resourceName, type: "item" });
    if (match.status !== "matched") return null;
    return this.loadSprAct([match.sprPath.replace(/\\.spr$/i, "")]).catch(() => null);
  }

  inspectResourceMappings() {
    return this.resourceMapper.inspect();
  }

  async loadItemIconUrl(resourceName) {
    const slug = String(resourceName || "").toLowerCase();
    if (!slug) return null;
    if (this.iconCache.has(slug)) return this.iconCache.get(slug);

    return this._dedupe("icon:" + slug, async () => {
      const hit = this.vfs.resolveByPrefixAndExtensions([
        `data/texture/유저인터페이스/item/${slug}.bmp`,
        `data/texture/유저인터페이스/item/${slug}.png`,
        `data/texture/userinterface/item/${slug}.bmp`
      ]);
      if (!hit) return null;
      try {
        const raw = await this.vfs.readEntry(hit.archive, hit.entry);
        const decoded = await decodeImageAsset(raw, hit.entry.name);
        const canvas = document.createElement("canvas");
        canvas.width = decoded.width;
        canvas.height = decoded.height;
        const ctx = canvas.getContext("2d");
        const img = ctx.createImageData(decoded.width, decoded.height);
        img.data.set(decoded.data);
        ctx.putImageData(img, 0, 0);
        const url = canvas.toDataURL("image/png");
        this.iconCache.set(slug, url);
        return url;
      } catch {
        return null;
      }
    });
  }

  async loadMapBundle(mapName, onProgress) {
    const base = String(mapName || "prontera").replace(/\.(rsw|gnd|gat)$/i, "").toLowerCase();
    onProgress?.(`กำลังอ่านไฟล์แผนที่ ${base} จาก GRF...`);

    const rswHit = this.vfs.resolve(`data/${base}.rsw`);
    if (!rswHit) throw new Error(`ไม่พบไฟล์แผนที่ data/${base}.rsw ใน GRF ที่เลือก`);
    const rswBuf = await this.vfs.readEntry(rswHit.archive, rswHit.entry);
    const rsw = decodeRsw(rswBuf);

    const gndName = (rsw.files?.gnd || `${base}.gnd`).replace(/\\/g, "/");
    const gatName = (rsw.files?.gat || `${base}.gat`).replace(/\\/g, "/");
    const gndHit = this.vfs.resolve(`data/${gndName}`) || this.vfs.resolve(`data/${base}.gnd`);
    const gatHit = this.vfs.resolve(`data/${gatName}`) || this.vfs.resolve(`data/${base}.gat`);
    if (!gndHit || !gatHit) {
      throw new Error(`ไม่พบไฟล์ GND หรือ GAT ของแผนที่ ${base} ใน GRF`);
    }

    const [gndBuf, gatBuf] = await Promise.all([
      this.vfs.readEntry(gndHit.archive, gndHit.entry),
      this.vfs.readEntry(gatHit.archive, gatHit.entry)
    ]);

    const gnd = decodeGnd(gndBuf);
    const gat = decodeGat(gatBuf);
    return { mapName: base, rsw, gnd, gat };
  }

  async loadRsmModel(modelPath) {
    const clean = String(modelPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean) return null;
    if (this.modelCache.has(clean)) return this.modelCache.get(clean);

    return this._dedupe("rsm:" + clean, async () => {
      const hit = this.vfs.resolveByPrefixAndExtensions([
        `data/model/${clean}`,
        clean,
        `data/${clean}`
      ]);
      if (!hit) return null;
      try {
        const raw = await this.vfs.readEntry(hit.archive, hit.entry);
        const model = decodeRsm(raw);
        this.modelCache.set(clean, model);
        return model;
      } catch {
        return null;
      }
    });
  }

  dispose() {
    for (const tex of this.textureCache.values()) tex.dispose();
    this.textureCache.clear();
    for (const bundle of this.spriteCache.values()) bundle.texture?.dispose();
    this.spriteCache.clear();
    this.modelCache.clear();
  }
}
