import { defaultUploadStore, makeUploadSessionKey } from "./tigris-upload-store.js";

export const TIGRIS_PART_SIZE_BYTES = 64 * 1024 * 1024; // 64 MiB
const MAX_PART_RETRIES = 3;

export function computePartRange(fileSize, partNumber, partSize = TIGRIS_PART_SIZE_BYTES) {
  const totalParts = Math.max(1, Math.ceil(fileSize / partSize));
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > totalParts) {
    throw new Error(`PartNumber ${partNumber} อยู่นอกช่วง 1..${totalParts}`);
  }
  const start = (partNumber - 1) * partSize;
  const end = Math.min(fileSize, start + partSize);
  return { start, end, size: end - start, totalParts };
}

/**
 * Reconciles authoritative parts listed on Tigris against expected byte sizes for each 64MB slice.
 */
export function reconcileRemoteParts(fileSize, remoteParts = [], partSize = TIGRIS_PART_SIZE_BYTES) {
  const totalParts = Math.max(1, Math.ceil(fileSize / partSize));
  const verifiedParts = new Map();
  for (const p of remoteParts || []) {
    const num = Number(p.PartNumber);
    if (!Number.isInteger(num) || num < 1 || num > totalParts) continue;
    const expected = computePartRange(fileSize, num, partSize);
    if (Number(p.Size) === expected.size) {
      verifiedParts.set(num, {
        PartNumber: num,
        ETag: p.ETag || null,
        Size: expected.size
      });
    }
  }

  const missingPartNumbers = [];
  let uploadedBytes = 0;
  for (let num = 1; num <= totalParts; num++) {
    const verified = verifiedParts.get(num);
    if (verified) uploadedBytes += verified.Size;
    else missingPartNumbers.push(num);
  }

  return {
    totalParts,
    verifiedParts,
    missingPartNumbers,
    uploadedBytes
  };
}

function defaultXhrPut(url, blob, { onProgress, signal, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error("ABORTED");
      err.code = "ABORTED";
      reject(err);
      return;
    }
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    xhr.open("PUT", url, true);
    for (const [k, v] of Object.entries(headers)) {
      const cleanVal = String(v ?? "").replace(/[\r\n\u0000-\u001f\u007f]/g, "").trim();
      if (cleanVal) xhr.setRequestHeader(k, cleanVal);
    }
    xhr.upload.onprogress = evt => {
      if (evt.lengthComputable) onProgress?.(evt.loaded, evt.total);
    };
    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader("ETag") || xhr.getResponseHeader("etag") || null;
        let jsonData = null;
        try {
          if (xhr.responseText) jsonData = JSON.parse(xhr.responseText);
        } catch {}
        resolve({ etag: etag || jsonData?.ETag || null, status: xhr.status });
      } else {
        const err = new Error(`อัปโหลด Part ล้มเหลว (HTTP ${xhr.status})`);
        err.status = xhr.status;
        reject(err);
      }
    };
    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      const err = new Error("การเชื่อมต่อถูกตัดหรือติด CORS ขณะส่งข้อมูล Part");
      err.status = 0;
      err.isNetworkOrCors = true;
      reject(err);
    };
    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbort);
      const err = new Error("ABORTED");
      err.code = "ABORTED";
      reject(err);
    };
    xhr.send(blob);
  });
}

export class TigrisMultipartUploader {
  constructor({
    getAuthToken = () => null,
    store = defaultUploadStore,
    partSize = TIGRIS_PART_SIZE_BYTES,
    fetchImpl = (...args) => fetch(...args),
    putPartImpl = defaultXhrPut
  } = {}) {
    this.getAuthToken = getAuthToken;
    this.store = store;
    this.partSize = partSize;
    this.fetchImpl = fetchImpl;
    this.putPartImpl = putPartImpl;
  }

