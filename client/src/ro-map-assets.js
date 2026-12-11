const MAX_CELLS = 20_000_000;
const MAX_DIMENSION = 8192;
const MAX_GND_CUBES = 5_000_000;
const MAX_RSW_OBJECTS = 100_000;

function decodeText(bytes) {
  try {
    return new TextDecoder("euc-kr").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function reader(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return {
    bytes,
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    text: (start, length) => new TextDecoder("latin1").decode(bytes.subarray(start, start + length))
  };
}

function checkedDimensions(width, height, available, bytesPerCell, offset, maxCells = MAX_CELLS) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > MAX_DIMENSION ||
    height > MAX_DIMENSION ||
    width * height > maxCells
  ) {
    throw new Error("ขนาดแผนที่ไม่สมเหตุสมผล");
  }
  if (offset + width * height * bytesPerCell > available) {
    throw new Error("ข้อมูลไฟล์ไม่ครบตามขนาดที่ระบุ");
  }
}

function readCString(bytes, start, length) {
  const slice = bytes.subarray(start, start + length);
  const end = slice.indexOf(0);
  return decodeText(end < 0 ? slice : slice.subarray(0, end)).trim();
}

function finiteFloat(view, offset, label) {
  const value = view.getFloat32(offset, true);
  if (!Number.isFinite(value)) throw new Error("ค่า " + label + " ไม่ใช่ตัวเลขที่ถูกต้อง");
  return value;
}

function readWater(view, offset) {
  return {
    level: finiteFloat(view, offset, "water level"),
    type: view.getInt32(offset + 4, true),
    waveHeight: finiteFloat(view, offset + 8, "wave height"),
    waveSpeed: finiteFloat(view, offset + 12, "wave speed"),
    wavePitch: finiteFloat(view, offset + 16, "wave pitch"),
    cycle: view.getInt32(offset + 20, true)
  };
}

export function decodeGat(input) {
  const r = reader(input), { bytes, view } = r;
  if (bytes.length < 14 || r.text(0, 4) !== "GRAT") throw new Error("ไม่พบ GAT header GRAT");
  const major = bytes[4], minor = bytes[5];
  if (major !== 1 || ![2, 3].includes(minor)) throw new Error("ยังไม่รองรับ GAT " + major + "." + minor);
  const width = view.getUint32(6, true), height = view.getUint32(10, true), offset = 14;
  checkedDimensions(width, height, bytes.length, 20, offset);
  const tiles = new Uint32Array(width * height);
  const heights = new Float32Array(width * height * 4);
  const counts = { walkable: 0, blocked: 0, cliff: 0, water: 0, other: 0 };
  let minHeight = Infinity, maxHeight = -Infinity;
  for (let i = 0; i < tiles.length; i++) {
    const p = offset + i * 20;
    for (let c = 0; c < 4; c++) {
      const h = finiteFloat(view, p + c * 4, "GAT height");
      heights[i * 4 + c] = h;
      minHeight = Math.min(minHeight, h);
      maxHeight = Math.max(maxHeight, h);
    }
    const raw = view.getUint32(p + 16, true);
    tiles[i] = raw;
    // GAT 1.3 marks water with bit 7 (0x80) in the terrain field.
    const water = minor >= 3 && Boolean(raw & 0x80);
    const type = minor >= 3 ? (raw & ~0x80) : raw;
    if (water) counts.water++;
    else if (type === 0) counts.walkable++;
    else if (type === 1) counts.blocked++;
    else if (type === 5) counts.cliff++;
    else counts.other++;
  }
  return { format: "GAT", version: major + "." + minor, width, height, tiles, heights, counts, minHeight, maxHeight };
}

