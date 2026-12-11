// Shared Ragnarok Online Configuration & Formulas
// Strictly separates Pre-Renewal (default) and Renewal mechanics.

export const RO_MODES = {
  PRE_RENEWAL: "pre-renewal",
  RENEWAL: "renewal"
};

export const RO_DIRECTIONS = ["S", "SW", "W", "NW", "N", "NE", "E", "SE"];

export const RO_JOBS = {
  novice: {
    id: "novice",
    name: "Novice",
    nameTh: "โนวิซ",
    tier: 0,
    hpFactor: 1.0,
    spFactor: 1.0,
    aspdBase: 150,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 10, [RO_MODES.RENEWAL]: 10 },
    skills: ["basic_skill", "first_aid"]
  },
  swordsman: {
    id: "swordsman",
    name: "Swordsman",
    nameTh: "นักดาบ",
    tier: 1,
    hpFactor: 1.8,
    spFactor: 1.0,
    aspdBase: 162,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["bash", "magnum_break", "provoke", "endure"]
  },
  mage: {
    id: "mage",
    name: "Mage",
    nameTh: "นักเวทย์",
    tier: 1,
    hpFactor: 1.1,
    spFactor: 1.8,
    aspdBase: 152,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["fire_bolt", "cold_bolt", "lightning_bolt", "sight"]
  },
  archer: {
    id: "archer",
    name: "Archer",
    nameTh: "นักธนู",
    tier: 1,
    hpFactor: 1.3,
    spFactor: 1.3,
    aspdBase: 165,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["double_strafe", "arrow_shower", "improve_concentration"]
  },
  acolyte: {
    id: "acolyte",
    name: "Acolyte",
    nameTh: "นักบวช",
    tier: 1,
    hpFactor: 1.25,
    spFactor: 1.7,
    aspdBase: 155,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["heal", "blessing", "increase_agi", "holy_light"]
  },
  merchant: {
    id: "merchant",
    name: "Merchant",
    nameTh: "พ่อค้า",
    tier: 1,
    hpFactor: 1.45,
    spFactor: 1.15,
    aspdBase: 158,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["mammonite", "cart_revolution", "loud_exclamation"]
  },
  thief: {
    id: "thief",
    name: "Thief",
    nameTh: "โจร",
    tier: 1,
    hpFactor: 1.4,
    spFactor: 1.15,
    aspdBase: 168,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["double_attack", "envenom", "hide"]
  },
  knight: {
    id: "knight",
    name: "Knight",
    nameTh: "อัศวิน",
    tier: 2,
    hpFactor: 2.4,
    spFactor: 1.2,
    aspdBase: 168,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["bash", "bowling_bash", "pierce", "two_hand_quicken"]
  },
  wizard: {
    id: "wizard",
    name: "Wizard",
    nameTh: "วิซาร์ด",
    tier: 2,
    hpFactor: 1.3,
    spFactor: 2.4,
    aspdBase: 154,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["fire_bolt", "cold_bolt", "storm_gust", "jupitel_thunder"]
  },
  priest: {
    id: "priest",
    name: "Priest",
    nameTh: "พรีสต์",
    tier: 2,
    hpFactor: 1.5,
    spFactor: 2.2,
    aspdBase: 158,
    maxJobLv: { [RO_MODES.PRE_RENEWAL]: 50, [RO_MODES.RENEWAL]: 50 },
    skills: ["heal", "blessing", "increase_agi", "magnus_exorcismus"]
  }
};

