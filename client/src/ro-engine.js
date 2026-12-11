import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { resolveActSpriteIndex } from "./ro-sprite-assets.js";
import { isGatTileWalkable, sampleGatHeight } from "./ro-map-assets.js";

const RO_CELL_SIZE = 5.0; // 1 GAT cell = 5.0 world units; 1 GND cube = 2x2 GAT cells = 10.0 units
const SPRITE_WORLD_SCALE = 0.145; // 1 RO sprite pixel -> Three.js world units

// Reusable scratch math objects (zero allocations inside render loop)
const _v3a = new THREE.Vector3();
const _v3b = new THREE.Vector3();
const _v2 = new THREE.Vector2();
const _quat = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();

function encodeGatWalkability(gat) {
  const cells = gat.width * gat.height;
  if (!Number.isSafeInteger(cells) || cells < 1 || cells > 4_194_304) return null;
  const packed = new Uint8Array(Math.ceil(cells / 8));
  for (let i = 0; i < cells; i++) {
    const raw = gat.tiles[i];
    if (isGatTileWalkable(raw, gat.version)) packed[i >> 3] |= 1 << (i & 7);
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < packed.length; i += chunkSize) {
    binary += String.fromCharCode(...packed.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const ACTION_BASE = {
  idle: 0,
  walk: 8,
  sit: 16,
  pickup: 24,
  ready: 32,
  attack: 40,
  hurt: 48,
  dead: 56,
  cast: 80
};

function detectSoftwareWebGL() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
}

function createRadialShadowTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, "rgba(0, 0, 0, 0.55)");
  grad.addColorStop(0.6, "rgba(0, 0, 0, 0.22)");
  grad.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildLightmapAtlas(gnd) {
  if (!gnd.lightmapCount || !gnd.lightmapData?.length) return null;
  const gx = gnd.lightmapGrid.x || 8;
  const gy = gnd.lightmapGrid.y || 8;
  const sliceSize = gx * gy * 4;
  const cols = Math.min(256, Math.max(1, Math.ceil(Math.sqrt(gnd.lightmapCount))));
  const rows = Math.ceil(gnd.lightmapCount / cols);
  const w = cols * gx;
  const h = rows * gy;
  const pixels = new Uint8Array(w * h * 4);

  for (let id = 0; id < gnd.lightmapCount; id++) {
    const base = id * sliceSize;
    if (base + sliceSize > gnd.lightmapData.length) break;
    const col = id % cols;
    const row = Math.floor(id / cols);
    for (let py = 0; py < gy; py++) {
      for (let px = 0; px < gx; px++) {
        const cellIdx = py * gx + px;
        const alpha = gnd.lightmapData[base + cellIdx];
        const rgbOff = base + gx * gy + cellIdx * 3;
        const r = Math.min(255, alpha + (gnd.lightmapData[rgbOff] || 0));
        const g = Math.min(255, alpha + (gnd.lightmapData[rgbOff + 1] || 0));
        const b = Math.min(255, alpha + (gnd.lightmapData[rgbOff + 2] || 0));
        const outX = col * gx + px;
        const outY = row * gy + py;
        const dst = (outY * w + outX) * 4;
        pixels[dst] = r;
        pixels[dst + 1] = g;
        pixels[dst + 2] = b;
        pixels[dst + 3] = 255;
      }
    }
  }

  const tex = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return { texture: tex, cols, rows, gx, gy, w, h };
}

function buildQuadGeometry(uvRect) {
  const geom = new THREE.BufferGeometry();
  const positions = new Float32Array([
    -0.5, -0.5, 0,
     0.5, -0.5, 0,
     0.5,  0.5, 0,
    -0.5,  0.5, 0
  ]);
  const uvs = new Float32Array([
    uvRect.u0, uvRect.v0,
    uvRect.u1, uvRect.v0,
    uvRect.u1, uvRect.v1,
    uvRect.u0, uvRect.v1
  ]);
  geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geom.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geom.setIndex([0, 1, 2, 0, 2, 3]);
  return geom;
}

/**
 * Pooled multi-layer SPR+ACT billboard entity for Players, Monsters, NPCs, and Drops.
 */
class RoSpriteActor {
  constructor(id, kind, shadowTex) {
    this.id = id;
    this.kind = kind; // "player" | "monster" | "npc" | "drop"
    this.group = new THREE.Group();
    this.billboard = new THREE.Group();
    this.group.add(this.billboard);

    // Grounded contact shadow
    const shadowMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: kind === "drop" ? 0.55 : 0.8
    });
    const shadowSize = kind === "drop" ? 2.2 : 4.2;
    this.shadowMesh = new THREE.Mesh(new THREE.PlaneGeometry(shadowSize, shadowSize), shadowMat);
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.position.y = 0.08;
    this.group.add(this.shadowMesh);

    // Invisible click hitbox cylinder (layer 1 for fast raycasting)
    const hitHeight = kind === "drop" ? 3.5 : 10.5;
    const hitRadius = kind === "drop" ? 2.2 : 3.0;
    this.hitbox = new THREE.Mesh(
      new THREE.CylinderGeometry(hitRadius, hitRadius, hitHeight, 8),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    this.hitbox.position.y = hitHeight * 0.5;
    this.hitbox.layers.set(1);
    this.hitbox.userData.entityId = id;
    this.hitbox.userData.entityKind = kind;
    this.group.add(this.hitbox);

    // Pre-allocated layer quads (up to 4 body layers + 4 head layers)
    this.bodySlots = this._createSlots(4, 0.0);
    this.headSlots = this._createSlots(4, 0.04);

    this.bodyBundle = null;
    this.headBundle = null;
    this.action = "idle";
    this.dir = 0; // 0=S .. 7=SE
    this.animTime = 0;
    this.targetPos = new THREE.Vector3();
    this.currentPos = new THREE.Vector3();
    this.hasPos = false;
    this.meta = {};
  }

  _createSlots(count, zOffset) {
    const slots = [];
    for (let i = 0; i < count; i++) {
      const geom = buildQuadGeometry({ u0: 0, v0: 0, u1: 1, v1: 1 });
      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        alphaTest: 0.15,
        side: THREE.DoubleSide,
        depthWrite: true
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.visible = false;
      mesh.position.z = zOffset + i * 0.01;
      mesh.renderOrder = 10 + i;
      this.billboard.add(mesh);
      slots.push({ mesh, geom, mat });
    }
    return slots;
  }

  setBundles(bodyBundle, headBundle = null) {
    this.bodyBundle = bodyBundle;
    this.headBundle = headBundle;
  }

  setWorldPosition(x, y, z, snap = false) {
    this.targetPos.set(x, y, z);
    if (!this.hasPos || snap) {
      this.currentPos.copy(this.targetPos);
      this.group.position.copy(this.currentPos);
      this.hasPos = true;
    }
  }

  _applyBundle(slots, bundle, actionIndex, frameIndex, anchorOffsetX = 0, anchorOffsetY = 0) {
    for (const s of slots) s.mesh.visible = false;
    if (!bundle || !bundle.spr || !bundle.atlas) return null;

    const { spr, act, atlas, texture } = bundle;
    if (!act || !act.actions?.length) {
      // Static SPR fallback (e.g. item drops without ACT)
      const uv = atlas.uvs[0];
      if (!uv) return null;
      const slot = slots[0];
      if (slot.mat.map !== texture) {
        slot.mat.map = texture;
        slot.mat.needsUpdate = true;
      }
      const uvAttr = slot.geom.attributes.uv;
      uvAttr.setXY(0, uv.u0, uv.v0);
      uvAttr.setXY(1, uv.u1, uv.v0);
      uvAttr.setXY(2, uv.u1, uv.v1);
      uvAttr.setXY(3, uv.u0, uv.v1);
      uvAttr.needsUpdate = true;
      slot.mesh.scale.set(uv.width * SPRITE_WORLD_SCALE, uv.height * SPRITE_WORLD_SCALE, 1);
      slot.mesh.position.set(0, (uv.height * SPRITE_WORLD_SCALE) * 0.5 + 0.5, 0);
      slot.mesh.rotation.z = 0;
      slot.mesh.visible = true;
      return null;
    }

    const safeAction = act.actions[actionIndex % act.actions.length];
    const safeFrame = safeAction.frames[frameIndex % safeAction.frames.length];
    if (!safeFrame) return null;

    let used = 0;
    for (let i = 0; i < safeFrame.layers.length && used < slots.length; i++) {
      const layer = safeFrame.layers[i];
      const sprIdx = resolveActSpriteIndex(spr, layer);
      if (sprIdx < 0) continue;
      const uv = atlas.uvs[sprIdx];
      if (!uv) continue;
      const slot = slots[used++];
      if (slot.mat.map !== texture) {
        slot.mat.map = texture;
        slot.mat.needsUpdate = true;
      }
      const flipX = (layer.flags & 1) ? -1 : 1;
      const uLeft = flipX < 0 ? uv.u1 : uv.u0;
      const uRight = flipX < 0 ? uv.u0 : uv.u1;
      const uvAttr = slot.geom.attributes.uv;
      uvAttr.setXY(0, uLeft, uv.v0);
      uvAttr.setXY(1, uRight, uv.v0);
      uvAttr.setXY(2, uRight, uv.v1);
      uvAttr.setXY(3, uLeft, uv.v1);
      uvAttr.needsUpdate = true;

      const w = (layer.width || uv.width) * Math.abs(layer.scaleX || 1) * SPRITE_WORLD_SCALE;
      const h = (layer.height || uv.height) * Math.abs(layer.scaleY || 1) * SPRITE_WORLD_SCALE;
      slot.mesh.scale.set(Math.max(0.1, w), Math.max(0.1, h), 1);

      // RO ACT Y increases downward, Three.js Y increases upward
      const lx = (layer.x + anchorOffsetX) * SPRITE_WORLD_SCALE;
      const ly = (-(layer.y + anchorOffsetY) + 32) * SPRITE_WORLD_SCALE;
      slot.mesh.position.set(lx, ly, slot.mesh.position.z);
      slot.mesh.rotation.z = -(layer.rotation || 0) * (Math.PI / 180);

      const c = layer.color || [255, 255, 255, 255];
      slot.mat.color.setRGB(c[0] / 255, c[1] / 255, c[2] / 255);
      slot.mat.opacity = c[3] / 255;
      slot.mesh.visible = c[3] > 5;
    }

    return safeFrame.anchors?.[0] || null;
  }

  update(dt, camera, cameraSector) {
    // Smooth interpolation toward server/target position
    if (this.hasPos) {
      const alpha = 1 - Math.exp(-14 * dt);
      this.currentPos.lerp(this.targetPos, alpha);
      this.group.position.copy(this.currentPos);
    }

    // Billboard orientation facing camera
    this.billboard.quaternion.copy(camera.quaternion);

    // Update sprite frame
    this.animTime += dt;
    const baseAction = ACTION_BASE[this.action] ?? 0;
    const relDir = (this.dir - cameraSector + 8) % 8;
    const actionIndex = baseAction + relDir;

    let frameIndex = 0;
    const bodyAct = this.bodyBundle?.act;
    if (bodyAct?.actions?.length) {
      const actEntry = bodyAct.actions[actionIndex % bodyAct.actions.length];
      const delaySec = Math.max(0.06, Math.min(0.4, (actEntry.interval || 6) * 0.024));
      if (this.action === "dead") {
        frameIndex = Math.max(0, actEntry.frames.length - 1);
      } else {
        frameIndex = Math.floor(this.animTime / delaySec) % Math.max(1, actEntry.frames.length);
      }
    }

    const bodyAnchor = this._applyBundle(this.bodySlots, this.bodyBundle, actionIndex, frameIndex, 0, 0);
    if (this.headBundle) {
      const headAct = this.headBundle.act;
      let headAnchor = null;
      if (headAct?.actions?.length) {
        const hAct = headAct.actions[actionIndex % headAct.actions.length];
        const hFrame = hAct?.frames[frameIndex % Math.max(1, hAct.frames.length)];
        headAnchor = hFrame?.anchors?.[0] || null;
      }
      const ax = (bodyAnchor?.x || 0) - (headAnchor?.x || 0);
      const ay = (bodyAnchor?.y || 0) - (headAnchor?.y || 0);
      this._applyBundle(this.headSlots, this.headBundle, actionIndex, frameIndex, ax, ay);
    }
  }

  dispose() {
    for (const s of [...this.bodySlots, ...this.headSlots]) {
      s.geom.dispose();
      s.mat.dispose();
    }
    this.shadowMesh.geometry.dispose();
    this.shadowMesh.material.dispose();
    this.hitbox.geometry.dispose();
    this.hitbox.material.dispose();
  }
}

