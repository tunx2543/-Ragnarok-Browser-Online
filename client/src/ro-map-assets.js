const MAX_CELLS = 20_000_000;
const MAX_DIMENSION = 8192;

function reader(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return { bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text: (start, length) => new TextDecoder("latin1").decode(bytes.subarray(start, start + length)) };
}
function checkedDimensions(width, height, available, bytesPerCell, offset) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_CELLS) throw new Error("ขนาดแผนที่ไม่สมเหตุสมผล");
  if (offset + width * height * bytesPerCell > available) throw new Error("ข้อมูลไฟล์ไม่ครบตามขนาดที่ระบุ");
}
function readCString(bytes, start, length) {
  const slice = bytes.subarray(start, start + length);
  const end = slice.indexOf(0);
  return new TextDecoder("utf-8").decode(end < 0 ? slice : slice.subarray(0, end)).trim();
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
      const h = view.getFloat32(p + c * 4, true);
      if (!Number.isFinite(h)) throw new Error("พบค่าความสูงที่ไม่ใช่ตัวเลข");
      heights[i * 4 + c] = h; minHeight = Math.min(minHeight, h); maxHeight = Math.max(maxHeight, h);
    }
    const raw = view.getUint32(p + 16, true);
    tiles[i] = raw;
    const water = minor >= 3 && Boolean(raw & 0x80000000);
    const type = raw & 0x7fffffff;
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
  if (bytes.length < 24 || r.text(0, 4) !== "GRGN") throw new Error("ไม่พบ GND header GRGN");
  const major = bytes[4], minor = bytes[5], version = major + "." + minor;
  if (major !== 1 || minor < 7 || minor > 9) throw new Error("ตัวอ่าน GND รองรับเวอร์ชัน 1.7–1.9 เท่านั้น (พบ " + version + ")");
  const width = view.getUint32(6, true), height = view.getUint32(10, true);
  const scale = view.getFloat32(14, true);
  const textureCount = view.getUint32(16, true), pathLength = view.getUint32(20, true);
  if (textureCount > 10000 || pathLength < 1 || pathLength > 1024) throw new Error("จำนวน texture หรือความยาว path ผิดปกติ");
  let offset = 24;
  if (offset + textureCount * pathLength + 4 > bytes.length) throw new Error("รายการ texture ใน GND ไม่ครบ");
  const textures = [];
  for (let i = 0; i < textureCount; i++, offset += pathLength) textures.push(readCString(bytes, offset, pathLength));
  const lightmapCount = view.getUint32(offset, true); offset += 4;
  if (lightmapCount > 100000 || offset + lightmapCount * 268 + 4 > bytes.length) throw new Error("Lightmap slice count ไม่สมเหตุสมผล");
  offset += lightmapCount * 268;
  const surfaceCount = view.getUint32(offset, true); offset += 4;
  if (surfaceCount > 5_000_000 || offset + surfaceCount * 56 > bytes.length) throw new Error("Surface count ไม่สมเหตุสมผล");
  const surfacesOffset = offset; offset += surfaceCount * 56;
  checkedDimensions(width, height, bytes.length, 28, offset);
  let validTop = 0, validNorth = 0, validEast = 0, minHeight = Infinity, maxHeight = -Infinity;
  for (let i = 0; i < width * height; i++) {
    const p = offset + i * 28;
    for (let c = 0; c < 4; c++) {
      const h = view.getFloat32(p + c * 4, true);
      if (!Number.isFinite(h)) throw new Error("พบค่าความสูง GND ที่ไม่ใช่ตัวเลข");
      minHeight = Math.min(minHeight, h); maxHeight = Math.max(maxHeight, h);
    }
    const top = view.getInt32(p + 16, true), north = view.getInt32(p + 20, true), east = view.getInt32(p + 24, true);
    if (top >= 0 && top < surfaceCount) validTop++;
    if (north >= 0 && north < surfaceCount) validNorth++;
    if (east >= 0 && east < surfaceCount) validEast++;
  }
  const surfaceTextureIds = [];
  for (let i = 0; i < surfaceCount; i++) surfaceTextureIds.push(view.getInt16(surfacesOffset + i * 56 + 32, true));
  return { format: "GND", version, width, height, scale, textureCount, textures, lightmapCount, surfaceCount, cubeCount: width * height, validTop, validNorth, validEast, minHeight, maxHeight, surfaceTextureIds };
}

export function decodeRsw(input) {
  const r = reader(input), { bytes, view } = r;
  if (bytes.length < 6 || r.text(0, 4) !== "GRSW") throw new Error("ไม่พบ RSW header GRSW");
  const major = bytes[4], minor = bytes[5], version = major + "." + minor;
  if (major !== 1 && major !== 2) throw new Error("ยังไม่รองรับ RSW version " + version);
  const result = { format: "RSW", version, byteLength: bytes.length };
  if (major === 2 && minor >= 1 || major === 1 && minor >= 9) {
    if (bytes.length < 86) throw new Error("RSW header ไม่ครบ");
    result.water = { level: view.getFloat32(6, true), type: view.getInt32(10, true), waveHeight: view.getFloat32(14, true), waveSpeed: view.getFloat32(18, true), wavePitch: view.getFloat32(22, true), cycle: view.getInt32(26, true) };
    result.light = { longitude: view.getUint32(30, true), latitude: view.getUint32(34, true), diffuse: [view.getFloat32(38, true), view.getFloat32(42, true), view.getFloat32(46, true)], ambient: [view.getFloat32(50, true), view.getFloat32(54, true), view.getFloat32(58, true)], shadowAlpha: view.getFloat32(62, true) };
    result.sceneObjectCount = view.getUint32(82, true);
    if (result.sceneObjectCount > 1_000_000) throw new Error("จำนวนวัตถุ RSW มากเกินขอบเขตความปลอดภัย");
    result.sceneDataOffset = 86;
    result.sceneDataAvailable = bytes.length - 86;
  } else {
    result.note = "RSW รุ่นเก่า: อ่านได้เฉพาะ header เบื้องต้น ยังไม่ถอด scene objects";
  }
  return result;
}

export function renderGatPreview(host, gat) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 512 / gat.width, 512 / gat.height);
  canvas.width = Math.max(1, Math.floor(gat.width * scale));
  canvas.height = Math.max(1, Math.floor(gat.height * scale));
  const ctx = canvas.getContext("2d", { alpha: false });
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const sx = Math.min(gat.width - 1, Math.floor(x / scale)), sy = gat.height - 1 - Math.min(gat.height - 1, Math.floor(y / scale));
    const raw = gat.tiles[sy * gat.width + sx], water = gat.version === "1.3" && Boolean(raw & 0x80000000), type = raw & 0x7fffffff;
    const color = water ? [35, 111, 173] : type === 0 ? [91, 139, 89] : type === 1 ? [164, 75, 67] : type === 5 ? [197, 137, 67] : [116, 119, 128];
    const p = (y * canvas.width + x) * 4; image.data[p] = color[0]; image.data[p + 1] = color[1]; image.data[p + 2] = color[2]; image.data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  canvas.title = "GAT navigation preview · green walkable, red blocked, amber cliff, blue water";
  host.replaceChildren(canvas);
}
