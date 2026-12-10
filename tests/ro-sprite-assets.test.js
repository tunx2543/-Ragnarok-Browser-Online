import test from "node:test";
import assert from "node:assert/strict";
import { decodeAct, decodeSpr, resolveActSpriteIndex, sprFrameToRgba } from "../client/src/ro-sprite-assets.js";

function makeSpr21() {
  // SPR 2.1: 1 indexed RLE sprite (2x2) + 1 RGBA sprite (1x1) + 1024-byte palette
  const rle = [0, 2, 1, 2]; // 2 transparent zeros, then palette index 1 and 2
  const bytes = new Uint8Array(8 + (4 + 2 + rle.length) + (4 + 4) + 1024);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x53; bytes[1] = 0x50; // "SP"
  bytes[2] = 1; bytes[3] = 2; // v2.1
  view.setUint16(4, 1, true); // indexedCount = 1
  view.setUint16(6, 1, true); // trueColorCount = 1
  let pos = 8;
  view.setUint16(pos, 2, true); view.setUint16(pos + 2, 2, true); pos += 4;
  view.setUint16(pos, rle.length, true); pos += 2;
  bytes.set(rle, pos); pos += rle.length;
  // RGBA 1x1 (ABGR)
  view.setUint16(pos, 1, true); view.setUint16(pos + 2, 1, true); pos += 4;
  bytes.set([255, 10, 20, 30], pos); pos += 4; // A=255, B=10, G=20, R=30
  // Palette entry 1 = red, entry 2 = green
  const palStart = bytes.length - 1024;
  bytes[palStart + 4] = 255; bytes[palStart + 5] = 0; bytes[palStart + 6] = 0;
  bytes[palStart + 8] = 0; bytes[palStart + 9] = 255; bytes[palStart + 10] = 0;
  return bytes;
}

function makeAct25() {
  // ACT 2.5 with 1 action, 1 frame, 2 layers (1 indexed, 1 RGBA imageType=1)
  const layerSize = 44;
  const frameSize = 32 + 4 + 2 * layerSize + 4 + 4;
  const bytes = new Uint8Array(16 + 4 + frameSize + 4 + 4);
  const view = new DataView(bytes.buffer);
  bytes[0] = 0x41; bytes[1] = 0x43; // "AC"
  bytes[2] = 5; bytes[3] = 2; // 0x0205
  view.setUint16(4, 1, true); // 1 action
  let pos = 16;
  view.setUint32(pos, 1, true); pos += 4; // 1 frame
  pos += 32; // range1, range2
  view.setUint32(pos, 2, true); pos += 4; // 2 layers
  // Layer 0: indexed sprite 0
  view.setInt32(pos, -4, true); view.setInt32(pos + 4, -8, true); view.setInt32(pos + 8, 0, true);
  bytes.set([255, 255, 255, 255], pos + 16);
  view.setFloat32(pos + 20, 1, true); view.setFloat32(pos + 24, 1, true);
  view.setInt32(pos + 32, 0, true); // imageType = 0
  pos += layerSize;
  // Layer 1: RGBA sprite 0 (imageType = 1)
  view.setInt32(pos + 8, 0, true);
  bytes.set([255, 255, 255, 255], pos + 16);
  view.setFloat32(pos + 20, 1, true); view.setFloat32(pos + 24, 1, true);
  view.setInt32(pos + 32, 1, true); // imageType = 1
  pos += layerSize;
  view.setInt32(pos, -1, true); pos += 4; // eventId
  view.setInt32(pos, 0, true); pos += 4; // 0 anchors
  view.setInt32(pos, 0, true); pos += 4; // 0 events
  view.setFloat32(pos, 4, true); // interval
  return bytes;
}

test("SPR 2.1 decodes RLE indexed pixels, palette transparency, and RGBA frames", () => {
  const spr = decodeSpr(makeSpr21());
  assert.equal(spr.indexedCount, 1);
  assert.equal(spr.trueColorCount, 1);
  const frame0 = sprFrameToRgba(spr, 0);
  assert.deepEqual(Array.from(frame0.data), [
    0, 0, 0, 0,
    0, 0, 0, 0,
    255, 0, 0, 255,
    0, 255, 0, 255
  ]);
  const frame1 = sprFrameToRgba(spr, 1);
  assert.deepEqual(Array.from(frame1.data), [30, 20, 10, 255]);
});

test("ACT 2.5 decodes layers and resolves imageType=1 to RGBA sprite index", () => {
  const spr = decodeSpr(makeSpr21());
  const act = decodeAct(makeAct25());
  assert.equal(act.actions.length, 1);
  assert.equal(act.actions[0].interval, 4);
  const layers = act.actions[0].frames[0].layers;
  assert.equal(resolveActSpriteIndex(spr, layers[0]), 0);
  assert.equal(resolveActSpriteIndex(spr, layers[1]), 1);
});
