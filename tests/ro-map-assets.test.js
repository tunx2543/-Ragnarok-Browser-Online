import test from "node:test";
import assert from "node:assert/strict";
import { decodeBmp, decodeGat, decodeGnd, decodeRsw, decodeTga, isGatTileWalkable, sampleGatHeight } from "../client/src/ro-map-assets.js";

const putText = (bytes, offset, value, length) => {
  for (let i = 0; i < Math.min(value.length, length); i++) bytes[offset + i] = value.charCodeAt(i);
};
const putU32 = (view, offset, value) => view.setUint32(offset, value, true);
const putI32 = (view, offset, value) => view.setInt32(offset, value, true);
const putF32 = (view, offset, value) => view.setFloat32(offset, value, true);

function makeGat13() {
  const bytes = new Uint8Array(14 + 4 * 20);
  putText(bytes, 0, "GRAT", 4);
  bytes[4] = 1;
  bytes[5] = 3;
  const view = new DataView(bytes.buffer);
  putU32(view, 6, 2);
  putU32(view, 10, 2);
  [0, 1, 5, 0x81].forEach((type, i) => {
    for (let corner = 0; corner < 4; corner++) putF32(view, 14 + i * 20 + corner * 4, i + corner / 10);
    putU32(view, 14 + i * 20 + 16, type);
  });
  return bytes;
}

function makeGnd17() {
  // Real GND 1.7 layout:
  // 26-byte header + 16-byte lightmap header + 4-byte surfaceCount + 40-byte surface + 28-byte cube = 114 bytes
  const bytes = new Uint8Array(114);
  putText(bytes, 0, "GRGN", 4);
  bytes[4] = 1;
  bytes[5] = 7;
  const view = new DataView(bytes.buffer);
  putU32(view, 6, 1); // width
  putU32(view, 10, 1); // height
  putF32(view, 14, 10); // scale
  putU32(view, 18, 0); // textureCount
  putU32(view, 22, 80); // pathLength
  // Lightmap header at offset 26
  putU32(view, 26, 0); // lightmapCount
  putI32(view, 30, 8); // gridX
  putI32(view, 34, 8); // gridY
  putI32(view, 38, 1); // gridCells
  // Surface count at offset 42
  putU32(view, 42, 1);
  // Surface 0 at offset 46 (40 bytes)
  [0, 1, 0, 1, 0, 0, 1, 1].forEach((uv, i) => putF32(view, 46 + i * 4, uv));
  view.setInt16(78, 0, true); // textureId
  view.setUint16(80, 0, true); // lightmapId
  bytes.set([255, 255, 255, 255], 82); // BGRA color
  // Cube 0 at offset 86 (28 bytes)
  [1, 2, 3, 4].forEach((height, i) => putF32(view, 86 + i * 4, height));
  putI32(view, 102, 0);
  putI32(view, 106, -1);
  putI32(view, 110, -1);
  return bytes;
}

function makeRsw26(buildNumber) {
  const hasBuild162ModelFlag = buildNumber >= 162;
  const headerOffset = 11; // GRSW/version + uint32 build + uint8 render flag
  const fileTableSize = 160;
  const lightSize = 32;
  const shadowSize = 4;
  const boundsSize = 16;
  const objectBlockSize = 4 + (hasBuild162ModelFlag ? 53 : 52) + 196;
  const bytes = new Uint8Array(headerOffset + fileTableSize + lightSize + shadowSize + boundsSize + 4 + objectBlockSize);
  putText(bytes, 0, "GRSW", 4);
  bytes[4] = 2;
  bytes[5] = 6;
  const view = new DataView(bytes.buffer);
  putU32(view, 6, buildNumber);
  bytes[10] = 1;
  let offset = headerOffset;
  putText(bytes, offset, "prontera.ini", 40); offset += 40;
  putText(bytes, offset, "prontera.gnd", 40); offset += 40;
  putText(bytes, offset, "prontera.gat", 40); offset += 40;
  putText(bytes, offset, "prontera.scr", 40); offset += 40;
  // RSW 2.6 water configuration is stored in GND, so lighting follows the file table.
  putI32(view, offset, 45);
  putI32(view, offset + 4, 45);
  [1, 1, 1].forEach((v, i) => putF32(view, offset + 8 + i * 4, v));
  [0.3, 0.3, 0.3].forEach((v, i) => putF32(view, offset + 20 + i * 4, v));
  offset += lightSize;
  putF32(view, offset, 0.5); offset += shadowSize;
  [-500, 500, -500, 500].forEach((v, i) => putI32(view, offset + i * 4, v));
  offset += boundsSize;
  putU32(view, offset, 1); offset += 4;
  putU32(view, offset, 1); offset += 4;
  putText(bytes, offset, "tree_instance", 40);
  putI32(view, offset + 40, 2);
  putF32(view, offset + 44, 100);
  putI32(view, offset + 48, 0);
  if (hasBuild162ModelFlag) bytes[offset + 52] = 7;
  offset += hasBuild162ModelFlag ? 53 : 52;
  putText(bytes, offset, "prontera_tree.rsm", 80);
  putText(bytes, offset + 80, "root", 80);
  [10, 20, 30].forEach((v, i) => putF32(view, offset + 160 + i * 4, v));
  [0, 0, 0].forEach((v, i) => putF32(view, offset + 172 + i * 4, v));
  [1, 1, 1].forEach((v, i) => putF32(view, offset + 184 + i * 4, v));
  return bytes;
}

