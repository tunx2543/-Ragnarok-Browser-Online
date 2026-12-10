import mysql from "mysql2/promise";

const JOB_TO_RATHENA_CLASS = {
  novice: 0,
  swordsman: 1,
  mage: 2,
  archer: 3,
  acolyte: 4,
  merchant: 5,
  thief: 6,
  knight: 7,
  priest: 8,
  wizard: 9,
  blacksmith: 10,
  hunter: 11,
  assassin: 12
};

const RATHENA_CLASS_TO_JOB = Object.fromEntries(
  Object.entries(JOB_TO_RATHENA_CLASS).map(([job, id]) => [id, job])
);

let pool;

export function isRathenaConfigured() {
  return Boolean(
    process.env.RATHENA_DB_HOST &&
    process.env.RATHENA_DB_NAME &&
    process.env.RATHENA_DB_USER &&
    process.env.RATHENA_DB_PASSWORD
  );
}

function config() {
  const required = ["RATHENA_DB_HOST", "RATHENA_DB_NAME", "RATHENA_DB_USER", "RATHENA_DB_PASSWORD"];
  const missing = required.filter(key => !process.env[key]);
  if (missing.length) throw new Error(`Missing rAthena database settings: ${missing.join(", ")}`);
  return {
    host: process.env.RATHENA_DB_HOST,
    port: Number(process.env.RATHENA_DB_PORT || 3306),
    database: process.env.RATHENA_DB_NAME,
    user: process.env.RATHENA_DB_USER,
    password: process.env.RATHENA_DB_PASSWORD,
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 0,
    enableKeepAlive: true,
    connectTimeout: 8000
  };
}

export function getRathenaPool() {
  if (!isRathenaConfigured()) return null;
  if (!pool) {
    try {
      pool = mysql.createPool(config());
    } catch (err) {
      console.warn("[AI Studio] rAthena MySQL pool unavailable — using session memory fallback:", err?.message || err);
      return null;
    }
  }
  return pool;
}

export async function checkRathenaDatabase() {
  const activePool = getRathenaPool();
  if (!activePool) {
    return { connected: false, version: null, database: null, reason: "not_configured" };
  }
  const [rows] = await activePool.query("SELECT VERSION() AS version, DATABASE() AS database_name");
  if (!rows || !rows[0]) {
    return { connected: false, version: null, database: null, reason: "empty_response" };
  }
  return { connected: true, version: rows[0].version, database: rows[0].database_name };
}

export async function findRathenaAccount(accountId) {
  if (!Number.isSafeInteger(accountId) || accountId <= 0) throw new Error("Invalid rAthena account ID");
  const activePool = getRathenaPool();
  if (!activePool) return null;
  // Read-only lookup against the standard rAthena login table. Never returns password hashes.
  const [rows] = await activePool.execute(
    "SELECT account_id, userid, sex, group_id, state, lastlogin FROM `login` WHERE account_id = ? LIMIT 1",
    [accountId]
  );
  return rows[0] || null;
}

