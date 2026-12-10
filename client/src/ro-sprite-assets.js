function decodeActText(bytes) {
  try {
    return new TextDecoder("euc-kr").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

export function decodeSpr(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const need = (count, label) => {
    if (count < 0 || pos + count > bytes.length) throw new Error("SPR ข้อมูลไม่ครบที่ " + label);
  };
  need(6, "header");
  if (bytes[0] !== 0x53 || bytes[1] !== 0x50) throw new Error("ไม่ใช่ไฟล์ SPR (ไม่มีลายเซ็น SP)");
  const minor = bytes[2], major = bytes[3], version = major + minor / 10;
  pos = 4;
  const indexedCount = view.getUint16(pos, true);
  pos += 2;
  const trueColorCount = major >= 2 ? (need(2, "จำนวนภาพ RGBA"), view.getUint16(pos, true)) : 0;
  if (major >= 2) pos += 2;
  if (indexedCount + trueColorCount > 8192) throw new Error("จำนวนภาพใน SPR มากเกินขีดจำกัด");

  const sprites = [];
  let totalPixels = 0;
  for (let i = 0; i < indexedCount; i++) {
    need(4, "indexed sprite " + i);
    const width = view.getUint16(pos, true), height = view.getUint16(pos + 2, true);
    pos += 4;
    if ((width === 0xffff && height === 0xffff) || width === 0 || height === 0) {
      sprites.push({ width: 1, height: 1, indices: new Uint8Array(1), invalid: true });
      continue;
    }
    if (width > 8192 || height > 8192) throw new Error("ขนาดภาพ indexed SPR ไม่ถูกต้อง");
    const pixelCount = width * height;
    totalPixels += pixelCount;
    if (totalPixels > 48 * 1024 * 1024) throw new Error("ข้อมูลภาพรวมเกิน 48 ล้านพิกเซล");

    let indices;
    if (major >= 2 && minor >= 1) {
      need(2, "RLE buffer size");
      const encodedSize = view.getUint16(pos, true);
      pos += 2;
      need(encodedSize, "RLE buffer");
      const end = pos + encodedSize;
      indices = new Uint8Array(pixelCount);
      let out = 0;
      while (pos < end) {
        const value = bytes[pos++];
        if (value === 0) {
          if (pos >= end) throw new Error("RLE SPR จบกลางชุด");
          const run = bytes[pos++];
          const zeroRun = run === 0 ? 1 : run;
          if (out + zeroRun > pixelCount) throw new Error("RLE SPR มีจำนวนพิกเซลผิดปกติ");
          out += zeroRun;
        } else {
          if (out >= pixelCount) throw new Error("RLE SPR มีข้อมูลเกินขนาดภาพ");
          indices[out++] = value;
        }
      }
      if (out !== pixelCount) throw new Error("ขนาด RLE SPR ไม่ตรงกับขนาดภาพ");
    } else {
      need(pixelCount, "indexed pixels");
      indices = bytes.slice(pos, pos + pixelCount);
      pos += pixelCount;
    }
    sprites.push({ width, height, indices });
  }

  for (let i = 0; i < trueColorCount; i++) {
    need(4, "RGBA sprite " + i);
    const width = view.getUint16(pos, true), height = view.getUint16(pos + 2, true);
    pos += 4;
    if ((width === 0xffff && height === 0xffff) || width === 0 || height === 0) {
      sprites.push({ width: 1, height: 1, abgr: new Uint8Array(4), invalid: true });
      continue;
    }
    if (width > 8192 || height > 8192) throw new Error("ขนาดภาพ RGBA SPR ไม่ถูกต้อง");
    const pixelCount = width * height;
    totalPixels += pixelCount;
    if (totalPixels > 48 * 1024 * 1024) throw new Error("ข้อมูลภาพรวมเกิน 48 ล้านพิกเซล");
    need(pixelCount * 4, "RGBA pixels");
    const abgr = bytes.slice(pos, pos + pixelCount * 4);
    pos += pixelCount * 4;
    sprites.push({ width, height, abgr });
  }

  let palette = null;
  if (major > 1 || minor >= 1) {
    if (bytes.length >= 1024) {
      palette = bytes.slice(bytes.length - 1024);
    }
  }
  if (!palette) palette = new Uint8Array(1024);

  return { major, minor, version, indexedCount, trueColorCount, sprites, palette };
}

export function resolveActSpriteIndex(spr, layer) {
  if (!spr || layer.spriteIndex < 0) return -1;
  const idx = layer.imageType === 1 ? spr.indexedCount + layer.spriteIndex : layer.spriteIndex;
  return idx >= 0 && idx < spr.sprites.length ? idx : -1;
}

export function sprFrameToRgba(spr, spriteIndex) {
  const sprite = spr.sprites[spriteIndex];
  if (!sprite) throw new Error("SPR index ไม่มีอยู่: " + spriteIndex);
  const out = new Uint8ClampedArray(sprite.width * sprite.height * 4);
  if (sprite.invalid) return { width: 1, height: 1, data: out };
  if (sprite.indices) {
    for (let p = 0; p < sprite.indices.length; p++) {
      const index = sprite.indices[p];
      const color = index * 4;
      const dst = p * 4;
      out[dst] = spr.palette[color];
      out[dst + 1] = spr.palette[color + 1];
      out[dst + 2] = spr.palette[color + 2];
      out[dst + 3] = index === 0 ? 0 : 255;
    }
  } else if (sprite.abgr) {
    for (let y = 0; y < sprite.height; y++) {
      const srcY = sprite.height - 1 - y;
      for (let x = 0; x < sprite.width; x++) {
        const src = (srcY * sprite.width + x) * 4;
        const dst = (y * sprite.width + x) * 4;
        out[dst] = sprite.abgr[src + 3];
        out[dst + 1] = sprite.abgr[src + 2];
        out[dst + 2] = sprite.abgr[src + 1];
        out[dst + 3] = sprite.abgr[src];
      }
    }
  }
  return { width: sprite.width, height: sprite.height, data: out };
}

export function decodeAct(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const need = (count, label) => {
    if (count < 0 || pos + count > bytes.length) throw new Error("ACT ข้อมูลไม่ครบที่ " + label);
  };
  need(16, "header");
  if (bytes[0] !== 0x41 || bytes[1] !== 0x43) throw new Error("ไม่ใช่ไฟล์ ACT (ไม่มีลายเซ็น AC)");
  const versionMinor = bytes[2], versionMajor = bytes[3], version = versionMajor * 256 + versionMinor;
  if (![0x0200, 0x0201, 0x0202, 0x0203, 0x0204, 0x0205].includes(version)) {
    throw new Error("ACT เวอร์ชัน 0x" + version.toString(16) + " ยังไม่รองรับ");
  }
  pos = 4;
  const actionCount = view.getUint16(pos, true);
  pos += 2 + 10;
  if (!actionCount || actionCount > 1024) throw new Error("จำนวน ACT actions ไม่ถูกต้อง");
  const actions = [];
  let totalFrames = 0;
  const layerBytes = version >= 0x0205 ? 44 : version >= 0x0204 ? 36 : 32;

  for (let a = 0; a < actionCount; a++) {
    need(4, "action frame count");
    const frameCount = view.getUint32(pos, true);
    pos += 4;
    if (!frameCount || frameCount > 10000 || totalFrames + frameCount > 50000) {
      throw new Error("จำนวน ACT frames เกินขีดจำกัด");
    }
    const frames = [];
    for (let f = 0; f < frameCount; f++) {
      need(36, "frame header");
      pos += 32;
      const layerCount = view.getUint32(pos, true);
      pos += 4;
      if (layerCount > 256) throw new Error("จำนวน sprite layers ใน ACT frame มากเกินไป");
      const layers = [];
      for (let l = 0; l < layerCount; l++) {
        need(layerBytes, "sprite layer");
        const x = view.getInt32(pos, true);
        const y = view.getInt32(pos + 4, true);
        const spriteIndex = view.getInt32(pos + 8, true);
        const flags = view.getInt32(pos + 12, true);
        const color = [bytes[pos + 16], bytes[pos + 17], bytes[pos + 18], bytes[pos + 19]];
        let scaleX, scaleY, rotation, imageType, width = 0, height = 0;
        if (version >= 0x0205) {
          scaleX = view.getFloat32(pos + 20, true);
          scaleY = view.getFloat32(pos + 24, true);
          rotation = view.getInt32(pos + 28, true);
          imageType = view.getInt32(pos + 32, true);
          width = view.getInt32(pos + 36, true);
          height = view.getInt32(pos + 40, true);
        } else if (version >= 0x0204) {
          scaleX = view.getFloat32(pos + 20, true);
          scaleY = view.getFloat32(pos + 24, true);
          rotation = view.getInt32(pos + 28, true);
          imageType = view.getInt32(pos + 32, true);
        } else {
          scaleX = scaleY = view.getFloat32(pos + 20, true);
          rotation = view.getInt32(pos + 24, true);
          imageType = view.getInt32(pos + 28, true);
        }
        layers.push({ x, y, spriteIndex, flags, color, scaleX, scaleY, rotation, imageType, width, height });
        pos += layerBytes;
      }
      need(4, "frame event");
      const eventId = view.getInt32(pos, true);
      pos += 4;
      const anchors = [];
      if (version >= 0x0203) {
        need(4, "anchor count");
        const anchorCount = view.getInt32(pos, true);
        pos += 4;
        if (anchorCount < 0 || anchorCount > 64) throw new Error("จำนวน ACT anchors ไม่ถูกต้อง");
        need(anchorCount * 16, "anchors");
        for (let k = 0; k < anchorCount; k++) {
          const x = view.getInt32(pos + 4, true);
          const y = view.getInt32(pos + 8, true);
          const attr = view.getInt32(pos + 12, true);
          anchors.push({ x, y, attr });
          pos += 16;
        }
      }
      frames.push({ layers, eventId, anchors });
    }
    totalFrames += frameCount;
    actions.push({ frames, interval: 6 });
  }

  const events = [];
  if (version >= 0x0201 && pos + 4 <= bytes.length) {
    const eventCount = view.getInt32(pos, true);
    pos += 4;
    if (eventCount >= 0 && eventCount <= 10000 && pos + eventCount * 40 <= bytes.length) {
      for (let i = 0; i < eventCount; i++) {
        const raw = bytes.subarray(pos, pos + 40);
        const zero = raw.indexOf(0);
        events.push(decodeActText(raw.subarray(0, zero < 0 ? 40 : zero)));
        pos += 40;
      }
    }
  }

  if (version >= 0x0202 && pos + actionCount * 4 <= bytes.length) {
    for (let i = 0; i < actionCount; i++) {
      const interval = view.getFloat32(pos, true);
      pos += 4;
      actions[i].interval = Number.isFinite(interval) && interval > 0 ? interval : 6;
    }
  }

  return { version, actions, events, bytesRead: pos };
}

export function sprSpriteCanvas(decoded, spriteIndex) {
  const rgba = sprFrameToRgba(decoded, spriteIndex);
  const canvas = document.createElement("canvas");
  canvas.width = rgba.width;
  canvas.height = rgba.height;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(rgba.width, rgba.height);
  image.data.set(rgba.data);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Packs all frames of a decoded SPR into a single texture atlas canvas + UV rects
 * so WebGL billboards reuse one texture without per-frame texture switches.
 */
export function buildSprTextureAtlas(spr) {
  const pad = 2;
  const frames = spr.sprites.map((_, idx) => sprFrameToRgba(spr, idx));
  let maxRowHeight = 0;
  let totalArea = 0;
  for (const f of frames) {
    totalArea += (f.width + pad) * (f.height + pad);
    maxRowHeight = Math.max(maxRowHeight, f.height + pad);
  }
  const targetWidth = Math.min(2048, Math.max(64, Math.pow(2, Math.ceil(Math.log2(Math.sqrt(totalArea * 1.35))))));
  let x = 0, y = 0, rowH = 0;
  const rects = [];
  for (const f of frames) {
    if (x + f.width + pad > targetWidth) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    rects.push({ x, y, width: f.width, height: f.height });
    x += f.width + pad;
    rowH = Math.max(rowH, f.height + pad);
  }
  const atlasHeight = Math.max(64, Math.min(2048, y + rowH + pad));
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = atlasHeight;
  const ctx = canvas.getContext("2d");
  const tmp = document.createElement("canvas");
  const tmpCtx = tmp.getContext("2d");

  rects.forEach((rect, i) => {
    const f = frames[i];
    if (f.width <= 0 || f.height <= 0) return;
    tmp.width = f.width;
    tmp.height = f.height;
    const img = tmpCtx.createImageData(f.width, f.height);
    img.data.set(f.data);
    tmpCtx.putImageData(img, 0, 0);
    ctx.drawImage(tmp, rect.x, rect.y);
  });

  return {
    canvas,
    width: targetWidth,
    height: atlasHeight,
    uvs: rects.map(r => ({
      u0: r.x / targetWidth,
      v0: 1 - (r.y + r.height) / atlasHeight,
      u1: (r.x + r.width) / targetWidth,
      v1: 1 - r.y / atlasHeight,
      width: r.width,
      height: r.height
    }))
  };
}

export function renderSprPreview(host, decoded) {
  const tile = 112, cols = 4, count = Math.min(decoded.sprites.length, 24);
  const canvas = document.createElement("canvas");
  canvas.width = cols * tile;
  canvas.height = Math.max(1, Math.ceil(count / cols)) * tile;
  canvas.style.cssText = "max-width:100%;height:auto;background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50%/16px 16px;border:1px solid #777;border-radius:8px";
  const ctx = canvas.getContext("2d");
  decoded.sprites.slice(0, count).forEach((sprite, index) => {
    const temp = sprSpriteCanvas(decoded, index);
    const scale = Math.min((tile - 12) / sprite.width, (tile - 24) / sprite.height, 1);
    const w = sprite.width * scale, h = sprite.height * scale;
    ctx.drawImage(temp, (index % cols) * tile + (tile - w) / 2, Math.floor(index / cols) * tile + 4 + (tile - 20 - h) / 2, w, h);
    ctx.fillStyle = "#222";
    ctx.font = "11px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("#" + index + " " + sprite.width + "×" + sprite.height, (index % cols) * tile + tile / 2, Math.floor(index / cols) * tile + tile - 5);
  });
  host.replaceChildren(canvas);
  const note = document.createElement("small");
  note.textContent = "SPR " + decoded.major + "." + decoded.minor + " · " + decoded.sprites.length + " ภาพ" + (decoded.sprites.length > count ? " · แสดง " + count + " ภาพแรก" : "");
  host.prepend(note);
}

export function renderActFrame(host, act, spr, actionIndex, frameIndex, scale = 2) {
  const action = act.actions[actionIndex], frame = action?.frames[frameIndex];
  if (!frame) throw new Error("ACT frame ที่เลือกไม่มีอยู่");
  const usable = frame.layers
    .map(layer => {
      const idx = resolveActSpriteIndex(spr, layer);
      return idx >= 0 ? { layer, sprite: spr.sprites[idx], idx } : null;
    })
    .filter(Boolean);
  let minX = -64, minY = -64, maxX = 64, maxY = 64;
  for (const { layer, sprite } of usable) {
    const w = (layer.width || sprite.width) * Math.abs(layer.scaleX || 1);
    const h = (layer.height || sprite.height) * Math.abs(layer.scaleY || 1);
    minX = Math.min(minX, layer.x - w / 2 - 16);
    minY = Math.min(minY, layer.y - h / 2 - 16);
    maxX = Math.max(maxX, layer.x + w / 2 + 16);
    maxY = Math.max(maxY, layer.y + h / 2 + 16);
  }
  const width = Math.min(1024, Math.max(128, Math.ceil((maxX - minX) * scale)));
  const height = Math.min(1024, Math.max(128, Math.ceil((maxY - minY) * scale)));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.style.cssText = "max-width:100%;height:auto;background:repeating-conic-gradient(#ddd 0% 25%,#fff 0% 50%) 50%/16px 16px;border:1px solid #777;border-radius:8px";
  const ctx = canvas.getContext("2d");
  ctx.save();
  ctx.translate(-minX * scale, -minY * scale);
  ctx.scale(scale, scale);
  for (const { layer, idx } of usable) {
    const image = sprSpriteCanvas(spr, idx);
    ctx.save();
    ctx.translate(layer.x, layer.y);
    ctx.rotate((layer.rotation || 0) * Math.PI / 180);
    ctx.scale((layer.scaleX || 1) * ((layer.flags & 1) ? -1 : 1), layer.scaleY || 1);
    const tint = layer.color;
    if (tint[0] !== 255 || tint[1] !== 255 || tint[2] !== 255 || tint[3] !== 255) {
      const tinted = document.createElement("canvas");
      tinted.width = image.width;
      tinted.height = image.height;
      const tctx = tinted.getContext("2d");
      tctx.drawImage(image, 0, 0);
      tctx.globalCompositeOperation = "source-atop";
      tctx.fillStyle = "rgb(" + tint[0] + "," + tint[1] + "," + tint[2] + ")";
      tctx.fillRect(0, 0, tinted.width, tinted.height);
      ctx.globalAlpha = tint[3] / 255;
      ctx.drawImage(tinted, -image.width / 2, -image.height / 2);
      ctx.globalAlpha = 1;
    } else {
      ctx.drawImage(image, -image.width / 2, -image.height / 2);
    }
    ctx.restore();
  }
  ctx.restore();
  host.replaceChildren(canvas);
  const info = document.createElement("small");
  info.textContent = "Action " + (actionIndex + 1) + " · Frame " + (frameIndex + 1) + "/" + action.frames.length + " · " + frame.layers.length + " layers";
  host.prepend(info);
}

export function renderActPreview(host, act, spr) {
  let actionIndex = 0, frameIndex = 0, timer = null;
  const controls = document.createElement("div");
  controls.className = "grf-quick-filters";
  const actionSelect = document.createElement("select");
  act.actions.forEach((action, i) => {
    const option = document.createElement("option");
    option.value = i;
    option.textContent = "Action " + (i + 1) + " (" + action.frames.length + " frames)";
    actionSelect.append(option);
  });
  const frameSelect = document.createElement("select");
  const play = document.createElement("button");
  play.type = "button";
  play.textContent = "▶ เล่นแอนิเมชัน";
  const view = document.createElement("div");
  view.className = "grf-spr-preview";
  const draw = () => {
    const action = act.actions[actionIndex];
    frameSelect.replaceChildren();
    action.frames.forEach((_, i) => {
      const option = document.createElement("option");
      option.value = i;
      option.textContent = "Frame " + (i + 1);
      frameSelect.append(option);
    });
    frameIndex = Math.min(frameIndex, action.frames.length - 1);
    frameSelect.value = frameIndex;
    renderActFrame(view, act, spr, actionIndex, frameIndex);
  };
  const stop = () => {
    if (timer !== null) clearInterval(timer);
    timer = null;
    play.textContent = "▶ เล่นแอนิเมชัน";
  };
  play.addEventListener("click", () => {
    if (timer !== null) {
      stop();
      return;
    }
    const advance = () => {
      frameIndex = (frameIndex + 1) % act.actions[actionIndex].frames.length;
      frameSelect.value = frameIndex;
      renderActFrame(view, act, spr, actionIndex, frameIndex);
    };
    const delay = Math.max(25, Math.min(1000, act.actions[actionIndex].interval * 25));
    timer = setInterval(advance, delay);
    play.textContent = "⏸ หยุด";
  });
  actionSelect.addEventListener("change", () => {
    stop();
    actionIndex = Number(actionSelect.value);
    frameIndex = 0;
    draw();
  });
  frameSelect.addEventListener("change", () => {
    frameIndex = Number(frameSelect.value);
    renderActFrame(view, act, spr, actionIndex, frameIndex);
  });
  controls.append(actionSelect, frameSelect, play);
  host.replaceChildren(controls, view);
  draw();
  const note = document.createElement("small");
  note.textContent = "ACT " + ((act.version >> 8) + ((act.version & 255) / 10)).toFixed(1) + " · " + act.actions.length + " actions · " + act.events.length + " events";
  host.prepend(note);
}