export function decodeGnd(input) {
  const r = reader(input), { bytes, view } = r;
  if (bytes.length < 26 || r.text(0, 4) !== "GRGN") throw new Error("ไม่พบ GND header GRGN");
  const major = bytes[4], minor = bytes[5], version = major + "." + minor;
  if (major !== 1 || minor < 5 || minor > 9) {
    throw new Error("ตัวอ่าน GND รองรับเวอร์ชัน 1.5–1.9 เท่านั้น (พบ " + version + ")");
  }
  const width = view.getUint32(6, true);
  const height = view.getUint32(10, true);
  const scale = finiteFloat(view, 14, "GND scale");
  const textureCount = view.getUint32(18, true);
  const pathLength = view.getUint32(22, true);
  if (textureCount > 10000 || pathLength < 1 || pathLength > 1024) {
    throw new Error("จำนวน texture หรือความยาว path ผิดปกติ");
  }
  let offset = 26;
  if (offset + textureCount * pathLength + 16 > bytes.length) {
    throw new Error("รายการ texture ใน GND ไม่ครบ");
  }
  const textures = [];
  for (let i = 0; i < textureCount; i++, offset += pathLength) {
    textures.push(readCString(bytes, offset, pathLength));
  }

  // Lightmap section: count, gridX, gridY, gridCells, then lightmap byte slices
  const lightmapCount = view.getUint32(offset, true);
  const gridX = view.getInt32(offset + 4, true);
  const gridY = view.getInt32(offset + 8, true);
  const gridCells = view.getInt32(offset + 12, true);
  offset += 16;

  if (
    lightmapCount > 200000 ||
    gridX < 1 || gridX > 64 ||
    gridY < 1 || gridY > 64 ||
    gridCells < 1 || gridCells > 16
  ) {
    throw new Error("Lightmap grid configuration ไม่สมเหตุสมผล");
  }
  const lightmapSliceBytes = gridX * gridY * 4 * gridCells;
  const totalLightmapBytes = lightmapCount * lightmapSliceBytes;
  if (offset + totalLightmapBytes + 4 > bytes.length) {
    throw new Error("Lightmap data ไม่ครบ");
  }
  const lightmapData = bytes.subarray(offset, offset + totalLightmapBytes).slice();
  offset += totalLightmapBytes;

  // Surfaces section (40 bytes per surface in GND 1.5 - 1.9)
  const surfaceCount = view.getUint32(offset, true);
  offset += 4;
  if (surfaceCount > 5_000_000 || offset + surfaceCount * 40 > bytes.length) {
    throw new Error("Surface count ไม่สมเหตุสมผล");
  }
  const surfacesOffset = offset;
  offset += surfaceCount * 40;

  const cubeBytes = minor >= 6 ? 28 : 24;
  checkedDimensions(width, height, bytes.length, cubeBytes, offset, MAX_GND_CUBES);
  const cubeCount = width * height;

  const surfaceTextureIds = new Int16Array(surfaceCount);
  const surfaceLightmapIds = new Uint16Array(surfaceCount);
  const surfaceUvs = new Float32Array(surfaceCount * 8);
  const surfaceVertexColors = new Uint8Array(surfaceCount * 4);
  for (let i = 0; i < surfaceCount; i++) {
    const p = surfacesOffset + i * 40;
    for (let j = 0; j < 8; j++) {
      surfaceUvs[i * 8 + j] = finiteFloat(view, p + j * 4, "GND surface UV");
    }
    surfaceTextureIds[i] = view.getInt16(p + 32, true);
    surfaceLightmapIds[i] = view.getUint16(p + 34, true);
    surfaceVertexColors.set(bytes.subarray(p + 36, p + 40), i * 4);
  }

  const topSurfaceIds = new Int32Array(cubeCount);
  const northSurfaceIds = new Int32Array(cubeCount);
  const eastSurfaceIds = new Int32Array(cubeCount);
  const cubeHeights = new Float32Array(cubeCount * 4);
  let validTop = 0, validNorth = 0, validEast = 0, minHeight = Infinity, maxHeight = -Infinity;
  for (let i = 0; i < cubeCount; i++) {
    const p = offset + i * cubeBytes;
    for (let j = 0; j < 4; j++) {
      const h = finiteFloat(view, p + j * 4, "GND height");
      cubeHeights[i * 4 + j] = h;
      minHeight = Math.min(minHeight, h);
      maxHeight = Math.max(maxHeight, h);
    }
    const top = minor >= 6 ? view.getInt32(p + 16, true) : view.getInt16(p + 16, true);
    const north = minor >= 6 ? view.getInt32(p + 20, true) : view.getInt16(p + 18, true);
    const east = minor >= 6 ? view.getInt32(p + 24, true) : view.getInt16(p + 20, true);
    topSurfaceIds[i] = top;
    northSurfaceIds[i] = north;
    eastSurfaceIds[i] = east;
    if (top >= 0 && top < surfaceCount) validTop++;
    if (north >= 0 && north < surfaceCount) validNorth++;
    if (east >= 0 && east < surfaceCount) validEast++;
  }
  offset += cubeCount * cubeBytes;

  const result = {
    format: "GND",
    version,
    width,
    height,
    scale,
    textureCount,
    textures,
    lightmapCount,
    lightmapGrid: { x: gridX, y: gridY, cells: gridCells },
    lightmapData,
    surfaceCount,
    cubeCount,
    validTop,
    validNorth,
    validEast,
    minHeight,
    maxHeight,
    surfaceTextureIds,
    surfaceLightmapIds,
    surfaceUvs,
    surfaceVertexColors,
    topSurfaceIds,
    northSurfaceIds,
    eastSurfaceIds,
    cubeHeights,
    trailingBytes: bytes.length - offset
  };

  if (minor === 8 && offset + 32 <= bytes.length) {
    result.water = readWater(view, offset);
    offset += 24;
    const u = view.getUint32(offset, true);
    const v = view.getUint32(offset + 4, true);
    offset += 8;
    result.waterGrid = { u, v };
    if (u <= 256 && v <= 256 && offset + u * v * 4 <= bytes.length) {
      result.waterPlanes = [];
      for (let i = 0; i < u * v; i++, offset += 4) {
        result.waterPlanes.push({ ...result.water, level: finiteFloat(view, offset, "water plane level") });
      }
    }
    result.trailingBytes = bytes.length - offset;
  } else if (minor === 9 && offset + 8 <= bytes.length) {
    const u = view.getUint32(offset, true), v = view.getUint32(offset + 4, true);
    if (u <= 256 && v <= 256 && u * v <= 4096 && offset + 8 + u * v * 24 <= bytes.length) {
      result.waterGrid = { u, v };
      result.waterPlanes = [];
      offset += 8;
      for (let i = 0; i < u * v; i++, offset += 24) result.waterPlanes.push(readWater(view, offset));
      result.trailingBytes = bytes.length - offset;
    }
  }
  return result;
}