export async function loadRathenaCharacters(accountId) {
  if (!Number.isSafeInteger(accountId) || accountId <= 0) return [];
  const activePool = getRathenaPool();
  if (!activePool) return null;

  const [charRows] = await activePool.execute(
    `SELECT char_id, char_num, name, class, base_level, job_level, base_exp, job_exp, zeny,
            str, agi, vit, \`int\`, dex, luk, max_hp, hp, max_sp, sp,
            status_point, skill_point, last_map, last_x, last_y, save_map, save_x, save_y, hair
     FROM \`char\`
     WHERE account_id = ?
     ORDER BY char_num ASC
     LIMIT 6`,
    [accountId]
  );

  const account = await findRathenaAccount(accountId).catch(() => null);
  const sex = account?.sex === "F" ? "F" : "M";
  const characters = [];

  for (const row of charRows) {
    const [invRows] = await activePool.execute(
      "SELECT nameid, amount, equip FROM `inventory` WHERE char_id = ? LIMIT 200",
      [row.char_id]
    );
    const inventory = [];
    const equipment = {};
    for (const item of invRows) {
      if (Number(item.equip) > 0) {
        if (Number(item.equip) & 0x0002) equipment.weapon = Number(item.nameid);
        else if (Number(item.equip) & 0x0010) equipment.armor = Number(item.nameid);
        else if (Number(item.equip) & 0x0020) equipment.shield = Number(item.nameid);
        else if (Number(item.equip) & 0x0004) equipment.garment = Number(item.nameid);
        else if (Number(item.equip) & 0x0040) equipment.shoes = Number(item.nameid);
        else if (Number(item.equip) & 0x0100) equipment.head_top = Number(item.nameid);
      } else {
        inventory.push({ itemId: Number(item.nameid), qty: Math.max(1, Number(item.amount) || 1) });
      }
    }

    characters.push({
      id: `ra_${row.char_id}`,
      rathenaCharId: Number(row.char_id),
      accountId: String(accountId),
      kind: "player",
      name: String(row.name),
      job: RATHENA_CLASS_TO_JOB[Number(row.class)] || "novice",
      sex,
      hairId: Number(row.hair) || 1,
      baseLv: Number(row.base_level) || 1,
      jobLv: Number(row.job_level) || 1,
      baseExp: Number(row.base_exp) || 0,
      jobExp: Number(row.job_exp) || 0,
      zeny: Number(row.zeny) || 0,
      statPoints: Number(row.status_point) || 0,
      skillPoints: Number(row.skill_point) || 0,
      stats: {
        str: Number(row.str) || 5,
        agi: Number(row.agi) || 5,
        vit: Number(row.vit) || 5,
        int: Number(row.int) || 5,
        dex: Number(row.dex) || 5,
        luk: Number(row.luk) || 5
      },
      equipment,
      inventory,
      map: String(row.last_map || "prontera").toLowerCase(),
      saveMap: String(row.save_map || "prontera").toLowerCase(),
      saveX: Number(row.save_x) || 156,
      saveY: Number(row.save_y) || 184,
      x: Number(row.last_x) || 156,
      y: Number(row.last_y) || 184,
      targetX: Number(row.last_x) || 156,
      targetY: Number(row.last_y) || 184,
      dir: 0,
      action: "idle",
      hp: Number(row.hp) || 100,
      maxHp: Number(row.max_hp) || 100,
      sp: Number(row.sp) || 30,
      maxSp: Number(row.max_sp) || 30,
      partyId: null,
      gmLevel: Number(account?.group_id || 0) >= 99 ? 99 : 0
    });
  }

  return characters;
}

