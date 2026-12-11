import test from "node:test";
import assert from "node:assert/strict";
import { inspectGrfHeader, checkTigrisGrfArchives } from "../server/robrowser-grf-check.js";

function header(version = 0x200) {
  const out = Buffer.alloc(46);
  Buffer.from("Master of Magic", "ascii").copy(out, 0);
  out.writeUInt32LE(version, 42);
  return out;
}

test("recognizes supported GRF 0x200 and 0x300 headers", () => {
  assert.equal(inspectGrfHeader(header(0x200)).compatible, true);
  assert.equal(inspectGrfHeader(header(0x300)).compatible, true);
});

test("does not claim support for unknown versions or invalid signatures", () => {
  assert.equal(inspectGrfHeader(header(0x100)).reason, "unsupported_version");
  assert.equal(inspectGrfHeader(Buffer.alloc(46)).reason, "invalid_signature");
  assert.equal(inspectGrfHeader(Buffer.alloc(20)).reason, "header_too_small");
});

test("checks only 46 bytes for the two expected Tigris objects", async () => {
  const calls = [];
  const tigris = {
    async listObjects() {
      return { bucket: "ro-game-assets", objects: [
        { key: "data.grf", size: 3800000000, etag: "a" },
        { key: "official_data.grf", size: 900000000, etag: "b" }
      ] };
    },
    async getObjectRange(args) {
      calls.push(args);
      return { body: header(args.key === "data.grf" ? 0x200 : 0x300) };
    }
  };
  const result = await checkTigrisGrfArchives(tigris);
  assert.equal(result.allHeaderCompatible, true);
  assert.equal(result.encryptionVerified, false);
  assert.deepEqual(calls, [
    { key: "data.grf", start: 0, end: 45 },
    { key: "official_data.grf", start: 0, end: 45 }
  ]);
});