export const RO_SKILLS = {
  basic_skill: { id: "basic_skill", name: "Basic Skill", sp: 0, cooldownMs: 500, range: 1, type: "passive", desc: "พื้นฐานการผจญภัย" },
  first_aid: { id: "first_aid", name: "First Aid", sp: 3, cooldownMs: 1200, range: 1, type: "heal", power: 25, desc: "ฟื้นฟู HP เล็กน้อย" },
  bash: { id: "bash", name: "Bash", sp: 15, cooldownMs: 900, range: 2, type: "physical", mult: 2.2, desc: "โจมตีรุนแรง 220% ATK" },
  magnum_break: { id: "magnum_break", name: "Magnum Break", sp: 30, cooldownMs: 2200, range: 3, aoe: 4, type: "physical", element: "fire", mult: 2.4, desc: "โจมตีธาตุไฟรอบตัว" },
  bowling_bash: { id: "bowling_bash", name: "Bowling Bash", sp: 22, cooldownMs: 1400, range: 2, aoe: 4, type: "physical", mult: 3.4, desc: "ฟาดศัตรูรอบทิศทาง" },
  pierce: { id: "pierce", name: "Pierce", sp: 12, cooldownMs: 900, range: 3, type: "physical", mult: 2.0, desc: "แทงเป้าหมาย 200%" },
  provoke: { id: "provoke", name: "Provoke", sp: 6, cooldownMs: 1500, range: 9, type: "buff", desc: "ยั่วยุมอนสเตอร์ให้เข้ามาหา" },
  endure: { id: "endure", name: "Endure", sp: 10, cooldownMs: 4000, range: 1, type: "buff", desc: "เพิ่ม MDEF และไม่ชะงัก" },
  two_hand_quicken: { id: "two_hand_quicken", name: "Two-Hand Quicken", sp: 24, cooldownMs: 5000, range: 1, type: "buff", desc: "เพิ่มความเร็วโจมตี" },
  fire_bolt: { id: "fire_bolt", name: "Fire Bolt", sp: 18, cooldownMs: 1200, range: 9, type: "magic", element: "fire", mult: 2.8, desc: "เสาไฟโจมตีธาตุไฟ" },
  cold_bolt: { id: "cold_bolt", name: "Cold Bolt", sp: 18, cooldownMs: 1200, range: 9, type: "magic", element: "water", mult: 2.8, desc: "หอกน้ำแข็งโจมตีธาตุน้ำ" },
  lightning_bolt: { id: "lightning_bolt", name: "Lightning Bolt", sp: 18, cooldownMs: 1200, range: 9, type: "magic", element: "wind", mult: 2.8, desc: "สายฟ้าโจมตีธาตุลม" },
  storm_gust: { id: "storm_gust", name: "Storm Gust", sp: 65, cooldownMs: 3500, range: 9, aoe: 6, type: "magic", element: "water", mult: 4.2, desc: "พายุหิมะ AOE" },
  jupitel_thunder: { id: "jupitel_thunder", name: "Jupitel Thunder", sp: 35, cooldownMs: 1800, range: 9, type: "magic", element: "wind", mult: 3.6, desc: "บอลสายฟ้าแรงสูง" },
  sight: { id: "sight", name: "Sight", sp: 10, cooldownMs: 2000, range: 1, type: "buff", desc: "เปิดเผยศัตรูที่ซ่อนตัว" },
  double_strafe: { id: "double_strafe", name: "Double Strafe", sp: 12, cooldownMs: 850, range: 9, type: "physical", mult: 2.4, desc: "ยิงธนูสองดอกซ้อน" },
  arrow_shower: { id: "arrow_shower", name: "Arrow Shower", sp: 15, cooldownMs: 1600, range: 9, aoe: 5, type: "physical", mult: 1.8, desc: "ฝนธนู AOE" },
  improve_concentration: { id: "improve_concentration", name: "Improve Concentration", sp: 25, cooldownMs: 4000, range: 1, type: "buff", desc: "เพิ่ม AGI และ DEX ชั่วคราว" },
  heal: { id: "heal", name: "Heal", sp: 20, cooldownMs: 1000, range: 9, type: "heal", power: 180, desc: "ฟื้นฟู HP ตาม INT และ Level" },
  blessing: { id: "blessing", name: "Blessing", sp: 40, cooldownMs: 3000, range: 9, type: "buff", desc: "เพิ่ม STR/INT/DEX ชั่วคราว" },
  increase_agi: { id: "increase_agi", name: "Increase AGI", sp: 30, cooldownMs: 3000, range: 9, type: "buff", desc: "เพิ่มความเร็วเดินและ AGI" },
  holy_light: { id: "holy_light", name: "Holy Light", sp: 15, cooldownMs: 1100, range: 9, type: "magic", element: "holy", mult: 2.2, desc: "แสงศักดิ์สิทธิ์โจมตี" },
  magnus_exorcismus: { id: "magnus_exorcismus", name: "Magnus Exorcismus", sp: 50, cooldownMs: 3000, range: 9, aoe: 6, type: "magic", element: "holy", mult: 3.8, desc: "วงเวทย์ศักดิ์สิทธิ์ AOE" },
  mammonite: { id: "mammonite", name: "Mammonite", sp: 5, cooldownMs: 900, range: 2, type: "physical", zenyCost: 100, mult: 3.0, desc: "ใช้ 100z โจมตี 300%" },
  cart_revolution: { id: "cart_revolution", name: "Cart Revolution", sp: 12, cooldownMs: 1400, range: 2, aoe: 4, type: "physical", mult: 2.3, desc: "หมุนรถเข็นกระแทก AOE" },
  loud_exclamation: { id: "loud_exclamation", name: "Crazy Uproar", sp: 8, cooldownMs: 3000, range: 1, type: "buff", desc: "เพิ่ม STR +4" },
  double_attack: { id: "double_attack", name: "Double Attack", sp: 8, cooldownMs: 800, range: 2, type: "physical", mult: 2.1, desc: "โจมตีเร็วสองครั้ง" },
  envenom: { id: "envenom", name: "Envenom", sp: 12, cooldownMs: 1000, range: 2, type: "physical", element: "poison", mult: 1.9, desc: "โจมตีพิษ" },
  hide: { id: "hide", name: "Hiding", sp: 10, cooldownMs: 2000, range: 1, type: "buff", desc: "หลบซ่อนตัว" }
};

