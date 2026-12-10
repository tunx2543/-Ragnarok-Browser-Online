import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutBucketCorsCommand,
  S3Client,
  UploadPartCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export const DEFAULT_TIGRIS_ENDPOINT = "https://t3.storage.dev";
export const DEFAULT_TIGRIS_BUCKET = "ro-game-assets";
export const DEFAULT_TIGRIS_REGION = "auto";
export const TIGRIS_PART_SIZE_BYTES = 64 * 1024 * 1024; // 64 MiB

export function getTigrisConfig(env = process.env) {
  const endpoint = (env.TIGRIS_ENDPOINT || env.AWS_ENDPOINT_URL_S3 || DEFAULT_TIGRIS_ENDPOINT).replace(/\/$/, "");
  const bucket = env.TIGRIS_BUCKET || env.AWS_S3_BUCKET || DEFAULT_TIGRIS_BUCKET;
  const region = env.TIGRIS_REGION || env.AWS_REGION || DEFAULT_TIGRIS_REGION;
  const accessKeyId = env.TIGRIS_ACCESS_KEY_ID || env.AWS_ACCESS_KEY_ID || "";
  const secretAccessKey = env.TIGRIS_SECRET_ACCESS_KEY || env.AWS_SECRET_ACCESS_KEY || "";

  return {
    endpoint,
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    configured: Boolean(accessKeyId && secretAccessKey && bucket && endpoint)
  };
}

export function sanitizeObjectKey(rawKey) {
  const normalized = String(rawKey || "").replace(/\\/g, "/").trim();
  if (!normalized || normalized.length > 512) {
    throw new Error("ชื่อไฟล์ Object Key ไม่ถูกต้อง");
  }
  if (/[\u0000-\u001f]/.test(normalized)) {
    throw new Error("ชื่อไฟล์มีอักขระควบคุมที่ไม่อนุญาต");
  }
  const parts = normalized.replace(/^\/+/, "").split("/");
  if (!parts.length || parts.some(p => !p || p === "." || p === ".." || /^[a-zA-Z]:$/.test(p))) {
    throw new Error("ไม่อนุญาต path traversal ในชื่อไฟล์");
  }
  return parts.join("/");
}

export function createTigrisS3Client(config = getTigrisConfig()) {
  if (!config.configured) return null;
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: false,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey
    }
  });
}

export class TigrisMultipartService {
  constructor({ config = getTigrisConfig(), client = null, presigner = getSignedUrl } = {}) {
    this.config = config;
    this.client = client || createTigrisS3Client(config);
    this.presigner = presigner;
  }

  _requireClient() {
    if (!this.client || !this.config.configured) {
      const err = new Error("ยังไม่ได้ตั้งค่า Environment Variables ของ Tigris (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY)");
      err.status = 503;
      throw err;
    }
    return this.client;
  }

