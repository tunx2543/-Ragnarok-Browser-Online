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
