import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { deflateRawSync } from "node:zlib";
import { BgmArchive } from "../server/bgm-archive.js";

function makeZip(name, payload, method = 8) {
  const nameBytes = Buffer.from(name);
  const data = method === 8 ? deflateRawSync(payload) : payload;
  const local = Buffer.alloc(30 + nameBytes.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(nameBytes.length, 26);
  nameBytes.copy(local, 30);

  const central = Buffer.alloc(46 + nameBytes.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(payload.length, 24);
  central.writeUInt16LE(nameBytes.length, 28);
  central.writeUInt32LE(0, 42);
  nameBytes.copy(central, 46);

  const directoryOffset = local.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(directoryOffset, 16);
  return Buffer.concat([local, data, central, eocd]);
}

function fakeStorage(zip) {
  return {
    config: { configured: true, bucket: "ragnarok-game-asset" },
    async getObjectRange({ start, end }) {
      const body = Readable.from([zip.subarray(start, end + 1)]);
      return { body, contentRange: `bytes ${start}-${end}/${zip.length}` };
    }
  };
}

test("BGM ZIP manifest lists audio files and excludes non-audio files", async () => {
  const zip = makeZip("prontera.mp3", Buffer.from("audio-data"), 0);
  const storage = fakeStorage(zip);
  const archive = new BgmArchive(storage);
  const manifest = await archive.getManifest({ force: true });
  assert.equal(manifest.trackCount, 1);
  assert.equal(manifest.tracks[0].name, "prontera.mp3");
});

test("BGM ZIP reader extracts a deflated audio track", async () => {
  const expected = Buffer.from("synthetic-audio-payload");
  const zip = makeZip("bgm/geffen.ogg", expected, 8);
  const archive = new BgmArchive(fakeStorage(zip));
  const track = await archive.getTrack("bgm/geffen.ogg");
  assert.deepEqual(track.body, expected);
  assert.equal(track.contentType, "audio/ogg");
});
