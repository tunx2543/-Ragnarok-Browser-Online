import test from "node:test";
import assert from "node:assert/strict";
import { makeArchiveCacheKey } from "../client/src/grf-cache.js";

test("archive cache key is stable for the same file metadata and header", async () => {
  const header = new Uint8Array(46);
  header.set(new TextEncoder().encode("Master of Magic"));
  const file = new Blob([header]);
  Object.defineProperties(file, {
    name: { value: "data.grf" },
    lastModified: { value: 1234 }
  });
  const first = await makeArchiveCacheKey(file);
  const second = await makeArchiveCacheKey(file);
  assert.equal(first, second);
  assert.match(first, /^data\.grf:46:1234:/);
});

test("archive cache key changes when the GRF header changes", async () => {
  const firstHeader = new Uint8Array(46);
  const secondHeader = new Uint8Array(46);
  secondHeader[42] = 3;
  const makeFile = header => {
    const file = new Blob([header]);
    Object.defineProperties(file, {
      name: { value: "official_data.grf" },
      lastModified: { value: 55 }
    });
    return file;
  };
  assert.notEqual(await makeArchiveCacheKey(makeFile(firstHeader)), await makeArchiveCacheKey(makeFile(secondHeader)));
});