export const RO_ITEMS = {
  501: { id: 501, name: "Red Potion", resource: "red_potion", type: "consumable", price: 50, healHp: 55, weight: 7 },
  502: { id: 502, name: "Orange Potion", resource: "orange_potion", type: "consumable", price: 200, healHp: 130, weight: 10 },
  503: { id: 503, name: "Yellow Potion", resource: "yellow_potion", type: "consumable", price: 550, healHp: 230, weight: 13 },
  504: { id: 504, name: "White Potion", resource: "white_potion", type: "consumable", price: 1200, healHp: 420, weight: 15 },
  505: { id: 505, name: "Blue Potion", resource: "blue_potion", type: "consumable", price: 2000, healSp: 75, weight: 15 },
  512: { id: 512, name: "Apple", resource: "apple", type: "consumable", price: 15, healHp: 22, weight: 2 },
  601: { id: 601, name: "Fly Wing", resource: "fly_wing", type: "consumable", price: 60, teleport: "random", weight: 5 },
  602: { id: 602, name: "Butterfly Wing", resource: "butterfly_wing", type: "consumable", price: 300, teleport: "save", weight: 5 },
  705: { id: 705, name: "Clover", resource: "clover", type: "etc", price: 10, weight: 1 },
  713: { id: 713, name: "Empty Bottle", resource: "empty_bottle", type: "etc", price: 6, weight: 2 },
  909: { id: 909, name: "Jellopy", resource: "jellopy", type: "etc", price: 6, weight: 1 },
  938: { id: 938, name: "Sticky Mucus", resource: "sticky_mucus", type: "etc", price: 70, weight: 1 },
  1101: { id: 1101, name: "Sword", resource: "sword", type: "equip", slot: "weapon", atk: 28, price: 250, weight: 50 },
  1116: { id: 1116, name: "Katana", resource: "katana", type: "equip", slot: "weapon", atk: 60, price: 2000, weight: 100 },
  1201: { id: 1201, name: "Knife", resource: "knife", type: "equip", slot: "weapon", atk: 17, price: 50, weight: 40 },
  1501: { id: 1501, name: "Mace", resource: "mace", type: "equip", slot: "weapon", atk: 37, price: 1600, weight: 80 },
  1601: { id: 1601, name: "Rod", resource: "rod", type: "equip", slot: "weapon", atk: 15, matk: 25, price: 50, weight: 40 },
  1701: { id: 1701, name: "Bow", resource: "bow", type: "equip", slot: "weapon", atk: 24, range: 9, price: 1000, weight: 50 },
  2101: { id: 2101, name: "Guard", resource: "guard", type: "equip", slot: "shield", def: 4, price: 500, weight: 30 },
  2220: { id: 2220, name: "Hat", resource: "hat", type: "equip", slot: "head_top", def: 2, price: 400, weight: 20 },
  2301: { id: 2301, name: "Cotton Shirt", resource: "cotton_shirt", type: "equip", slot: "armor", def: 2, price: 10, weight: 10 },
  2307: { id: 2307, name: "Mantle", resource: "mantle", type: "equip", slot: "armor", def: 6, price: 1000, weight: 60 },
  2401: { id: 2401, name: "Sandals", resource: "sandals", type: "equip", slot: "shoes", def: 1, price: 400, weight: 20 },
  2501: { id: 2501, name: "Hood", resource: "hood", type: "equip", slot: "garment", def: 2, price: 500, weight: 20 }
};

