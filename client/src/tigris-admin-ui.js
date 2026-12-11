import { defaultUploadStore, makeUploadSessionKey } from "./tigris-upload-store.js";
import { TIGRIS_PART_SIZE_BYTES, TigrisMultipartUploader } from "./tigris-uploader.js";

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

function formatSpeed(bps) {
  const value = Number(bps || 0);
  if (value <= 0) return "0.0 MB/s";
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(2)} MB/s`;
  return `${(value / 1024).toFixed(0)} KB/s`;
}

function formatEta(remainingBytes, speedBps) {
  if (!speedBps || speedBps <= 1024 || remainingBytes <= 0) return "-";
  const sec = Math.ceil(remainingBytes / speedBps);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h} ชม. ${m} นาที`;
  if (m > 0) return `${m} นาที ${s} วินาที`;
  return `${s} วินาที`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

export function renderTigrisAdminUpload(container, { getSupabaseSession = () => null, store = defaultUploadStore } = {}) {
  if (!container) return null;

  // Held strictly in JS memory only (never stored in localStorage/sessionStorage).
  let adminBearerToken = null;
  let statusInfo = null;
  let overviewInfo = { uploads: [], objects: [] };
  let localSessions = [];
  let queueItems = new Map(); // sessionKey -> { file, key, sessionKey, totalParts, progress, state, controller, resumeUploadId }
  let pendingResumeTarget = null;

  const uploader = new TigrisMultipartUploader({
    store,
    getAuthToken: () => adminBearerToken || getSupabaseSession()?.access_token || null
  });

  // Static structural DOM (safe, no untrusted interpolation)
  container.replaceChildren();
  const root = el("div", "tigris-admin");

  // 1. Endpoint & Auth Card
  const summarySection = el("div", "tigris-summary-grid");
  const endpointCard = el("div", "tigris-stat");
  endpointCard.append(el("small", null, "Tigris S3 Endpoint"), el("strong", "tigris-val-endpoint", "https://t3.storage.dev"));
  const bucketCard = el("div", "tigris-stat");
  bucketCard.append(el("small", null, "Bucket เป้าหมาย"), el("strong", "tigris-val-bucket", "ro-game-assets"));
  const partCard = el("div", "tigris-stat");
  partCard.append(el("small", null, "ขนาดต่อ Part"), el("strong", "tigris-val-part", "64 MB (Raw Binary)"));
  const connCard = el("div", "tigris-stat");
  connCard.append(el("small", null, "สถานะ Server Env"), el("strong", "tigris-val-config", "กำลังตรวจสอบ..."));
  summarySection.append(endpointCard, bucketCard, partCard, connCard);

  const authBar = el("div", "tigris-auth-box");
  const authMsg = el("p", "status-msg tigris-auth-msg", "กำลังตรวจสอบสิทธิ์ Admin Upload...");
  const authControls = el("form", "tigris-auth-form");
  const passcodeInput = document.createElement("input");
  passcodeInput.type = "password";
  passcodeInput.autocomplete = "current-password";
  passcodeInput.placeholder = "กรอก ADMIN_UPLOAD_PASSCODE";
  passcodeInput.className = "tigris-passcode-input";
  passcodeInput.hidden = true;
  const authBtn = el("button", "btn-primary", "ปลดล็อก Admin Upload");
  authBtn.type = "submit";
  authBtn.hidden = true;
  const corsBtn = el("button", "btn-secondary", "ตั้งค่า CORS บน Bucket");
  corsBtn.type = "button";
  corsBtn.hidden = true;
  const refreshBtn = el("button", "btn-secondary", "รีเฟรชรายการบน Tigris");
  refreshBtn.type = "button";
  authControls.append(passcodeInput, authBtn, corsBtn, refreshBtn);
  authBar.append(authMsg, authControls);

  // 2. File Picker & Options
  const pickerLabel = el("label", "archive-picker tigris-picker");
  pickerLabel.htmlFor = "tigris-grf-input";
  pickerLabel.append(
    el("strong", null, "＋ เลือกไฟล์ data.grf และ/หรือ official_data.grf"),
    el("small", null, "อัปโหลดตรงแบบ S3 Multipart 64 MB/Part · เก็บชื่อไฟล์เดิม · ไม่บีบอัดและไม่แก้ไขเนื้อหา GRF")
  );
  const fileInput = document.createElement("input");
  fileInput.id = "tigris-grf-input";
  fileInput.type = "file";
  fileInput.accept = ".grf,.gpf";
  fileInput.multiple = true;
  pickerLabel.append(fileInput);

  const resumePicker = document.createElement("input");
  resumePicker.type = "file";
  resumePicker.accept = ".grf,.gpf";
  resumePicker.hidden = true;

  const optionsBar = el("div", "tigris-options");
  const relayLabel = el("label", "grf-checkbox-label");
  const relayCheckbox = document.createElement("input");
  relayCheckbox.type = "checkbox";
  relayLabel.append(relayCheckbox, document.createTextNode("ใช้ Server Relay (เมื่อ CORS บน Tigris ยังไม่เปิด)"));
  const queueHint = el("small", "muted", "ข้อมูล Upload ID และ Part จะถูกบันทึกใน IndexedDB อัตโนมัติเพื่อกลับมา Resume ได้แม้ปิดหน้าเว็บ");
  optionsBar.append(relayLabel, queueHint);

  // 3. Active Upload Queue Host
  const queueSection = el("div", "tigris-section");
  queueSection.append(el("h3", "tigris-section-title", "คิวอัปโหลดไฟล์ GRF"));
  const queueHost = el("div", "tigris-queue-list");
  queueSection.append(queueHost);

  // 4. Stalled / Resumable Multipart Uploads Host
  const stalledSection = el("div", "tigris-section");
  stalledSection.append(el("h3", "tigris-section-title", "Multipart Uploads ที่ค้างอยู่ (IndexedDB & Tigris)"));
  const stalledHost = el("div", "tigris-stalled-list");
  stalledSection.append(stalledHost);

  // 5. Completed Objects Host
  const objectsSection = el("div", "tigris-section");
  objectsSection.append(el("h3", "tigris-section-title", "ไฟล์ที่อัปโหลดสำเร็จใน Bucket (ro-game-assets)"));
  const objectsHost = el("div", "tigris-objects-list");
  objectsSection.append(objectsHost);

  root.append(summarySection, authBar, pickerLabel, resumePicker, optionsBar, queueSection, stalledSection, objectsSection);
  container.append(root);

  function setStatusMessage(text, isError = false) {
    authMsg.textContent = text;
    authMsg.dataset.error = isError ? "true" : "false";
  }

  function hasActiveAuth() {
    return Boolean(adminBearerToken || getSupabaseSession()?.access_token);
  }

  function renderQueue() {
    queueHost.replaceChildren();
    if (!queueItems.size) {
      queueHost.append(el("div", "ro-empty-note", "ยังไม่ได้เลือกไฟล์ GRF — เลือก data.grf หรือ official_data.grf ด้านบนเพื่อเริ่มอัปโหลดหรือ Resume"));
      return;
    }

    for (const item of queueItems.values()) {
      const card = el("div", "tigris-upload-card");
      card.dataset.state = item.state;

      const head = el("div", "tigris-upload-head");
      const titleWrap = el("div");
      const nameEl = el("strong", null, item.key);
      const sizeEl = el("small", null, `${formatBytes(item.file.size)} (${item.file.size.toLocaleString()} bytes) · ${item.totalParts} Parts (64 MB/Part)`);
      titleWrap.append(nameEl, sizeEl);

      const badgeText =
        item.state === "completed"
          ? "สำเร็จ"
          : item.state === "uploading"
            ? "กำลังอัปโหลด"
            : item.state === "paused"
              ? "หยุดชั่วคราว"
              : item.state === "error"
                ? "ขัดข้อง (Resume ได้)"
                : item.hasSavedSession
                  ? "พบเซสชันเดิม (Resume)"
                  : "พร้อมอัปโหลด";
      const badge = el("span", "tigris-badge", badgeText);
      badge.dataset.kind = item.state === "completed" ? "ok" : item.state === "error" ? "err" : item.hasSavedSession ? "resume" : "idle";
      head.append(titleWrap, badge);

      const p = item.progress || {};
      const pct = Number.isFinite(p.percent) ? Math.min(100, Math.max(0, p.percent)) : 0;
      const uploadedParts = Number(p.uploadedParts || item.savedPartsCount || 0);
      const uploadedBytes = Number(p.uploadedBytes || 0);
      const speedBps = Number(p.speedBps || 0);
      const remainingBytes = Math.max(0, item.file.size - uploadedBytes);

      const barWrap = el("div", "progress-wrap");
      const bar = el("div", "progress-bar");
      const fill = el("div", "progress-fill");
      fill.style.width = `${pct}%`;
      bar.append(fill);
      barWrap.append(bar);

      const metrics = el("div", "tigris-metrics");
      metrics.append(
        el("span", null, `ความคืบหน้า: ${pct.toFixed(1)}%`),
        el("span", null, `Part: ${uploadedParts} / ${item.totalParts}`),
        el("span", null, `ความเร็ว: ${formatSpeed(speedBps)}`),
        el("span", null, `เหลือเวลา: ${formatEta(remainingBytes, speedBps)}`),
        el("span", null, `ส่งแล้ว: ${formatBytes(uploadedBytes)} / ${formatBytes(item.file.size)}`)
      );

      const statusLine = el(
        "small",
        "tigris-upload-status",
        p.statusText || (item.hasSavedSession ? `พบ ${item.savedPartsCount}/${item.totalParts} Parts ใน IndexedDB พร้อม Resume` : "รอเริ่มอัปโหลด")
      );

      const actions = el("div", "tigris-card-actions");
      const startBtn = el("button", "btn-primary small", item.hasSavedSession || item.state === "paused" || item.state === "error" ? "Resume อัปโหลดต่อ" : "เริ่มอัปโหลด");
      startBtn.type = "button";
      startBtn.disabled = item.state === "uploading" || item.state === "completed" || !statusInfo?.configured || !hasActiveAuth();
      startBtn.addEventListener("click", () => startQueueItem(item.sessionKey));

      const pauseBtn = el("button", "btn-secondary small", "หยุดชั่วคราว (Pause)");
      pauseBtn.type = "button";
      pauseBtn.disabled = item.state !== "uploading";
      pauseBtn.addEventListener("click", () => {
        item.controller?.abort();
      });

      const abortBtn = el("button", "btn-secondary small tigris-danger-btn", "ยกเลิก Multipart");
      abortBtn.type = "button";
      abortBtn.disabled = item.state === "uploading" || (!item.uploadId && !item.resumeUploadId);
      abortBtn.addEventListener("click", async () => {
        const uid = item.uploadId || item.resumeUploadId;
        if (!uid) return;
        abortBtn.disabled = true;
        try {
          await uploader.abortUpload({ key: item.key, uploadId: uid, sessionKey: item.sessionKey });
          item.hasSavedSession = false;
          item.savedPartsCount = 0;
          item.uploadId = null;
          item.resumeUploadId = null;
          item.state = "idle";
          item.progress = { percent: 0, uploadedParts: 0, uploadedBytes: 0, speedBps: 0, statusText: "ยกเลิก Multipart Upload บน Tigris แล้ว" };
          await refreshOverview();
        } catch (err) {
          setStatusMessage("ยกเลิกไม่สำเร็จ: " + err.message, true);
        }
        renderQueue();
      });

      actions.append(startBtn, pauseBtn, abortBtn);
      card.append(head, barWrap, metrics, statusLine, actions);
      queueHost.append(card);
    }
  }

  function renderStalled() {
    stalledHost.replaceChildren();
    const combined = new Map();

    for (const s of localSessions) {
      const id = s.uploadId || s.sessionKey;
      combined.set(id, {
        key: s.key || s.fileName,
        uploadId: s.uploadId,
        sessionKey: s.sessionKey,
        localParts: (s.parts || []).length,
        totalParts: s.totalParts || null,
        fileSize: s.fileSize || null,
        source: "IndexedDB"
      });
    }

    for (const u of overviewInfo.uploads || []) {
      const existing = combined.get(u.uploadId);
      if (existing) {
        existing.source = "IndexedDB + Tigris";
        existing.initiated = u.initiated;
      } else {
        combined.set(u.uploadId, {
          key: u.key,
          uploadId: u.uploadId,
          sessionKey: null,
          localParts: null,
          totalParts: null,
          fileSize: null,
          initiated: u.initiated,
          source: "Tigris"
        });
      }
    }

    if (!combined.size) {
      stalledHost.append(el("div", "ro-empty-note", "ไม่มี Multipart Upload ค้างอยู่ในระบบ"));
      return;
    }

    for (const entry of combined.values()) {
      const row = el("div", "tigris-list-row");
      const info = el("div", "tigris-list-info");
      info.append(el("strong", null, entry.key));
      const detailParts = [
        `แหล่งข้อมูล: ${entry.source}`,
        entry.localParts !== null ? `บันทึกแล้ว: ${entry.localParts}${entry.totalParts ? `/${entry.totalParts}` : ""} Parts` : null,
        entry.fileSize ? `ขนาด: ${formatBytes(entry.fileSize)}` : null,
        entry.uploadId ? `UploadId: ${entry.uploadId.slice(0, 18)}...` : null
      ].filter(Boolean);
      info.append(el("small", null, detailParts.join(" · ")));

      const btns = el("div", "tigris-list-actions");
      const resumeBtn = el("button", "btn-primary small", "Resume");
      resumeBtn.type = "button";
      resumeBtn.disabled = !statusInfo?.configured || !hasActiveAuth();
      resumeBtn.addEventListener("click", () => {
        const matched = [...queueItems.values()].find(q => q.key === entry.key && (!entry.fileSize || q.file.size === entry.fileSize));
        if (matched) {
          matched.resumeUploadId = entry.uploadId;
          startQueueItem(matched.sessionKey);
          return;
        }
        pendingResumeTarget = { key: entry.key, uploadId: entry.uploadId, expectedSize: entry.fileSize };
        setStatusMessage(`กรุณาเลือกไฟล์ ${entry.key} จากเครื่องเพื่อ Resume ต่อ (UploadId: ${entry.uploadId.slice(0, 14)}...)`);
        resumePicker.value = "";
        resumePicker.click();
      });

      const abortBtn = el("button", "btn-secondary small tigris-danger-btn", "ยกเลิกค้าง");
      abortBtn.type = "button";
      abortBtn.disabled = !entry.uploadId || !hasActiveAuth();
      abortBtn.addEventListener("click", async () => {
        abortBtn.disabled = true;
        try {
          if (statusInfo?.configured) {
            await uploader.abortUpload({ key: entry.key, uploadId: entry.uploadId, sessionKey: entry.sessionKey });
          } else if (entry.sessionKey) {
            await store.deleteSession(entry.sessionKey);
          }
          setStatusMessage(`ยกเลิก Multipart Upload ของ ${entry.key} แล้ว`);
          await refreshOverview();
        } catch (err) {
          setStatusMessage("ยกเลิก Multipart ค้างไม่สำเร็จ: " + err.message, true);
        }
      });

      btns.append(resumeBtn, abortBtn);
      row.append(info, btns);
      stalledHost.append(row);
    }
  }

  function renderObjects() {
    objectsHost.replaceChildren();
    const list = overviewInfo.objects || [];
    if (!statusInfo?.configured) {
      objectsHost.append(el("div", "ro-empty-note", "ตั้งค่า Tigris Environment Variables บน Render ก่อนเพื่อดูไฟล์ใน Bucket"));
      return;
    }
    if (!hasActiveAuth()) {
      objectsHost.append(el("div", "ro-empty-note", "ยืนยันตัวตนผู้ดูแลระบบเพื่อโหลดรายการไฟล์ใน Bucket"));
      return;
    }
    if (!list.length) {
      objectsHost.append(el("div", "ro-empty-note", `ยังไม่มีไฟล์ใน Bucket ${statusInfo?.bucket || "ro-game-assets"}`));
      return;
    }
    for (const obj of list) {
      const row = el("div", "tigris-list-row");
      const info = el("div", "tigris-list-info");
      info.append(el("strong", null, obj.key));
      const dateText = obj.lastModified ? new Date(obj.lastModified).toLocaleString("th-TH") : "-";
      info.append(el("small", null, `${formatBytes(obj.size)} (${obj.size.toLocaleString()} bytes) · อัปเดตเมื่อ ${dateText}`));
      row.append(info, el("span", "tigris-badge", "พร้อมใช้งาน"));
      objectsHost.append(row);
    }
  }

  async function startQueueItem(sessionKey) {
    const item = queueItems.get(sessionKey);
    if (!item || item.state === "uploading") return;

    item.state = "uploading";
    item.controller = new AbortController();
    renderQueue();

    try {
      const result = await uploader.uploadFile(item.file, {
        key: item.key,
        resumeUploadId: item.resumeUploadId || null,
        preferProxy: relayCheckbox.checked,
        signal: item.controller.signal,
        onProgress: p => {
          if (p.uploadId) item.uploadId = p.uploadId;
          item.progress = p;
          if (p.stage === "completed") {
            item.state = "completed";
            item.hasSavedSession = false;
          }
          renderQueue();
        }
      });
      item.state = "completed";
      item.hasSavedSession = false;
      setStatusMessage(`อัปโหลด ${result.key} สำเร็จ (${result.size.toLocaleString()} bytes ตรวจสอบขนาดผ่านแล้ว)`);
      await refreshOverview();
    } catch (err) {
      if (err.code === "PAUSED" || err.code === "ABORTED") {
        item.state = "paused";
        item.progress = {
          ...(item.progress || {}),
          speedBps: 0,
          statusText: "หยุดอัปโหลดชั่วคราวแล้ว — ข้อมูล Part อยู่ใน IndexedDB พร้อม Resume"
        };
      } else {
        item.state = "error";
        item.progress = {
          ...(item.progress || {}),
          speedBps: 0,
          statusText: `หยุดเนื่องจากข้อผิดพลาด: ${err.message} (สามารถกด Resume ได้)`
        };
        setStatusMessage(err.message, true);
      }
      await refreshLocalSessions();
      renderQueue();
      renderStalled();
    }
  }

  async function addSelectedFiles(files, overrideResume = null) {
    await refreshLocalSessions();
    for (const file of files) {
      if (overrideResume?.expectedSize && file.size !== overrideResume.expectedSize) {
        setStatusMessage(
          `ขนาดไฟล์ ${file.name} (${file.size.toLocaleString()} bytes) ไม่ตรงกับเซสชันเดิม (${overrideResume.expectedSize.toLocaleString()} bytes)`,
          true
        );
        continue;
      }
      const key = overrideResume?.key || file.name;
      const sessionKey = makeUploadSessionKey(file);
      const totalParts = Math.max(1, Math.ceil(file.size / TIGRIS_PART_SIZE_BYTES));
      const saved = localSessions.find(s => s.sessionKey === sessionKey || (s.key === key && s.fileSize === file.size));
      queueItems.set(sessionKey, {
        file,
        key,
        sessionKey,
        totalParts,
        uploadId: overrideResume?.uploadId || saved?.uploadId || null,
        resumeUploadId: overrideResume?.uploadId || saved?.uploadId || null,
        hasSavedSession: Boolean(saved?.uploadId || overrideResume?.uploadId),
        savedPartsCount: (saved?.parts || []).length,
        state: "idle",
        progress: saved
          ? {
              percent: Number((((saved.parts || []).reduce((a, b) => a + Number(b.Size || 0), 0) / file.size) * 100).toFixed(1)),
              uploadedParts: (saved.parts || []).length,
              uploadedBytes: (saved.parts || []).reduce((a, b) => a + Number(b.Size || 0), 0),
              speedBps: 0,
              statusText: `พบ ${(saved.parts || []).length}/${totalParts} Parts ใน IndexedDB — พร้อม Resume`
            }
          : null
      });
      if (overrideResume?.uploadId) {
        startQueueItem(sessionKey);
      }
    }
    renderQueue();
  }

  async function refreshLocalSessions() {
    try {
      localSessions = await store.listSessions();
    } catch {
      localSessions = [];
    }
  }

  async function refreshOverview() {
    await refreshLocalSessions();
    try {
      statusInfo = await uploader.getStatus();
      endpointCard.querySelector(".tigris-val-endpoint").textContent = statusInfo.endpoint;
      bucketCard.querySelector(".tigris-val-bucket").textContent = statusInfo.bucket;
      connCard.querySelector(".tigris-val-config").textContent = statusInfo.credentialError
        ? "Credentials มีอักขระผิดปกติ"
        : statusInfo.configured
          ? "เชื่อมต่อ Env บนเซิร์ฟเวอร์แล้ว"
          : "ยังไม่ได้ตั้งค่า Keys บน Render";

      // Update auth UI visibility
      const authed = hasActiveAuth();
      passcodeInput.hidden = authed || !statusInfo.passcodeConfigured;
      authBtn.hidden = authed || (!statusInfo.passcodeConfigured && !statusInfo.localDevBypassAllowed);
      authBtn.textContent = statusInfo.passcodeConfigured ? "ยืนยัน Passcode Admin" : "เปิดสิทธิ์ Admin (Local Dev)";
      corsBtn.hidden = !authed || !statusInfo.configured;

      if (!authed) {
        if (statusInfo.credentialError) {
          setStatusMessage(statusInfo.credentialError, true);
        } else if (statusInfo.supabaseConfigured && !statusInfo.passcodeConfigured) {
          setStatusMessage("กรุณาเข้าสู่ระบบด้วยบัญชี GM (GM_EMAILS) ในแท็บเข้าเล่นเกม หรือตั้งค่า ADMIN_UPLOAD_PASSCODE", false);
        } else if (statusInfo.passcodeConfigured) {
          setStatusMessage("กรอก ADMIN_UPLOAD_PASSCODE หรือเข้าสู่ระบบด้วยบัญชี GM เพื่อจัดการการอัปโหลด", false);
        } else if (statusInfo.localDevBypassAllowed) {
          setStatusMessage("กดปุ่มเปิดสิทธิ์ Admin (Local Dev) เพื่อจัดการอัปโหลดในเครื่องทดสอบ", false);
        } else {
          setStatusMessage("ยังไม่ได้กำหนดสิทธิ์ Admin (GM_EMAILS หรือ ADMIN_UPLOAD_PASSCODE)", true);
        }
        overviewInfo = { uploads: [], objects: [] };
      } else {
        overviewInfo = await uploader.getOverview();
        setStatusMessage(
          statusInfo.credentialError
            ? statusInfo.credentialError
            : statusInfo.configured
              ? `พร้อมอัปโหลดเข้า ${statusInfo.bucket} (${overviewInfo.actor || "admin"})`
              : "ยืนยันสิทธิ์ Admin แล้ว — กรุณาตั้งค่า AWS_ACCESS_KEY_ID และ AWS_SECRET_ACCESS_KEY บน Render",
          Boolean(statusInfo.credentialError || !statusInfo.configured)
        );
      }
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        adminBearerToken = null;
      }
      setStatusMessage(err.message, true);
    }
    renderQueue();
    renderStalled();
    renderObjects();
  }

  authControls.addEventListener("submit", async e => {
    e.preventDefault();
    try {
      const res = await uploader.authenticatePasscode(passcodeInput.value);
      if (res?.token) adminBearerToken = res.token;
      passcodeInput.value = "";
      await refreshOverview();
    } catch (err) {
      setStatusMessage(err.message, true);
    }
  });

  corsBtn.addEventListener("click", async () => {
    corsBtn.disabled = true;
    try {
      const res = await uploader.ensureCors();
      setStatusMessage(`ตั้งค่า CORS บน Bucket ${res.bucket} สำหรับ ${res.allowedOrigins.join(", ")} สำเร็จ`);
    } catch (err) {
      if (err.status === 403) {
        relayCheckbox.checked = true;
      }
      setStatusMessage("ตั้งค่า CORS ไม่สำเร็จ: " + err.message, true);
    } finally {
      corsBtn.disabled = false;
    }
  });

  refreshBtn.addEventListener("click", refreshOverview);

  fileInput.addEventListener("change", async e => {
    const files = [...(e.target.files || [])];
    if (!files.length) return;
    await addSelectedFiles(files);
  });

  resumePicker.addEventListener("change", async e => {
    const files = [...(e.target.files || [])];
    const target = pendingResumeTarget;
    pendingResumeTarget = null;
    if (!files.length || !target) return;
    await addSelectedFiles(files, target);
  });

  refreshOverview();

  return {
    refresh: refreshOverview,
    clearMemoryToken() {
      adminBearerToken = null;
      refreshOverview();
    }
  };
}