function makeRsw21() {
  // Real RSW 2.1 layout:
  // 6 (GRSW + ver) + 160 (ini/gnd/gat/scr) + 24 (water) + 36 (light) + 16 (bounds) + 4 (objCount) + 4 (type) + 248 (model) = 498 bytes
  const bytes = new Uint8Array(498);
  putText(bytes, 0, "GRSW", 4);
  bytes[4] = 2;
  bytes[5] = 1;
  const view = new DataView(bytes.buffer);
  putText(bytes, 6, "prontera.ini", 40);
  putText(bytes, 46, "prontera.gnd", 40);
  putText(bytes, 86, "prontera.gat", 40);
  putText(bytes, 126, "prontera.scr", 40);
  // Water at 166 (24 bytes)
  putF32(view, 166, 0);
  putF32(view, 174, 1);
  putF32(view, 178, 2);
  putF32(view, 182, 50);
  // Light at 190 (36 bytes)
  putI32(view, 190, 45);
  putI32(view, 194, 45);
  [1, 1, 1].forEach((v, i) => putF32(view, 198 + i * 4, v));
  [0.3, 0.3, 0.3].forEach((v, i) => putF32(view, 210 + i * 4, v));
  putF32(view, 222, 0.5);
  // Bounds at 226 (16 bytes)
  putI32(view, 226, -500);
  putI32(view, 230, 500);
  putI32(view, 234, -500);
  putI32(view, 238, 500);
  // Object count at 242
  putU32(view, 242, 1);
  // Object 0 type = 1 at 246
  putU32(view, 246, 1);
  const object = 250;
  putText(bytes, object, "tree_instance", 40);
  putF32(view, object + 44, 100);
  putText(bytes, object + 52, "prontera_tree.rsm", 80);
  putF32(view, object + 212, 10);
  putF32(view, object + 216, 20);
  putF32(view, object + 220, 30);
  putF32(view, object + 236, 1);
  putF32(view, object + 240, 1);
  putF32(view, object + 244, 1);
  return bytes;
}

test("GAT 1.3 reads walkable, blocked, cliff and water tiles", () => {
  const map = decodeGat(makeGat13());
  assert.equal(map.version, "1.3");
  assert.deepEqual(map.counts, { walkable: 1, blocked: 1, cliff: 1, water: 1, other: 0 });
});

test("GND 1.7 reads cube heights, surface UVs, colors and texture references", () => {
  const map = decodeGnd(makeGnd17());
  assert.equal(map.cubeCount, 1);
  assert.equal(map.validTop, 1);
  assert.equal(map.surfaceTextureIds[0], 0);
  assert.deepEqual(Array.from(map.surfaceUvs), [0, 1, 0, 1, 0, 0, 1, 1]);
  assert.deepEqual(Array.from(map.cubeHeights), [1, 2, 3, 4]);
  assert.equal(map.northSurfaceIds[0], -1);
  assert.equal(map.surfaceVertexColors[0], 255);
});

test("RSW 2.1 reads header map links, animated model name and world position", () => {
  const map = decodeRsw(makeRsw21());
  assert.equal(map.files.gnd, "prontera.gnd");
  assert.equal(map.files.gat, "prontera.gat");
  assert.equal(map.objectCounts.model, 1);
  assert.equal(map.objects[0].model, "prontera_tree.rsm");
  assert.deepEqual(map.objects[0].position, [10, 20, 30]);
});