export const RO_MONSTERS = {
  poring: { id: 1002, name: "Poring", sprite: "poring", lv: 1, maxHp: 50, atk: [7, 10], def: 0, mdef: 5, baseExp: 2, jobExp: 1, speed: 2.5, range: 1, aggressive: false, drops: [{ itemId: 909, rate: 0.7 }, { itemId: 512, rate: 0.35 }, { itemId: 501, rate: 0.15 }, { itemId: 713, rate: 0.25 }] },
  fabre: { id: 1007, name: "Fabre", sprite: "fabre", lv: 2, maxHp: 72, atk: [9, 13], def: 3, mdef: 0, baseExp: 24, jobExp: 16, speed: 2.4, range: 2, aggressive: false, drops: [{ itemId: 705, rate: 0.5 }, { itemId: 501, rate: 0.2 }] },
  pupa: { id: 1008, name: "Pupa", sprite: "pupa", lv: 2, maxHp: 427, atk: [1, 2], def: 0, mdef: 20, baseExp: 2, jobExp: 4, speed: 1.0, range: 1, aggressive: false, drops: [{ itemId: 915, rate: 0.55 }, { itemId: 938, rate: 0.06 }, { itemId: 1003, rate: 0.02 }] },
  lunatic: { id: 1063, name: "Lunatic", sprite: "lunatic", lv: 3, maxHp: 60, atk: [9, 12], def: 0, mdef: 20, baseExp: 6, jobExp: 2, speed: 3.5, range: 1, aggressive: false, drops: [{ itemId: 705, rate: 0.6 }, { itemId: 512, rate: 0.4 }, { itemId: 501, rate: 0.25 }] },
  drops: { id: 1113, name: "Drops", sprite: "drops", lv: 3, maxHp: 55, atk: [10, 13], def: 0, mdef: 0, baseExp: 4, jobExp: 3, speed: 2.5, range: 1, aggressive: false, drops: [{ itemId: 909, rate: 0.75 }, { itemId: 502, rate: 0.25 }, { itemId: 713, rate: 0.3 }] },
  willow: { id: 1010, name: "Willow", sprite: "willow", lv: 6, maxHp: 175, atk: [20, 28], def: 6, mdef: 10, baseExp: 78, jobExp: 52, speed: 2.0, range: 2, aggressive: false, drops: [{ itemId: 502, rate: 0.3 }, { itemId: 1601, rate: 0.08 }] },
  rocker: { id: 1052, name: "Rocker", sprite: "rocker", lv: 9, maxHp: 260, atk: [26, 36], def: 8, mdef: 10, baseExp: 120, jobExp: 80, speed: 2.8, range: 2, aggressive: false, drops: [{ itemId: 502, rate: 0.35 }, { itemId: 1101, rate: 0.08 }] },
  poporing: { id: 1031, name: "Poporing", sprite: "poporing", lv: 14, maxHp: 460, atk: [40, 56], def: 10, mdef: 18, baseExp: 240, jobExp: 155, speed: 2.5, range: 2, aggressive: true, drops: [{ itemId: 938, rate: 0.55 }, { itemId: 503, rate: 0.28 }, { itemId: 505, rate: 0.12 }] },
  pecopeco: { id: 1019, name: "Peco Peco", sprite: "pecopeco", lv: 19, maxHp: 680, atk: [58, 76], def: 12, mdef: 8, baseExp: 380, jobExp: 240, speed: 3.3, range: 2, aggressive: false, drops: [{ itemId: 503, rate: 0.35 }, { itemId: 2307, rate: 0.06 }] },
  skeleton: { id: 1076, name: "Skeleton", sprite: "skeleton", lv: 22, maxHp: 820, atk: [68, 92], def: 15, mdef: 15, baseExp: 480, jobExp: 310, speed: 2.7, range: 2, aggressive: true, drops: [{ itemId: 504, rate: 0.25 }, { itemId: 1116, rate: 0.05 }] },
  angeling: { id: 1096, name: "Angeling", sprite: "angeling", lv: 35, maxHp: 3200, atk: [120, 175], def: 22, mdef: 35, baseExp: 2400, jobExp: 1600, speed: 3.2, range: 2, aggressive: true, drops: [{ itemId: 504, rate: 0.8 }, { itemId: 505, rate: 0.6 }, { itemId: 1116, rate: 0.25 }] }
};

