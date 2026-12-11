import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  DEFAULT_TIGRIS_BUCKET,
  DEFAULT_TIGRIS_ENDPOINT,
  TIGRIS_PART_SIZE_BYTES,
  TigrisMultipartService,
  getTigrisConfig,
  sanitizeObjectKey
} from "../server/tigris-s3.js";
import { createTigrisRouter } from "../server/tigris-routes.js";
import { MemoryUploadStore } from "../client/src/tigris-upload-store.js";
import {
  TIGRIS_PART_SIZE_BYTES as CLIENT_PART_SIZE,
  TigrisMultipartUploader,
  computePartRange,
  reconcileRemoteParts
} from "../client/src/tigris-uploader.js";

function createFakeS3Backend() {
  let uploadSeq = 1;
  const activeUploads = new Map(); // uploadId -> { key, parts: Map<partNumber, { ETag, Size, Body }> }
  const objects = new Map(); // key -> { Body, Size, ETag, LastModified }
  let corsRules = null;

  const client = {
    async send(cmd) {
      const name = cmd.constructor.name;
      const input = cmd.input || {};

      if (name === "CreateMultipartUploadCommand") {
        const uploadId = `up-${uploadSeq++}`;
        activeUploads.set(uploadId, {
          key: input.Key,
          initiated: new Date(),
          parts: new Map()
        });
        return { UploadId: uploadId, Bucket: input.Bucket, Key: input.Key };
      }

      if (name === "UploadPartCommand") {
        const up = activeUploads.get(input.UploadId);
        if (!up || up.key !== input.Key) {
          const err = new Error("NoSuchUpload");
          err.name = "NoSuchUpload";
          throw err;
        }
        const chunks = [];
        for await (const c of input.Body) {
          chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        }
        const buf = Buffer.concat(chunks);
        const etag = `"etag-p${input.PartNumber}-${buf.length}"`;
        up.parts.set(Number(input.PartNumber), {
          PartNumber: Number(input.PartNumber),
          ETag: etag,
          Size: buf.length,
          Body: buf,
          LastModified: new Date()
        });
        return { ETag: etag };
      }

      if (name === "ListPartsCommand") {
        const up = activeUploads.get(input.UploadId);
        if (!up || up.key !== input.Key) {
          const err = new Error("NoSuchUpload");
          err.name = "NoSuchUpload";
          throw err;
        }
        const sorted = [...up.parts.values()].sort((a, b) => a.PartNumber - b.PartNumber);
        const marker = Number(input.PartNumberMarker || 0);
        const filtered = sorted.filter(p => p.PartNumber > marker);
        const max = Math.min(Number(input.MaxParts || 1000), filtered.length);
        const slice = filtered.slice(0, max);
        const isTruncated = filtered.length > max;
        return {
          Parts: slice.map(p => ({ PartNumber: p.PartNumber, ETag: p.ETag, Size: p.Size, LastModified: p.LastModified })),
          IsTruncated: isTruncated,
          NextPartNumberMarker: slice.length ? slice[slice.length - 1].PartNumber : undefined
        };
      }

      if (name === "CompleteMultipartUploadCommand") {
        const up = activeUploads.get(input.UploadId);
        if (!up || up.key !== input.Key) {
          const err = new Error("NoSuchUpload");
          err.name = "NoSuchUpload";
          throw err;
        }
        const requested = input.MultipartUpload?.Parts || [];
        const merged = [];
        for (const reqPart of requested) {
          const stored = up.parts.get(Number(reqPart.PartNumber));
          assert.ok(stored, `Missing part ${reqPart.PartNumber}`);
          assert.equal(stored.ETag, reqPart.ETag);
          merged.push(stored.Body);
        }
        const fullBuf = Buffer.concat(merged);
        const finalEtag = `"final-${fullBuf.length}-${requested.length}"`;
        objects.set(up.key, {
          Body: fullBuf,
          Size: fullBuf.length,
          ETag: finalEtag,
          LastModified: new Date()
        });
        activeUploads.delete(input.UploadId);
        return { Bucket: input.Bucket, Key: input.Key, ETag: finalEtag };
      }

      if (name === "HeadObjectCommand") {
        const obj = objects.get(input.Key);
        if (!obj) {
          const err = new Error("NotFound");
          err.name = "NotFound";
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return { ContentLength: obj.Size, ETag: obj.ETag, LastModified: obj.LastModified };
      }

      if (name === "AbortMultipartUploadCommand") {
        activeUploads.delete(input.UploadId);
        return {};
      }

      if (name === "ListMultipartUploadsCommand") {
        return {
          Uploads: [...activeUploads.entries()].map(([uploadId, up]) => ({
            Key: up.key,
            UploadId: uploadId,
            Initiated: up.initiated
          })),
          IsTruncated: false
        };
      }

      if (name === "ListObjectsV2Command") {
        return {
          Contents: [...objects.entries()].map(([key, obj]) => ({
            Key: key,
            Size: obj.Size,
            ETag: obj.ETag,
            LastModified: obj.LastModified
          }))
        };
      }

      if (name === "PutBucketCorsCommand") {
        corsRules = input.CORSConfiguration;
        return {};
      }

      throw new Error(`Unhandled S3 command: ${name}`);
    }
  };

  return {
    client,
    activeUploads,
    objects,
    getCorsRules: () => corsRules,
    putRawPart(key, uploadId, partNumber, buffer) {
      const up = activeUploads.get(uploadId);
      assert.ok(up && up.key === key, "Unknown upload for putRawPart");
      const buf = Buffer.from(buffer);
      const etag = `"etag-p${partNumber}-${buf.length}"`;
      up.parts.set(Number(partNumber), {
        PartNumber: Number(partNumber),
        ETag: etag,
        Size: buf.length,
        Body: buf,
        LastModified: new Date()
      });
      return etag;
    }
  };
}

test("Tigris config defaults, credential sanitization against newlines/quotes, and validation without secret leakage", () => {
  const unconfigured = getTigrisConfig({});
  assert.equal(unconfigured.endpoint, DEFAULT_TIGRIS_ENDPOINT);
  assert.equal(unconfigured.bucket, DEFAULT_TIGRIS_BUCKET);
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.validationError, null);
  assert.equal(TIGRIS_PART_SIZE_BYTES, 64 * 1024 * 1024);
  assert.equal(CLIENT_PART_SIZE, 64 * 1024 * 1024);

  const configured = getTigrisConfig({
    AWS_ACCESS_KEY_ID: '  "tid_key_clean" \r\n',
    AWS_SECRET_ACCESS_KEY: " 'tsec_secret-+_/=clean'\n",
    AWS_ENDPOINT_URL_S3: "https://t3.storage.dev/\n",
    AWS_S3_BUCKET: " ro-game-assets ",
    AWS_REGION: "auto\r\n"
  });
  assert.equal(configured.configured, true);
  assert.equal(configured.validationError, null);
  assert.equal(configured.accessKeyId, "tid_key_clean");
  assert.equal(configured.secretAccessKey, "tsec_secret-+_/=clean");
  assert.equal(configured.endpoint, "https://t3.storage.dev");
  assert.equal(configured.bucket, "ro-game-assets");
  assert.equal(configured.region, "auto");
  assert.ok(configured.sanitizedFields.includes("AWS_ACCESS_KEY_ID"));

  // Whitespace-only TIGRIS_ACCESS_KEY_ID falls back to AWS_ACCESS_KEY_ID
  const fallbackCfg = getTigrisConfig({
    TIGRIS_ACCESS_KEY_ID: "   \n ",
    AWS_ACCESS_KEY_ID: "tid_fallback",
    AWS_SECRET_ACCESS_KEY: "tsec_fallback"
  });
  assert.equal(fallbackCfg.configured, true);
  assert.equal(fallbackCfg.accessKeyId, "tid_fallback");

  // Embedded newline/invalid char inside secret rejects safely and NEVER leaks secret value
  const secretSentinel = "tsec_SUPER_SECRET_NEVER_LOG\nTAIL";
  const badSecretCfg = getTigrisConfig({
    TIGRIS_ACCESS_KEY_ID: "tid_valid",
    TIGRIS_SECRET_ACCESS_KEY: secretSentinel
  });
  assert.equal(badSecretCfg.configured, false);
  assert.ok(badSecretCfg.validationError);
  assert.equal(badSecretCfg.validationError.includes("SUPER_SECRET"), false);

  const badKeyCfg = getTigrisConfig({
    TIGRIS_ACCESS_KEY_ID: "tid_has\nnewline",
    TIGRIS_SECRET_ACCESS_KEY: "tsec_valid"
  });
  assert.equal(badKeyCfg.configured, false);
  assert.match(badKeyCfg.validationError, /Access Key ID/);

  assert.equal(sanitizeObjectKey("/data.grf"), "data.grf");
  assert.equal(sanitizeObjectKey("official_data.grf"), "official_data.grf");
  assert.throws(() => sanitizeObjectKey("../etc/passwd"));
  assert.throws(() => sanitizeObjectKey("C:\\data.grf"));
  assert.throws(() => sanitizeObjectKey(""));
});