export function decodeRsw(input) {
  const r = reader(input), { bytes, view } = r;
  if (bytes.length < 6 || r.text(0, 4) !== "GRSW") throw new Error("ไม่พบ RSW header GRSW");
  const major = bytes[4], minor = bytes[5], version = major + "." + minor;
  const ver = major * 10 + minor;
  if (ver < 12 || ver > 26) {
    throw new Error("ตัวถอดวัตถุ RSW รองรับรุ่น 1.2–2.6 (พบ " + version + ")");
  }

  let offset = 6;
  let buildNumber = 0;
  let unknownRenderFlag = 0;
  if (ver >= 25) {
    if (offset + 5 > bytes.length) throw new Error("RSW build header ไม่ครบ");
    buildNumber = view.getUint32(offset, true);
    unknownRenderFlag = bytes[offset + 4];
    offset += 5;
  } else if (ver >= 22) {
    if (offset + 1 > bytes.length) throw new Error("RSW build header ไม่ครบ");
    buildNumber = bytes[offset];
    offset += 1;
  }

  const fileFieldsNeeded = 40 + 40 + (ver >= 14 ? 40 : 0) + 40;
  if (offset + fileFieldsNeeded > bytes.length) throw new Error("RSW header file table ไม่ครบ");
  const iniFile = readCString(bytes, offset, 40); offset += 40;
  const gndFile = readCString(bytes, offset, 40); offset += 40;
  const gatFile = ver >= 14 ? readCString(bytes, offset, 40) : "";
  if (ver >= 14) offset += 40;
  const scrFile = readCString(bytes, offset, 40); offset += 40;

  const water = { level: 0, type: 0, waveHeight: 1, waveSpeed: 2, wavePitch: 50, cycle: 3 };
  if (ver >= 13 && ver < 26) {
    if (offset + 4 > bytes.length) throw new Error("RSW water level ไม่ครบ");
    water.level = finiteFloat(view, offset, "water level"); offset += 4;
  }
  if (ver >= 18 && ver < 26) {
    if (offset + 16 > bytes.length) throw new Error("RSW water properties ไม่ครบ");
    water.type = view.getInt32(offset, true);
    water.waveHeight = finiteFloat(view, offset + 4, "wave height");
    water.waveSpeed = finiteFloat(view, offset + 8, "wave speed");
    water.wavePitch = finiteFloat(view, offset + 12, "wave pitch");
    offset += 16;
  }
  if (ver >= 19 && ver < 26) {
    if (offset + 4 > bytes.length) throw new Error("RSW water cycle ไม่ครบ");
    water.cycle = view.getInt32(offset, true);
    offset += 4;
  }

  const light = { longitude: 45, latitude: 45, diffuse: [1, 1, 1], ambient: [0.3, 0.3, 0.3], shadowAlpha: 0.5 };
  if (ver >= 15) {
    if (offset + 32 > bytes.length) throw new Error("RSW light properties ไม่ครบ");
    light.longitude = view.getInt32(offset, true);
    light.latitude = view.getInt32(offset + 4, true);
    light.diffuse = [8, 12, 16].map(n => finiteFloat(view, offset + n, "diffuse light"));
    light.ambient = [20, 24, 28].map(n => finiteFloat(view, offset + n, "ambient light"));
    offset += 32;
  }
  if (ver >= 17) {
    if (offset + 4 > bytes.length) throw new Error("RSW shadow alpha ไม่ครบ");
    light.shadowAlpha = finiteFloat(view, offset, "shadow alpha");
    offset += 4;
  }

  let bounds = [-500, 500, -500, 500];
  if (ver >= 16) {
    if (offset + 16 > bytes.length) throw new Error("RSW bounds ไม่ครบ");
    bounds = [0, 4, 8, 12].map(n => view.getInt32(offset + n, true));
    offset += 16;
  }

  if (offset + 4 > bytes.length) throw new Error("RSW object count ไม่ครบ");
  const count = view.getUint32(offset, true);
  offset += 4;
  if (count > MAX_RSW_OBJECTS) throw new Error("จำนวนวัตถุ RSW มากเกินขอบเขตความปลอดภัย");

  const sceneDataOffset = offset;
  const objects = [];
  const readPosition = p => [
    finiteFloat(view, p, "object X"),
    finiteFloat(view, p + 4, "object Y"),
    finiteFloat(view, p + 8, "object Z")
  ];

  for (let i = 0; i < count; i++) {
    if (offset + 4 > bytes.length) throw new Error("RSW object table ถูกตัดก่อนครบจำนวน");
    const type = view.getUint32(offset, true);
    offset += 4;
    if (type === 1) {
      let name = "", animationType = 0, animationSpeed = 1, collisionFlags = 0;
      if (ver >= 13) {
        const hasBuild162ModelFlag = ver >= 26 && buildNumber >= 162;
        const metadataSize = hasBuild162ModelFlag ? 53 : 52;
        if (offset + metadataSize > bytes.length) throw new Error("RSW model metadata ไม่ครบ");
        name = readCString(bytes, offset, 40);
        animationType = view.getInt32(offset + 40, true);
        animationSpeed = finiteFloat(view, offset + 44, "animation speed");
        collisionFlags = view.getInt32(offset + 48, true);
        offset += metadataSize;
      }
      if (offset + 196 > bytes.length) throw new Error("RSW animated prop ไม่ครบ");
      objects.push({
        type,
        kind: "model",
        name,
        animationType,
        animationSpeed,
        collisionFlags,
        modelFlags: ver >= 26 && buildNumber >= 162 ? bytes[offset - 1] : 0,
        model: readCString(bytes, offset, 80),
        node: readCString(bytes, offset + 80, 80),
        position: readPosition(offset + 160),
        rotation: [0, 4, 8].map(n => finiteFloat(view, offset + 172 + n, "model rotation")),
        scale: [0, 4, 8].map(n => finiteFloat(view, offset + 184 + n, "model scale"))
      });
      offset += 196;
    } else if (type === 2) {
      if (offset + 108 > bytes.length) throw new Error("RSW dynamic light ไม่ครบ");
      objects.push({
        type,
        kind: "light",
        name: readCString(bytes, offset, 80),
        position: readPosition(offset + 80),
        color: [0, 4, 8].map(n => finiteFloat(view, offset + 92 + n, "dynamic light color")),
        range: finiteFloat(view, offset + 104, "dynamic light range")
      });
      offset += 108;
    } else if (type === 3) {
      const size = ver >= 20 ? 192 : 188;
      if (offset + size > bytes.length) throw new Error("RSW spatial audio source ไม่ครบ");
      objects.push({
        type,
        kind: "audio",
        name: readCString(bytes, offset, 80),
        sound: readCString(bytes, offset + 80, 80),
        position: readPosition(offset + 160),
        volume: finiteFloat(view, offset + 172, "audio volume"),
        width: view.getUint32(offset + 176, true),
        height: view.getUint32(offset + 180, true),
        range: finiteFloat(view, offset + 184, "audio range"),
        cycle: ver >= 20 ? finiteFloat(view, offset + 188, "audio cycle") : 4
      });
      offset += size;
    } else if (type === 4) {
      if (offset + 116 > bytes.length) throw new Error("RSW particle emitter ไม่ครบ");
      objects.push({
        type,
        kind: "effect",
        name: readCString(bytes, offset, 80),
        position: readPosition(offset + 80),
        presetId: view.getUint32(offset + 92, true),
        emissionDelay: finiteFloat(view, offset + 96, "particle emission delay"),
        parameters: [0, 4, 8, 12].map(n => finiteFloat(view, offset + 100 + n, "particle parameter"))
      });
      offset += 116;
    } else {
      throw new Error("RSW object type " + type + " ยังไม่รู้จัก จึงหยุดอ่านเพื่อป้องกัน offset คลาดเคลื่อน");
    }
  }

  return {
    format: "RSW",
    version,
    buildNumber,
    unknownRenderFlag,
    byteLength: bytes.length,
    files: { ini: iniFile, gnd: gndFile, gat: gatFile, scr: scrFile },
    water,
    light,
    bounds,
    sceneObjectCount: count,
    objects,
    sceneDataOffset,
    sceneDataEnd: offset,
    quadTreeBytesAvailable: Math.max(0, bytes.length - offset),
    objectCounts: objects.reduce((acc, item) => {
      acc[item.kind] = (acc[item.kind] || 0) + 1;
      return acc;
    }, {})
  };
}