export const RO_MAPS = {
  prontera: {
    name: "Prontera",
    nameTh: "พรอนเทรา",
    town: true,
    defaultSpawn: { x: 156, y: 184 },
    warps: [
      { x: 156, y: 24, radius: 5, toMap: "prt_fild08", toX: 170, toY: 365, label: "ทางใต้ → Prontera Field 08" },
      { x: 280, y: 205, radius: 5, toMap: "izlude", toX: 128, toY: 112, label: "ทางตะวันออก → Izlude" },
      { x: 26, y: 205, radius: 5, toMap: "geffen", toX: 120, toY: 100, label: "ทางตะวันตก → Geffen" }
    ],
    npcs: [
      { id: "npc_kafra_prt", name: "Kafra Employee", sprite: "4_f_kafra1", x: 146, y: 89, dir: 0, kind: "kafra" },
      { id: "npc_job_prt", name: "Job Master", sprite: "2_m_swordmaster", x: 156, y: 196, dir: 0, kind: "job_master" },
      { id: "npc_shop_prt", name: "Tool & Weapon Dealer", sprite: "1_m_01", x: 166, y: 188, dir: 1, kind: "shop", items: [501, 502, 503, 504, 505, 601, 602, 1201, 1101, 1116, 1501, 1601, 1701, 2101, 2220, 2301, 2307, 2401, 2501] },
      { id: "npc_warp_prt", name: "Warp Guide", sprite: "4_f_01", x: 148, y: 186, dir: 7, kind: "warp" }
    ],
    spawns: []
  },
  prt_fild08: {
    name: "Prontera Field 08",
    nameTh: "ทุ่งพรอนเทราใต้",
    town: false,
    defaultSpawn: { x: 170, y: 360 },
    warps: [
      { x: 170, y: 378, radius: 6, toMap: "prontera", toX: 156, toY: 38, label: "ประตูเมือง → Prontera" },
      { x: 370, y: 210, radius: 6, toMap: "izlude", toX: 40, toY: 112, label: "ทางตะวันออก → Izlude" }
    ],
    npcs: [
      { id: "npc_heal_fild08", name: "Field Medic", sprite: "4_f_novice", x: 174, y: 356, dir: 0, kind: "kafra" }
    ],
    // Pre-Renewal map population from rAthena npc/pre-re/mobs/fields/prontera.txt.
    // Coordinates 0,0,0,0 in rAthena mean random placement across the map.
    spawns: [
      { mob: "lunatic", count: 40, area: null, respawnMs: 5000 },
      { mob: "pupa", count: 20, area: null, respawnMs: 5000 },
      { mob: "poring", count: 70, area: null, respawnMs: 5000 },
      { mob: "drops", count: 10, area: null, respawnMs: 5000 }
    ]
  },
  izlude: {
    name: "Izlude",
    nameTh: "เมืองท่าอิซลูด",
    town: true,
    defaultSpawn: { x: 128, y: 112 },
    warps: [
      { x: 30, y: 112, radius: 6, toMap: "prt_fild08", toX: 355, toY: 210, label: "ทางตะวันตก → Prontera Field 08" }
    ],
    npcs: [
      { id: "npc_kafra_iz", name: "Kafra Employee", sprite: "4_f_kafra1", x: 134, y: 88, dir: 0, kind: "kafra" },
      { id: "npc_shop_iz", name: "Izlude Trader", sprite: "1_f_01", x: 118, y: 116, dir: 7, kind: "shop", items: [501, 502, 503, 505, 601, 602, 1101, 1116, 1701] },
      { id: "npc_warp_iz", name: "Warp Guide", sprite: "4_f_01", x: 124, y: 120, dir: 0, kind: "warp" }
    ],
    spawns: []
  },
  geffen: {
    name: "Geffen",
    nameTh: "เมืองเวทมนตร์เกฟเฟน",
    town: true,
    defaultSpawn: { x: 120, y: 100 },
    warps: [
      { x: 205, y: 120, radius: 6, toMap: "prontera", toX: 156, toY: 184, label: "ประตูเมือง → Prontera" }
    ],
    npcs: [
      { id: "npc_kafra_gef", name: "Kafra Employee", sprite: "4_f_kafra1", x: 120, y: 62, dir: 0, kind: "kafra" },
      { id: "npc_job_gef", name: "Job Master", sprite: "2_m_swordmaster", x: 125, y: 110, dir: 0, kind: "job_master" },
      { id: "npc_warp_gef", name: "Warp Guide", sprite: "4_f_01", x: 114, y: 108, dir: 0, kind: "warp" }
    ],
    spawns: []
  },
  payon: {
    name: "Payon",
    nameTh: "หมู่บ้านพายอน",
    town: true,
    defaultSpawn: { x: 155, y: 150 },
    warps: [
      { x: 155, y: 40, radius: 6, toMap: "prt_fild08", toX: 170, toY: 360, label: "ทางออก → Prontera Field 08" }
    ],
    npcs: [
      { id: "npc_kafra_pay", name: "Kafra Employee", sprite: "4_f_kafra1", x: 175, y: 104, dir: 0, kind: "kafra" },
      { id: "npc_warp_pay", name: "Warp Guide", sprite: "4_f_01", x: 160, y: 156, dir: 0, kind: "warp" }
    ],
    spawns: []
  },
  morocc: {
    name: "Morocc",
    nameTh: "เมืองทะเลทรายมอร็อก",
    town: true,
    defaultSpawn: { x: 156, y: 93 },
    warps: [
      { x: 156, y: 265, radius: 6, toMap: "prontera", toX: 156, toY: 184, label: "วาร์ป → Prontera" }
    ],
    npcs: [
      { id: "npc_kafra_moc", name: "Kafra Employee", sprite: "4_f_kafra1", x: 156, y: 97, dir: 0, kind: "kafra" },
      { id: "npc_warp_moc", name: "Warp Guide", sprite: "4_f_01", x: 162, y: 102, dir: 0, kind: "warp" }
    ],
    spawns: []
  }
};

