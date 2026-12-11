import test from "node:test";
import assert from "node:assert/strict";
import { GameWorldServer } from "../server/game-world.js";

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
        assert.equal(map.monsters.size, 0, `Town map ${name} must start without monsters`);
        assert.equal(world._spawnMonster(map, "poring"), null, `Town map ${name} must reject monster spawns`);
      }
    }

    const unknownMap = world._ensureMap("unregistered_test_map");
    assert.equal(unknownMap.monsters.size, 0, "Unknown maps must not receive generic fallback monsters");

    const field = world.maps.get("prt_fild08");
    assert.ok(field.monsters.size > 0, "Configured field maps should retain their monster spawns");
  } finally {
    world.close();
  }
});
