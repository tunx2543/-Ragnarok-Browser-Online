import test from "node:test";
import assert from "node:assert/strict";
import { decodeGrfEntryPayload } from "../client/src/grf-crypto.js";

function fixture(length) {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = (i * 37 + 11) & 0xff;
  return bytes;
}

test("GRF header-DES transform is reversible for complete 8-byte blocks", () => {
  const original = fixture(160);
  const once = decodeGrfEntryPayload(original, 0x05, 120);
  const twice = decodeGrfEntryPayload(once, 0x05, 120);
  assert.deepEqual(twice, original);
  assert.deepEqual(original, fixture(160), "decoder must not mutate caller input");
});

test("GRF MIXCRYPT transform is deterministic and preserves source bytes", () => {
  const original = fixture(4096);
  const first = decodeGrfEntryPayload(original, 0x03, 3071);
  const second = decodeGrfEntryPayload(original, 0x03, 3071);
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, original);
  assert.deepEqual(original, fixture(4096), "decoder must not mutate caller input");
});

test("plain GRF entries pass through unchanged", () => {
  const original = fixture(37);
  assert.deepEqual(decodeGrfEntryPayload(original, 0x01, original.length), original);
});