export function renderGatPreview(host, gat) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 512 / gat.width, 512 / gat.height);
  canvas.width = Math.max(1, Math.floor(gat.width * scale));
  canvas.height = Math.max(1, Math.floor(gat.height * scale));
  const ctx = canvas.getContext("2d", { alpha: false });
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const sx = Math.min(gat.width - 1, Math.floor(x / scale));
      const sy = gat.height - 1 - Math.min(gat.height - 1, Math.floor(y / scale));
      const raw = gat.tiles[sy * gat.width + sx];
      const water = gat.version === "1.3" && Boolean(raw & 0x80);
      const type = gat.version === "1.3" ? raw & ~0x80 : raw;
      const color = water ? [35, 111, 173] : type === 0 ? [91, 139, 89] : type === 1 ? [164, 75, 67] : type === 5 ? [197, 137, 67] : [116, 119, 128];
      const p = (y * canvas.width + x) * 4;
      image.data[p] = color[0];
      image.data[p + 1] = color[1];
      image.data[p + 2] = color[2];
      image.data[p + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  canvas.title = "GAT navigation preview · green walkable, red blocked, amber cliff, blue water";
  host.replaceChildren(canvas);
}

export function decodeTga(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 18) throw new Error("TGA header ไม่ครบ");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const idLength = bytes[0], colorMapType = bytes[1], imageType = bytes[2];
  const width = view.getUint16(12, true), height = view.getUint16(14, true);
  const depth = bytes[16], descriptor = bytes[17];
  if (colorMapType !== 0 || ![2, 3, 10, 11].includes(imageType)) {
    throw new Error("รองรับเฉพาะ TGA true-color/grayscale แบบไม่ใช้ color map");
  }
  if (!width || !height || width * height > 16_777_216) throw new Error("ขนาด TGA เกินขอบเขต");
  if (![8, 16, 24, 32].includes(depth) || ((imageType === 3 || imageType === 11) && depth !== 8)) {
    throw new Error("TGA pixel depth ยังไม่รองรับ");
  }
  const bytesPerPixel = depth >> 3;
  let offset = 18 + idLength;
  if (offset > bytes.length) throw new Error("TGA image ID อยู่นอกไฟล์");
  const data = new Uint8ClampedArray(width * height * 4);
  const topOrigin = Boolean(descriptor & 0x20), rightOrigin = Boolean(descriptor & 0x10);
  let pixelIndex = 0;
  const readPixel = () => {
    if (offset + bytesPerPixel > bytes.length) throw new Error("ข้อมูล pixel ใน TGA ถูกตัด");
    let r, g, b, a = 255;
    if (depth === 8) {
      r = g = b = bytes[offset++];
    } else if (depth === 16) {
      const value = bytes[offset] | (bytes[offset + 1] << 8);
      offset += 2;
      b = Math.round((value & 31) * 255 / 31);
      g = Math.round(((value >> 5) & 31) * 255 / 31);
      r = Math.round(((value >> 10) & 31) * 255 / 31);
      a = (value & 0x8000) ? 255 : 0;
    } else {
      b = bytes[offset++];
      g = bytes[offset++];
      r = bytes[offset++];
      if (depth === 32) a = bytes[offset++];
    }
    return [r, g, b, a];
  };
  const writePixel = rgba => {
    const row = Math.floor(pixelIndex / width), col = pixelIndex % width;
    const x = rightOrigin ? width - 1 - col : col, y = topOrigin ? row : height - 1 - row;
    const p = (y * width + x) * 4;
    data[p] = rgba[0];
    data[p + 1] = rgba[1];
    data[p + 2] = rgba[2];
    data[p + 3] = rgba[3];
    pixelIndex++;
  };
  const total = width * height, rle = imageType === 10 || imageType === 11;
  while (pixelIndex < total) {
    if (!rle) {
      writePixel(readPixel());
      continue;
    }
    if (offset >= bytes.length) throw new Error("TGA RLE packet header ไม่ครบ");
    const packet = bytes[offset++], count = (packet & 0x7f) + 1;
    if (pixelIndex + count > total) throw new Error("TGA RLE packet เกินจำนวน pixel");
    if (packet & 0x80) {
      const rgba = readPixel();
      for (let i = 0; i < count; i++) writePixel(rgba);
    } else {
      for (let i = 0; i < count; i++) writePixel(readPixel());
    }
  }
  return { width, height, data };
}

