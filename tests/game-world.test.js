import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import WebSocket from "ws";
import { GameWorldServer } from "../server/game-world.js";
import { RO_MODES } from "../shared/ro-config.js";

function fullWalkability(width, height) {
  const bytes = Buffer.alloc(Math.ceil(width * height / 8), 0xff);
  return bytes.toString("base64");
}

function nextMsg(ws, predicate, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off("message", onMsg);
      reject(new Error("Timed out waiting for WS message"));
    }, timeoutMs);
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

test("GameWorldServer assigns gmLevel 0 to regular local players, enforces production auth, supports job selection, turn, combat, and honest char:save", async () => {
  const httpServer = http.createServer();
  const world = new GameWorldServer({
    authenticateToken: async token => (token === "non_gm_token" ? { user: { id: "u_player", email: "player@test.local" }, token } : null),
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false,
    allowLocalGm: false
  });
  world.attach(httpServer);

  await new Promise(resolve => httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = httpServer.address();

  const playerWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise(resolve => playerWs.once("open", resolve));

  try {
    // 1. Default non-production local player gets gmLevel 0 (never GM)
    const authPromise = nextMsg(playerWs, m => m.type === "auth:ok");
    playerWs.send(JSON.stringify({ type: "auth", username: "RegularPlayer" }));
    const authOk = await authPromise;
    assert.equal(authOk.mode, RO_MODES.PRE_RENEWAL);
    assert.equal(authOk.account.gmLevel, 0);
    assert.equal(authOk.rathenaConnected, false);
    assert.equal(authOk.persistenceMode, "session-memory");

    // 2. Reject invalid job
    const badJobP = nextMsg(playerWs, m => m.type === "error");
    playerWs.send(JSON.stringify({ type: "char:create", name: "HackerChar", job: "knight" }));
    const badJobErr = await badJobP;
    assert.match(badJobErr.message, /อาชีพ/);

    // 3. Create character with chosen starter job and select it
    const listPromise = nextMsg(playerWs, m => m.type === "char:list");
    playerWs.send(JSON.stringify({ type: "char:create", name: "SwordOne", job: "swordsman", sex: "M", hairId: 3 }));
    const listMsg = await listPromise;
    assert.equal(listMsg.characters.length, 1);
    assert.equal(listMsg.characters[0].job, "swordsman");
    const charId = listMsg.characters[0].id;

    const enterPromise = nextMsg(playerWs, m => m.type === "map:enter");
    const statePromise = nextMsg(playerWs, m => m.type === "map:state");
    playerWs.send(JSON.stringify({ type: "char:select", charId }));
    const enterMsg = await enterPromise;
    const stateMsg = await statePromise;
    assert.equal(enterMsg.map, "prontera");
    assert.ok(stateMsg.entities.some(e => e.id === charId && e.isLocal));

    // 4. Move and turn character direction
    const moveUpsertP = nextMsg(playerWs, m => m.type === "entity:upsert" && m.entity?.id === charId && m.entity?.x > 156);
    playerWs.send(JSON.stringify({ type: "move", x: 158, y: 185 }));
    const moved = await moveUpsertP;
    assert.ok(moved.entity.x > 156);

    const turnUpsertP = nextMsg(playerWs, m => m.type === "entity:upsert" && m.entity?.id === charId && m.entity?.dir === 5);
    playerWs.send(JSON.stringify({ type: "turn", dir: 5 }));
    const turned = await turnUpsertP;
    assert.equal(turned.entity.dir, 5);

    // 5. Regular player cannot @warp or change mode
    const warpErrP = nextMsg(playerWs, m => m.type === "chat:message" && m.channel === "system");
    playerWs.send(JSON.stringify({ type: "chat:send", text: "@warp prt_fild08" }));
    const warpErr = await warpErrP;
    assert.match(warpErr.text, /GM/);

    const modeErrP = nextMsg(playerWs, m => m.type === "error");
    playerWs.send(JSON.stringify({ type: "mode:set", mode: RO_MODES.RENEWAL }));
    const modeErr = await modeErrP;
    assert.match(modeErr.message, /GM/);

    // 6. Save reports honest persistence status when rAthena MySQL is not connected
    const saveP = nextMsg(playerWs, m => m.type === "char:saved");
    playerWs.send(JSON.stringify({ type: "char:save" }));
    const saveMsg = await saveP;
    assert.equal(saveMsg.savedToRathena, false);
    assert.match(saveMsg.message, /บันทึกไม่ได้/);
  } finally {
    playerWs.close();
    world.close();
    await new Promise(resolve => httpServer.close(resolve));
  }
});

test("GameWorldServer rejects local unauthenticated login in production and verifies server-side GM for warp/combat/mode", async () => {
  const prodServer = http.createServer();
  const prodWorld = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: true
  });
  prodWorld.attach(prodServer);
  await new Promise(resolve => prodServer.listen(0, "127.0.0.1", resolve));
  const prodPort = prodServer.address().port;

  const prodWs = new WebSocket(`ws://127.0.0.1:${prodPort}/ws`);
  await new Promise(resolve => prodWs.once("open", resolve));
  try {
    const authErrP = nextMsg(prodWs, m => m.type === "auth:error");
    prodWs.send(JSON.stringify({ type: "auth", username: "LocalBypass" }));
    const authErr = await authErrP;
    assert.match(authErr.message, /Production|Supabase/);
  } finally {
    prodWs.close();
    prodWorld.close();
    await new Promise(resolve => prodServer.close(resolve));
  }

  // Only the explicit GM_EMAILS allowlist grants GM; rAthena group_id alone does not.
  const previousGmEmails = process.env.GM_EMAILS;
  process.env.GM_EMAILS = "gm@test.local";
  const gmHttpServer = http.createServer();
  const gmWorld = new GameWorldServer({
    authenticateToken: async token => {
      if (token === "gm_token") return { user: { id: "u_gm", email: "gm@test.local" }, token };
      if (token === "non_gm_token") return { user: { id: "u_player", email: "player@test.local" }, token };
      return null;
    },
    supabaseRequest: async () => [],
    getProfile: async id => (
      id === "u_gm" ? { rathena_account_id: 2000001 } :
      id === "u_player" ? { rathena_account_id: 2000002 } : null
    ),
    findRathenaAccount: async aid => ([2000001, 2000002].includes(aid) ? { account_id: aid, group_id: 99 } : null),
    isProduction: true
  });
  gmWorld.attach(gmHttpServer);
  await new Promise(resolve => gmHttpServer.listen(0, "127.0.0.1", resolve));
  const { port } = gmHttpServer.address();

  const gmWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const userWs = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await Promise.all([
    new Promise(resolve => gmWs.once("open", resolve)),
    new Promise(resolve => userWs.once("open", resolve))
  ]);

  try {
    const gmAuthP = nextMsg(gmWs, m => m.type === "auth:ok");
    gmWs.send(JSON.stringify({ type: "auth", token: "gm_token" }));
    const gmAuth = await gmAuthP;
    assert.equal(gmAuth.account.gmLevel, 99);

    const userAuthP = nextMsg(userWs, m => m.type === "auth:ok");
    userWs.send(JSON.stringify({ type: "auth", token: "non_gm_token" }));
    const userAuth = await userAuthP;
    assert.equal(userAuth.account.gmLevel, 0);

    const listP = nextMsg(gmWs, m => m.type === "char:list");
    gmWs.send(JSON.stringify({ type: "char:create", name: "KnightGM", job: "swordsman", sex: "M", hairId: 3 }));
    const listMsg = await listP;
    const charId = listMsg.characters[0].id;

    const enterP = nextMsg(gmWs, m => m.type === "map:enter");
    gmWs.send(JSON.stringify({ type: "char:select", charId }));
    await enterP;

    // GM warps to prt_fild08. The server waits for the actual map GAT grid
    // before spawning any monsters, then chooses only walkable cells.
    const fieldEnterP = nextMsg(gmWs, m => m.type === "map:enter" && m.map === "prt_fild08");
    gmWs.send(JSON.stringify({ type: "chat:send", text: "@warp prt_fild08" }));
    await fieldEnterP;
    const fieldStateP = nextMsg(gmWs, m => m.type === "map:state" && m.map === "prt_fild08" && m.entities.some(e => e.kind === "monster"));
    const navReadyP = nextMsg(gmWs, m => m.type === "map:navigation:ready" && m.map === "prt_fild08");
    gmWs.send(JSON.stringify({
      type: "map:navigation",
      map: "prt_fild08",
      width: 400,
      height: 400,
      walkable: fullWalkability(400, 400)
    }));
    const navReady = await navReadyP;
    assert.ok(navReady.spawned > 0, "Configured field spawns should be placed after GAT is registered");
    const fState = await fieldStateP;
    const mob = fState.entities.find(e => e.kind === "monster");
    assert.ok(mob, "Expected monsters spawned in prt_fild08");

    // Wait past 250ms chat cooldown before next GM chat command
    await new Promise(resolve => setTimeout(resolve, 300));
    const spawnP = nextMsg(gmWs, m => m.type === "entity:upsert" && m.entity?.kind === "monster" && m.entity?.name === "Poring");
    gmWs.send(JSON.stringify({ type: "chat:send", text: "@spawn poring 1" }));
    const spawned = await spawnP;

    const hitP = nextMsg(
      gmWs,
      m => m.type === "combat:event" && m.kind === "damage" && m.sourceId === charId && m.targetId === spawned.entity.id,
      5000
    );
    gmWs.send(JSON.stringify({ type: "attack", targetId: spawned.entity.id }));
    const hitMsg = await hitP;
    assert.equal(hitMsg.targetId, spawned.entity.id);
    assert.ok(typeof hitMsg.damage === "number" && hitMsg.damage > 0);

    // Non-GM rejected on mode:set, GM allowed
    const errP = nextMsg(userWs, m => m.type === "error");
    userWs.send(JSON.stringify({ type: "mode:set", mode: RO_MODES.RENEWAL }));
    const errMsg = await errP;
    assert.match(errMsg.message, /GM/);

    const modeP = nextMsg(gmWs, m => m.type === "mode:changed");
    gmWs.send(JSON.stringify({ type: "mode:set", mode: RO_MODES.RENEWAL }));
    const modeMsg = await modeP;
    assert.equal(modeMsg.mode, RO_MODES.RENEWAL);
  } finally {
    gmWs.close();
    userWs.close();
    gmWorld.close();
    await new Promise(resolve => gmHttpServer.close(resolve));
    if (previousGmEmails === undefined) delete process.env.GM_EMAILS;
    else process.env.GM_EMAILS = previousGmEmails;
  }
});


test("GameWorldServer relocates blocked map spawns to the nearest GAT-walkable cell", () => {
  const world = new GameWorldServer({
    authenticateToken: null, supabaseRequest: null, findRathenaAccount: null, getProfile: null,
    isProduction: false
  });
  clearInterval(world.tickHandle);
  try {
    const map = world._ensureMap("test_walkability");
    const bits = Buffer.alloc(Math.ceil(5 * 5 / 8));
    const index = 2 * 5 + 3;
    bits[index >> 3] |= 1 << (index & 7);
    map.navigation = { width: 5, height: 5, walkable: bits };
    assert.deepEqual(world._findNearestWalkableCell(map, 1, 1, 4), { x: 3, y: 2 });
    assert.equal(world._findNearestWalkableCell(map, 1, 1, 1), null);
  } finally {
    clearInterval(world.tickHandle);
  }
});
