import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkRathenaDatabase,
  deleteRathenaCharacter,
  findRathenaAccount,
  isRathenaConfigured,
  loadRathenaCharacters,
  saveRathenaCharacter
} from "./rathena-db.js";
import { GameWorldServer } from "./game-world.js";
import { getTigrisConfig, TigrisMultipartService } from "./tigris-s3.js";
import { createTigrisRouter } from "./tigris-routes.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const supabaseUrl = (process.env.SUPABASE_URL || "").trim().replace(/\/$/, "");
const publishableKey = (process.env.SUPABASE_PUBLISHABLE_KEY || "").trim();
const secretKey = (process.env.SUPABASE_SECRET_KEY || "").trim();
const bgmBucket = (process.env.TIGRIS_BGM_BUCKET || "ragnarok-game-asset").trim();
// BGM uses its own bucket-scoped credentials. Never fall back to the GRF bucket key.
const bgmTigrisConfig = getTigrisConfig({
  ...process.env,
  TIGRIS_BUCKET: bgmBucket,
  TIGRIS_ENDPOINT: process.env.TIGRIS_BGM_ENDPOINT || "https://t3.storage.dev",
  TIGRIS_REGION: "auto",
  TIGRIS_ACCESS_KEY_ID: process.env.TIGRIS_BGM_ACCESS_KEY_ID || "",
  TIGRIS_SECRET_ACCESS_KEY: process.env.TIGRIS_BGM_SECRET_ACCESS_KEY || "",
  AWS_ACCESS_KEY_ID: "",
  AWS_SECRET_ACCESS_KEY: ""
});
const bgmTigris = new TigrisMultipartService({ config: bgmTigrisConfig });
async function probeBgmStorage() {
  if (!bgmTigris.config.configured) {
    return {
      status: "not_configured",
      bucket: bgmBucket,
      error: bgmTigris.config.validationError || "Tigris credentials are not configured"
    };
  }
  try {
    const result = await bgmTigris.getObjectRange({ key: "BGM-SYSTEM.zip", start: 0, end: 0 });
    result.body?.destroy?.();
    const total = Number(result.contentRange?.split("/").pop());
    return {
      status: "readable",
      bucket: bgmBucket,
      key: "BGM-SYSTEM.zip",
      sizeBytes: Number.isFinite(total) ? total : null,
      testedBytes: 1
    };
  } catch (error) {
    const httpStatus = Number(error?.$metadata?.httpStatusCode || error?.status || 0);
    return {
      status: httpStatus === 403 ? "access_denied" : httpStatus === 404 ? "not_found" : "error",
      bucket: bgmBucket,
      key: "BGM-SYSTEM.zip",
      httpStatus: httpStatus || null,
      code: error?.name || null
    };
  }
}
const handleTigrisRoute = createTigrisRouter({
  authenticateToken,
  isProduction,
  supabaseUrl
});