/**
 * Decodes 8-bit, 24-bit, or 32-bit uncompressed Windows BMPs with Ragnarok Online's
 * classic magenta (#FF00FF) color-key transparency.
 */
export function decodeBmp(input, { colorKeyMagenta = true } = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    throw new Error("ไม่ใช่ไฟล์ BMP ที่ถูกต้อง");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  const bpp = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  if (!width || !height || width > 4096 || height > 4096) throw new Error("ขนาด BMP เกินขอบเขต");
  if (compression !== 0 && compression !== 3) throw new Error("ไม่รองรับ BMP แบบบีบอัด (compression=" + compression + ")");

  const out = new Uint8ClampedArray(width * height * 4);
  const isMagenta = (r, g, b) => colorKeyMagenta && r >= 250 && g <= 5 && b >= 250;

  if (bpp === 8) {
    const paletteOffset = 14 + dibSize;
    const colorsUsed = view.getUint32(46, true) || 256;
    const rowStride = Math.ceil(width / 4) * 4;
    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const rowStart = pixelOffset + srcY * rowStride;
      for (let x = 0; x < width; x++) {
        const idx = bytes[rowStart + x];
        const pal = paletteOffset + Math.min(idx, colorsUsed - 1) * 4;
        const b = bytes[pal] || 0, g = bytes[pal + 1] || 0, r = bytes[pal + 2] || 0;
        const p = (y * width + x) * 4;
        out[p] = r;
        out[p + 1] = g;
        out[p + 2] = b;
        out[p + 3] = isMagenta(r, g, b) ? 0 : 255;
      }
    }
    return { width, height, data: out };
  }

  if (bpp === 24 || bpp === 32) {
    const bytesPerPixel = bpp >> 3;
    const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;
    for (let y = 0; y < height; y++) {
      const srcY = topDown ? y : height - 1 - y;
      const rowStart = pixelOffset + srcY * rowStride;
      for (let x = 0; x < width; x++) {
        const src = rowStart + x * bytesPerPixel;
        if (src + bytesPerPixel > bytes.length) break;
        const b = bytes[src], g = bytes[src + 1], r = bytes[src + 2];
        const a = bpp === 32 ? bytes[src + 3] : 255;
        const p = (y * width + x) * 4;
        out[p] = r;
        out[p + 1] = g;
        out[p + 2] = b;
        out[p + 3] = isMagenta(r, g, b) ? 0 : (bpp === 32 && a === 0 ? 255 : a);
      }
    }
    return { width, height, data: out };
  }

  throw new Error("รองรับเฉพาะ BMP 8-bit, 24-bit และ 32-bit");
}

