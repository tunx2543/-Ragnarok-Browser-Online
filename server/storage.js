import { S3Client, HeadObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const MAX_SMALL_UPLOAD = 50 * 1024 * 1024;
const MAX_SINGLE_PUT = 5 * 1024 * 1024 * 1024;
let s3;

function settings() {
  return {
    endpoint: process.env.TIGRIS_ENDPOINT || process.env.AWS_ENDPOINT_URL || process.env.AWS_ENDPOINT_URL_S3 || "https://t3.storage.dev",
    region: process.env.TIGRIS_REGION || process.env.AWS_REGION || "auto",
    bucket: process.env.TIGRIS_BUCKET || process.env.S3_BUCKET || "ro-game-assets",
    accessKeyId: process.env.TIGRIS_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.TIGRIS_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || ""
  };
}
export function isTigrisConfigured() {
  const c = settings();
  return Boolean(c.endpoint && c.bucket && c.accessKeyId && c.secretAccessKey);
}
function client() {
  if (!isTigrisConfigured()) throw new Error("Tigris ยังไม่ได้ตั้งค่า Credentials ใน Render");
  if (!s3) {
    const c = settings();
    s3 = new S3Client({ region: c.region, endpoint: c.endpoint, forcePathStyle: true,
      credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } });
  }
  return s3;
}
function bucket() { return settings().bucket; }
function json(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}
function safeKey(value) {
  const key = String(value || "").replace(/\\/g, "/");
  if (!key || key.length > 1024 || key.startsWith("/") || key.split("/").some(p => !p || p === "." || p === "..") || /[\u0000-\u001f]/.test(key)) throw new Error("Object key ไม่ถูกต้อง");
  if (!(key.startsWith("archives/") || key.startsWith("tigris/assets/"))) throw new Error("อนุญาตเฉพาะไฟล์ใน archives/ และ tigris/assets/");
  return key;
}
function isGm(user) {
  const allowed = (process.env.GM_EMAILS || "").split(",").map(v => v.trim().toLowerCase()).filter(Boolean);
  return Boolean(user?.email && allowed.includes(user.email.toLowerCase()));
}
async function requireAuth(req, authenticate) {
  const auth = await authenticate(req);
  if (!auth?.user?.id) throw Object.assign(new Error("กรุณาเข้าสู่ระบบก่อนใช้งาน Storage"), { status: 401 });
  return auth;
}
async function requireGm(req, authenticate) {
  const auth = await requireAuth(req, authenticate);
  if (!isGm(auth.user)) throw Object.assign(new Error("เฉพาะ GM ที่กำหนดใน GM_EMAILS เท่านั้นที่แก้ไขไฟล์ Storage ได้"), { status: 403 });
  return auth;
}
async function readJson(req) {
  let raw = "";
  for await (const chunk of req) { raw += chunk; if (raw.length > 8192) throw new Error("Request body ใหญ่เกินกำหนด"); }
  return raw ? JSON.parse(raw) : {};
}