const json = (res, status, data) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};
async function supabase(pathname, { token, method = "GET", body, privileged = false } = {}) {
  if (!supabaseUrl || !publishableKey || (privileged && !secretKey)) throw new Error("Supabase server environment is incomplete");
  const headers = {
    apikey: privileged ? secretKey : publishableKey,
    "Content-Type": "application/json"
  };
  if (!privileged) headers.Authorization = `Bearer ${token || publishableKey}`;
  if (method === "POST" && pathname.includes("on_conflict=")) headers.Prefer = "resolution=merge-duplicates,return=minimal";
  const response = await fetch(`${supabaseUrl}${pathname}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  if (!response.ok) {
    const error = new Error(data?.msg || data?.message || data?.error_description || "Supabase request failed");
    error.status = response.status;
    throw error;
  }
  return data;
}
async function authenticateToken(token) {
  if (!token || !supabaseUrl || !publishableKey) return null;
  try {
    const user = await supabase("/auth/v1/user", { token });
    return user?.id ? { user, token } : null;
  } catch { return null; }
}
async function authenticate(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  return authenticateToken(token);
}
async function getProfile(userId, email = "", token = "") {
  if (!supabaseUrl || !publishableKey || !token) return null;
  const query = `/rest/v1/ro_player_profiles?select=user_id,rathena_account_id,display_name&user_id=eq.${encodeURIComponent(userId)}&limit=1`;
  let rows = await supabase(query, { token });
  let profile = rows?.[0] || null;

  if (!profile) {
    // Provision a stable profile using the player's own JWT and owner-scoped RLS.
    const localPart = String(email || "").split("@")[0] || "Player";
    const safeBase = localPart.normalize("NFKD").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 15) || "Player";
    const displayName = `${safeBase}_${String(userId).replace(/-/g, "").slice(-8)}`.slice(0, 24);
    try {
      await supabase("/rest/v1/ro_player_profiles", {
        token, method: "POST", body: { user_id: userId, display_name: displayName }
      });
    } catch {
      // A concurrent login may have created the row; re-read before failing.
      rows = await supabase(query, { token });
      profile = rows?.[0] || null;
      if (!profile) throw new Error("สร้างโปรไฟล์ผู้เล่นไม่สำเร็จ");
    }
    if (!profile) {
      rows = await supabase(query, { token });
      profile = rows?.[0] || null;
    }
  }

  if (profile?.display_name) {
    const directoryQuery = `/rest/v1/ro_player_directory?select=user_id&user_id=eq.${encodeURIComponent(userId)}&limit=1`;
    const directoryRows = await supabase(directoryQuery, { token });
    if (!directoryRows?.length) {
      await supabase("/rest/v1/ro_player_directory", {
        token, method: "POST",
        body: { user_id: userId, display_name: profile.display_name }
      });
    }
  }
  return profile;
}
async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 8192) throw new Error("Request body too large");
  }
  return raw ? JSON.parse(raw) : {};
}
async function api(req, res, url) {
  if (url.pathname === "/api/health" && req.method === "GET") {
    const supabaseConfigured = Boolean(supabaseUrl && publishableKey);
    const supabaseAdminConfigured = Boolean(supabaseUrl && publishableKey && secretKey);
    const tigrisCfg = getTigrisConfig();
    const bgmStorage = await probeBgmStorage();
    return json(res, 200, {
      ok: true,
      service: "ragnarok-browser-online-api",
      productionMode: isProduction,
      localAuthAllowed: !isProduction && !(supabaseUrl && publishableKey),
      supabaseConfigured,
      supabaseAdminConfigured,
      supabaseAuthConfigured: Boolean(supabaseUrl && publishableKey),
      characterPersistenceConfigured: Boolean(supabaseUrl && publishableKey),
      rathenaCredentialsPresent: isRathenaConfigured(),
      tigrisConfigured: tigrisCfg.configured,
      tigrisBucket: tigrisCfg.bucket,
      tigrisEndpoint: tigrisCfg.endpoint,
      bgmStorage
    });
  }
  if (await handleTigrisRoute(req, res, url)) return;
  if (url.pathname === "/api/announcements" && req.method === "GET") {
    try {
      const rows = await supabase("/rest/v1/ro_announcements?select=id,title,body,published_at&published=eq.true&order=published_at.desc&limit=20", { privileged: true });
      return json(res, 200, { announcements: rows || [] });
    } catch (error) { return json(res, error.status || 503, { error: error.message }); }
  }
  if (url.pathname.startsWith("/api/")) {
    const auth = await authenticate(req);
    if (!auth) return json(res, 401, { error: "กรุณาเข้าสู่ระบบใหม่" });
    if (url.pathname === "/api/me" && req.method === "GET") {
      try {
        const rows = await supabase(`/rest/v1/ro_player_profiles?select=user_id,rathena_account_id,display_name&user_id=eq.${encodeURIComponent(auth.user.id)}&limit=1`, { token: auth.token });
        return json(res, 200, { user: { id: auth.user.id, email: auth.user.email }, profile: rows?.[0] || null, rathenaLinked: Boolean(rows?.[0]?.rathena_account_id) });
      } catch (error) { return json(res, error.status || 503, { error: error.message }); }
    }
    if (url.pathname === "/api/rathena/status" && req.method === "GET") {
      try {
        const status = await checkRathenaDatabase();
        if (!status.connected) {
          return json(res, 503, {
            connected: false,
            error: "ยังไม่ได้ตั้งค่าฐานข้อมูล rAthena MySQL"
          });
        }
        return json(res, 200, { connected: status.connected, databaseVersion: status.version });
      } catch {
        return json(res, 503, { connected: false, error: "เชื่อมต่อฐานข้อมูล rAthena ไม่สำเร็จ หรือยังไม่ได้ตั้งค่า MySQL" });
      }
    }
    if (url.pathname === "/api/rathena/account" && req.method === "GET") {
      try {
        const profiles = await supabase("/rest/v1/ro_player_profiles?select=rathena_account_id&user_id=eq." + encodeURIComponent(auth.user.id) + "&limit=1", { token: auth.token });
        const accountId = profiles?.[0]?.rathena_account_id;
        if (!accountId) return json(res, 404, { linked: false, error: "บัญชี Supabase นี้ยังไม่ได้ผูกกับ rAthena" });
        const account = await findRathenaAccount(accountId);
        if (!account) return json(res, 404, { linked: true, accountFound: false, error: "ไม่พบบัญชีใน rAthena login table" });
        return json(res, 200, { linked: true, accountFound: true, account: { account_id: account.account_id, userid: account.userid, sex: account.sex, group_id: account.group_id, state: account.state, lastlogin: account.lastlogin } });
      } catch {
        return json(res, 503, { error: "อ่านข้อมูลบัญชี rAthena ไม่สำเร็จ กรุณาตรวจสอบการตั้งค่าและโครงสร้างฐานข้อมูล" });
      }
    }
    if (url.pathname === "/api/friends" && req.method === "GET") {
      try {
        const uid = encodeURIComponent(auth.user.id);
        const links = await supabase(`/rest/v1/ro_friend_links?select=id,requester_id,addressee_id,status,created_at,updated_at&or=(requester_id.eq.${uid},addressee_id.eq.${uid})&order=created_at.desc&limit=100`, { token: auth.token });
        const otherIds = [...new Set((links || []).map(row => row.requester_id === auth.user.id ? row.addressee_id : row.requester_id))];
        if (!otherIds.length) return json(res, 200, { friends: [] });
        const inList = otherIds.join(",");
        const [profiles, presence] = await Promise.all([
          supabase(`/rest/v1/ro_player_directory?select=user_id,display_name&user_id=in.(${inList})`, { token: auth.token }),
          supabase(`/rest/v1/ro_presence?select=user_id,character_name,map_name,presence_state,last_seen_at&user_id=in.(${inList})`, { token: auth.token })
        ]);
        const profileById = new Map((profiles || []).map(row => [row.user_id, row]));
        const presenceById = new Map((presence || []).map(row => [row.user_id, row]));
        const friends = (links || []).map(link => {
          const otherId = link.requester_id === auth.user.id ? link.addressee_id : link.requester_id;
          return {
            ...link,
            direction: link.requester_id === auth.user.id ? "outgoing" : "incoming",
            other: {
              user_id: otherId,
              display_name: profileById.get(otherId)?.display_name || "ผู้เล่น",
              ...(() => {
                const current = presenceById.get(otherId);
                if (!current) return { presence_state: "offline", character_name: null, map_name: null, last_seen_at: null };
                const lastSeen = Date.parse(current.last_seen_at || "");
                const fresh = Number.isFinite(lastSeen) && Date.now() - lastSeen <= 90_000;
                const online = fresh && current.presence_state === "online";
                return {
                  ...current,
                  presence_state: online ? "online" : fresh && current.presence_state === "selecting_character" ? "selecting_character" : "offline",
                  character_name: online ? current.character_name : null,
                  map_name: online ? current.map_name : null
                };
              })()
            }
          };
        });
        return json(res, 200, { friends });
      } catch (error) { return json(res, error.status || 503, { error: error.message }); }
    }
    if (url.pathname === "/api/friends" && req.method === "POST") {
      try {
        const input = await readBody(req);
        const uid = auth.user.id;
        const action = String(input.action || "request");
        if (action === "accept" || action === "decline") {
          const id = typeof input.id === "string" ? input.id.trim() : "";
          if (!/^[0-9a-f-]{36}$/i.test(id)) return json(res, 400, { error: "คำขอเพื่อนไม่ถูกต้อง" });
          const rows = await supabase(`/rest/v1/ro_friend_links?select=id&${new URLSearchParams({ id: `eq.${id}`, addressee_id: `eq.${uid}`, status: "eq.pending" }).toString()}`, { token: auth.token });
          if (!rows?.length) return json(res, 404, { error: "ไม่พบคำขอเพื่อนนี้ หรือคำขอถูกจัดการไปแล้ว" });
          if (action === "accept") {
            await supabase(`/rest/v1/ro_friend_links?id=eq.${encodeURIComponent(id)}&addressee_id=eq.${encodeURIComponent(uid)}&status=eq.pending`, {
              token: auth.token, method: "PATCH", body: { status: "accepted", updated_at: new Date().toISOString() }
            });
          } else {
            await supabase(`/rest/v1/ro_friend_links?id=eq.${encodeURIComponent(id)}&addressee_id=eq.${encodeURIComponent(uid)}&status=eq.pending`, {
              token: auth.token, method: "DELETE"
            });
          }
          return json(res, 200, { ok: true, action });
        }
        if (action === "remove") {
          const id = typeof input.id === "string" ? input.id.trim() : "";
          if (!/^[0-9a-f-]{36}$/i.test(id)) return json(res, 400, { error: "รายการเพื่อนไม่ถูกต้อง" });
          const rows = await supabase(`/rest/v1/ro_friend_links?select=id&${new URLSearchParams({ id: `eq.${id}`, or: `(requester_id.eq.${uid},addressee_id.eq.${uid})` }).toString()}`, { token: auth.token });
          if (!rows?.length) return json(res, 404, { error: "ไม่พบรายการเพื่อนนี้" });
          await supabase(`/rest/v1/ro_friend_links?id=eq.${encodeURIComponent(id)}&or=(requester_id.eq.${encodeURIComponent(uid)},addressee_id.eq.${encodeURIComponent(uid)})`, { token: auth.token, method: "DELETE" });
          return json(res, 200, { ok: true, action });
        }
        const displayName = typeof input.display_name === "string" ? input.display_name.trim().slice(0, 24) : "";
        if (!displayName) return json(res, 400, { error: "กรุณาระบุชื่อตัวละคร/ชื่อผู้เล่น" });
        const matches = await supabase(`/rest/v1/ro_player_directory?select=user_id,display_name&display_name=eq.${encodeURIComponent(displayName)}&limit=2`, { token: auth.token });
        if (!matches?.length) return json(res, 404, { error: "ไม่พบชื่อผู้เล่นนี้" });
        if (matches.length > 1) return json(res, 409, { error: "พบชื่อซ้ำ กรุณาใช้ชื่อที่ไม่ซ้ำกัน" });
        const targetId = matches[0].user_id;
        if (targetId === uid) return json(res, 400, { error: "ไม่สามารถเพิ่มตัวเองเป็นเพื่อนได้" });
        const pairFilter = `or=(and(requester_id.eq.${encodeURIComponent(uid)},addressee_id.eq.${encodeURIComponent(targetId)}),and(requester_id.eq.${encodeURIComponent(targetId)},addressee_id.eq.${encodeURIComponent(uid)}))`;
        const existing = await supabase(`/rest/v1/ro_friend_links?select=id,requester_id,addressee_id,status&${pairFilter}`, { token: auth.token });
        const reversePending = (existing || []).find(row => row.requester_id === targetId && row.addressee_id === uid && row.status === "pending");
        if (reversePending) {
          await supabase(`/rest/v1/ro_friend_links?id=eq.${encodeURIComponent(reversePending.id)}&addressee_id=eq.${encodeURIComponent(uid)}&status=eq.pending`, {
            token: auth.token, method: "PATCH", body: { status: "accepted", updated_at: new Date().toISOString() }
          });
          return json(res, 200, { ok: true, action: "accepted_existing_request" });
        }
        if ((existing || []).some(row => row.status === "accepted")) return json(res, 409, { error: "ผู้เล่นนี้เป็นเพื่อนอยู่แล้ว" });
        if ((existing || []).some(row => row.status === "pending")) return json(res, 409, { error: "ส่งคำขอไปแล้ว กำลังรอการตอบรับ" });
        await supabase("/rest/v1/ro_friend_links", {
          token: auth.token, method: "POST",
          body: { requester_id: uid, addressee_id: targetId }
        });
        return json(res, 200, { ok: true, action: "requested" });
      } catch (error) { return json(res, error.status || 503, { error: error.message }); }
    }
    if (url.pathname === "/api/announcements" && req.method === "POST") {
      try {
        const gmEmails = (process.env.GM_EMAILS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
        const isGm = Boolean(auth.user.email && gmEmails.includes(auth.user.email.toLowerCase()));
        if (!isGm) return json(res, 403, { error: "ต้องมีสิทธิ์ GM เพื่อเผยแพร่ประกาศ" });
        const input = await readBody(req);
        const title = String(input.title || "").trim().slice(0, 120);
        const body = String(input.body || "").trim().slice(0, 5000);
        if (!title || !body) return json(res, 400, { error: "กรุณาระบุหัวข้อและข้อความประกาศ" });
        await supabase("/rest/v1/ro_announcements", {
          privileged: true,
          method: "POST",
          body: { title, body, created_by: auth.user.id, published: true, published_at: new Date().toISOString() }
        });
        return json(res, 200, { ok: true });
      } catch (error) { return json(res, error.status || 503, { error: error.message }); }
    }
    if (url.pathname === "/api/presence" && req.method === "POST") {
      try {
        const input = await readBody(req);
        const state = ["online", "offline", "selecting_character"].includes(input.presence_state) ? input.presence_state : "online";
        await supabase("/rest/v1/ro_presence?on_conflict=user_id", { token: auth.token, method: "POST", body: { user_id: auth.user.id, character_name: typeof input.character_name === "string" ? input.character_name.slice(0, 24) : null, map_name: typeof input.map_name === "string" ? input.map_name.slice(0, 32) : null, presence_state: state, last_seen_at: new Date().toISOString() } });
        return json(res, 200, { ok: true });
      } catch (error) { return json(res, error.status || 503, { error: error.message }); }
    }
    return json(res, 404, { error: "ไม่พบ API endpoint" });
  }
  return json(res, 404, { error: "Not found" });
}
const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".css":"text/css; charset=utf-8", ".json":"application/json; charset=utf-8", ".svg":"image/svg+xml", ".png":"image/png", ".webp":"image/webp", ".woff2":"font/woff2", ".ico":"image/x-icon" };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    const candidate = path.resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!candidate.startsWith(root + path.sep) && candidate !== root) return json(res, 403, { error: "Forbidden" });
    let file = candidate;
    try { if ((await stat(file)).isDirectory()) file = path.join(file, "index.html"); }
    catch { file = path.join(root, "index.html"); }
    const content = await readFile(file);
    res.writeHead(200, { "content-type": mime[path.extname(file)] || "application/octet-stream" });
    res.end(content);
  } catch (error) {
    json(res, 500, { error: "Internal server error" });
  }
});

const gameWorld = new GameWorldServer({
  authenticateToken,
  supabaseRequest: supabase,
  findRathenaAccount,
  getProfile,
  rathenaDb: {
    isRathenaConfigured,
    loadRathenaCharacters,
    saveRathenaCharacter,
    deleteRathenaCharacter
  }
});
gameWorld.attach(server);

server.listen(port, "0.0.0.0", () => console.log(`Ragnarok Browser Online API & WebSocket Gateway listening on :${port}`));