  async createMultipartUpload({ key, contentType = "application/octet-stream" }) {
    const client = this._requireClient();
    const safeKey = sanitizeObjectKey(key);
    const out = await client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: safeKey,
        ContentType: contentType || "application/octet-stream"
      })
    );
    if (!out?.UploadId) throw new Error("Tigris ไม่ได้ส่ง UploadId กลับมา");
    return {
      bucket: this.config.bucket,
      key: safeKey,
      uploadId: out.UploadId
    };
  }

  async listUploadedParts({ key, uploadId }) {
    const client = this._requireClient();
    const safeKey = sanitizeObjectKey(key);
    if (!uploadId || typeof uploadId !== "string") throw new Error("ต้องระบุ uploadId");

    const parts = [];
    let partNumberMarker;
    while (true) {
      const out = await client.send(
        new ListPartsCommand({
          Bucket: this.config.bucket,
          Key: safeKey,
          UploadId: uploadId,
          MaxParts: 1000,
          PartNumberMarker: partNumberMarker
        })
      );
      for (const p of out?.Parts || []) {
        parts.push({
          PartNumber: Number(p.PartNumber),
          ETag: p.ETag,
          Size: Number(p.Size),
          LastModified: p.LastModified ? new Date(p.LastModified).toISOString() : null
        });
      }
      if (!out?.IsTruncated) break;
      partNumberMarker = out.NextPartNumberMarker;
    }

    parts.sort((a, b) => a.PartNumber - b.PartNumber);
    return {
      bucket: this.config.bucket,
      key: safeKey,
      uploadId,
      parts
    };
  }

  async signUploadPart({ key, uploadId, partNumber, expiresIn = 3600 }) {
    const client = this._requireClient();
    const safeKey = sanitizeObjectKey(key);
    if (!uploadId || typeof uploadId !== "string") throw new Error("ต้องระบุ uploadId");
    const num = Number(partNumber);
    if (!Number.isInteger(num) || num < 1 || num > 10000) {
      throw new Error("หมายเลข Part ต้องอยู่ระหว่าง 1 ถึง 10000");
    }
    const cmd = new UploadPartCommand({
      Bucket: this.config.bucket,
      Key: safeKey,
      UploadId: uploadId,
      PartNumber: num
    });
    const url = await this.presigner(client, cmd, { expiresIn });
    return {
      url,
      partNumber: num,
      expiresIn
    };
  }

  async uploadPartStream({ key, uploadId, partNumber, body, contentLength }) {
    const client = this._requireClient();
    const safeKey = sanitizeObjectKey(key);
    if (!uploadId || typeof uploadId !== "string") throw new Error("ต้องระบุ uploadId");
    const num = Number(partNumber);
    if (!Number.isInteger(num) || num < 1 || num > 10000) {
      throw new Error("หมายเลข Part ต้องอยู่ระหว่าง 1 ถึง 10000");
    }
    const out = await client.send(
      new UploadPartCommand({
        Bucket: this.config.bucket,
        Key: safeKey,
        UploadId: uploadId,
        PartNumber: num,
        Body: body,
        ContentLength: contentLength
      })
    );
    return {
      PartNumber: num,
      ETag: out?.ETag || null
    };
  }

  async completeMultipartUpload({ key, uploadId, expectedSize }) {
    const client = this._requireClient();
    const safeKey = sanitizeObjectKey(key);
    if (!uploadId || typeof uploadId !== "string") throw new Error("ต้องระบุ uploadId");

    // Always read authoritative uploaded parts from Tigris before completing
    const { parts } = await this.listUploadedParts({ key: safeKey, uploadId });
    if (!parts.length) {
      const err = new Error("ไม่พบ Part ที่อัปโหลดสำเร็จบน Tigris");
      err.status = 400;
      throw err;
    }

    const totalPartBytes = parts.reduce((sum, p) => sum + Number(p.Size || 0), 0);
    const hasExpected = expectedSize !== undefined && expectedSize !== null && Number.isFinite(Number(expectedSize));
    if (hasExpected && totalPartBytes !== Number(expectedSize)) {
      const err = new Error(
        `ขนาดรวมของ Part บน Tigris (${totalPartBytes.toLocaleString()} bytes) ไม่ตรงกับไฟล์ต้นฉบับ (${Number(expectedSize).toLocaleString()} bytes)`
      );
      err.status = 409;
      throw err;
    }

    const completeOut = await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: safeKey,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts.map(p => ({
            PartNumber: p.PartNumber,
            ETag: p.ETag
          }))
        }
      })
    );

    // Verify finalized object size via HeadObject
    const head = await client.send(
      new HeadObjectCommand({
        Bucket: this.config.bucket,
        Key: safeKey
      })
    );
    const finalSize = Number(head?.ContentLength ?? totalPartBytes);
    const sizeVerified = hasExpected ? finalSize === Number(expectedSize) : finalSize === totalPartBytes;
    if (!sizeVerified) {
      const err = new Error(`ตรวจสอบขนาดไฟล์หลัง Complete ไม่ผ่าน: ได้ ${finalSize} คาด ${expectedSize}`);
      err.status = 409;
      throw err;
    }

    return {
      completed: true,
      bucket: this.config.bucket,
      key: safeKey,
      size: finalSize,
      expectedSize: hasExpected ? Number(expectedSize) : finalSize,
      sizeVerified: true,
      partCount: parts.length,
      etag: head?.ETag || completeOut?.ETag || null
    };
  }

  async abortMultipartUpload({ key, uploadId }) {
    const client = this._requireClient();
    const safeKey = sanitizeObjectKey(key);
    if (!uploadId || typeof uploadId !== "string") throw new Error("ต้องระบุ uploadId");
    await client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.config.bucket,
        Key: safeKey,
        UploadId: uploadId
      })
    );
    return {
      aborted: true,
      bucket: this.config.bucket,
      key: safeKey,
      uploadId
    };
  }

  async listActiveMultipartUploads() {
    const client = this._requireClient();
    const uploads = [];
    let keyMarker;
    let uploadIdMarker;
    while (true) {
      const out = await client.send(
        new ListMultipartUploadsCommand({
          Bucket: this.config.bucket,
          MaxUploads: 1000,
          KeyMarker: keyMarker,
          UploadIdMarker: uploadIdMarker
        })
      );
      for (const u of out?.Uploads || []) {
        uploads.push({
          key: u.Key,
          uploadId: u.UploadId,
          initiated: u.Initiated ? new Date(u.Initiated).toISOString() : null
        });
      }
      if (!out?.IsTruncated) break;
      keyMarker = out.NextKeyMarker;
      uploadIdMarker = out.NextUploadIdMarker;
    }
    return { bucket: this.config.bucket, uploads };
  }

  async listObjects({ prefix = "" } = {}) {
    const client = this._requireClient();
    const out = await client.send(
      new ListObjectsV2Command({
        Bucket: this.config.bucket,
        Prefix: prefix || undefined,
        MaxKeys: 200
      })
    );
    const objects = (out?.Contents || []).map(obj => ({
      key: obj.Key,
      size: Number(obj.Size || 0),
      lastModified: obj.LastModified ? new Date(obj.LastModified).toISOString() : null,
      etag: obj.ETag || null
    }));
    return { bucket: this.config.bucket, objects };
  }

  async ensureBucketCors(allowedOrigins = []) {
    const client = this._requireClient();
    const origins = allowedOrigins.filter(o => typeof o === "string" && /^https?:\/\//i.test(o));
    if (!origins.length) throw new Error("ไม่พบ Origin ที่ถูกต้องสำหรับตั้งค่า CORS");
    await client.send(
      new PutBucketCorsCommand({
        Bucket: this.config.bucket,
        CORSConfiguration: {
          CORSRules: [
            {
              AllowedHeaders: ["*"],
              AllowedMethods: ["GET", "PUT", "HEAD"],
              AllowedOrigins: origins,
              ExposeHeaders: ["ETag", "Content-Length"],
              MaxAgeSeconds: 3600
            }
          ]
        }
      })
    );
    return { updated: true, bucket: this.config.bucket, allowedOrigins: origins };
  }
}
