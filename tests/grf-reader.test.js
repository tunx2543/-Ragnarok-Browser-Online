import test from "node:test";
import assert from "node:assert/strict";
import { extractGrfEntry } from "../client/src/grf-reader.js";

async function makeGrfFixture(payload) {
  const compressed = await new Response(
    new Blob([payload]).stream().pipeThrough(new CompressionStream("deflate"))
  ).arrayBuffer();
  const packed = new Uint8Array(compressed);
  const alignedSize = Math.ceil(packed.length / 8) * 8;
  const aligned = new Uint8Array(alignedSize);
  aligned.set(packed);
  const header = new Uint8Array(46);
  return {
    file: new Blob([header, aligned]),
    entry: {
      flags: 0x01,
      packedSize: packed.length,
      alignedSize,
      realSize: payload.length,
      dataOffset: 0n
    }
  };
}

test("extracts a zlib entry from its aligned GRF data block", async () => {
  const payload = new TextEncoder().encode("Ragnarok original asset extraction test");
  const fixture = await makeGrfFixture(payload);
  const output = await extractGrfEntry(fixture.file, fixture.entry);
  assert.deepEqual(new Uint8Array(output), payload);
});

test("rejects a GRF entry whose aligned block exceeds the archive", async () => {
  const fixture = await makeGrfFixture(new Uint8Array([1, 2, 3]));
  await assert.rejects(
    extractGrfEntry(fixture.file, { ...fixture.entry, alignedSize: fixture.entry.alignedSize + 8 }),
    /อยู่นอก GRF/
  );
});

test("rejects directory records instead of treating them as file data", async () => {
  const fixture = await makeGrfFixture(new Uint8Array([1, 2, 3]));
  await assert.rejects(
    extractGrfEntry(fixture.file, { ...fixture.entry, flags: 0 }),
    /ไม่ใช่ไฟล์ข้อมูล/
  );
});

test("detects decompressed size mismatches", async () => {
  const fixture = await makeGrfFixture(new Uint8Array([1, 2, 3, 4]));
  await assert.rejects(
    extractGrfEntry(fixture.file, { ...fixture.entry, realSize: 99 }),
    /ขนาดหลังคลายบีบอัดไม่ตรงกัน/
  );
});
