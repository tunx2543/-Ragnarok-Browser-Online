import test from "node:test";
import assert from "node:assert/strict";
import { GameWorldServer } from "../server/game-world.js";

function makeGrid(width, height, walkableCells = []) {
  const bytes = Buffer.alloc(Math.ceil(width * height / 8));
  for (const [x, y] of walkableCells) {
    const index = y * width + x;
    bytes[index >> 3] |= 1 << (index & 7);
  }
  return { width, height, walkable: bytes };
}

test("town maps and unknown maps never receive automatic or GM-requested monster spawns", () => {
  const world = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false
  });

  try {
    for (const [name, map] of world.maps) {
      if (map.config.town === true) {
        map.navigation = makeGrid(400, 400, [[150, 150]]);
        assert.equal(map.monsters.size, 0, `Town map ${name} must start without monsters`);
        assert.equal(world._spawnMonster(map, "poring"), null, `Town map ${name} must reject monster spawns`);
      }
    }

    const unknownMap = world._ensureMap("unregistered_test_map");
    unknownMap.navigation = makeGrid(400, 400, [[150, 150]]);
    assert.equal(unknownMap.monsters.size, 0, "Unknown maps must not receive generic fallback monsters");
    assert.equal(world._initializeMapSpawns(unknownMap), 0);

    const field = world.maps.get("prt_fild08");
    assert.equal(field.monsters.size, 0, "Field monsters must wait until the GAT grid is registered");
    field.navigation = makeGrid(400, 400, [[150, 150]]);
    assert.equal(world._spawnMonster(field, "poring", [200, 220, 200, 220]), null,
      "Monster spawn must reject a blocked tile outside the walkable GAT cells");

    const mob = world._spawnMonster(field, "poring", [140, 160, 140, 160]);
    assert.ok(mob, "Monster should spawn when a walkable GAT tile exists in its configured area");
    assert.equal(mob.x, 150);
    assert.equal(mob.y, 150);
  } finally {
    world.close();
  }
});


test("prt_fild08 uses the official Pre-Renewal monster population and map-wide walkable placement", () => {
  const world = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false
  });
  try {
    const field = world.maps.get("prt_fild08");
    const bytes = Buffer.alloc(Math.ceil(400 * 400 / 8), 0xff);
    field.navigation = { width: 400, height: 400, walkable: bytes };
    const spawned = world._initializeMapSpawns(field);
    assert.equal(spawned, 140);
    const counts = {};
    for (const mob of field.monsters.values()) counts[mob.mobKey] = (counts[mob.mobKey] || 0) + 1;
    assert.deepEqual(counts, { lunatic: 40, pupa: 20, poring: 70, drops: 10 });
    for (const mob of field.monsters.values()) {
      assert.ok(mob.x >= 0 && mob.x < 400 && mob.y >= 0 && mob.y < 400);
      assert.ok(world._isWalkableMapCell(field, mob.x, mob.y));
      assert.equal(mob.respawnMs, 5000);
    }
  } finally {
    world.close();
  }
});


test("server validates GAT destinations and routes around blocked cells", () => {
  const world = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false
  });
  const sent = [];
  const ws = { readyState: 1, send: raw => sent.push(JSON.parse(raw)) };
  try {
    const map = world.maps.get("prt_fild08");
    map.navigation = makeGrid(8, 8, [[1, 2], [1, 1], [2, 1], [3, 1], [3, 2]]);
    const char = {
      id: "move_test", name: "Walker", job: "novice", sex: "M", hairId: 1,
      baseLv: 1, hp: 50, maxHp: 50, sp: 20, maxSp: 20,
      stats: { str: 1, agi: 1, vit: 1, int: 1, dex: 1, luk: 1 },
      equipment: {}, inventory: [], zeny: 0, map: "prt_fild08",
      x: 1.2, y: 2.2, targetX: 1.2, targetY: 2.2, dir: 0, action: "idle"
    };
    const session = { ws, char, attackTargetId: null, account: null, movePath: null };
    world.clients.set(ws, session);
    world._handleMove(session, { x: 4, y: 2 });
    assert.equal(char.targetX, 1.2, "blocked destination must be rejected");
    assert.ok(sent.some(m => m.type === "toast" && /เดินไปไม่ได้/.test(m.message)));

    world._handleMove(session, { x: 3, y: 2 });
    assert.ok(session.movePath.length >= 3, "A* should find a route around the blocked middle tile");
    assert.ok(session.movePath.some(point => point.y < 2), "route should step around the obstacle");
    for (const point of session.movePath) {
      assert.ok(world._isWalkableMapCell(map, point.x, point.y), "every waypoint must be walkable");
    }

    for (let i = 0; i < 30; i++) world._tick(0.1);
    assert.ok(Math.hypot(char.x - 3, char.y - 2) < 0.5, "character should reach the destination by the safe route");
  } finally {
    world.close();
  }
});