export class RoGameEngine {
  constructor(container, assetLoader, callbacks = {}) {
    this.container = container;
    this.assets = assetLoader;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1b2436);
    this.scene.fog = new THREE.FogExp2(0x1b2436, 0.0014);

    const w = Math.max(320, container.clientWidth || window.innerWidth);
    const h = Math.max(240, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(42, w / h, 1, 2500);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: "high-performance"
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.replaceChildren(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // Lighting rig (updated per-map from RSW global light)
    this.hemiLight = new THREE.HemisphereLight(0xd7e8ff, 0x4c4236, 0.85);
    this.scene.add(this.hemiLight);
    this.dirLight = new THREE.DirectionalLight(0xfff1dc, 1.35);
    this.dirLight.position.set(120, 220, 140);
    if (!this.isSoftwareGl) {
      this.dirLight.castShadow = true;
      this.dirLight.shadow.mapSize.set(1024, 1024);
      this.dirLight.shadow.camera.near = 10;
      this.dirLight.shadow.camera.far = 700;
      const d = 160;
      this.dirLight.shadow.camera.left = -d;
      this.dirLight.shadow.camera.right = d;
      this.dirLight.shadow.camera.top = d;
      this.dirLight.shadow.camera.bottom = -d;
      this.dirLight.shadow.bias = -0.0005;
    }
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    // Groups
    this.mapGroup = new THREE.Group();
    this.rsmGroup = new THREE.Group();
    this.actorsGroup = new THREE.Group();
    this.effectsGroup = new THREE.Group();
    this.scene.add(this.mapGroup, this.rsmGroup, this.actorsGroup, this.effectsGroup);

    // Click destination ring
    this.walkMarker = new THREE.Mesh(
      new THREE.RingGeometry(1.4, 2.0, 20),
      new THREE.MeshBasicMaterial({ color: 0xffe07a, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
    );
    this.walkMarker.rotation.x = -Math.PI / 2;
    this.walkMarker.visible = false;
    this.scene.add(this.walkMarker);

    this.shadowTex = createRadialShadowTexture();
    this.actors = new Map(); // id -> RoSpriteActor
    this.localPlayerId = null;
    this.mapBundle = null;
    this.terrainMeshes = [];
    this.mapDisposables = [];
    this.waterMesh = null;

    // Classic RO camera state (smoothly damped)
    this.camYaw = 0; // radians (0 = looking North from South)
    this.cameraSector = 0; // hysteresis prevents direction-frame flicker near 8-way boundaries
    this.camTargetYaw = 0;
    this.camPitch = 0.72; // ~41 deg RO angle
    this.camTargetPitch = 0.72;
    this.camDistance = 95;
    this.camTargetDistance = 95;
    this.camFocus = new THREE.Vector3(0, 0, 0);

    // Input state
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.isDraggingCamera = false;
    this.dragMoved = false;
    this.dragStart = { x: 0, y: 0 };
    this.clock = new THREE.Clock();
    this.frameId = 0;
    this.destroyed = false;

    this._bindEvents();
    this._startLoop();
  }

  rotateCamera(deltaYaw) {
    this.camTargetYaw += deltaYaw;
  }

  zoomCamera(deltaDist) {
    this.camTargetDistance = THREE.MathUtils.clamp(this.camTargetDistance + deltaDist, 45, 220);
  }

  _bindEvents() {
    const dom = this.renderer.domElement;
    dom.style.touchAction = "none";
    this.activePointers = new Map();
    this.lastPinchDist = null;
    this.lastPinchMidX = null;

    this._onResize = () => {
      const w = Math.max(320, this.container.clientWidth || window.innerWidth);
      const h = Math.max(240, this.container.clientHeight || window.innerHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    window.addEventListener("resize", this._onResize);

    this._onContextMenu = e => e.preventDefault();
    dom.addEventListener("contextmenu", this._onContextMenu);

    this._onPointerDown = e => {
      this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.activePointers.size === 2) {
        const pts = [...this.activePointers.values()];
        this.lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        this.lastPinchMidX = (pts[0].x + pts[1].x) * 0.5;
        this.isDraggingCamera = false;
        this.dragMoved = true;
        return;
      }
      this.dragStart = { x: e.clientX, y: e.clientY };
      this.dragMoved = false;
      if (e.button === 2 || e.shiftKey) {
        this.isDraggingCamera = true;
      }
    };

    this._onPointerMove = e => {
      if (this.activePointers.has(e.pointerId)) {
        this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (this.activePointers.size >= 2) {
        const pts = [...this.activePointers.values()];
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        const midX = (pts[0].x + pts[1].x) * 0.5;
        if (this.lastPinchDist !== null) {
          this.zoomCamera((this.lastPinchDist - d) * 0.28);
          this.camTargetYaw -= (midX - this.lastPinchMidX) * 0.008;
        }
        this.lastPinchDist = d;
        this.lastPinchMidX = midX;
        this.dragMoved = true;
        return;
      }
      const dx = e.clientX - this.dragStart.x;
      const dy = e.clientY - this.dragStart.y;
      if (Math.hypot(dx, dy) > 6) this.dragMoved = true;
      if (this.isDraggingCamera) {
        this.camTargetYaw -= dx * 0.008;
        this.camTargetPitch = THREE.MathUtils.clamp(this.camTargetPitch + dy * 0.005, 0.35, 1.25);
        this.dragStart = { x: e.clientX, y: e.clientY };
      }
    };

    this._onPointerUp = e => {
      this.activePointers.delete(e.pointerId);
      if (this.activePointers.size < 2) {
        this.lastPinchDist = null;
        this.lastPinchMidX = null;
      }
      const wasDrag = this.isDraggingCamera && this.dragMoved;
      this.isDraggingCamera = false;
      if (e.button === 2 || wasDrag || this.dragMoved) return;
      if (e.target !== dom) return;
      this._handleTapOrClick(e.clientX, e.clientY);
    };

    this._onPointerCancel = e => {
      this.activePointers.delete(e.pointerId);
      this.isDraggingCamera = false;
      this.lastPinchDist = null;
    };

    this._onWheel = e => {
      e.preventDefault();
      this.zoomCamera(e.deltaY * 0.09);
    };

    dom.addEventListener("pointerdown", this._onPointerDown);
    window.addEventListener("pointermove", this._onPointerMove);
    window.addEventListener("pointerup", this._onPointerUp);
    window.addEventListener("pointercancel", this._onPointerCancel);
    dom.addEventListener("wheel", this._onWheel, { passive: false });
  }

  _handleTapOrClick(clientX, clientY) {
    if (!this.mapBundle) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    // 1. Check entity hitboxes on layer 1 first
    this.raycaster.layers.set(1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hitboxes = [];
    for (const actor of this.actors.values()) {
      if (actor.id !== this.localPlayerId) hitboxes.push(actor.hitbox);
    }
    const entityHits = this.raycaster.intersectObjects(hitboxes, false);
    if (entityHits.length > 0) {
      const { entityId, entityKind } = entityHits[0].object.userData;
      this.callbacks.onEntitySelect?.(entityId, entityKind);
      return;
    }

    // 2. Raycast terrain mesh on layer 0
    this.raycaster.layers.set(0);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const groundHits = this.raycaster.intersectObjects(this.terrainMeshes, false);
    if (groundHits.length > 0) {
      const pt = groundHits[0].point;
      const cell = this.worldToGat(pt.x, pt.z);
      if (cell) {
        this.walkMarker.position.set(pt.x, pt.y + 0.15, pt.z);
        this.walkMarker.visible = true;
        this.callbacks.onGroundClick?.(cell.x, cell.y);
      }
    }
  }

  gatToWorld(cx, cy) {
    if (!this.mapBundle) return { x: 0, y: 0, z: 0 };
    const { gat } = this.mapBundle;
    const avgHeight = sampleGatHeight(gat, cx, cy);
    return {
      x: (cx + 0.5 - gat.width * 0.5) * RO_CELL_SIZE,
      y: -avgHeight,
      z: (gat.height * 0.5 - (cy + 0.5)) * RO_CELL_SIZE
    };
  }

  worldToGat(worldX, worldZ) {
    if (!this.mapBundle) return null;
    const { gat } = this.mapBundle;
    const cx = Math.floor(worldX / RO_CELL_SIZE + gat.width * 0.5);
    const cy = Math.floor(gat.height * 0.5 - worldZ / RO_CELL_SIZE);
    if (cx < 0 || cy < 0 || cx >= gat.width || cy >= gat.height) return null;
    return { x: cx, y: cy };
  }

  isWalkable(cx, cy) {
    if (!this.mapBundle) return false;
    const { gat } = this.mapBundle;
    if (cx < 0 || cy < 0 || cx >= gat.width || cy >= gat.height) return false;
    const raw = gat.tiles[cy * gat.width + cx];
    return isGatTileWalkable(raw, gat.version);
  }

  async loadMap(mapName, onProgress) {
    this.disposeMap();
    const bundle = await this.assets.loadMapBundle(mapName, onProgress);
    this.mapBundle = bundle;
    const { rsw, gnd, gat } = bundle;

    // Configure lighting from RSW
    const dif = rsw.light?.diffuse || [1, 1, 1];
    const amb = rsw.light?.ambient || [0.35, 0.35, 0.35];
    this.dirLight.color.setRGB(
      THREE.MathUtils.clamp(dif[0], 0.3, 1.5),
      THREE.MathUtils.clamp(dif[1], 0.3, 1.5),
      THREE.MathUtils.clamp(dif[2], 0.3, 1.5)
    );
    this.hemiLight.color.setRGB(
      THREE.MathUtils.clamp(amb[0] + 0.3, 0.25, 1),
      THREE.MathUtils.clamp(amb[1] + 0.35, 0.25, 1),
      THREE.MathUtils.clamp(amb[2] + 0.4, 0.3, 1)
    );
    const lon = ((rsw.light?.longitude ?? 45) * Math.PI) / 180;
    const lat = ((rsw.light?.latitude ?? 45) * Math.PI) / 180;
    this.dirLight.position.set(
      Math.cos(lat) * Math.sin(lon) * 260,
      Math.max(80, Math.sin(lat) * 260),
      Math.cos(lat) * Math.cos(lon) * 260
    );

    onProgress?.(`กำลังสร้างภูมิประเทศ 3D (${gnd.width}×${gnd.height})...`);
    await this._buildGndMesh(gnd);

    // Water plane if map has water level
    if (rsw.water && Number.isFinite(rsw.water.level) && rsw.water.level > -500) {
      const waterTex = await this.assets.loadTexture(`워터/water${rsw.water.type || 0}00.jpg`).catch(() => null);
      const waterW = gnd.width * gnd.scale;
      const waterH = gnd.height * gnd.scale;
      const wGeom = new THREE.PlaneGeometry(waterW, waterH, 1, 1);
      wGeom.rotateX(-Math.PI / 2);
      if (waterTex) waterTex.repeat.set(Math.max(4, gnd.width / 8), Math.max(4, gnd.height / 8));
      const wMat = new THREE.MeshStandardMaterial({
        map: waterTex,
        color: waterTex ? 0xaaddff : 0x3b78b8,
        transparent: true,
        opacity: 0.72,
        roughness: 0.15,
        metalness: 0.25
      });
      this.waterMesh = new THREE.Mesh(wGeom, wMat);
      this.waterMesh.position.y = -rsw.water.level;
      this.mapGroup.add(this.waterMesh);
      this.mapDisposables.push(wGeom, wMat);
    }

    onProgress?.(`กำลังโหลดโมเดลฉาก RSW (${rsw.objectCounts?.model || 0} ชิ้น)...`);
    // Stream RSW models asynchronously in small batches so player enters immediately
    this._streamRswModels(rsw, gnd).catch(() => {});

    return {
      width: gat.width,
      height: gat.height,
      mapName: bundle.mapName,
      walkable: encodeGatWalkability(gat)
    };
  }

  async _buildGndMesh(gnd) {
    const scale = gnd.scale || 10;
    const halfW = gnd.width * 0.5;
    const halfH = gnd.height * 0.5;
    const lm = buildLightmapAtlas(gnd);
    if (lm) this.mapDisposables.push(lm.texture);

    // Load diffuse textures in parallel
    const textures = await Promise.all(
      gnd.textures.map(path => this.assets.loadTexture(path, { repeat: true }))
    );

    // Bucket geometry data by textureId to minimize draw calls
    const buckets = new Map(); // texId -> { pos, norm, uv, uv2, col }
    const getBucket = texId => {
      if (!buckets.has(texId)) buckets.set(texId, { pos: [], norm: [], uv: [], uv2: [], col: [] });
      return buckets.get(texId);
    };

    const pushFace = (surfaceId, p0, p1, p2, p3, nx, ny, nz) => {
      const texId = gnd.surfaceTextureIds[surfaceId];
      if (texId < 0) return;
      const b = getBucket(texId);
      const uvs = gnd.surfaceUvs;
      const uOff = surfaceId * 8;
      const vc = gnd.surfaceVertexColors;
      const cOff = surfaceId * 4;
      const r = (vc[cOff + 2] ?? 255) / 255 || 1;
      const g = (vc[cOff + 1] ?? 255) / 255 || 1;
      const bl = (vc[cOff] ?? 255) / 255 || 1;

      // Lightmap UV2 rect
      let lu0 = 0, lv0 = 0, lu1 = 1, lv1 = 1;
      if (lm) {
        const lmId = gnd.surfaceLightmapIds[surfaceId] || 0;
        const col = lmId % lm.cols;
        const row = Math.floor(lmId / lm.cols);
        lu0 = (col * lm.gx + 0.5) / lm.w;
        lv0 = (row * lm.gy + 0.5) / lm.h;
        lu1 = ((col + 1) * lm.gx - 0.5) / lm.w;
        lv1 = ((row + 1) * lm.gy - 0.5) / lm.h;
      }

      // Two triangles: (0,1,2) and (1,3,2)
      const verts = [p0, p1, p2, p1, p3, p2];
      const uIdx = [0, 1, 2, 1, 3, 2];
      const lmCoords = [
        [lu0, lv0], [lu1, lv0], [lu0, lv1],
        [lu1, lv0], [lu1, lv1], [lu0, lv1]
      ];
      for (let k = 0; k < 6; k++) {
        const p = verts[k];
        const ui = uIdx[k];
        b.pos.push(p[0], p[1], p[2]);
        b.norm.push(nx, ny, nz);
        b.uv.push(uvs[uOff + ui], 1 - uvs[uOff + 4 + ui]);
        b.uv2.push(lmCoords[k][0], lmCoords[k][1]);
        b.col.push(r, g, bl);
      }
    };

    const hAt = (cubeIdx, corner) => -gnd.cubeHeights[cubeIdx * 4 + corner];

    for (let gy = 0; gy < gnd.height; gy++) {
      for (let gx = 0; gx < gnd.width; gx++) {
        const idx = gy * gnd.width + gx;
        const x0 = (gx - halfW) * scale;
        const x1 = x0 + scale;
        const z0 = (halfH - gy) * scale; // South edge
        const z1 = z0 - scale;           // North edge

        const y0 = hAt(idx, 0); // BL
        const y1 = hAt(idx, 1); // BR
        const y2 = hAt(idx, 2); // TL
        const y3 = hAt(idx, 3); // TR

        const topId = gnd.topSurfaceIds[idx];
        if (topId >= 0 && topId < gnd.surfaceCount) {
          pushFace(topId, [x0, y0, z0], [x1, y1, z0], [x0, y2, z1], [x1, y3, z1], 0, 1, 0);
        }

        const northId = gnd.northSurfaceIds[idx];
        if (northId >= 0 && northId < gnd.surfaceCount && gy + 1 < gnd.height) {
          const nIdx = (gy + 1) * gnd.width + gx;
          const ny0 = hAt(nIdx, 0);
          const ny1 = hAt(nIdx, 1);
          pushFace(northId, [x0, y2, z1], [x1, y3, z1], [x0, ny0, z1], [x1, ny1, z1], 0, 0, 1);
        }

        const eastId = gnd.eastSurfaceIds[idx];
        if (eastId >= 0 && eastId < gnd.surfaceCount && gx + 1 < gnd.width) {
          const eIdx = gy * gnd.width + (gx + 1);
          const ey0 = hAt(eIdx, 0);
          const ey2 = hAt(eIdx, 2);
          pushFace(eastId, [x1, y1, z0], [x1, y3, z1], [x1, ey0, z0], [x1, ey2, z1], 1, 0, 0);
        }
      }
    }

    for (const [texId, b] of buckets) {
      if (!b.pos.length) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(b.pos, 3));
      geom.setAttribute("normal", new THREE.Float32BufferAttribute(b.norm, 3));
      geom.setAttribute("uv", new THREE.Float32BufferAttribute(b.uv, 2));
      geom.setAttribute("uv2", new THREE.Float32BufferAttribute(b.uv2, 2));
      geom.setAttribute("color", new THREE.Float32BufferAttribute(b.col, 3));
      geom.computeVertexNormals();
      geom.computeBoundingSphere();

      const mat = new THREE.MeshStandardMaterial({
        map: textures[texId] || null,
        lightMap: lm?.texture || null,
        lightMapIntensity: 0.9,
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.02
      });
      const mesh = new THREE.Mesh(geom, mat);
      mesh.receiveShadow = !this.isSoftwareGl;
      this.mapGroup.add(mesh);
      this.terrainMeshes.push(mesh);
      this.mapDisposables.push(geom, mat);
    }
  }

  async _streamRswModels(rsw, gnd) {
    const modelObjects = (rsw.objects || []).filter(o => o.kind === "model" && o.model);
    const uniquePaths = [...new Set(modelObjects.map(o => o.model))];
    const builtTemplates = new Map();

    // Load unique RSM models in batches of 8
    for (let i = 0; i < uniquePaths.length; i += 8) {
      if (this.destroyed || this.mapBundle?.rsw !== rsw) return;
      const batch = uniquePaths.slice(i, i + 8);
      await Promise.all(
        batch.map(async path => {
          const rsm = await this.assets.loadRsmModel(path);
          if (rsm) {
            const tpl = await this._buildRsmTemplate(rsm);
            builtTemplates.set(path, tpl);
          }
        })
      );
      await new Promise(r => setTimeout(r, 0));
    }

    if (this.destroyed || this.mapBundle?.rsw !== rsw) return;
    // Place RSW model instances into scene
    for (const obj of modelObjects) {
      const tpl = builtTemplates.get(obj.model);
      if (!tpl) continue;
      const instance = tpl.clone(true);
      instance.position.set(obj.position[0], -obj.position[1], -obj.position[2]);
      instance.rotation.order = "YXZ";
      instance.rotation.set(
        THREE.MathUtils.degToRad(obj.rotation[0]),
        THREE.MathUtils.degToRad(-obj.rotation[1]),
        THREE.MathUtils.degToRad(-obj.rotation[2])
      );
      instance.scale.set(obj.scale[0] || 1, obj.scale[1] || 1, obj.scale[2] || 1);
      this.rsmGroup.add(instance);
    }

    // Add up to 12 nearest RSW point lights
    const lights = (rsw.objects || []).filter(o => o.kind === "light").slice(0, 12);
    for (const l of lights) {
      const pl = new THREE.PointLight(
        new THREE.Color(l.color[0] / 255, l.color[1] / 255, l.color[2] / 255),
        1.2,
        Math.max(20, l.range || 60),
        1.5
      );
      pl.position.set(l.position[0], -l.position[1], -l.position[2]);
      this.rsmGroup.add(pl);
    }
  }

  async _buildRsmTemplate(rsm) {
    // RSM1 and RSM2 store fundamentally different transform data.
    // RSM1: bake translation1 * offsetMatrix into mesh vertices; node TRS
    // remains local. RSM2: translation2/offsetMatrix are absolute model-space
    // transforms, so convert them to parent-relative transforms before parenting.
    const root = new THREE.Group();
    const nodeGroups = [];
    const nodeAbsoluteRotations = [];
    const identity = new THREE.Matrix4();

    const makeOffsetMatrix = values => {
      const m = new THREE.Matrix4();
      if (!values || values.length !== 9) return m.identity();
      // RSM stores the 3x3 matrix column-major.
      m.set(
        values[0], values[3], values[6], 0,
        values[1], values[4], values[7], 0,
        values[2], values[5], values[8], 0,
        0, 0, 0, 1
      );
      return m;
    };

    for (let ni = 0; ni < rsm.nodes.length; ni++) {
      const node = rsm.nodes[ni];
      const group = new THREE.Group();
      const offset = makeOffsetMatrix(node.offsetMatrix);
      const absoluteRotation = new THREE.Matrix4().extractRotation(offset);
      nodeAbsoluteRotations.push(absoluteRotation);

      if (rsm.isV2) {
        const parentIndex = rsm.parents[ni];
        const parentNode = parentIndex >= 0 ? rsm.nodes[parentIndex] : null;
        const parentRotation = parentIndex >= 0
          ? nodeAbsoluteRotations[parentIndex] || makeOffsetMatrix(parentNode?.offsetMatrix)
          : identity;
        const inverseParentRotation = parentRotation.clone().transpose();
        const parentTranslation = parentNode?.translation2 || [0, 0, 0];
        const delta = new THREE.Vector3(
          node.translation2[0] - parentTranslation[0],
          node.translation2[1] - parentTranslation[1],
          node.translation2[2] - parentTranslation[2]
        ).applyMatrix4(inverseParentRotation);
        const localRotation = inverseParentRotation.clone().multiply(absoluteRotation);
        // Convert RO's +Y-down/+Z-north coordinates to the scene's +Y-up/-Z-north.
        const mirror = new THREE.Matrix4().makeScale(1, 1, -1);
        const convertedRotation = mirror.clone().multiply(localRotation).multiply(mirror);
        group.position.set(delta.x, delta.y, -delta.z);
        group.quaternion.setFromRotationMatrix(convertedRotation);
        group.scale.set(1, 1, 1);
      } else {
        const main = makeOffsetMatrix(node.offsetMatrix);
        const translation1 = node.translation1 || [0, 0, 0];
        main.setPosition(translation1[0], translation1[1], translation1[2]);

        group.position.set(
          node.translation2[0],
          -node.translation2[1],
          -node.translation2[2]
        );
        if (node.rotationAngle && node.rotationAxis) {
          const axis = _v3a.set(
            node.rotationAxis[0],
            -node.rotationAxis[1],
            -node.rotationAxis[2]
          ).normalize();
          if (axis.lengthSq() > 0.001) group.quaternion.setFromAxisAngle(axis, node.rotationAngle);
        }
        if (node.scale) group.scale.set(node.scale[0], node.scale[1], node.scale[2]);

        // RSM1 geometry is authored Y-down. Bake translation1 and offsetMatrix
        // into vertices instead of applying offsetMatrix to the node group.
        node._roBakedPositions = node.vertices.map(vertex => {
          const p = new THREE.Vector3(vertex[0], vertex[1], vertex[2]).applyMatrix4(main);
          return [p.x, -p.y, -p.z];
        });
      }

      const buckets = new Map();
      for (const face of node.faces) {
        if (!buckets.has(face.textureIndex)) buckets.set(face.textureIndex, []);
        buckets.get(face.textureIndex).push(face);
      }

      for (const [texIdx, faces] of buckets) {
        const texName = rsm.textureFor(node, texIdx);
        const tex = texName ? await this.assets.loadTexture(texName) : null;
        const pos = [];
        const uvs = [];
        let anyTwoSided = false;

        for (const face of faces) {
          if (face.twoSided) anyTwoSided = true;
          for (let k = 0; k < 3; k++) {
            const vertexIndex = face.vertexIndices[k];
            const v = rsm.isV2 ? node.vertices[vertexIndex] : node._roBakedPositions[vertexIndex];
            const uv = node.uvs[face.uvIndices[k]] || [0, 0];
            pos.push(v[0], rsm.isV2 ? v[1] : v[1], rsm.isV2 ? -v[2] : v[2]);
            uvs.push(uv[0], 1 - uv[1]);
          }
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
        geom.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
        geom.computeVertexNormals();
        const mat = new THREE.MeshStandardMaterial({
          map: tex,
          color: tex ? 0xffffff : 0xbcb6aa,
          roughness: 0.78,
          metalness: 0.08,
          side: anyTwoSided ? THREE.DoubleSide : THREE.DoubleSide,
          transparent: rsm.alpha < 255 || Boolean(tex),
          alphaTest: 0.2,
          opacity: (rsm.alpha ?? 255) / 255
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.castShadow = !this.isSoftwareGl;
        mesh.receiveShadow = !this.isSoftwareGl;
        group.add(mesh);
        this.mapDisposables.push(geom, mat);
      }
      nodeGroups.push(group);
    }

    nodeGroups.forEach((group, idx) => {
      const parentIdx = rsm.parents[idx];
      if (parentIdx >= 0 && parentIdx !== idx && nodeGroups[parentIdx]) {
        nodeGroups[parentIdx].add(group);
      } else {
        root.add(group);
      }
    });

    // Keep source-space dimensions available for diagnostics; never apply an
    // arbitrary global multiplier to compensate for incorrect transforms.
    root.userData.rsmVersion = rsm.version;
    root.userData.rsmBounds = rsm.bounds;
    root.userData.rsmNodeCount = rsm.nodeCount;
    return root;
  }

  async syncEntity(entity) {
    let actor = this.actors.get(entity.id);
    const wasHasPos = Boolean(actor?.hasPos);
    if (!actor) {
      actor = new RoSpriteActor(entity.id, entity.kind, this.shadowTex);
      actor.meta = entity;
      this.actors.set(entity.id, actor);
      this.actorsGroup.add(actor.group);
      this._loadActorAssets(actor, entity).catch(() => {});
    } else {
      const appearanceChanged =
        actor.meta.job !== entity.job ||
        actor.meta.sex !== entity.sex ||
        actor.meta.hairId !== entity.hairId ||
        actor.meta.sprite !== entity.sprite;
      actor.meta = entity;
      if (appearanceChanged) this._loadActorAssets(actor, entity).catch(() => {});
    }

    const pos = this.gatToWorld(entity.x, entity.y);
    actor.setWorldPosition(pos.x, pos.y, pos.z, !actor.hasPos);
    actor.dir = entity.dir ?? actor.dir;
    actor.action = entity.action ?? "idle";
    if (entity.isLocal) {
      this.localPlayerId = entity.id;
      if (!wasHasPos) {
        this.camFocus.copy(actor.currentPos);
      }
    }
  }

  async _loadActorAssets(actor, entity) {
    if (entity.kind === "player") {
      const { body, head } = await this.assets.loadPlayerSprites({
        job: entity.job || "novice",
        sex: entity.sex || "M",
        hairId: entity.hairId || 1
      });
      if (!body) {
        this.callbacks.onAssetMissing?.(`ไม่พบไฟล์ SPR ของตัวละคร (${entity.job || "novice"}) ใน GRF ที่เลือก`);
      }
      actor.setBundles(body, head);
    } else if (entity.kind === "monster") {
      const bundle = await this.assets.loadMonsterSprite(entity.sprite || entity.name);
      actor.setBundles(bundle, null);
    } else if (entity.kind === "npc") {
      const bundle = await this.assets.loadNpcSprite(entity.sprite || "4_f_kafra1");
      actor.setBundles(bundle, null);
    } else if (entity.kind === "drop") {
      const bundle = await this.assets.loadItemDropSprite(entity.sprite || "apple");
      actor.setBundles(bundle, null);
    }
  }

  removeEntity(id) {
    const actor = this.actors.get(id);
    if (!actor) return;
    this.actorsGroup.remove(actor.group);
    actor.dispose();
    this.actors.delete(id);
  }

  pruneEntities(activeIds) {
    for (const id of [...this.actors.keys()]) {
      if (!activeIds.has(id)) this.removeEntity(id);
    }
  }

  getOverlayPositions() {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const list = [];
    for (const actor of this.actors.values()) {
      _v3a.copy(actor.currentPos);
      _v3a.y += actor.kind === "drop" ? 3.5 : 11.5;
      _v3a.project(this.camera);
      if (_v3a.z > 1) continue;
      list.push({
        id: actor.id,
        kind: actor.kind,
        meta: actor.meta,
        screenX: ((_v3a.x + 1) * 0.5) * rect.width,
        screenY: ((-_v3a.y + 1) * 0.5) * rect.height
      });
    }
    return list;
  }

  _startLoop() {
    const afterDraw = cb => {
      const gl = this.renderer.getContext();
      if (!gl || !gl.fenceSync) {
        this.frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.destroyed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    };

    const tick = () => {
      if (this.destroyed) return;
      const dt = Math.min(0.1, this.clock.getDelta());

      // Smooth camera damping
      this.camYaw = THREE.MathUtils.damp(this.camYaw, this.camTargetYaw, 10, dt);
      this.camPitch = THREE.MathUtils.damp(this.camPitch, this.camTargetPitch, 10, dt);
      this.camDistance = THREE.MathUtils.damp(this.camDistance, this.camTargetDistance, 10, dt);

      const local = this.localPlayerId ? this.actors.get(this.localPlayerId) : null;
      if (local && local.hasPos) {
        this.camFocus.lerp(local.currentPos, 1 - Math.exp(-10 * dt));
      }

      const horiz = Math.cos(this.camPitch) * this.camDistance;
      const vert = Math.sin(this.camPitch) * this.camDistance;
      this.camera.position.set(
        this.camFocus.x + Math.sin(this.camYaw) * horiz,
        this.camFocus.y + vert + 4,
        this.camFocus.z + Math.cos(this.camYaw) * horiz
      );
      _v3b.set(this.camFocus.x, this.camFocus.y + 5, this.camFocus.z);
      this.camera.lookAt(_v3b);

      // Compute 8-direction camera sector for sprite facing
      const normYaw = ((this.camYaw % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const currentSectorAngle = this.cameraSector * (Math.PI / 4);
      const sectorDelta = ((normYaw - currentSectorAngle + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      // Switch only after clearly crossing a sector boundary; avoids head/body
      // direction frames flickering when the camera rests near a 22.5° boundary.
      if (Math.abs(sectorDelta) > Math.PI / 8 + 0.045) {
        this.cameraSector = Math.round(normYaw / (Math.PI / 4)) % 8;
      }
      const cameraSector = this.cameraSector;

      for (const actor of this.actors.values()) {
        actor.update(dt, this.camera, cameraSector);
      }

      this.callbacks.onFrame?.(dt);
      this.renderer.render(this.scene, this.camera);

      if (this.isSoftwareGl) afterDraw(tick);
      else this.frameId = requestAnimationFrame(tick);
    };

    if (this.isSoftwareGl) this.frameId = window.setTimeout(tick, 16);
    else this.frameId = requestAnimationFrame(tick);
  }

  disposeMap() {
    this.mapGroup.clear();
    this.rsmGroup.clear();
    this.terrainMeshes = [];
    this.waterMesh = null;
    this.walkMarker.visible = false;
    for (const item of this.mapDisposables) item.dispose?.();
    this.mapDisposables = [];
    for (const id of [...this.actors.keys()]) this.removeEntity(id);
  }

  dispose() {
    this.destroyed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    window.removeEventListener("resize", this._onResize);
    window.removeEventListener("pointermove", this._onPointerMove);
    window.removeEventListener("pointerup", this._onPointerUp);
    const dom = this.renderer.domElement;
    dom.removeEventListener("contextmenu", this._onContextMenu);
    dom.removeEventListener("pointerdown", this._onPointerDown);
    dom.removeEventListener("wheel", this._onWheel);
    this.disposeMap();
    this.walkMarker.geometry.dispose();
    this.walkMarker.material.dispose();
    this.shadowTex.dispose();
    this.renderer.dispose();
  }
}