export async function saveRathenaCharacter(accountId, char) {
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    return { saved: false, reason: "no_rathena_account" };
  }
  const activePool = getRathenaPool();
  if (!activePool) {
    return { saved: false, reason: "rathena_not_configured" };
  }

  const classId = JOB_TO_RATHENA_CLASS[char.job] ?? 0;
  const conn = await activePool.getConnection();
  try {
    await conn.beginTransaction();
    let charId = char.rathenaCharId;
    if (!charId) {
      const [existing] = await conn.execute(
        "SELECT char_id FROM `char` WHERE account_id = ? AND name = ? LIMIT 1",
        [accountId, char.name]
      );
      if (existing[0]?.char_id) {
        charId = Number(existing[0].char_id);
      } else {
        const [slotRows] = await conn.execute(
          "SELECT COALESCE(MAX(char_num), -1) + 1 AS next_slot FROM `char` WHERE account_id = ?",
          [accountId]
        );
        const charNum = Number(slotRows[0]?.next_slot || 0);
        const [ins] = await conn.execute(
          `INSERT INTO \`char\`
           (account_id, char_num, name, class, base_level, job_level, base_exp, job_exp, zeny,
            str, agi, vit, \`int\`, dex, luk, max_hp, hp, max_sp, sp, status_point, skill_point,
            hair, last_map, last_x, last_y, save_map, save_x, save_y)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            accountId,
            charNum,
            char.name,
            classId,
            char.baseLv,
            char.jobLv,
            char.baseExp,
            char.jobExp,
            char.zeny,
            char.stats.str,
            char.stats.agi,
            char.stats.vit,
            char.stats.int,
            char.stats.dex,
            char.stats.luk,
            char.maxHp,
            char.hp,
            char.maxSp,
            char.sp,
            char.statPoints,
            char.skillPoints,
            char.hairId || 1,
            char.map,
            Math.round(char.x),
            Math.round(char.y),
            char.saveMap || "prontera",
            Math.round(char.saveX || 156),
            Math.round(char.saveY || 184)
          ]
        );
        charId = Number(ins.insertId);
      }
      char.rathenaCharId = charId;
    } else {
      await conn.execute(
        `UPDATE \`char\`
         SET class = ?, base_level = ?, job_level = ?, base_exp = ?, job_exp = ?, zeny = ?,
             str = ?, agi = ?, vit = ?, \`int\` = ?, dex = ?, luk = ?,
             max_hp = ?, hp = ?, max_sp = ?, sp = ?, status_point = ?, skill_point = ?,
             last_map = ?, last_x = ?, last_y = ?, save_map = ?, save_x = ?, save_y = ?
         WHERE char_id = ? AND account_id = ?`,
        [
          classId,
          char.baseLv,
          char.jobLv,
          char.baseExp,
          char.jobExp,
          char.zeny,
          char.stats.str,
          char.stats.agi,
          char.stats.vit,
          char.stats.int,
          char.stats.dex,
          char.stats.luk,
          char.maxHp,
          char.hp,
          char.maxSp,
          char.sp,
          char.statPoints,
          char.skillPoints,
          char.map,
          Math.round(char.x),
          Math.round(char.y),
          char.saveMap || "prontera",
          Math.round(char.saveX || 156),
          Math.round(char.saveY || 184),
          charId,
          accountId
        ]
      );
    }

    await conn.execute("DELETE FROM `inventory` WHERE char_id = ?", [charId]);
    for (const slot of char.inventory || []) {
      await conn.execute(
        "INSERT INTO `inventory` (char_id, nameid, amount, equip, identify) VALUES (?, ?, ?, 0, 1)",
        [charId, Number(slot.itemId), Math.max(1, Number(slot.qty) || 1)]
      );
    }
    const slotMask = {
      weapon: 0x0002,
      garment: 0x0004,
      armor: 0x0010,
      shield: 0x0020,
      shoes: 0x0040,
      head_top: 0x0100
    };
    for (const [eqSlot, itemId] of Object.entries(char.equipment || {})) {
      if (!itemId || !slotMask[eqSlot]) continue;
      await conn.execute(
        "INSERT INTO `inventory` (char_id, nameid, amount, equip, identify) VALUES (?, ?, 1, ?, 1)",
        [charId, Number(itemId), slotMask[eqSlot]]
      );
    }

    await conn.commit();
    return { saved: true, charId };
  } catch (err) {
    await conn.rollback().catch(() => {});
    return { saved: false, reason: err.message };
  } finally {
    conn.release();
  }
}

export async function deleteRathenaCharacter(accountId, rathenaCharId) {
  if (!Number.isSafeInteger(accountId) || accountId <= 0 || !Number.isSafeInteger(rathenaCharId) || rathenaCharId <= 0) {
    return { deleted: false };
  }
  const activePool = getRathenaPool();
  if (!activePool) return { deleted: false };
  await activePool.execute("DELETE FROM `inventory` WHERE char_id = ?", [rathenaCharId]);
  await activePool.execute("DELETE FROM `char` WHERE char_id = ? AND account_id = ?", [rathenaCharId, accountId]);
  return { deleted: true };
}

export async function closeRathenaPool() {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}