test("RSW 2.6 build 161 reads the header without legacy water fields", () => {
  const map = decodeRsw(makeRsw26(161));
  assert.equal(map.version, "2.6");
  assert.equal(map.buildNumber, 161);
  assert.equal(map.unknownRenderFlag, 1);
  assert.equal(map.water.level, 0);
  assert.equal(map.files.gnd, "prontera.gnd");
  assert.equal(map.objects[0].model, "prontera_tree.rsm");
  assert.equal(map.objects[0].position[2], 30);
  assert.equal(map.objects[0].modelFlags, 0);
});

test("RSW 2.6 build 162 reads the extra animated-model flag byte", () => {
  const map = decodeRsw(makeRsw26(162));
  assert.equal(map.buildNumber, 162);
  assert.equal(map.objects[0].modelFlags, 7);
  assert.equal(map.objects[0].model, "prontera_tree.rsm");
  assert.equal(map.objects[0].node, "root");
});

test("TGA 24-bit true-color decoder converts BGR pixels to RGBA", () => {
  const bytes = new Uint8Array(18 + 6);
  bytes[2] = 2;
  bytes[12] = 2;
  bytes[14] = 1;
  bytes[16] = 24;
  bytes.set([0, 0, 255, 0, 255, 0], 18);
  const image = decodeTga(bytes);
  assert.equal(image.width, 2);
  assert.equal(image.height, 1);
  assert.deepEqual(Array.from(image.data), [255, 0, 0, 255, 0, 255, 0, 255]);
});

test("TGA RLE decoder respects top-origin image rows", () => {
  const bytes = new Uint8Array(18 + 4);
  bytes[2] = 10;
  bytes[12] = 1;
  bytes[14] = 1;
  bytes[16] = 24;
  bytes[17] = 0x20;
  bytes.set([0x80, 0, 0, 255], 18);
  const image = decodeTga(bytes);
  assert.deepEqual(Array.from(image.data), [255, 0, 0, 255]);
});

test("BMP 24-bit decoder applies RO magenta color-key transparency", () => {
  const bytes = new Uint8Array(54 + 8); // 2x1 24-bit BMP (row stride padded to 8 bytes)
  bytes[0] = 0x42;
  bytes[1] = 0x4d;
  const view = new DataView(bytes.buffer);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, 2, true);
  view.setInt32(22, -1, true); // top-down
  view.setUint16(28, 24, true);
  // Pixel 0: magenta (B=255, G=0, R=255) -> transparent
  // Pixel 1: green (B=0, G=200, R=10) -> opaque
  bytes.set([255, 0, 255, 0, 200, 10], 54);
  const img = decodeBmp(bytes);
  assert.deepEqual(Array.from(img.data), [255, 0, 255, 0, 10, 200, 0, 255]);
});

test("map parsers reject unrelated or truncated data", () => {
  assert.throws(() => decodeGat(new Uint8Array(16)), /GAT header/);
  assert.throws(() => decodeGnd(new Uint8Array(24)), /GND header/);
  assert.throws(() => decodeRsw(new Uint8Array(8)), /RSW header/);
});

test("GAT movement only accepts walkable ground and rejects cliff/water tiles", () => {
  assert.equal(isGatTileWalkable(0, "1.2"), true);
  assert.equal(isGatTileWalkable(1, "1.2"), false);
  assert.equal(isGatTileWalkable(2, "1.2"), false);
  assert.equal(isGatTileWalkable(3, "1.2"), false);
  assert.equal(isGatTileWalkable(0x80, "1.3"), false);
  assert.equal(isGatTileWalkable(0x81, "1.3"), false);
});

test("samples actor ground height across a sloped GAT cell", () => {
  const gat = { width: 1, height: 1, heights: new Float32Array([0, 10, 20, 30]) };
  assert.equal(sampleGatHeight(gat, 0, 0), 0);
  assert.equal(sampleGatHeight(gat, 1, 0), 10);
  assert.equal(sampleGatHeight(gat, 0, 1), 20);
  assert.equal(sampleGatHeight(gat, 1, 1), 30);
  assert.equal(sampleGatHeight(gat, 0.5, 0.5), 15);
});