export async function decodeImageAsset(rawBytes, filename = "") {
  const lower = filename.toLowerCase();
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
  if (lower.endsWith(".tga")) return decodeTga(bytes);
  if (lower.endsWith(".bmp") || (bytes[0] === 0x42 && bytes[1] === 0x4d)) {
    try {
      return decodeBmp(bytes);
    } catch {
      // Fallback to browser bitmap decoder if BMP variant uses RLE/bitfields
    }
  }
  const bitmap = await createImageBitmap(new Blob([bytes]));
  if (bitmap.width > 4096 || bitmap.height > 4096 || bitmap.width * bitmap.height > 16_777_216) {
    bitmap.close();
    throw new Error("texture ใหญ่เกินขอบเขต");
  }
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (lower.endsWith(".bmp")) {
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] >= 250 && d[i + 1] <= 5 && d[i + 2] >= 250) d[i + 3] = 0;
    }
  }
  return { width: canvas.width, height: canvas.height, data: img.data };
}

export function renderGndPreview(host, gnd, texturePixels = new Map()) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1024 / gnd.width, 1024 / gnd.height);
  canvas.width = Math.max(1, Math.floor(gnd.width * scale));
  canvas.height = Math.max(1, Math.floor(gnd.height * scale));
  const ctx = canvas.getContext("2d", { alpha: false });
  const image = ctx.createImageData(canvas.width, canvas.height);
  const sample = (value, size) => {
    const normalized = value >= 0 && value <= 1 ? value : value - Math.floor(value);
    return Math.max(0, Math.min(size - 1, Math.round(normalized * (size - 1))));
  };
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const sx = Math.min(gnd.width - 1, Math.floor(x / scale));
      const sy = gnd.height - 1 - Math.min(gnd.height - 1, Math.floor(y / scale));
      const cube = sy * gnd.width + sx, surface = gnd.topSurfaceIds[cube];
      const p = (y * canvas.width + x) * 4;
      let color = [35, 40, 48, 255];
      if (surface >= 0 && surface < gnd.surfaceTextureIds.length) {
        const textureId = gnd.surfaceTextureIds[surface], texture = texturePixels.get(textureId);
        if (texture && texture.width && texture.height) {
          const tx = Math.min(1, Math.max(0, x / scale - sx));
          const ty = Math.min(1, Math.max(0, y / scale - (gnd.height - 1 - sy)));
          const uv = gnd.surfaceUvs.subarray(surface * 8, surface * 8 + 8);
          const uTop = uv[2] + (uv[3] - uv[2]) * tx, uBottom = uv[0] + (uv[1] - uv[0]) * tx;
          const vTop = uv[6] + (uv[7] - uv[6]) * tx, vBottom = uv[4] + (uv[5] - uv[4]) * tx;
          const u = uTop + (uBottom - uTop) * ty, v = vTop + (vBottom - vTop) * ty;
          const ix = sample(u, texture.width), iy = sample(1 - v, texture.height), q = (iy * texture.width + ix) * 4;
          color = [texture.data[q], texture.data[q + 1], texture.data[q + 2], texture.data[q + 3]];
          const vc = gnd.surfaceVertexColors.subarray(surface * 4, surface * 4 + 4);
          if (vc[0] || vc[1] || vc[2] || vc[3]) {
            color = [
              Math.round((color[0] * vc[2]) / 255),
              Math.round((color[1] * vc[1]) / 255),
              Math.round((color[2] * vc[0]) / 255),
              color[3]
            ];
          }
        } else if (textureId >= 0) color = [75, 82, 88, 255];
      }
      image.data[p] = color[0];
      image.data[p + 1] = color[1];
      image.data[p + 2] = color[2];
      image.data[p + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  canvas.title = texturePixels.size ? "GND preview using original GRF diffuse textures and surface UVs" : "GND geometry preview";
  host.replaceChildren(canvas);
}


/** Ragnarok GAT terrain types: only type 0 is walkable. Type 3 is cliff. */
export function isGatTileWalkable(rawValue, version = "1.2") {
  const raw = Number(rawValue) >>> 0;
  const water = version === "1.3" && Boolean(raw & 0x80);
  const type = version === "1.3" ? (raw & ~0x80) : raw;
  return !water && type === 0;
}

/** Bilinear height sample inside a GAT cell (corner order: NW, NE, SW, SE). */
export function sampleGatHeight(gat, x, y) {
  if (!gat?.heights?.length || !Number.isFinite(x) || !Number.isFinite(y)) return 0;
  const gx = Math.max(0, Math.min(gat.width - 1, Math.floor(x)));
  const gy = Math.max(0, Math.min(gat.height - 1, Math.floor(y)));
  const fx = Math.max(0, Math.min(1, x - gx));
  const fy = Math.max(0, Math.min(1, y - gy));
  const i = (gy * gat.width + gx) * 4;
  const north = gat.heights[i] + (gat.heights[i + 1] - gat.heights[i]) * fx;
  const south = gat.heights[i + 2] + (gat.heights[i + 3] - gat.heights[i + 2]) * fx;
  return north + (south - north) * fy;
}
