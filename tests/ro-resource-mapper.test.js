import test from "node:test";
import assert from "node:assert/strict";
import { RoResourceMapper, mapMonsterRecordToSprite, normalizeResourcePath, parseMp3NameTable, matchMapBgm } from "../client/src/ro-resource-mapper.js";

function makeVfs(paths) {
  const pathMap = new Map();
  for (const name of paths) pathMap.set(normalizeResourcePath(name), { archive: {}, entry: { name } });
  return { pathMap };
}

test("normalizes GRF virtual paths without changing their identity", () => {
  assert.equal(normalizeResourcePath("\\DATA\\SPRITE\\Monster\\Poring.SPR"), "data/sprite/monster/poring.spr");
});

test("maps a monster SpriteName only to an exact indexed SPR and paired ACT", () => {
  const mapper = new RoResourceMapper(makeVfs([
    "data/sprite/monster/poring.spr",
    "data/sprite/monster/poring.act"
  ]));
  const result = mapMonsterRecordToSprite({ Id: 1002, Name: "Poring", SpriteName: "PORING" }, mapper);
  assert.equal(result.sprite.status, "matched");
  assert.equal(result.sprite.sprPath, "data/sprite/monster/poring.spr");
  assert.equal(result.sprite.animationAvailable, true);
});

test("does not bind a same-basename sprite from an unrelated folder", () => {
  const mapper = new RoResourceMapper(makeVfs(["data/sprite/npc/poring.spr"]));
  const result = mapper.resolveSprite({ resourceName: "poring", type: "monster" });
  assert.equal(result.status, "missing");
});

test("reports incomplete maps instead of mixing unrelated files", () => {
  const mapper = new RoResourceMapper(makeVfs([
    "data/prt_fild08.rsw",
    "data/prt_fild08.gnd"
  ]));
  const result = mapper.resolveMap("prt_fild08");
  assert.equal(result.status, "incomplete");
  assert.equal(result.files.gat, null);
});

test("matches audio only by explicit resource filename", () => {
  const mapper = new RoResourceMapper(makeVfs(["data/sound/attack.wav"]));
  assert.equal(mapper.resolveSound("attack").path, "data/sound/attack.wav");
  assert.equal(mapper.resolveSound("monster_hit").status, "missing");
});

test("requires an explicit SpriteName in monster database records", () => {
  const mapper = new RoResourceMapper(makeVfs([]));
  assert.equal(mapMonsterRecordToSprite({ Id: 1002, Name: "Poring" }, mapper).status, "missing-metadata");
});

test("diagnostics count real indexed resources", () => {
  const mapper = new RoResourceMapper(makeVfs([
    "data/prontera.rsw", "data/prontera.gnd", "data/prontera.gat",
    "data/sprite/monster/poring.spr", "data/sprite/monster/poring.act", "data/sound/attack.wav"
  ]));
  const report = mapper.inspect();
  assert.deepEqual(report.maps, { discovered: 1, complete: 1, incomplete: 0 });
  assert.equal(report.counts.spr, 1);
  assert.equal(report.counts.audio, 1);
});

test("maps a world map to the exact BGM file declared by mp3nametable.txt", () => {
  const table = parseMp3NameTable("prontera.rsw#bgm\\\\08.mp3#\\nizlude.rsw#bgm\\\\12.mp3#");
  const tracks = [{ name: "08.mp3" }, { name: "12.mp3" }, { name: "108.mp3" }];
  assert.equal(matchMapBgm("prontera", table, tracks).track.name, "08.mp3");
  assert.equal(matchMapBgm("izlude", table, tracks).track.name, "12.mp3");
});

test("does not fuzzy-match BGM filenames when the exact track is missing", () => {
  const table = parseMp3NameTable("prontera.rsw#bgm\\\\08.mp3#");
  const result = matchMapBgm("prontera", table, [{ name: "108.mp3" }]);
  assert.equal(result.status, "missing-track");
});

test("rejects duplicate exact BGM paths as ambiguous", () => {
  const table = parseMp3NameTable("prontera.rsw#bgm\\\\08.mp3#");
  const result = matchMapBgm("prontera", table, [{ name: "08.mp3" }, { name: "BGM/08.mp3" }]);
  assert.equal(result.status, "ambiguous");
});