test("TigrisMultipartService translates AccessDenied 403 on PutBucketCors cleanly", async () => {
  const deniedClient = {
    async send() {
      const err = new Error("Access Denied.");
      err.name = "AccessDenied";
      err.$metadata = { httpStatusCode: 403 };
      throw err;
    }
  };
  const service = new TigrisMultipartService({
    config: {
      endpoint: DEFAULT_TIGRIS_ENDPOINT,
      bucket: DEFAULT_TIGRIS_BUCKET,
      region: "auto",
      accessKeyId: "tid_test",
      secretAccessKey: "tsec_test",
      configured: true
    },
    client: deniedClient
  });
  await assert.rejects(
    () => service.ensureBucketCors(["https://example.com"]),
    err => err.status === 403 && /Server Relay/.test(err.message)
  );
});

test("TigrisMultipartService enforces size match before CompleteMultipartUpload and verifies HeadObject", async () => {
  const s3 = createFakeS3Backend();
  const service = new TigrisMultipartService({
    config: {
      endpoint: DEFAULT_TIGRIS_ENDPOINT,
      bucket: DEFAULT_TIGRIS_BUCKET,
      region: "auto",
      accessKeyId: "k",
      secretAccessKey: "s",
      configured: true
    },
    client: s3.client,
    presigner: async (_c, cmd) => `https://presigned.invalid/${cmd.input.Key}?partNumber=${cmd.input.PartNumber}&uploadId=${cmd.input.UploadId}`
  });

  const created = await service.createMultipartUpload({ key: "data.grf" });
  assert.equal(created.key, "data.grf");

  const signed = await service.signUploadPart({ key: "data.grf", uploadId: created.uploadId, partNumber: 1 });
  assert.match(signed.url, /partNumber=1/);

  s3.putRawPart("data.grf", created.uploadId, 1, Buffer.alloc(64, 0x41));
  await assert.rejects(
    () => service.completeMultipartUpload({ key: "data.grf", uploadId: created.uploadId, expectedSize: 150 }),
    err => err.status === 409
  );

  s3.putRawPart("data.grf", created.uploadId, 2, Buffer.alloc(86, 0x42));
  const done = await service.completeMultipartUpload({ key: "data.grf", uploadId: created.uploadId, expectedSize: 150 });
  assert.equal(done.completed, true);
  assert.equal(done.sizeVerified, true);
  assert.equal(done.size, 150);
  assert.equal(s3.objects.get("data.grf").Size, 150);

  const cors = await service.ensureBucketCors(["https://ragnarok-app.onrender.com"]);
  assert.equal(cors.updated, true);
  assert.deepEqual(s3.getCorsRules().CORSRules[0].AllowedOrigins, ["https://ragnarok-app.onrender.com"]);
});