export async function handleStorageApi(req, res, url, { authenticate }) {
  if (url.pathname === "/api/storage/status" && req.method === "GET") {
    return json(res, 200, { configured: isTigrisConfigured(), bucket: bucket(), endpoint: settings().endpoint, provider: "Tigris S3-compatible Object Storage" });
  }
  if (!url.pathname.startsWith("/api/storage/")) return false;
  try {
    const s3 = client();
    if (url.pathname === "/api/storage/objects" && req.method === "GET") {
      await requireAuth(req, authenticate);
      const prefix = url.searchParams.get("prefix") || "archives/";
      if (prefix !== "archives/" && prefix !== "tigris/assets/") return json(res, 400, { error: "prefix ไม่ได้รับอนุญาต" });
      const token = url.searchParams.get("continuationToken") || undefined;
      const result = await s3.send(new ListObjectsV2Command({ Bucket: bucket(), Prefix: prefix, MaxKeys: 1000, ContinuationToken: token }));
      return json(res, 200, { objects: (result.Contents || []).map(item => ({ key: item.Key, size: Number(item.Size || 0), etag: item.ETag || null, lastModified: item.LastModified?.toISOString?.() || null })), nextToken: result.NextContinuationToken || null, isTruncated: Boolean(result.IsTruncated) });
    }
    if (url.pathname === "/api/storage/object" && req.method === "GET") {
      await requireAuth(req, authenticate);
      const key = safeKey(url.searchParams.get("key"));
      const head = await s3.send(new HeadObjectCommand({ Bucket: bucket(), Key: key }));
      return json(res, 200, { key, size: Number(head.ContentLength || 0), etag: head.ETag || null, contentType: head.ContentType || "application/octet-stream", lastModified: head.LastModified?.toISOString?.() || null });
    }
    if (url.pathname === "/api/storage/range" && req.method === "GET") {
      await requireAuth(req, authenticate);
      const key = safeKey(url.searchParams.get("key"));
      const start = Number(url.searchParams.get("start"));
      const end = Number(url.searchParams.get("end"));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return json(res, 400, { error: "Byte range ไม่ถูกต้อง" });
      const result = await s3.send(new GetObjectCommand({ Bucket: bucket(), Key: key, Range: `bytes=${start}-${end}` }));
      res.writeHead(206, { "content-type": result.ContentType || "application/octet-stream", "content-length": String(result.ContentLength || 0), "content-range": result.ContentRange || `bytes ${start}-${end}/*`, "accept-ranges": "bytes", "cache-control": "private, max-age=60" });
      if (result.Body?.pipe) result.Body.pipe(res);
      else if (result.Body?.transformToByteArray) res.end(Buffer.from(await result.Body.transformToByteArray()));
      else res.end();
      return true;
    }
    if (url.pathname === "/api/storage/upload" && req.method === "PUT") {
      await requireGm(req, authenticate);
      const key = safeKey(url.searchParams.get("key"));
      if (!key.startsWith("tigris/assets/")) return json(res, 403, { error: "อัปโหลดผ่าน API ได้เฉพาะ tigris/assets/" });
      const length = Number(req.headers["content-length"] || 0);
      if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_SMALL_UPLOAD) return json(res, 413, { error: "ไฟล์ Asset ผ่าน API ต้องมีขนาดไม่เกิน 50 MB" });
      await s3.send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: req, ContentLength: length, ContentType: req.headers["content-type"] || "application/octet-stream", CacheControl: "public, max-age=31536000, immutable" }));
      return json(res, 200, { ok: true, key, size: length });
    }
    if (url.pathname === "/api/storage/upload-url" && req.method === "POST") {
      await requireGm(req, authenticate);
      const input = await readJson(req);
      const key = safeKey(input.key);
      if (!key.startsWith("archives/")) return json(res, 403, { error: "Signed upload ใช้ได้เฉพาะ archives/" });
      const size = Number(input.size);
      if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_SINGLE_PUT) return json(res, 413, { error: "Single PUT รองรับไฟล์ได้สูงสุด 5 GiB; ไฟล์ใหญ่กว่านี้ต้องใช้ Multipart Upload" });
      const command = new PutObjectCommand({ Bucket: bucket(), Key: key, ContentType: input.contentType || "application/octet-stream" });
      const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 3600 });
      return json(res, 200, { key, uploadUrl, expiresIn: 3600, maxBytes: MAX_SINGLE_PUT });
    }
    return json(res, 404, { error: "ไม่พบ Storage API endpoint" });
  } catch (error) {
    const status = error.status || (error.name === "NoSuchKey" || error.name === "NotFound" ? 404 : 503);
    if (!res.headersSent) json(res, status, { error: error.message || "Tigris Storage request failed" });
    else res.destroy(error);
    return true;
  }
}
