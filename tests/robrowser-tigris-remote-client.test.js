import test from "node:test";
import assert from "node:assert/strict";
import { normalizeRemoteAssetPath } from "../server/robrowser-tigris-remote-client.js";

test("normalizes safe roBrowser GRF asset paths", () => {
  assert.equal(normalizeRemoteAssetPath("/DATA\\Texture\\A.SPR"), "data/texture/a.spr");
});

test("rejects traversal and control characters in asset paths", () => {
  assert.equal(normalizeRemoteAssetPath("../private.grf"), null);
  assert.equal(normalizeRemoteAssetPath("data/../private.grf"), null);
  assert.equal(normalizeRemoteAssetPath("data/\u0000secret.spr"), null);
});
