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
import { BgmArchive } from "./bgm-archive.js";
import { checkTigrisGrfArchives } from "./robrowser-grf-check.js";
import { TigrisGrfRemoteClient, handleTigrisGrfAssetRequest } from "./robrowser-tigris-remote-client.js";
import { attachRathenaWebSocketProxy } from "./robrowser-ws-proxy.js";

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
const grfTigris = new TigrisMultipartService({ config: getTigrisConfig() });
const roBrowserRemoteClient = new TigrisGrfRemoteClient(grfTigris);
const bgmTigris = new TigrisMultipartService({ config: bgmTigrisConfig });
const bgmArchive = new BgmArchive(bgmTigris);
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
async function getProfile(userId) {
  if (!supabaseUrl || !secretKey) return null;
  const rows = await supabase(`/rest/v1/ro_player_profiles?select=user_id,rathena_account_id,display_name&user_id=eq.${encodeURIComponent(userId)}&limit=1`, { privileged: true });
  return rows?.[0] || null;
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
  if (url.pathname === "/api/robrowser/grf-check" && req.method === "GET") {
    const auth = await authenticate(req);
    if (!auth?.user) return json(res, 401, { error: "กรุณาเข้าสู่ระบบก่อนตรวจสอบไฟล์เกม" });
    if (!grfTigris.config.configured) {
      return json(res, 503, { error: "ยังไม่ได้ตั้งค่า Tigris GRF bucket", configured: false });
    }
    try {
      const result = await checkTigrisGrfArchives(grfTigris);
      return json(res, 200, result);
    } catch (error) {
      return json(res, error.status || 502, {
        error: "ตรวจสอบ GRF จาก Tigris ไม่สำเร็จ",
        code: error?.name || "StorageError"
      });
    }
  }
  if (url.pathname === "/api/bgm/manifest" && req.method === "GET") {
    try {
      const manifest = await bgmArchive.getManifest();
      const { _entries, ...publicManifest } = manifest;
      return json(res, 200, publicManifest);
    } catch (error) {
      return json(res, error.status || 503, { error: error.message || "อ่านคลัง BGM ไม่สำเร็จ" });
    }
  }
  if (url.pathname === "/api/bgm/track" && req.method === "GET") {
    try {
      const track = await bgmArchive.getTrack(url.searchParams.get("name"));
      res.writeHead(200, {
        "content-type": track.contentType,
        "content-length": String(track.size),
        "cache-control": "public, max-age=3600",
        "content-disposition": "inline"
      });
      return res.end(track.body);
    } catch (error) {
      return json(res, error.status || 500, { error: error.message || "โหลดเพลงไม่สำเร็จ" });
    }
  }
  if (url.pathname === "/api/health" && req.method === "GET") {
    const supabaseConfigured = Boolean(supabaseUrl && publishableKey && secretKey);
    const tigrisCfg = getTigrisConfig();
    const bgmStorage = await probeBgmStorage();
    return json(res, 200, {
      ok: true,
      service: "ragnarok-browser-online-api",
      productionMode: isProduction,
      localAuthAllowed: !isProduction && !(supabaseUrl && publishableKey),
      supabaseConfigured,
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
        const rows = await supabase(`/rest/v1/ro_player_profiles?select=user_id,rathena_account_id,display_name&user_id=eq.${encodeURIComponent(auth.user.id)}&limit=1`, { privileged: true });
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
        const profiles = await supabase("/rest/v1/ro_player_profiles?select=rathena_account_id&user_id=eq." + encodeURIComponent(auth.user.id) + "&limit=1", { privileged: true });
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
        const rows = await supabase(`/rest/v1/ro_friend_links?select=id,requester_id,addressee_id,status,created_at&or=(requester_id.eq.${uid},addressee_id.eq.${uid})&order=created_at.desc&limit=100`, { privileged: true });
        return json(res, 200, { friends: rows || [] });
      } catch (error) { return json(res, error.status || 503, { error: error.message }); }
    }
    if (url.pathname === "/api/friends" && req.method === "POST") {
      try {
        const input = await readBody(req);
        if (input.action === "accept" && typeof input.id === "string") {
          await supabase(`/rest/v1/ro_friend_links?id=eq.${encodeURIComponent(input.id)}&addressee_id=eq.${encodeURIComponent(auth.user.id)}`, {
            privileged: true,
            method: "PATCH",
            body: { status: "accepted", updated_at: new Date().toISOString() }
          });
          return json(res, 200, { ok: true });
        }
        const addresseeId = typeof input.addressee_id === "string" ? input.addressee_id.trim() : "";
        if (!addresseeId || addresseeId === auth.user.id) return json(res, 400, { error: "UUID ผู้เล่นไม่ถูกต้อง" });
        await supabase("/rest/v1/ro_friend_links", {
          privileged: true,
          method: "POST",
          body: { requester_id: auth.user.id, addressee_id: addresseeId, status: "pending" }
        });
        return json(res, 200, { ok: true });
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
        const profile = await supabase(`/rest/v1/ro_player_profiles?select=rathena_account_id&user_id=eq.${encodeURIComponent(auth.user.id)}&limit=1`, { privileged: true });
        if (!profile?.[0]?.rathena_account_id) return json(res, 409, { error: "บัญชียังไม่ได้เชื่อมกับ rAthena" });
        await supabase("/rest/v1/ro_presence?on_conflict=user_id", { privileged: true, method: "POST", body: { user_id: auth.user.id, character_name: typeof input.character_name === "string" ? input.character_name.slice(0, 24) : null, map_name: typeof input.map_name === "string" ? input.map_name.slice(0, 32) : null, presence_state: state, last_seen_at: new Date().toISOString() } });
        return json(res, 200, { ok: true });
      } catch (error) { return json(res, error.status || 503, { error: error.message }); }
    }
    return json(res, 404, { error: "ไม่พบ API endpoint" });
  }
  return json(res, 404, { error: "Not found" });
}
const mime = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".css":"text/css; charset=utf-8", ".json":"application/json; charset=utf-8", ".svg":"image/svg+xml", ".png":"image/png", ".webp":"image/webp", ".woff2":"font/woff2", ".ico":"image/x-icon", ".webmanifest":"application/manifest+json", ".wasm":"application/wasm", ".mp3":"audio/mpeg", ".ogg":"audio/ogg", ".wav":"audio/wav" };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/robrowser/Config.local.js" && req.method === "GET") {
      const forwardedProto = String(req.headers["x-forwarded-proto"] || "https").split(",")[0].trim();
      const protocol = forwardedProto === "http" ? "http" : "https";
      const host = String(req.headers.host || "").replace(/[^a-zA-Z0-9.:-]/g, "");
      const origin = host ? `${protocol}://${host}` : "";
      const wsOrigin = origin ? origin.replace(/^http/, "ws") : "";
      const publicAddress = String(process.env.RO_PUBLIC_HOST || process.env.RATHENA_PUBLIC_ADDRESS || "").trim();
      const loginPort = Number(process.env.RO_LOGIN_PORT || process.env.RATHENA_LOGIN_PORT || 6900);
      const packetverRaw = Number(process.env.RO_PACKETVER || process.env.RATHENA_PACKETVER || 20120410);
      const packetver = Number.isInteger(packetverRaw) && packetverRaw >= 20030000 && packetverRaw <= 20301231 ? packetverRaw : 20120410;
      const renewal = String(process.env.RO_RENEWAL || process.env.RATHENA_RENEWAL || "false").toLowerCase() === "true";
      const servers = publicAddress && Number.isInteger(loginPort) && loginPort > 0 && loginPort <= 65535 ? [{
        display: process.env.RO_SERVER_NAME || process.env.RATHENA_SERVER_NAME || "Ragnarok Online",
        desc: "Official game server",
        address: publicAddress,
        port: loginPort,
        version: 25,
        langtype: 12,
        packetver,
        renewal,
        socketProxy: wsOrigin + "/ws/",
        worldMapSettings: { episode: 12 },
        packetKeys: false,
        adminList: []
      }] : [];
      const config = {
        servers,
        remoteClient: origin + "/",
        skipIntro: true,
        skipServerList: servers.length === 1,
        development: false,
        saveFiles: true
      };
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store"
      });
      res.end("window.ROConfigLocal = " + JSON.stringify(config) + ";");
      return;
    }
    if (await handleTigrisGrfAssetRequest(req, res, url, roBrowserRemoteClient)) return;
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    const decodedPath = decodeURIComponent(url.pathname);
    const staticRoot = decodedPath === "/robrowser" || decodedPath.startsWith("/robrowser/")
      ? path.join(root, "robrowser")
      : root;
    const relativePath = staticRoot === root ? decodedPath : decodedPath.slice("/robrowser".length);
    const candidate = path.resolve(staticRoot, `.${relativePath}`);
    if (!candidate.startsWith(staticRoot + path.sep) && candidate !== staticRoot) return json(res, 403, { error: "Forbidden" });
    let file = candidate;
    try { if ((await stat(file)).isDirectory()) file = path.join(file, "index.html"); }
    catch {
      if (staticRoot !== root) return json(res, 404, { error: "roBrowserLegacy build not found. Run npm run build:robrowser." });
      file = path.join(root, "index.html");
    }
    const content = await readFile(file);
    res.writeHead(200, {
      "content-type": mime[path.extname(file)] || "application/octet-stream",
      "cache-control": staticRoot === root ? "no-cache" : "public, max-age=3600"
    });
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
attachRathenaWebSocketProxy(server);

server.listen(port, "0.0.0.0", () => console.log(`Ragnarok Browser Online API & WebSocket Gateway listening on :${port}`));
