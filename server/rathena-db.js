import mysql from "mysql2/promise";

let pool;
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
  if (!pool) {
    try {
      pool = mysql.createPool(config());
    } catch {
      console.warn("[AI Studio] rAthena MySQL not configured — mock pool active");
      pool = {
        query: async () => [[], []],
        execute: async () => [[], []],
        end: async () => {}
      };
    }
  }
  return pool;
}
export async function checkRathenaDatabase() {
  const [rows] = await getRathenaPool().query("SELECT VERSION() AS version, DATABASE() AS database_name");
  if (!rows || !rows[0]) {
    return { connected: false, version: null, database: null };
  }
  return { connected: true, version: rows[0].version, database: rows[0].database_name };
}
export async function findRathenaAccount(accountId) {
  if (!Number.isSafeInteger(accountId) || accountId <= 0) throw new Error("Invalid rAthena account ID");
  // Read-only lookup against the standard rAthena login table. Never returns password hashes.
  const [rows] = await getRathenaPool().execute(
    "SELECT account_id, userid, sex, group_id, state, lastlogin FROM login WHERE account_id = ? LIMIT 1",
    [accountId]
  );
  return rows[0] || null;
}
export async function closeRathenaPool() {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}
