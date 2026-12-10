import test from "node:test";
import assert from "node:assert/strict";
import {
  RO_MODES,
  computeDamage,
  computeDerivedStats,
  expForNextBaseLevel,
  expForNextJobLevel,
  statPointCost
} from "../shared/ro-config.js";

test("Pre-Renewal vs Renewal formulas are strictly separated", () => {
  const char = {
    job: "swordsman",
    baseLv: 50,
    jobLv: 25,
    stats: { str: 50, agi: 30, vit: 40, int: 10, dex: 35, luk: 15 },
    equipment: { weapon: 1101, armor: 2307 }
  };

  const pre = computeDerivedStats(char, RO_MODES.PRE_RENEWAL);
  const ren = computeDerivedStats(char, RO_MODES.RENEWAL);

  assert.equal(pre.mode, RO_MODES.PRE_RENEWAL);
  assert.equal(ren.mode, RO_MODES.RENEWAL);
  // Pre-Renewal HIT = baseLv + dex; Renewal HIT = 175 + baseLv + dex + floor(luk/3)
  assert.equal(pre.hit, 85);
  assert.equal(ren.hit, 175 + 50 + 35 + 5);
  // Pre-Renewal ASPD cap is 190 vs Renewal 193, and base formula differs
  assert.notEqual(pre.atkMin, ren.atkMin);
  assert.notEqual(pre.softDef, ren.softDef);

  // EXP tables differ cleanly and enforce max Base Lv 99 (Pre-Renewal) vs 175 (Renewal)
  assert.equal(expForNextBaseLevel(99, RO_MODES.PRE_RENEWAL), Infinity);
  assert.ok(Number.isFinite(expForNextBaseLevel(99, RO_MODES.RENEWAL)));
  assert.equal(expForNextBaseLevel(175, RO_MODES.RENEWAL), Infinity);
  assert.equal(expForNextJobLevel(50, "swordsman", RO_MODES.PRE_RENEWAL), Infinity);
});

test("computeDamage and statPointCost follow classic RO rules", () => {
  assert.equal(statPointCost(1), 2);
  assert.equal(statPointCost(11), 3);
  assert.equal(statPointCost(90), 10);

  const d = computeDerivedStats(
    { job: "mage", baseLv: 20, stats: { str: 5, agi: 5, vit: 10, int: 40, dex: 25, luk: 5 }, equipment: { weapon: 1601 } },
    RO_MODES.PRE_RENEWAL
  );
  const res = computeDamage({
    attackerDerived: d,
    defenderDef: 5,
    defenderSoftDef: 3,
    skill: { type: "magic", mult: 2.8 },
    mode: RO_MODES.PRE_RENEWAL
  });
  assert.ok(res.damage >= 50);
  assert.equal(res.isCrit, false);
});