test("NPC services and warp portals require proximity and matching NPC service", () => {
  const world = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false
  });
  const sent = [];
  const ws = { readyState: 1, send: raw => sent.push(JSON.parse(raw)) };
  try {
    const char = {
      id: "npc_test", name: "Visitor", job: "novice", jobLv: 1, baseLv: 1,
      hp: 10, maxHp: 50, sp: 5, maxSp: 20,
      stats: { str: 1, agi: 1, vit: 1, int: 1, dex: 1, luk: 1 },
      equipment: {}, inventory: [], zeny: 1000, map: "prontera",
      x: 156, y: 184, targetX: 156, targetY: 184, dir: 0, action: "idle"
    };
    const session = { ws, char, account: null, activeNpcId: null };

    world._handleNpcTalk(session, { npcId: "npc_kafra_prt" });
    assert.equal(session.activeNpcId, null, "distant NPC interaction must not open");
    assert.equal(char.hp, 10);

    const kafra = world.maps.get("prontera").npcs.find(n => n.id === "npc_kafra_prt");
    char.x = kafra.x; char.y = kafra.y;
    world._handleNpcTalk(session, { npcId: kafra.id });
    assert.equal(session.activeNpcId, kafra.id);
    world._handleNpcAction(session, { action: "buy", itemId: 501, qty: 1 });
    assert.equal(char.zeny, 1000, "Kafra must not provide shop services");

    world._handleNpcAction(session, { action: "heal" });
    assert.equal(char.hp, char.maxHp, "nearby Kafra healing should work");

    char.x = 156; char.y = 184;
    world._handleWarpEnter(session, { warpIndex: 0 });
    assert.equal(char.map, "prontera", "distant portal activation must be rejected");

    char.x = 156; char.y = 24;
    world._handleWarpEnter(session, { warpIndex: 0 });
    assert.equal(char.map, "prt_fild08", "nearby portal activation should work");
  } finally {
    world.close();
  }
});


test("party invitations require acceptance and leadership transfers when leader leaves", () => {
  const world = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false
  });
  const sentLeader = [], sentMember = [];
  const leaderWs = { readyState: 1, send: raw => sentLeader.push(JSON.parse(raw)) };
  const memberWs = { readyState: 1, send: raw => sentMember.push(JSON.parse(raw)) };
  const leader = { id: "party_leader", name: "Leader", map: "prontera", partyId: null };
  const member = { id: "party_member", name: "Member", map: "prontera", partyId: null };
  const leaderSession = { ws: leaderWs, char: leader, account: null };
  const memberSession = { ws: memberWs, char: member, account: null, pendingPartyInvite: null };
  world.clients.set(leaderWs, leaderSession);
  world.clients.set(memberWs, memberSession);
  try {
    world._handlePartyCreate(leaderSession, { name: "Test Party" });
    const party = world.parties.get(leader.partyId);
    world._handlePartyInvite(leaderSession, { targetName: "Member" });
    assert.equal(member.partyId, null, "inviting must not silently add a player");
    assert.equal(memberSession.pendingPartyInvite.partyId, party.id);
    assert.ok(sentMember.some(m => m.type === "party:invite"));

    world._handlePartyAccept(memberSession);
    assert.equal(member.partyId, party.id);
    assert.equal(party.memberIds.size, 2);

    world._handlePartyLeave(leaderSession);
    assert.equal(leader.partyId, null);
    assert.equal(party.leaderId, member.id, "remaining member should become party leader");
    assert.equal(party.memberIds.has(member.id), true);
  } finally {
    world.close();
  }
});

test("out-of-range offensive skills do not consume SP or Zeny", () => {
  const world = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false
  });
  const sent = [];
  const ws = { readyState: 1, send: raw => sent.push(JSON.parse(raw)) };
  try {
    const map = world.maps.get("prt_fild08");
    map.navigation = makeGrid(64, 64, Array.from({ length: 64 * 64 }, (_, i) => [i % 64, Math.floor(i / 64)]));
    const mob = world._spawnMonster(map, "poring", null, { x: 50, y: 50 });
    const char = {
      id: "skill_test", name: "Swordsman", job: "swordsman", jobLv: 10, baseLv: 10,
      hp: 100, maxHp: 100, sp: 100, maxSp: 100, zeny: 500,
      stats: { str: 10, agi: 5, vit: 5, int: 1, dex: 5, luk: 1 },
      equipment: {}, inventory: [], map: "prt_fild08", x: 1, y: 1,
      targetX: 1, targetY: 1, dir: 0, action: "idle", gmLevel: 0
    };
    const session = { ws, char, account: null, skillCooldowns: new Map(), attackTargetId: null };
    const hpBefore = mob.hp;
    world._handleSkillUse(session, { skillId: "bash", targetId: mob.id });
    assert.equal(char.sp, 100, "invalid range must not consume SP");
    assert.equal(char.zeny, 500);
    assert.equal(mob.hp, hpBefore);
    assert.ok(sent.some(m => m.type === "toast" && /ไกลเกินระยะ/.test(m.message)));
  } finally {
    world.close();
  }
});


test("inventory quantities are integral and equipping consumes only one item", () => {
  const world = new GameWorldServer({
    authenticateToken: async () => null,
    supabaseRequest: null,
    findRathenaAccount: null,
    getProfile: null,
    isProduction: false
  });
  const sent = [];
  const ws = { readyState: 1, send: raw => sent.push(JSON.parse(raw)) };
  try {
    const char = {
      id: "inventory_test", name: "Collector", job: "swordsman", baseLv: 1, jobLv: 1,
      hp: 50, maxHp: 50, sp: 20, maxSp: 20, zeny: 0,
      stats: { str: 1, agi: 1, vit: 1, int: 1, dex: 1, luk: 1 },
      equipment: {}, inventory: [{ itemId: 1101, qty: 2 }]
    };
    assert.equal(world._giveItem(char, 501, 1.9), true);
    assert.equal(char.inventory.find(x => x.itemId === 501).qty, 1);
    assert.equal(world._giveItem(char, 501, 0), false);

    const session = { ws, char };
    world._handleItemEquip(session, { itemId: 1101 });
    assert.equal(char.equipment.weapon, 1101);
    assert.equal(char.inventory.find(x => x.itemId === 1101).qty, 1,
      "equipping one item from a stack must preserve the remaining quantity");
  } finally {
    world.close();
  }
});
