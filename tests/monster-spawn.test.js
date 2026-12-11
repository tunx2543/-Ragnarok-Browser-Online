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