export function expForNextBaseLevel(lv, mode = RO_MODES.PRE_RENEWAL) {
  if (mode === RO_MODES.RENEWAL) {
    if (lv >= 175) return Infinity;
    return Math.floor(15 + Math.pow(lv, 3) * 1.45 + lv * 40);
  }
  if (lv >= 99) return Infinity;
  return Math.floor(9 + Math.pow(lv, 2.75) * 4.5 + lv * 18);
}

export function expForNextJobLevel(lv, jobId = "novice", mode = RO_MODES.PRE_RENEWAL) {
  const job = RO_JOBS[jobId] || RO_JOBS.novice;
  const cap = job.maxJobLv[mode] || 50;
  if (lv >= cap) return Infinity;
  if (mode === RO_MODES.RENEWAL) {
    return Math.floor(12 + Math.pow(lv, 2.65) * 3.8 + lv * 20);
  }
  return Math.floor(10 + Math.pow(lv, 2.55) * 3.2 + lv * 15);
}

export function statPointCost(currentValue) {
  return Math.floor((currentValue - 1) / 10) + 2;
}

export function computeDerivedStats(char, mode = RO_MODES.PRE_RENEWAL) {
  const job = RO_JOBS[char.job] || RO_JOBS.novice;
  const s = char.stats || { str: 1, agi: 1, vit: 1, int: 1, dex: 1, luk: 1 };
  const eq = char.equipment || {};

  let weaponAtk = 0, weaponMatk = 0, equipDef = 0, equipRange = 2;
  for (const itemId of Object.values(eq)) {
    const item = RO_ITEMS[itemId];
    if (!item) continue;
    weaponAtk += item.atk || 0;
    weaponMatk += item.matk || 0;
    equipDef += item.def || 0;
    if (item.range) equipRange = Math.max(equipRange, item.range);
  }

  const baseLv = char.baseLv || 1;
  const maxHp = Math.floor((35 + baseLv * 12 * job.hpFactor) * (1 + s.vit * 0.015));
  const maxSp = Math.floor((15 + baseLv * 4.5 * job.spFactor) * (1 + s.int * 0.015));

  if (mode === RO_MODES.RENEWAL) {
    // Renewal formulas
    const statusAtk = Math.floor(baseLv / 4) + s.str + Math.floor(s.dex / 5) + Math.floor(s.luk / 3);
    const statusMatk = Math.floor(baseLv / 4) + s.int + Math.floor(s.int / 2) + Math.floor(s.dex / 5) + Math.floor(s.luk / 3);
    const atkMin = statusAtk + Math.floor(weaponAtk * 0.85);
    const atkMax = statusAtk + Math.floor(weaponAtk * 1.15);
    const matkMin = statusMatk + weaponMatk;
    const matkMax = statusMatk + Math.floor(weaponMatk * 1.2);
    const hit = 175 + baseLv + s.dex + Math.floor(s.luk / 3);
    const flee = 100 + baseLv + s.agi + Math.floor(s.luk / 5);
    const crit = 1 + Math.floor(s.luk * 0.34);
    const aspd = Math.min(193, Math.floor(job.aspdBase + Math.sqrt(s.agi * 10 + s.dex * 2.5)));
    const castMult = Math.max(0.15, 1 - Math.sqrt((s.dex * 2 + s.int) / 530));
    return {
      mode,
      maxHp,
      maxSp,
      atkMin,
      atkMax,
      matkMin,
      matkMax,
      hardDef: equipDef,
      softDef: Math.floor((s.vit + baseLv) / 2),
      hit,
      flee,
      crit,
      aspd,
      castMult,
      attackRange: equipRange,
      attackDelayMs: Math.max(220, (200 - aspd) * 22)
    };
  }

  // Pre-Renewal Classic formulas (default)
  const strBonus = Math.floor(s.str / 10);
  const statusAtk = s.str + strBonus * strBonus + Math.floor(s.dex / 5) + Math.floor(s.luk / 5);
  const matkMin = s.int + Math.pow(Math.floor(s.int / 7), 2) + weaponMatk;
  const matkMax = s.int + Math.pow(Math.floor(s.int / 5), 2) + weaponMatk;
  const hit = baseLv + s.dex;
  const flee = baseLv + s.agi;
  const crit = 1 + Math.floor(s.luk * 0.3);
  const aspd = Math.min(190, Math.floor(job.aspdBase + (s.agi * 0.4 + s.dex * 0.15)));
  const castMult = Math.max(0.05, 1 - s.dex / 150);
  return {
    mode: RO_MODES.PRE_RENEWAL,
    maxHp,
    maxSp,
    atkMin: statusAtk + weaponAtk,
    atkMax: statusAtk + Math.floor(weaponAtk * 1.1),
    matkMin,
    matkMax,
    hardDef: equipDef,
    softDef: s.vit,
    hit,
    flee,
    crit,
    aspd,
    castMult,
    attackRange: equipRange,
    attackDelayMs: Math.max(250, (200 - aspd) * 24)
  };
}

export function computeDamage({ attackerDerived, defenderDef, defenderSoftDef, skill = null, mode = RO_MODES.PRE_RENEWAL }) {
  const isMagic = skill?.type === "magic";
  const mult = skill?.mult || 1.0;
  const raw = isMagic
    ? attackerDerived.matkMin + Math.random() * Math.max(1, attackerDerived.matkMax - attackerDerived.matkMin)
    : attackerDerived.atkMin + Math.random() * Math.max(1, attackerDerived.atkMax - attackerDerived.atkMin);

  const isCrit = !isMagic && !skill && Math.random() * 100 < (attackerDerived.crit || 1);
  let damage = raw * mult * (isCrit ? 1.4 : 1);

  if (mode === RO_MODES.RENEWAL) {
    const defFactor = (4000 + defenderDef) / (4000 + defenderDef * 10);
    damage = damage * defFactor - defenderSoftDef * 0.5;
  } else {
    const hardMitigation = Math.max(0.1, 1 - Math.min(85, defenderDef) / 100);
    damage = damage * hardMitigation - defenderSoftDef * 0.7;
  }

  return {
    damage: Math.max(1, Math.round(damage)),
    isCrit
  };
}