test("Admin Tigris HTTP routes enforce GM/passcode auth and support streaming relay + multipart flow", async t => {
  const s3 = createFakeS3Backend();
  const service = new TigrisMultipartService({
    config: {
      endpoint: DEFAULT_TIGRIS_ENDPOINT,
      bucket: DEFAULT_TIGRIS_BUCKET,
      region: "auto",
      accessKeyId: "k",
      secretAccessKey: "s",
      configured: true
    },
    client: s3.client,
    presigner: async (_c, cmd) => `https://presigned.invalid/${cmd.input.Key}?partNumber=${cmd.input.PartNumber}&uploadId=${cmd.input.UploadId}`
  });

  const router = createTigrisRouter({
    tigris: service,
    isProduction: true,
    supabaseUrl: "https://proj.supabase.co",
    env: {
      ADMIN_UPLOAD_PASSCODE: "super-secret-gm-pass",
      GM_EMAILS: "gm@example.com"
    },
    authenticateToken: async token => {
      if (token === "sb-gm") return { user: { id: "1", email: "gm@example.com" } };
      if (token === "sb-player") return { user: { id: "2", email: "player@example.com" } };
      return null;
    }
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (await router(req, res, url)) return;
    res.writeHead(404);
    res.end();
  });

  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const unauthOverview = await fetch(`${baseUrl}/api/admin/tigris/overview`);
  assert.equal(unauthOverview.status, 401);

  const playerOverview = await fetch(`${baseUrl}/api/admin/tigris/overview`, {
    headers: { Authorization: "Bearer sb-player" }
  });
  assert.equal(playerOverview.status, 403);

  const wrongPass = await fetch(`${baseUrl}/api/admin/tigris/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "wrong" })
  });
  assert.equal(wrongPass.status, 401);

  const goodPass = await fetch(`${baseUrl}/api/admin/tigris/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "super-secret-gm-pass" })
  });
  assert.equal(goodPass.status, 200);
  const { token: adminToken } = await goodPass.json();
  assert.match(adminToken, /^adm\./);

  const gmOverview = await fetch(`${baseUrl}/api/admin/tigris/overview`, {
    headers: { Authorization: `Bearer sb-gm` }
  });
  assert.equal(gmOverview.status, 200);

  // Create + stream raw part + abort via passcode Bearer token
  const createdRes = await fetch(`${baseUrl}/api/admin/tigris/multipart/create`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "official_data.grf" })
  });
  assert.equal(createdRes.status, 200);
  const { uploadId } = await createdRes.json();

  const rawChunk = Buffer.from("Master of Magic - test raw slice");
  const putRes = await fetch(
    `${baseUrl}/api/admin/tigris/multipart/upload-part?key=official_data.grf&uploadId=${encodeURIComponent(uploadId)}&partNumber=1`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${adminToken}`, "Content-Length": String(rawChunk.length) },
      body: rawChunk
    }
  );
  assert.equal(putRes.status, 200);

  const partsRes = await fetch(
    `${baseUrl}/api/admin/tigris/multipart/parts?key=official_data.grf&uploadId=${encodeURIComponent(uploadId)}`,
    { headers: { Authorization: `Bearer ${adminToken}` } }
  );
  const partsData = await partsRes.json();
  assert.equal(partsData.parts.length, 1);
  assert.equal(partsData.parts[0].Size, rawChunk.length);

  const abortRes = await fetch(`${baseUrl}/api/admin/tigris/multipart/abort`, {
    method: "POST",
    headers: { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "official_data.grf", uploadId })
  });
  assert.equal(abortRes.status, 200);
  assert.equal(s3.activeUploads.has(uploadId), false);
});

test("TigrisMultipartUploader resumes after disconnect/reload, checks Tigris parts, preserves raw GRF bytes, and verifies size", async t => {
  const s3 = createFakeS3Backend();
  const service = new TigrisMultipartService({
    config: {
      endpoint: DEFAULT_TIGRIS_ENDPOINT,
      bucket: DEFAULT_TIGRIS_BUCKET,
      region: "auto",
      accessKeyId: "k",
      secretAccessKey: "s",
      configured: true
    },
    client: s3.client,
    presigner: async (_c, cmd) =>
      `http://presign-target/${encodeURIComponent(cmd.input.Key)}?uploadId=${encodeURIComponent(cmd.input.UploadId)}&partNumber=${cmd.input.PartNumber}`
  });

  const router = createTigrisRouter({
    tigris: service,
    isProduction: false,
    supabaseUrl: "",
    env: { ADMIN_UPLOAD_PASSCODE: "resume-pass" }
  });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (await router(req, res, url)) return;
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Prepare deterministic 150-byte GRF payload (64 + 64 + 22 bytes)
  const payload = Buffer.alloc(150);
  Buffer.from("Master of Magic").copy(payload, 0);
  for (let i = 15; i < 150; i++) payload[i] = (i * 17) & 0xff;
  const fakeFile = new Blob([payload], { type: "application/octet-stream" });
  Object.defineProperty(fakeFile, "name", { value: "data.grf" });
  Object.defineProperty(fakeFile, "lastModified", { value: 1730000000000 });

  assert.deepEqual(computePartRange(150, 1, 64), { start: 0, end: 64, size: 64, totalParts: 3 });
  assert.deepEqual(computePartRange(150, 3, 64), { start: 128, end: 150, size: 22, totalParts: 3 });
  const recCheck = reconcileRemoteParts(150, [{ PartNumber: 1, ETag: '"e1"', Size: 64 }], 64);
  assert.deepEqual(recCheck.missingPartNumbers, [2, 3]);

  const store = new MemoryUploadStore();
  const authRes = await fetch(`${baseUrl}/api/admin/tigris/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "resume-pass" })
  });
  const { token } = await authRes.json();

  // Attempt 1: upload Part 1, then simulate internet drop on Part 2
  const uploadedPartsAttempt1 = [];
  let failOnPart2 = true;
  const putPartImpl1 = async (url, blob, { onProgress }) => {
    const parsed = new URL(url);
    const key = decodeURIComponent(parsed.searchParams.get("key") || parsed.pathname.split("/").pop());
    const uploadId = parsed.searchParams.get("uploadId");
    const partNumber = Number(parsed.searchParams.get("partNumber"));
    if (failOnPart2 && partNumber === 2) {
      throw new Error("Simulated internet disconnection");
    }
    const buf = Buffer.from(await blob.arrayBuffer());
    onProgress?.(buf.length, buf.length);
    uploadedPartsAttempt1.push(partNumber);
    const etag = s3.putRawPart(key, uploadId, partNumber, buf);
    return { etag, status: 200 };
  };

  const uploader1 = new TigrisMultipartUploader({
    getAuthToken: () => token,
    store,
    partSize: 64,
    fetchImpl: (path, opts) => fetch(`${baseUrl}${path}`, opts),
    putPartImpl: putPartImpl1
  });

  await assert.rejects(() => uploader1.uploadFile(fakeFile), /Simulated internet disconnection/);
  assert.deepEqual(uploadedPartsAttempt1, [1]);

  // Verify IndexedDB store persisted UploadId and Part 1
  const savedSessions = await store.listSessions();
  assert.equal(savedSessions.length, 1);
  assert.equal(savedSessions[0].key, "data.grf");
  assert.equal(savedSessions[0].parts.length, 1);
  assert.equal(savedSessions[0].parts[0].PartNumber, 1);
  const originalUploadId = savedSessions[0].uploadId;

  // Attempt 2: Simulate browser reload -> fresh TigrisMultipartUploader with same store & file
  const uploadedPartsAttempt2 = [];
  const progressEvents = [];
  const putPartImpl2 = async (url, blob, { onProgress }) => {
    const parsed = new URL(url);
    const key = decodeURIComponent(parsed.searchParams.get("key") || parsed.pathname.split("/").pop());
    const uploadId = parsed.searchParams.get("uploadId");
    const partNumber = Number(parsed.searchParams.get("partNumber"));
    assert.equal(uploadId, originalUploadId);
    const buf = Buffer.from(await blob.arrayBuffer());
    onProgress?.(buf.length, buf.length);
    uploadedPartsAttempt2.push(partNumber);
    const etag = s3.putRawPart(key, uploadId, partNumber, buf);
    return { etag, status: 200 };
  };

  const uploader2 = new TigrisMultipartUploader({
    getAuthToken: () => token,
    store,
    partSize: 64,
    fetchImpl: (path, opts) => fetch(`${baseUrl}${path}`, opts),
    putPartImpl: putPartImpl2
  });

  const completed = await uploader2.uploadFile(fakeFile, {
    onProgress: p => progressEvents.push(p)
  });

  // Part 1 MUST NOT be re-uploaded; only Parts 2 and 3 are transferred
  assert.deepEqual(uploadedPartsAttempt2, [2, 3]);
  assert.equal(completed.completed, true);
  assert.equal(completed.sizeVerified, true);
  assert.equal(completed.size, 150);

  // Verify finalized object matches original GRF bytes bit-for-bit
  const storedObj = s3.objects.get("data.grf");
  assert.ok(storedObj);
  assert.equal(Buffer.compare(storedObj.Body, payload), 0);

  // Verify IndexedDB session is cleaned up after successful CompleteMultipartUpload
  assert.equal((await store.listSessions()).length, 0);
  assert.equal(progressEvents[progressEvents.length - 1].percent, 100);
});
