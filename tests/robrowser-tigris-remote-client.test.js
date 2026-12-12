import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import {
  normalizeRemoteAssetPath,
  handleTigrisGrfAssetRequest
} from "../server/robrowser-tigris-remote-client.js";

function request(method, body = "") {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  req.method = method;
  return req;
}

function response() {
  return {
    status: 0,
    headers: {},
    body: null,
    writeHead(status, headers = {}) { this.status = status; this.headers = headers; },
    end(body) { this.body = body; }
  };
}

test("normalizes safe roBrowser GRF asset paths", () => {
  assert.equal(normalizeRemoteAssetPath("/DATA\\Texture\\A.SPR"), "data/texture/a.spr");
});

test("rejects traversal and control characters in asset paths", () => {
  assert.equal(normalizeRemoteAssetPath("../private.grf"), null);
  assert.equal(normalizeRemoteAssetPath("data/../private.grf"), null);
  assert.equal(normalizeRemoteAssetPath("data/\u0000secret.spr"), null);
});

test("implements roBrowser remote-client filter POST", async () => {
  const res = response();
  const remote = { searchFiles: async expression => {
    assert.equal(expression, "^data/.*\\.spr$");
    return ["data/sprite/a.spr", "data/sprite/b.spr"];
  }};
  const body = "filter=" + encodeURIComponent("^data/.*\\.spr$");
  assert.equal(await handleTigrisGrfAssetRequest(request("POST", body), res, new URL("https://game.test/"), remote), true);
  assert.equal(res.status, 200);
  assert.equal(res.body, "data/sprite/a.spr\\ndata/sprite/b.spr");
});

test("implements roBrowser remote-client batch POST", async () => {
  const res = response();
  const remote = { getAsset: async path => path.endsWith("a.spr") ? Buffer.from("sprite") : null };
  const body = JSON.stringify({ files: ["data/sprite/a.spr", "data/sprite/missing.spr"] });
  assert.equal(await handleTigrisGrfAssetRequest(request("POST", body), res, new URL("https://game.test/batch"), remote), true);
  assert.deepEqual(JSON.parse(res.body), { "data/sprite/a.spr": Buffer.from("sprite").toString("base64") });
});

test("serves individual GRF assets", async () => {
  const res = response();
  const remote = { getAsset: async () => Buffer.from("map-data") };
  assert.equal(await handleTigrisGrfAssetRequest(request("GET"), res, new URL("https://game.test/data/maps/prt_fild08.gat"), remote), true);
  assert.equal(res.status, 200);
  assert.equal(res.headers["content-type"], "application/octet-stream");
  assert.equal(res.body.toString(), "map-data");
});
