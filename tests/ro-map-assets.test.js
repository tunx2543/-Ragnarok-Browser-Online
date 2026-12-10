import test from "node:test";
import assert from "node:assert/strict";
import { decodeGat, decodeGnd, decodeRsw, decodeTga } from "../client/src/ro-map-assets.js";

const putText = (bytes, offset, value, length) => {
  for (let i = 0; i < Math.min(value.length, length); i++) bytes[offset + i] = value.charCodeAt(i);
};
const putU32 = (view, offset, value) => view.setUint32(offset, value, true);
const putF32 = (view, offset, value) => view.setFloat32(offset, value, true);

function makeGat13() {
  const bytes = new Uint8Array(14 + 4 * 20);
  putText(bytes, 0, "GRAT", 4); bytes[4] = 1; bytes[5] = 3;
  const view = new DataView(bytes.buffer);
  putU32(view, 6, 2); putU32(view, 10, 2);
  [0, 1, 5, 0x81].forEach((type, i) => {
    for (let corner = 0; corner < 4; corner++) putF32(view, 14 + i * 20 + corner * 4, i + corner / 10);
    putU32(view, 14 + i * 20 + 16, type);
  });
  return bytes;
}

function makeGnd17() {
  const bytes = new Uint8Array(116);
  putText(bytes, 0, "GRGN", 4); bytes[4] = 1; bytes[5] = 7;
  const view = new DataView(bytes.buffer);
  putU32(view, 6, 1); putU32(view, 10, 1); putF32(view, 14, 10);
  putU32(view, 16, 0); putU32(view, 20, 80);
  putU32(view, 24, 0); // lightmap slices
  putU32(view, 28, 1); // surface count
  [0, 1, 0, 1, 0, 0, 1, 1].forEach((uv, i) => putF32(view, 32 + i * 4, uv));
  view.setInt16(64, 0, true); // surface texture ID
  view.setUint16(68, 0, true); // lightmap slice ID
  for (let i = 0; i < 16; i++) bytes[72 + i] = 255;
  [1, 2, 3, 4].forEach((height, i) => putF32(view, 88 + i * 4, height));
  view.setInt32(104, 0, true); view.setInt32(108, -1, true); view.setInt32(112, -1, true);
  return bytes;
}

function makeRsw21() {
  const bytes = new Uint8Array(86 + 4 + 248);
  putText(bytes, 0, "GRSW", 4); bytes[4] = 2; bytes[5] = 1;
  const view = new DataView(bytes.buffer);
  putF32(view, 6, 0); putU32(view, 82, 1); putU32(view, 86, 1);
  const object = 90;
  putText(bytes, object, "tree_instance", 40);
  putF32(view, object + 44, 100);
  putText(bytes, object + 52, "prontera_tree.rsm", 80);
  putF32(view, object + 212, 10); putF32(view, object + 216, 20); putF32(view, object + 220, 30);
  putF32(view, object + 236, 1); putF32(view, object + 240, 1); putF32(view, object + 244, 1);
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

test("RSW 2.1 reads an animated model name and world position", () => {
  const map = decodeRsw(makeRsw21());
  assert.equal(map.objectCounts.model, 1);
  assert.equal(map.objects[0].model, "prontera_tree.rsm");
  assert.deepEqual(map.objects[0].position, [10, 20, 30]);
});

test("TGA 24-bit true-color decoder converts BGR pixels to RGBA", () => {
  const bytes = new Uint8Array(18 + 6);
  bytes[2] = 2; bytes[12] = 2; bytes[14] = 1; bytes[16] = 24;
  bytes.set([0, 0, 255, 0, 255, 0], 18);
  const image = decodeTga(bytes);
  assert.equal(image.width, 2);
  assert.equal(image.height, 1);
  assert.deepEqual(Array.from(image.data), [255, 0, 0, 255, 0, 255, 0, 255]);
});

test("TGA RLE decoder respects top-origin image rows", () => {
  const bytes = new Uint8Array(18 + 4);
  bytes[2] = 10; bytes[12] = 1; bytes[14] = 1; bytes[16] = 24; bytes[17] = 0x20;
  bytes.set([0x80, 0, 0, 255], 18);
  const image = decodeTga(bytes);
  assert.deepEqual(Array.from(image.data), [255, 0, 0, 255]);
});

test("map parsers reject unrelated or truncated data", () => {
  assert.throws(() => decodeGat(new Uint8Array(16)), /GAT header/);
  assert.throws(() => decodeGnd(new Uint8Array(24)), /GND header/);
  assert.throws(() => decodeRsw(new Uint8Array(8)), /RSW header/);
});
