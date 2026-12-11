import crypto from "node:crypto";
import { TIGRIS_PART_SIZE_BYTES, TigrisMultipartService, getTigrisConfig } from "./tigris-s3.js";

const MAX_JSON_BODY = 16384;
const MAX_UPLOAD_PART_BYTES = TIGRIS_PART_SIZE_BYTES + 4 * 1024 * 1024; // 64 MiB + small slack

const json = (res, status, data) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};

async function readJsonBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_JSON_BODY) {
      const err = new Error("Request body too large");
      err.status = 413;
      throw err;
    }
  }
  return raw ? JSON.parse(raw) : {};
}

function sha256Buffer(value) {
  return crypto.createHash("sha256").update(String(value)).digest();
}

function timingSafeEquals(a, b) {
  return crypto.timingSafeEqual(sha256Buffer(a), sha256Buffer(b));
}

export function createTigrisRouter({
  tigris = new TigrisMultipartService({ config: getTigrisConfig() }),
  authenticateToken,
  isProduction = process.env.NODE_ENV === "production",
  supabaseUrl = (process.env.SUPABASE_URL || "").replace(/\/$/, ""),
  env = process.env
} = {}) {
  const adminSecretRaw = String(env.ADMIN_SESSION_SECRET || "").trim();
  const sessionSecret = adminSecretRaw
    ? Buffer.from(adminSecretRaw, "utf8")
    : crypto.randomBytes(32);

  function signAdminToken(actor) {
    const payload = Buffer.from(
      JSON.stringify({
        actor,
        exp: Date.now() + 12 * 60 * 60 * 1000
      }),
      "utf8"
    ).toString("base64url");
    const sig = crypto.createHmac("sha256", sessionSecret).update(payload).digest("base64url");
    return `adm.${payload}.${sig}`;
  }

  function verifyAdminToken(token) {
    if (typeof token !== "string" || !token.startsWith("adm.")) return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [, payload, sig] = parts;
    const expectedSig = crypto.createHmac("sha256", sessionSecret).update(payload).digest("base64url");
    if (!timingSafeEquals(sig, expectedSig)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (!data?.actor || !data?.exp || Date.now() > Number(data.exp)) return null;
      return data;
    } catch {
      return null;
    }
  }

  function getGmEmails() {
    return (env.GM_EMAILS || "")
      .split(",")
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
  }

  async function authenticateAdmin(req) {
    const header = String(req.headers.authorization || "");
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token || /[\r\n\u0000-\u001f\u007f]/.test(token)) {
      return { ok: false, status: 401, error: "กรุณายืนยันตัวตนผู้ดูแลระบบก่อนใช้งาน" };
    }

    const adminSession = verifyAdminToken(token);
    if (adminSession) {
      return { ok: true, mode: "admin-token", actor: adminSession.actor };
    }

    if (authenticateToken) {
      const auth = await authenticateToken(token);
      if (auth?.user) {
        const email = (auth.user.email || "").toLowerCase();
        if (email && getGmEmails().includes(email)) {
          return { ok: true, mode: "supabase-gm", actor: auth.user.email };
        }
        return { ok: false, status: 403, error: "บัญชีนี้ไม่มีสิทธิ์ GM (GM_EMAILS) สำหรับอัปโหลดไฟล์ระบบ" };
      }
    }

    return { ok: false, status: 401, error: "เซสชันผู้ดูแลระบบไม่ถูกต้องหรือหมดอายุ" };
  }

  return async function handleTigrisRoute(req, res, url) {
    const cfg = tigris.config;

    // Authenticated game clients can read only GRF archives; Tigris credentials stay server-side.
    if (url.pathname === "/api/storage/objects" && req.method === "GET") {
      const header = String(req.headers.authorization || "");
      const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      const auth = token && authenticateToken ? await authenticateToken(token) : null;
      if (!auth?.user) {
        json(res, 401, { error: "กรุณาเข้าสู่ระบบก่อนโหลดไฟล์เกม" });
        return true;
      }
      if (!cfg.configured) {
        json(res, 503, { error: "ยังไม่ได้ตั้งค่า Tigris Storage" });
        return true;
      }
      const prefix = url.searchParams.has("prefix") ? String(url.searchParams.get("prefix") || "") : "";
      if (prefix && prefix !== "archives/" && !prefix.startsWith("archives/")) {
        json(res, 400, { error: "อนุญาตให้อ่านเฉพาะไฟล์ GRF ใน root หรือโฟลเดอร์ archives/" });
        return true;
      }
      const result = await tigris.listObjects({
        prefix,
        continuationToken: url.searchParams.get("continuationToken") || null
      });
      result.objects = (result.objects || []).filter(item => {
        const key = String(item.key || "");
        return key === "data.grf" || key === "official_data.grf" ||
          (key.startsWith("archives/") && /\.(grf|gpf)$/i.test(key));
      });
      json(res, 200, result);
      return true;
    }

    if (url.pathname === "/api/storage/range" && req.method === "GET") {
      const header = String(req.headers.authorization || "");
      const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
      const auth = token && authenticateToken ? await authenticateToken(token) : null;
      if (!auth?.user) {
        json(res, 401, { error: "กรุณาเข้าสู่ระบบก่อนโหลดไฟล์เกม" });
        return true;
      }
      if (!cfg.configured) {
        json(res, 503, { error: "ยังไม่ได้ตั้งค่า Tigris Storage" });
        return true;
      }
      const key = String(url.searchParams.get("key") || "");
      const start = Number(url.searchParams.get("start"));
      const end = Number(url.searchParams.get("end"));
      const allowedRootArchive = key === "data.grf" || key === "official_data.grf";
      if (!allowedRootArchive && !(key.startsWith("archives/") && /\.(grf|gpf)$/i.test(key))) {
        json(res, 400, { error: "อนุญาตให้อ่านเฉพาะ data.grf, official_data.grf หรือ GRF/GPF ใน archives/" });
        return true;
      }
      const result = await tigris.getObjectRange({ key, start, end });
      res.writeHead(206, {
        "content-type": "application/octet-stream",
        "content-length": String(result.contentLength),
        "content-range": result.contentRange || `bytes ${start}-${end}/${result.contentLength}`,
        "accept-ranges": "bytes",
        "cache-control": "private, max-age=300",
        ...(result.etag ? { etag: result.etag } : {})
      });
      if (result.body && typeof result.body.pipe === "function") {
        result.body.on("error", () => res.destroy());
        result.body.pipe(res);
      } else if (result.body?.transformToByteArray) {
        res.end(Buffer.from(await result.body.transformToByteArray()));
      } else {
        res.end();
      }
      return true;
    }

    if (!url.pathname.startsWith("/api/admin/tigris")) return false;
    const configuredPasscode = String(env.ADMIN_UPLOAD_PASSCODE || "").trim();
    const passcodeConfigured = Boolean(configuredPasscode);

    if (url.pathname === "/api/admin/tigris/status" && req.method === "GET") {
      json(res, 200, {
        configured: cfg.configured,
        credentialError: cfg.validationError || null,
        sanitizedFields: cfg.sanitizedFields || [],
        endpoint: cfg.endpoint,
        bucket: cfg.bucket,
        region: cfg.region,
        partSizeBytes: TIGRIS_PART_SIZE_BYTES,
        passcodeConfigured,
        supabaseConfigured: Boolean(supabaseUrl),
        localDevBypassAllowed: !isProduction && !supabaseUrl && !passcodeConfigured
      });
      return true;
    }

    if (url.pathname === "/api/admin/tigris/auth" && req.method === "POST") {
      try {
        const existing = await authenticateAdmin(req);
        if (existing.ok) {
          json(res, 200, { ok: true, mode: existing.mode, actor: existing.actor });
          return true;
        }
        const input = await readJsonBody(req);
        if (configuredPasscode) {
          if (typeof input.passcode !== "string" || !input.passcode || !timingSafeEquals(input.passcode.trim(), configuredPasscode)) {
            json(res, 401, { error: "รหัสผ่าน Admin Upload ไม่ถูกต้อง" });
            return true;
          }
          json(res, 200, { ok: true, mode: "passcode", actor: "admin", token: signAdminToken("admin") });
          return true;
        }
        if (!isProduction && !supabaseUrl) {
          json(res, 200, { ok: true, mode: "local-dev", actor: "local-admin", token: signAdminToken("local-admin") });
          return true;
        }
        json(res, 403, { error: "กรุณาเข้าสู่ระบบด้วยบัญชี GM หรือกำหนด ADMIN_UPLOAD_PASSCODE บนเซิร์ฟเวอร์" });
        return true;
      } catch (err) {
        json(res, err.status || 400, { error: err.message });
        return true;
      }
    }

    const auth = await authenticateAdmin(req);
    if (!auth.ok) {
      json(res, auth.status, { error: auth.error });
      return true;
    }

    try {
      if (url.pathname === "/api/admin/tigris/overview" && req.method === "GET") {
        if (!cfg.configured) {
          json(res, 200, {
            configured: false,
            endpoint: cfg.endpoint,
            bucket: cfg.bucket,
            region: cfg.region,
            partSizeBytes: TIGRIS_PART_SIZE_BYTES,
            uploads: [],
            objects: []
          });
          return true;
        }
        const [uploadsRes, objectsRes] = await Promise.all([
          tigris.listActiveMultipartUploads(),
          tigris.listObjects()
        ]);
        json(res, 200, {
          configured: true,
          endpoint: cfg.endpoint,
          bucket: cfg.bucket,
          region: cfg.region,
          partSizeBytes: TIGRIS_PART_SIZE_BYTES,
          actor: auth.actor,
          uploads: uploadsRes.uploads,
          objects: objectsRes.objects
        });
        return true;
      }

      if (url.pathname === "/api/admin/tigris/cors" && req.method === "POST") {
        const rawOrigin = req.headers.origin || "";
        const fallbackProto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
        const host = req.headers["x-forwarded-host"] || req.headers.host || "";
        const origin = /^https?:\/\//i.test(rawOrigin) ? rawOrigin : host ? `${fallbackProto}://${host}` : "";
        const result = await tigris.ensureBucketCors([origin]);
        json(res, 200, result);
        return true;
      }

      if (url.pathname === "/api/admin/tigris/multipart/create" && req.method === "POST") {
        const input = await readJsonBody(req);
        const result = await tigris.createMultipartUpload({
          key: input.key,
          contentType: input.contentType || "application/octet-stream"
        });
        json(res, 200, result);
        return true;
      }

      if (url.pathname === "/api/admin/tigris/multipart/parts" && req.method === "GET") {
        const key = url.searchParams.get("key") || "";
        const uploadId = url.searchParams.get("uploadId") || "";
        const result = await tigris.listUploadedParts({ key, uploadId });
        json(res, 200, result);
        return true;
      }

      if (url.pathname === "/api/admin/tigris/multipart/sign-part" && req.method === "POST") {
        const input = await readJsonBody(req);
        const result = await tigris.signUploadPart({
          key: input.key,
          uploadId: input.uploadId,
          partNumber: input.partNumber
        });
        json(res, 200, result);
        return true;
      }

      if (url.pathname === "/api/admin/tigris/multipart/upload-part" && req.method === "PUT") {
        const key = url.searchParams.get("key") || "";
        const uploadId = url.searchParams.get("uploadId") || "";
        const partNumber = Number(url.searchParams.get("partNumber"));
        const contentLength = Number(req.headers["content-length"]);
        if (!Number.isFinite(contentLength) || contentLength <= 0 || contentLength > MAX_UPLOAD_PART_BYTES) {
          json(res, 400, { error: "ขนาด Content-Length ของ Part ไม่ถูกต้องหรือเกินขีดจำกัด 64MB" });
          return true;
        }
        const result = await tigris.uploadPartStream({
          key,
          uploadId,
          partNumber,
          body: req,
          contentLength
        });
        json(res, 200, result);
        return true;
      }

      if (url.pathname === "/api/admin/tigris/multipart/complete" && req.method === "POST") {
        const input = await readJsonBody(req);
        const result = await tigris.completeMultipartUpload({
          key: input.key,
          uploadId: input.uploadId,
          expectedSize: input.expectedSize
        });
        json(res, 200, result);
        return true;
      }

      if (url.pathname === "/api/admin/tigris/multipart/abort" && req.method === "POST") {
        const input = await readJsonBody(req);
        const result = await tigris.abortMultipartUpload({
          key: input.key,
          uploadId: input.uploadId
        });
        json(res, 200, result);
        return true;
      }

      json(res, 404, { error: "ไม่พบ Admin Tigris API endpoint" });
      return true;
    } catch (err) {
      const code = err?.$metadata?.httpStatusCode || err?.status || (err?.name === "NoSuchUpload" ? 404 : 500);
      json(res, code >= 400 && code < 600 ? code : 500, {
        error: err?.message || "Tigris S3 request failed",
        code: err?.name || null
      });
      return true;
    }
  };
}