  async _api(path, { method = "GET", body } = {}) {
    const rawToken = await this.getAuthToken();
    const token = rawToken ? String(rawToken).replace(/[\r\n\u0000-\u001f\u007f]/g, "").trim() : "";
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await this.fetchImpl(path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text };
    }
    if (!res.ok) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = data?.code || null;
      throw err;
    }
    return data;
  }

  async getStatus() {
    return this._api("/api/admin/tigris/status");
  }

  async authenticatePasscode(passcode = "") {
    return this._api("/api/admin/tigris/auth", { method: "POST", body: { passcode } });
  }

  async getOverview() {
    return this._api("/api/admin/tigris/overview");
  }

  async ensureCors() {
    return this._api("/api/admin/tigris/cors", { method: "POST", body: {} });
  }

  async abortUpload({ key, uploadId, sessionKey = null }) {
    const res = await this._api("/api/admin/tigris/multipart/abort", {
      method: "POST",
      body: { key, uploadId }
    });
    if (sessionKey) await this.store.deleteSession(sessionKey).catch(() => {});
    else if (uploadId) await this.store.deleteByUploadId(uploadId).catch(() => {});
    return res;
  }

  async uploadFile(file, { key = file?.name, resumeUploadId = null, preferProxy = false, onProgress = () => {}, signal } = {}) {
    if (!file || typeof file.slice !== "function" || !Number.isFinite(file.size) || file.size <= 0) {
      throw new Error("กรุณาเลือกไฟล์ GRF ที่มีขนาดมากกว่า 0 ไบต์");
    }
    const safeKey = String(key || file.name).replace(/\\/g, "/").replace(/^\/+/, "");
    const sessionKey = makeUploadSessionKey(file);
    const totalParts = Math.max(1, Math.ceil(file.size / this.partSize));

    const emit = info =>
      onProgress({
        key: safeKey,
        fileName: file.name,
        fileSize: file.size,
        totalParts,
        partSize: this.partSize,
        ...info
      });

    emit({ stage: "checking", statusText: "กำลังตรวจสอบเซสชันเดิมใน IndexedDB และ Tigris...", percent: 0, uploadedParts: 0, speedBps: 0 });

    let session = await this.store.getSession(sessionKey);
    let uploadId = resumeUploadId || session?.uploadId || null;

    // Also inspect Tigris active multipart uploads if local session wasn't found
    if (!uploadId) {
      try {
        const overview = await this.getOverview();
        const remoteMatch = (overview.uploads || []).find(u => u.key === safeKey);
        if (remoteMatch?.uploadId) {
          uploadId = remoteMatch.uploadId;
        }
      } catch {
        // Ignore overview check failure; proceed to create if needed
      }
    }

    let verifiedPartsMap = new Map();
    let missingPartNumbers = [];
    let uploadedBytes = 0;

    if (uploadId) {
      try {
        const remote = await this._api(
          `/api/admin/tigris/multipart/parts?key=${encodeURIComponent(safeKey)}&uploadId=${encodeURIComponent(uploadId)}`
        );
        const reconciled = reconcileRemoteParts(file.size, remote.parts || [], this.partSize);
        verifiedPartsMap = reconciled.verifiedParts;
        missingPartNumbers = reconciled.missingPartNumbers;
        uploadedBytes = reconciled.uploadedBytes;
        session = await this.store.saveSession({
          sessionKey,
          key: safeKey,
          fileName: file.name,
          fileSize: file.size,
          lastModified: file.lastModified || 0,
          partSize: this.partSize,
          totalParts,
          uploadId,
          parts: [...verifiedPartsMap.values()],
          status: "resuming",
          createdAt: session?.createdAt || Date.now()
        });
      } catch (err) {
        if (err.status === 404 || err.code === "NoSuchUpload") {
          await this.store.deleteSession(sessionKey).catch(() => {});
          uploadId = null;
        } else {
          throw err;
        }
      }
    }

    if (!uploadId) {
      const created = await this._api("/api/admin/tigris/multipart/create", {
        method: "POST",
        body: { key: safeKey, contentType: "application/octet-stream" }
      });
      uploadId = created.uploadId;
      session = await this.store.saveSession({
        sessionKey,
        key: safeKey,
        fileName: file.name,
        fileSize: file.size,
        lastModified: file.lastModified || 0,
        partSize: this.partSize,
        totalParts,
        uploadId,
        parts: [],
        status: "uploading",
        createdAt: Date.now()
      });
      missingPartNumbers = Array.from({ length: totalParts }, (_, i) => i + 1);
      uploadedBytes = 0;
    }

    const baseVerifiedCount = verifiedPartsMap.size;
    emit({
      stage: "uploading",
      uploadId,
      statusText:
        baseVerifiedCount > 0
          ? `พบ ${baseVerifiedCount}/${totalParts} Parts บน Tigris แล้ว — กำลัง Resume ส่วนที่เหลือ...`
          : `เริ่มอัปโหลด ${totalParts} Parts (ส่วนละ 64 MB)...`,
      percent: Number(((uploadedBytes / file.size) * 100).toFixed(1)),
      uploadedParts: baseVerifiedCount,
      uploadedBytes,
      speedBps: 0
    });

    let useProxy = Boolean(preferProxy);
    const sessionStartAt = Date.now();
    let sessionSentBytes = 0;

    for (const partNumber of missingPartNumbers) {
      if (signal?.aborted) {
        const abortErr = new Error("PAUSED");
        abortErr.code = "PAUSED";
        throw abortErr;
      }

      const { start, end, size } = computePartRange(file.size, partNumber, this.partSize);
      const chunkBlob = file.slice(start, end);

      let partResult = null;
      let lastErr = null;
      for (let attempt = 1; attempt <= MAX_PART_RETRIES; attempt++) {
        if (signal?.aborted) {
          const abortErr = new Error("PAUSED");
          abortErr.code = "PAUSED";
          throw abortErr;
        }
        try {
          if (typeof navigator !== "undefined" && navigator.onLine === false) {
            emit({
              stage: "offline",
              uploadId,
              currentPart: partNumber,
              statusText: `อินเทอร์เน็ตหลุดที่ Part ${partNumber}/${totalParts} — รอเชื่อมต่อใหม่เพื่อ Resume อัตโนมัติ...`,
              percent: Number(((uploadedBytes / file.size) * 100).toFixed(1)),
              uploadedParts: verifiedPartsMap.size,
              uploadedBytes,
              speedBps: 0
            });
            await new Promise((resolve, reject) => {
              const onOnline = () => {
                window.removeEventListener("online", onOnline);
                signal?.removeEventListener("abort", onStop);
                resolve();
              };
              const onStop = () => {
                window.removeEventListener("online", onOnline);
                reject(Object.assign(new Error("PAUSED"), { code: "PAUSED" }));
              };
              window.addEventListener("online", onOnline, { once: true });
              signal?.addEventListener("abort", onStop, { once: true });
            });
          }

          const rawToken = await this.getAuthToken();
          const token = rawToken ? String(rawToken).replace(/[\r\n\u0000-\u001f\u007f]/g, "").trim() : "";
          const onPartProgress = loaded => {
            const totalNow = uploadedBytes + loaded;
            const elapsedSec = Math.max(0.1, (Date.now() - sessionStartAt) / 1000);
            const speedBps = (sessionSentBytes + loaded) / elapsedSec;
            emit({
              stage: "uploading",
              uploadId,
              currentPart: partNumber,
              partLoaded: loaded,
              partTotal: size,
              statusText: `กำลังอัปโหลด Part ${partNumber}/${totalParts}${useProxy ? " (Server Relay)" : " (Direct Tigris)"}`,
              percent: Math.min(99.9, Number(((totalNow / file.size) * 100).toFixed(1))),
              uploadedParts: verifiedPartsMap.size,
              uploadedBytes: totalNow,
              speedBps
            });
          };

          if (!useProxy) {
            try {
              const signed = await this._api("/api/admin/tigris/multipart/sign-part", {
                method: "POST",
                body: { key: safeKey, uploadId, partNumber }
              });
              partResult = await this.putPartImpl(signed.url, chunkBlob, {
                onProgress: onPartProgress,
                signal
              });
            } catch (directErr) {
              if (directErr.code === "ABORTED") throw directErr;
              if (directErr.isNetworkOrCors) {
                // Automatic fallback to authenticated server streaming relay if direct CORS PUT fails
                useProxy = true;
                const proxyUrl = `/api/admin/tigris/multipart/upload-part?key=${encodeURIComponent(safeKey)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`;
                partResult = await this.putPartImpl(proxyUrl, chunkBlob, {
                  onProgress: onPartProgress,
                  signal,
                  headers: token ? { Authorization: `Bearer ${token}` } : {}
                });
              } else {
                throw directErr;
              }
            }
          } else {
            const proxyUrl = `/api/admin/tigris/multipart/upload-part?key=${encodeURIComponent(safeKey)}&uploadId=${encodeURIComponent(uploadId)}&partNumber=${partNumber}`;
            partResult = await this.putPartImpl(proxyUrl, chunkBlob, {
              onProgress: onPartProgress,
              signal,
              headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
          }
          break;
        } catch (err) {
          if (err.code === "ABORTED" || err.code === "PAUSED") throw err;
          lastErr = err;
          if (attempt < MAX_PART_RETRIES) {
            await new Promise(r => setTimeout(r, attempt * 1500));
          }
        }
      }
      if (!partResult) throw lastErr || new Error(`อัปโหลด Part ${partNumber} ไม่สำเร็จ`);

      const completedPart = {
        PartNumber: partNumber,
        ETag: partResult.etag || null,
        Size: size
      };
      verifiedPartsMap.set(partNumber, completedPart);
      uploadedBytes += size;
      sessionSentBytes += size;
      await this.store.recordPart(sessionKey, completedPart);

      const elapsedSec = Math.max(0.1, (Date.now() - sessionStartAt) / 1000);
      emit({
        stage: "uploading",
        uploadId,
        currentPart: partNumber,
        statusText: `บันทึก Part ${partNumber}/${totalParts} ลง IndexedDB แล้ว`,
        percent: Math.min(99.9, Number(((uploadedBytes / file.size) * 100).toFixed(1))),
        uploadedParts: verifiedPartsMap.size,
        uploadedBytes,
        speedBps: sessionSentBytes / elapsedSec
      });
    }

    emit({
      stage: "completing",
      uploadId,
      statusText: "กำลังรวม Part และตรวจสอบขนาดไฟล์บน Tigris (Complete Multipart)...",
      percent: 99.9,
      uploadedParts: totalParts,
      uploadedBytes: file.size,
      speedBps: sessionSentBytes / Math.max(0.1, (Date.now() - sessionStartAt) / 1000)
    });

    const completed = await this._api("/api/admin/tigris/multipart/complete", {
      method: "POST",
      body: {
        key: safeKey,
        uploadId,
        expectedSize: file.size
      }
    });

    await this.store.deleteSession(sessionKey).catch(() => {});

    emit({
      stage: "completed",
      uploadId,
      statusText: `อัปโหลดเสร็จสมบูรณ์ (${completed.size.toLocaleString()} bytes ตรงกับต้นฉบับ 100%)`,
      percent: 100,
      uploadedParts: totalParts,
      uploadedBytes: file.size,
      speedBps: sessionSentBytes / Math.max(0.1, (Date.now() - sessionStartAt) / 1000),
      result: completed
    });

    return completed;
  }
}
