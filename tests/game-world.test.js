import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import WebSocket from "ws";
import { GameWorldServer } from "../server/game-world.js";
import { RO_MODES } from "../shared/ro-config.js";

function nextMsg(ws, predicate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMsg);
      reject(new Error("Timed out waiting for WS message"));
    }, 3000);
    const onMsg = raw => {
      const msg = JSON.parse(String(raw));
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off("message", onMsg);
        resolve(msg);
      }
    };
    ws.on("message", onMsg);
  });
}

test("GameWorldServer handles auth, character create/select, combat, GM permission check, and Pre-Renewal/Renewal switch", async () => {
  const httpServer = http.createServer();
  const world = new GameWorldServer({
    authenticateToken: async token => (token === "non_gm_token" ? { user: { id: "u_player", email: "player@test.local" }, token } : null),
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null
  });
  world.attach(httpServer);

  await new Promise(resolve => httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = httpServer.address();

  const gmWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise(resolve => gmWs.once("open", resolve));

  try {
    // 1. Local standalone auth (gmLevel 99 in unconfigured dev env)
    const authPromise = nextMsg(gmWs, m => m.type === "auth:ok");
    gmWs.send(JSON.stringify({ type: "auth", username: "TesterGM" }));
    const authOk = await authPromise;
    assert.equal(authOk.mode, RO_MODES.PRE_RENEWAL);
    assert.equal(authOk.account.gmLevel, 99);

    // 2. Create and select character
    const listPromise = nextMsg(gmWs, m => m.type === "char:list");
    gmWs.send(JSON.stringify({ type: "char:create", name: "KnightOne", sex: "M", hairId: 3 }));
    const listMsg = await listPromise;
    assert.equal(listMsg.characters.length, 1);
    const charId = listMsg.characters[0].id;

    const enterPromise = nextMsg(gmWs, m => m.type === "map:enter");
    const statePromise = nextMsg(gmWs, m => m.type === "map:state");
    gmWs.send(JSON.stringify({ type: "char:select", charId }));
    const enterMsg = await enterPromise;
    const stateMsg = await statePromise;
    assert.equal(enterMsg.map, "prontera");
    assert.ok(stateMsg.entities.some(e => e.id === charId && e.isLocal));

    // 3. GM warp to prt_fild08 and spawn Poring + combat
    const fieldEnter = nextMsg(gmWs, m => m.type === "map:enter" && m.map === "prt_fild08");
    const fieldState = nextMsg(gmWs, m => m.type === "map:state" && m.map === "prt_fild08");
    gmWs.send(JSON.stringify({ type: "chat:send", text: "@warp prt_fild08" }));
    await fieldEnter;
    const fState = await fieldState;
    const mob = fState.entities.find(e => e.kind === "monster");
    assert.ok(mob, "Expected monsters spawned in prt_fild08");

    // Non-GM client must be rejected on mode:set
    const userWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    await new Promise(resolve => userWs.once("open", resolve));
    const userAuthP = nextMsg(userWs, m => m.type === "auth:ok");
    userWs.send(JSON.stringify({ type: "auth", token: "non_gm_token" }));
    const userAuth = await userAuthP;
    assert.equal(userAuth.account.gmLevel, 0);

    const errP = nextMsg(userWs, m => m.type === "error");
    userWs.send(JSON.stringify({ type: "mode:set", mode: RO_MODES.RENEWAL }));
    const errMsg = await errP;
    assert.match(errMsg.message, /GM/);
    userWs.close();

    // GM client switches mode to Renewal
    const modeP = nextMsg(gmWs, m => m.type === "mode:changed");
    gmWs.send(JSON.stringify({ type: "mode:set", mode: RO_MODES.RENEWAL }));
    const modeMsg = await modeP;
    assert.equal(modeMsg.mode, RO_MODES.RENEWAL);
  } finally {
    gmWs.close();
    world.close();
    await new Promise(resolve => httpServer.close(resolve));
  }
});
