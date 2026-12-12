import test from "node:test";
import assert from "node:assert/strict";
import { parseRathenaProxyPath } from "../server/robrowser-ws-proxy.js";

test("accepts only the three rAthena TCP service ports", () => {
  assert.equal(parseRathenaProxyPath("/ws/127.0.0.1:6900"), 6900);
  assert.equal(parseRathenaProxyPath("/ws/game.example:6121/"), 6121);
  assert.equal(parseRathenaProxyPath("/ws/game.example:5121"), 5121);
});

test("rejects arbitrary ports and malformed proxy paths", () => {
  assert.equal(parseRathenaProxyPath("/ws/127.0.0.1:3306"), null);
  assert.equal(parseRathenaProxyPath("/ws/127.0.0.1:22"), null);
  assert.equal(parseRathenaProxyPath("/ws/127.0.0.1"), null);
  assert.equal(parseRathenaProxyPath("/api/health"), null);
});
